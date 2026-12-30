// Comprobante de Compras (E41): lo que la empresa emite cuando le compra o le paga a una
// persona que no es contribuyente. Aquí está lo puro: cuánto ITBIS e ISR lleva, a quién
// le toca y cuándo se avisa de los pendientes.
//
// La base repite las cuentas (`compra_calcular`, `compra_calcular_pago`, `compra_calcular_recibido`,
// `compra_situacion`) y no guarda si no coinciden: si cambias algo aquí, cámbialo allá. Node carga este archivo quitando
// los tipos: solo puede tener `import type`.

import type { TradeInDraft } from './parte-de-pago';
import type { RespuestaRnc } from './rnc';
import type { EcfDocumento, EcfEstado } from './types';

/** Qué hace la empresa con el ITBIS que tiene que retener:
 *  - `empresa`: lo asume ella, aparte de lo acordado (de fábrica);
 *  - `descuento`: sale de lo acordado, y al cliente se le reconoce el resto;
 *  - `sin_itbis`: no lo aplica. */
export type ReglaItbis = 'empresa' | 'descuento' | 'sin_itbis';

/** De dónde sale el ISR de un vehículo que se recibe como parte de pago. De fábrica, `empresa`. */
export type ReglaIsr = 'empresa' | 'descuento' | 'no_retener';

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
export function reglaQueAplica<R extends ReglaItbis | ReglaIsr>(regla: R, situacion: SituacionDgii): R | 'empresa' | null {
  if (situacion === 'no_registrado') return regla;
  if (situacion === 'sin_respuesta') return regla === 'descuento' ? 'empresa' : regla;
  return null;
}

// ---------------------------------------------------------------------------
// Gastos y Cuentas por Pagar: lo que se le paga a una persona sin RNC
// ---------------------------------------------------------------------------

export type Concepto = 'bien' | 'matricula' | 'tecnico' | 'profesional' | 'alquiler';

/** Qué se retiene de ISR según lo que se paga (Ley 30-26, art. 17; Reglamento 139-98, art. 70),
 *  y el tipo de gasto del 606 que se sugiere (casilla 3). La base repite las tasas en
 *  `compra_tasa_isr`; el tipo de retención del 606 está en dgii-606.ts. */
export const CONCEPTOS: { valor: Concepto; nombre: string; ayuda: string; tasa: number; servicio: boolean; tipoGasto: string }[] = [
  { valor: 'bien', nombre: 'Mercancía u otro bien', ayuda: 'No lleva retención de ISR.', tasa: 0, servicio: false, tipoGasto: '09' },
  { valor: 'matricula', nombre: 'Vehículo, motor u otro bien con matrícula', ayuda: 'Lleva 3 % de ISR.', tasa: 3, servicio: false, tipoGasto: '10' },
  { valor: 'tecnico', nombre: 'Trabajo técnico o manual', ayuda: 'Plomería, transporte, limpieza, albañilería y otros parecidos. Lleva 3 % de ISR.', tasa: 3, servicio: true, tipoGasto: '02' },
  { valor: 'profesional', nombre: 'Servicio profesional o comisión', ayuda: 'Abogacía, diseño, asesoría, comisiones por ventas. Lleva 15 % de ISR.', tasa: 15, servicio: true, tipoGasto: '02' },
  { valor: 'alquiler', nombre: 'Alquiler', ayuda: 'Lleva 15 % de ISR. El de una vivienda está exento de ITBIS.', tasa: 15, servicio: true, tipoGasto: '03' },
];
export const conceptoDe = (c: Concepto) => CONCEPTOS.find((x) => x.valor === c) ?? CONCEPTOS[0];

export const rotuloIsr = (tasa: number) => `Retención de ISR (${tasa} %)`;

/** `total` es lo que le cuesta a la empresa; `neto`, lo que recibe la persona, y `dgii`, lo retenido. */
export type Pago = { base: number; itbis: number; isr: number; total: number; neto: number; dgii: number };

