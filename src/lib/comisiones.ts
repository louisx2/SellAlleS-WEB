// Comisiones por vendedor.
//
// La base congela en cada venta quién vendió (seller_id) y su % de ese día
// (commission_rate). Aquí solo se hace la cuenta: la comisión es ese % sobre lo
// vendido sin ITBIS ni propina legal. El total de una venta financiada no lleva el interés, así
// que el interés no comisiona. Las anuladas no comisionan.

export type VentaComisionable = {
  total: number;
  itbisAmount: number;
  propinaLegal?: number;
  commissionRate?: number | null;
  cancelledAt?: Date | null;
};

const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

/** Lo que se comisiona de una venta: el total menos el ITBIS y la propina legal. */
export function baseComisionable(v: VentaComisionable): number {
  return round2(v.total - v.itbisAmount - (v.propinaLegal ?? 0));
}

/** Comisión de una venta. 0 si está anulada o no tiene % congelado. */
export function comisionDeVenta(v: VentaComisionable): number {
  if (v.cancelledAt || v.commissionRate == null) return 0;
  return round2((baseComisionable(v) * v.commissionRate) / 100);
}

/** Ventas del reporte de Comisiones por Vendedor sin las de un pedido del
 *  restaurante con comisión de camarero congelada (`ventasConCamarero`): esa
 *  comisión se le paga al camarero, no dos veces. */
export function excluirComisionDeCamarero<T extends { id: string }>(ventas: T[], ventasConCamarero: Set<string>): T[] {
  return ventas.filter((v) => !ventasConCamarero.has(v.id));
}

/** Lo que una factura de habitación cobró de un pedido con comisión de camarero, ya sin lo
 *  devuelto. */
export type RepartoDeHabitacion = {
  saleId: string; subtotal: number; itbisAmount: number; propinaLegal: number; total: number;
};

/** Las filas de `restaurant_room_sales` (con `restaurant_orders(commission_rate)`) de los pedidos
 *  con comisión de camarero congelada, en neto. Lanza si algún pedido no se pudo leer: el reparto
 *  se ve por sucursal, pero el pedido pide además permiso de Restaurante o de cocina. */
export function repartosDeCamarero(filas: any[]): RepartoDeHabitacion[] {
  const neto = (vendido: unknown, devuelto: unknown) => round2(Number(vendido ?? 0) - Number(devuelto ?? 0));
  if (filas.some((f) => !f.restaurant_orders)) {
    throw new Error('Tu usuario no puede ver los pedidos del Restaurante: a las facturas de habitación no se les restaron los platos de los camareros.');
  }
  return filas
    .filter((f) => f.restaurant_orders.commission_rate != null)
    .map((f) => ({
      saleId: f.sale_id,
      subtotal: neto(f.subtotal, f.returned_subtotal),
      itbisAmount: neto(f.itbis_amount, f.returned_itbis),
      propinaLegal: neto(f.propina_legal, f.returned_propina),
      total: neto(f.total, f.returned_total),
    }));
}

/** En una factura de habitación solo se quitan los platos de los camareros: las noches y lo demás
 *  siguen comisionando para su vendedor. Se aplica a las ventas ya netas (`ventaNeta`). Ningún
 *  monto baja de 0: tras devolver una parte, la venta puede traer 1 o 2 centavos de diferencia. */
export function descontarPlatosDeCamarero<T extends VentaComisionable & { id: string; subtotal?: number }>(
  ventas: T[], repartos: RepartoDeHabitacion[],
): T[] {
  const resta = (a: number, b: number) => Math.max(0, round2(a - b));
  const porVenta = new Map<string, RepartoDeHabitacion[]>();
  for (const r of repartos) {
    const lista = porVenta.get(r.saleId);
    if (lista) lista.push(r);
    else porVenta.set(r.saleId, [r]);
  }
  return ventas.map((v) => {
    const suyos = porVenta.get(v.id);
    if (!suyos) return v;
    return suyos.reduce<T>((acc, r) => {
      const itbisAmount = resta(acc.itbisAmount, r.itbisAmount);
      const propinaLegal = resta(acc.propinaLegal ?? 0, r.propinaLegal);
      return {
        ...acc,
        ...(acc.subtotal != null ? { subtotal: resta(acc.subtotal, r.subtotal) } : {}),
        itbisAmount,
        propinaLegal,
        // Nunca menos que sus impuestos: la base comisionable no sale negativa.
        total: Math.max(resta(acc.total, r.total), round2(itbisAmount + propinaLegal)),
      };
    }, v);
  });
}

/** El % escrito por el admin, validado: número entre 0 y 100 con dos decimales. */
export function parsePorcentaje(texto: string): number | null {
  const limpio = texto.trim().replace(',', '.').replace('%', '');
  if (limpio === '') return 0;
  const n = Number(limpio);
  if (!Number.isFinite(n) || n < 0 || n > 100) return null;
  return round2(n);
}

export function formatPorcentaje(n: number | null | undefined): string {
  if (n == null) return '—';
  return `${n.toLocaleString('es-DO', { maximumFractionDigits: 2 })}%`;
}
