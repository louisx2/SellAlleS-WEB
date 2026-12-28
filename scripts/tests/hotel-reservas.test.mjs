// Pruebas de las reglas puras de reservas y calendario del Hotel. Node quita los tipos del .ts
// (solo `import type`).
import test from 'node:test';
import assert from 'node:assert/strict';

import { estadoDelPrecioNuevo,
  llegadaYSalida, apartadoDeBloqueo, seCruzan, hastaCuandoSePuede, nochesQueQuedan, estadoDeReserva,
  conteosDelDia, columnas, diasDelCalendario, mensajeDeConfirmacion, rowToHotelReservation, apartadosDe,
  enSuVentana, ubicarBarras, fechas, conQueChoca, diaDe, hhmmDe, horaDe, sumarDias, ocupadaHasta, rutaDeReserva,
  columnasDeEstadia, cabeHasta, llegadasDeHoy, reservaDeHoy, reservaEnEspera, avisoDeApartado,
  filasDelRegistro, precioDelDia, preciosDeNoches, tramos, depositoSugerido, itbisDelDepositoPerdido,
  rowToHotelSettings, hotelSettingsToRow, rowToHotelStay, rowToHotelRatePrice,
  precioDeTarifa, preciosDeEstadia, preciosDeReserva, preciosQueQuedan, sumaDePrecios, precioUnico, mismosPrecios,
  partesDeNoches, textoDeRegla, reglasEnOrden, reglaPasada,
  porcientoDe, campoDeDeposito, avisoDeDepositoDeMas, alDarEntrada, cambiaAlgunPrecio, partesDelDeposito,
  comprobanteDelDeposito, avisosDelDepositoCobrado, cambioDeReserva, masDelDeposito,
  avisoDePrecioNuevo, mensajeDePeticion, quienLaHizo, hayLibreDelTipo, separarPeticiones, enlaceToRow,
} from '../../src/lib/hotel-reservas.ts';
import { moduleForRoute } from '../../src/lib/modules.ts';

