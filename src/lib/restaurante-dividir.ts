// Restaurante: una cuenta que se cobra en varias partes. Reglas puras de lo pagado,
// lo que falta y cómo repartir en partes iguales. Las cantidades se suman en milésimas
// (o centésimas) enteras para no arrastrar flotantes.
import type { PedidoCobrado } from '@/lib/restaurante';
import type { RestaurantOrderItem, RestaurantOrderSale } from '@/lib/types';

export const MAX_PARTES = 20;

const lineasDe = (items: any[]) => items.map((i) => ({
  itemId: i.restaurant_item_id as string, quantity: Number(i.quantity),
  saleItemId: i.id as string | undefined, returnedQuantity: Number(i.returned_quantity ?? 0),
}));

/** El pedido con sus ventas, sus montos (y lo devuelto de ellos) y sus líneas de platos:
 *  lo que hace falta para saber lo pagado y lo que falta de cada plato. Se pide siempre con
 *  `.not(LINEAS_DE_LA_HABITACION, 'is', null)`. */
export const PEDIDO_CON_VENTAS =
  '*, sales(id, ncf, created_at, cancelled_at, subtotal, itbis_amount, propina_legal, total, ' +
  'returned_total, returned_subtotal, returned_itbis, returned_propina, ' +
  'sale_items(id, restaurant_item_id, quantity, returned_quantity)), ' +
  // Lo cobrado con la habitación: el reparto del pedido, sin el total de la factura.
  'restaurant_room_sales(subtotal, itbis_amount, propina_legal, total, ' +
  'returned_total, returned_subtotal, returned_itbis, returned_propina, ' +
  'sales(id, ncf, created_at, cancelled_at, ' +
  'sale_items(id, restaurant_item_id, quantity, returned_quantity, restaurant_order_items(order_id))))';

/** De la factura de la habitación solo llegan las líneas que son platos: las noches y lo demás de
 *  la cuenta no viajan al navegador. Es un filtro de columna sobre un embed sin `!inner`: no quita
 *  la venta ni el pedido del resultado. */
export const LINEAS_DE_LA_HABITACION = 'restaurant_room_sales.sales.sale_items.restaurant_item_id';

/** Las ventas de un pedido tal como las trae `PEDIDO_CON_VENTAS`, por fecha y con las anuladas:
 *  las del Restaurante (`sales`, una por parte cobrada) y las facturas de habitación
 *  (`restaurant_room_sales`). De una de habitación el pedido solo trae lo suyo: los montos del
 *  reparto y las líneas de sus platos (la factura lleva además las noches y otros pedidos).
 *  Los montos (`totals`) vienen si el embed trae `total`, y las líneas si trae `sale_items`. */
export function ventasDelPedido(r: any): RestaurantOrderSale[] {
  const propias: any[] = Array.isArray(r.sales) ? r.sales : r.sales ? [r.sales] : [];
  const filas = [
    ...propias.map((s) => ({ venta: s, reparto: null as any })),
    // Sin la factura (no se pudo leer) no se sabe si sigue viva: no cuenta.
    ...((r.restaurant_room_sales ?? []) as any[]).filter((x) => x.sales).map((x) => ({ venta: x.sales, reparto: x })),
  ].sort((a, b) => String(a.venta.created_at ?? '').localeCompare(String(b.venta.created_at ?? '')));

  return filas.map(({ venta: s, reparto }) => {
    const de = reparto ?? s;
    const items: any[] | undefined = Array.isArray(s.sale_items)
      ? s.sale_items.filter((i: any) => i.restaurant_item_id
        && (!reparto || i.restaurant_order_items?.order_id === r.id))
      : undefined;
    return {
      id: s.id,
      createdAt: new Date(s.created_at),
      cancelled: !!s.cancelled_at,
      ncf: s.ncf ?? null,
      totals: de.total != null ? {
        subtotal: Number(de.subtotal), itbisAmount: Number(de.itbis_amount),
        propinaLegal: Number(de.propina_legal ?? 0), total: Number(de.total),
      } : undefined,
      // Lo devuelto de la venta (4C), que `sumaDeVentas` resta de `totals`.
      devuelto: de.total != null ? {
        subtotal: Number(de.returned_subtotal ?? 0), itbisAmount: Number(de.returned_itbis ?? 0),
        propinaLegal: Number(de.returned_propina ?? 0), total: Number(de.returned_total ?? 0),
      } : undefined,
      lineas: items && lineasDe(items),
      ...(reparto ? { habitacion: true as const } : {}),
    };
  });
}