/** Cuánto se le paga a la persona y cuánto a la DGII. Cada monto es una línea del comprobante y se
 *  redondea por separado. `asumido`: la persona ya recibió ese monto completo, y lo retenido lo
 *  pone la empresa (también el ITBIS, aunque su regla sea descontarlo). */
export function calcularPago(montos: number[], o: { regla: ReglaItbis; exento: boolean; tasa: number; asumido: boolean }): Pago {
  const regla = o.asumido && o.regla === 'descuento' ? 'empresa' : o.regla;
  let base = 0;
  let itbis = 0;
  let isr = 0;
  for (const m of montos) {
    if (o.asumido) {
      const pagado = centavos(m);
      const b = Math.round(pagado / (1 - o.tasa / 100));
      base += b;
      isr += b - pagado;
      itbis += centavos(calcularCompra(b / 100, regla, o.exento).itbis);
    } else {
      const c = calcularCompra(m, regla, o.exento);
      const b = centavos(c.base);
      base += b;
      isr += Math.round((b * o.tasa) / 100);
      itbis += centavos(c.itbis);
    }
  }
  return { base: base / 100, itbis: itbis / 100, isr: isr / 100, total: (base + itbis) / 100, neto: (base - isr) / 100, dgii: (itbis + isr) / 100 };
}

/** Cantidad por costo, al centavo y como la base (en coma flotante, 1.005 bajaría a 1.00). */
export const montoDeLinea = (cantidad: number, costo: number) =>
  Math.round((Math.round(cantidad * 1000) * Math.round(costo * 10000)) / 100000) / 100;

/** Retienen ISR las sociedades y los negocios de único dueño, no las personas físicas. */
export const retieneIsrDeFabrica = (rnc: string | undefined) => (rnc ?? '').replace(/\D/g, '').length === 9;

/** Por qué todavía no se puede guardar, para decirlo junto al botón apagado. */
export function loQueFalta(o: {
  cedula: string | null; concepto: Concepto | undefined; fecha: string; hayMonto: boolean; situacion: SituacionDgii;
}): string | null {
  if (o.situacion === 'contribuyente') return 'Esta persona te da su factura: elige «Me dio su factura».';
  const faltan = [!o.cedula && 'la cédula', !o.fecha && 'la fecha', !o.concepto && 'qué le pagas', !o.hayMonto && 'el monto'].filter(Boolean);
  if (faltan.length > 0) {
    const ultimo = faltan.pop();
    return `Falta ${faltan.length > 0 ? `${faltan.join(', ')} y ` : ''}${ultimo}.`;
  }
  return o.situacion === 'consultando' ? 'Esperando la respuesta de la DGII…' : null;
}

/** Lo que se le dice a quien registra el gasto o la factura. `hayNumeros` null: todavía no se sabe. */
export function avisoDePersona(
  situacion: SituacionDgii,
  o: { ecfActiva: boolean; hayNumeros: boolean | null },
): { tono: 'ok' | 'aviso'; texto: string } | null {
  switch (situacion) {
    case 'contribuyente':
      return { tono: 'aviso', texto: 'Esta persona está registrada en la DGII: le toca a ella darte su factura. Elige «Me dio su factura».' };
    case 'sin_respuesta':
      return { tono: 'aviso', texto: 'La DGII no respondió. Puedes guardar: el comprobante queda pendiente.' };
    case 'no_registrado':
      if (!o.ecfActiva) {
        return { tono: 'aviso', texto: 'Tu empresa no tiene activa la facturación electrónica. Puedes guardar: el comprobante queda pendiente.' };
      }
      return o.hayNumeros === false
        ? { tono: 'aviso', texto: 'No quedan números de comprobante de compra. Puedes guardar: queda pendiente.' }
        : { tono: 'ok', texto: 'No es contribuyente: el comprobante lo emitimos nosotros.' };
    default:
      return null;
  }
}

