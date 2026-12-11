// Pruebas de la devolución parcial (src/lib/devolucion.ts): lo que queda por
// devolver, la venta neta y cómo se separan las notas de una venta.
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  porDevolver,
  esDevolvible,
  puedeDevolver,
  verDevolverArticulos,
  ventaNeta,
  separarNotas,
  propinaDeLaNota,
} from '../../src/lib/devolucion.ts';
import { comisionDeVenta } from '../../src/lib/comisiones.ts';

const UUID = '4b9aeeca-1111-4222-8333-444455556666';

const linea = (nombre, quantity, extra = {}) => ({
  cartItemId: `l-${nombre}`,
  quantity,
  product: { id: 'p', name: nombre, price: 100 },
  ...extra,
});

const venta = (extra = {}) => ({
  id: UUID,
  items: [linea('Camisa', 3)],
  subtotal: 1500,
  itbisAmount: 270,
  total: 1770,
  propinaLegal: 0,
  paymentMethod: 'cash',
  paymentStatus: 'paid',
  ...extra,
});

test('porDevolver con decimales', () => {
  assert.equal(porDevolver({ quantity: 2.5, returnedQuantity: 1.25 }), 1.25);
  assert.equal(porDevolver({ quantity: 3 }), 3);
  assert.equal(porDevolver({ quantity: 0.3, returnedQuantity: 0.1 }), 0.2);
});

test('esDevolvible: sin vehículo ni taller y con algo por devolver', () => {
  assert.equal(esDevolvible(linea('A', 1)), true);
  assert.equal(esDevolvible(linea('A', 1, { returnedQuantity: 1 })), false);
  assert.equal(esDevolvible(linea('A', 1, { vehicleId: 'v' })), false);
  assert.equal(esDevolvible(linea('A', 1, { serviceItemId: 's' })), false);
});

test('ventaNeta resta lo devuelto', () => {
  const v = venta({
    items: [linea('Camisa', 3, { returnedQuantity: 1 }), linea('Gorra', 1, { returnedQuantity: 1 })],
    returnedTotal: 590, returnedSubtotal: 500, returnedItbis: 90, returnedPropina: 0,
  });
  const copia = JSON.stringify(v);
  const n = ventaNeta(v);
  assert.equal(n.total, 1180);
  assert.equal(n.subtotal, 1000);
  assert.equal(n.itbisAmount, 180);
  assert.equal(n.items.length, 1);
  assert.equal(n.items[0].product.name, 'Camisa');
  assert.equal(n.items[0].quantity, 2);
  assert.equal(JSON.stringify(v), copia, 'no muta la venta');
});

test('ventaNeta resta la propina devuelta', () => {
  const n = ventaNeta(venta({ propinaLegal: 30, returnedPropina: 10 }));
  assert.equal(n.propinaLegal, 20);
});

test('ventaNeta sin devoluciones no cambia nada', () => {
  const v = venta({ propinaLegal: 30, items: [linea('Camisa', 3), linea('Gorra', 2.5)] });
  const n = ventaNeta(v);
  assert.equal(n.total, 1770);
  assert.equal(n.subtotal, 1500);
  assert.equal(n.itbisAmount, 270);
  assert.equal(n.propinaLegal, 30);
  assert.deepEqual(n.items.map((i) => i.quantity), [3, 2.5]);
});

test('puedeDevolver', () => {
  assert.equal(puedeDevolver(venta()), true);
  assert.equal(puedeDevolver(venta({ paymentMethod: 'card' })), true);
  assert.equal(puedeDevolver(venta({ paymentMethod: 'credit' })), false);
  assert.equal(puedeDevolver(venta({ paymentMethod: 'financing' })), false);
  assert.equal(puedeDevolver(venta({ cancelledAt: new Date() })), false);
  assert.equal(puedeDevolver(venta({ recoveredAt: new Date() })), false);
  assert.equal(puedeDevolver(venta({ items: [linea('Camisa', 3, { returnedQuantity: 3 })] })), false);
  assert.equal(puedeDevolver(venta({ items: [linea('Moto', 1, { vehicleId: 'v' }), linea('Aceite', 1, { serviceItemId: 's' })] })), false);
  assert.equal(puedeDevolver(venta({ id: 'offline-123' })), false);
});

