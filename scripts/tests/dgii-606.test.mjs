// Pruebas del Formato 606. Lo que se espera de cada fila es lo que acepta la Herramienta de
// Pre-Validación de la DGII (4.0.0.9, julio de 2026), comprobado pasándole un archivo con cada caso.
import test from 'node:test';
import assert from 'node:assert/strict';

import { DGII_606_HEADERS, build606Txt, classify606, totales606 } from '../../src/lib/dgii-606.ts';
import { classify607 } from '../../src/lib/dgii-607.ts';
import { CONCEPTOS } from '../../src/lib/comprobante-compra.ts';

const CEDULA = '00100000017';
const compra = (extra = {}) => ({
  id: 'c1', kind: 'compra', status: 'emitido', ncf: 'E410000000001', saleId: 'v1', sucursalId: 's1',
  documento: CEDULA, nombre: 'Persona de Prueba', lineas: [], base: 8000, itbis: 1440, itbisRetenido: 1440, total: 9440,
  origen: 'venta', concepto: 'bien', tasaIsr: 0, isr: 0, tipoGasto: '09', formaPago: '05',
  operadoEl: '2027-01-10', emitidoEl: '2027-01-10', ...extra,
});
// Un trabajo técnico de 5,000, de un gasto pagado en efectivo.
const servicio = (extra = {}) => compra({
  origen: 'gasto', saleId: undefined, expenseId: 'g9', concepto: 'tecnico', tasaIsr: 3, isr: 150, tipoGasto: '02', formaPago: '01',
  base: 5000, itbis: 900, itbisRetenido: 900, total: 5900, ...extra,
});
const nota = (extra = {}) => compra({
  id: 'n1', kind: 'nota', modificaA: 'c1', ncf: 'E340000000009', operadoEl: '2027-01-20', emitidoEl: '2027-01-20', ...extra,
});
const ecf = (estado) => ({ id: 'e1', tipoEcf: 41, encf: 'E410000000001', estado, mensajesDgii: [] });
const factura = (extra = {}) => ({
  id: 'f1', supplier: { name: 'Suplidor', rnc: '101000001' }, ncf: 'B0100000005', expenseType: '09', issueDate: '2027-01-05',
  paymentDate: '2027-01-06', subtotalGoods: 1000, subtotalServices: 0, itbisFacturado: 180, itbisRetenido: 54,
  itbisProporcionalidad: 0, itbisLlevadoCosto: 0, isrRetentionType: '03', isrRetentionAmount: 100, impuestoSelectivo: 0,
  otrosImpuestos: 0, propinaLegal: 0, paymentForm: '02', total: 1180, ...extra,
});
const gasto = (extra = {}) => ({
  id: 'g1', description: 'Combustible', amount: 118, itbisAmount: 18, date: new Date(2027, 0, 8), rnc: '101000001',
  ncf: 'B0100000006', expenseType: '02', isGoods: true, paymentForm: '01', ...extra,
});
const enero = (compras, facturas = [], gastos = []) => classify606(facturas, gastos, '2027-01', compras);

test('el E41 lleva los 23 campos en su orden', () => {
  const { rows, excluded, repetidos } = enero([compra()]);
  assert.deepEqual(rows.map((r) => r.fields), [[
    '00100000017', '2', '09', 'E410000000001', '', '20270110', '20270110', '0.00', '8000.00', '8000.00', '1440.00', '1440.00',
    '0.00', '0.00', '1440.00', '0.00', '', '0.00', '0.00', '0.00', '0.00', '0.00', '05',
  ]]);
  assert.equal(rows[0].fields.length, DGII_606_HEADERS.length);
  assert.equal(rows[0].kind, 'purchase_receipt');
  assert.deepEqual([excluded, repetidos], [[], []]);
  assert.equal(build606Txt('130000001', '2027-01', rows).split('\r\n')[0], '606|130000001|202701|1');
});

