// Pruebas del Formato 607: la propina legal va en su casilla (16) y las formas de
// pago suman el total con la propina. Sin propina, la fila sale como siempre.
import test from 'node:test';
import assert from 'node:assert/strict';

import { DGII_607_HEADERS, classify607 } from '../../src/lib/dgii-607.ts';

const PROPINA = DGII_607_HEADERS.indexOf('Propina Legal');
const venta = (extra = {}) => ({
  id: 'v1', ncf: 'B0200000012', ncfType: 'consumer', createdAt: new Date(2026, 11, 3),
  subtotal: 350, itbisAmount: 63, total: 413, amountPaid: 413,
  paymentMethod: 'cash', paymentStatus: 'paid', items: [], ...extra,
});
const nota = (extra = {}) => ({
  id: 'n1', saleId: 'v1', ncf: 'B0400000003', ncfModified: 'B0200000012', createdAt: new Date(2026, 11, 3),
  subtotal: 350, itbisAmount: 63, total: 413, refundMethod: 'cash', kind: 'anulacion', ...extra,
});
const campos = (ventas, notas = []) => classify607(ventas, notas).rows.map((r) => r.fields);
const suma = (fila, desde, hasta) => fila.slice(desde, hasta).reduce((s, v) => s + Number(v), 0);

test('la propina legal es la casilla 16', () => assert.equal(PROPINA, 15));

test('sin propina, la venta sale en el 607 como siempre', () => {
  assert.deepEqual(campos([venta()]), [[
    '', '', 'B0200000012', '', '01', '20261203', '', '350.00', '63.00',
    '0.00', '0.00', '0.00', '0.00', '0.00', '0.00', '0.00',
    '413.00', '0.00', '0.00', '0.00', '0.00', '0.00', '0.00',
  ]]);
  assert.deepEqual(campos([venta({ propinaLegal: 0 })]), campos([venta()]));
});

test('con propina: en su casilla, y lo cobrado cuadra con lo facturado', () => {
  const [fila] = campos([venta({ propinaLegal: 35, total: 448, amountPaid: 448 })]);
  assert.equal(fila[PROPINA], '35.00');
  assert.equal(fila[7], '350.00');
  assert.equal(suma(fila, 7, 16), suma(fila, 16, 23));
});

test('con propina a crédito o financiada: el inicial a su método y el resto a crédito', () => {
  const [fila] = campos([venta({
    propinaLegal: 35, total: 448, amountPaid: 100, paymentMethod: 'financing', paymentStatus: 'in_financing', downPaymentMethod: 'card',
  })]);
  assert.deepEqual(fila.slice(16, 20), ['0.00', '0.00', '100.00', '348.00']);
  assert.equal(suma(fila, 7, 16), suma(fila, 16, 23));
});

test('la nota de crédito de una venta con propina la lleva igual', () => {
  assert.deepEqual(campos([], [nota()]), [[
    '', '', 'B0400000003', 'B0200000012', '01', '20261203', '', '350.00', '63.00',
    '0.00', '0.00', '0.00', '0.00', '0.00', '0.00', '0.00',
    '413.00', '0.00', '0.00', '0.00', '0.00', '0.00', '0.00',
  ]]);
  const [fila] = campos([], [nota({ propinaLegal: 35, total: 448 })]);
  assert.equal(fila[PROPINA], '35.00');
  assert.equal(suma(fila, 7, 16), suma(fila, 16, 23));
});

test('una nota de devolución lleva su propia propina en la casilla 16', () => {
  const v = venta({ propinaLegal: 35, total: 448, amountPaid: 448 });
  const n = nota({ kind: 'devolucion', subtotal: 100, itbisAmount: 18, propinaLegal: 10, total: 128 });
  const filas = classify607([v], [n]).rows.map((r) => r.fields);
  const fila = filas.find((f) => f[2] === 'B0400000003');
  assert.equal(fila[PROPINA], '10.00');
});

// Artículo como parte de pago: su valor va en Permuta (casilla 22) y las siete suman el total.
test('permuta de contado', () => {
  const [f] = campos([venta({ tradeInTotal: 100 })]);
  assert.deepEqual(f.slice(16, 23), ['313.00', '0.00', '0.00', '0.00', '0.00', '100.00', '0.00']);
  const [t] = campos([venta({ tradeInTotal: 100, paymentMethod: 'transfer' })]);
  assert.deepEqual(t.slice(16, 23), ['0.00', '313.00', '0.00', '0.00', '0.00', '100.00', '0.00']);
});
test('permuta como inicial', () => {
  const [f] = campos([venta({ tradeInTotal: 100, amountPaid: 150, paymentMethod: 'credit', paymentStatus: 'credit', downPaymentMethod: 'card' })]);
  assert.deepEqual(f.slice(16, 23), ['0.00', '0.00', '50.00', '263.00', '0.00', '100.00', '0.00']);
});
test('nota que devolvió el artículo', () => {
  const [f] = campos([], [nota({ tradeInReturned: 100 })]);
  assert.deepEqual(f.slice(16, 23), ['313.00', '0.00', '0.00', '0.00', '0.00', '100.00', '0.00']);
});
test('a crédito y anulada (amountPaid en cero): las casillas siguen sumando el total', () => {
  const [f] = campos([venta({ tradeInTotal: 100, amountPaid: 0, paymentMethod: 'credit', paymentStatus: 'credit' })]);
  assert.deepEqual(f.slice(16, 23), ['0.00', '0.00', '0.00', '313.00', '0.00', '100.00', '0.00']);
});
