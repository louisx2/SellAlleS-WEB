// Envoltorios tipados de las RPC del Restaurante (migraciones de pedidos y cobro).
// Todas devuelven `{ ok: true, data } | { ok: false, error }` con el mensaje que
// escribió la base, que ya viene en español y listo para mostrar.
// Las `_restaurante_*` y `restaurante_vincular_venta` no se llaman desde la app.
import { supabase } from '@/lib/supabase/client';
import { rowToRestaurantOrder, rowToRestaurantOrderItem } from '@/lib/supabase/mappers';
import { ordenarHabitaciones, type HabitacionParaCargar } from '@/lib/restaurante';
import type { LineaDeParte } from '@/lib/restaurante-dividir';
import { faltantesDelMenu, type LineaReceta } from '@/lib/recetas';
import type { RestaurantOrder, RestaurantOrderItem, RestaurantOrderType } from '@/lib/types';

/** `preguntar` = la base pide confirmar («¿Vender igual?»): repetir con `venderIgual`. */
export type RpcResult<T> = { ok: true; data: T } | { ok: false; error: string; preguntar?: boolean };

async function llamar<T>(
  fn: string,
  args: Record<string, unknown>,
  leer: (data: any) => T,
): Promise<RpcResult<T>> {
  const { data, error } = await supabase.rpc(fn, args);
  if (error) {
    const preguntar = (error as { hint?: string }).hint === 'vender_igual';
    return preguntar ? { ok: false, error: error.message, preguntar } : { ok: false, error: error.message };
  }
  return { ok: true, data: leer(data) };
}

const nada = () => undefined;

export type AbrirPedido = {
  branchId: string;
  orderType: RestaurantOrderType;
  placeId?: string | null;
  customerName?: string | null;
  customerPhone?: string | null;
  staffId?: string | null;
  /** Solo en el tipo `room` (servicio al cuarto). */
  hotelStayId?: string | null;
};

export const abrirPedido = (a: AbrirPedido): Promise<RpcResult<RestaurantOrder>> =>
  llamar('restaurante_abrir_pedido', {
    p_branch_id: a.branchId,
    p_order_type: a.orderType,
    p_place_id: a.placeId ?? null,
    p_customer_name: a.customerName ?? null,
    p_customer_phone: a.customerPhone ?? null,
    p_staff_id: a.staffId ?? null,
    // Solo cuando hay habitación: los demás pedidos se abren con la llamada de siempre.
    ...(a.hotelStayId ? { p_hotel_stay_id: a.hotelStayId } : {}),
  }, rowToRestaurantOrder);

export type AgregarPlato = {
  orderId: string;
  productId: string;
  quantity: number;
  optionIds?: string[];
  note?: string | null;
  hold?: boolean;
  venderIgual?: boolean;
};

export const agregarPlato = (a: AgregarPlato): Promise<RpcResult<RestaurantOrderItem>> =>
  llamar('restaurante_agregar_plato', {
    p_order_id: a.orderId,
    p_product_id: a.productId,
    p_quantity: a.quantity,
    p_option_ids: a.optionIds ?? [],
    p_note: a.note ?? null,
    p_hold: a.hold ?? false,
    // Solo cuando es true (como en aceptarSolicitudQr): sin él la llamada es la de 6
    // argumentos y funciona también con la base de antes de las recetas.
    ...(a.venderIgual ? { p_vender_igual: true } : {}),
  }, rowToRestaurantOrderItem);

/** Devuelve cuántos platos salieron a cocina. */
export const enviarACocina = (orderId: string, incluirRetenidos = false): Promise<RpcResult<number>> =>
  llamar('restaurante_enviar_a_cocina', { p_order_id: orderId, p_incluir_retenidos: incluirRetenidos }, (d) => Number(d ?? 0));

export const marcarListo = (ticketId: string): Promise<RpcResult<void>> =>
  llamar('restaurante_marcar_listo', { p_ticket_id: ticketId }, nada);

export const deshacerListo = (ticketId: string): Promise<RpcResult<void>> =>
  llamar('restaurante_deshacer_listo', { p_ticket_id: ticketId }, nada);

export const entregar = (itemIds: string[]): Promise<RpcResult<void>> =>
  llamar('restaurante_entregar', { p_item_ids: itemIds }, nada);

export const anularPlato = (itemId: string, reason: string): Promise<RpcResult<void>> =>
  llamar('restaurante_anular_plato', { p_item_id: itemId, p_reason: reason }, nada);

export const moverPedido = (orderId: string, placeId: string | null): Promise<RpcResult<void>> =>
  llamar('restaurante_mover_pedido', { p_order_id: orderId, p_place_id: placeId }, nada);

export const cambiarCamarero = (orderId: string, staffId: string | null): Promise<RpcResult<void>> =>
  llamar('restaurante_cambiar_camarero', { p_order_id: orderId, p_staff_id: staffId }, nada);

export const cancelarPedido = (orderId: string, reason: string): Promise<RpcResult<void>> =>
  llamar('restaurante_cancelar_pedido', { p_order_id: orderId, p_reason: reason }, nada);

/** Quita el 10 % de ley de un pedido abierto. El motivo es obligatorio. */
export const quitarPropina = (orderId: string, reason: string): Promise<RpcResult<void>> =>
  llamar('restaurante_quitar_propina', { p_order_id: orderId, p_reason: reason }, nada);