/** Un artículo recibido como parte de pago: `neto` es lo que se le reconoce al cliente. Si el ISR
 *  lo pone la empresa, el cliente recibe lo mismo que sin él, y la base sube. */
export function calcularRecibido(acordado: number, o: { regla: ReglaItbis; exento: boolean; tasa: number; isr: ReglaIsr }): Pago {
  const tasa = o.isr === 'no_retener' ? 0 : o.tasa;
  const asumido = o.isr === 'empresa' && tasa > 0;
  const monto = asumido ? calcularCompra(acordado, o.regla, o.exento).reconocido : acordado;
  return calcularPago([monto], { regla: o.regla, exento: o.exento, tasa, asumido });
}

/** Los artículos como se cobran: `value` es lo reconocido y `agreedValue`, lo que se escribió. */
export function aplicarRegla(
  items: TradeInDraft[],
  o: { regla: ReglaItbis; isr: ReglaIsr; situacion: SituacionDgii; tiposExentos: Set<string>; tiposVehiculo: Set<string> },
): TradeInDraft[] {
  const regla = reglaQueAplica(o.regla, o.situacion);
  const isr = reglaQueAplica(o.isr, o.situacion) ?? 'no_retener';
  const es = (tipos: Set<string>, i: TradeInDraft) => !!i.typeId && tipos.has(i.typeId);
  return items.map((i) => {
    const p = regla && calcularRecibido(i.value, {
      regla, isr, exento: es(o.tiposExentos, i), tasa: conceptoDe(es(o.tiposVehiculo, i) ? 'matricula' : 'bien').tasa,
    });
    return { ...i, agreedValue: i.value, value: p ? p.neto : i.value, isrDescontado: p && isr === 'descuento' ? p.isr : 0 };
  });
}

/** Lo que le costó a la empresa un artículo recibido: la base de su comprobante, que incluye el
 *  ISR lo ponga quien lo ponga. Con este costo entra al inventario (`trade_in_poner_en_venta`). */
export const costoDelRecibido = (r: { id: string; value: number; compra?: ComprobanteCompra }): number =>
  r.compra?.lineas.find((l) => l.tradeInId === r.id)?.base ?? r.value;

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

/** `tradeInId`: el artículo recibido, si salió de una venta. */
export type LineaDeCompra = { tradeInId?: string; nombre: string; acordado: number; base: number; itbis: number; isr: number };

/** De dónde salió: lo recibido en una venta, un gasto o una factura de Cuentas por Pagar. */
export type OrigenCompra = 'venta' | 'gasto' | 'factura';

