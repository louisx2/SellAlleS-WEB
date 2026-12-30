// Pruebas del Comprobante de Compras: el ITBIS de lo que se recibe, a quién le toca
// y cuándo se avisa de los pendientes. La base repite estas cuentas
// (compra_calcular, compra_situacion): supabase/tests/comprobante_compra.sql usa los
// mismos números.
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  aplicarRegla, avisoCompraAlAnular, avisoDeEntrega, avisoDeOtroMes, avisoDePendientes, calcularCompra, calcularRecibido, compraDelArticulo, costoDelRecibido, estadoDeCompra, juntarNotas, reglaQueAplica, situacionDeDgii,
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
    aplicarRegla(items, { regla, isr: 'empresa', situacion, tiposExentos: new Set(['exento']), tiposVehiculo: new Set() }).map((i) => [i.agreedValue, i.value]);
  assert.deepEqual(con('no_registrado'), [[8000, 6779.66], [500, 500]]);
  assert.deepEqual(con('no_registrado', 'empresa'), [[8000, 8000], [500, 500]]);
  for (const s of ['no_aplica', 'consultando', 'contribuyente', 'sin_respuesta']) {
    assert.deepEqual(con(s), [[8000, 8000], [500, 500]], s);
  }
  assert.equal(items[0].value, 8000); // no toca los originales
});

// Los mismos números de R1 en supabase/tests/comprobante_compra.sql.
test('un vehículo recibido: quién pone el ITBIS y quién el ISR', () => {
  const con = (regla, isr, tasa = 3, exento = false) => {
    const p = calcularRecibido(10000, { regla, isr, tasa, exento });
    return [p.base, p.itbis, p.isr, p.neto];
  };
  assert.deepEqual(con('empresa', 'empresa'), [10309.28, 1855.67, 309.28, 10000]);
  assert.deepEqual(con('empresa', 'descuento'), [10000, 1800, 300, 9700]);
  assert.deepEqual(con('descuento', 'descuento'), [8474.58, 1525.42, 254.24, 8220.34]);
  assert.deepEqual(con('descuento', 'empresa'), [8736.68, 1572.6, 262.1, 8474.58]);
  assert.deepEqual(con('empresa', 'descuento', 3, true), [10000, 0, 300, 9700]);
  // Sin retención es la cuenta de cualquier artículo.
  for (const regla of ['empresa', 'descuento', 'sin_itbis']) {
    const c = calcularCompra(10000, regla, false);
    assert.deepEqual(con(regla, 'no_retener'), [c.base, c.itbis, 0, c.reconocido], regla);
    assert.deepEqual(con(regla, 'empresa', 0), [c.base, c.itbis, 0, c.reconocido], `${regla}, sin tasa`);
  }
});

test('el ISR solo se le descuenta a quien entrega un vehículo y no está en la DGII', () => {
  const items = [articulo(10000, 'moto'), articulo(8000)];
  const con = (situacion, isr, regla = 'empresa') =>
    aplicarRegla(items, { regla, isr, situacion, tiposExentos: new Set(), tiposVehiculo: new Set(['moto']) }).map((i) => [i.agreedValue, i.value, i.isrDescontado]);
  assert.deepEqual(con('no_registrado', 'descuento'), [[10000, 9700, 300], [8000, 8000, 0]]);
  assert.deepEqual(con('no_registrado', 'descuento', 'descuento'), [[10000, 8220.34, 254.24], [8000, 6779.66, 0]]);
  // Si lo asume la empresa, a quien entrega no le falta nada.
  assert.deepEqual(con('no_registrado', 'empresa'), [[10000, 10000, 0], [8000, 8000, 0]]);
  for (const s of ['no_aplica', 'consultando', 'contribuyente', 'sin_respuesta']) {
    assert.deepEqual(con(s, 'descuento'), [[10000, 10000, 0], [8000, 8000, 0]], s);
  }
});

