// Pruebas de qué reinicia el diálogo de pago cuando cambia el cliente del carrito
// (src/lib/checkout-reinicio.ts). "RNC del comprador" pone un cliente con "Usar":
// ahí no se puede perder lo que el cajero ya eligió (comprobante, tipo, pago),
// pero el monto sí debe seguir al total nuevo (el cliente puede tener descuento).
import test from 'node:test';
import assert from 'node:assert/strict';

import { reinicioAlCambiarCliente, cuponAlCambiarCliente, debeVaciarRecibidos, montoAlCambiarTotal } from '../../src/lib/checkout-reinicio.ts';

test('cerrado no reinicia nada (y la marca se descarta)', () => {
  assert.equal(reinicioAlCambiarCliente(false, 'c1', 'c1'), 'ninguno');
  assert.equal(reinicioAlCambiarCliente(false, null, 'c1'), 'ninguno');
});

test('el cliente que puso "Usar" solo actualiza el monto, aunque tenga el mismo tipo NCF o descuento', () => {
  assert.equal(reinicioAlCambiarCliente(true, 'c1', 'c1'), 'solo_monto');
});

test('al abrir, o con otro cliente que no puso "Usar", reinicia todo como siempre', () => {
  assert.equal(reinicioAlCambiarCliente(true, null, 'c1'), 'completo');
  assert.equal(reinicioAlCambiarCliente(true, 'c1', 'c2'), 'completo');
  assert.equal(reinicioAlCambiarCliente(true, 'c1', undefined), 'completo');
});

// Pedido con propina: elegir régimen especial a mano cambia el total (448 → 385) sin
// reiniciar el diálogo; solo se ajusta el monto.
test('montoAlCambiarTotal: en efectivo el monto sin tocar sigue al total; el tecleado se respeta', () => {
  assert.equal(montoAlCambiarTotal('cash', 448, 448, 385), 385);
  assert.equal(montoAlCambiarTotal('cash', '448', 448, 385), 385);
  assert.equal(montoAlCambiarTotal('cash', '500', 448, 385), '500');
  assert.equal(montoAlCambiarTotal('cash', '', 448, 385), '');
});

test('montoAlCambiarTotal: tarjeta, transferencia y financiado pagan el total nuevo', () => {
  for (const metodo of ['card', 'transfer', 'financing']) {
    assert.equal(montoAlCambiarTotal(metodo, 448, 448, 385), 385, metodo);
  }
});

test('montoAlCambiarTotal: a crédito el abono inicial no se toca', () => {
  assert.equal(montoAlCambiarTotal('credit', '100', 448, 385), '100');
  assert.equal(montoAlCambiarTotal('credit', 0, 448, 385), 0);
});

test('cuponAlCambiarCliente: el mismo cliente (se le acaba de guardar el RNC) conserva el cupón', () => {
  const cupon = { code: 'JUAN10' };
  assert.equal(cuponAlCambiarCliente('juan', 'juan', cupon), cupon);
});

test('cuponAlCambiarCliente: otro cliente pierde el cupón', () => {
  assert.equal(cuponAlCambiarCliente('juan', 'pedro', { code: 'JUAN10' }), undefined);
  assert.equal(cuponAlCambiarCliente(undefined, 'pedro', { code: 'JUAN10' }), undefined);
});

// Los artículos recibidos son de quien los entrega.
test('debeVaciarRecibidos: al cambiar de cliente o cerrar, sí; si el cliente salió de la cédula, no', () => {
  assert.equal(debeVaciarRecibidos({ abierto: true, clienteNuevo: 'b', clienteDeLaCedula: 'b' }), false);
  assert.equal(debeVaciarRecibidos({ abierto: true, clienteNuevo: 'c', clienteDeLaCedula: 'b' }), true);
  assert.equal(debeVaciarRecibidos({ abierto: true, clienteNuevo: 'b', clienteDeLaCedula: null }), true);
  assert.equal(debeVaciarRecibidos({ abierto: false, clienteNuevo: 'b', clienteDeLaCedula: 'b' }), true);
  assert.equal(debeVaciarRecibidos({ abierto: true, clienteNuevo: undefined, clienteDeLaCedula: null }), true);
});
