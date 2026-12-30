// Pruebas de lo que se le paga a una persona sin RNC en Gastos y Cuentas por Pagar: cuánto
// ITBIS y cuánto ISR se retiene. La base repite estas cuentas (compra_calcular_pago):
// supabase/tests/compra_gastos.sql usa los mismos números.
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  CONCEPTOS, avisoAlAnularCompra, avisoDePersona, calcularPago, conceptoDe, estaVivo, estadoDeCompra, laQueVale, montoDeLinea, loQueFalta, porResolver, porSeccion,
  retieneIsrDeFabrica, rotuloIsr,
} from '../../src/lib/comprobante-compra.ts';

const pago = (montos, o = {}) => calcularPago(montos, { regla: 'empresa', exento: false, tasa: 3, asumido: false, ...o });

test('un trabajo técnico de 5,000 con cada regla', () => {
  assert.deepEqual(pago([5000]), { base: 5000, itbis: 900, isr: 150, total: 5900, neto: 4850, dgii: 1050 });
  assert.deepEqual(pago([5000], { regla: 'descuento' }), { base: 4237.29, itbis: 762.71, isr: 127.12, total: 5000, neto: 4110.17, dgii: 889.83 });
  assert.deepEqual(pago([5000], { regla: 'sin_itbis' }), { base: 5000, itbis: 0, isr: 150, total: 5000, neto: 4850, dgii: 150 });
});

test('ya le pagó completo: la empresa pone lo retenido', () => {
  const completo = { base: 5154.64, itbis: 927.84, isr: 154.64, total: 6082.48, neto: 5000, dgii: 1082.48 };
  assert.deepEqual(pago([5000], { asumido: true }), completo);
  // Con la regla de descontar, el ITBIS también lo pone la empresa: la persona ya cobró todo.
  assert.deepEqual(pago([5000], { asumido: true, regla: 'descuento' }), completo);
  assert.deepEqual(pago([5000], { asumido: true, regla: 'descuento', tasa: 0 }), { base: 5000, itbis: 900, isr: 0, total: 5900, neto: 5000, dgii: 900 });
  assert.deepEqual(pago([5000], { asumido: true, regla: 'sin_itbis', tasa: 15 }), { base: 5882.35, itbis: 0, isr: 882.35, total: 5882.35, neto: 5000, dgii: 882.35 });
});

test('un exento va sin ITBIS con cualquier regla, y el ISR sale de lo acordado', () => {
  for (const regla of ['empresa', 'descuento', 'sin_itbis']) {
    assert.deepEqual(pago([5000], { regla, exento: true, tasa: 15 }), { base: 5000, itbis: 0, isr: 750, total: 5000, neto: 4250, dgii: 750 }, regla);
  }
});

test('las cuentas cuadran siempre', () => {
  for (const monto of [0.01, 33.33, 100.01, 7999.99])
    for (const regla of ['empresa', 'descuento', 'sin_itbis'])
      for (const tasa of [0, 3, 15])
        for (const asumido of [false, true]) {
          const p = pago([monto], { regla, tasa, asumido });
          const que = JSON.stringify({ monto, regla, tasa, asumido });
          const c = (n) => Math.round(n * 100);
          assert.equal(c(p.neto) + c(p.isr), c(p.base), que);
          assert.equal(c(p.base) + c(p.itbis), c(p.total), que);
          assert.equal(c(p.itbis) + c(p.isr), c(p.dgii), que);
          if (asumido) assert.equal(c(p.neto), c(monto), que);
        }
});

test('con varios productos se redondea por línea, como en el comprobante', () => {
  assert.deepEqual(pago([33.33, 33.33, 33.33], { tasa: 0 }), { base: 99.99, itbis: 18, isr: 0, total: 117.99, neto: 99.99, dgii: 18 });
  assert.deepEqual(pago([]), { base: 0, itbis: 0, isr: 0, total: 0, neto: 0, dgii: 0 });
});

