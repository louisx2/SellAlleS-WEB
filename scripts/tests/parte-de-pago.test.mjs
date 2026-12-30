// Pruebas de «Artículo como parte de pago»: los cálculos del cobro.
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  totalRecibido, aCobrar, dineroDeLaVenta, errorDeRecibidos, pagadoDeLaVenta, errorDePlazo, filasDeRecibidos, armarRecibido, sigueDisponible, dineroPorMetodo, devolucionAlAnular, datoParecido, descuentosDeRecibido, pagadoEnDinero,
} from '../../src/lib/parte-de-pago.ts';

test('suma en centavos', () => assert.equal(totalRecibido([{ value: 0.1 }, { value: 0.2 }]), 0.3));
test('a cobrar', () => assert.equal(aCobrar(25000, [{ value: 8000 }]), 17000));
test('a cobrar nunca es negativo', () => assert.equal(aCobrar(5000, [{ value: 8000 }]), 0));
test('contado: la devuelta no es dinero de la venta', () =>
  assert.equal(dineroDeLaVenta({ total: 25000, amountPaid: 28000, tradeInTotal: 8000 }), 17000));
test('crédito: solo el dinero del inicial', () =>
  assert.equal(dineroDeLaVenta({ total: 25000, amountPaid: 10000, tradeInTotal: 8000 }), 2000));
test('sin artículo', () => assert.equal(dineroDeLaVenta({ total: 100, amountPaid: 100 }), 100));

const CEDULA = '00100000017'; // inventada, con su dígito verificador
const a = { name: 'iPhone 11', value: 8000, data: {}, photos: [] };
test('validación', () => {
  assert.equal(errorDeRecibidos([], 100), null);
  assert.equal(errorDeRecibidos([a], 25000, 'c1', CEDULA), null);
  assert.equal(errorDeRecibidos([a], 8000, 'c1', CEDULA), null);
  assert.match(errorDeRecibidos([a], 25000), /cliente/);
  assert.match(errorDeRecibidos([a], 25000, '0'), /cliente/);
  assert.match(errorDeRecibidos([a], 7999.99, 'c1', CEDULA), /no puede pasar del total/);
  assert.match(errorDeRecibidos([{ ...a, value: 0 }], 25000, 'c1', CEDULA), /mayor que cero/);
  assert.match(errorDeRecibidos([{ ...a, value: NaN }], 25000, 'c1', CEDULA), /mayor que cero/);
  assert.match(errorDeRecibidos([{ ...a, name: ' ' }], 25000, 'c1', CEDULA), /descripción/);
});

test('sin cédula no se recibe', () => {
  const falta = 'Sin la cédula no se puede recibir el artículo. Es la constancia de quién lo entregó.';
  assert.equal(errorDeRecibidos([a], 20000, 'c1', null), falta);
  assert.equal(errorDeRecibidos([a], 20000, 'c1'), falta);
  assert.equal(errorDeRecibidos([], 20000, 'c1', null), null); // sin artículos no se pide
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
    [{ type_id: 't1', name: 'iPhone 11', identifier: '356', condition: null, data: { color: 'Negro' }, value: 8000, agreed_value: 8000, notes: null }],
  );
  const [conDescuento] = filasDeRecibidos([{ ...a, value: 6779.66, agreedValue: 8000 }]);
  assert.deepEqual([conDescuento.value, conDescuento.agreed_value], [6779.66, 8000]);
});

