'use client';

import { supabase } from '@/lib/supabase/client';
import {
  LINEAS_DE_LA_HABITACION, PEDIDO_CON_VENTAS, defaultRestaurantSettings, rowToProduct, rowToRestaurantOrder, rowToRestaurantSettings,
} from '@/lib/supabase/mappers';
import { ajustesDeLaCuenta } from '@/lib/restaurante';
import { faltaPorPlato, validarParte, type LineaDeParte } from '@/lib/restaurante-dividir';
import { prepararParte } from '@/lib/restaurante-api';
import { propinaSinDesglosar, totalesDeCobro, type AjustesDelCarrito, type TotalesConPropina } from '@/lib/totales-venta';
import { lineaDeTotales, openRestaurantCart } from '@/context/cart-provider';
import type { Cart, CartItem, PrecioDeLista, RestaurantOrderItem, RestaurantOrderSale } from '@/lib/types';

/** El precio del plato (con lo que suman las opciones) manda sobre el de lista. */
const precioDelPedido = (unitPrice: number, producto: PrecioDeLista) =>
  (unitPrice !== producto.price ? { customPrice: unitPrice } : {});

/** Lo que se va a cobrar por un pedido, al centavo: las líneas con las que
 *  `abrirCobroDelPedido` abre el carrito, pasadas por la cuenta del carrito. Los platos
 *  se leen con `PLATO_CON_PRECIO` (sin él no se sabe si llevan ITBIS y no hay total);
 *  `ajustes` sale de `ajustesDeLaCuenta`. Con `cantidades` (id del plato → cantidad),
 *  cada plato entra con esa cantidad, y los que no están o tienen 0 no entran: lo que
 *  falta, o una parte. */
export function totalesDelPedido(
  items: RestaurantOrderItem[], ajustes: AjustesDelCarrito, cantidades?: Map<string, number>,
): TotalesConPropina | null {
  const lineas = [];
  for (const { id, status, product, quantity, unitPrice } of items) {
    if (status === 'void') continue;
    const cantidad = cantidades ? cantidades.get(id) ?? 0 : quantity;
    if (cantidades && !(cantidad > 0)) continue;
    if (!product) return null;
    lineas.push(lineaDeTotales({ product, quantity: cantidad, ...precioDelPedido(unitPrice, product) }));
  }
  return totalesDeCobro(lineas, ajustes, false);
}

export type CobroResult = { ok: true } | { ok: false; error: string };

type PedidoResult =
  | { ok: true; propina?: Cart['propinaLegal']; ventas: RestaurantOrderSale[] }
  | { ok: false; error: string };

/** El pedido según la base: sus ventas con sus líneas (para saber lo que falta de cada
 *  plato) y el 10 % de ley que le toca (lo mismo que comprueba al guardar la venta): los
 *  ajustes o «Quitar el 10 %» pudieron cambiar en otra pantalla. */
async function pedidoParaCobrar(orderId: string): Promise<PedidoResult> {
  const { data: fila, error } = await supabase.from('restaurant_orders').select(PEDIDO_CON_VENTAS).eq('id', orderId)
    .not(LINEAS_DE_LA_HABITACION, 'is', null).maybeSingle();
  if (error) return { ok: false, error: error.message };
  if (!fila) return { ok: false, error: 'Pedido no encontrado.' };
  const pedido = rowToRestaurantOrder(fila);
  // Lo cargaron en otra pantalla: se dice antes de armar el carrito, con el mensaje de la base.
  if (pedido.status === 'room_charged') {
    return { ok: false, error: `El pedido #${pedido.number} está cargado a una habitación: se cobra con la cuenta de la habitación.` };
  }

  const [ajustes, sucursal] = await Promise.all([
    supabase.from('restaurant_settings').select('*').eq('branch_id', pedido.branchId).maybeSingle(),
    supabase.from('branches').select('itbis_included').eq('id', pedido.branchId).maybeSingle(),
  ]);
  const fallo = ajustes.error ?? sucursal.error;
  if (fallo) return { ok: false, error: fallo.message };
  const settings = ajustes.data ? rowToRestaurantSettings(ajustes.data) : defaultRestaurantSettings(pedido.branchId);
  const cuenta = ajustesDeLaCuenta(settings, pedido, !!sucursal.data?.itbis_included);
  // Se dice aquí, antes de abrir el carrito: así no se puede cobrar.
  if (propinaSinDesglosar(cuenta)) {
    return { ok: false, error: 'El 10 % va incluido en el precio, pero los precios de esta sucursal no traen el ITBIS. Corrígelo en Configuración del restaurante.' };
  }
  return { ok: true, propina: cuenta.propina, ventas: pedido.ventas };
}

