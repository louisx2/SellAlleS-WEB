// «Artículo como parte de pago»: tipos y cálculos puros del cobro.
// Regla de todo el módulo: `amountPaid` de una venta INCLUYE lo pagado con
// artículos (`tradeInTotal`). El dinero real sale de restarlo.
import type { VehicleExtraField } from '@/lib/types';

export type TradeInStatus = 'received' | 'for_sale' | 'discarded' | 'returned';

export type TradeInType = {
  id: string;
  name: string;
  /** Cómo se llama su identificador: IMEI, serie, chasis… */
  identifierLabel: string;
  extraFields: VehicleExtraField[];
  isVehicle: boolean;
  /** Exento de ITBIS: su comprobante de compra va sin ITBIS con cualquier regla. */
  itbisExempt: boolean;
  position: number;
  isActive: boolean;
};

/** Un artículo que se está recibiendo en el cobro (todavía sin guardar). */
export type TradeInDraft = {
  typeId?: string;
  name: string;
  identifier?: string;
  condition?: string;
  data: Record<string, string | number>;
  /** Lo que se le reconoce al cliente. Es lo que cuenta para el cobro. */
  value: number;
  /** Lo acordado: más que `value` si se le descontó el ITBIS o el ISR (ver `aplicarRegla`). */
  agreedValue?: number;
  /** De lo descontado, lo que es ISR. */
  isrDescontado?: number;
  notes?: string;
  photos: File[];
};

/** Un artículo recibido, como lo muestra el recibo. */
export type TradeInLine = { name: string; identifier?: string; value: number; agreedValue?: number; isrDescontado?: number };

const centavos = (n: number) => Math.round(n * 100);

/** De lo acordado, lo que se le descontó al cliente para la DGII; null = se le reconoció completo. */
export function descuentosDeRecibido(i: { value: number; agreedValue?: number; isrDescontado?: number }) {
  const acordado = i.agreedValue ?? i.value;
  const total = centavos(acordado) - centavos(i.value);
  if (total <= 0) return null;
  const isr = centavos(i.isrDescontado ?? 0);
  return { acordado, itbis: (total - isr) / 100, isr: isr / 100 };
}

export function totalRecibido(items: { value: number }[]): number {
  return items.reduce((s, i) => s + centavos(i.value), 0) / 100;
}

/** Lo que falta por pagar en dinero (o a crédito) después de los artículos. */
export function aCobrar(total: number, items: { value: number }[]): number {
  return Math.max(0, centavos(total) - centavos(totalRecibido(items))) / 100;
}

/** Dinero real que entró con la venta: sin la devuelta y sin los artículos. */
export function dineroDeLaVenta(s: { total: number; amountPaid: number; tradeInTotal?: number }): number {
  const pagado = Math.min(centavos(s.amountPaid), centavos(s.total));
  return Math.max(0, pagado - centavos(s.tradeInTotal ?? 0)) / 100;
}

export const FALTA_CEDULA = 'Sin la cédula no se puede recibir el artículo. Es la constancia de quién lo entregó.';

/** Por qué no se puede cobrar con estos artículos; null = se puede. `documento`: el de quien
 *  entrega, ya validado (`documentoDeEntrega`). */
export function errorDeRecibidos(items: TradeInDraft[], total: number, clienteId?: string, documento?: string | null): string | null {
  if (items.length === 0) return null;
  // '0' es el Cliente Genérico: no deja constancia de quién entregó el artículo.
  if (!clienteId || clienteId === '0') return 'Elige el cliente que entrega el artículo.';
  if (!documento) return FALTA_CEDULA;
  if (items.some((i) => !i.name.trim())) return 'Escribe la descripción del artículo recibido.';
  if (items.some((i) => !(i.value > 0))) return 'El valor del artículo debe ser mayor que cero.';
  if (centavos(totalRecibido(items)) > centavos(total)) {
    return 'El valor de los artículos recibidos no puede pasar del total de la venta.';
  }
  return null;
}

/** `amountPaid` de la venta: el dinero más los artículos. Es el único lugar donde se suman. */
export function pagadoDeLaVenta(dinero: number, items: { value: number }[]): number {
  return (centavos(dinero) + centavos(totalRecibido(items))) / 100;
}

/** A crédito o financiado tiene que quedar saldo. Sin artículos no opina: vale lo de siempre. */
export function errorDePlazo(items: { value: number }[], total: number, dinero: number): string | null {
  if (items.length === 0 || centavos(pagadoDeLaVenta(dinero, items)) < centavos(total)) return null;
  return 'El inicial cubre el total: cobra de contado.';
}

const limpio = (s?: string) => s?.trim() || null;

/** Los artículos como los recibe `create_sale_with_items` en `p_sale.trade_ins`. Las fotos van aparte. */
export function filasDeRecibidos(items: TradeInDraft[]) {
  return items.map((i) => ({
    type_id: i.typeId ?? null,
    name: i.name.trim(),
    identifier: limpio(i.identifier),
    condition: limpio(i.condition),
    data: i.data,
    value: i.value,
    agreed_value: i.agreedValue ?? i.value,
    notes: limpio(i.notes),
  }));
}

