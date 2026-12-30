// Qué reinicia el diálogo de pago cuando cambia el cliente del carrito.
//
// Al abrir el diálogo, o si el cliente cambia por otra vía, todo vuelve a su
// valor inicial (método, monto, comprobante y tipo). Pero si el cliente lo acaba
// de poner "RNC del comprador" (queda marcado por su id), lo que el cajero ya
// eligió se conserva y solo el monto sigue al total nuevo: ese cliente puede
// tener descuento. Con el diálogo cerrado no hay nada que reiniciar.

export type ReinicioDePago = 'ninguno' | 'solo_monto' | 'completo';

export function reinicioAlCambiarCliente(
  abierto: boolean,
  marca: string | null,
  clienteId: string | undefined,
): ReinicioDePago {
  if (!abierto) return 'ninguno';
  if (marca && marca === clienteId) return 'solo_monto';
  return 'completo';
}

/**
 * El monto pagado cuando cambia el total de un pedido con propina sin reiniciar el
 * diálogo (régimen especial elegido a mano: la propina va sobre otra base).
 * En efectivo, el monto que nadie tocó (igual al total anterior) sigue al nuevo, y lo
 * que tecleó el cajero se respeta. Tarjeta, transferencia y financiado van siempre por
 * el total. A crédito es el abono inicial: no depende del total.
 */
export function montoAlCambiarTotal(
  metodo: 'cash' | 'card' | 'transfer' | 'credit' | 'financing',
  monto: number | string,
  totalAnterior: number,
  totalNuevo: number,
): number | string {
  if (metodo === 'credit') return monto;
  if (metodo === 'cash' && (monto === '' || Number(monto) !== totalAnterior)) return monto;
  return totalNuevo;
}

/**
 * El cupón del carrito al poner un cliente. Un cupón es de un cliente: si cambia
 * el cliente se descarta. Si es el mismo (por ejemplo, "RNC del comprador" le
 * acaba de guardar el RNC y lo vuelve a poner), se conserva.
 */
export function cuponAlCambiarCliente<T>(idAnterior: string | undefined, idNuevo: string, cupon: T | undefined): T | undefined {
  return idAnterior === idNuevo ? cupon : undefined;
}

/**
 * ¿Se vacían los artículos recibidos? Son de quien los entrega: con otro cliente, o al
 * cerrar el cobro, sí. No cuando el cliente salió de la cédula que se escribió para esos
 * mismos artículos («Usar ese cliente»): sigue siendo la misma persona.
 */
export function debeVaciarRecibidos(o: { abierto: boolean; clienteNuevo?: string; clienteDeLaCedula: string | null }): boolean {
  return !o.abierto || !o.clienteDeLaCedula || o.clienteNuevo !== o.clienteDeLaCedula;
}
