// Pruebas de las reglas puras de reservas y calendario del Hotel. Node quita los tipos del .ts
// (solo `import type`).
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  llegadaYSalida, apartadoDeBloqueo, seCruzan, hastaCuandoSePuede, nochesQueQuedan, estadoDeReserva,
  conteosDelDia, columnas, diasDelCalendario, mensajeDeConfirmacion, rowToHotelReservation, apartadosDe,
  enSuVentana, ubicarBarras, fechas, conQueChoca, diaDe, hhmmDe, horaDe, sumarDias, ocupadaHasta, rutaDeReserva,
  columnasDeEstadia, cabeHasta, llegadasDeHoy, reservaDeHoy, reservaEnEspera, avisoDeApartado,
  filasDelRegistro,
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