test('sin ITBIS (opción C o exento): la fila va con el ITBIS en cero', () => {
  const [r] = enero([compra({ itbis: 0, itbisRetenido: 0, total: 8000 })]).rows;
  assert.deepEqual([r.fields[8], r.fields[10], r.fields[11], r.fields[14]], ['8000.00', '0.00', '0.00', '0.00']);
});

test('entra en el mes en que se emitió; el pago no puede ir con una fecha anterior', () => {
  const c = compra({ operadoEl: '2027-01-28', emitidoEl: '2027-02-03' });
  assert.equal(enero([c]).rows.length, 0);
  const [r] = classify606([], [], '2027-02', [c]).rows;
  assert.deepEqual(r.fields.slice(5, 7), ['20270203', '20270203']);
});

// La DGII no lleva al 606 la nota de un comprobante de compra: el E41 sale con lo que quedó de él.
test('una nota por una parte: el E41 sale rebajado y la nota no va', () => {
  const { rows, excluded } = enero([compra({ nota: nota({ base: 3000, itbis: 540, itbisRetenido: 540, total: 3540 }) })]);
  assert.equal(rows.length, 1);
  assert.deepEqual(rows[0].fields.slice(3, 5), ['E410000000001', '']);
  assert.deepEqual(rows[0].fields.slice(7, 12), ['0.00', '5000.00', '5000.00', '900.00', '900.00']);
  assert.deepEqual(totales606(rows), { compras: 5000, itbis: 900, retenido: 900, adelantar: 900, itbisRetenido: 900, isrRetenido: 0 });
  assert.deepEqual(excluded.map((e) => e.kind), ['purchase_note']);
  assert.match(excluded[0].reason, /E410000000001 ya sale con el monto rebajado/);
});

test('una nota por todo: no va ninguno de los dos, y se dice una vez', () => {
  const { rows, excluded } = enero([compra({ nota: nota() })]);
  assert.deepEqual(rows, []);
  assert.deepEqual(excluded.map((e) => e.kind), ['purchase_receipt']);
  assert.match(excluded[0].reason, /Lo anuló la nota E340000000009/);
  assert.doesNotMatch(excluded[0].reason, /envíalo de nuevo/);
});

test('una nota de un mes posterior corrige el 606 del mes del comprobante', () => {
  const deFebrero = { operadoEl: '2027-02-02', emitidoEl: '2027-02-02' };
  const total = compra({ nota: nota(deFebrero) });
  const parcial = compra({ nota: nota({ ...deFebrero, base: 3000, itbis: 540, itbisRetenido: 540, total: 3540 }) });
  assert.deepEqual(enero([total]).rows, []);
  assert.match(enero([total]).excluded[0].reason, /Si ya enviaste el 606 de este mes, envíalo de nuevo/);
  assert.equal(enero([parcial]).rows[0].fields[9], '5000.00');
  for (const c of [total, parcial]) {
    const { rows, excluded } = classify606([], [], '2027-02', [c]);
    assert.deepEqual([rows, excluded.map((e) => e.kind)], [[], ['purchase_note']]);
    assert.match(excluded[0].reason, /enero de 2027/);
  }
});

test('una nota que la DGII rechazó, o que no ha salido, no rebaja nada', () => {
  for (const extra of [{ ecf: ecf('rechazado') }, { ecf: ecf('sin_cupo') }, { status: 'pendiente', ncf: undefined, emitidoEl: undefined }]) {
    assert.equal(enero([compra({ nota: nota(extra) })]).rows[0].fields[9], '8000.00');
  }
  assert.match(enero([compra({ nota: nota({ ecf: ecf('rechazado') }) })]).excluded[0].reason, /rechaz/i);
});

// Uno emitido fuera puede tener fecha del mes anterior al de la operación.
test('el pago tampoco puede ir en un mes posterior al del comprobante', () => {
  const c = compra({ status: 'externo', operadoEl: '2027-02-02', emitidoEl: '2027-01-30' });
  assert.deepEqual(enero([c]).rows[0].fields.slice(5, 7), ['20270130', '20270130']);
});