export const ponerPropina = (orderId: string): Promise<RpcResult<void>> =>
  llamar('restaurante_poner_propina', { p_order_id: orderId }, nada);

/** Agota (o vuelve a poner) un plato o una opción por hoy. Con `optionId` null es el plato. */
export const marcarAgotado = (
  branchId: string, productId: string, optionId: string | null, agotado: boolean,
): Promise<RpcResult<void>> =>
  llamar('restaurante_agotado', {
    p_branch_id: branchId, p_product_id: productId, p_option_id: optionId, p_agotado: agotado,
  }, nada);

export const reabrirPedido = (orderId: string): Promise<RpcResult<void>> =>
  llamar('restaurante_reabrir_pedido', { p_order_id: orderId }, nada);

/** Acepta una solicitud del QR: arma el pedido y devuelve su id. `staffId` = el camarero
 *  de la cuenta si aceptar la abre (con la mesa ya abierta la base lo ignora); solo se
 *  manda cuando se eligió uno. */
export const aceptarSolicitudQr = (
  requestId: string, staffId?: string | null, venderIgual?: boolean,
): Promise<RpcResult<string>> =>
  llamar('restaurante_qr_aceptar', {
    p_request_id: requestId,
    ...(staffId ? { p_staff_id: staffId } : {}),
    ...(venderIgual ? { p_vender_igual: true } : {}),
  }, (d) => String(d));

export const rechazarSolicitudQr = (requestId: string, reason: string | null): Promise<RpcResult<void>> =>
  llamar('restaurante_qr_rechazar', { p_request_id: requestId, p_reason: reason }, nada);

/** Cambia el código del QR de una mesa (el QR impreso anterior deja de funcionar). */
export const nuevoCodigoQrDeMesa = (placeId: string): Promise<RpcResult<string>> =>
  llamar('restaurante_qr_nuevo_codigo', { p_place_id: placeId }, (d) => String(d));

/** Marca como atendida una llamada al camarero o un pedido de cuenta. */
export const atenderSolicitudQr = (requestId: string): Promise<RpcResult<void>> =>
  llamar('restaurante_qr_atender', { p_request_id: requestId }, nada);

/** Deja lista una parte de la cuenta: los platos y cantidades que se van a cobrar ahora. */
export const prepararParte = (orderId: string, lineas: LineaDeParte[]): Promise<RpcResult<void>> =>
  llamar('restaurante_preparar_parte',
    { p_order_id: orderId, p_lineas: lineas.map((l) => ({ item_id: l.itemId, quantity: l.quantity })) }, nada);

/** Suma otra mesa a la cuenta. */
export const unirMesa = (orderId: string, placeId: string): Promise<RpcResult<void>> =>
  llamar('restaurante_unir_mesa', { p_order_id: orderId, p_place_id: placeId }, nada);

/** Suelta una mesa que se había unido a la cuenta. */
export const soltarMesa = (orderId: string, placeId: string): Promise<RpcResult<void>> =>
  llamar('restaurante_soltar_mesa', { p_order_id: orderId, p_place_id: placeId }, nada);

/** Las habitaciones ocupadas que aceptan cargos: número y nombre del huésped. */
export const habitacionesParaCargar = (branchId: string): Promise<RpcResult<HabitacionParaCargar[]>> =>
  llamar('restaurante_habitaciones', { p_branch_id: branchId }, (d) => ordenarHabitaciones(
    ((d ?? []) as any[]).map((r) => ({ stayId: r.stay_id, habitacion: r.room_name, huesped: r.guest_name ?? null })),
  ));

/** El pedido pasa a la cuenta de la habitación y lo pendiente sale a cocina. */
export const cargarAHabitacion = (orderId: string, stayId: string): Promise<RpcResult<void>> =>
  llamar('restaurante_cargar_a_habitacion', { p_order_id: orderId, p_stay_id: stayId }, nada);

/** Un pedido cargado vuelve abierto al Restaurante. `false`: volvió sin la mesa que tenía. */
export const regresarPedido = (orderId: string): Promise<RpcResult<boolean>> =>
  llamar('restaurante_regresar_pedido', { p_order_id: orderId }, (d) => d !== false);

/** La habitación de cada pedido (id del pedido → número). Sin nombre: también la usa la cocina. */
export const habitacionDePedidos = (orderIds: string[]): Promise<RpcResult<Map<string, string>>> =>
  llamar('restaurante_habitacion_de_pedidos', { p_order_ids: orderIds },
    (d) => new Map(((d ?? []) as any[]).map((r) => [r.order_id as string, r.room_name as string])));

/** Guarda la receta de un plato o de una opción (reemplaza todas sus líneas). */
export const guardarReceta = (
  destino: { productId: string } | { optionId: string },
  lineas: LineaReceta[],
): Promise<RpcResult<void>> =>
  llamar('guardar_receta', {
    p_product_id: 'productId' in destino ? destino.productId : null,
    p_option_id: 'optionId' in destino ? destino.optionId : null,
    p_lineas: lineas.map((l) => ({ ingredient_id: l.ingredienteId, quantity: l.cantidad })),
  }, nada);

/** Platos y opciones que hoy no se pueden hacer porque falta un ingrediente. */
export const faltantes = (
  branchId: string,
): Promise<RpcResult<{ platos: Map<string, string>; opciones: Map<string, string> }>> =>
  llamar('restaurante_faltantes', { p_branch_id: branchId }, (d) => faltantesDelMenu(d ?? []));