/** Abre en el POS un carrito con los platos del pedido para cobrarlo como venta
 *  normal. Los platos y lo ya cobrado se leen de la base en este momento (no de la
 *  pantalla) para cobrar exactamente lo que hay: la base rechaza la venta si las líneas
 *  no son los platos vigentes del pedido, o si el 10 % de ley no es el que le toca
 *  (restaurante_vincular_venta).
 *  - Sin `parte`, el carrito lleva lo que falta de cada plato (sin partes cobradas, todo
 *    el pedido, igual que siempre).
 *  - Con `parte` (de «Dividir»), lleva esas cantidades, y antes se le dice a la base
 *    qué parte se va a cobrar (`prepararParte`): una venta que no cubre todo lo que falta
 *    solo entra si es esa parte. */
export async function abrirCobroDelPedido(orderId: string, parte?: LineaDeParte[]): Promise<CobroResult> {
  const [{ data, error }, pedido] = await Promise.all([
    supabase
      .from('restaurant_order_items')
      .select('id, name, status, quantity, unit_price, products(*)')
      .eq('order_id', orderId)
      .neq('status', 'void')
      .order('created_at')
      .order('id'),
    pedidoParaCobrar(orderId),
  ]);
  if (error) return { ok: false, error: error.message };
  const platos = (data ?? []) as any[];
  if (platos.length === 0) return { ok: false, error: 'El pedido no tiene nada que cobrar.' };
  if (!pedido.ok) return pedido;

  const falta = faltaPorPlato(
    platos.map((p) => ({ id: p.id as string, status: p.status, quantity: Number(p.quantity) })),
    pedido.ventas,
  );
  let cantidades: Map<string, number>;
  if (parte) {
    const invalida = validarParte(parte, falta);
    if (invalida) return { ok: false, error: invalida };
    cantidades = new Map(parte.filter((l) => l.quantity > 0).map((l) => [l.itemId, l.quantity]));
  } else {
    cantidades = new Map([...falta].filter(([, q]) => q > 0));
    if (cantidades.size === 0) return { ok: false, error: 'El pedido no tiene nada que cobrar.' };
  }

  const items: CartItem[] = platos.filter((p) => (cantidades.get(p.id) ?? 0) > 0).map((plato) => {
    const producto = rowToProduct(plato.products);
    const unitPrice = Number(plato.unit_price);
    return {
      cartItemId: `item-${plato.id}`,
      // El nombre del plato lleva las opciones elegidas: «Plato del día (Moro, Chivo)».
      product: { ...producto, name: plato.name },
      quantity: cantidades.get(plato.id)!,
      ...precioDelPedido(unitPrice, producto),
      restaurantItemId: plato.id,
    };
  });

  if (parte) {
    const preparada = await prepararParte(orderId, [...cantidades].map(([itemId, quantity]) => ({ itemId, quantity })));
    if (!preparada.ok) return { ok: false, error: preparada.error };
  }

  const ok = openRestaurantCart(items, orderId, undefined, pedido.propina);
  if (!ok) {
    return { ok: false, error: 'Los carritos del POS están llenos. Cobra o cierra alguno e inténtalo de nuevo.' };
  }
  return { ok: true };
}
