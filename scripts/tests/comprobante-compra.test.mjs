// Pruebas del Comprobante de Compras: el ITBIS de lo que se recibe, a quién le toca
// y cuándo se avisa de los pendientes. La base repite estas cuentas
// (compra_calcular, compra_situacion): supabase/tests/comprobante_compra.sql usa los
// mismos números.
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  aplicarRegla, avisoDeEntrega, avisoDePendientes, calcularCompra, reglaQueAplica, situacionDeDgii,
} from '../../src/lib/comprobante-compra.ts';

test('las tres opciones con 8,000', () => {
  assert.deepEqual(calcularCompra(8000, 'empresa', false), { base: 8000, itbis: 1440, total: 9440, reconocido: 8000 });
  assert.deepEqual(calcularCompra(8000, 'descuento', false), { base: 6779.66, itbis: 1220.34, total: 8000, reconocido: 6779.66 });
  assert.deepEqual(calcularCompra(8000, 'sin_itbis', false), { base: 8000, itbis: 0, total: 8000, reconocido: 8000 });
});

test('un exento va sin ITBIS con cualquier opción', () => {
  for (const r of ['empresa', 'descuento', 'sin_itbis']) {
    assert.deepEqual(calcularCompra(500, r, true), { base: 500, itbis: 0, total: 500, reconocido: 500 });
  }
});

test('con descuento, base + ITBIS da siempre lo acordado', () => {
  for (const a of [0.01, 0.99, 33.33, 100.01, 7999.99]) {
    const c = calcularCompra(a, 'descuento', false);
    assert.equal(Math.round((c.base + c.itbis) * 100), Math.round(a * 100));
    assert.equal(c.total, a);
  }
});

test('nunca se descuenta a quien no toca', () => {
  assert.equal(reglaQueAplica('descuento', 'contribuyente'), null);
  assert.equal(reglaQueAplica('descuento', 'no_aplica'), null);
  assert.equal(reglaQueAplica('descuento', 'consultando'), null);
  assert.equal(reglaQueAplica('descuento', 'sin_respuesta'), 'empresa');
  assert.equal(reglaQueAplica('descuento', 'no_registrado'), 'descuento');
  assert.equal(reglaQueAplica('sin_itbis', 'sin_respuesta'), 'sin_itbis');
});

const articulo = (value, typeId) => ({ name: 'Usado', value, typeId, data: {}, photos: [] });

test('los artículos del cobro: lo reconocido en `value` y lo acordado aparte', () => {
  const items = [articulo(8000), articulo(500, 'exento')];
  const con = (situacion, regla = 'descuento') =>
    aplicarRegla(items, { regla, situacion, tiposExentos: new Set(['exento']) }).map((i) => [i.agreedValue, i.value]);
  assert.deepEqual(con('no_registrado'), [[8000, 6779.66], [500, 500]]);
  assert.deepEqual(con('no_registrado', 'empresa'), [[8000, 8000], [500, 500]]);
  for (const s of ['no_aplica', 'consultando', 'contribuyente', 'sin_respuesta']) {
    assert.deepEqual(con(s), [[8000, 8000], [500, 500]], s);
  }
  assert.equal(items[0].value, 8000); // no toca los originales
});

test('una DGII lenta no tranca el cobro', async () => {
  assert.equal(await situacionDeDgii(new Promise(() => {}), 10), 'sin_respuesta');
  assert.equal(await situacionDeDgii(Promise.reject(new Error('red'))), 'sin_respuesta');
  assert.equal(await situacionDeDgii(Promise.resolve({ ok: false, motivo: 'dgii_no_responde' })), 'sin_respuesta');
  assert.equal(await situacionDeDgii(Promise.resolve({ ok: true, encontrado: false })), 'no_registrado');
  assert.equal(await situacionDeDgii(Promise.resolve({ ok: true, encontrado: true, datos: {}, consultadoAt: '', desactualizado: false })), 'contribuyente');
  assert.equal(await situacionDeDgii(Promise.resolve({ ok: true, encontrado: true, datos: {}, consultadoAt: '', desactualizado: true })), 'sin_respuesta');
});

test('pendientes: calla hasta el 25 y siempre avisa de los de otro mes', () => {
  assert.equal(avisoDePendientes([], '2027-01-28'), null);
  assert.equal(avisoDePendientes(['2027-01-10'], '2027-01-24'), null);
  assert.equal(avisoDePendientes(['2027-01-10'], '2027-01-25'), 'Tienes 1 comprobante de compra pendiente. Resuélvelo antes de fin de mes.');
  assert.equal(avisoDePendientes(['2027-01-10', '2027-01-11'], '2027-01-25'), 'Tienes 2 comprobantes de compra pendientes. Resuélvelos antes de fin de mes.');
  assert.equal(avisoDePendientes(['2026-12-28', '2027-01-02'], '2027-01-03'), 'Tienes 1 comprobante de compra pendiente de un mes anterior. Resuélvelo y consúltalo con tu contador.');
});

test('lo que se le dice al cajero de quien entrega', () => {
  const bien = { ecfActiva: true, hayNumeros: true };
  assert.equal(avisoDeEntrega('no_aplica', bien), null);
  assert.equal(avisoDeEntrega('consultando', bien), null);
  assert.deepEqual(avisoDeEntrega('no_registrado', bien),
    { tono: 'ok', texto: 'No es contribuyente: el comprobante de compra lo emitimos nosotros.' });
  assert.deepEqual(avisoDeEntrega('contribuyente', { ecfActiva: false, hayNumeros: false }),
    { tono: 'aviso', texto: 'Esta persona está registrada en la DGII: le toca a ella darte su factura. Pídesela.' });
  assert.deepEqual(avisoDeEntrega('sin_respuesta', bien),
    { tono: 'aviso', texto: 'La DGII no respondió. Puedes cobrar: el comprobante queda pendiente en Recibidos.' });
  assert.deepEqual(avisoDeEntrega('no_registrado', { ecfActiva: true, hayNumeros: false }),
    { tono: 'aviso', texto: 'No quedan números de comprobante de compra. Puedes cobrar: queda pendiente en Recibidos.' });
  assert.deepEqual(avisoDeEntrega('no_registrado', { ecfActiva: false, hayNumeros: false }),
    { tono: 'aviso', texto: 'Tu empresa no tiene activa la facturación electrónica. Puedes cobrar: el comprobante queda pendiente en Recibidos.' });
  // Mientras no se sabe si quedan números no se dice que faltan.
  assert.equal(avisoDeEntrega('no_registrado', { ecfActiva: true, hayNumeros: null }).tono, 'ok');
});
