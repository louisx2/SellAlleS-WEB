// Envoltorios tipados de las RPC del Hotel. Devuelven `{ ok: true, data } | { ok: false, error }`
// con el mensaje que escribió la base, que ya viene en español y listo para mostrar.
// Las `_hotel_*` y `hotel_vincular_venta` no se llaman desde la app.
import { supabase } from '@/lib/supabase/client';
import type { LineaPendiente } from '@/lib/types';

export type RpcResult<T> = { ok: true; data: T } | { ok: false; error: string };

async function llamar<T>(
  fn: string,
  args: Record<string, unknown>,
  leer: (data: any) => T,
): Promise<RpcResult<T>> {
  const { data, error } = await supabase.rpc(fn, args);
  return error ? { ok: false, error: error.message } : { ok: true, data: leer(data) };
}

/** Apunta en la estadía lo que se va a cobrar (sin `chargeIds`, todo lo que falta) y lo
 *  devuelve. Para abrirlo en el POS, `abrirCobroDeEstadia`. */
export const prepararCobro = (stayId: string, chargeIds?: string[]): Promise<RpcResult<LineaPendiente[]>> =>
  llamar('hotel_preparar_cobro', { p_stay_id: stayId, p_charge_ids: chargeIds ?? null }, (d) => d as LineaPendiente[]);