const rd = (s, segundos = ':00') => new Date(s + segundos + '-04:00');
const rd$ = (n) => `RD$${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

const ajustes = { graceMinutes: 15, nightCutoff: '06:00' };

// Por noche: llega el 18 a las 3:00 p. m. y sale el 20 a la 1:00 p. m.
const reserva = {
  id: 'r1', number: 1, roomId: 'h1', rateId: 't1', rateName: 'Noche', kind: 'night', nights: 2, hours: null,
  arrivesAt: rd('2026-12-18T15:00'), departsAt: rd('2026-12-20T13:00'), unitPrice: 1800, guestName: 'Ana Pérez',
  people: 2, customerId: null, status: 'confirmed', stayId: null,
};
// Por horas: llega el 18 a las 3:00 p. m. por 4 horas.
const reservaPorHoras = { ...reserva, kind: 'hours', nights: null, hours: 4, departsAt: rd('2026-12-18T19:00') };

const estado = (r, ahora, ocupadaHasta = null) => estadoDeReserva({ r, ahora: rd(ahora), ocupadaHasta, ajustes });
const de = (ahora, ocupadaHasta) => estado(reserva, ahora, ocupadaHasta);
const porHoras = (ahora, ocupadaHasta) => estado(reservaPorHoras, ahora, ocupadaHasta);

test('llegada y salida', () => {
  const n = llegadaYSalida({ kind: 'night', dia: '2026-12-18', noches: 2, horas: 0, horaEntrada: '15:00', horaSalida: '13:00' });
  assert.deepEqual(n, { llega: rd('2026-12-18T15:00'), sale: rd('2026-12-20T13:00') });
  assert.deepEqual(llegadaYSalida({ kind: 'night', dia: '2026-12-30', noches: 3, horas: 0, horaEntrada: '15:00', horaSalida: '13:00' }).sale, rd('2027-01-02T13:00'));
  assert.deepEqual(llegadaYSalida({ kind: 'hours', dia: '2026-12-18', hora: '15:00', noches: 0, horas: 4, horaEntrada: '15:00', horaSalida: '13:00' }),
    { llega: rd('2026-12-18T15:00'), sale: rd('2026-12-18T19:00') });
  assert.deepEqual(apartadoDeBloqueo({ desde: '2026-12-18', hasta: '2026-12-20', horaSalida: '13:00' }), { desde: rd('2026-12-18T13:00'), hasta: rd('2026-12-21T13:00') });
});

test('choques', () => {
  const r = { desde: rd('2026-12-18T15:00'), hasta: rd('2026-12-20T13:00') };
  assert.equal(seCruzan(r, { desde: rd('2026-12-20T15:00'), hasta: rd('2026-12-22T13:00') }), false);
  assert.equal(seCruzan(r, { desde: rd('2026-12-19T15:00'), hasta: rd('2026-12-21T13:00') }), true);
  const ap = [{ desde: rd('2026-12-18T15:00'), hasta: rd('2026-12-20T13:00'), tipo: 'reserva', id: 'r1', roomId: 'h1' }];
  assert.deepEqual(hastaCuandoSePuede(ap, 'h1', rd('2026-12-18T11:00')), rd('2026-12-18T15:00'));
  assert.equal(hastaCuandoSePuede(ap, 'h2', rd('2026-12-18T11:00')), null);
});

test('choques: al minuto y sin tocarse en el borde', () => {
  const entra = { desde: rd('2026-12-18T11:00', ':30'), hasta: rd('2026-12-18T15:00', ':30') };
  assert.equal(seCruzan(entra, { desde: rd('2026-12-18T15:00'), hasta: rd('2026-12-20T13:00') }), false);
  assert.equal(seCruzan({ desde: rd('2026-12-18T15:00'), hasta: rd('2026-12-20T13:00') }, entra), false);
});

test('hasta cuándo se puede: el apartado más cercano que no ha terminado', () => {
  const ap = (desde, hasta) => ({ desde: rd(desde), hasta: rd(hasta), tipo: 'reserva', id: desde, roomId: 'h1' });
  const lista = [ap('2026-12-25T15:00', '2026-12-26T13:00'), ap('2026-12-10T15:00', '2026-12-11T13:00'), ap('2026-12-18T15:00', '2026-12-20T13:00')];
  assert.deepEqual(hastaCuandoSePuede(lista, 'h1', rd('2026-12-18T11:00')), rd('2026-12-18T15:00'));
  // Uno que ya empezó sigue contando: devuelve su comienzo, que es anterior a ahora.
  assert.deepEqual(hastaCuandoSePuede(lista, 'h1', rd('2026-12-18T16:00')), rd('2026-12-18T15:00'));
  // Justo al terminar ya no.
  assert.deepEqual(hastaCuandoSePuede(lista, 'h1', rd('2026-12-20T13:00')), rd('2026-12-25T15:00'));
});

test('noches que quedan', () => {
  const q = (ahora, sale) => nochesQueQuedan({ ahora: rd(ahora), sale: rd(sale), corte: '06:00' });
  assert.equal(q('2026-12-31T02:00', '2027-01-02T13:00'), 3); // madrugada del 31 = noche del 30
  assert.equal(q('2026-12-16T18:00', '2026-12-17T13:00'), 1); // llegó un día tarde
  assert.equal(q('2026-12-17T14:00', '2026-12-17T13:00'), 1); // nunca menos de una
});

test('estado de la reserva', () => {
  // por noche, llega el 18 a las 3:00 p. m.; gracia 15, corte 06:00
  assert.equal(de('2026-12-17T20:00').clave, 'confirmada');
  assert.equal(de('2026-12-18T09:00').clave, 'llega-hoy');
  assert.equal(de('2026-12-19T05:59').clave, 'llega-hoy');
  assert.equal(de('2026-12-19T06:00').clave, 'no-ha-llegado');
  assert.equal(de('2026-12-18T14:00', rd('2026-12-18T16:00')).clave, 'en-conflicto'); // el de antes sale a las 4
  // por horas, llega a las 3:00 p. m.
  assert.equal(porHoras('2026-12-18T15:16').clave, 'no-ha-llegado');
  assert.equal(porHoras('2026-12-18T15:15').clave, 'llega-hoy'); // la gracia
});

test('estado de la reserva: texto, conflicto y las cerradas', () => {
  assert.deepEqual(de('2026-12-17T20:00'), { clave: 'confirmada', texto: 'Confirmada' });
  assert.equal(de('2026-12-18T09:00').texto, 'Llega hoy');
  assert.equal(de('2026-12-19T06:00').texto, 'No ha llegado');
  // Quien está dentro sale justo a la hora de llegada: no estorba.
  assert.equal(de('2026-12-18T09:00', rd('2026-12-18T15:00')).clave, 'llega-hoy');
  // El conflicto gana también a «No ha llegado».
  assert.deepEqual(de('2026-12-19T07:00', rd('2026-12-19T07:00')), { clave: 'en-conflicto', texto: 'Habitación ocupada' });
  const cerrada = (status) => estado({ ...reserva, status }, '2026-12-19T07:00', rd('2026-12-19T13:00'));
  assert.deepEqual(cerrada('checked_in'), { clave: 'en-casa', texto: 'En casa' });
  // El huésped ya se fue (o se anuló su estadía): la reserva sigue 'checked_in', pero nadie está en casa.
  assert.deepEqual(
    estadoDeReserva({ r: { ...reserva, status: 'checked_in' }, ahora: rd('2026-12-18T16:00'), ocupadaHasta: null, ajustes, enCasa: false }),
    { clave: 'ya-entro', texto: 'Ya entró' },
  );
  assert.deepEqual(cerrada('cancelled'), { clave: 'cancelada', texto: 'Cancelada' });
  assert.deepEqual(cerrada('rejected'), { clave: 'rechazada', texto: 'Rechazada' });
  assert.deepEqual(cerrada('no_show'), { clave: 'no-llego', texto: 'No llegó' });
});

test('conteos del día: por día de calendario', () => {
  const r = (arrivesAt, status = 'confirmed') => ({ ...reserva, arrivesAt: rd(arrivesAt), status });
  const s = (expectedOutAt, status = 'in_house') => ({ expectedOutAt: rd(expectedOutAt), status });
  const reservas = [r('2026-12-18T00:00'), r('2026-12-18T23:59'), r('2026-12-17T23:59'), r('2026-12-19T00:00'), r('2026-12-18T15:00', 'cancelled')];
  const stays = [s('2026-12-18T13:00'), s('2026-12-18T23:00'), s('2026-12-19T13:00'), s('2026-12-18T13:00', 'checked_out')];
  assert.deepEqual(conteosDelDia({ reservas, stays, ahora: rd('2026-12-18T02:00') }), { lleganHoy: 2, salenHoy: 2 });
});

test('columnas del calendario', () => {
  const c = (d, h) => columnas({ desde: rd(d), hasta: rd(h), corte: '06:00' });
  assert.deepEqual(c('2026-12-18T15:00', '2026-12-20T13:00'), { primera: '2026-12-18', ultima: '2026-12-19' });
  assert.deepEqual(c('2026-12-16T02:00', '2026-12-16T13:00'), { primera: '2026-12-15', ultima: '2026-12-15' });
  assert.deepEqual(c('2026-12-18T14:00', '2026-12-18T18:00'), { primera: '2026-12-18', ultima: '2026-12-18' });
});

test('días del calendario', () => {
  assert.deepEqual(diasDelCalendario('2026-12-30', 4), ['2026-12-30', '2026-12-31', '2027-01-01', '2027-01-02']);
});

test('mensaje de confirmación', () => {
  const m = mensajeDeConfirmacion({ negocio: 'Hotel Prueba', r: reserva, tipo: 'Doble', habitacion: '101', total: 3600, dinero: rd$ });
  assert.match(m, /Reserva R-1/); assert.match(m, /18 de dic\..*20 de dic\./); assert.match(m, /3:00 p\. m\./); assert.match(m, /RD\$3,600\.00/);
  assert.doesNotMatch(m, /[Dd]epósito/);
  assert.deepEqual(m.split('\n'), [
    'Hola Ana, tu reserva en Hotel Prueba está confirmada.',
    'Reserva R-1',
    'Habitación 101 (Doble)',
    'Del 18 de dic. al 20 de dic. (2 noches)',
    'Entrada desde las 3:00 p. m.; salida a la 1:00 p. m.',
    'Total: RD$3,600.00',
  ]);
});

test('mensaje de confirmación: si al precio se le suma el ITBIS, el total lo dice', () => {
  const m = mensajeDeConfirmacion({ negocio: 'Hotel Prueba', r: reserva, tipo: 'Doble', habitacion: '101', total: 3600, mas: ' + ITBIS', dinero: rd$ });
  assert.equal(m.split('\n')[5], 'Total: RD$3,600.00 + ITBIS');
});

test('mensaje de confirmación: la una va en singular', () => {
  const r = { ...reserva, arrivesAt: rd('2026-12-18T13:00'), departsAt: rd('2026-12-20T11:00') };
  const m = mensajeDeConfirmacion({ negocio: 'Hotel Prueba', r, tipo: 'Doble', habitacion: '101', total: 3600, dinero: rd$ });
  assert.equal(m.split('\n')[4], 'Entrada desde la 1:00 p. m.; salida a las 11:00 a. m.');
});

test('mensaje de confirmación: por horas y con depósito', () => {
  const m = (deposito) => mensajeDeConfirmacion({ negocio: 'Hotel Prueba', r: reservaPorHoras, tipo: 'Doble', habitacion: '101', total: 800, dinero: rd$, deposito });
  assert.match(m(), /18 de dic\., de 3:00 p\. m\. a 7:00 p\. m\. \(4 horas\)/);
  assert.equal(m({ monto: 500, estado: 'pagado' }).split('\n').at(-1), 'Depósito: RD$500.00 (pagado)');
  assert.equal(m({ monto: 500, estado: 'pendiente' }).split('\n').at(-1), 'Depósito: RD$500.00 (pendiente)');
  assert.equal(m({ monto: 500, estado: 'a crédito' }).split('\n').at(-1), 'Depósito: RD$500.00 (a crédito)');
});

test('mensaje de confirmación: el depósito lleva el + ITBIS del total', () => {
  const m = mensajeDeConfirmacion({ negocio: 'Hotel Prueba', r: reserva, tipo: 'Doble', habitacion: '101', total: 3600, mas: ' + ITBIS', dinero: rd$, deposito: { monto: 1800, estado: 'pendiente' } });
  assert.equal(m.split('\n').at(-1), 'Depósito: RD$1,800.00 + ITBIS (pendiente)');
});

test('el registro de huéspedes es del módulo Hotel, no de Reportes', () => {
  assert.equal(moduleForRoute('/reports/hotel-huespedes'), 'hotel');
  assert.equal(moduleForRoute('/hotel/calendario'), 'hotel');
  assert.equal(moduleForRoute('/hotel/reserva'), 'hotel');
});

// Como la devuelve PostgREST.
const fila = {
  id: 'r1', company_id: 'c1', branch_id: 'b1', number: 7, room_id: 'h1', rate_id: 't1', rate_name: 'Noche', kind: 'night',
  nights: 2, hours: null, arrives_at: '2026-12-18T19:00:00+00:00', departs_at: '2026-12-20T17:00:00+00:00',
  unit_price: '1800.00', guest_name: 'Ana Pérez', guest_phone: '809-555-0101', people: 2, customer_id: null,
  notes: 'Cuna', status: 'confirmed', stay_id: null, closed_reason: null, closed_at: null,
  created_at: '2026-12-10T19:10:00+00:00',
};

test('una fila de hotel_reservations, con las fechas como Date', () => {
  assert.deepEqual(rowToHotelReservation(fila), {
    id: 'r1', number: 7, roomId: 'h1', rateId: 't1', rateName: 'Noche', kind: 'night', nights: 2, hours: null,
    arrivesAt: rd('2026-12-18T15:00'), departsAt: rd('2026-12-20T13:00'), unitPrice: 1800, guestName: 'Ana Pérez',
    guestPhone: '809-555-0101', people: 2, customerId: null, notes: 'Cuna', status: 'confirmed', stayId: null,
    closedReason: undefined, closedAt: undefined, nightPrices: null, depositAmount: null, fromLink: false,
    createdAt: rd('2026-12-10T15:10'),
  });
});

test('una reserva pedida por el enlace: la que trae el aparato', () => {
  assert.equal(rowToHotelReservation({ ...fila, link_device: 'abcdefgh-12345678' }).fromLink, true);
  assert.equal(rowToHotelReservation({ ...fila, link_device: null }).fromLink, false);
});

test('una reserva con el precio de cada noche y depósito', () => {
  const r = rowToHotelReservation({ ...fila, night_prices: ['1800.00', '2500.00'], deposit_amount: '1800.00' });
  assert.deepEqual(r.nightPrices, [1800, 2500]);
  assert.equal(r.depositAmount, 1800);
});

test('una reserva cerrada, sin habitación ni datos opcionales', () => {
  const r = rowToHotelReservation({
    ...fila, room_id: null, kind: 'hours', nights: null, hours: 4, guest_phone: null, people: null, notes: null,
    customer_id: 'cl1', status: 'cancelled', closed_reason: 'No viene', closed_at: '2026-12-17T12:00:00+00:00',
  });
  assert.equal(r.roomId, null);
  assert.equal(r.hours, 4);
  assert.equal(r.nights, null);
  assert.equal(r.people, null);
  assert.equal(r.guestPhone, undefined);
  assert.equal(r.notes, undefined);
  assert.equal(r.customerId, 'cl1');
  assert.equal(r.closedReason, 'No viene');
  assert.deepEqual(r.closedAt, rd('2026-12-17T08:00'));
});

test('apartados: reservas confirmadas, estadías en casa y bloqueos sin quitar', () => {
  const stay = { id: 's1', roomId: 'h2', status: 'in_house', checkedInAt: rd('2026-12-18T11:00'), expectedOutAt: rd('2026-12-19T13:00') };
  const bloqueo = { id: 'b1', roomId: 'h3', startsOn: '2026-12-18', endsOn: '2026-12-20', reason: 'Pintura' };
  assert.deepEqual(apartadosDe({
    reservas: [reserva, { ...reserva, id: 'r2', status: 'checked_in' }, { ...reserva, id: 'r3', status: 'cancelled' }],
    stays: [stay, { ...stay, id: 's2', status: 'checked_out' }],
    bloqueos: [bloqueo, { ...bloqueo, id: 'b2', removedAt: rd('2026-12-17T10:00') }],
    horaSalida: '13:00',
  }), [
    { desde: rd('2026-12-18T15:00'), hasta: rd('2026-12-20T13:00'), tipo: 'reserva', id: 'r1', roomId: 'h1' },
    { desde: rd('2026-12-18T11:00'), hasta: rd('2026-12-19T13:00'), tipo: 'estadia', id: 's1', roomId: 'h2' },
    { desde: rd('2026-12-18T13:00'), hasta: rd('2026-12-21T13:00'), tipo: 'bloqueo', id: 'b1', roomId: 'h3' },
  ]);
});

test('ventana para dar entrada: por noche, desde el día de llegada hasta el día antes de la salida', () => {
  const v = (ahora) => enSuVentana({ r: reserva, ahora: rd(ahora), ajustes });
  assert.equal(v('2026-12-17T23:00'), false);
  assert.equal(v('2026-12-18T05:59'), false); // de madrugada todavía es la noche del 17
  assert.equal(v('2026-12-18T06:00'), true);
  assert.equal(v('2026-12-19T22:00'), true); // un día tarde
  assert.equal(v('2026-12-20T05:59'), true); // la madrugada del 20 es la noche del 19
  assert.equal(v('2026-12-20T06:00'), false); // ya es el día de salida
});

test('ventana para dar entrada: por horas, desde la llegada menos la gracia hasta la salida', () => {
  const v = (ahora) => enSuVentana({ r: reservaPorHoras, ahora: rd(ahora), ajustes });
  assert.equal(v('2026-12-18T14:44'), false);
  assert.equal(v('2026-12-18T14:45'), true);
  assert.equal(v('2026-12-18T18:59'), true);
  assert.equal(v('2026-12-18T19:00'), false);
});

test('barras del calendario: recortadas a lo que se ve y en carriles si se pisan', () => {
  const dias = diasDelCalendario('2026-12-18', 7);
  const b = (id, primera, ultima) => ({ id, primera, ultima });
  const u = ubicarBarras([
    b('fuera', '2026-12-10', '2026-12-17'),
    b('antes', '2026-12-15', '2026-12-19'),
    b('pisa', '2026-12-19', '2026-12-20'),
    b('despues', '2026-12-23', '2026-12-30'),
    b('junto', '2026-12-20', '2026-12-20'),
  ], dias);
  assert.deepEqual(u.map((x) => [x.id, x.col, x.fin, x.antes, x.despues, x.carril]), [
    ['antes', 0, 1, true, false, 0],
    ['pisa', 1, 2, false, false, 1],
    ['junto', 2, 2, false, false, 0],
    ['despues', 5, 6, false, true, 0],
  ]);
  assert.deepEqual(ubicarBarras([b('x', '2026-12-18', '2026-12-18')], []), []);
});

test('fechas como _hotel_fechas', () => {
  assert.equal(fechas('2026-12-18', '2026-12-18'), 'el 18 de dic.');
  assert.equal(fechas('2026-12-18', '2026-12-20'), 'del 18 al 20 de dic.');
  assert.equal(fechas('2026-12-30', '2027-01-02'), 'del 30 de dic. al 2 de ene.');
  assert.equal(fechas('2026-09-01', '2026-09-09'), 'del 1 al 9 de sept.');
});

test('con qué choca, con las palabras de _hotel_choque', () => {
  const stay = { id: 's1', roomId: 'h1', status: 'in_house', checkedInAt: rd('2026-12-17T15:00'), expectedOutAt: rd('2026-12-20T13:00') };
  const bloqueo = { id: 'b1', roomId: 'h1', startsOn: '2026-12-18', endsOn: '2026-12-20', reason: 'Pintura.' };
  const datos = { reservas: [reserva, { ...reservaPorHoras, id: 'r2', number: 2 }], estadias: [stay], bloqueos: [bloqueo] };
  const c = (tipo, id) => conQueChoca({ tipo, id, roomId: 'h1', desde: new Date(0), hasta: new Date(0) }, datos);
  assert.equal(c('reserva', 'r1'), 'ya está apartada: reserva R-1 del 18 al 20 de dic.');
  assert.equal(c('reserva', 'r2'), 'ya está apartada: reserva R-2, 18 de dic. de 3:00 p. m. a 7:00 p. m.');
  assert.equal(c('estadia', 's1'), 'está ocupada hasta el 20 de dic., 1:00 p. m.');
  assert.equal(c('bloqueo', 'b1'), 'está bloqueada del 18 al 20 de dic.: Pintura.');
  assert.equal(c('reserva', 'otra'), 'ya está apartada en esas horas.');
});

test('día, hora y días en RD', () => {
  assert.equal(diaDe(rd('2026-12-18T23:30')), '2026-12-18');
  assert.equal(diaDe(rd('2026-12-19T00:10')), '2026-12-19');
  assert.equal(hhmmDe(rd('2026-12-18T15:05')), '15:05');
  assert.equal(horaDe(rd('2026-12-18T13:00')), '1:00 p. m.');
  assert.equal(sumarDias('2026-12-30', 3), '2027-01-02');
  assert.equal(sumarDias('2026-12-30', -7), '2026-12-23');
});

test('ocupada hasta: la salida prevista, o ahora si ya se pasó', () => {
  const stay = { expectedOutAt: rd('2026-12-18T13:00') };
  assert.deepEqual(ocupadaHasta(stay, rd('2026-12-18T09:00')), rd('2026-12-18T13:00'));
  assert.deepEqual(ocupadaHasta(stay, rd('2026-12-18T16:00')), rd('2026-12-18T16:00'));
  assert.equal(ocupadaHasta(undefined, rd('2026-12-18T16:00')), null);
  assert.equal(rutaDeReserva('r1'), '/hotel/reserva?id=r1');
});

test('columnas de una estadía: quien sale hoy no ocupa esta noche; quien se pasó, sí', () => {
  // Entró ayer (17) a las 3:00 p. m. y sale hoy (18) a la 1:00 p. m.
  const stay = { status: 'in_house', checkedInAt: rd('2026-12-17T15:00'), expectedOutAt: rd('2026-12-18T13:00') };
  const c = (ahora, s = stay) => columnasDeEstadia({ stay: s, ahora: rd(ahora), corte: '06:00' });
  assert.deepEqual(c('2026-12-18T10:00'), { primera: '2026-12-17', ultima: '2026-12-17' }); // todavía no es su hora
  assert.deepEqual(c('2026-12-18T13:00'), { primera: '2026-12-17', ultima: '2026-12-17' }); // justo a la hora
  assert.deepEqual(c('2026-12-18T14:00'), { primera: '2026-12-17', ultima: '2026-12-18' }); // se pasó: sigue esta noche
  assert.deepEqual(c('2026-12-19T03:00'), { primera: '2026-12-17', ultima: '2026-12-18' }); // la madrugada es de la noche del 18
  // Ya salió: hasta su salida de verdad, aunque sea tarde.
  const salio = { ...stay, status: 'checked_out', checkedOutAt: rd('2026-12-19T12:00') };
  assert.deepEqual(c('2026-12-20T10:00', salio), { primera: '2026-12-17', ultima: '2026-12-18' });
  // Con varias noches por delante no cambia nada.
  assert.deepEqual(c('2026-12-18T10:00', { ...stay, expectedOutAt: rd('2026-12-21T13:00') }), { primera: '2026-12-17', ultima: '2026-12-20' });
});

test('una salida cabe antes del apartado que viene, al minuto', () => {
  const hasta = rd('2026-12-18T15:00');
  assert.equal(cabeHasta(rd('2026-12-18T15:00', ':30'), hasta), true); // justo a la hora, al minuto
  assert.equal(cabeHasta(rd('2026-12-18T15:01'), hasta), false);
  assert.equal(cabeHasta(rd('2026-12-30T13:00'), null), true);
});

test('llegan hoy: las de hoy y las que no han llegado, por hora de llegada', () => {
  const tarde = { ...reserva, id: 'r0', arrivesAt: rd('2026-12-17T15:00'), departsAt: rd('2026-12-20T13:00'), roomId: 'h2' };
  const futura = { ...reserva, id: 'r2', arrivesAt: rd('2026-12-19T15:00') };
  const cancelada = { ...reserva, id: 'r3', status: 'cancelled' };
  const l = (ahora, ocupada = () => null) => llegadasDeHoy({ reservas: [reserva, futura, cancelada, tarde], ahora: rd(ahora), ajustes, ocupada })
    .map((x) => [x.r.id, x.estado.clave]);
  assert.deepEqual(l('2026-12-18T10:00'), [['r0', 'no-ha-llegado'], ['r1', 'llega-hoy']]);
  // Con la habitación ocupada sigue en la lista, ahora para moverla.
  assert.deepEqual(l('2026-12-18T16:00', (id) => (id === 'h2' ? rd('2026-12-18T16:00') : null)),
    [['r0', 'en-conflicto'], ['r1', 'llega-hoy']]);
});

test('tarjeta: la reserva de hoy y la que está en espera', () => {
  const de = (ahora, roomId = 'h1') => reservaDeHoy([reserva], roomId, rd(ahora))?.id ?? null;
  assert.equal(de('2026-12-17T10:00'), null);
  assert.equal(de('2026-12-18T10:00'), 'r1');
  assert.equal(de('2026-12-19T10:00'), 'r1'); // llegó ayer y la habitación sigue apartada
  assert.equal(de('2026-12-20T13:00'), null);
  assert.equal(de('2026-12-18T10:00', 'h2'), null);
  const espera = (ocupada) => reservaEnEspera([reserva], 'h1', ocupada && rd(ocupada), rd('2026-12-18T10:00'))?.id ?? null;
  assert.equal(espera('2026-12-18T16:00'), 'r1');
  assert.equal(espera('2026-12-18T15:00'), null);
  assert.equal(espera(null), null);
});

test('aviso al dar entrada: «por horas» solo si el apartado empieza hoy', () => {
  const aviso = (desde, cuando, numero) => avisoDeApartado({ desde: rd(desde), ahora: rd('2026-12-18T11:00'), cuando, numero });
  assert.equal(aviso('2026-12-18T15:00', 'hoy a las 3:00 p. m.', 1),
    'Reservada desde hoy a las 3:00 p. m. (R-1): por horas, hasta esa hora.');
  assert.equal(aviso('2026-12-19T15:00', 'mañana a las 3:00 p. m.', 1),
    'Reservada desde mañana a las 3:00 p. m. (R-1): la salida no puede pasar de ahí.');
  assert.equal(aviso('2026-12-28T15:00', 'el lun 28 de dic. a las 3:00 p. m.', 1),
    'Reservada desde el lun 28 de dic. a las 3:00 p. m. (R-1): la salida no puede pasar de ahí.');
  assert.equal(aviso('2026-12-18T13:00', 'hoy a la 1:00 p. m.'),
    'Bloqueada desde hoy a la 1:00 p. m.: por horas, hasta esa hora.');
  assert.equal(aviso('2026-12-19T13:00', 'mañana a la 1:00 p. m.'),
    'Bloqueada desde mañana a la 1:00 p. m.: la salida no puede pasar de ahí.');
});

test('registro de huéspedes: una fila por estadía, por orden de entrada', () => {
  const habitaciones = new Map([['h1', { id: 'h1', name: '101' }], ['h2', { id: 'h2', name: '102' }]]);
  const enCasa = {
    number: 7, roomId: 'h1', status: 'in_house',
    checkedInAt: rd('2026-12-17T15:00'), expectedOutAt: rd('2026-12-18T13:00'),
    guest: {
      name: 'Ana Pérez', doc: '001-1111111-1', nationality: 'Dominicana', phone: '809-555-0000', plate: 'A123456',
      companions: [{ name: 'Ana Pérez', doc: '001-0000000-1' }, { name: 'Luis' }],
    },
  };
  // Ya salió, entró antes y no dio más que el nombre.
  const salida = {
    number: 6, roomId: 'h2', status: 'checked_out',
    checkedInAt: rd('2026-12-15T20:30'), expectedOutAt: rd('2026-12-16T13:00'), checkedOutAt: rd('2026-12-16T12:05'),
    guest: { name: 'John Smith', companions: [] },
  };
  assert.deepEqual(filasDelRegistro([enCasa, salida], habitaciones, rd('2026-12-18T10:00')), [
    {
      estadia: 6, habitacion: '102', huesped: 'John Smith', documento: '', nacionalidad: '', telefono: '',
      acompanantes: '', placa: '', entrada: rd('2026-12-15T20:30'), salida: '16 de dic., 12:05 p. m.',
    },
    {
      estadia: 7, habitacion: '101', huesped: 'Ana Pérez', documento: '001-1111111-1', nacionalidad: 'Dominicana',
      telefono: '809-555-0000', acompanantes: 'Ana Pérez (001-0000000-1); Luis', placa: 'A123456',
      entrada: rd('2026-12-17T15:00'), salida: 'En casa · sale el 18 de dic., 1:00 p. m.',
    },
  ]);
});

// Sábado 2,500 y, del 24 al 26 de dic., 3,000.
const reglas = [
  { weekdays: [6], startsOn: null, endsOn: null, price: 2500 },
  { weekdays: null, startsOn: '2026-12-24', endsOn: '2026-12-26', price: 3000, label: 'Navidad' },
];

test('precio del día: entre fechas manda sobre día de la semana, y este sobre el base', () => {
  const p = (dia) => precioDelDia({ base: 1800, reglas, dia });
  assert.equal(p('2026-12-18'), 1800); // viernes
  assert.equal(p('2026-12-19'), 2500); // sábado
  assert.equal(p('2026-12-26'), 3000); // sábado de Navidad: manda la fecha
  assert.equal(p('2026-12-24'), 3000); // los dos extremos cuentan
  assert.equal(p('2026-12-27'), 1800);
  assert.equal(precioDelDia({ base: 1800, reglas: [...reglas].reverse(), dia: '2026-12-26' }), 3000);
  assert.equal(precioDelDia({ base: 1800, reglas: [{ weekdays: [0], startsOn: null, endsOn: null, price: 900 }], dia: '2026-12-20' }), 900); // domingo
});

test('precios de las noches y tramos', () => {
  assert.deepEqual(preciosDeNoches({ base: 1800, reglas, desde: '2026-12-18', noches: 3 }), [1800, 2500, 1800]);
  assert.deepEqual(tramos([1800, 2500, 2500], '2026-12-18'), [
    { desde: '2026-12-18', noches: 1, precio: 1800 }, { desde: '2026-12-19', noches: 2, precio: 2500 },
  ]);
  assert.deepEqual(tramos([1800, 2500, 1800], '2026-12-31'), [
    { desde: '2026-12-31', noches: 1, precio: 1800 }, { desde: '2027-01-01', noches: 1, precio: 2500 },
    { desde: '2027-01-02', noches: 1, precio: 1800 },
  ]);
  assert.deepEqual(tramos([], '2026-12-18'), []);
});

test('depósito sugerido', () => {
  const d = (modo, porciento, precios) => depositoSugerido({ modo, porciento, precios });
  assert.equal(d('first_night', null, [1800, 2500]), 1800);
  assert.equal(d('percent', 50, [1800, 2500]), 2150);
  assert.equal(d('none', null, [1800]), null);
  // Medio centavo sube, como round(x, 2) de Postgres: 2.01 / 2 en binario es 1.00499…
  assert.equal(d('percent', 50, [2.01]), 1.01);
  assert.equal(d('percent', 15, [1000.1]), 150.02);
  // El porciento es entero: 33 % de 1,000.50 es 330.165 y sube a 330.17.
  assert.equal(d('percent', 33, [1000.5]), 330.17);
  assert.equal(d('percent', null, [1800]), null);
  assert.equal(d('first_night', null, []), null);
  // Lo que da cero no es un depósito: la base no pone ninguno.
  assert.equal(d('first_night', null, [0, 2500]), null);
  assert.equal(d('percent', 50, [0]), null);
});

test('el ITBIS del depósito se pierde pasados 30 días', () => {
  assert.equal(itbisDelDepositoPerdido(rd('2026-11-20T10:00'), rd('2026-12-20T10:00')), false);
  assert.equal(itbisDelDepositoPerdido(rd('2026-11-20T10:00'), rd('2026-12-21T10:00')), true);
});

// Como las devuelve PostgREST.
const filaDeAjustes = {
  branch_id: 'b1', rents_nightly: true, rents_hourly: false, checkin_time: '15:00:00', checkout_time: '13:00:00',
  night_cutoff: '06:00:00', charge_nightly: 'checkout', charge_hourly: 'checkin', overtime_hourly: false,
  overtime_nightly: false, grace_minutes: 15, warn_minutes: 15, guest_required_nightly: true,
  guest_required_hourly: false, housekeeping: true,
};

test('ajustes del hotel: sin depósito si la fila no lo trae', () => {
  const a = rowToHotelSettings(filaDeAjustes);
  assert.equal(a.checkinTime, '15:00');
  assert.equal(a.depositMode, 'none');
  assert.equal(a.depositPercent, null);
  const b = rowToHotelSettings({ ...filaDeAjustes, deposit_mode: 'percent', deposit_percent: '50.00' });
  assert.equal(b.depositMode, 'percent');
  assert.equal(b.depositPercent, 50);
});

test('ajustes del hotel a la fila: el porciento solo se escribe con el modo percent', () => {
  const a = rowToHotelSettings({ ...filaDeAjustes, deposit_mode: 'percent', deposit_percent: 50 });
  assert.equal(hotelSettingsToRow(a).deposit_mode, 'percent');
  assert.equal(hotelSettingsToRow(a).deposit_percent, 50);
  const otra = hotelSettingsToRow({ ...a, depositMode: 'first_night' });
  assert.equal(otra.deposit_mode, 'first_night');
  assert.equal(otra.deposit_percent, null);
});

test('ajustes del hotel: el 10 % de ley va y vuelve; sin la columna, «No se cobra»', () => {
  assert.equal(rowToHotelSettings(filaDeAjustes).tipMode, 'none');
  for (const modo of ['none', 'aparte', 'incluida']) {
    assert.equal(hotelSettingsToRow(rowToHotelSettings({ ...filaDeAjustes, tip_mode: modo })).tip_mode, modo);
  }
});

test('una estadía: price_fixed, o false si no viene', () => {
  const s = {
    id: 's1', branch_id: 'b1', number: 3, room_id: 'h1', rate_id: 't1', rate_name: 'Noche', kind: 'night',
    unit_price: '1800.00', status: 'in_house', checked_in_at: '2026-12-18T19:00:00+00:00',
    expected_out_at: '2026-12-20T17:00:00+00:00', companions: null,
  };
  assert.equal(rowToHotelStay(s).priceFixed, false);
  assert.equal(rowToHotelStay({ ...s, price_fixed: true }).priceFixed, true);
  assert.equal(rowToHotelStay(s).unitPrice, 1800);
  assert.deepEqual(rowToHotelStay(s).guest.companions, []);
});

test('una fila de hotel_rate_prices', () => {
  const f = {
    id: 'p1', company_id: 'c1', branch_id: 'b1', rate_id: 't1', weekdays: [5, 6], starts_on: null, ends_on: null,
    price: '2500.00', label: null, created_at: '2026-12-23T12:00:00+00:00',
  };
  assert.deepEqual(rowToHotelRatePrice(f), {
    id: 'p1', rateId: 't1', weekdays: [5, 6], startsOn: null, endsOn: null, price: 2500, label: undefined,
  });
  const n = rowToHotelRatePrice({ ...f, weekdays: null, starts_on: '2026-12-24', ends_on: '2026-12-26', label: 'Navidad' });
  assert.deepEqual([n.weekdays, n.startsOn, n.endsOn, n.label], [null, '2026-12-24', '2026-12-26', 'Navidad']);
});

// ── Precios por fecha en las pantallas ───────────────────────────────────────

// Los viernes y sábados, 2,500; la Navidad de la tarifa t1, 3,000. La regla de t2 no cuenta.
const reglasDePantalla = [
  { id: 'p1', rateId: 't1', weekdays: [5, 6], startsOn: null, endsOn: null, price: 2500 },
  { id: 'p2', rateId: 't1', weekdays: null, startsOn: '2026-12-24', endsOn: '2026-12-25', price: 3000, label: 'Navidad' },
  { id: 'p3', rateId: 't2', weekdays: [4], startsOn: null, endsOn: null, price: 9999 },
];
const t1 = { id: 't1', kind: 'night', price: 1800 };

test('el precio de una tarifa en un día: solo cuentan sus reglas', () => {
  assert.equal(precioDeTarifa(t1, reglasDePantalla, '2026-12-17'), 1800); // jueves: la de t2 no
  assert.equal(precioDeTarifa(t1, reglasDePantalla, '2026-12-18'), 2500);
});

test('los precios de quien entra o reserva: las noches se cuentan desde la salida', () => {
  const de = (tarifa, llega, sale, noches) =>
    preciosDeEstadia({ tarifa, reglas: reglasDePantalla, llega: rd(llega), sale: rd(sale), noches });
  assert.deepEqual(de(t1, '2026-12-17T15:00', '2026-12-20T13:00', 3), { desde: '2026-12-17', precios: [1800, 2500, 2500] });
  // Entra a las 2 de la mañana del sábado: paga la noche del viernes.
  assert.deepEqual(de(t1, '2026-12-19T02:00', '2026-12-19T13:00', 1), { desde: '2026-12-18', precios: [2500] });
  // Por horas, el día de calendario de la entrada, también de madrugada.
  assert.deepEqual(de({ ...t1, kind: 'hours' }, '2026-12-19T02:00', '2026-12-19T06:00', 1), { desde: '2026-12-19', precios: [2500] });
});

test('los precios de una reserva, y los que quedan al dar entrada', () => {
  const r = { ...reserva, nights: 3, departsAt: rd('2026-12-21T13:00'), nightPrices: [1800, 2500, 2400] };
  assert.deepEqual(preciosDeReserva(r), { desde: '2026-12-18', precios: [1800, 2500, 2400] });
  assert.deepEqual(preciosDeReserva({ ...r, nightPrices: null }), { desde: '2026-12-18', precios: [1800, 1800, 1800] });
  assert.deepEqual(preciosDeReserva(reservaPorHoras), { desde: '2026-12-18', precios: [1800] });
  // Llega un día tarde: paga las dos últimas.
  assert.deepEqual(preciosQueQuedan(r, 2), { desde: '2026-12-19', precios: [2500, 2400] });
  assert.deepEqual(preciosQueQuedan(r, 3), preciosDeReserva(r));
  assert.deepEqual(preciosQueQuedan(reservaPorHoras, 1), { desde: '2026-12-18', precios: [1800] });
});

test('sumar y comparar precios', () => {
  assert.equal(sumaDePrecios([0.1, 0.2]), 0.3);
  assert.equal(sumaDePrecios([1800.55, 2500.55, 0.01]), 4301.11);
  assert.equal(precioUnico([1800, 1800]), 1800);
  assert.equal(precioUnico([1800, 2500]), null);
  assert.equal(precioUnico([]), null);
  assert.equal(mismosPrecios([1, 2], [1, 2]), true);
  assert.equal(mismosPrecios([1, 2], [2, 1]), false);
  assert.equal(mismosPrecios([1], [1, 1]), false);
});

test('las noches en palabras: hasta 7 con el día, hasta 9 con el número, y muchas van juntas', () => {
  assert.deepEqual(partesDeNoches([1800, 2500], '2026-12-18', rd$), ['vie RD$1,800.00', 'sáb RD$2,500.00']);
  assert.deepEqual(partesDeNoches([1, 1, 1, 1, 1, 1, 1, 2], '2026-12-18', rd$).slice(-2), ['jue 24 RD$1.00', 'vie 25 RD$2.00']);
  assert.deepEqual(
    partesDeNoches([...Array(9).fill(1800), 2500], '2026-12-18', rd$),
    ['vie 18 de dic.: 9 noches a RD$1,800.00', 'dom 27 de dic.: RD$2,500.00'],
  );
});

test('una regla de precio en palabras, y en orden', () => {
  const de = (o, hoy = '2026-12-01') => textoDeRegla({ weekdays: null, startsOn: null, endsOn: null, price: 2500, ...o }, rd$, hoy);
  assert.equal(de({ weekdays: [6] }), 'Sábado: RD$2,500.00');
  assert.equal(de({ weekdays: [0, 5, 6] }), 'Viernes, sábado y domingo: RD$2,500.00');
  assert.equal(de({ startsOn: '2026-12-24', endsOn: '2026-12-26', label: 'Navidad', price: 3000 }), '24 al 26 de dic. (Navidad): RD$3,000.00');
  assert.equal(de({ startsOn: '2026-12-30', endsOn: '2027-01-02' }), '30 de dic. al 2 de ene. de 2027: RD$2,500.00');
  assert.equal(de({ startsOn: '2026-12-24', endsOn: '2026-12-24' }), '24 de dic.: RD$2,500.00');
  const pasada = { id: 'v', weekdays: null, startsOn: '2026-01-01', endsOn: '2026-01-02' };
  const [sabado, navidad] = [reglasDePantalla[0], reglasDePantalla[1]];
  assert.deepEqual(reglasEnOrden([pasada, navidad, sabado], '2026-12-01').map((x) => x.id), ['p1', 'p2', 'v']);
  assert.equal(reglaPasada(pasada, '2026-12-01'), true);
  assert.equal(reglaPasada(navidad, '2026-12-25'), false); // el último día todavía cuenta
  assert.equal(reglaPasada(sabado, '2030-01-01'), false);
});

test('el precio por fecha nuevo: a medias solo con el formulario abierto y algo escrito', () => {
  const vacio = { guardando: false, agregando: true, dias: [], desde: '', hasta: '', precio: '', nombre: '' };
  assert.equal(estadoDelPrecioNuevo(vacio), 'nada');
  for (const c of [{ dias: [6] }, { desde: '2027-12-24' }, { hasta: '2027-12-26' }, { precio: '2500' }, { nombre: 'Navidad' }]) {
    assert.equal(estadoDelPrecioNuevo({ ...vacio, ...c }), 'a medias', JSON.stringify(c));
  }
  assert.equal(estadoDelPrecioNuevo({ ...vacio, nombre: '  ' }), 'nada');
  assert.equal(estadoDelPrecioNuevo({ ...vacio, agregando: false, precio: '2500' }), 'nada');
  // Guardar o quitar una regla manda, con el formulario abierto o cerrado.
  assert.equal(estadoDelPrecioNuevo({ ...vacio, agregando: false, guardando: true }), 'guardando');
  assert.equal(estadoDelPrecioNuevo({ ...vacio, precio: '2500', guardando: true }), 'guardando');
});

// ── Pantallas del depósito ───────────────────────────────────────────────────

test('el porciento del depósito es un número entero de 1 a 100', () => {
  assert.equal(porcientoDe('1'), 1);
  assert.equal(porcientoDe(' 50 '), 50);
  assert.equal(porcientoDe('100'), 100);
  for (const malo of ['', '0', '101', '33.33', '-5', 'abc']) assert.equal(porcientoDe(malo), null, malo);
});

const campo = (o) => campoDeDeposito({
  escrito: null, modo: 'first_night', porciento: null, precios: [1800, 2500], cobrado: false, ...o,
});

test('campo del depósito en una reserva nueva: propone y sigue a la tarifa mientras no se toque', () => {
  assert.deepEqual(campo({}), { visible: true, texto: '1800', monto: 1800, maximo: null });
  assert.equal(campo({ precios: [2500] }).monto, 2500);
  assert.equal(campo({ modo: 'percent', porciento: 50 }).monto, 2150);
  // Todavía sin fechas: nada que proponer.
  assert.deepEqual(campo({ precios: null }), { visible: true, texto: '', monto: null, maximo: null });
});

test('campo del depósito tocado: se respeta; vacío o 0 es sin depósito', () => {
  assert.equal(campo({ escrito: '500' }).monto, 500);
  assert.equal(campo({ escrito: '500', precios: [9999] }).texto, '500');
  assert.equal(campo({ escrito: '' }).monto, null);
  assert.equal(campo({ escrito: '0' }).monto, null);
  assert.equal(campo({ escrito: '.' }).monto, null);
});

test('campo del depósito: no pasa de lo que vale la habitación', () => {
  assert.equal(campo({ escrito: '4300' }).maximo, null);
  assert.equal(campo({ escrito: '4300.01' }).maximo, 4300);
  // Uno cobrado no cambia: la base ni lo mira.
  assert.equal(campo({ reserva: { depositAmount: 1800 }, precios: [1000], cobrado: true }).maximo, null);
  assert.equal(avisoDeDepositoDeMas(4300, rd$), 'El depósito no puede pasar de lo que vale la habitación (RD$4,300.00).');
});

test('campo del depósito al editar: el que tiene la reserva, sin seguir a la tarifa', () => {
  assert.equal(campo({ reserva: { depositAmount: 700 } }).monto, 700);
  assert.equal(campo({ reserva: { depositAmount: null } }).monto, null);
  assert.equal(campo({ reserva: { depositAmount: 700 }, escrito: '' }).monto, null);
  // Cobrado: lo escrito antes de saberlo no se manda.
  assert.equal(campo({ reserva: { depositAmount: 700 }, escrito: '900', cobrado: true }).monto, 700);
});

test('con «No» en los ajustes y sin depósito no sale el campo', () => {
  assert.equal(campo({ modo: 'none' }).visible, false);
  assert.equal(campo({ modo: 'none' }).monto, null);
  assert.equal(campo({ modo: 'none', reserva: { depositAmount: null } }).visible, false);
  assert.equal(campo({ modo: 'none', reserva: { depositAmount: 500 } }).visible, true);
});

test('al dar entrada: lo que queda por pagar después del depósito', () => {
  assert.equal(alDarEntrada({ total: 4300, cobrado: 1800 }), 2500);
  assert.equal(alDarEntrada({ total: 4300, cobrado: 0 }), 4300);
  assert.equal(alDarEntrada({ total: 1800, cobrado: 1800 }), 0);
  assert.equal(alDarEntrada({ total: 1800, cobrado: 2500 }), 0);
  assert.equal(alDarEntrada({ total: 0.3, cobrado: 0.1 }), 0.2);
});

const noches = (desde, ...precios) => ({ desde, precios });

test('aviso de precios: sale si cambia el precio de alguna noche, no por haber más o menos', () => {
  const c = cambiaAlgunPrecio;
  assert.equal(c(noches('2026-12-18', 1000, 1000), noches('2026-12-18', 1000, 1000, 1000)), false);
  assert.equal(c(noches('2026-12-18', 1000, 1000, 1000), noches('2026-12-18', 1500, 1500)), true);
  // Llega un día antes: las noches que ya tenía siguen igual.
  assert.equal(c(noches('2026-12-18', 1800, 2500), noches('2026-12-17', 1800, 1800, 2500)), false);
  // Se movió a otros días.
  assert.equal(c(noches('2026-12-18', 1800, 2500), noches('2026-12-21', 1800, 1800)), true);
  assert.equal(c(noches('2026-12-18', 1800), noches('2026-12-21', 1800, 1800)), false);
  // La misma cantidad corrida un día: la segunda ya no cuesta lo mismo.
  assert.equal(c(noches('2026-12-17', 1800, 1800), noches('2026-12-18', 1800, 2500)), true);
});

test('lo cobrado y lo que falta del depósito', () => {
  assert.deepEqual(partesDelDeposito({ billed: 0, credit: 0, due: 1800 }), [{ monto: 1800, estado: 'pendiente' }]);
  assert.deepEqual(partesDelDeposito({ billed: 1800, credit: 0, due: 0 }), [{ monto: 1800, estado: 'pagado' }]);
  // Vendido a crédito: el cliente todavía no lo ha pagado.
  assert.deepEqual(partesDelDeposito({ billed: 1800, credit: 1800, due: 0 }), [{ monto: 1800, estado: 'a crédito' }]);
  assert.deepEqual(partesDelDeposito({ billed: 1800.1, credit: 900.05, due: 0 }), [{ monto: 900.05, estado: 'pagado' }, { monto: 900.05, estado: 'a crédito' }]);
  assert.deepEqual(partesDelDeposito({ billed: 900, credit: 0, due: 900 }), [{ monto: 900, estado: 'pagado' }, { monto: 900, estado: 'pendiente' }]);
  // Cancelada o ya en casa sin haber pagado: no hay depósito del que hablar.
  assert.deepEqual(partesDelDeposito({ billed: 0, credit: 0, due: 0 }), []);
  const m = mensajeDeConfirmacion({
    negocio: 'Hotel Prueba', r: reserva, tipo: 'Doble', habitacion: '101', total: 3600, dinero: rd$,
    deposito: partesDelDeposito({ billed: 900, credit: 0, due: 900 }),
  });
  assert.deepEqual(m.split('\n').slice(-2), ['Depósito: RD$900.00 (pagado)', 'Depósito: RD$900.00 (pendiente)']);
});

test('al cancelar con el depósito cobrado se dice dónde queda', () => {
  const sale = { id: 's1', ncf: 'E320000000012', fecha: rd('2026-11-20T10:00') };
  assert.equal(comprobanteDelDeposito(sale), 'E320000000012');
  assert.equal(comprobanteDelDeposito({ ...sale, ncf: null }), 'venta del 20 de nov.');
  const a = (ahora, deposito = { billed: 1800, credit: 0, sale }, mas = '') => avisosDelDepositoCobrado({ deposito, ahora: rd(ahora), mas, dinero: rd$ });
  const queda = 'El depósito de RD$1,800.00 (E320000000012) se queda en su venta. Si se lo devuelven, un administrador anula esa venta en Movimientos.';
  assert.deepEqual(a('2026-12-20T10:00'), [queda]);
  assert.deepEqual(a('2026-12-21T10:00'), [queda, 'Según la DGII, el ITBIS de un depósito cobrado hace más de 30 días ya no se recupera.']);
  assert.match(a('2026-11-21T10:00', { billed: 1800, credit: 0, sale }, ' + ITBIS')[0], /RD\$1,800\.00 \+ ITBIS \(E32/);
  assert.deepEqual(a('2026-12-21T10:00', { billed: 0, credit: 0, sale: null }), []);
  // Sin pagar no hay nada que devolver: lo que queda es la deuda.
  assert.deepEqual(a('2026-12-20T10:00', { billed: 1800, credit: 1800, sale }), [
    'El depósito de RD$1,800.00 (E320000000012) quedó a crédito: el cliente lo sigue debiendo. Si no se le va a cobrar, un administrador anula esa venta en Movimientos.',
  ]);
});

// Con `mismasFechas`, la tarjeta de la tarifa propia enseña el precio congelado de la reserva.
const cambio = (r, o) => cambioDeReserva(r, { tarifaId: r.rateId, kind: r.kind, dia: '2026-12-18', hora: '', noches: 2, ...o });

test('cambio de reserva: sin tocar nada no toma los precios de hoy', () => {
  assert.deepEqual(cambio(reserva, {}), { mismasFechas: true, cambia: false });
  assert.deepEqual(cambio(reservaPorHoras, { hora: '15:00', noches: null }), { mismasFechas: true, cambia: false });
  assert.deepEqual(cambioDeReserva(undefined, { tarifaId: 't1', kind: 'night', dia: '2026-12-18', hora: '', noches: 2 }),
    { mismasFechas: false, cambia: true });
});

test('cambio de reserva: la tarjeta propia sigue congelada con otra tarifa escogida, o ninguna', () => {
  // Por noche, al tocar «4 horas»: ya no hay noches ni hora escrita.
  assert.deepEqual(cambio(reserva, { tarifaId: 't2', kind: 'hours', noches: 2 }), { mismasFechas: true, cambia: true });
  // En «Cambiar habitación», al ir a otro tipo: sin tarifa escogida.
  assert.deepEqual(cambio(reserva, { tarifaId: '', kind: undefined }), { mismasFechas: true, cambia: true });
  // Por horas, al tocar una por noche.
  assert.deepEqual(cambio(reservaPorHoras, { tarifaId: 't2', kind: 'night', hora: '15:00', noches: 1 }),
    { mismasFechas: true, cambia: true });
});

test('cambio de reserva: otro día, otra hora u otras noches sí son otro trato', () => {
  for (const o of [{ dia: '2026-12-19' }, { noches: 3 }, { noches: null }]) {
    assert.deepEqual(cambio(reserva, o), { mismasFechas: false, cambia: true }, JSON.stringify(o));
  }
  assert.deepEqual(cambio(reservaPorHoras, { hora: '16:00', noches: null }), { mismasFechas: false, cambia: true });
  // La misma tarifa, que ahora es de otra forma: la base también la toma como otro trato.
  assert.equal(cambio(reserva, { kind: 'hours' }).cambia, true);
});

// El 10 % de un depósito ya cobrado es el de su venta, no el del ajuste de hoy.
const ventaDelDeposito = (propina) => ({ id: 's1', ncf: 'E320000000012', fecha: rd('2026-11-20T10:00'), propina });

test('depósito: lo pendiente lleva lo de hoy; lo cobrado, el 10 % solo si su venta lo sumó', () => {
  // Cobrado sin 10 % y encendido después «se suma al precio».
  for (const propina of [null, undefined, 'no', 'incluida']) {
    assert.equal(masDelDeposito('pagado', ventaDelDeposito(propina), ' + ITBIS + 10 %'), ' + ITBIS');
    assert.equal(masDelDeposito('a crédito', ventaDelDeposito(propina), ' + 10 %'), '');
  }
  // Cobrado con 10 % y apagado después.
  assert.equal(masDelDeposito('pagado', ventaDelDeposito('aparte'), ' + ITBIS'), ' + ITBIS + 10 %');
  assert.equal(masDelDeposito('a crédito', ventaDelDeposito('aparte'), ''), ' + 10 %');
  for (const venta of [ventaDelDeposito(null), ventaDelDeposito('aparte'), null]) {
    assert.equal(masDelDeposito('pendiente', venta, ' + ITBIS + 10 %'), ' + ITBIS + 10 %');
    assert.equal(masDelDeposito('pendiente', venta, ''), '');
  }
  // Sin 10 % en el ajuste ni en la venta, lo de siempre.
  for (const mas of ['', ' + ITBIS']) assert.equal(masDelDeposito('pagado', ventaDelDeposito(null), mas), mas);
});

test('depósito: el WhatsApp dice de lo pagado lo que dice su factura', () => {
  const m = (propina, mas) => mensajeDeConfirmacion({
    negocio: 'Hotel Prueba', r: reserva, tipo: 'Doble', habitacion: '101', total: 3600, mas, dinero: rd$,
    deposito: partesDelDeposito({ billed: 900, credit: 0, due: 900 }), venta: ventaDelDeposito(propina),
  }).split('\n').slice(-3);
  assert.deepEqual(m(null, ' + 10 %'), ['Total: RD$3,600.00 + 10 %', 'Depósito: RD$900.00 (pagado)', 'Depósito: RD$900.00 + 10 % (pendiente)']);
  assert.deepEqual(m('aparte', ' + ITBIS'), [
    'Total: RD$3,600.00 + ITBIS', 'Depósito: RD$900.00 + ITBIS + 10 % (pagado)', 'Depósito: RD$900.00 + ITBIS (pendiente)',
  ]);
  assert.deepEqual(m(null, ' + ITBIS'), [
    'Total: RD$3,600.00 + ITBIS', 'Depósito: RD$900.00 + ITBIS (pagado)', 'Depósito: RD$900.00 + ITBIS (pendiente)',
  ]);
});

test('depósito: el aviso de cancelar dice lo que se cobró', () => {
  const a = (propina, mas, credit = 0) => avisosDelDepositoCobrado({
    deposito: { billed: 1800, credit, sale: ventaDelDeposito(propina) }, ahora: rd('2026-11-21T10:00'), mas, dinero: rd$,
  })[0].split(' (')[0];
  assert.equal(a(null, ' + 10 %'), 'El depósito de RD$1,800.00');
  assert.equal(a('aparte', ''), 'El depósito de RD$1,800.00 + 10 %');
  assert.equal(a('aparte', ' + ITBIS', 1800), 'El depósito de RD$1,800.00 + ITBIS + 10 %');
  assert.equal(a(null, ' + ITBIS + 10 %', 1800), 'El depósito de RD$1,800.00 + ITBIS');
  assert.equal(a(null, ' + ITBIS'), 'El depósito de RD$1,800.00 + ITBIS');
});

// ── Peticiones del enlace ────────────────────────────────────────────────────

// Pedida por el enlace: sin habitación y sin apartar nada.
const pedida = { ...reserva, status: 'requested', roomId: null };
const pedidaPorHoras = { ...reservaPorHoras, status: 'requested', roomId: null };

test('una petición por noche está por confirmar hasta que pasa el día de llegada', () => {
  const porConfirmar = { clave: 'por-confirmar', texto: 'Por confirmar' };
  assert.deepEqual(estado(pedida, '2026-12-17T20:00'), porConfirmar);
  assert.deepEqual(estado(pedida, '2026-12-18T20:00'), porConfirmar); // la entrada era a las 3:00
  assert.deepEqual(estado(pedida, '2026-12-18T23:59'), porConfirmar);
  assert.deepEqual(estado(pedida, '2026-12-19T00:00'), { clave: 'vencida', texto: 'Venció sin confirmar' });
  // Aunque haya alguien en una habitación, no dice «Habitación ocupada».
  assert.equal(estado(pedida, '2026-12-18T16:00', rd('2026-12-19T13:00')).clave, 'por-confirmar');
});

test('una petición por horas vence pasada su hora más la gracia', () => {
  assert.equal(estado(pedidaPorHoras, '2026-12-18T09:00').clave, 'por-confirmar');
  assert.equal(estado(pedidaPorHoras, '2026-12-18T15:15').clave, 'por-confirmar');
  assert.equal(estado(pedidaPorHoras, '2026-12-18T15:16').clave, 'vencida');
});

test('una petición no cuenta entre las llegadas del día', () => {
  const reservas = [pedida, pedidaPorHoras, { ...pedida, status: 'rejected' }];
  for (const ahora of ['2026-12-18T16:00', '2026-12-19T07:00']) {
    assert.deepEqual(llegadasDeHoy({ reservas, ahora: rd(ahora), ajustes, ocupada: () => null }), []);
  }
  assert.equal(conteosDelDia({ reservas, stays: [], ahora: rd('2026-12-18T16:00') }).lleganHoy, 0);
});

test('aviso de precio nuevo: solo si el total que vio el cliente cambió', () => {
  assert.equal(avisoDePrecioNuevo({ pedido: 4608, hoy: 4608, dinero: rd$ }), null);
  assert.equal(avisoDePrecioNuevo({ pedido: 4608, hoy: 5120, dinero: rd$ }),
    'Cuando la pidió salía en RD$4,608.00. Hoy sale en RD$5,120.00: avísale al cliente.');
  // También si bajó.
  assert.match(avisoDePrecioNuevo({ pedido: 5120, hoy: 4608, dinero: rd$ }), /salía en RD\$5,120\.00\. Hoy sale en RD\$4,608\.00/);
  // Los mismos centavos sumados en otro orden no son otro precio.
  assert.equal(avisoDePrecioNuevo({ pedido: 0.1 + 0.2, hoy: 0.3, dinero: rd$ }), null);
});

test('mensaje de una petición: qué pidió, sin prometer que está confirmada', () => {
  const deEnero = { ...pedida, number: 12, arrivesAt: rd('2027-01-05T15:00'), departsAt: rd('2027-01-07T13:00') };
  const m = (r) => mensajeDePeticion({ negocio: 'Hotel X', r });
  // Termina en un espacio: recepción sigue escribiendo.
  assert.equal(m(deEnero), 'Hola, Ana. Recibimos tu petición de reserva n.º 12 en Hotel X, del 5 al 7 de ene. ');
  assert.equal(m({ ...pedidaPorHoras, number: 13 }),
    'Hola, Ana. Recibimos tu petición de reserva n.º 13 en Hotel X, el 18 de dic., de 3:00 p. m. a 7:00 p. m. ');
  assert.doesNotMatch(m(deEnero), /confirmada/);
});

test('quién la hizo: recepción, o el cliente por el enlace y quién la confirmó', () => {
  const q = (fromLink, por) => quienLaHizo({ fromLink, por, cuando: 'hoy a las 3:10 p. m.' });
  assert.equal(q(false, 'Ana'), 'Ana, hoy a las 3:10 p. m.');
  assert.equal(q(false), 'hoy a las 3:10 p. m.');
  // Por confirmar o rechazada: nadie de recepción la hizo.
  assert.equal(q(true), 'Pedida por el enlace, hoy a las 3:10 p. m.');
  assert.equal(q(true, 'Ana'), 'Pedida por el enlace, hoy a las 3:10 p. m. · Confirmada por Ana');
});

test('si queda alguna libre del tipo: activa, en servicio y sin nada en esas fechas', () => {
  const h = (id, otro = {}) => ({ id, typeId: 'doble', isActive: true, ...otro });
  const queda = (rooms, ...ocupadas) => hayLibreDelTipo({ rooms, typeId: 'doble', ocupadas: new Map(ocupadas.map((id) => [id, 'está ocupada'])) });
  assert.equal(queda([h('101'), h('102')], '101'), true);
  assert.equal(queda([h('101'), h('102')], '101', '102'), false);
  assert.equal(queda([h('101', { isActive: false }), h('102', { outOfServiceReason: 'Pintura' })]), false);
  assert.equal(queda([h('201', { typeId: 'suite' })]), false);
});

test('ajustes del hotel: el enlace se lee, apagado si la fila no lo trae, y no se escribe con los ajustes', () => {
  const a = rowToHotelSettings(filaDeAjustes);
  assert.equal(a.linkEnabled, false);
  assert.equal(a.linkCode, null);
  const b = rowToHotelSettings({ ...filaDeAjustes, link_enabled: true, link_code: 'abcdefghjkmnpq' });
  assert.equal(b.linkEnabled, true);
  assert.equal(b.linkCode, 'abcdefghjkmnpq');
  assert.ok(!('link_enabled' in hotelSettingsToRow(b)));
  assert.ok(!('link_code' in hotelSettingsToRow(b)));
});

test('encender o apagar el enlace escribe eso y nada más', () => {
  assert.deepEqual(enlaceToRow('b1', true), { branch_id: 'b1', link_enabled: true });
  assert.deepEqual(enlaceToRow('b1', false), { branch_id: 'b1', link_enabled: false });
});

test('«Por confirmar» cuenta las que todavía se pueden confirmar; las vencidas van aparte', () => {
  // Llegaron en este orden: ninguna se mueve dentro de su grupo.
  const peticiones = [
    { ...pedida, id: 'a', arrivesAt: rd('2026-12-17T15:00') },
    { ...pedida, id: 'b' },
    { ...pedidaPorHoras, id: 'c', arrivesAt: rd('2026-12-18T10:00') },
    { ...pedidaPorHoras, id: 'd', arrivesAt: rd('2026-12-18T14:50') },
    { ...pedida, id: 'e', arrivesAt: rd('2026-12-20T15:00') },
  ];
  const ids = (hora) => {
    const { porConfirmar, vencidas } = separarPeticiones({ peticiones, ahora: rd(hora), ajustes });
    return [porConfirmar.map((r) => r.id).join(''), vencidas.map((r) => r.id).join('')];
  };
  assert.deepEqual(ids('2026-12-18T15:05'), ['bde', 'ac'], 'la de las 2:50 está en su gracia');
  assert.deepEqual(ids('2026-12-18T15:06'), ['be', 'acd'], 'y al minuto siguiente ya no');
  assert.deepEqual(ids('2026-12-21T00:00'), ['', 'abcde'], 'solo vencidas');
  assert.deepEqual(separarPeticiones({ peticiones: [], ahora: rd('2026-12-18T15:00'), ajustes }), { porConfirmar: [], vencidas: [] });
});
