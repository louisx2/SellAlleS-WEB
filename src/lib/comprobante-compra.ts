// Comprobante de Compras (E41): lo que la empresa emite cuando recibe un artículo de
// una persona que no es contribuyente. Aquí está lo puro: cuánto ITBIS lleva, a quién
// le toca y cuándo se avisa de los pendientes.
//
// La base repite las cuentas (`compra_calcular`, `compra_situacion`) y rechaza la venta
// si no coinciden: si cambias algo aquí, cámbialo allá. Node carga este archivo quitando
// los tipos: solo puede tener `import type`.

import type { TradeInDraft } from './parte-de-pago';
import type { RespuestaRnc } from './rnc';
import type { EcfDocumento, EcfEstado } from './types';

/** Qué hace la empresa con el ITBIS que tiene que retener:
 *  - `empresa`: lo asume ella, aparte de lo acordado (de fábrica);
 *  - `descuento`: sale de lo acordado, y al cliente se le reconoce el resto;
 *  - `sin_itbis`: no lo aplica. */
export type ReglaItbis = 'empresa' | 'descuento' | 'sin_itbis';

/** Qué se sabe de quien entrega. `no_aplica`: la empresa no emite comprobantes. */
export type SituacionDgii = 'no_aplica' | 'consultando' | 'contribuyente' | 'no_registrado' | 'sin_respuesta';

export type CompraCalculada = { base: number; itbis: number; total: number; reconocido: number };

const ITBIS = 0.18;
const centavos = (n: number) => Math.round(n * 100);

export function calcularCompra(acordado: number, regla: ReglaItbis, exento: boolean): CompraCalculada {
  const a = centavos(acordado);
  let base = a;
  let itbis = 0;
  if (!exento && regla === 'empresa') itbis = Math.round((a * 18) / 100);
  if (!exento && regla === 'descuento') {
    // El ITBIS es lo que sobra: así la base y el ITBIS suman siempre lo acordado.
    base = Math.round(a / (1 + ITBIS));
    itbis = a - base;
  }
  return { base: base / 100, itbis: itbis / 100, total: (base + itbis) / 100, reconocido: base / 100 };
}

/** La regla para esta persona; null = no lleva comprobante, y no se le descuenta nada.
 *  Sin respuesta de la DGII no se descuenta: podría resultar que no correspondía. */
export function reglaQueAplica(regla: ReglaItbis, situacion: SituacionDgii): ReglaItbis | null {
  if (situacion === 'no_registrado') return regla;
  if (situacion === 'sin_respuesta') return regla === 'descuento' ? 'empresa' : regla;
  return null;
}

/** Los artículos como se cobran: `value` es lo reconocido y `agreedValue`, lo que se escribió. */
export function aplicarRegla(
  items: TradeInDraft[],
  o: { regla: ReglaItbis; situacion: SituacionDgii; tiposExentos: Set<string> },
): TradeInDraft[] {
  const regla = reglaQueAplica(o.regla, o.situacion);
  return items.map((i) => ({
    ...i,
    agreedValue: i.value,
    value: regla ? calcularCompra(i.value, regla, !!i.typeId && o.tiposExentos.has(i.typeId)).reconocido : i.value,
  }));
}

/** Lo que se espera a la DGII en el cobro antes de seguir sin ella. */
export const ESPERA_DGII_MS = 8000;

/** Qué dice la DGII de una cédula. Sin respuesta a tiempo, o con un dato vencido
 *  (`desactualizado`), es `sin_respuesta`, igual que en la base. */
export async function situacionDeDgii(consulta: Promise<RespuestaRnc>, ms = ESPERA_DGII_MS): Promise<SituacionDgii> {
  let reloj: ReturnType<typeof setTimeout> | undefined;
  try {
    const r = await Promise.race([
      consulta,
      new Promise<null>((listo) => { reloj = setTimeout(() => listo(null), ms); }),
    ]);
    if (!r || !r.ok) return 'sin_respuesta';
    if (!r.encontrado) return 'no_registrado';
    return r.desactualizado ? 'sin_respuesta' : 'contribuyente';
  } catch {
    return 'sin_respuesta';
  } finally {
    clearTimeout(reloj);
  }
}

