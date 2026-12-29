// Devolución parcial de una venta de contado (4C). Funciones puras: sin base y
// sin imports de valor, para que las pruebas de Node las carguen tal cual.
import type { CartItem, Sale } from '@/lib/types';

// Igual que isUuid de utils.ts; se copia aquí para no arrastrar imports.
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Las cantidades llevan hasta 3 decimales: se restan en milésimas enteras.
const aMilesimas = (n: number) => Math.round(n * 1000);
const aDinero = (n: number) => Math.round(n * 100) / 100;

/** Lo que queda por devolver de una línea (cantidad − lo ya devuelto). */
export function porDevolver(item: { quantity: number; returnedQuantity?: number }): number {
  return Math.max(0, aMilesimas(item.quantity) - aMilesimas(item.returnedQuantity ?? 0)) / 1000;
}

/**
 * La cantidad escrita en «Devolver artículos»: hasta 3 decimales, como la cantidad de
 * la línea (lo de más se corta, no se redondea hacia arriba), y nunca más de `tope`
 * (lo que queda por devolver). null si no es un número válido.
 */
export function cantidadEscrita(valor: string, tope: number): number | null {
  const n = Number(valor);
  if (valor.trim() === '' || !Number.isFinite(n) || n < 0) return null;
  // El 1e-6 evita que 1.005 (1004.999… milésimas en coma flotante) se corte a 1.004.
  return Math.min(Math.floor(n * 1000 + 1e-6), aMilesimas(tope)) / 1000;
}

/**
 * Después de un error sin respuesta clara (la red, una respuesta perdida): ¿bajó lo
 * que queda de alguna de las líneas pedidas entre `antes` y `despues`? Si bajó, la
 * devolución pudo guardarse y lo mismo no se vuelve a mandar.
 */
export function bajoLoQueQueda(
  antes: Pick<Sale, 'items'>,
  despues: Pick<Sale, 'items'>,
  pedidas: { saleItemId: string }[],
): boolean {
  const queda = (s: Pick<Sale, 'items'>, id: string) => {
    const linea = s.items.find((i) => i.cartItemId === id);
    return linea ? aMilesimas(porDevolver(linea)) : 0;
  };
  return pedidas.some((l) => queda(despues, l.saleItemId) < queda(antes, l.saleItemId));
}

/** Vehículos y artículos del taller no se devuelven por aquí. */
export function esDevolvible(item: CartItem): boolean {
  return !item.vehicleId && !item.serviceItemId && porDevolver(item) > 0;
}

/**
 * Se puede devolver si es de contado, sigue viva, tiene algo devolvible y ya
 * está en la base (una venta hecha sin conexión se devuelve al sincronizarse).
 * Si llevó un artículo como parte de pago, se anula completa.
 */
export function puedeDevolver(sale: Sale): boolean {
  const contado = sale.paymentMethod === 'cash' || sale.paymentMethod === 'card' || sale.paymentMethod === 'transfer';
  return contado
    && !sale.cancelledAt
    && !sale.recoveredAt
    && !sale.tradeInTotal
    && UUID_RE.test(sale.id)
    && sale.items.some(esDevolvible);
}

/**
 * ¿Se le ofrece «Devolver artículos» a este usuario en esta venta? La base pide
 * administrador de empresa o super admin; el modo bloqueado no devuelve. Un solo
 * criterio para Movimientos, el detalle y la pantalla del restaurante.
 */
export function verDevolverArticulos(
  user: { isCompanyAdmin?: boolean; isSuperAdmin?: boolean; bloqueo?: unknown } | null | undefined,
  sale: Sale,
): boolean {
  return !!user && (!!user.isCompanyAdmin || !!user.isSuperAdmin) && !user.bloqueo && puedeDevolver(sale);
}

/** La venta con lo devuelto ya descontado. No toca la original. */
export function ventaNeta(sale: Sale): Sale {
  const items = sale.items
    .map((i) => ({ ...i, quantity: porDevolver(i), returnedQuantity: undefined }))
    .filter((i) => i.quantity > 0)
    .map(({ returnedQuantity: _r, ...resto }) => resto as CartItem);
  return {
    ...sale,
    items,
    total: aDinero(sale.total - (sale.returnedTotal ?? 0)),
    subtotal: aDinero(sale.subtotal - (sale.returnedSubtotal ?? 0)),
    itbisAmount: aDinero(sale.itbisAmount - (sale.returnedItbis ?? 0)),
    propinaLegal: sale.propinaLegal == null && !sale.returnedPropina
      ? sale.propinaLegal
      : aDinero((sale.propinaLegal ?? 0) - (sale.returnedPropina ?? 0)),
    // Ya está descontado: en 0 para que otro ventaNeta no reste lo devuelto dos veces.
    ...(sale.returnedTotal != null ? { returnedTotal: 0 } : {}),
    ...(sale.returnedSubtotal != null ? { returnedSubtotal: 0 } : {}),
    ...(sale.returnedItbis != null ? { returnedItbis: 0 } : {}),
    ...(sale.returnedPropina != null ? { returnedPropina: 0 } : {}),
  };
}

/**
 * Separa las notas de crédito que trae una venta: la «entera» (anulación o
 * recuperación, solo hay una) y las devoluciones, de la más vieja a la más
 * nueva. Acepta un objeto o una lista, sobre las filas tal como vienen.
 */
export function separarNotas<T extends { kind?: string | null }>(
  embed: T | T[] | null | undefined,
): { entera?: T; devoluciones: T[] } {
  const filas = (Array.isArray(embed) ? embed : [embed]).filter((n): n is T => !!n);
  const fecha = (n: T) => String((n as { created_at?: unknown }).created_at ?? '');
  const devoluciones = filas
    .filter((n) => n.kind === 'devolucion')
    .sort((a, b) => fecha(a).localeCompare(fecha(b)));
  const entera = filas.find((n) => n.kind !== 'devolucion');
  return { entera, devoluciones };
}

/**
 * La propina que lleva una nota. Una devolución trae la suya; las otras la
 * toman de la venta: undefined si no se leyó con ella, 0 en la recuperación.
 */
export function propinaDeLaNota(fila: {
  kind?: string | null;
  propina_legal?: unknown;
  sales?: { propina_legal?: unknown } | null;
}): number | undefined {
  if (fila.kind === 'devolucion') return Number(fila.propina_legal ?? 0);
  if (fila.sales?.propina_legal == null) return undefined;
  return fila.kind === 'recuperacion' ? 0 : Number(fila.sales.propina_legal);
}
