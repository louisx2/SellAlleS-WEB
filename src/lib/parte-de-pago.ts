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
  value: number;
  notes?: string;
  photos: File[];
};

/** Un artículo recibido, como lo muestra el recibo. */
export type TradeInLine = { name: string; identifier?: string; value: number };

const centavos = (n: number) => Math.round(n * 100);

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

/** Por qué no se puede cobrar con estos artículos; null = se puede. */
export function errorDeRecibidos(items: TradeInDraft[], total: number, clienteId?: string): string | null {
  if (items.length === 0) return null;
  // '0' es el Cliente Genérico: no deja constancia de quién entregó el artículo.
  if (!clienteId || clienteId === '0') return 'Elige el cliente que entrega el artículo.';
  if (items.some((i) => !i.name.trim())) return 'Escribe la descripción del artículo recibido.';
  if (items.some((i) => !(i.value > 0))) return 'El valor del artículo debe ser mayor que cero.';
  if (centavos(totalRecibido(items)) > centavos(total)) {
    return 'El valor de los artículos recibidos no puede pasar del total de la venta.';
  }
  return null;
}