/** Lo que se le dice al cajero de quien entrega el artículo. `hayNumeros` null: todavía no se sabe. */
export function avisoDeEntrega(
  situacion: SituacionDgii,
  o: { ecfActiva: boolean; hayNumeros: boolean | null },
): { tono: 'ok' | 'aviso'; texto: string } | null {
  switch (situacion) {
    case 'contribuyente':
      return { tono: 'aviso', texto: 'Esta persona está registrada en la DGII: le toca a ella darte su factura. Pídesela.' };
    case 'sin_respuesta':
      return { tono: 'aviso', texto: 'La DGII no respondió. Puedes cobrar: el comprobante queda pendiente en Recibidos.' };
    case 'no_registrado':
      if (!o.ecfActiva) {
        return { tono: 'aviso', texto: 'Tu empresa no tiene activa la facturación electrónica. Puedes cobrar: el comprobante queda pendiente en Recibidos.' };
      }
      return o.hayNumeros === false
        ? { tono: 'aviso', texto: 'No quedan números de comprobante de compra. Puedes cobrar: queda pendiente en Recibidos.' }
        : { tono: 'ok', texto: 'No es contribuyente: el comprobante de compra lo emitimos nosotros.' };
    default:
      return null;
  }
}

/** Cómo empieza el error de la base cuando la regla o la DGII cambiaron con el cobro abierto. */
export const CAMBIO_DE_CALCULO = 'El cálculo del ITBIS cambió';

/** El aviso de los pendientes: los de otro mes, siempre; los de este, desde el día 25.
 *  `operados` son las fechas de las operaciones y `hoy` la de la empresa (AAAA-MM-DD). */
export function avisoDePendientes(operados: string[], hoy: string): string | null {
  const mes = hoy.slice(0, 7);
  const viejos = operados.filter((d) => d.slice(0, 7) < mes).length;
  const n = viejos || (Number(hoy.slice(8, 10)) >= 25 ? operados.length : 0);
  if (n === 0) return null;
  const uno = n === 1;
  const cuantos = `Tienes ${n} ${uno ? 'comprobante de compra pendiente' : 'comprobantes de compra pendientes'}`;
  const resuelve = uno ? 'Resuélvelo' : 'Resuélvelos';
  return viejos
    ? `${cuantos} de un mes anterior. ${resuelve} y ${uno ? 'consúltalo' : 'consúltalos'} con tu contador.`
    : `${cuantos}. ${resuelve} antes de fin de mes.`;
}

// ---------------------------------------------------------------------------
// Los comprobantes ya hechos: qué se le dice a quien los mira y qué puede hacer
// ---------------------------------------------------------------------------

export type EstadoCompra = 'pendiente' | 'emitido' | 'externo' | 'no_corresponde' | 'cancelado';
export type MotivoCompra = 'dgii' | 'sin_numeros' | 'sin_ecf' | 'espera_original' | 'externo';

export type LineaDeCompra = { tradeInId: string; nombre: string; acordado: number; base: number; itbis: number };

/** El comprobante de lo recibido en una venta (E41), o la nota de crédito que lo modifica (E34). */
export type ComprobanteCompra = {
  id: string;
  kind: 'compra' | 'nota';
  status: EstadoCompra;
  motivo?: MotivoCompra;
  ncf?: string;
  saleId: string;
  sucursalId: string;
  documento: string;
  nombre: string;
  lineas: LineaDeCompra[];
  base: number;
  itbis: number;
  itbisRetenido: number;
  total: number;
  operadoEl: string;
  emitidoEl?: string;
  ecf?: EcfDocumento;
  /** En una nota, el id del comprobante que modifica. */
  modificaA?: string;
  nota?: ComprobanteCompra;
};

export type AccionCompra = 'consultar' | 'emitir' | 'anotar' | 'reintentar' | 'reemitir';

