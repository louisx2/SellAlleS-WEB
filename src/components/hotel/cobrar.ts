'use client';

import { supabase } from '@/lib/supabase/client';
import { rowToCustomer, rowToProduct } from '@/lib/supabase/mappers';
import { conLimite, prepararCobro, textoDeError } from '@/lib/hotel-api';
import { lineasDelCobro } from '@/lib/hotel';
import { cabeCarritoDeHotel, openHotelCart } from '@/context/cart-provider';
import { useModules } from '@/context/modules-provider';
import { usePermission } from '@/hooks/use-permission';

export type CobroResult = { ok: true } | { ok: false; error: string };

export const CARRITOS_LLENOS = 'Los carritos del POS están llenos. Cobra o cierra alguno e inténtalo de nuevo.';
const TARDO = 'El cobro tardó demasiado en abrir.';

/** Si esta persona puede cobrar una estadía: abrir el cobro la cambia (`hotel` editar, como lo
 *  pide `hotel_preparar_cobro`), y la venta se hace en el POS. */
export function usePuedeCobrarEstadias(): boolean {
  const { isModuleEnabled } = useModules();
  const editar = usePermission('hotel', 'edit');
  const pos = usePermission('pos', 'view');
  return editar && pos && isModuleEnabled('pos');
}

/** Abre en el POS un carrito con lo que falta por cobrar de la estadía (o solo esos cargos).
 *  Las líneas las da la base en este momento, y la venta solo entra con esas mismas
 *  (hotel_vincular_venta): si la cuenta cambia, hay que volver a abrir el cobro. */
export async function abrirCobroDeEstadia(stayId: string, chargeIds?: string[]): Promise<CobroResult> {
  // Quien llama ya dejó botones apagados: un fallo inesperado, o una red que no contesta, también
  // tiene que volver como error.
  try {
    return await conLimite((corte) => abrir(stayId, chargeIds, corte));
  } catch (e) {
    return { ok: false, error: textoDeError({ message: e instanceof Error ? e.message : String(e) }) };
  }
}

async function abrir(stayId: string, chargeIds: string[] | undefined, corte: AbortSignal): Promise<CobroResult> {
  // Antes que nada: preparar el cobro aguanta el reloj y deja viejo el carrito que otra caja
  // tenga abierto con esta estadía.
  if (!cabeCarritoDeHotel(stayId)) return { ok: false, error: CARRITOS_LLENOS };

  const { data: estadia, error } = await supabase.from('hotel_stays').select('customers(*)').eq('id', stayId).maybeSingle();
  if (error) return { ok: false, error: textoDeError(error) };
  if (!estadia) return { ok: false, error: 'Estadía no encontrada.' };

  // Ya se dijo que no se pudo: ni se prepara en la base ni se abre un carrito que nadie espera.
  if (corte.aborted) return { ok: false, error: TARDO };
  const pendientes = await prepararCobro(stayId, chargeIds);
  if (!pendientes.ok) return pendientes;

  // Sin filtrar los activos: el artículo de una tarifa apagada queda archivado, y se cobra igual.
  const ids = [...new Set(pendientes.data.map((l) => l.productId))];
  const { data: filas, error: errorDeProductos } = await supabase.from('products').select('*').in('id', ids);
  if (errorDeProductos) return { ok: false, error: textoDeError(errorDeProductos) };
  const productos = new Map((filas ?? []).map((f) => [f.id as string, rowToProduct(f)]));
  const falta = pendientes.data.find((l) => !productos.has(l.productId));
  if (falta) return { ok: false, error: `No se encontró el artículo de «${falta.name}».` };

  if (corte.aborted) return { ok: false, error: TARDO };
  const cliente = (estadia as any).customers;
  const ok = openHotelCart(lineasDelCobro(pendientes.data, productos), stayId, cliente ? rowToCustomer(cliente) : undefined);
  return ok ? { ok: true } : { ok: false, error: CARRITOS_LLENOS };
}