test('lo que no tiene un comprobante válido no entra', () => {
  for (const status of ['pendiente', 'no_corresponde', 'cancelado']) {
    const { rows, excluded } = enero([compra({ status, ncf: undefined, emitidoEl: undefined })]);
    assert.deepEqual([rows, excluded], [[], []], status);
  }
});

test('el emitido fuera entra con el número y la fecha que se anotaron', () => {
  const [r] = enero([compra({ status: 'externo', ncf: 'E410000000077', emitidoEl: '2027-01-15' })]).rows;
  assert.deepEqual([r.fields[3], r.fields[5]], ['E410000000077', '20270115']);
});

test('el que la DGII rechazó, o no ha salido, va a excluidos con su motivo', () => {
  const de = (estado) => enero([compra({ ecf: ecf(estado) })]);
  assert.equal(de('rechazado').rows.length, 0);
  assert.match(de('rechazado').excluded[0].reason, /rechaz/i);
  for (const estado of ['error_datos', 'sin_cupo']) {
    assert.equal(de(estado).rows.length, 0, estado);
    assert.match(de(estado).excluded[0].reason, /no ha salido/i, estado);
  }
  for (const estado of ['aceptado', 'aceptado_condicional', 'recibido', 'por_enviar']) assert.equal(de(estado).rows.length, 1, estado);
});

test('el mismo E41 anotado también en Gastos o en Cuentas por Pagar se avisa', () => {
  const g = gasto({ ncf: ' e410000000001 ', rnc: '001-0000001-7' });
  assert.deepEqual(enero([compra()], [], [g]).repetidos, ['E410000000001']);
  const f = factura({ ncf: 'E410000000001', supplier: { name: 'Persona', rnc: CEDULA } });
  assert.deepEqual(enero([compra()], [f]).repetidos, ['E410000000001']);
  // El mismo número de otro emisor no es el mismo comprobante.
  assert.deepEqual(enero([compra()], [], [gasto({ ncf: 'E410000000001' })]).repetidos, []);
});

test('un servicio: va en su casilla, con el tipo y el monto del ISR y su forma de pago', () => {
  const { rows } = enero([servicio()]);
  assert.deepEqual(rows[0].fields, [
    '00100000017', '2', '02', 'E410000000001', '', '20270110', '20270110', '5000.00', '0.00', '5000.00', '900.00', '900.00',
    '0.00', '0.00', '900.00', '0.00', '04', '150.00', '0.00', '0.00', '0.00', '0.00', '01',
  ]);
  assert.equal(rows[0].retenido, 1050);
  assert.deepEqual(totales606(rows), { compras: 5000, itbis: 900, retenido: 1050, adelantar: 900, itbisRetenido: 900, isrRetenido: 150 });
});

test('cada concepto va a su casilla (servicios o bienes) y con su tipo de ISR', () => {
  const casillas = Object.fromEntries(CONCEPTOS.map((c) => {
    const f = enero([servicio({ concepto: c.valor, tasaIsr: c.tasa, isr: 50 * c.tasa })]).rows[0].fields;
    assert.deepEqual([f[7], f[8]], c.valor === 'bien' ? ['0.00', '5000.00'] : ['5000.00', '0.00'], c.valor);
    return [c.valor, f[16]];
  }));
  assert.deepEqual(casillas, { bien: '', matricula: '04', tecnico: '04', profesional: '02', alquiler: '01' });
  // A quien no se le retuvo no se le pone tipo de retención.
  assert.deepEqual(enero([servicio({ isr: 0 })]).rows[0].fields.slice(16, 18), ['', '0.00']);
});

// La DGII solo acepta retención de renta sobre el monto de servicios, y un vehículo la lleva.
test('un vehículo va en servicios solo si se le retuvo ISR', () => {
  const vehiculo = (extra) => enero([compra({ concepto: 'matricula', tasaIsr: 3, isr: 240, ...extra })]).rows[0].fields;
  assert.deepEqual(vehiculo().slice(7, 10), ['8000.00', '0.00', '8000.00']);
  assert.deepEqual(vehiculo().slice(16, 18), ['04', '240.00']);
  assert.deepEqual(vehiculo({ isr: 0, tasaIsr: 0 }).slice(7, 10), ['0.00', '8000.00', '8000.00']);
});