type VistaDeCompra = { etiqueta: string; explicacion: string; acciones: AccionCompra[]; porResolver: boolean };

const vista = (etiqueta: string, explicacion = '', acciones: AccionCompra[] = []): VistaDeCompra =>
  ({ etiqueta, explicacion, acciones, porResolver: acciones.length > 0 });

/** Estados del e-CF en que el servidor sigue solo. */
const ENVIANDO: EcfEstado[] = ['por_enviar', 'enviando', 'recibido'];
const ACEPTADO: EcfEstado[] = ['aceptado', 'aceptado_condicional'];
/** La DGII no lo tiene: lo rechazó o no llegó a salir. */
const SIN_VALER: EcfEstado[] = ['rechazado', 'error_datos', 'sin_cupo'];

/** Cómo está un comprobante (o su nota). `ecfActiva`: uno que quedó pendiente por no tener
 *  facturación electrónica ya se puede emitir si la empresa la activó después. */
export function estadoDeCompra(c: ComprobanteCompra, ecfActiva = false): VistaDeCompra {
  const nota = c.kind === 'nota';
  const cual = nota ? 'Nota de crédito' : 'Comprobante';
  switch (c.status) {
    case 'no_corresponde':
      return vista('Sin comprobante', 'Esta persona está registrada en la DGII: le toca a ella darte su factura. Pídesela.');
    case 'cancelado':
      return vista(`${cual} ${nota ? 'cancelada' : 'cancelado'}`, nota
        ? 'La DGII no aceptó el comprobante que esta nota modificaba, así que ya no hace falta.'
        : 'Los artículos volvieron al cliente antes de que hubiera un comprobante válido.');
    case 'externo':
      return vista(`${cual} ${nota ? 'emitida' : 'emitido'} fuera`, `Anotaste el número ${c.ncf ?? ''}.`);
    case 'pendiente':
      return pendienteDeCompra(c, cual, nota, ecfActiva);
    case 'emitido':
      break;
  }
  const estado = c.ecf?.estado;
  if (estado === 'rechazado') {
    return vista(`${cual} ${nota ? 'rechazada' : 'rechazado'}`,
      `La DGII ${nota ? 'la' : 'lo'} rechazó. ${nota ? '' : 'Si es por el nombre o la cédula, corrígelos antes en la ficha del cliente. '}` +
      'Al reemitir sale con un número nuevo.', ['reemitir']);
  }
  if (estado === 'error_datos') {
    return vista(`${cual} con error`, `No se pudo enviar con los datos que tiene. ${
      nota ? 'Cuando se corrijan, reintenta.' : 'Corrige el nombre o la cédula en la ficha del cliente y reintenta.'} ` +
      'Si sigue igual, escríbenos.', ['reintentar']);
  }
  if (estado === 'sin_cupo') {
    return vista(`${cual} sin cupo`, 'No había cupo para enviarlo. Reintenta cuando tu plan lo permita.', ['reintentar']);
  }
  if (estado && ENVIANDO.includes(estado)) return vista(`${cual} en proceso`, 'Se está enviando a la DGII. No tienes que hacer nada.');
  if (estado && ACEPTADO.includes(estado)) return vista(`${cual} ${nota ? 'aceptada' : 'aceptado'}`);
  return vista(`${cual} ${nota ? 'emitida' : 'emitido'}`);
}