/** Lo escrito en el formulario de recibir (o de editar) un artículo. */
export type TextosDeRecibido = {
  name: string;
  identifier: string;
  condition: string;
  value: string;
  notes: string;
  data: Record<string, string>;
};

/** Los datos extra del tipo, con los números como números. */
export function datosDelTipo(
  campos: VehicleExtraField[],
  textos: Record<string, string>,
  parsear: (s: string) => number | undefined,
): { data: Record<string, string | number> } | { error: string } {
  const data: Record<string, string | number> = {};
  for (const c of campos) {
    const texto = (textos[c.key] ?? '').trim();
    if (!texto) continue;
    if (c.type === 'text') { data[c.key] = texto; continue; }
    const n = parsear(texto);
    if (n === undefined || Number.isNaN(n)) return { error: `${c.label}: escribe solo el número.` };
    data[c.key] = n;
  }
  return { data };
}

export function armarRecibido(
  f: TextosDeRecibido,
  tipo: TradeInType | undefined,
  photos: File[],
  parsear: (s: string) => number | undefined,
): { item: TradeInDraft; error?: undefined } | { error: string; item?: undefined } {
  if (!f.name.trim()) return { error: 'Escribe la descripción del artículo recibido.' };
  const value = parsear(f.value);
  if (value === undefined || !(value > 0)) return { error: 'El valor del artículo debe ser un número mayor que cero.' };
  if (Math.abs(value * 100 - centavos(value)) > 1e-6) return { error: 'El valor lleva hasta dos decimales.' };
  const extra = datosDelTipo(tipo?.extraFields ?? [], f.data, parsear);
  if ('error' in extra) return { error: extra.error };
  return {
    item: {
      typeId: tipo?.id,
      name: f.name.trim(),
      identifier: limpio(f.identifier) ?? undefined,
      condition: limpio(f.condition) ?? undefined,
      data: extra.data,
      value,
      notes: limpio(f.notes) ?? undefined,
      photos,
    },
  };
}

/** ¿La unidad que se puso en venta sigue ahí? Lo mismo que `trade_in_disponible` en la base. */
export function sigueDisponible(t: {
  status: TradeInStatus;
  branchId: string;
  product?: { stock: number; isActive: boolean; branchId?: string };
  vehicle?: { status: string; branchId?: string };
}): boolean {
  if (t.status !== 'for_sale') return false;
  if (t.vehicle) return t.vehicle.status === 'disponible' && t.vehicle.branchId === t.branchId;
  return !!t.product && t.product.isActive && t.product.stock >= 1 && t.product.branchId === t.branchId;
}

/** Para los desgloses por método: lo que va en el método de la venta y lo que fue artículo. */
export function dineroPorMetodo(s: { paymentMethod: string; total: number; tradeInTotal?: number }) {
  const articulo = Math.min(s.tradeInTotal ?? 0, s.total);
  return { metodo: s.paymentMethod, dinero: (centavos(s.total) - centavos(articulo)) / 100, articulo };
}

/** Lo que recibe el cliente si se anula la venta: los artículos que siguen aquí y el dinero,
 *  con el valor de los que ya no están. */
export function devolucionAlAnular(
  items: { name: string; value: number; vuelveArticulo: boolean }[],
  dineroCobrado: number,
  formatear: (n: number) => string,
): { dinero: number; texto: string } {
  const vuelven = items.filter((i) => i.vuelveArticulo);
  const faltan = items.filter((i) => !i.vuelveArticulo);
  const dinero = pagadoDeLaVenta(dineroCobrado, faltan);
  const partes = vuelven.map((i) => `«${i.name}»`);
  if (dinero > 0) partes.push(formatear(dinero));
  const ultima = partes[partes.length - 1] ?? '';
  const lista = partes.length > 1 ? `${partes.slice(0, -1).join(', ')} y ${ultima}` : ultima;
  if (faltan.length === 0) return { dinero, texto: lista ? `Se devuelve ${lista}.` : '' };
  const avisos = faltan.map((i) => `«${i.name}» ya no está disponible: se devuelve su valor, ${formatear(i.value)}.`);
  return { dinero, texto: `${avisos.join(' ')} En total se devuelve ${lista}.` };
}

/** El dato que ya se escribió con alguno de esos nombres (exacto, o como palabra de la clave). */
export function datoParecido(data: Record<string, string | number>, nombres: string[]): string {
  const claves = Object.keys(data);
  const clave = claves.find((k) => nombres.includes(k)) ?? claves.find((k) => k.split('_').some((p) => nombres.includes(p)));
  return clave === undefined ? '' : String(data[clave]);
}

/** Lo que el cliente entregó en dinero, con la devuelta. Al anular, `amountPaid` baja a cero y `tradeInTotal` queda. */
export function pagadoEnDinero(s: { amountPaid: number; tradeInTotal?: number }): number {
  return Math.max(0, centavos(s.amountPaid) - centavos(s.tradeInTotal ?? 0)) / 100;
}
