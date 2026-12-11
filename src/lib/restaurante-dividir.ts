// Restaurante: una cuenta que se cobra en varias partes. Reglas puras de lo pagado,
// lo que falta y cómo repartir en partes iguales. Las cantidades se suman en milésimas
// (o centésimas) enteras para no arrastrar flotantes.
import type { RestaurantOrderItem, RestaurantOrderSale } from '@/lib/types';

export const MAX_PARTES = 20;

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
