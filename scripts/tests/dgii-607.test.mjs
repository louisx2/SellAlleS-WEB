// Pruebas del Formato 607. Lo que se acepta, se rechaza o se aparta aquí es lo que hizo la
// Herramienta de Pre-Validación de la DGII (4.0.0.9) con cada caso.
import test from 'node:test';
import assert from 'node:assert/strict';

import { DGII_607_HEADERS, classify607, consumoPideCedula } from '../../src/lib/dgii-607.ts';

const PROPINA = DGII_607_HEADERS.indexOf('Propina Legal');
const CLIENTE = { name: 'Empresa de prueba', rnc: '101001577' };
const venta = (extra = {}) => ({
  id: 'v1', ncf: 'B0100000012', ncfType: 'fiscal', customer: CLIENTE, createdAt: new Date(2026, 11, 3),
  subtotal: 350, itbisAmount: 63, total: 413, amountPaid: 413,
  paymentMethod: 'cash', paymentStatus: 'paid', items: [], ...extra,
});
const nota = (extra = {}) => ({
  id: 'n1', saleId: 'v1', ncf: 'B0400000003', ncfModified: 'B0100000012', customerRnc: '101001577', createdAt: new Date(2026, 11, 3),
  subtotal: 350, itbisAmount: 63, total: 413, refundMethod: 'cash', kind: 'anulacion', ...extra,
});
const campos = (ventas, notas = []) => classify607(ventas, notas).rows.map((r) => r.fields);
const suma = (fila, desde, hasta) => fila.slice(desde, hasta).reduce((s, v) => s + Number(v), 0);

test('la propina legal es la casilla 16', () => assert.equal(PROPINA, 15));

