// Pruebas de qué documento de una venta se comparte (factura, plan de pagos o
// estado del financiamiento): ruta en Storage, nombre de descarga y textos del
// correo. Las usan las Edge Functions receipt-link y send-sale-receipt.
// Lo esencial: la factura queda EXACTAMENTE como antes, para que el front viejo
// y los enlaces ya enviados no cambien.
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  documentoValido,
  rutaDelDocumento,
  nombreDeDescarga,
  asuntoDelCorreo,
  tituloDelCorreo,
  adjuntoDelCorreo,
  rutaDeRecepcion,
  servicioValido,
  DIAS_RECEPCION,
  NOMBRE_RECEPCION,
} from '../../supabase/functions/_shared/documentos.ts';

test('sin documento o con uno desconocido es la factura', () => {
  assert.equal(documentoValido(undefined), 'factura');
  assert.equal(documentoValido('otro'), 'factura');
  assert.equal(documentoValido('plan'), 'plan');
  assert.equal(documentoValido('estado'), 'estado');
});

test('la factura conserva su ruta; plan y estado tienen la suya', () => {
  assert.equal(rutaDelDocumento('emp', 'vta', 'factura'), 'emp/vta.pdf');
  assert.equal(rutaDelDocumento('emp', 'vta', 'plan'), 'emp/vta-plan.pdf');
  assert.equal(rutaDelDocumento('emp', 'vta', 'estado'), 'emp/vta-estado.pdf');
});

test('nombre de descarga: la factura como antes, con o sin NCF', () => {
  assert.equal(nombreDeDescarga('factura', 'B0200000012'), 'comprobante-B0200000012.pdf');
  assert.equal(nombreDeDescarga('factura', null), 'comprobante.pdf');
  assert.equal(nombreDeDescarga('plan', 'B0200000012'), 'plan-de-pagos.pdf');
  assert.equal(nombreDeDescarga('estado'), 'estado-de-financiamiento.pdf');
});

test('asunto del correo: la factura como antes', () => {
  assert.equal(asuntoDelCorreo('factura', 'Comercial GP', 'B0200000012'), 'Comprobante de Compra NCF B0200000012 - Comercial GP');
  assert.equal(asuntoDelCorreo('factura', 'Comercial GP', null), 'Comprobante de Compra - Comercial GP');
  assert.equal(asuntoDelCorreo('plan', 'Comercial GP', 'B0200000012'), 'Plan de Pagos - Comercial GP');
  assert.equal(asuntoDelCorreo('estado', 'Comercial GP'), 'Estado de su Financiamiento - Comercial GP');
});

test('título y adjunto del correo según el documento', () => {
  assert.equal(tituloDelCorreo('factura'), 'Comprobante de Compra');
  assert.equal(tituloDelCorreo('plan'), 'Plan de Pagos');
  assert.equal(tituloDelCorreo('estado'), 'Estado de su Financiamiento');
  assert.equal(adjuntoDelCorreo('factura'), 'su factura en formato PDF');
  assert.equal(adjuntoDelCorreo('plan'), 'su plan de pagos en formato PDF');
  assert.equal(adjuntoDelCorreo('estado'), 'el estado de su financiamiento en formato PDF');
});

// Cuánto vive el enlace. La factura con un comprobante que identifica al
// comprador (crédito fiscal, regímenes especiales, gubernamental; en papel o
// electrónico) la necesita su contador para el 606 del mes siguiente: 15 días
// no le alcanzan. Lo demás sigue en 15.
import { diasDeValidez } from '../../supabase/functions/_shared/documentos.ts';

test('factura con comprobante que identifica al comprador: 90 días', () => {
  for (const ncf of ['B0100000012', 'B1400000001', 'B1500000001', 'E310000000001', 'E440000000001', 'E450000000001']) {
    assert.equal(diasDeValidez('factura', ncf), 90, ncf);
  }
});

test('el tipo se lee aunque venga en minúscula o con espacios', () => {
  assert.equal(diasDeValidez('factura', ' b0100000012 '), 90);
});

test('consumidor final, sin comprobante, plan y estado: 15 días', () => {
  assert.equal(diasDeValidez('factura', 'B0200000012'), 15);
  assert.equal(diasDeValidez('factura', 'E320000000001'), 15);
  assert.equal(diasDeValidez('factura', null), 15);
  assert.equal(diasDeValidez('factura', ''), 15);
  assert.equal(diasDeValidez('plan', 'B0100000012'), 15);
  assert.equal(diasDeValidez('estado', 'E310000000001'), 15);
});

import { rutaDelRecibo, abonoValido, NOMBRE_RECIBO, DIAS_RECIBO } from '../../supabase/functions/_shared/documentos.ts';

test('recibo de abono: su propia ruta, nombre y 15 días', () => {
  assert.equal(rutaDelRecibo('emp', '11111111-2222-3333-4444-555555555555'), 'emp/abonos/11111111-2222-3333-4444-555555555555.pdf');
  assert.equal(NOMBRE_RECIBO, 'recibo-de-abono.pdf');
  assert.equal(DIAS_RECIBO, 15);
});

test('abono válido: tipo préstamo o venta y un uuid; si no, nada', () => {
  const id = '11111111-2222-3333-4444-555555555555';
  assert.deepEqual(abonoValido({ tipo: 'prestamo', paymentId: id }), { tipo: 'prestamo', paymentId: id });
  assert.deepEqual(abonoValido({ tipo: 'venta', paymentId: id }), { tipo: 'venta', paymentId: id });
  assert.equal(abonoValido({ tipo: 'cliente', paymentId: id }), null);
  assert.equal(abonoValido({ tipo: 'prestamo', paymentId: 'x' }), null);
  assert.equal(abonoValido(undefined), null);
  assert.equal(abonoValido('prestamo'), null);
});

test('recibo de recepción: su carpeta, su nombre y 30 días', () => {
  assert.equal(rutaDeRecepcion('emp', 'ord'), 'emp/servicios/ord.pdf');
  assert.equal(NOMBRE_RECEPCION, 'recibo-de-recepcion.pdf');
  assert.equal(DIAS_RECEPCION, 30);
});

test('servicioValido: solo un uuid', () => {
  const id = '6d40d2eb-1e6f-4802-b5f8-27f5f8112daf';
  assert.equal(servicioValido(id), id);
  assert.equal(servicioValido('../otra-empresa'), null);
  assert.equal(servicioValido(undefined), null);
  assert.equal(servicioValido(42), null);
});

// El comprobante de compra es el del artículo que el cliente entregó como parte de pago:
// va aparte de la factura y no la pisa.
test('comprobante de compra: su propia ruta, nombre, textos y 15 días', () => {
  assert.equal(documentoValido('compra'), 'compra');
  assert.equal(rutaDelDocumento('e', 'v', 'compra'), 'e/v-compra.pdf');
  assert.equal(nombreDeDescarga('compra', 'E310000000001'), 'comprobante-de-compra.pdf');
  assert.equal(diasDeValidez('compra', 'E310000000001'), 15);
  // La factura ya se titula «Comprobante de Compra»: este dice qué compró el negocio.
  assert.equal(tituloDelCorreo('compra'), 'Comprobante por el Artículo que Entregó');
  assert.equal(asuntoDelCorreo('compra', 'Comercial GP', 'E310000000001'), 'Comprobante por el Artículo que Entregó - Comercial GP');
  assert.equal(adjuntoDelCorreo('compra'), 'el comprobante en formato PDF');
});