/** Un comprobante de compra (E41), o la nota de crédito que lo modifica (E34). */
export type ComprobanteCompra = {
  id: string;
  kind: 'compra' | 'nota';
  status: EstadoCompra;
  motivo?: MotivoCompra;
  ncf?: string;
  origen: OrigenCompra;
  saleId?: string;
  expenseId?: string;
  supplierInvoiceId?: string;
  sucursalId: string;
  documento: string;
  nombre: string;
  lineas: LineaDeCompra[];
  concepto: Concepto;
  base: number;
  itbis: number;
  itbisRetenido: number;
  /** Lo que se le retuvo de ISR, y la tasa (%) de ese día. */
  isr: number;
  tasaIsr: number;
  total: number;
  /** Códigos del 606: tipo de gasto (casilla 3) y forma de pago (23). */
  tipoGasto: string;
  formaPago: string;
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

/** Todavía vale o puede valer: mientras tanto no se edita ni se elimina su gasto o su factura. */
export const estaVivo = (c: ComprobanteCompra | undefined): c is ComprobanteCompra =>
  !!c && (c.status === 'pendiente' || c.status === 'emitido' || c.status === 'externo');

/** La sección de cada uno, que es también la que da el permiso para resolverlo o anularlo. */
export const SECCION_DE_COMPRA: Record<OrigenCompra, { nombre: string; permiso: 'trade-in' | 'expenses' | 'payables'; ruta: string }> = {
  venta: { nombre: 'Recibidos', permiso: 'trade-in', ruta: '/recibidos' },
  gasto: { nombre: 'Gastos', permiso: 'expenses', ruta: '/expenses' },
  factura: { nombre: 'Cuentas por Pagar', permiso: 'payables', ruta: '/payables' },
};

/** Las secciones de `origenes` y cuántos hay en cada una. */
export const porSeccion = (origenes: OrigenCompra[]) =>
  (Object.keys(SECCION_DE_COMPRA) as OrigenCompra[])
    .map((origen) => ({ origen, ...SECCION_DE_COMPRA[origen], cuantos: origenes.filter((o) => o === origen).length }))
    .filter((s) => s.cuantos > 0);

/** Dónde se corrige el nombre o la cédula. Un gasto no tiene ficha: se hace de nuevo. */
const DONDE_CORREGIR: Record<OrigenCompra, string> = {
  venta: 'corrígelos antes en la ficha del cliente',
  factura: 'corrígelos antes en la ficha del suplidor',
  gasto: 'anula el gasto y regístralo de nuevo',
};
const LE_TOCA_A_ELLA: Record<OrigenCompra, string> = {
  venta: 'Pídesela.',
  gasto: 'Pídesela y anótala editando el gasto.',
  factura: 'Pídesela y anótala aquí abajo.',
};

/** Cómo está un comprobante (o su nota). `ecfActiva`: uno que quedó pendiente por no tener
 *  facturación electrónica ya se puede emitir si la empresa la activó después. */
export function estadoDeCompra(c: ComprobanteCompra, ecfActiva = false): VistaDeCompra {
  const nota = c.kind === 'nota';
  const cual = nota ? 'Nota de crédito' : 'Comprobante';
  const origen = c.origen ?? 'venta';
  switch (c.status) {
    case 'no_corresponde':
      return vista('Sin comprobante', `Esta persona está registrada en la DGII: le toca a ella darte su factura. ${LE_TOCA_A_ELLA[origen]}`);
    case 'cancelado':
      return vista(`${cual} ${nota ? 'cancelada' : 'cancelado'}`, nota
        ? 'La DGII no aceptó el comprobante que esta nota modificaba, así que ya no hace falta.'
        : `${origen === 'venta' ? 'Los artículos volvieron al cliente' : 'Se anuló'} antes de que hubiera un comprobante válido.`);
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
      `La DGII ${nota ? 'la' : 'lo'} rechazó. ${nota ? '' : `Si es por el nombre o la cédula, ${DONDE_CORREGIR[origen]}. `}` +
      'Al reemitir sale con un número nuevo.', ['reemitir']);
  }
  if (estado === 'error_datos') {
    return vista(`${cual} con error`, `No se pudo enviar con los datos que tiene. ${
      nota ? 'Cuando se corrijan, reintenta.' : `Si es por el nombre o la cédula, ${DONDE_CORREGIR[origen]}. Si no, reintenta.`} ` +
      'Si sigue igual, escríbenos.', ['reintentar']);
  }
  if (estado === 'sin_cupo') {
    return vista(`${cual} sin cupo`, 'No había cupo para enviarlo. Reintenta cuando tu plan lo permita.', ['reintentar']);
  }
  if (estado && ENVIANDO.includes(estado)) return vista(`${cual} en proceso`, 'Se está enviando a la DGII. No tienes que hacer nada.');
  if (estado && ACEPTADO.includes(estado)) return vista(`${cual} ${nota ? 'aceptada' : 'aceptado'}`);
  return vista(`${cual} ${nota ? 'emitida' : 'emitido'}`);
}

/** ¿Alguien tiene que hacer algo con él o con su nota? */
export const porResolver = (c: ComprobanteCompra | undefined): boolean =>
  !!c && (estadoDeCompra(c).porResolver || porResolver(c.nota));