test('sin propina, la venta sale en el 607 como siempre', () => {
  assert.deepEqual(campos([venta()]), [[
    '101001577', '1', 'B0100000012', '', '01', '20261203', '', '350.00', '63.00',
    '0.00', '', '0.00', '', '0.00', '0.00', '0.00',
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
    '101001577', '1', 'B0400000003', 'B0100000012', '01', '20261203', '', '350.00', '63.00',
    '0.00', '', '0.00', '', '0.00', '0.00', '0.00',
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

// ITBIS e ISR percibidos: no hay norma que los active y la DGII rechaza la línea si traen algo, aunque sea cero.
test('las casillas de percibido (11 y 13) van vacías en ventas y notas', () => {
  for (const f of campos([venta()], [nota()])) {
    assert.equal(f[DGII_607_HEADERS.indexOf('ITBIS Percibido')], '');
    assert.equal(f[DGII_607_HEADERS.indexOf('ISR Percibido')], '');
  }
});

const consumo = (extra = {}) => venta({ id: 'c1', ncf: 'B0200000020', ncfType: 'consumer', customer: undefined, ...extra });
const grande = (extra = {}) => consumo({ id: 'g1', ncf: 'B0200000021', subtotal: 250000, itbisAmount: 45000, total: 295000, amountPaid: 295000, ...extra });
const motivo = (ventas, notas = []) => {
  const { rows, excluded } = classify607(ventas, notas);
  assert.equal(rows.length, 0);
  assert.equal(excluded.length, 1);
  return excluded[0].reason;
};

test('los comprobantes electrónicos no van en el 607: se cuentan aparte, ventas y notas', () => {
  const r = classify607(
    [venta({ ncf: 'E310000000001' }), consumo({ ncf: 'E320000000001' }), venta({ id: 'v2' })],
    [nota({ ncf: 'E340000000001', ncfModified: 'E310000000001' })],
  );
  assert.deepEqual(r.rows.map((x) => x.id), ['v2']);
  assert.deepEqual(r.excluded, []);
  assert.deepEqual(r.electronicos, { ventas: 2, notas: 1 });
  assert.equal(r.consumo.cantidad, 0);
});

test('consumo por debajo de RD$250,000 sin ITBIS: al resumen, no al archivo', () => {
  // 249,999.99 más ITBIS pasa de 250,000 y aun así la DGII no la quiere en el archivo.
  const r = classify607([consumo({ subtotal: 249999.99, itbisAmount: 45000, total: 294999.99, amountPaid: 294999.99 })]);
  assert.deepEqual([r.rows, r.excluded], [[], []]);
  assert.equal(r.consumo.cantidad, 1);
  assert.equal(r.consumo.facturado, 249999.99);
});

test('consumo de RD$250,000 o más con cédula: en el archivo y también en el resumen', () => {
  const r = classify607([grande({ customer: { name: 'Ana', rnc: '001-0000001-7' } })]);
  assert.deepEqual(r.rows[0].fields.slice(0, 3), ['00100000017', '2', 'B0200000021']);
  assert.equal(r.consumo.cantidad, 1);
});

test('consumo de RD$250,000 o más sin cédula: se aparta y se dice por qué, y sigue en el resumen', () => {
  assert.match(motivo([grande()]), /cédula.*sin cliente/);
  assert.match(motivo([grande({ customer: { name: 'Ana' } })]), /cédula.*en su ficha/);
  assert.equal(classify607([grande()]).consumo.cantidad, 1);
});

test('el resumen de consumo suma cada casilla y cuadra con las formas de venta', () => {
  const { consumo: c } = classify607([
    consumo({ propinaLegal: 35, total: 448, amountPaid: 448, paymentMethod: 'card' }),
    consumo({ id: 'c2', ncf: 'B0200000022', tradeInTotal: 100 }),
    consumo({ id: 'c3', ncf: 'B0200000023', amountPaid: 13, paymentMethod: 'credit', paymentStatus: 'credit', downPaymentMethod: 'transfer' }),
    venta(),
  ], [nota({ ncfModified: 'B0200000022' })]);
  assert.deepEqual(c, {
    cantidad: 3, facturado: 1050, itbis: 189, propina: 35,
    efectivo: 313, transferencia: 13, tarjeta: 448, credito: 400, permuta: 100,
  });
  assert.equal(c.facturado + c.itbis + c.propina, c.efectivo + c.transferencia + c.tarjeta + c.credito + c.permuta);
});

test('el resumen no arrastra decimales de la suma', () => {
  const { consumo: c } = classify607([0.1, 0.2].map((n, i) => consumo({ id: `d${i}`, subtotal: n, itbisAmount: 0, total: n, amountPaid: n })));
  assert.equal(c.facturado, 0.3);
  assert.equal(c.efectivo, 0.3);
});

test('la nota de una factura de consumo pequeña va en el archivo, sin cédula', () => {
  const [f] = campos([], [nota({ ncfModified: 'B0200000012', customerRnc: undefined })]);
  assert.deepEqual(f.slice(0, 4), ['', '', 'B0400000003', 'B0200000012']);
});

test('la nota sin cédula se aparta si modifica un B01 o si ella misma llega a RD$250,000', () => {
  assert.match(motivo([], [nota({ customerRnc: undefined })]), /cédula/);
  assert.match(motivo([], [nota({ ncfModified: 'B0200000012', customerRnc: undefined, subtotal: 250000, total: 295000 })]), /cédula/);
});

test('la nota que no dice qué comprobante modifica, o que modifica uno electrónico, se aparta', () => {
  assert.match(motivo([], [nota({ ncfModified: undefined })]), /modifica/);
  assert.match(motivo([], [nota({ ncfModified: 'E310000000001' })]), /modifica/);
});

test('lo que haría rechazar el archivo entero se aparta: monto en cero y número mal escrito', () => {
  assert.match(motivo([venta({ subtotal: 0, itbisAmount: 0, total: 0, amountPaid: 0 })]), /cero/);
  assert.match(motivo([], [nota({ subtotal: 0, itbisAmount: 0, total: 0 })]), /cero/);
  assert.match(motivo([venta({ ncf: 'B01000012' })]), /número/);
  assert.match(motivo([], [nota({ ncf: 'B040003' })]), /número/);
});

test('el neto del mes suma archivo y resumen una sola vez y resta las notas', () => {
  const { neto } = classify607(
    [venta(), consumo(), grande({ customer: { name: 'Ana', rnc: '00100000017' } })],
    [nota({ ncfModified: 'B0200000020', customerRnc: undefined })],
  );
  assert.deepEqual(neto, { facturado: 250350, itbis: 45063 });
});

test('al cobrar: la cédula hace falta desde RD$250,000 sin ITBIS', () => {
  assert.equal(consumoPideCedula(249999.99), false);
  assert.equal(consumoPideCedula(250000), true);
});
