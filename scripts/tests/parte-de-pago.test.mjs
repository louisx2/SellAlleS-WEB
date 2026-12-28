// Pruebas de «Artículo como parte de pago»: los cálculos del cobro.
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  totalRecibido, aCobrar, dineroDeLaVenta, errorDeRecibidos, pagadoDeLaVenta, errorDePlazo, filasDeRecibidos, armarRecibido,
} from '../../src/lib/parte-de-pago.ts';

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

test('lo pagado de la venta: el dinero más los artículos, en centavos', () => {
  assert.equal(pagadoDeLaVenta(17000, [{ value: 8000 }]), 25000);
  assert.equal(pagadoDeLaVenta(0.1, [{ value: 0.2 }]), 0.3);
  assert.equal(pagadoDeLaVenta(500, []), 500);
});

test('el inicial de una venta a plazos no puede cubrir el total', () => {
  assert.equal(errorDePlazo([], 25000, 25000), null); // sin artículo, como hoy
  assert.equal(errorDePlazo([a], 25000, 16999.99), null);
  assert.match(errorDePlazo([a], 25000, 17000), /cobra de contado/);
  assert.match(errorDePlazo([a], 8000, 0), /cobra de contado/);
});

test('lo que viaja a la base', () => {
  assert.deepEqual(
    filasDeRecibidos([{ ...a, name: ' iPhone 11 ', typeId: 't1', identifier: ' 356 ', condition: '', notes: ' ', data: { color: 'Negro' } }]),
    [{ type_id: 't1', name: 'iPhone 11', identifier: '356', condition: null, data: { color: 'Negro' }, value: 8000, notes: null }],
  );
});

const parsear = (s) => (s.trim() === '' ? undefined : Number(s.replace(/,/g, '')));
const tipo = {
  id: 't1', name: 'Teléfono', identifierLabel: 'IMEI', isVehicle: false, position: 0, isActive: true,
  extraFields: [{ key: 'color', label: 'Color', type: 'text' }, { key: 'gb', label: 'Capacidad', type: 'number' }],
};
const textos = { name: 'iPhone 11', identifier: '356', condition: 'Usado', value: '8,000', notes: '', data: { color: 'Negro', gb: '64', viejo: 'x' } };

test('armar el artículo desde el formulario: solo los datos de su tipo', () => {
  assert.deepEqual(armarRecibido(textos, tipo, [], parsear), {
    item: { typeId: 't1', name: 'iPhone 11', identifier: '356', condition: 'Usado', data: { color: 'Negro', gb: 64 }, value: 8000, notes: undefined, photos: [] },
  });
  assert.deepEqual(armarRecibido({ ...textos, data: { color: 'Negro' } }, undefined, [], parsear).item.data, {});
});

test('armar el artículo: lo que falta o está mal', () => {
  const e = (cambio) => armarRecibido({ ...textos, ...cambio }, tipo, [], parsear).error;
  assert.match(e({ name: ' ' }), /descripción/);
  assert.match(e({ value: '' }), /mayor que cero/);
  assert.match(e({ value: '0' }), /mayor que cero/);
  assert.match(e({ value: 'abc' }), /mayor que cero/);
  assert.match(e({ value: '10.005' }), /dos decimales/);
  assert.match(e({ data: { gb: 'mucho' } }), /Capacidad/);
});
