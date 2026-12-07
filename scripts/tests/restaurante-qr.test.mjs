// Pruebas de las reglas puras de la página del QR de la mesa.
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  agregarAlCarrito, excedeElMaximo, subtotalDelCarrito, errorDelCarrito, paraEnviar, enlaceDeMesa, gruposDelPlato,
  ESTADO_SOLICITUD_CLIENTE, ESTADO_PLATO_CLIENTE, avisosPorMesa, estadoDeSolicitud,
} from '../../src/lib/restaurante-qr.ts';
import { validarEleccion } from '../../src/lib/restaurante.ts';

const linea = (o = {}) => ({ productId: 'p1', cantidad: 1, opciones: [], nota: null, nombre: 'Plato', precio: 100, ...o });

test('agregarAlCarrito junta lo igual sin importar el orden de las opciones', () => {
  const a = [linea({ cantidad: 2, opciones: ['b', 'a'], nota: 'sin sal' })];
  const r = agregarAlCarrito(a, linea({ cantidad: 3, opciones: ['a', 'b'], nota: 'sin sal' }));
  assert.equal(r.length, 1);
  assert.equal(r[0].cantidad, 5);
  assert.equal(a[0].cantidad, 2, 'no muta la lista original');
});

test('agregarAlCarrito con otra nota o plato hace línea aparte', () => {
  const a = [linea({ cantidad: 2, nota: 'sin sal' })];
  assert.equal(agregarAlCarrito(a, linea({ cantidad: 1, nota: null })).length, 2);
  assert.equal(agregarAlCarrito(a, linea({ productId: 'p2', nota: 'sin sal' })).length, 2);
});

test('agregarAlCarrito topa en 20', () => {
  const r = agregarAlCarrito([linea({ cantidad: 15 })], linea({ cantidad: 10 }));
  assert.equal(r[0].cantidad, 20);
});

test('subtotalDelCarrito', () => {
  assert.equal(subtotalDelCarrito([linea({ precio: 350, cantidad: 2 }), linea({ precio: 50, cantidad: 1 })]), 750);
  assert.equal(subtotalDelCarrito([linea({ precio: 0.1, cantidad: 3 })]), 0.3);
});

test('errorDelCarrito', () => {
  assert.equal(errorDelCarrito([]), 'Agrega al menos un plato.');
  assert.equal(errorDelCarrito(Array.from({ length: 31 }, () => linea())), 'Son demasiados platos en un solo pedido.');
  assert.equal(errorDelCarrito(Array.from({ length: 30 }, () => linea())), null);
  assert.equal(errorDelCarrito([linea()]), null);
});

test('paraEnviar deja solo lo que el servidor pide', () => {
  assert.deepEqual(paraEnviar([linea({ opciones: ['a'], nota: 'x', cantidad: 2 })]),
    [{ productId: 'p1', cantidad: 2, opciones: ['a'], nota: 'x' }]);
});

test('enlaceDeMesa', () => {
  assert.equal(enlaceDeMesa('abcDEF234567', 'baco'), 'https://sellalles.com/baco/c/abcDEF234567');
  assert.equal(enlaceDeMesa('abcDEF234567', ''), 'https://sellalles.com/menu/c/abcDEF234567');
});

test('textos de estado', () => {
  assert.equal(ESTADO_SOLICITUD_CLIENTE.pending, 'Esperando que lo confirmen');
  assert.equal(ESTADO_SOLICITUD_CLIENTE.rejected, 'No se aceptó');
  assert.equal(ESTADO_PLATO_CLIENTE.pending, 'Confirmado');
  assert.equal(ESTADO_PLATO_CLIENTE.in_kitchen, 'En cocina');
  assert.equal(ESTADO_PLATO_CLIENTE.void, 'Anulado');
});

test('estadoDeSolicitud: la llamada y la cuenta no esperan confirmación', () => {
  assert.equal(estadoDeSolicitud('order', 'pending'), 'Esperando que lo confirmen');
  assert.equal(estadoDeSolicitud('waiter', 'pending'), 'Ya le avisamos');
  assert.equal(estadoDeSolicitud('bill', 'pending'), 'Ya le avisamos');
  assert.equal(estadoDeSolicitud('bill', 'done'), 'Atendido');
  assert.equal(estadoDeSolicitud('order', 'rejected'), 'No se aceptó');
});

test('gruposDelPlato arma grupos que validarEleccion entiende', () => {
  const plato = {
    productId: 'p1', nombre: 'Plato del día', precio: 300, imagen: null, categoria: 'Fuertes', posicion: 0,
    grupos: [{ id: 'g1', nombre: 'Acompañante', min: 1, max: 1, posicion: 0, opciones: [
      { id: 'o1', nombre: 'Moro', delta: 0, posicion: 0 },
      { id: 'o2', nombre: 'Arroz blanco', delta: 25, posicion: 1 },
    ] }],
  };
  const grupos = gruposDelPlato(plato);
  assert.equal(grupos.length, 1);
  assert.equal(grupos[0].minSelect, 1);
  assert.equal(grupos[0].options[1].priceDelta, 25);
  assert.equal(validarEleccion(grupos, [], '2026-12-07'), 'Elige Acompañante.');
  assert.equal(validarEleccion(grupos, ['o1'], '2026-12-07'), null);
});

test('excedeElMaximo avisa cuando la suma pasa de 20', () => {
  assert.equal(excedeElMaximo([linea({ cantidad: 15 })], linea({ cantidad: 10 })), true);
  assert.equal(excedeElMaximo([linea({ cantidad: 15 })], linea({ cantidad: 5 })), false);
  assert.equal(excedeElMaximo([linea({ cantidad: 20 })], linea({ productId: 'p2', cantidad: 1 })), false);
  assert.equal(excedeElMaximo([], linea({ cantidad: 21 })), true);
});

test('avisosPorMesa cuenta solo las pendientes, por mesa', () => {
  const s = (placeId, kind, status = 'pending') => ({ placeId, kind, status });
  const r = avisosPorMesa([
    s('A', 'order'), s('A', 'order'), s('A', 'bill'), s('B', 'waiter'),
    s('B', 'order', 'accepted'), s('C', 'bill', 'done'), s('C', 'waiter', 'rejected'),
  ]);
  assert.deepEqual(r.get('A'), { pedidos: 2, camarero: false, cuenta: true });
  assert.deepEqual(r.get('B'), { pedidos: 0, camarero: true, cuenta: false });
  assert.equal(r.has('C'), false);
});