function pendienteDeCompra(c: ComprobanteCompra, cual: string, nota: boolean, ecfActiva: boolean): VistaDeCompra {
  const etiqueta = `${cual} pendiente`;
  switch (c.motivo) {
    case 'dgii':
      return vista(etiqueta, 'La DGII no respondió en su momento. Vuelve a consultar: si la persona no es ' +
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

/** El comprobante de un gasto o una factura: el vigente o, si no queda ninguno, el último.
 *  `filas` son los suyos y sus notas, del más viejo al más nuevo. */
export function laQueVale(filas: ComprobanteCompra[]): ComprobanteCompra | undefined {
  const compras = juntarNotas(filas);
  return compras.find(estaVivo) ?? compras[compras.length - 1];
}

/** Lo que se muestra junto a un artículo: su nota si volvió al cliente, o el comprobante. */
export function compraDelArticulo(c: ComprobanteCompra | undefined, tradeInId: string): ComprobanteCompra | undefined {
  const nota = c?.nota;
  return nota && nota.status !== 'cancelado' && nota.lineas.some((l) => l.tradeInId === tradeInId) ? nota : c;
}

const nombreDelComprobante = (c: ComprobanteCompra) => `el comprobante de compra${c.ncf ? ` ${c.ncf}` : ''}`;
/** Sin un comprobante que la DGII haya aceptado no hay nada que una nota pueda modificar. */
const seCancelaSinNota = (c: ComprobanteCompra) => c.status === 'pendiente' || (!!c.ecf && SIN_VALER.includes(c.ecf.estado));
const saleUnaNota = (c: ComprobanteCompra, por = '') =>
  `Sale una nota de crédito electrónica (E34) por ${nombreDelComprobante(c)}${por}${
    c.ecf && ACEPTADO.includes(c.ecf.estado) ? '' : ', cuando la DGII acepte ese comprobante'}.`;
const anularFuera = (c: ComprobanteCompra, donde: string) => {
  const cual = nombreDelComprobante(c);
  return `${cual[0].toUpperCase()}${cual.slice(1)} se emitió fuera: anúlalo allá y anota ${donde} el número de la nota de crédito.`;
};

/** Al anular un gasto o una factura, qué pasa con su comprobante. */
export function avisoAlAnularCompra(c: ComprobanteCompra): string {
  if (seCancelaSinNota(c)) return 'El comprobante de compra se cancela, sin nota de crédito.';
  return c.status === 'externo' ? anularFuera(c, 'aquí') : saleUnaNota(c);
}

/** Al anular la venta, qué pasa con el comprobante de lo recibido. null: nada que decir. */
export function avisoCompraAlAnular(c: ComprobanteCompra | undefined, vuelven: 'todos' | 'algunos' | 'ninguno'): string | null {
  if (!c || c.status === 'no_corresponde' || c.status === 'cancelado') return null;
  if (vuelven === 'ninguno') {
    return c.status === 'pendiente'
      ? 'El artículo se queda en el negocio: su comprobante de compra sigue pendiente en Recibidos.'
      : `El artículo se queda en el negocio: ${nombreDelComprobante(c)} sigue válido.`;
  }
  if (seCancelaSinNota(c)) {
    return vuelven === 'todos'
      ? 'El comprobante de compra se cancela, sin nota de crédito.'
      : 'El comprobante de compra queda solo por los artículos que se quedan.';
  }
  if (c.status === 'externo') return anularFuera(c, 'en Recibidos');
  return saleUnaNota(c, vuelven === 'algunos' ? ', por los artículos que vuelven' : '');
}

/** Al emitir uno de un mes que ya cerró. Fechas AAAA-MM-DD. */
export function avisoDeOtroMes(operadoEl: string, hoy: string): string | null {
  return operadoEl.slice(0, 7) < hoy.slice(0, 7)
    ? 'Es de un mes anterior. Antes de emitir el comprobante, consúltalo con tu contador.'
    : null;
}