test('el costo de lo recibido es lo que le costó a la empresa', () => {
  const linea = (base) => ({ lineas: [{ tradeInId: 't1', nombre: 'Moto', acordado: 10000, base, itbis: 0, isr: 0 }] });
  assert.equal(costoDelRecibido({ id: 't1', value: 9700, compra: linea(10000) }), 10000); // le descontó el ISR y lo paga
  assert.equal(costoDelRecibido({ id: 't1', value: 10000, compra: linea(10309.28) }), 10309.28); // lo asumió
  assert.equal(costoDelRecibido({ id: 't1', value: 10000, compra: undefined }), 10000);
  assert.equal(costoDelRecibido({ id: 'otro', value: 500, compra: linea(10000) }), 500);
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

// Un comprobante como lo lee la pantalla. `ecf` es solo lo que mira estadoDeCompra.
const compra = (o = {}) => ({
  id: 'c1', kind: 'compra', status: 'emitido', ncf: 'E410000000001', saleId: 's1', sucursalId: 'b1', documento: '00100000017',
  nombre: 'Persona de Prueba', lineas: [{ tradeInId: 't1', nombre: 'Artículo', acordado: 8000, base: 8000, itbis: 1440 }],
  base: 8000, itbis: 1440, itbisRetenido: 1440, total: 9440, operadoEl: '2027-01-10', emitidoEl: '2027-01-10', ...o,
});
const conEcf = (estado, o = {}) => compra({ ecf: { id: 'd1', estado, mensajesDgii: [] }, ...o });
const pendiente = (motivo, o = {}) => compra({ status: 'pendiente', motivo, ncf: undefined, emitidoEl: undefined, ...o });
const nota = (o = {}) => ({ id: 'n1', kind: 'nota', modificaA: 'c1', ncf: 'E340000000001', ...o });
const mira = (c, ecfActiva) => { const e = estadoDeCompra(c, ecfActiva); return [e.acciones, e.porResolver]; };

test('estadoDeCompra: qué se puede hacer con un pendiente', () => {
  assert.deepEqual(mira(pendiente('dgii')), [['consultar', 'anotar'], true]);
  assert.deepEqual(mira(pendiente('sin_numeros')), [['emitir', 'anotar'], true]);
  // Los números electrónicos no los carga la empresa: los carga SellAlleS con la autorización de la DGII.
  assert.match(estadoDeCompra(pendiente('sin_numeros')).explicacion, /DGII.*autorización a SellAlleS/);
  assert.deepEqual(mira(pendiente('sin_ecf')), [['anotar'], true]);
  // La empresa activó la facturación electrónica después: ya se puede emitir aquí.
  assert.deepEqual(mira(pendiente('sin_ecf'), true), [['emitir', 'anotar'], true]);
});

test('estadoDeCompra: las notas', () => {
  assert.deepEqual(mira(pendiente('externo', nota({ ncf: undefined }))), [['anotar'], true]);
  assert.match(estadoDeCompra(pendiente('externo', nota({ ncf: undefined }))).explicacion, /^Anúlalo donde lo emitiste/);
  assert.deepEqual(mira(pendiente('espera_original', nota({ ncf: undefined }))), [[], false]);
  assert.deepEqual(mira(pendiente('sin_numeros', nota({ ncf: undefined }))), [['emitir', 'anotar'], true]);
  assert.match(estadoDeCompra(pendiente('sin_numeros', nota({ ncf: undefined }))).explicacion, /nota de crédito/);
  assert.deepEqual(mira(conEcf('rechazado', nota())), [['reemitir'], true]);
  assert.match(estadoDeCompra(conEcf('aceptado', nota())).etiqueta, /^Nota/);
});

test('estadoDeCompra: lo que dice la DGII', () => {
  for (const e of ['aceptado', 'aceptado_condicional', 'por_enviar', 'enviando', 'recibido']) assert.deepEqual(mira(conEcf(e)), [[], false], e);
  assert.deepEqual(mira(conEcf('rechazado')), [['reemitir'], true]);
  assert.deepEqual(mira(conEcf('error_datos')), [['reintentar'], true]);
  assert.deepEqual(mira(conEcf('sin_cupo')), [['reintentar'], true]);
  // Dónde se corrige lo que está mal: en la ficha de quien entregó (la nota lleva lo del comprobante).
  for (const e of ['rechazado', 'error_datos']) {
    assert.match(estadoDeCompra(conEcf(e)).explicacion, /ficha del cliente/, e);
    assert.doesNotMatch(estadoDeCompra(conEcf(e, nota())).explicacion, /ficha/, e);
  }
  // Sin leer el documento no se inventa un estado.
  assert.deepEqual(mira(compra()), [[], false]);
});

test('estadoDeCompra: lo que ya está cerrado', () => {
  assert.deepEqual(mira(compra({ status: 'externo' })), [[], false]);
  assert.deepEqual(mira(compra({ status: 'no_corresponde', ncf: undefined })), [[], false]);
  assert.match(estadoDeCompra(compra({ status: 'no_corresponde', ncf: undefined })).explicacion, /le toca a ella darte su factura/);
  // Rechazado por la DGII y cancelado al anular la venta: ya no hay nada que reemitir.
  assert.deepEqual(mira(conEcf('rechazado', { status: 'cancelado' })), [[], false]);
});

test('juntarNotas: cada nota queda dentro del comprobante que modifica', () => {
  const n = compra(nota());
  assert.deepEqual(juntarNotas([n, compra(), compra({ id: 'c2' })]), [compra({ nota: n }), compra({ id: 'c2' })]);
  // La nota se canceló y salió otra: vale la que no está cancelada, en cualquier orden.
  const vieja = compra(nota({ id: 'n0', status: 'cancelado' }));
  assert.equal(juntarNotas([compra(), vieja, n])[0].nota.id, 'n1');
  assert.equal(juntarNotas([compra(), n, vieja])[0].nota.id, 'n1');
});

test('compraDelArticulo: el que volvió al cliente muestra su nota; los demás, el comprobante', () => {
  const n = compra(nota());
  const c = compra({ nota: n });
  assert.equal(compraDelArticulo(c, 't1').id, 'n1');
  assert.equal(compraDelArticulo(c, 't2').id, 'c1');
  assert.equal(compraDelArticulo(compra({ nota: { ...n, status: 'cancelado' } }), 't1').id, 'c1');
  assert.equal(compraDelArticulo(undefined, 't1'), undefined);
});

test('avisoCompraAlAnular: una fila por situación', () => {
  assert.equal(avisoCompraAlAnular(undefined, 'todos'), null);
  assert.equal(avisoCompraAlAnular(compra({ status: 'no_corresponde' }), 'todos'), null);
  assert.equal(avisoCompraAlAnular(compra({ status: 'cancelado' }), 'todos'), null);
  assert.match(avisoCompraAlAnular(conEcf('aceptado'), 'todos'), /^Sale una nota de crédito electrónica \(E34\) por el comprobante de compra E410000000001\.$/);
  assert.match(avisoCompraAlAnular(conEcf('aceptado'), 'algunos'), /por los artículos que vuelven/);
  assert.match(avisoCompraAlAnular(conEcf('recibido'), 'todos'), /cuando la DGII acepte ese comprobante/);
  assert.match(avisoCompraAlAnular(conEcf('aceptado'), 'ninguno'), /E410000000001 sigue válido/);
  assert.match(avisoCompraAlAnular(pendiente('dgii'), 'todos'), /se cancela, sin nota de crédito/);
  assert.match(avisoCompraAlAnular(pendiente('dgii'), 'algunos'), /solo por los artículos que se quedan/);
  assert.match(avisoCompraAlAnular(pendiente('dgii'), 'ninguno'), /sigue pendiente/);
  // Rechazado, o que no llegó a salir: la DGII no lo tiene.
  for (const e of ['rechazado', 'error_datos', 'sin_cupo']) {
    assert.match(avisoCompraAlAnular(conEcf(e), 'todos'), /se cancela, sin nota de crédito/, e);
    assert.match(avisoCompraAlAnular(conEcf(e), 'algunos'), /solo por los artículos que se quedan/, e);
  }
  assert.match(avisoCompraAlAnular(compra({ status: 'externo' }), 'todos'), /anúlalo allá y anota en Recibidos el número de la nota/);
  assert.match(avisoCompraAlAnular(compra({ status: 'externo' }), 'ninguno'), /sigue válido/);
});

test('avisoDeOtroMes: emitir pasado el mes se puede, pero avisa', () => {
  assert.equal(avisoDeOtroMes('2027-01-31', '2027-01-31'), null);
  assert.match(avisoDeOtroMes('2027-01-31', '2027-02-01'), /mes anterior.*contador/);
});
