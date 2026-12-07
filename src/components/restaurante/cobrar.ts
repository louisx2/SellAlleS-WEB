'use client';

import { supabase } from '@/lib/supabase/client';
import {
  defaultRestaurantSettings, rowToProduct, rowToRestaurantOrder, rowToRestaurantSettings,
} from '@/lib/supabase/mappers';
import { ajustesDeLaCuenta } from '@/lib/restaurante';
import { propinaSinDesglosar, totalesDeCobro, type AjustesDelCarrito, type TotalesConPropina } from '@/lib/totales-venta';
import { lineaDeTotales, openRestaurantCart } from '@/context/cart-provider';
import type { Cart, CartItem, PrecioDeLista, RestaurantOrderItem } from '@/lib/types';

/** El precio del plato (con lo que suman las opciones) manda sobre el de lista. */
const precioDelPedido = (unitPrice: number, producto: PrecioDeLista) =>
  (unitPrice !== producto.price ? { customPrice: unitPrice } : {});

/** Lo que se va a cobrar por un pedido, al centavo: las líneas con las que
 *  `abrirCobroDelPedido` abre el carrito, pasadas por la cuenta del carrito. Los platos
 *  se leen con `PLATO_CON_PRECIO` (sin él no se sabe si llevan ITBIS y no hay total);
 *  `ajustes` sale de `ajustesDeLaCuenta`. */
export function totalesDelPedido(items: RestaurantOrderItem[], ajustes: AjustesDelCarrito): TotalesConPropina | null {
  const lineas = [];
  for (const { status, product, quantity, unitPrice } of items) {
    if (status === 'void') continue;
    if (!product) return null;
    lineas.push(lineaDeTotales({ product, quantity, ...precioDelPedido(unitPrice, product) }));
  }
  return totalesDeCobro(lineas, ajustes, false);
}

export type CobroResult = { ok: true } | { ok: false; error: string };

type PropinaResult = { ok: true; propina?: Cart['propinaLegal'] } | { ok: false; error: string };

/** El 10 % de ley de este pedido según la base (lo mismo que comprueba al guardar la
 *  venta): los ajustes o «Quitar el 10 %» pudieron cambiar en otra pantalla. */
async function propinaDelPedido(orderId: string): Promise<PropinaResult> {
  const { data: fila, error } = await supabase.from('restaurant_orders').select('*').eq('id', orderId).maybeSingle();
  if (error) return { ok: false, error: error.message };
  if (!fila) return { ok: false, error: 'Pedido no encontrado.' };
  const pedido = rowToRestaurantOrder(fila);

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
  return { ok: true, propina: cuenta.propina };
}

/** Abre en el POS un carrito con los platos del pedido para cobrarlo como venta
 *  normal. Los platos se leen de la base en este momento (no de la pantalla) para
 *  cobrar exactamente lo que hay: la base rechaza la venta si las líneas no son
 *  los platos vigentes del pedido, o si el 10 % de ley no es el que le toca
 *  (restaurante_vincular_venta). */
export async function abrirCobroDelPedido(orderId: string): Promise<CobroResult> {
  const [{ data, error }, propina] = await Promise.all([
    supabase
      .from('restaurant_order_items')
      .select('id, name, quantity, unit_price, products(*)')
      .eq('order_id', orderId)
      .neq('status', 'void')
      .order('created_at')
      .order('id'),
    propinaDelPedido(orderId),
  ]);
  if (error) return { ok: false, error: error.message };
  const platos = (data ?? []) as any[];
  if (platos.length === 0) return { ok: false, error: 'El pedido no tiene nada que cobrar.' };
  if (!propina.ok) return propina;

  const items: CartItem[] = platos.map((plato) => {
    const producto = rowToProduct(plato.products);
    const unitPrice = Number(plato.unit_price);
    return {
      cartItemId: `item-${plato.id}`,
      // El nombre del plato lleva las opciones elegidas: «Plato del día (Moro, Chivo)».
      product: { ...producto, name: plato.name },
      quantity: Number(plato.quantity),
      ...precioDelPedido(unitPrice, producto),
      restaurantItemId: plato.id,
    };
  });

  const ok = openRestaurantCart(items, orderId, undefined, propina.propina);
  if (!ok) {
    return { ok: false, error: 'Los carritos del POS están llenos. Cobra o cierra alguno e inténtalo de nuevo.' };
  }
  return { ok: true };
}