/** Si algo del pedido se cobró con la habitación: las ventas vivas, cada una con su comprobante y
 *  lo suyo (sin lo devuelto). `todo` = no hubo ninguna parte cobrada en el Restaurante. */
export function cobroConHabitacion(ventas: RestaurantOrderSale[]) {
  const vivas = ventas.filter((v) => !v.cancelled);
  if (!vivas.some((v) => v.habitacion)) return undefined;
  return {
    todo: vivas.every((v) => v.habitacion),
    comprobantes: vivas.map((v) => ({
      id: v.id, ncf: v.ncf ?? null, habitacion: !!v.habitacion, total: sumaDeVentas([v]).total,
    })),
  };
}

/** ¿Lo que falta por cobrar suma más de RD$0? Un pedido en cero no se carga a la habitación. */
export function hayQueCargar(
  items: Pick<RestaurantOrderItem, 'id' | 'status' | 'quantity' | 'unitPrice'>[], ventas: VentaConLineas[],
): boolean {
  const falta = faltaPorPlato(items, ventas);
  return items.some((i) => Math.round((falta.get(i.id) ?? 0) * i.unitPrice * 100) > 0);
}

export type LineaDeParte = { itemId: string; quantity: number };

type VentaConLineas = Pick<RestaurantOrderSale, 'cancelled' | 'lineas' | 'totals'>;
type PlatoMinimo = Pick<RestaurantOrderItem, 'id' | 'status' | 'quantity'>;

const milesimas = (n: number) => Math.round(n * 1000);

/** Lo cobrado por plato en las ventas vivas (menos lo devuelto), en orden de aparición. */
export function pagadoPorPlato(ventas: VentaConLineas[]): Map<string, number> {
  const acc = new Map<string, number>();
  for (const v of ventas) {
    if (v.cancelled) continue;
    for (const l of v.lineas ?? []) acc.set(l.itemId, (acc.get(l.itemId) ?? 0) + milesimas(l.quantity) - milesimas(l.returnedQuantity ?? 0));
  }
  return new Map([...acc].map(([id, m]) => [id, m / 1000]));
}

/** Lo que falta por cobrar de cada plato no anulado (siempre ≥ 0), en el orden de `items`. */
export function faltaPorPlato(items: PlatoMinimo[], ventas: VentaConLineas[]): Map<string, number> {
  const pagado = pagadoPorPlato(ventas);
  const falta = new Map<string, number>();
  for (const it of items) {
    if (it.status === 'void') continue;
    const m = milesimas(it.quantity) - milesimas(pagado.get(it.id) ?? 0);
    falta.set(it.id, Math.max(0, m) / 1000);
  }
  return falta;
}

export function faltaAlgo(items: PlatoMinimo[], ventas: VentaConLineas[]): boolean {
  for (const q of faltaPorPlato(items, ventas).values()) if (q > 0) return true;
  return false;
}

export const hayPartesCobradas = (ventas: Pick<RestaurantOrderSale, 'cancelled'>[]): boolean =>
  ventas.some((v) => !v.cancelled);

