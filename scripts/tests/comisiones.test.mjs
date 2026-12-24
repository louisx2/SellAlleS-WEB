// Pruebas de la cuenta de comisiones (src/lib/comisiones.ts). La base congela el
// % en cada venta; aquí solo se comprueba la aritmética y qué no comisiona.
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  baseComisionable,
  comisionDeVenta,
  parsePorcentaje,
  formatPorcentaje,
  excluirComisionDeCamarero,
  repartosDeCamarero,
  descontarPlatosDeCamarero,
} from '../../src/lib/comisiones.ts';

test('la base es lo vendido sin ITBIS', () => {
  assert.equal(baseComisionable({ total: 1180, itbisAmount: 180 }), 1000);
  assert.equal(baseComisionable({ total: 500, itbisAmount: 0 }), 500);
});

test('la propina legal no comisiona: no es venta del negocio', () => {
  assert.equal(baseComisionable({ total: 448, itbisAmount: 63, propinaLegal: 35 }), 350);
  assert.equal(comisionDeVenta({ total: 448, itbisAmount: 63, propinaLegal: 35, commissionRate: 5 }), 17.5);
});

test('la comisión es el % congelado sobre la base', () => {
  assert.equal(comisionDeVenta({ total: 1180, itbisAmount: 180, commissionRate: 5 }), 50);
  assert.equal(comisionDeVenta({ total: 1000, itbisAmount: 0, commissionRate: 3.5 }), 35);
  // Redondeo a centavos.
  assert.equal(comisionDeVenta({ total: 333.33, itbisAmount: 0, commissionRate: 2.5 }), 8.33);
});

test('sin % congelado no comisiona (venta de antes del módulo o sin membresía)', () => {
  assert.equal(comisionDeVenta({ total: 1000, itbisAmount: 0 }), 0);
  assert.equal(comisionDeVenta({ total: 1000, itbisAmount: 0, commissionRate: null }), 0);
});

test('una venta anulada no comisiona', () => {
  assert.equal(
    comisionDeVenta({ total: 1000, itbisAmount: 0, commissionRate: 5, cancelledAt: new Date() }),
    0,
  );
});

test('un % de 0 comisiona 0', () => {
  assert.equal(comisionDeVenta({ total: 1000, itbisAmount: 0, commissionRate: 0 }), 0);
});

test('parsePorcentaje acepta coma, signo de % y vacío; rechaza fuera de rango', () => {
  assert.equal(parsePorcentaje('5'), 5);
  assert.equal(parsePorcentaje(' 2,5 '), 2.5);
  assert.equal(parsePorcentaje('10%'), 10);
  assert.equal(parsePorcentaje(''), 0);
  assert.equal(parsePorcentaje('3.456'), 3.46);
  assert.equal(parsePorcentaje('101'), null);
  assert.equal(parsePorcentaje('-1'), null);
  assert.equal(parsePorcentaje('abc'), null);
});

test('formatPorcentaje', () => {
  assert.equal(formatPorcentaje(null), '—');
  assert.equal(formatPorcentaje(undefined), '—');
  assert.equal(formatPorcentaje(5), '5%');
});

test('la venta de un pedido con comisión de camarero no comisiona al vendedor', () => {
  assert.deepEqual(excluirComisionDeCamarero([{ id: 'a' }, { id: 'b' }], new Set(['b'])), [{ id: 'a' }]);
  assert.deepEqual(excluirComisionDeCamarero([{ id: 'a' }], new Set()), [{ id: 'a' }]);
});

// La factura del diseño (§5.7): 2 noches 3,600, cena 850 (camarero al 3 %) y desayuno 400 (sin
// camarero); 10 % solo en la comida (125) e ITBIS 873. El vendedor de la habitación, al 5 %.
const factura = (extra = {}) => ({
  id: 'f1', subtotal: 4850, total: 5848, itbisAmount: 873, propinaLegal: 125, commissionRate: 5, ...extra,
});
const reparto = (orderId, rate, subtotal, itbis, propina, devuelto = false) => ({
  sale_id: 'f1', order_id: orderId, subtotal, itbis_amount: itbis, propina_legal: propina,
  total: subtotal + itbis + propina,
  returned_subtotal: devuelto ? subtotal : 0, returned_itbis: devuelto ? itbis : 0,
  returned_propina: devuelto ? propina : 0, returned_total: devuelto ? subtotal + itbis + propina : 0,
  restaurant_orders: { commission_rate: rate },
});

