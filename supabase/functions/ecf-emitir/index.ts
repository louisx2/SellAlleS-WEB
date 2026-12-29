// ecf-emitir: manda un comprobante electrónico (e-CF) a MSeller y devuelve su
// código de seguridad y su QR para el ticket.
//
// Cómo se llama:
//   * { saleId }          el punto de venta, al guardar la venta;
//   * { creditNoteId }    el punto de venta, al anular (nota de crédito E34);
//   * { purchaseReceiptId }  el comprobante de compras (E41) del artículo recibido
//                         como parte de pago, o su nota de crédito (E34);
//   * { documentoIds }    el cron de la base (ecf_disparar_envios), solo con la
//                         service role key. Reintenta lo que quedó sin enviar;
//                         si MSeller deja de atender a una empresa (acceso
//                         rechazado o error suyo), lo demás de ella espera a la
//                         próxima vuelta (emitirLote).
//
// Qué hace: valida quién llama, busca el documento vigente de ese origen,
// y deja que `emitirDocumento` (módulo puro, con pruebas) lo reserve, lo arme
// desde la base, lo envíe y registre el resultado. Aquí solo está lo que toca
// Supabase y la red: leer las filas, las RPC del servidor y la respuesta HTTP.
//
// Las credenciales de MSeller nunca salen de aquí: se leen con la service role
// (ecf_leer_credenciales), se usan en memoria y no se devuelven ni se registran.

import { createClient } from 'jsr:@supabase/supabase-js@2';
import type { SupabaseClient } from 'jsr:@supabase/supabase-js@2';
import { lineasDesdeItems } from '../_shared/ecf/armar.ts';
import type { DatosEcf, PropinaDeLinea, TipoEcf } from '../_shared/ecf/armar.ts';
import { datosDeCompra } from '../_shared/ecf/armar-compra.ts';
import type { DatosCompra, FilaCompra } from '../_shared/ecf/armar-compra.ts';
import { datosEcf, lineasDeNota, vencimientoDeSecuencia, ventaDesdeFila } from '../_shared/ecf/datos.ts';
import type { EntradaDatos, FilaLineaDeNota, FilaSecuencia, FilaVenta } from '../_shared/ecf/datos.ts';
import { completarDocumento, emitirDocumento, emitirLote, emitirUno, ErrorDatosEcf } from '../_shared/ecf/emitir.ts';
import type { CambioDocumento, DepsEmision, DepsLote, DocLote, DocReservado } from '../_shared/ecf/emitir.ts';
import type { Ambiente } from '../_shared/ecf/mseller.ts';
import { guardarSesion, leerCredenciales, sumarUso } from '../_shared/ecf/rpc.ts';

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

function json(status: number, obj: unknown) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { ...cors, 'Content-Type': 'application/json' },
  });
}

type Cliente = SupabaseClient;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TIPOS_QUE_SE_EMITEN: number[] = [31, 32, 34, 41, 44, 45];
const ZONA_POR_DEFECTO = 'America/Santo_Domingo';
// El cron manda hasta 50; el tope evita que una llamada tarde más que la función.
const MAX_DOCUMENTOS = 100;
const EN_PARALELO = 5;
// Estados en los que MSeller ya tiene el documento: se devuelve tal cual (sirve para reimprimir).
const YA_RECIBIDOS = ['recibido', 'aceptado', 'aceptado_condicional'];
const POR_EMITIR = ['por_enviar', 'enviando'];

// Todo menos `request_json`: es la copia de lo enviado, solo para soporte.
const COLUMNAS_DOCUMENTO =
  'id, company_id, branch_id, sale_id, credit_note_id, purchase_receipt_id, tipo_ecf, encf, ambiente, estado, ' +
  'security_code, qr_url, signed_at, internal_track_id, mensajes_dgii, intentos, proximo_intento_at, ' +
  'ultimo_error, enviado_at, estado_at, ultima_consulta_at, reemplazado_por, created_at, updated_at';

interface FilaDocumento {
  id: string;
  company_id: string;
  encf: string;
  ambiente: string;
  estado: string;
  qr_url: string | null;
}