test('separarNotas separa la anulación de las devoluciones', () => {
  const embed = [
    { id: 'd2', kind: 'devolucion', created_at: '2026-12-02T10:00:00Z' },
    { id: 'a', kind: 'anulacion', created_at: '2026-12-03T10:00:00Z' },
    { id: 'd1', kind: 'devolucion', created_at: '2026-12-01T10:00:00Z' },
  ];
  const r = separarNotas(embed);
  assert.equal(r.entera.id, 'a');
  assert.deepEqual(r.devoluciones.map((n) => n.id), ['d1', 'd2']);
  // Objeto suelto, como hoy.
  const o = separarNotas({ id: 'x', kind: 'anulacion' });
  assert.equal(o.entera.id, 'x');
  assert.equal(o.devoluciones.length, 0);
  // Sin kind (filas viejas) cuenta como entera; vacío no da nada.
  assert.equal(separarNotas({ id: 'v' }).entera.id, 'v');
  assert.equal(separarNotas(null).entera, undefined);
  assert.deepEqual(separarNotas([]).devoluciones, []);
  assert.equal(separarNotas({ id: 'r', kind: 'recuperacion' }).entera.id, 'r');
});

test('propinaDeLaNota de una devolución usa su propia propina', () => {
  assert.equal(propinaDeLaNota({ kind: 'devolucion', propina_legal: 10, sales: { propina_legal: 30 } }), 10);
  assert.equal(propinaDeLaNota({ kind: 'devolucion', propina_legal: null, sales: { propina_legal: 30 } }), 0);
  // Las otras siguen como hoy.
  assert.equal(propinaDeLaNota({ kind: 'anulacion', sales: { propina_legal: 30 } }), 30);
  assert.equal(propinaDeLaNota({ kind: 'recuperacion', sales: { propina_legal: 30 } }), 0);
  assert.equal(propinaDeLaNota({ kind: 'anulacion', sales: { propina_legal: null } }), undefined);
  assert.equal(propinaDeLaNota({ kind: 'anulacion', sales: null }), undefined);
});

test('verDevolverArticulos', () => {
  assert.equal(verDevolverArticulos({ isCompanyAdmin: true }, venta()), true);
  assert.equal(verDevolverArticulos({ isSuperAdmin: true }, venta()), true);
  assert.equal(verDevolverArticulos({ isCompanyAdmin: false, isSuperAdmin: false }, venta()), false);
  assert.equal(verDevolverArticulos({ isCompanyAdmin: true, bloqueo: { motivo: 'x' } }, venta()), false);
  assert.equal(verDevolverArticulos(null, venta()), false);
  assert.equal(verDevolverArticulos({ isCompanyAdmin: true }, venta({ cancelledAt: new Date() })), false);
});

test('comisión sobre lo neto', () => {
  const v = venta({
    total: 1770, subtotal: 1500, itbisAmount: 270, commissionRate: 5,
    returnedTotal: 590, returnedSubtotal: 500, returnedItbis: 90,
  });
  // Lo que queda: 1180 con 180 de ITBIS, o sea 1000 sin ITBIS al 5 %.
  assert.equal(comisionDeVenta(ventaNeta(v)), 50);
  // Sin neto, la comisión saldría sobre lo devuelto también.
  assert.equal(comisionDeVenta(v), 75);
});

test('ventaNeta es idempotente', () => {
  const v = venta({
    items: [linea('Camisa', 3, { returnedQuantity: 1 })],
    total: 1770, subtotal: 1500, itbisAmount: 270,
    returnedTotal: 590, returnedSubtotal: 500, returnedItbis: 90,
  });
  const una = ventaNeta(v);
  assert.deepEqual(ventaNeta(una), una);
  assert.equal(ventaNeta(una).total, 1180);
  // La original no se toca.
  assert.equal(v.returnedTotal, 590);
});
