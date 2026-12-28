// Pruebas de «Artículo como parte de pago»: los cálculos del cobro.
import test from 'node:test';
import assert from 'node:assert/strict';

import { totalRecibido, aCobrar, dineroDeLaVenta, errorDeRecibidos } from '../../src/lib/parte-de-pago.ts';

test('suma en centavos', () => assert.equal(totalRecibido([{ value: 0.1 }, { value: 0.2 }]), 0.3));
test('a cobrar', () => assert.equal(aCobrar(25000, [{ value: 8000 }]), 17000));
test('a cobrar nunca es negativo', () => assert.equal(aCobrar(5000, [{ value: 8000 }]), 0));
test('contado: la devuelta no es dinero de la venta', () =>
  assert.equal(dineroDeLaVenta({ total: 25000, amountPaid: 28000, tradeInTotal: 8000 }), 17000));
test('crédito: solo el dinero del inicial', () =>
  assert.equal(dineroDeLaVenta({ total: 25000, amountPaid: 10000, tradeInTotal: 8000 }), 2000));
test('sin artículo', () => assert.equal(dineroDeLaVenta({ total: 100, amountPaid: 100 }), 100));

const a = { name: 'iPhone 11', value: 8000, data: {}, photos: [] };
test('validación', () => {
  assert.equal(errorDeRecibidos([], 100), null);
  assert.equal(errorDeRecibidos([a], 25000, 'c1'), null);
  assert.equal(errorDeRecibidos([a], 8000, 'c1'), null);
  assert.match(errorDeRecibidos([a], 25000), /cliente/);
  assert.match(errorDeRecibidos([a], 25000, '0'), /cliente/);
  assert.match(errorDeRecibidos([a], 7999.99, 'c1'), /no puede pasar del total/);
  assert.match(errorDeRecibidos([{ ...a, value: 0 }], 25000, 'c1'), /mayor que cero/);
  assert.match(errorDeRecibidos([{ ...a, value: NaN }], 25000, 'c1'), /mayor que cero/);
  assert.match(errorDeRecibidos([{ ...a, name: ' ' }], 25000, 'c1'), /descripción/);
});