const mensajeDe = (e: unknown) => (e instanceof Error ? e.message : String(e));

// ---------------------------------------------------------------------------
// Lectura de filas (service role)
// ---------------------------------------------------------------------------

interface Respuesta {
  data: unknown;
  error: { message: string } | null;
}

async function filas<T>(consulta: PromiseLike<Respuesta>, que: string): Promise<T[]> {
  const { data, error } = await consulta;
  if (error) throw new Error(`No se pudo leer ${que}: ${error.message}`);
  if (Array.isArray(data)) return data as T[];
  return data ? [data as T] : [];
}

async function una<T>(consulta: PromiseLike<Respuesta>, que: string): Promise<T | null> {
  return (await filas<T>(consulta, que))[0] ?? null;
}

const numero = (v: unknown) => Number(v);

/** Hasta cuándo vale el rango del que salió un e-NCF. */
async function vencimientoDe(admin: Cliente, doc: DocReservado): Promise<string | undefined> {
  const secuencias = await filas<FilaSecuencia>(
    admin
      .from('ncf_sequences')
      .select('prefix, range_from, range_to, expires_at')
      .eq('company_id', doc.companyId)
      .eq('electronica', true)
      .eq('prefix', doc.encf.slice(0, 3)),
    'las secuencias',
  );
  return vencimientoDeSecuencia(doc.encf, secuencias);
}

/** Lo que necesita `armarCompra`: el comprobante de compras o su nota de crédito. */
async function cargarCompra(
  admin: Cliente,
  doc: DocReservado,
  reciboId: string,
  emisor: DatosEcf['emisor'],
): Promise<DatosCompra> {
  const leer = (id: string) =>
    una<FilaCompra & { modifies_id: string | null }>(
      admin
        .from('purchase_receipts')
        .select('kind, status, ncf, document, customer_name, lines, itbis, total, issued_on, modifies_id, concept, payment_form, due_on')
        .eq('id', id)
        .limit(1),
      'el comprobante de compras',
    );
  const fila = await leer(reciboId);
  if (!fila) throw new ErrorDatosEcf('El comprobante de compras ya no existe.');
  const original = fila.modifies_id ? (await leer(fila.modifies_id)) ?? undefined : undefined;
  if (fila.kind === 'nota' && !original?.ncf) {
    throw new ErrorDatosEcf('A la nota de crédito le falta el comprobante que modifica.');
  }
  return datosDeCompra({
    fila,
    original,
    encf: doc.encf,
    emisor,
    vencimientoSecuencia: fila.kind === 'nota' ? undefined : await vencimientoDe(admin, doc),
  });
}