/** Suma de los montos de las ventas vivas menos lo devuelto de ellas, a 2 decimales. */
export function sumaDeVentas(ventas: Pick<RestaurantOrderSale, 'cancelled' | 'totals' | 'devuelto'>[]) {
  let subtotal = 0, itbisAmount = 0, propinaLegal = 0, total = 0;
  const c = (n: number) => Math.round(n * 100);
  for (const v of ventas) {
    if (v.cancelled || !v.totals) continue;
    const d = v.devuelto;
    subtotal += c(v.totals.subtotal) - c(d?.subtotal ?? 0);
    itbisAmount += c(v.totals.itbisAmount) - c(d?.itbisAmount ?? 0);
    propinaLegal += c(v.totals.propinaLegal) - c(d?.propinaLegal ?? 0);
    total += c(v.totals.total) - c(d?.total ?? 0);
  }
  return { subtotal: subtotal / 100, itbisAmount: itbisAmount / 100, propinaLegal: propinaLegal / 100, total: total / 100 };
}

/** Los pedidos pagados, como los piden los reportes por camarero: cada uno una vez, con la suma
 *  de sus ventas vivas (partes del Restaurante y facturas de habitación) sin lo devuelto. Uno sin
 *  ninguna venta no sale. */
export function pedidosCobrados(
  filas: any[],
): (Omit<PedidoCobrado, 'sale'> & { sale: PedidoCobrado['sale'] & { propinaLegal: number } })[] {
  return filas.flatMap((p) => {
    const ventas = ventasDelPedido(p);
    if (!ventas.length) return [];
    const suma = sumaDeVentas(ventas);
    return [{
      staffId: p.staff_id,
      commissionRate: p.commission_rate,
      sale: {
        total: suma.total, itbisAmount: suma.itbisAmount, propinaLegal: suma.propinaLegal,
        cancelled: !hayPartesCobradas(ventas),
      },
    }];
  });
}

/** Reparte lo que falta en `partes` partes casi iguales y devuelve la primera: cantidades
 *  a 2 decimales y el resto de centésimas va a los platos que dejen el monto más cerca
 *  de la parte ideal (los más caros primero). */
export function parteIgual(
  lineas: { itemId: string; falta: number; precio: number }[],
  partes: number,
): LineaDeParte[] {
  const conFalta = lineas.filter((l) => l.falta > 0);
  if (partes <= 1) return conFalta.map((l) => ({ itemId: l.itemId, quantity: l.falta }));
  const ideal = conFalta.reduce((s, l) => s + l.falta * l.precio, 0) / partes;
  const filas = lineas.map((l) => {
    const c = Math.round(l.falta * 100);
    const q = Math.floor(c / partes);
    return { ...l, cent: q, resto: c - q * partes };
  });
  let monto = filas.reduce((s, f) => s + (f.cent / 100) * f.precio, 0);
  const candidatas = filas.filter((f) => f.resto > 0).sort((a, b) => b.precio - a.precio);
  for (const f of candidatas) {
    if (Math.abs(monto + 0.01 * f.precio - ideal) < Math.abs(monto - ideal)) {
      f.cent += 1;
      monto += 0.01 * f.precio;
    }
  }
  return filas.filter((f) => f.cent > 0).map((f) => ({ itemId: f.itemId, quantity: f.cent / 100 }));
}

/** Partes iguales: cuántas quedan después de cobrar una de `partes`. 1 es «la última
 *  parte» (se cobra todo lo que falta); null, ya no queda ninguna. */
export const partesQueQuedan = (partes: number): number | null => (partes - 1 >= 1 ? partes - 1 : null);

/** Mensaje de por qué la parte no sirve, o null si está bien. */
export function validarParte(parte: LineaDeParte[], falta: Map<string, number>): string | null {
  const con = parte.filter((l) => l.quantity > 0);
  if (!con.length) return 'Elige al menos un plato.';
  if (con.some((l) => Math.abs(l.quantity * 100 - Math.round(l.quantity * 100)) > 1e-6)) {
    return 'La DGII acepta 2 decimales en la cantidad.';
  }
  if (con.some((l) => Math.round(l.quantity * 100) > Math.round((falta.get(l.itemId) ?? 0) * 100))) {
    return 'Esa cantidad pasa de lo que falta.';
  }
  return null;
}
