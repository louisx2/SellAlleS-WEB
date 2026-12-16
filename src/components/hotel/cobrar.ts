'use client';

import { supabase } from '@/lib/supabase/client';
import { rowToCustomer, rowToProduct } from '@/lib/supabase/mappers';
import { prepararCobro } from '@/lib/hotel-api';
import { lineasDelCobro } from '@/lib/hotel';
import { cabeCarritoDeHotel, openHotelCart } from '@/context/cart-provider';

export type CobroResult = { ok: true } | { ok: false; error: string };

const LLENOS = 'Los carritos del POS están llenos. Cobra o cierra alguno e inténtalo de nuevo.';

/** Abre en el POS un carrito con lo que falta por cobrar de la estadía (o solo esos cargos).
 *  Las líneas las da la base en este momento, y la venta solo entra con esas mismas
 *  (hotel_vincular_venta): si la cuenta cambia, hay que volver a abrir el cobro. */
export async function abrirCobroDeEstadia(stayId: string, chargeIds?: string[]): Promise<CobroResult> {
  // Antes que nada: preparar el cobro aguanta el reloj y deja viejo el carrito que otra caja
  // tenga abierto con esta estadía.
  if (!cabeCarritoDeHotel(stayId)) return { ok: false, error: LLENOS };

  const { data: estadia, error } = await supabase.from('hotel_stays').select('customers(*)').eq('id', stayId).maybeSingle();
  if (error) return { ok: false, error: error.message };
  if (!estadia) return { ok: false, error: 'Estadía no encontrada.' };

  const pendientes = await prepararCobro(stayId, chargeIds);
  if (!pendientes.ok) return pendientes;

  // Sin filtrar los activos: el artículo de una tarifa apagada queda archivado, y se cobra igual.
  const ids = [...new Set(pendientes.data.map((l) => l.productId))];
  const { data: filas, error: errorDeProductos } = await supabase.from('products').select('*').in('id', ids);
  if (errorDeProductos) return { ok: false, error: errorDeProductos.message };
  const productos = new Map((filas ?? []).map((f) => [f.id as string, rowToProduct(f)]));
  const falta = pendientes.data.find((l) => !productos.has(l.productId));
  if (falta) return { ok: false, error: `No se encontró el artículo de «${falta.name}».` };

  const cliente = (estadia as any).customers;
  const ok = openHotelCart(lineasDelCobro(pendientes.data, productos), stayId, cliente ? rowToCustomer(cliente) : undefined);
  return ok ? { ok: true } : { ok: false, error: LLENOS };
}