const parsear = (s) => (s.trim() === '' ? undefined : Number(s.replace(/,/g, '')));
const tipo = {
  id: 't1', name: 'Teléfono', identifierLabel: 'IMEI', isVehicle: false, itbisExempt: false, position: 0, isActive: true,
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

test('lo que está en venta sigue disponible solo en su sucursal y sin vender', () => {
  const p = { status: 'for_sale', branchId: 'b1', product: { stock: 1, isActive: true, branchId: 'b1' } };
  const v = { status: 'for_sale', branchId: 'b1', vehicle: { status: 'disponible', branchId: 'b1' } };
  assert.equal(sigueDisponible(p), true);
  assert.equal(sigueDisponible({ ...p, product: { ...p.product, stock: 0 } }), false);
  assert.equal(sigueDisponible({ ...p, product: { ...p.product, isActive: false } }), false);
  assert.equal(sigueDisponible({ ...p, product: { ...p.product, branchId: 'b2' } }), false);
  assert.equal(sigueDisponible(v), true);
  assert.equal(sigueDisponible({ ...v, vehicle: { status: 'vendido', branchId: 'b1' } }), false);
  assert.equal(sigueDisponible({ status: 'for_sale', branchId: 'b1' }), false); // artículo borrado
  assert.equal(sigueDisponible({ ...p, status: 'received' }), false);
});

test('desglose por método: el dinero en el suyo y el artículo aparte', () => {
  assert.deepEqual(dineroPorMetodo({ paymentMethod: 'card', total: 25000, tradeInTotal: 8000 }), { metodo: 'card', dinero: 17000, articulo: 8000 });
  assert.deepEqual(dineroPorMetodo({ paymentMethod: 'cash', total: 500 }), { metodo: 'cash', dinero: 500, articulo: 0 });
});

test('anular: qué se le devuelve al cliente', () => {
  const rd = (n) => `RD$${n}`;
  const tel = { name: 'iPhone 11', value: 8000, vuelveArticulo: true };
  assert.deepEqual(devolucionAlAnular([tel], 17000, rd), { dinero: 17000, texto: 'Se devuelve «iPhone 11» y RD$17000.' });
  assert.deepEqual(devolucionAlAnular([tel], 0, rd), { dinero: 0, texto: 'Se devuelve «iPhone 11».' });
  assert.deepEqual(devolucionAlAnular([{ ...tel, vuelveArticulo: false }], 17000, rd), {
    dinero: 25000, texto: '«iPhone 11» ya no está disponible: se devuelve su valor, RD$8000. En total se devuelve RD$25000.',
  });
  assert.deepEqual(devolucionAlAnular([tel, { name: 'TV', value: 100, vuelveArticulo: false }], 50, rd), {
    dinero: 150, texto: '«TV» ya no está disponible: se devuelve su valor, RD$100. En total se devuelve «iPhone 11» y RD$150.',
  });
});

test('al poner en venta se aprovecha lo escrito al recibir', () => {
  const data = { marca: 'Honda', ano: 2020, no_matricula: 'M1' };
  assert.equal(datoParecido(data, ['marca']), 'Honda');
  assert.equal(datoParecido(data, ['año', 'ano']), '2020');
  assert.equal(datoParecido(data, ['matricula']), 'M1');
  assert.equal(datoParecido(data, ['placa']), '');
});
test('pagado en dinero: con la devuelta, y nunca negativo en una venta anulada', () => {
  assert.equal(pagadoEnDinero({ amountPaid: 25500, tradeInTotal: 8000 }), 17500);
  assert.equal(pagadoEnDinero({ amountPaid: 500 }), 500);
  assert.equal(pagadoEnDinero({ amountPaid: 0, tradeInTotal: 8000 }), 0);
});

test('de lo descontado, qué es ITBIS y qué es ISR', () => {
  assert.equal(descuentosDeRecibido({ value: 8000, agreedValue: 8000, isrDescontado: 0 }), null);
  assert.equal(descuentosDeRecibido({ value: 8000 }), null); // el recibo sin permiso para ver Recibidos
  assert.deepEqual(descuentosDeRecibido({ value: 6779.66, agreedValue: 8000 }), { acordado: 8000, itbis: 1220.34, isr: 0 });
  assert.deepEqual(descuentosDeRecibido({ value: 9700, agreedValue: 10000, isrDescontado: 300 }), { acordado: 10000, itbis: 0, isr: 300 });
  assert.deepEqual(descuentosDeRecibido({ value: 8220.34, agreedValue: 10000, isrDescontado: 254.24 }), { acordado: 10000, itbis: 1525.42, isr: 254.24 });
});