/** Todo lo que hace falta para armar el e-CF, leído de la base (no de lo que mande el navegador). */
async function cargarDatos(admin: Cliente, doc: DocReservado): Promise<DatosEcf | DatosCompra> {
  const origen = await una<{
    sale_id: string | null;
    credit_note_id: string | null;
    purchase_receipt_id: string | null;
    tipo_ecf: number | null;
  }>(
    // `purchase_receipt_id` llega con la migración 20270101100000_compra_base: esta función se
    // despliega después de aplicarla, o no saldría ningún e-CF.
    admin.from('ecf_documentos').select('sale_id, credit_note_id, purchase_receipt_id, tipo_ecf').eq('id', doc.id).limit(1),
    'el documento',
  );
  if (!origen) throw new ErrorDatosEcf('El documento ya no existe.');

  const tipo = origen.tipo_ecf ?? Number(doc.encf.slice(1, 3));
  if (!TIPOS_QUE_SE_EMITEN.includes(tipo)) {
    throw new ErrorDatosEcf(`El comprobante tipo ${tipo} todavía no se emite desde SellAlleS.`);
  }

  const [empresa, config] = await Promise.all([
    una<{ timezone: string | null }>(
      admin.from('companies').select('timezone').eq('id', doc.companyId).limit(1),
      'la empresa',
    ),
    una<{ rnc_emisor: string | null; razon_social: string; nombre_comercial: string | null; direccion: string }>(
      admin
        .from('ecf_config')
        .select('rnc_emisor, razon_social, nombre_comercial, direccion')
        .eq('company_id', doc.companyId)
        .limit(1),
      'la configuración de e-CF',
    ),
  ]);
  if (!config) throw new ErrorDatosEcf('La empresa no tiene configurada la facturación electrónica.');
  if (!config.rnc_emisor) throw new ErrorDatosEcf('Falta el RNC del emisor en la configuración de e-CF.');
  const emisor: DatosEcf['emisor'] = {
    rnc: config.rnc_emisor,
    razonSocial: config.razon_social,
    nombreComercial: config.nombre_comercial,
    direccion: config.direccion,
  };
  if (origen.purchase_receipt_id) return cargarCompra(admin, doc, origen.purchase_receipt_id, emisor);

  // En una nota de crédito, las líneas, el cliente y la fecha de referencia son
  // los de la venta original; el e-NCF que modifica es el de su documento.
  let ventaId = origen.sale_id;
  let nota: EntradaDatos['nota'];
  if (tipo === 34) {
    if (!origen.credit_note_id) throw new ErrorDatosEcf('El documento E34 no está enlazado a una nota de crédito.');
    const n = await una<{
      sale_id: string;
      ncf_modified: string | null;
      total: number | string;
      itbis_amount: number | string;
      created_at: string;
      kind: string | null;
      propina_legal: number | string | null;
      items: FilaLineaDeNota[] | null;
    }>(
      admin
        .from('credit_notes')
        .select('sale_id, ncf_modified, total, itbis_amount, created_at, kind, propina_legal, items')
        .eq('id', origen.credit_note_id)
        .limit(1),
      'la nota de crédito',
    );
    if (!n) throw new ErrorDatosEcf('La nota de crédito ya no existe.');
    ventaId = n.sale_id;
    const original = await una<{ encf: string }>(
      admin
        .from('ecf_documentos')
        .select('encf')
        .eq('sale_id', n.sale_id)
        .is('reemplazado_por', null)
        .order('created_at', { ascending: false })
        .limit(1),
      'el comprobante original',
    );
    const encfOriginal = original?.encf ?? n.ncf_modified;
    if (!encfOriginal) throw new ErrorDatosEcf('No se encontró el e-NCF del comprobante que la nota modifica.');
    nota = {
      created_at: n.created_at,
      total: numero(n.total),
      itbis_amount: numero(n.itbis_amount),
      encfOriginal,
    };
    // La nota de una venta recuperada (4B) o de una devolución (4C) va con sus propias
    // líneas; la de devolución lleva además su propio 10 %.
    if ((n.kind === 'recuperacion' || n.kind === 'devolucion') && Array.isArray(n.items) && n.items.length > 0) {
      nota.codigoModificacion = 3;
      nota.lineas = lineasDeNota(n.items);
      nota.propina_legal = numero(n.propina_legal ?? 0);
    }
  }
  if (!ventaId) throw new ErrorDatosEcf('El documento no está enlazado a una venta.');

  // `*` y no la lista de columnas: `propina_legal` llega con la migración
  // 20261202120000_restaurante_propina, y pedirla por nombre antes de aplicarla haría
  // fallar la lectura de TODAS las ventas (ningún e-CF saldría). Sin la columna,
  // ventaDesdeFila la toma como 0 (antes de la migración no hay ventas con propina).
  const venta = await una<FilaVenta & { customer_id: string | null }>(
    admin
      .from('sales')
      .select('*')
      .eq('id', ventaId)
      .limit(1),
    'la venta',
  );
  if (!venta) throw new ErrorDatosEcf('La venta ya no existe.');

  const items = await filas<{
    product_id: string | null;
    product_name: string;
    quantity: number | string;
    price: number | string;
    custom_price: number | string | null;
    itbis: boolean | null;
    propina: PropinaDeLinea | null;
  }>(
    admin
      .from('sale_items')
      // `propina` llega con la migración 20261226100000_propina_por_linea: esta función se
      // despliega después de aplicarla, o no saldría ningún e-CF.
      .select('product_id, product_name, quantity, price, custom_price, itbis, propina')
      .eq('sale_id', ventaId),
    'las líneas de la venta',
  );

  const productoIds = [...new Set(items.map((i) => i.product_id).filter((x): x is string => !!x))];
  const productos = productoIds.length
    ? await filas<{ id: string; es_servicio: boolean | null }>(
        admin.from('products').select('id, es_servicio').in('id', productoIds),
        'los productos',
      )
    : [];
  const servicioPorProducto = new Map(productos.map((p) => [p.id, p.es_servicio === true]));

  const lineas = lineasDesdeItems(
    items.map((i) => ({
      product_name: i.product_name,
      quantity: numero(i.quantity),
      price: numero(i.price),
      custom_price: i.custom_price === null ? null : numero(i.custom_price),
      itbis: i.itbis === true,
      propina: i.propina,
      es_servicio: i.product_id ? servicioPorProducto.get(i.product_id) ?? false : false,
    })),
  );

  const cliente = venta.customer_id
    ? await una<{ name: string | null; rnc: string | null }>(
        admin.from('customers').select('name, rnc').eq('id', venta.customer_id).limit(1),
        'el cliente',
      )
    : null;

  // La fecha límite de pago de una venta a plazos es la de su última cuota.
  let ultimaCuota: string | null = null;
  if (venta.payment_status === 'in_financing') {
    const cuota = await una<{ due_date: string }>(
      admin
        .from('financing_installments')
        .select('due_date')
        .eq('sale_id', ventaId)
        .order('due_date', { ascending: false })
        .limit(1),
      'las cuotas',
    );
    ultimaCuota = cuota?.due_date ?? null;
  }

  // El E32 y el E34 no llevan vencimiento de la secuencia: no hace falta buscarla.
  let vencimientoSecuencia: string | undefined;
  if (tipo !== 32 && tipo !== 34) {
    vencimientoSecuencia = await vencimientoDe(admin, doc);
  }

  return datosEcf({
    tipo: tipo as TipoEcf,
    encf: doc.encf,
    zona: empresa?.timezone || ZONA_POR_DEFECTO,
    emisor,
    venta: ventaDesdeFila(venta),
    lineas,
    cliente,
    ultimaCuota,
    vencimientoSecuencia,
    nota,
  });
}