test('los conceptos: qué se retiene y el tipo de gasto que se sugiere', () => {
  assert.deepEqual(CONCEPTOS.map((c) => [c.valor, c.tasa, c.servicio, c.tipoGasto]), [
    ['bien', 0, false, '09'],
    ['matricula', 3, false, '10'],
    ['tecnico', 3, true, '02'],
    ['profesional', 15, true, '02'],
    ['alquiler', 15, true, '03'],
  ]);
  assert.equal(conceptoDe('tecnico').nombre, 'Trabajo técnico o manual');
  assert.equal(rotuloIsr(3), 'Retención de ISR (3 %)');
});

test('quién retiene ISR de fábrica: el RNC de 9 dígitos', () => {
  assert.equal(retieneIsrDeFabrica('1-30-00000-1'), true);
  assert.equal(retieneIsrDeFabrica('001-0000001-7'), false);
  assert.equal(retieneIsrDeFabrica(''), false);
  assert.equal(retieneIsrDeFabrica(undefined), false);
});

test('lo que se le dice a quien registra', () => {
  const bien = { ecfActiva: true, hayNumeros: true };
  assert.equal(avisoDePersona('no_aplica', bien), null);
  assert.equal(avisoDePersona('consultando', bien), null);
  assert.deepEqual(avisoDePersona('no_registrado', bien), { tono: 'ok', texto: 'No es contribuyente: el comprobante lo emitimos nosotros.' });
  assert.match(avisoDePersona('contribuyente', bien).texto, /darte su factura\. Elige «Me dio su factura»\.$/);
  for (const a of [avisoDePersona('sin_respuesta', bien), avisoDePersona('no_registrado', { ecfActiva: false, hayNumeros: null }),
    avisoDePersona('no_registrado', { ecfActiva: true, hayNumeros: false })]) {
    assert.equal(a.tono, 'aviso');
    assert.match(a.texto, /Puedes guardar: .*pendiente/);
  }
  assert.equal(avisoDePersona('no_registrado', { ecfActiva: true, hayNumeros: null }).tono, 'ok');
});

const compra = (o = {}) => ({
  id: 'c1', kind: 'compra', status: 'emitido', ncf: 'E410000000001', origen: 'gasto', expenseId: 'g1', sucursalId: 'b1', documento: '00100000017',
  nombre: 'Persona de Prueba', lineas: [{ nombre: 'Trabajo', acordado: 5000, base: 5000, itbis: 900, isr: 150 }], concepto: 'tecnico', tasaIsr: 3,
  base: 5000, itbis: 900, itbisRetenido: 900, isr: 150, total: 5900, tipoGasto: '02', formaPago: '01', operadoEl: '2027-01-10', emitidoEl: '2027-01-10', ...o,
});
const conEcf = (estado, o = {}) => compra({ ecf: { id: 'd1', estado, mensajesDgii: [] }, ...o });
const FACTURA = { origen: 'factura', expenseId: undefined, supplierInvoiceId: 'f1' };

test('dónde se corrige lo que la DGII rechazó, según de dónde salió', () => {
  for (const e of ['rechazado', 'error_datos']) {
    assert.match(estadoDeCompra(conEcf(e)).explicacion, /anula el gasto y regístralo de nuevo/, e);
    assert.match(estadoDeCompra(conEcf(e, FACTURA)).explicacion, /ficha del suplidor/, e);
    assert.match(estadoDeCompra(conEcf(e, { origen: 'venta' })).explicacion, /ficha del cliente/, e);
  }
  const contribuyente = { status: 'no_corresponde', ncf: undefined };
  assert.match(estadoDeCompra(compra(contribuyente)).explicacion, /Pídesela y anótala editando el gasto/);
  assert.match(estadoDeCompra(compra({ ...contribuyente, ...FACTURA })).explicacion, /Pídesela y anótala aquí abajo/);
  assert.doesNotMatch(estadoDeCompra(compra({ status: 'cancelado' })).explicacion, /cliente/);
});

test('estaVivo: con él no se edita ni se elimina el gasto', () => {
  for (const status of ['pendiente', 'emitido', 'externo']) assert.equal(estaVivo(compra({ status })), true, status);
  for (const status of ['no_corresponde', 'cancelado']) assert.equal(estaVivo(compra({ status })), false, status);
  assert.equal(estaVivo(undefined), false);
});

