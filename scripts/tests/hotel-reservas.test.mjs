// Pruebas de las reglas puras de reservas y calendario del Hotel. Node quita los tipos del .ts
// (solo `import type`).
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  llegadaYSalida, apartadoDeBloqueo, seCruzan, hastaCuandoSePuede, nochesQueQuedan, estadoDeReserva,
  conteosDelDia, columnas, diasDelCalendario, mensajeDeConfirmacion, rowToHotelReservation, apartadosDe,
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
  assert.deepEqual(cerrada('cancelled'), { clave: 'cancelada', texto: 'Cancelada' });
  assert.deepEqual(cerrada('rejected'), { clave: 'cancelada', texto: 'Cancelada' });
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

test('mensaje de confirmación: la una va en singular', () => {
  const r = { ...reserva, arrivesAt: rd('2026-12-18T13:00'), departsAt: rd('2026-12-20T11:00') };
  const m = mensajeDeConfirmacion({ negocio: 'Hotel Prueba', r, tipo: 'Doble', habitacion: '101', total: 3600, dinero: rd$ });
  assert.equal(m.split('\n')[4], 'Entrada desde la 1:00 p. m.; salida a las 11:00 a. m.');
});

test('mensaje de confirmación: por horas y con depósito', () => {
  const m = (deposito) => mensajeDeConfirmacion({ negocio: 'Hotel Prueba', r: reservaPorHoras, tipo: 'Doble', habitacion: '101', total: 800, dinero: rd$, deposito });
  assert.match(m(), /18 de dic\., de 3:00 p\. m\. a 7:00 p\. m\. \(4 horas\)/);
  assert.match(m({ monto: 500, pagado: true }), /Depósito pagado: RD\$500\.00/);
  assert.match(m({ monto: 500, pagado: false }), /Depósito pendiente: RD\$500\.00/);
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
};

test('una fila de hotel_reservations, con las fechas como Date', () => {
  assert.deepEqual(rowToHotelReservation(fila), {
    id: 'r1', number: 7, roomId: 'h1', rateId: 't1', rateName: 'Noche', kind: 'night', nights: 2, hours: null,
    arrivesAt: rd('2026-12-18T15:00'), departsAt: rd('2026-12-20T13:00'), unitPrice: 1800, guestName: 'Ana Pérez',
    guestPhone: '809-555-0101', people: 2, customerId: null, notes: 'Cuna', status: 'confirmed', stayId: null,
    closedReason: undefined, closedAt: undefined,
  });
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