// ---------------------------------------------------------------------------
// Dependencias de la emisión (RPC del servidor y tablas, siempre con la service role)
// ---------------------------------------------------------------------------

function crearDeps(admin: Cliente): DepsEmision {
  return {
    reservar: async (id) => {
      const { data, error } = await admin.rpc('ecf_reservar_documento', { p_id: id });
      if (error) throw new Error(`No se pudo reservar el documento: ${error.message}`);
      // La función devuelve `setof`: nada si otro llegó primero o aún no toca.
      const fila = (Array.isArray(data) ? data[0] : data) as
        | { id: string; company_id: string; encf: string; ambiente: string; intentos: number }
        | undefined;
      if (!fila) return null;
      return {
        id: fila.id,
        companyId: fila.company_id,
        encf: fila.encf,
        ambiente: fila.ambiente as Ambiente,
        intentos: fila.intentos,
      };
    },

    cargarDatos: (doc) => cargarDatos(admin, doc),

    leerCredenciales: (companyId, ambiente) => leerCredenciales(admin, companyId, ambiente),

    guardarSesion: (companyId, ambiente, s) => guardarSesion(admin, companyId, ambiente, s),

    registrar: async (id, cambio: CambioDocumento, intentos?: number) => {
      // Con `intentos`, solo si la reserva sigue siendo de este intento: si
      // venció y otro worker la tomó, el documento ya tiene más intentos y lo
      // que él guarde no se pisa.
      let consulta = admin
        .from('ecf_documentos')
        .update({ ...cambio, updated_at: new Date().toISOString() })
        .eq('id', id);
      if (intentos !== undefined) consulta = consulta.eq('intentos', intentos);
      const { data, error } = await consulta.select('company_id');
      if (error) throw new Error(`No se pudo guardar el resultado del documento: ${error.message}`);
      const filas = (data ?? []) as Array<{ company_id: string }>;
      if (filas.length === 0) {
        if (intentos !== undefined) {
          console.error('ecf-emitir: otro envío tomó la reserva del documento; no se guarda este resultado:', id);
        }
        return false;
      }

      // MSeller contestó 429: aviso urgente a SellAlleS (la base manda uno solo
      // por empresa y mes). De mejor esfuerzo: si falla, el documento ya quedó
      // registrado `sin_cupo` y eso no se deshace.
      if (cambio.estado === 'sin_cupo') {
        const companyId = filas[0].company_id;
        try {
          const { error: avisoErr } = await admin.rpc('ecf_avisar_sin_cupo', { p_company: companyId });
          if (avisoErr) console.error('ecf-emitir: no se pudo avisar de la falta de cupo:', avisoErr.message);
        } catch (e) {
          console.error('ecf-emitir: no se pudo avisar de la falta de cupo:', mensajeDe(e));
        }
      }
      return true;
    },

    sumarUso: (companyId, requests, comprobantes) => sumarUso(admin, companyId, requests, comprobantes),

    fetch,
    ahora: () => new Date(),
  };
}