test('un vehículo recibido junto a otro artículo: en servicios va solo el vehículo', () => {
  const linea = (tradeInId, base, isr) => ({ tradeInId, nombre: tradeInId, acordado: base, base, itbis: 0, isr });
  const moto = linea('moto', 5000, 150);
  const juntos = { concepto: 'matricula', tasaIsr: 3, isr: 150, itbis: 0, itbisRetenido: 0, total: 8000, lineas: [moto, linea('reloj', 3000, 0)] };
  assert.deepEqual(enero([compra(juntos)]).rows[0].fields.slice(7, 10), ['5000.00', '3000.00', '8000.00']);
  // El reloj volvió a su dueño: queda la moto. Y al revés, queda un artículo sin retención.
  const sinReloj = nota({ ...juntos, isr: 0, base: 3000, total: 3000, lineas: [linea('reloj', 3000, 0)] });
  assert.deepEqual(enero([compra({ ...juntos, nota: sinReloj })]).rows[0].fields.slice(7, 10), ['5000.00', '0.00', '5000.00']);
  const sinMoto = nota({ ...juntos, base: 5000, total: 5000, lineas: [moto] });
  const [r] = enero([compra({ ...juntos, nota: sinMoto })]).rows;
  assert.deepEqual([...r.fields.slice(7, 10), ...r.fields.slice(16, 18)], ['0.00', '3000.00', '3000.00', '', '0.00']);
});

test('la nota de un servicio también devuelve el ISR', () => {
  const parte = nota({ ...servicio({ base: 2000, itbis: 360, itbisRetenido: 360, isr: 60, total: 2360 }), id: 'n1', kind: 'nota', ncf: 'E340000000009' });
  const { rows } = enero([servicio({ nota: parte })]);
  assert.deepEqual(rows[0].fields.slice(16, 18), ['04', '90.00']);
  assert.deepEqual(totales606(rows), { compras: 3000, itbis: 540, retenido: 630, adelantar: 540, itbisRetenido: 540, isrRetenido: 90 });
});

// La DGII no acepta un centavo por encima del porcentaje, y en el medio centavo no siempre redondea hacia arriba.
test('el ISR nunca pasa del porcentaje del monto, pero en los totales va el que se retuvo', () => {
  const isr = (base, tasa, retenido, concepto = 'tecnico') => enero([servicio({ concepto, base, tasaIsr: tasa, isr: retenido })]).rows[0].fields[17];
  assert.deepEqual([isr(100.5, 3, 3.02), isr(5000.5, 3, 150.02), isr(100.1, 15, 15.02, 'profesional')], ['3.01', '150.01', '15.01']);
  assert.deepEqual([isr(10309.28, 3, 309.28), isr(1234.57, 15, 185.19, 'profesional'), isr(5000, 3, 150)], ['309.28', '185.19', '150.00']);
  assert.equal(totales606(enero([servicio({ base: 100.5, isr: 3.02 })]).rows).isrRetenido, 3.02);
});

test('la factura con su comprobante de compra no entra dos veces, ni sale como excluida', () => {
  const f = (status) => factura({ ncf: undefined, compra: servicio({ origen: 'factura', status }) });
  for (const status of ['pendiente', 'emitido', 'externo']) {
    const { rows, excluded } = classify606([f(status)], [], '2027-01');
    assert.deepEqual([rows, excluded], [[], []], status);
  }
  // Le tocaba dar su factura: sin ella no se reporta, y se dice.
  assert.match(classify606([f('no_corresponde')], [], '2027-01').excluded[0].reason, /Sin NCF/);
});