test('avisoAlAnularCompra: una frase por situación', () => {
  const cancela = 'El comprobante de compra se cancela, sin nota de crédito.';
  assert.equal(avisoAlAnularCompra(compra({ status: 'pendiente', motivo: 'dgii', ncf: undefined })), cancela);
  for (const e of ['rechazado', 'error_datos', 'sin_cupo']) assert.equal(avisoAlAnularCompra(conEcf(e)), cancela, e);
  assert.equal(avisoAlAnularCompra(conEcf('aceptado')), 'Sale una nota de crédito electrónica (E34) por el comprobante de compra E410000000001.');
  assert.match(avisoAlAnularCompra(conEcf('recibido')), /cuando la DGII acepte ese comprobante\.$/);
  assert.equal(avisoAlAnularCompra(compra({ status: 'externo' })),
    'El comprobante de compra E410000000001 se emitió fuera: anúlalo allá y anota aquí el número de la nota de crédito.');
});

test('de los comprobantes de un gasto vale el vigente; sin ninguno, el último', () => {
  const c = (id, extra) => ({ id, kind: 'compra', status: 'emitido', origen: 'gasto', lineas: [], ...extra });
  assert.equal(laQueVale([]), undefined);
  assert.equal(laQueVale([c('a', { status: 'no_corresponde' }), c('b', { status: 'pendiente' })]).id, 'b');
  assert.equal(laQueVale([c('a'), c('b', { status: 'cancelado' })]).id, 'a');
  assert.equal(laQueVale([c('a', { status: 'cancelado' }), c('b', { status: 'cancelado' })]).id, 'b');
  // Trae su nota dentro.
  assert.equal(laQueVale([c('a'), c('n', { kind: 'nota', modificaA: 'a' })]).nota.id, 'n');
});

test('cantidad por costo se redondea como en la base', () => {
  // En coma flotante, 1.005 × 100 da 100.49999: la base (numeric) da 1.01.
  assert.equal(montoDeLinea(1, 1.005), 1.01);
  assert.equal(montoDeLinea(0.5, 33.35), 16.68);
  assert.equal(montoDeLinea(2.375, 40.2), 95.48);
  assert.equal(montoDeLinea(20, 150), 3000);
  assert.equal(montoDeLinea(3, 0), 0);
});

test('por resolver: el comprobante o su nota', () => {
  const c = (extra) => ({ id: 'a', kind: 'compra', status: 'emitido', origen: 'gasto', lineas: [], ...extra });
  assert.equal(porResolver(undefined), false);
  assert.equal(porResolver(c({})), false);
  assert.equal(porResolver(c({ status: 'pendiente', motivo: 'dgii' })), true);
  assert.equal(porResolver(c({ nota: c({ kind: 'nota', status: 'pendiente', motivo: 'externo' }) })), true);
  // Esta sale sola: nadie tiene que hacer nada.
  assert.equal(porResolver(c({ nota: c({ kind: 'nota', status: 'pendiente', motivo: 'espera_original' }) })), false);
});

test('por sección: cuántos hay en cada una, en el orden del menú', () => {
  assert.deepEqual(porSeccion(['factura', 'gasto', 'factura']), [
    { origen: 'gasto', nombre: 'Gastos', permiso: 'expenses', ruta: '/expenses', cuantos: 1 },
    { origen: 'factura', nombre: 'Cuentas por Pagar', permiso: 'payables', ruta: '/payables', cuantos: 2 },
  ]);
  assert.deepEqual(porSeccion([]), []);
});

test('lo que falta: se dice por qué el botón está apagado', () => {
  const falta = (o = {}) => loQueFalta({ cedula: '00100000017', concepto: 'bien', fecha: '2026-12-29', hayMonto: true, situacion: 'no_registrado', ...o });
  assert.equal(falta(), null);
  assert.equal(falta({ situacion: 'sin_respuesta' }), null);
  assert.equal(falta({ cedula: null }), 'Falta la cédula.');
  assert.equal(falta({ cedula: null, concepto: undefined, hayMonto: false }), 'Falta la cédula, qué le pagas y el monto.');
  assert.equal(falta({ fecha: '', hayMonto: false }), 'Falta la fecha y el monto.');
  assert.equal(falta({ situacion: 'consultando' }), 'Esperando la respuesta de la DGII…');
  assert.equal(falta({ situacion: 'contribuyente' }), 'Esta persona te da su factura: elige «Me dio su factura».');
});
