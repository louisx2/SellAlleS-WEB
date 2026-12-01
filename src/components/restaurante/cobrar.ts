'use client';

import { supabase } from '@/lib/supabase/client';
import { rowToProduct } from '@/lib/supabase/mappers';
import { openRestaurantCart } from '@/context/cart-provider';
import type { CartItem } from '@/lib/types';

export type CobroResult = { ok: true } | { ok: false; error: string };

/** Abre en el POS un carrito con los platos del pedido para cobrarlo como venta
 *  normal. Los platos se leen de la base en este momento (no de la pantalla) para
 *  cobrar exactamente lo que hay: la base rechaza la venta si las líneas no son
 *  los platos vigentes del pedido (restaurante_vincular_venta). */
export async function abrirCobroDelPedido(orderId: string): Promise<CobroResult> {
  const { data, error } = await supabase
    .from('restaurant_order_items')
    .select('id, name, quantity, unit_price, products(*)')
    .eq('order_id', orderId)
    .neq('status', 'void')
    .order('created_at')
    .order('id');
  if (error) return { ok: false, error: error.message };
  const platos = (data ?? []) as any[];
  if (platos.length === 0) return { ok: false, error: 'El pedido no tiene nada que cobrar.' };

  const items: CartItem[] = platos.map((plato) => {
    const producto = rowToProduct(plato.products);
    const unitPrice = Number(plato.unit_price);
    return {
      cartItemId: `item-${plato.id}`,
      // El nombre del plato lleva las opciones elegidas: «Plato del día (Moro, Chivo)».
      product: { ...producto, name: plato.name },
      quantity: Number(plato.quantity),
      // El precio del plato (con lo que suman las opciones) manda sobre el de lista.
      ...(unitPrice !== producto.price ? { customPrice: unitPrice } : {}),
      restaurantItemId: plato.id,
    };
  });

  const ok = openRestaurantCart(items, orderId);
  if (!ok) {
    return { ok: false, error: 'Los carritos del POS están llenos. Cobra o cierra alguno e inténtalo de nuevo.' };
  }
  return { ok: true };
}