test('lo que hay que resolver dice en qué sección', () => {
  const donde = (origen) => enero([servicio({ origen, ecf: ecf('rechazado') })]).excluded[0].reason;
  assert.match(donde('venta'), /desde Recibidos\.$/);
  assert.match(donde('gasto'), /desde Gastos\.$/);
  assert.match(donde('factura'), /desde Cuentas por Pagar\.$/);
});

test('sin comprobantes de compras, facturas y gastos salen como siempre', () => {
  const { rows, repetidos } = classify606([factura()], [gasto()], '2027-01');
  assert.deepEqual(rows.map((r) => r.fields), [
    ['101000001', '1', '09', 'B0100000005', '', '20270105', '20270106', '0.00', '1000.00', '1000.00', '180.00', '54.00',
      '0.00', '0.00', '180.00', '0.00', '03', '100.00', '0.00', '0.00', '0.00', '0.00', '02'],
    ['101000001', '1', '02', 'B0100000006', '', '20270108', '20270108', '0.00', '100.00', '100.00', '18.00', '0.00',
      '0.00', '0.00', '18.00', '0.00', '', '0.00', '0.00', '0.00', '0.00', '0.00', '01'],
  ]);
  assert.deepEqual(repetidos, []);
  assert.deepEqual(totales606(rows), { compras: 1100, itbis: 198, retenido: 154, adelantar: 198, itbisRetenido: 54, isrRetenido: 100 });
});

test('una factura que se paga otro mes: en el suyo va sin fecha de pago ni retención', () => {
  const [r] = classify606([factura({ paymentDate: '2027-02-05' })], [], '2027-01').rows;
  assert.equal(r.mode, 'base_only');
  assert.deepEqual([r.fields[5], r.fields[6], r.fields[9], r.fields[11], r.fields[16], r.fields[17]], ['20270105', '', '1000.00', '0.00', '', '0.00']);
});

test('y en el mes en que se paga vuelve con todos sus montos, sin sumar dos veces', () => {
  const [r] = classify606([factura({ paymentDate: '2027-02-05' })], [], '2027-02').rows;
  assert.equal(r.mode, 'retention_only');
  assert.deepEqual(r.fields.slice(5, 12), ['20270105', '20270205', '0.00', '1000.00', '1000.00', '180.00', '54.00']);
  assert.deepEqual(r.fields.slice(14, 18), ['180.00', '0.00', '03', '100.00']);
  assert.deepEqual(totales606([r]), { compras: 0, itbis: 0, retenido: 154, adelantar: 0, itbisRetenido: 54, isrRetenido: 100 });
});

test('una factura pagada antes de emitirse entra completa en su mes', () => {
  const f = factura({ paymentDate: '2026-12-28' });
  assert.deepEqual(classify606([f], [], '2026-12').rows, []);
  const [r] = classify606([f], [], '2027-01').rows;
  assert.deepEqual([r.mode, r.fields[5], r.fields[6], r.fields[11]], ['full', '20270105', '20270105', '54.00']);
});

test('una factura de consumo no va en el 606, y se dice', () => {
  for (const ncf of ['B0200000001', ' e320000000001 ']) {
    const { rows, excluded } = classify606([factura({ ncf })], [gasto({ ncf })], '2027-01');
    assert.deepEqual(rows, [], ncf);
    assert.deepEqual(excluded.map((e) => e.kind), ['invoice', 'expense']);
    for (const e of excluded) assert.match(e.reason, /factura de consumo/i);
  }
});

test('607: con el ITBIS descontado, en Permuta va lo reconocido', () => {
  const venta = {
    id: 'v1', ncf: 'B0100000001', ncfType: 'fiscal', customer: { name: 'Cliente', rnc: '00100000017' }, createdAt: new Date(2027, 0, 10), subtotal: 16949.15, itbisAmount: 3050.85,
    total: 20000, amountPaid: 20000, tradeInTotal: 6779.66, paymentMethod: 'cash', paymentStatus: 'paid', items: [],
  };
  const { fields } = classify607([venta], []).rows[0];
  assert.deepEqual([fields[16], fields[21]], ['13220.34', '6779.66']);
});