// ---------------------------------------------------------------------------
// Servidor
// ---------------------------------------------------------------------------

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  if (req.method !== 'POST') return json(405, { error: 'Método no permitido.' });

  try {
    const token = (req.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, '');
    if (!token) return json(401, { error: 'No autorizado.' });

    const url = Deno.env.get('SUPABASE_URL')!;
    const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
    const anonKey = Deno.env.get('SUPABASE_ANON_KEY')!;
    const admin = createClient(url, serviceKey, { auth: { persistSession: false } });

    // Dos formas legítimas de llamar: el cron con la service role key, o un
    // usuario con sesión que pueda ver la venta, la nota o el comprobante de compras.
    const esServicio = token === serviceKey;
    if (!esServicio) {
      const { data: quien, error: quienErr } = await admin.auth.getUser(token);
      if (quienErr || !quien?.user) return json(401, { error: 'Sesión inválida.' });
    }

    const body = await req.json().catch(() => null);
    const saleId = typeof body?.saleId === 'string' ? body.saleId : null;
    const creditNoteId = typeof body?.creditNoteId === 'string' ? body.creditNoteId : null;
    const purchaseReceiptId = typeof body?.purchaseReceiptId === 'string' ? body.purchaseReceiptId : null;
    const documentoIds: unknown[] | null = Array.isArray(body?.documentoIds) ? body.documentoIds : null;

    const pedidos = [saleId, creditNoteId, purchaseReceiptId, documentoIds].filter((x) => x !== null).length;
    if (pedidos !== 1) {
      return json(400, {
        error: 'Solicitud inválida. Envía saleId, creditNoteId, purchaseReceiptId o documentoIds (uno solo).',
      });
    }

    const deps = crearDeps(admin);
    // Lo mismo para el lote y para una sola venta: si MSeller rechaza el inicio
    // de sesión, se pospone lo de la empresa y la base marca la cuenta.
    const depsLote: DepsLote = {
      emitir: (id) => emitirDocumento(id, deps),
      posponerPorCredenciales: async (companyId, ambiente) => {
        const { error } = await admin.rpc('ecf_posponer_por_credenciales', {
          p_company: companyId,
          p_ambiente: ambiente,
        });
        if (error) throw new Error(error.message);
      },
      registrarError: (texto) => console.error(texto),
    };

    // --- Lote del cron: solo la service role --------------------------------
    if (documentoIds) {
      if (!esServicio) return json(403, { error: 'Solo el sistema puede procesar documentos por lote.' });
      const ids = documentoIds.filter((x): x is string => typeof x === 'string' && UUID.test(x));
      if (ids.length === 0 || ids.length !== documentoIds.length || ids.length > MAX_DOCUMENTOS) {
        return json(400, { error: `documentoIds debe traer entre 1 y ${MAX_DOCUMENTOS} identificadores válidos.` });
      }
      // De qué empresa y ambiente es cada uno, antes de reservar: si MSeller deja
      // de atender a una empresa, lo que falta de ella ni se reserva.
      const filasLote = await filas<{ id: string; company_id: string; ambiente: string }>(
        admin.from('ecf_documentos').select('id, company_id, ambiente').in('id', ids),
        'los documentos del lote',
      );
      const porId = new Map(filasLote.map((f) => [f.id, f]));
      const docs: DocLote[] = ids.flatMap((id) => {
        const f = porId.get(id);
        return f ? [{ id, companyId: f.company_id, ambiente: f.ambiente as Ambiente }] : [];
      });
      const r = await emitirLote(docs, EN_PARALELO, depsLote);
      return json(200, r);
    }

    // --- Una venta, una nota de crédito o un comprobante de compras --------
    const origenId = saleId ?? creditNoteId ?? purchaseReceiptId!;
    const origen = saleId
      ? { tabla: 'sales', columna: 'sale_id', falta: 'No se encontró la venta, o no tienes acceso a ella.' }
      : creditNoteId
        ? { tabla: 'credit_notes', columna: 'credit_note_id', falta: 'No se encontró la nota de crédito, o no tienes acceso a ella.' }
        : { tabla: 'purchase_receipts', columna: 'purchase_receipt_id', falta: 'No se encontró el comprobante, o no tienes acceso a él.' };
    if (!UUID.test(origenId)) return json(400, { error: 'Identificador inválido.' });

    if (!esServicio) {
      // La RLS decide quién ve qué: si el usuario no puede leer el origen,
      // tampoco puede emitir su comprobante.
      const usuario = createClient(url, anonKey, {
        global: { headers: { Authorization: `Bearer ${token}` } },
        auth: { persistSession: false, autoRefreshToken: false },
      });
      const { data: visible, error: visibleErr } = await usuario
        .from(origen.tabla)
        .select('id')
        .eq('id', origenId)
        .maybeSingle();
      if (visibleErr) throw new Error(`No se pudo comprobar el acceso: ${visibleErr.message}`);
      if (!visible) return json(404, { error: origen.falta });
    }

    // El documento vigente: el más reciente que nadie ha reemplazado.
    const buscar = () =>
      una<FilaDocumento>(
        admin
          .from('ecf_documentos')
          .select(COLUMNAS_DOCUMENTO)
          .eq(origen.columna, origenId)
          .is('reemplazado_por', null)
          .order('created_at', { ascending: false })
          .limit(1),
        'el documento',
      );
    const documento = await buscar();
    if (!documento) {
      return json(404, { error: 'Este comprobante no tiene un e-CF por emitir.' });
    }

    if (YA_RECIBIDOS.includes(documento.estado)) {
      // MSeller ya lo tiene: no se emite otra vez. Solo si un 2xx incompleto
      // dejó sin QR el documento se consulta una vez para llenarlo.
      if (!documento.qr_url) {
        await completarDocumento(
          {
            id: documento.id,
            companyId: documento.company_id,
            encf: documento.encf,
            ambiente: documento.ambiente as Ambiente,
          },
          deps,
        );
      }
    } else if (POR_EMITIR.includes(documento.estado)) {
      // Si otro lo está enviando, o aún no toca el reintento (también si las
      // credenciales de la empresa se rechazaron hace poco), devuelve 'ocupado'
      // y se responde con el documento como esté.
      await emitirUno(
        { id: documento.id, companyId: documento.company_id, ambiente: documento.ambiente as Ambiente },
        depsLote,
      );
    }
    // rechazado, error_datos, sin_cupo: se devuelven como están (los reintenta una persona).

    const actual = (await buscar()) ?? documento;
    return json(200, { documento: actual });
  } catch (e) {
    // Solo llega aquí si falló la base: MSeller y sus errores ya quedaron
    // registrados en el documento. El mensaje no lleva secretos.
    console.error('ecf-emitir:', mensajeDe(e));
    return json(500, { error: 'No se pudo emitir el comprobante. Se reintentará solo.' });
  }
});