function pendienteDeCompra(c: ComprobanteCompra, cual: string, nota: boolean, ecfActiva: boolean): VistaDeCompra {
  const etiqueta = `${cual} pendiente`;
  switch (c.motivo) {
    case 'dgii':
      return vista(etiqueta, 'La DGII no respondió cuando se recibió el artículo. Vuelve a consultar: si la persona no es ' +
        'contribuyente, el comprobante sale en el momento.', ['consultar', 'anotar']);
    case 'externo':
      return vista(etiqueta, 'Anúlalo donde lo emitiste y anota aquí el número de la nota de crédito.', ['anotar']);
    case 'espera_original':
      return vista(`${cual} en espera`, 'Sale sola cuando la DGII acepte el comprobante de compra.');
    case 'sin_ecf':
      return ecfActiva
        ? vista(etiqueta, 'Tu empresa ya tiene activa la facturación electrónica: puedes emitirlo aquí.', ['emitir', 'anotar'])
        : vista(etiqueta, 'Tu empresa no tiene activa la facturación electrónica. Emítelo fuera de SellAlleS y anota aquí el número.', ['anotar']);
    default:
      return vista(etiqueta, `No quedaban números de ${nota ? 'nota de crédito (E34)' : 'comprobante de compra (E41)'}. ` +
        `Pide a la DGII el rango ${nota ? 'E34' : 'E41'} y envíale la autorización a SellAlleS; cuando esté cargado, emítelo.`, ['emitir', 'anotar']);
  }
}

/** Cada nota dentro del comprobante que modifica. Si hubo más de una, vale la que no se canceló. */
export function juntarNotas(filas: ComprobanteCompra[]): ComprobanteCompra[] {
  const notas = new Map<string, ComprobanteCompra>();
  for (const f of filas) {
    if (f.kind !== 'nota' || !f.modificaA) continue;
    const otra = notas.get(f.modificaA);
    if (!otra || otra.status === 'cancelado') notas.set(f.modificaA, f);
  }
  return filas.filter((f) => f.kind === 'compra').map((c) => {
    const nota = notas.get(c.id);
    return nota ? { ...c, nota } : c;
  });
}

/** Lo que se muestra junto a un artículo: su nota si volvió al cliente, o el comprobante. */
export function compraDelArticulo(c: ComprobanteCompra | undefined, tradeInId: string): ComprobanteCompra | undefined {
  const nota = c?.nota;
  return nota && nota.status !== 'cancelado' && nota.lineas.some((l) => l.tradeInId === tradeInId) ? nota : c;
}

/** Al anular la venta, qué pasa con el comprobante de lo recibido. null: nada que decir. */
export function avisoCompraAlAnular(c: ComprobanteCompra | undefined, vuelven: 'todos' | 'algunos' | 'ninguno'): string | null {
  if (!c || c.status === 'no_corresponde' || c.status === 'cancelado') return null;
  const elComprobante = `el comprobante de compra${c.ncf ? ` ${c.ncf}` : ''}`;
  if (vuelven === 'ninguno') {
    return c.status === 'pendiente'
      ? 'El artículo se queda en el negocio: su comprobante de compra sigue pendiente en Recibidos.'
      : `El artículo se queda en el negocio: ${elComprobante} sigue válido.`;
  }
  // Sin un comprobante que la DGII haya aceptado no hay nada que una nota pueda modificar.
  if (c.status === 'pendiente' || (c.ecf && SIN_VALER.includes(c.ecf.estado))) {
    return vuelven === 'todos'
      ? 'El comprobante de compra se cancela, sin nota de crédito.'
      : 'El comprobante de compra queda solo por los artículos que se quedan.';
  }
  if (c.status === 'externo') {
    const E = elComprobante[0].toUpperCase() + elComprobante.slice(1);
    return `${E} se emitió fuera: anúlalo allá y anota en Recibidos el número de la nota de crédito.`;
  }
  const por = vuelven === 'algunos' ? ', por los artículos que vuelven' : '';
  const cuando = c.ecf && ACEPTADO.includes(c.ecf.estado) ? '' : ', cuando la DGII acepte ese comprobante';
  return `Sale una nota de crédito electrónica (E34) por ${elComprobante}${por}${cuando}.`;
}

/** Al emitir uno de un mes que ya cerró. Fechas AAAA-MM-DD. */
export function avisoDeOtroMes(operadoEl: string, hoy: string): string | null {
  return operadoEl.slice(0, 7) < hoy.slice(0, 7)
    ? 'El artículo se recibió en un mes anterior. Antes de emitir el comprobante, consúltalo con tu contador.'
    : null;
}