test('factura de habitación: al vendedor se le quitan solo los platos con comisión de camarero', () => {
  const repartos = repartosDeCamarero([reparto('cena', 3, 850, 153, 85), reparto('desayuno', null, 400, 72, 40)]);
  assert.deepEqual(repartos, [{ saleId: 'f1', subtotal: 850, itbisAmount: 153, propinaLegal: 85, total: 1088 }]);
  const [v] = descontarPlatosDeCamarero([factura()], repartos);
  assert.equal(baseComisionable(v), 4000);
  assert.equal(comisionDeVenta(v), 200);
  assert.equal(v.subtotal, 4000);
  // El camarero: 3 % de sus 850.
  assert.equal(comisionDeVenta({ ...repartos[0], commissionRate: 3 }), 25.5);
});

test('factura de habitación: devuelto el plato del camarero, el vendedor queda igual y el camarero en 0', () => {
  const repartos = repartosDeCamarero([reparto('cena', 3, 850, 153, 85, true)]);
  // La venta ya neta (ventaNeta) de lo devuelto.
  const neta = factura({ subtotal: 4000, total: 4760, itbisAmount: 720, propinaLegal: 40 });
  const [v] = descontarPlatosDeCamarero([neta], repartos);
  assert.equal(comisionDeVenta(v), 200);
  assert.equal(comisionDeVenta({ ...repartos[0], commissionRate: 3 }), 0);
});

test('dos pedidos con comisión en la misma factura se descuentan los dos; las otras ventas no se tocan', () => {
  const repartos = repartosDeCamarero([reparto('cena', 3, 850, 153, 85), reparto('desayuno', 0, 400, 72, 40)]);
  const otra = { id: 'v2', total: 118, itbisAmount: 18, commissionRate: 5 };
  const [f, o] = descontarPlatosDeCamarero([factura(), otra], repartos);
  assert.equal(baseComisionable(f), 3600);
  assert.equal(o, otra);
});

test('centavos de más en lo devuelto: lo de la habitación no baja de 0', () => {
  const neta = { id: 'f1', total: 1087.98, subtotal: 849.99, itbisAmount: 152.99, propinaLegal: 85, commissionRate: 5 };
  const [v] = descontarPlatosDeCamarero([neta], [{ saleId: 'f1', subtotal: 850, itbisAmount: 153, propinaLegal: 85, total: 1088 }]);
  assert.deepEqual([v.subtotal, v.total, v.itbisAmount, v.propinaLegal], [0, 0, 0, 0]);
  assert.equal(comisionDeVenta(v), 0);
  // Aunque un centavo quede en el ITBIS y no en el total, la base no sale negativa.
  const [w] = descontarPlatosDeCamarero(
    [{ id: 'f1', total: 1088, itbisAmount: 153.01, propinaLegal: 85 }],
    [{ saleId: 'f1', subtotal: 850, itbisAmount: 153, propinaLegal: 85, total: 1088 }],
  );
  assert.equal(baseComisionable(w), 0);
});

test('una venta del Restaurante de siempre con camarero se excluye completa', () => {
  const ventas = [{ id: 'mesa', total: 1088, itbisAmount: 153, propinaLegal: 85 }, factura()];
  const quedan = descontarPlatosDeCamarero(excluirComisionDeCamarero(ventas, new Set(['mesa'])), []);
  assert.deepEqual(quedan.map((v) => v.id), ['f1']);
});

test('un reparto cuyo pedido no se puede leer no se toma por «sin comisión»: avisa', () => {
  const aviso = {
    message: 'Tu usuario no puede ver los pedidos del Restaurante: a las facturas de habitación no se les restaron los platos de los camareros.',
  };
  const ilegible = { ...reparto('cena', 3, 850, 153, 85), restaurant_orders: null };
  assert.throws(() => repartosDeCamarero([reparto('desayuno', null, 400, 72, 40), ilegible]), aviso);
  const { restaurant_orders: _, ...sinClave } = ilegible;
  assert.throws(() => repartosDeCamarero([sinClave]), aviso);
});

test('un pedido legible y sin comisión no se descuenta, y no es un error', () => {
  const repartos = repartosDeCamarero([reparto('desayuno', null, 400, 72, 40)]);
  assert.deepEqual(repartos, []);
  const venta = factura();
  assert.equal(descontarPlatosDeCamarero([venta], repartos)[0], venta);
});
