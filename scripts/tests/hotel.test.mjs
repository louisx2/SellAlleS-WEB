// Pruebas de las reglas puras del Hotel: salida prevista, tiempo extra, estado de
// la habitación, conteos y líneas del cobro. Node quita los tipos del .ts (solo `import type`).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';

import {
  salidaPrevista, tiempoExtra, estadoDeHabitacion, conteos, lineasDelCobro, hora12, aLas, cuando,
  nombreDePiso, pisosDelMapa, seccionesDelMapa, accionDeHabitacion, noSePuedeEntrar,
  tarifasParaEntrar, huespedObligatorio, cobraAlEntrar, faltaDelHuesped, nochesDe, sinRespuesta, repetirSiChoca,
  accionesDeEstadia, restoDeCargo, nochesDeLaCuenta, avisoDePasada, horaDeLaEstadia, cuentaConTarifa,
  salidaAlAgregar, cantidadDe, enteroHasta, huellaDeEstadia, renglonDeBitacora, tiempoPasado,
  cambiosDelFormulario, FALTA_MOTIVO, ESTADIA_NO_ENCONTRADA, resumenAnulaciones, notasDeCierres, estadiasPorRevisar, valorAnulado,
  quedaPorCobrar, seCobra, preciosDeLaCuenta, valorDeNochesQuitadas, habitacionConPrecio,
  masImpuestos, propinaDeHotel, loQueSeSuma, sinQue, alCobrarSeSuma, antesDe, lineaDePagadoDeMas, impuestosDeLasLineas,
  idDeCobro, resumenDePedido, momentoDelPedido, avisoDePedidosAbiertos, dondeSeCorrigeElDiez,
} from '../../src/lib/hotel.ts';
import { preciosDeNoches, rowToHotelStay } from '../../src/lib/hotel-reservas.ts';
import { SIN_TURNOS, ESTADO_INICIAL, iniciarTurno, recibirAcierto, recibirFallo } from '../../src/lib/lectura-turnos.ts';
import { totalesDeCobro } from '../../src/lib/totales-venta.ts';
import { formatCedula } from '../../src/lib/format.ts';

const rd = (s, segundos = ':00') => new Date(s + segundos + '-04:00');
/** Todas las noches al precio de la tarifa. */
const fijo = (tarifa) => (_desde, n) => Array(n).fill(tarifa.price);

test('salida prevista', () => {
  const n = (entrada, cantidad, horaSalida = '13:00') =>
    salidaPrevista({ kind: 'night', entrada: rd(entrada), cantidad, horaSalida, corte: '06:00' });
  assert.deepEqual(n('2026-12-15T20:00', 2), rd('2026-12-17T13:00'));
  assert.deepEqual(n('2026-12-16T02:00', 1), rd('2026-12-16T13:00')); // madrugada = noche del 15
  assert.deepEqual(n('2026-12-16T07:00', 1), rd('2026-12-17T13:00'));
  assert.deepEqual(n('2026-12-15T22:00', 1, '08:00'), rd('2026-12-16T08:00')); // Amanecida
  assert.deepEqual(n('2026-12-30T20:00', 3), rd('2027-01-02T13:00'));
  assert.deepEqual(n('2026-12-16T06:00', 1), rd('2026-12-17T13:00')); // justo en el corte ya es la noche de hoy
  assert.deepEqual(n('2026-12-16T05:59', 1), rd('2026-12-16T13:00'));
  assert.deepEqual(salidaPrevista({ kind: 'hours', entrada: rd('2026-12-15T14:00'), cantidad: 4, horaSalida: '13:00', corte: '06:00' }), rd('2026-12-15T18:00'));
});

test('salida prevista: no depende de la zona horaria de la máquina', () => {
  // 02:00 RD = 06:00 UTC; en UTC la fecha local sería la misma, pero a las 23:00 RD ya es el día siguiente en UTC
  const s = salidaPrevista({ kind: 'night', entrada: rd('2026-12-15T23:30'), cantidad: 1, horaSalida: '13:00', corte: '06:00' });
  assert.deepEqual(s, rd('2026-12-16T13:00'));
});

test('tiempo extra por horas', () => {
  const x = (ahora, precioExtra = 200) => tiempoExtra({ kind: 'hours', salida: rd('2026-12-15T18:00'), ahora: rd(ahora), gracia: 15, precioExtra, preciosNoches: [] });
  assert.deepEqual(x('2026-12-15T18:00'), { noches: 0, horas: 0, monto: 0, minutosPasados: 0 }); // justo a la salida
  assert.equal(x('2026-12-15T18:10').monto, 0);
  assert.equal(x('2026-12-15T18:15').monto, 0); // 15 minutos: gracia
  assert.equal(x('2026-12-15T18:16').monto, 200); // 16: ya no
  assert.equal(x('2026-12-15T18:20').monto, 200);
  assert.equal(x('2026-12-15T19:05').monto, 400);
  assert.deepEqual(x('2026-12-15T19:05', null), { noches: 0, horas: 0, monto: 0, minutosPasados: 65 });
});

test('tiempo extra: antes de la salida no hay nada', () => {
  const r = tiempoExtra({ kind: 'hours', salida: rd('2026-12-15T18:00'), ahora: rd('2026-12-15T17:00'), gracia: 15, precioExtra: 200, preciosNoches: [] });
  assert.deepEqual(r, { noches: 0, horas: 0, monto: 0, minutosPasados: 0 });
});

test('tiempo extra por noche', () => {
  const x = (ahora) => tiempoExtra({ kind: 'night', salida: rd('2026-12-16T13:00'), ahora: rd(ahora), gracia: 15, precioExtra: 300, preciosNoches: Array(9).fill(1800) });
  assert.deepEqual([x('2026-12-16T14:30').noches, x('2026-12-16T14:30').horas, x('2026-12-16T14:30').monto], [0, 2, 600]);
  assert.deepEqual([x('2026-12-16T18:30').noches, x('2026-12-16T18:30').horas], [1, 0]);
  assert.equal(x('2026-12-19T13:05').noches, 3); // tres días de más = tres noches
});

test('tiempo extra por noche: recargo bajo, sin recargo y con centavos', () => {
  const x = (ahora, precioExtra, precioNoche = 1800) => {
    const r = tiempoExtra({ kind: 'night', salida: rd('2026-12-16T13:00'), ahora: rd(ahora), gracia: 15, precioExtra, preciosNoches: Array(9).fill(precioNoche) });
    return [r.noches, r.horas, r.monto];
  };
  // 23 horas a 50 no llegan a la noche; la hora 24 es una noche aunque valga menos
  assert.deepEqual(x('2026-12-17T12:00', 50), [0, 23, 1150]);
  assert.deepEqual(x('2026-12-17T12:01', 50), [1, 0, 1800]);
  assert.deepEqual(x('2026-12-17T13:16', 50), [1, 1, 1850]);
  assert.deepEqual(x('2026-12-19T13:05', null), [0, 0, 0]);
  // 15 × 16.40 son 246 exactos, como los cuenta la base; en flotantes daba 245.99…
  assert.deepEqual(x('2026-12-17T03:00', 16.4, 246), [0, 14, 229.6]);
  assert.deepEqual(x('2026-12-17T04:00', 16.4, 246), [1, 0, 246]);
});

// Habitación 101: 4 horas, entra 14:00, sale 18:00, hora extra 200, aviso 15
const ajustes = { warnMinutes: 15, nightCutoff: '06:00' };
const cuarto = { id: 'r1', typeId: 't1', name: '101', position: 1, isActive: true, status: 'occupied' };
const estadia = (o) => ({
  id: 's1', number: 1, roomId: 'r1', rateId: 'a1', rateName: '4 horas', kind: 'hours', unitPrice: 800,
  extraHourPrice: 200, chargesOvertime: true, status: 'in_house',
  checkedInAt: rd('2026-12-15T14:00'), expectedOutAt: rd('2026-12-15T18:00'),
  guest: { companions: [] }, customerId: null, ...o,
});
const estado = (stay, ahora, room = cuarto, segundos = ':00') => estadoDeHabitacion({ room, stay, ahora: rd(ahora, segundos), ajustes });
const de = (ahora, segundos) => estado(estadia({}), ahora, cuarto, segundos);
// Por noche: entra el 15 a las 20:00, 3 noches, sale el 18 a las 13:00, 300 la hora extra
const nocheStay = (o) => estadia({
  rateName: 'Noche', kind: 'night', unitPrice: 1800, extraHourPrice: 300,
  checkedInAt: rd('2026-12-15T20:00'), expectedOutAt: rd('2026-12-18T13:00'), ...o,
});
const noche = (ahora) => estado(nocheStay({}), ahora);
const sinEstadia = estado(null, '2026-12-15T17:00');

test('estado de la habitación', () => {
  assert.equal(de('2026-12-15T17:25').detalle, 'quedan 0:35');
  // Recién entrada, con el reloj del aparato unos segundos atrás del de la base: no más de lo que dura.
  assert.equal(de('2026-12-15T13:59', ':55').detalle, 'quedan 4:00');
  assert.equal(de('2026-12-15T17:44').clave, 'ocupada');
  assert.deepEqual([de('2026-12-15T17:45').clave, de('2026-12-15T17:45').detalle], ['por-vencer', 'quedan 0:15']); // justo el aviso
  assert.equal(de('2026-12-15T17:50').clave, 'por-vencer');
  // «pasada» empieza en el primer minuto completo
  assert.deepEqual([de('2026-12-15T18:00').clave, de('2026-12-15T18:00').detalle], ['por-vencer', 'quedan 0:00']);
  assert.deepEqual([de('2026-12-15T18:00', ':59').clave, de('2026-12-15T18:00', ':59').detalle], ['por-vencer', 'quedan 0:00']);
  assert.deepEqual([de('2026-12-15T18:01').clave, de('2026-12-15T18:01').detalle], ['pasada', 'Se pasó 0:01']);
  assert.deepEqual([de('2026-12-15T18:10').clave, de('2026-12-15T18:10').detalle], ['pasada', 'Se pasó 0:10']);
  // Sin monto, aunque cobre el tiempo extra: aquí no se sabe cuánto se pagó ya, ni el ITBIS.
  assert.equal(de('2026-12-15T18:22').detalle, 'Se pasó 0:22');
  assert.equal(de('2026-12-15T20:05').detalle, 'Se pasó 2:05');
  // noche: entra el 15 a las 20:00 por 3 noches
  assert.equal(noche('2026-12-17T01:00').detalle, 'noche 2 de 3');
  assert.equal(noche('2026-12-18T10:00').detalle, 'noche 3 de 3');
  assert.equal(noche('2026-12-21T14:00').detalle, 'Se pasó 3 días');
  // sin estadía visible (rol Limpieza): ocupada, sin nombre
  assert.deepEqual([sinEstadia.clave, sinEstadia.titulo], ['ocupada', 'Ocupada']);
});

test('estado: títulos y días', () => {
  assert.equal(de('2026-12-15T17:00').titulo, '4 horas');
  const conNombre = estado(estadia({ guest: { name: 'Ana Pérez', companions: [] } }), '2026-12-15T17:00');
  assert.equal(conNombre.titulo, 'Ana Pérez');
  assert.equal(noche('2026-12-19T12:59').detalle, 'Se pasó 23:59');
  assert.equal(noche('2026-12-19T14:00').detalle, 'Se pasó 1 día');
});

test('estado: libre, limpiar y fuera de servicio', () => {
  const libre = estado(null, '2026-12-15T17:00', { ...cuarto, status: 'ready' });
  assert.deepEqual([libre.clave, libre.titulo], ['libre', 'Libre']);
  const sucia = estado(null, '2026-12-15T17:00', { ...cuarto, status: 'dirty' });
  assert.deepEqual([sucia.clave, sucia.titulo], ['limpiar', 'Limpiar']);
  const fuera = estado(null, '2026-12-15T17:00', { ...cuarto, status: 'dirty', outOfServiceReason: 'Aire dañado' });
  assert.deepEqual([fuera.clave, fuera.titulo, fuera.detalle], ['fuera', 'Fuera de servicio', 'Aire dañado']);
  // fuera de servicio gana a todo: nunca queda ocupada
  assert.equal(estado(estadia({}), '2026-12-15T17:00', { ...cuarto, outOfServiceReason: 'Aire dañado' }).clave, 'fuera');
});

test('la hora en palabras: solo la una es «a la»', () => {
  assert.equal(hora12('00:00'), '12:00 a. m.');
  assert.equal(aLas('13:00'), 'a la 1:00 p. m.');
  assert.equal(aLas('01:30'), 'a la 1:30 a. m.');
  assert.equal(aLas('11:00'), 'a las 11:00 a. m.');
  assert.equal(aLas('12:00'), 'a las 12:00 p. m.');
  assert.equal(aLas('21:00'), 'a las 9:00 p. m.');
});

test('conteos: solo activas y fuera de servicio no es libre', () => {
  const h = (status, o = {}) => ({ ...cuarto, status, ...o });
  const rooms = [
    h('ready'), h('ready'), h('ready', { outOfServiceReason: 'Plomería' }), h('ready', { isActive: false }),
    h('occupied'), h('dirty'), h('dirty', { isActive: false }),
  ];
  assert.deepEqual(conteos(rooms), { libres: 2, ocupadas: 1, porLimpiar: 1, fuera: 1 });
});

// ── El mapa ──────────────────────────────────────────────────────────────────
const hab = (name, floor, o = {}) => ({ id: name, typeId: 't1', name, floor, position: 0, isActive: true, status: 'ready', ...o });

test('el mapa: por piso, en el orden de las habitaciones, y las que no tienen piso al final', () => {
  const rooms = [
    hab('Cabaña', undefined), hab('201', '2'), hab('101', '1', { status: 'occupied' }), hab('202', '2', { status: 'dirty' }),
    hab('301', '3', { isActive: false }), // apagada: ni ella ni su piso
  ];
  assert.deepEqual(pisosDelMapa(rooms), ['2', '1', '']);
  const ver = (piso, grupo) => seccionesDelMapa(rooms, { piso, grupo }).map((s) => [s.piso, s.rooms.map((r) => r.name)]);
  assert.deepEqual(ver(null, null), [['2', ['201', '202']], ['1', ['101']], ['', ['Cabaña']]]);
  assert.deepEqual(ver('2', null), [['2', ['201', '202']]]);
  assert.deepEqual(ver('', null), [['', ['Cabaña']]]);
  assert.deepEqual(ver(null, 'libre'), [['2', ['201']], ['', ['Cabaña']]]);
  assert.deepEqual(ver('1', 'libre'), []);
});

test('el mapa: los filtros reparten igual que los conteos y que la tarjeta', () => {
  const rooms = [
    hab('1'), hab('2', '1', { status: 'occupied' }), hab('3', '1', { status: 'dirty' }),
    hab('4', '1', { status: 'dirty', outOfServiceReason: 'Plomería' }), hab('5', '1', { isActive: false }),
  ];
  const cuantas = (grupo) => seccionesDelMapa(rooms, { piso: null, grupo }).reduce((n, s) => n + s.rooms.length, 0);
  const c = conteos(rooms);
  assert.deepEqual(
    [cuantas('libre'), cuantas('ocupada'), cuantas('limpiar'), cuantas('fuera')],
    [c.libres, c.ocupadas, c.porLimpiar, c.fuera],
  );
  for (const grupo of ['libre', 'ocupada', 'limpiar', 'fuera']) {
    for (const s of seccionesDelMapa(rooms, { piso: null, grupo })) {
      for (const room of s.rooms) assert.equal(estado(null, '2026-12-15T17:00', room).clave, grupo);
    }
  }
});

test('el piso: «Piso» va solo delante de un número entero', () => {
  assert.equal(nombreDePiso('2'), 'Piso 2');
  assert.equal(nombreDePiso('12'), 'Piso 12');
  for (const igual of ['2do', '2do piso', '1er nivel', 'Piso 2', 'piso 2', 'Pisos altos', 'Planta baja', 'Jardín']) assert.equal(nombreDePiso(igual), igual);
});

test('qué pasa al tocar una habitación, según el permiso', () => {
  const todo = { ver: true, crear: true, marcar: true };
  const limpieza = { ver: false, crear: false, marcar: true };
  const soloVer = { ver: true, crear: false, marcar: false };
  const tocar = (puede, hayEstadia = true) =>
    ['libre', 'ocupada', 'por-vencer', 'pasada', 'limpiar', 'fuera'].map((c) => accionDeHabitacion(c, hayEstadia, puede));
  assert.deepEqual(tocar(todo), ['entrada', 'estadia', 'estadia', 'estadia', 'limpieza', 'motivo']);
  // Limpieza: sin estadías; la ocupada no se toca.
  assert.deepEqual(tocar(limpieza, false), ['limpieza', null, null, null, 'limpieza', 'motivo']);
  assert.deepEqual(tocar(soloVer), [null, 'estadia', 'estadia', 'estadia', null, 'motivo']);
  // Recién ocupada y su estadía todavía sin leer: no hay a dónde ir.
  assert.equal(accionDeHabitacion('ocupada', false, todo), null);
});

// ── Dar entrada ──────────────────────────────────────────────────────────────
test('la habitación que dejó de estar lista lo dice como la base', () => {
  assert.equal(noSePuedeEntrar(hab('101')), null);
  assert.equal(noSePuedeEntrar(hab('101', '1', { status: 'occupied' })), 'La habitación 101 está ocupada.');
  assert.equal(noSePuedeEntrar(hab('101', '1', { status: 'dirty' })), 'La habitación 101 está por limpiar.');
  assert.equal(noSePuedeEntrar(hab('101', '1', { status: 'dirty', outOfServiceReason: 'Aire' })), 'La habitación 101 está fuera de servicio.');
  assert.equal(noSePuedeEntrar(hab('101', '1', { isActive: false })), 'La habitación 101 está apagada.');
});

test('tarifas que se ofrecen: del tipo, encendidas y de una forma que la sucursal usa', () => {
  const tarifa = (id, kind, o = {}) => ({ id, roomTypeId: 't1', kind, isActive: true, ...o });
  const rates = [
    tarifa('noche', 'night'), tarifa('4h', 'hours'), tarifa('apagada', 'night', { isActive: false }),
    tarifa('suite', 'night', { roomTypeId: 't2' }),
  ];
  const ids = (rentsNightly, rentsHourly) =>
    tarifasParaEntrar(rates, 't1', { rentsNightly, rentsHourly }).map((t) => t.id);
  assert.deepEqual(ids(true, true), ['noche', '4h']);
  assert.deepEqual(ids(true, false), ['noche']);
  assert.deepEqual(ids(false, true), ['4h']);
  assert.deepEqual(tarifasParaEntrar(rates, 't3', { rentsNightly: true, rentsHourly: true }), []);
});

test('el huésped obligatorio y el cobro al entrar van por la forma de la tarifa', () => {
  const s = { guestRequiredNightly: true, guestRequiredHourly: false, chargeNightly: 'checkout', chargeHourly: 'checkin' };
  assert.deepEqual([huespedObligatorio('night', s), huespedObligatorio('hours', s)], [true, false]);
  assert.deepEqual([cobraAlEntrar('night', s), cobraAlEntrar('hours', s)], [false, true]);
});

test('lo que le falta al huésped', () => {
  const g = (o) => ({ companions: [], ...o });
  assert.equal(faltaDelHuesped(g({}), false), null);
  assert.equal(faltaDelHuesped(g({ name: '  ', doc: '001' }), true).campo, 'name');
  assert.equal(faltaDelHuesped(g({ name: 'Ana', doc: ' ' }), true).campo, 'doc');
  assert.equal(faltaDelHuesped(g({ name: 'Ana', doc: '001' }), true), null);
  // La base bota el acompañante sin nombre: con su documento escrito, se avisa.
  const con = (c) => g({ name: 'Ana', doc: '001', companions: [c] });
  assert.equal(faltaDelHuesped(con({ name: '', doc: '402' }), false).campo, 'companions');
  assert.equal(faltaDelHuesped(con({ name: '', doc: '' }), false), null);
  assert.equal(faltaDelHuesped(con({ name: 'Luis' }), true), null);
});

test('las noches escritas: un entero de 1 a 365, y «1.5» no es 15', () => {
  assert.deepEqual(['1', '15', ' 3 ', '365'].map(nochesDe), [1, 15, 3, 365]);
  for (const mal of ['', ' ', '0', '366', '400', '1.5', '1,5', '-2', '1e2', 'dos']) assert.equal(nochesDe(mal), null, mal);
});

// Una entrada sin respuesta pudo quedar hecha; una que la base rechazó, no.
test('un fallo sin respuesta de la base se distingue de un rechazo', () => {
  assert.equal(sinRespuesta({ code: '' }, 0), true); // se cayó la red, o la cortó el límite
  assert.equal(sinRespuesta({ code: '20' }, 0), true); // el código es del navegador, no de la base
  assert.equal(sinRespuesta({}, 502), true); // contestó un intermediario
  assert.equal(sinRespuesta({}, 504), true);
  assert.equal(sinRespuesta({}, 200), true); // llegó otra cosa: la página de entrada de un wifi
  assert.equal(sinRespuesta({ code: 'P0001' }, 400), false); // «La habitación 101 está ocupada.»
  assert.equal(sinRespuesta({ code: '57014' }, 500), false); // la base la canceló: no quedó nada
  assert.equal(sinRespuesta({ code: 'PGRST003' }, 504), false);
  assert.equal(sinRespuesta({}, 401), false); // no llegó a la base
});

// Dos que apartan la misma habitación en el mismo instante: la base cancela uno entero («deadlock
// detected»), sin guardarle nada. Al repetirlo sale el mensaje de siempre, o entra si ya quedó libre.
test('lo que la base canceló por chocar con otro se repite una sola vez', async () => {
  const con = (...respuestas) => {
    let veces = 0;
    return { pedir: async () => respuestas[veces++], veces: () => veces };
  };
  const choque = { data: null, error: { code: '40P01', message: 'deadlock detected' } };
  const apartada = { data: null, error: { code: 'P0001', message: 'La habitación 101 ya está apartada en esas horas.' } };
  const bien = { data: 'R-20', error: null };

  const chocada = con(choque, apartada);
  assert.equal(await repetirSiChoca(chocada.pedir), apartada);
  assert.equal(chocada.veces(), 2);

  const terca = con(choque, choque, bien); // no se queda dando vueltas
  assert.equal(await repetirSiChoca(terca.pedir), choque);
  assert.equal(terca.veces(), 2);

  // Lo demás no se repite: una entrada sin respuesta pudo quedar hecha.
  for (const r of [bien, apartada, { data: null, error: { code: '', message: 'Failed to fetch' } }, { data: null, error: { code: '57014', message: 'x' } }]) {
    const una = con(r, bien);
    assert.equal(await repetirSiChoca(una.pedir), r);
    assert.equal(una.veces(), 1);
  }
});

test('la cédula del huésped se agrupa como cédula desde el primer dígito', () => {
  assert.equal(formatCedula('001'), '001');
  assert.equal(formatCedula('001123456'), '001-123456'); // y no como un RNC a medio escribir
  assert.equal(formatCedula('001-1234567-8 99'), '001-1234567-8');
});

test('cuándo, en palabras y en la hora de RD', () => {
  const ahora = rd('2026-12-16T23:30'); // en UTC ya es el 17
  assert.equal(cuando(rd('2026-12-16T18:10'), ahora), 'hoy a las 6:10 p. m.');
  assert.equal(cuando(rd('2026-12-17T13:00'), ahora), 'mañana a la 1:00 p. m.');
  assert.equal(cuando(rd('2026-12-15T11:05'), ahora), 'ayer a las 11:05 a. m.');
  assert.equal(cuando(rd('2026-12-18T13:00'), ahora), 'el vie 18 de dic. a la 1:00 p. m.');
  assert.equal(cuando(rd('2027-01-02T00:00'), ahora), 'el sáb 2 de ene. a las 12:00 a. m.');
});

test('líneas del cobro: la habitación con su precio fijo, el producto como en el POS', () => {
  const articulo = (id, o) => ({ id, name: id, price: 0, cost: 0, itbis: true, stock: 0, unit: 'und', ...o });
  const productos = new Map([
    ['p-noche', articulo('p-noche', { name: 'Sencilla · Noche', price: 1800, tracksStock: false })],
    ['p-agua', articulo('p-agua', { name: 'Agua', price: 50, itbis: false, stock: 3, tracksStock: true })],
  ]);
  const pendiente = (chargeId, kind, productId, name, quantity, unitPrice) =>
    ({ chargeId, kind, productId, name, quantity, unitPrice, itbis: true });
  const [noche, extra, resto, agua, aguaVieja] = lineasDelCobro([
    pendiente('c1', 'lodging', 'p-noche', 'Habitación 101 · Noche (30 de dic. al 1 de ene.)', 2, 1800),
    pendiente('c2', 'extra', 'p-noche', 'Habitación 101 · salida tarde', 3, 300),
    pendiente('c3', 'lodging', 'p-noche', 'Habitación 101 · Noche (1 al 2 de ene.), resto', 1, 1000),
    pendiente('c4', 'product', 'p-agua', 'Agua', 2, 50),
    pendiente('c5', 'product', 'p-agua', 'Agua', 1, 45), // entró a la cuenta cuando valía 45
  ], productos);

  // El precio va explícito aunque sea el del artículo: así el descuento del cliente no lo toca.
  assert.equal(noche.customPrice, 1800);
  assert.equal(noche.precioFijo, true);
  assert.equal(noche.quantity, 2);
  assert.equal(noche.hotelChargeId, 'c1');
  assert.equal(noche.product.id, 'p-noche');
  assert.equal(noche.product.name, 'Habitación 101 · Noche (30 de dic. al 1 de ene.)');
  // El precio de lista de la línea es el suyo: ni descuento falso ni precio tachado.
  assert.deepEqual([extra.product.price, extra.customPrice, extra.precioFijo], [300, 300, true]);
  assert.deepEqual([resto.product.price, resto.customPrice, resto.quantity], [1000, 1000, 1]);

  assert.equal('customPrice' in agua, false);
  assert.equal('precioFijo' in agua, false);
  assert.deepEqual([agua.product, agua.quantity, agua.hotelChargeId], [productos.get('p-agua'), 2, 'c4']);
  assert.deepEqual([aguaVieja.customPrice, aguaVieja.product.price], [45, 50]);
  assert.equal('precioFijo' in aguaVieja, false);

  const ids = [noche, extra, resto, agua, aguaVieja].map((i) => i.cartItemId);
  assert.equal(new Set(ids).size, 5);

  // El depósito de una reserva, a 1,800 aunque la tarifa hoy valga otra cosa: precio fijo también.
  const [deposito] = lineasDelCobro(
    [pendiente('c6', 'deposit', 'p-noche', 'Reserva R-28 · depósito, Doble', 1, 1800)],
    new Map([['p-noche', articulo('p-noche', { name: 'Doble · Noche', price: 2500, tracksStock: false })]]),
  );
  assert.deepEqual([deposito.precioFijo, deposito.customPrice, deposito.product.price, deposito.quantity], [true, 1800, 1800, 1]);
  assert.deepEqual([deposito.product.name, deposito.hotelChargeId], ['Reserva R-28 · depósito, Doble', 'c6']);
});

test('líneas del cobro: cada una con el 10 % de su línea pendiente; sin el dato, sin la clave', () => {
  const productos = new Map([['p1', { id: 'p1', name: 'Noche', price: 800, itbis: true }]]);
  const items = lineasDelCobro([
    linea({ chargeId: 'c1', propina: 'aparte' }),
    linea({ chargeId: 'c2', kind: 'deposit', propina: 'incluida' }),
    linea({ chargeId: 'c3', kind: 'product', propina: 'no' }),
    linea({ chargeId: 'c4' }), // una base sin la columna todavía
    linea({ chargeId: 'c5', kind: 'product' }),
  ], productos);
  assert.deepEqual(items.map((i) => i.propina), ['aparte', 'incluida', 'no', undefined, undefined]);
  assert.deepEqual(items.map((i) => 'propina' in i), [true, true, true, false, false]);
});

test('«+ ITBIS» y «+ 10 %»: solo lo que de verdad se le suma al precio', () => {
  // [ITBIS incluido, gravado, 10 %, lo que se dice]
  for (const [incluido, gravado, propina, texto] of [
    [false, true, 'no', ' + ITBIS'], [false, true, 'aparte', ' + ITBIS + 10 %'],
    [false, false, 'no', ''], [false, false, 'aparte', ' + 10 %'],
    [true, true, 'no', ''], [true, true, 'aparte', ' + 10 %'],
    [true, false, 'no', ''], [true, false, 'aparte', ' + 10 %'],
  ]) assert.equal(masImpuestos(incluido, gravado, propina), texto, `${incluido} ${gravado} ${propina}`);
  // «Ya va en el precio» no agrega nada.
  assert.equal(masImpuestos(false, true, 'incluida'), ' + ITBIS');
  assert.equal(masImpuestos(true, true, 'incluida'), '');
  // Sin saber cómo son los precios de la sucursal, no se dice nada.
  assert.equal(masImpuestos(undefined, true, 'aparte'), '');
  assert.equal(masImpuestos(undefined, true, 'no'), '');
  // Sin el artículo de la tarifa a mano, el 10 % se dice igual: no depende de él.
  assert.equal(masImpuestos(false, undefined, 'no'), '');
  assert.equal(masImpuestos(false, undefined, 'aparte'), ' + 10 %');
});

test('el 10 % de la habitación según el ajuste', () => {
  assert.equal(propinaDeHotel({ tipMode: 'none' }), 'no');
  assert.equal(propinaDeHotel({ tipMode: 'aparte' }), 'aparte');
  assert.equal(propinaDeHotel({ tipMode: 'incluida' }), 'incluida');
});

test('lo que se suma, en palabras: el ITBIS, el 10 % de ley o los dos', () => {
  assert.equal(loQueSeSuma(' + ITBIS'), 'el ITBIS');
  assert.equal(loQueSeSuma(' + 10 %'), 'el 10 % de ley');
  assert.equal(loQueSeSuma(' + ITBIS + 10 %'), 'el ITBIS y el 10 % de ley');
  // Dos montos con distinto ITBIS y el mismo 10 %: se nombra lo de cualquiera de los dos.
  assert.equal(loQueSeSuma(' + 10 %' + ' + ITBIS + 10 %'), 'el ITBIS y el 10 % de ley');
  // «Los montos van sin…»: sin el 10 %, como se decía antes.
  assert.equal(sinQue(' + ITBIS'), 'ITBIS');
  assert.equal(sinQue(' + 10 %'), 'el 10 % de ley');
  assert.equal(sinQue(' + ITBIS + 10 %'), 'el ITBIS y el 10 % de ley');
});

test('depósito y cambiar precio: con los dos impuestos, en plural y con «del» en cada uno', () => {
  assert.equal(alCobrarSeSuma(' + ITBIS'), 'Al cobrarlo se le suma el ITBIS.');
  assert.equal(alCobrarSeSuma(' + 10 %'), 'Al cobrarlo se le suma el 10 % de ley.');
  assert.equal(alCobrarSeSuma(' + ITBIS + 10 %'), 'Al cobrarlo se le suman el ITBIS y el 10 % de ley.');
  assert.equal(antesDe(' + ITBIS'), 'antes del ITBIS');
  assert.equal(antesDe(' + 10 %'), 'antes del 10 % de ley');
  assert.equal(antesDe(' + ITBIS + 10 %'), 'antes del ITBIS y del 10 % de ley');
});

test('lo cobrado por una venta: ITBIS y 10 % aparte, en todas sus líneas, en ninguna o en unas', () => {
  const l = (itbis, propina) => ({ itbis, propina });
  assert.deepEqual(impuestosDeLasLineas([l(true, 'aparte'), l(true, 'aparte')], 360), { conItbis: true, propinaAparte: true });
  assert.deepEqual(impuestosDeLasLineas([l(true, null), l(true, 'incluida')], 360), { conItbis: true, propinaAparte: false });
  assert.deepEqual(impuestosDeLasLineas([l(true, 'aparte'), l(false, 'no')], 180), { conItbis: null, propinaAparte: null });
  assert.deepEqual(impuestosDeLasLineas([l(false, null)], 0), { conItbis: false, propinaAparte: false });
  // Una venta sin ITBIS (régimen especial): la línea gravada no lo pagó.
  assert.deepEqual(impuestosDeLasLineas([l(true, 'aparte')], 0), { conItbis: false, propinaAparte: true });
});

test('pagado de más: qué impuestos lleva la línea, y lo que no se sabe se dice sin inventarlo', () => {
  const v = (conItbis, propinaAparte = false) => ({ conItbis, propinaAparte });
  // [con ITBIS, con 10 % aparte, lo que falta por decir]
  const de = (ventas, incluido = false) => {
    const { linea, falta } = lineaDePagadoDeMas(1000, ventas, incluido);
    assert.equal(linea.bruto, 1000);
    return [linea.itbis, linea.propina === 'aparte', falta];
  };
  // Sin 10 %, lo de siempre: la línea no lleva la clave.
  assert.equal('propina' in lineaDePagadoDeMas(1000, [v(true)], false).linea, false);
  assert.deepEqual(de([]), [false, false, '']);
  assert.deepEqual(de([v(false)]), [false, false, '']);
  assert.deepEqual(de([v(true), v(true)]), [true, false, '']);
  assert.deepEqual(de([v(true), v(false)]), [false, false, ' más su ITBIS']);
  assert.deepEqual(de([v(null)]), [false, false, ' más su ITBIS']);
  assert.equal(de([v(true), v(false)], true)[2], '');
  // Sumado aparte en todas, el monto lo lleva.
  assert.deepEqual(de([v(true, true)]), [true, true, '']);
  assert.deepEqual(de([v(false, true)]), [false, true, '']);
  assert.deepEqual(de([v(true, true), v(false, true)]), [false, true, ' más su ITBIS']);
  // Unas sí y otras no.
  assert.deepEqual(de([v(true, true), v(true, false)]), [true, false, ' más su 10 %']);
  assert.deepEqual(de([v(true, null)]), [true, false, ' más su 10 %']);
  assert.deepEqual(de([v(true, true), v(false, false)]), [false, false, ' más su ITBIS y su 10 %']);
  // Con ITBIS incluido el 10 % va sobre el precio sin él: hace falta saber si lo llevaba.
  assert.deepEqual(de([v(true, true)], true), [true, true, '']);
  assert.deepEqual(de([v(false, true)], true), [false, true, '']);
  assert.deepEqual(de([v(true, true), v(false, true)], true), [false, false, ' más su 10 %']);
  assert.deepEqual(de([v(true, true), v(true, false)], true), [true, false, ' más su 10 %']);
});

test('pagado de más: el monto de 1,000, con y sin el 10 % aparte', () => {
  const monto = (propinaAparte, itbisIncluido) => {
    const { linea } = lineaDePagadoDeMas(1000, [{ conItbis: true, propinaAparte }], itbisIncluido);
    return totalesDeCobro([linea], { itbisIncluido }, false).total;
  };
  assert.equal(monto(true, false), 1280);
  assert.equal(monto(true, true), 1084.75);
  assert.equal(monto(false, false), 1180);
  assert.equal(monto(false, true), 1000);
});

// hotel_vincular_venta rechaza la venta de una estadía si `total + 0.01` es menor que la suma de
// sus líneas (cantidad × precio guardado). Aquí: el total del POS nunca cae en eso.
test('el total del cobro cubre siempre la suma de sus líneas', () => {
  const round2 = (n) => Math.round(n * 100) / 100; // como getEffectiveUnitPrice con descuento
  const modos = [[true, false], [false, false], [true, true], [false, true]]; // [ITBIS incluido, exenta]
  for (let lista = 1005; lista < 9000; lista += 37) {
    for (const descuento of [0, 7, 12.5, 33.33]) {
      for (let cantidad = 1; cantidad < 400; cantidad += 13) {
        const precio = round2((lista / 100) * (1 - descuento / 100));
        const lineas = [
          { bruto: 1333.33 * 3, itbis: true },
          { bruto: precio * (cantidad / 100), itbis: cantidad % 2 === 0 },
        ];
        // En diezmilésimas enteras, redondeado al centavo como `round` de la base.
        const suma = Math.floor((133333 * 3 * 100 + Math.round(precio * 100) * cantidad + 50) / 100);
        for (const [itbisIncluido, exenta] of modos) {
          const { total } = totalesDeCobro(lineas, { itbisIncluido }, exenta);
          assert.ok(Math.round(total * 100) + 1 >= suma, `${total} no cubre ${suma / 100}`);
        }
      }
    }
  }
});

// ── Los pedidos del Restaurante en la cuenta ─────────────────────────────────

const plato = (itemId, orderId, name, quantity, unitPrice, o = {}) =>
  ({ chargeId: null, itemId, orderId, kind: 'dish', productId: `p-${itemId}`, name, quantity, unitPrice, itbis: true, propina: 'aparte', ...o });
const delMenu = (id, price, o = {}) => [`p-${id}`, { id: `p-${id}`, name: `Del menú ${id}`, price, itbis: true, unit: 'und', tracksStock: true, stock: 0, ...o }];

test('líneas del cobro: un plato va como en el Restaurante, con su propio id', () => {
  const productos = new Map([delMenu('i1', 850), delMenu('i2', 350)]);
  const [chivo, jugo] = lineasDelCobro([
    plato('i1', 'o1', 'Plato del día (Moro, Chivo)', 1, 850),
    plato('i2', 'o1', 'Jugo', 2, 400), // se pidió a otro precio que el de lista
  ], productos);
  assert.equal(chivo.restaurantItemId, 'i1');
  assert.equal('hotelChargeId' in chivo, false);
  assert.equal(chivo.product.id, 'p-i1');
  assert.equal(chivo.product.name, 'Plato del día (Moro, Chivo)');
  // Al precio de lista va sin `customPrice`: así le llega el descuento del cliente.
  assert.equal('customPrice' in chivo, false);
  assert.equal('precioFijo' in chivo, false);
  assert.deepEqual([chivo.quantity, chivo.propina], [1, 'aparte']);
  assert.deepEqual([jugo.customPrice, jugo.product.price, jugo.quantity], [400, 350, 2]);
  // Sin existencias no tranca la salida, como lo de Hotel.
  assert.equal(chivo.sinTope, true);
  assert.deepEqual([chivo.cartItemId, jugo.cartItemId], ['item-i1', 'item-i2']);
});

test('líneas del cobro: platos y cargos juntos no repiten el id del renglón', () => {
  const productos = new Map([delMenu('i1', 100), delMenu('i2', 100), ['p1', { id: 'p1', name: 'Noche', price: 800, itbis: true }]]);
  const ids = lineasDelCobro([
    linea({ chargeId: 'c1' }), linea({ chargeId: 'c2' }),
    plato('i1', 'o1', 'A', 1, 100), plato('i2', 'o2', 'B', 1, 100),
  ], productos).map((i) => i.cartItemId);
  assert.equal(new Set(ids).size, 4);
  assert.ok(ids.every((id) => !id.includes('null') && !id.includes('undefined')), ids.join());
});

test('lo que se marca para cobrar: el cargo, o el pedido entero', () => {
  const pendientes = [linea({ chargeId: 'c1' }), plato('i1', 'o1', 'A', 1, 100), plato('i2', 'o1', 'B', 1, 100), plato('i3', 'o2', 'C', 1, 50)];
  assert.deepEqual(pendientes.map(idDeCobro), ['c1', 'o1', 'o1', 'o2']);
});

test('la cuenta del diseño suma 5,848.00', () => {
  const productos = new Map([
    ['p1', { id: 'p1', name: 'Noche', price: 1800, itbis: true }], delMenu('cena', 850), delMenu('desayuno', 400),
  ]);
  const items = lineasDelCobro([
    linea({ quantity: 2, unitPrice: 1800, propina: 'no' }),
    plato('cena', 'o1', 'Cena del lunes', 1, 850), plato('desayuno', 'o2', 'Desayuno del martes', 1, 400),
  ], productos);
  // Como `lineaDeTotales` del carrito, con un cliente sin descuento.
  const lineas = items.map((i) => ({ bruto: (i.customPrice ?? i.product.price) * i.quantity, itbis: i.product.itbis, propina: i.propina }));
  const t = totalesDeCobro(lineas, { itbisIncluido: false }, false);
  assert.deepEqual([t.subtotal, t.propinaLegal, t.itbisAmount, t.total], [4850, 125, 873, 5848]);
});

test('un pedido de la cuenta: lo que vale, lo que falta y cómo está', () => {
  const item = (quantity, unitPrice, o = {}) => ({ name: 'x', quantity, unitPrice, paid: 0, void: false, ...o });
  const de = (status, items, pendientes = []) => resumenDePedido({ id: 'o1', number: 12, at: null, status, items }, pendientes);
  assert.deepEqual(de('room_charged', [item(1, 850), item(1, 90, { void: true })], [plato('i1', 'o1', 'A', 1, 850), plato('i9', 'o2', 'B', 1, 7)]),
    { valor: 850, falta: 850, estado: 'por-cobrar' });
  // `paid` es la cantidad ya pagada: falta lo que diga la base.
  assert.deepEqual(de('room_charged', [item(3, 100, { paid: 1 })], [plato('i1', 'o1', 'A', 2, 100)]), { valor: 300, falta: 200, estado: 'por-cobrar' });
  assert.deepEqual(de('paid', [item(1, 850, { paid: 1 })]), { valor: 850, falta: 0, estado: 'pagado' });
  assert.equal(de('paid', [item(1, 850, { void: true })]).estado, 'devuelto');
  assert.equal(de('room_charged', [item(1, 850, { void: true })]).estado, 'anulado');
  assert.equal(de('room_charged', [item(1, 0)]).estado, 'sin-costo');
  assert.deepEqual(de('room_charged', []), { valor: 0, falta: 0, estado: 'sin-costo' });
});

test('cuándo se cargó el pedido, en la hora de RD', () => {
  assert.equal(momentoDelPedido('2026-12-24T00:15:00+00:00'), '23 de diciembre, 8:15 p. m.');
  assert.equal(momentoDelPedido('2027-01-01T13:05:00+00:00'), '1 de enero, 9:05 a. m.');
  assert.equal(momentoDelPedido(null), '');
});

test('el aviso de los pedidos abiertos para la habitación', () => {
  assert.equal(avisoDePedidosAbiertos([]), null);
  assert.equal(avisoDePedidosAbiertos([{ id: 'a', number: 12 }]), 'El Restaurante tiene abierto el pedido #12 para esta habitación.');
  assert.equal(avisoDePedidosAbiertos([{ number: 12 }, { number: 13 }]), 'El Restaurante tiene abiertos los pedidos #12 y #13 para esta habitación.');
  assert.equal(avisoDePedidosAbiertos([{ number: 1 }, { number: 2 }, { number: 3 }]), 'El Restaurante tiene abiertos los pedidos #1, #2 y #3 para esta habitación.');
});

test('el 10 % incluido sin ITBIS: se dice dónde se corrige', () => {
  const hab = { propina: 'incluida', hotelChargeId: 'c1' };
  const comida = { propina: 'incluida', restaurantItemId: 'i1' };
  assert.equal(dondeSeCorrigeElDiez([hab, { propina: 'no' }]), 'Configuración de Hotel');
  assert.equal(dondeSeCorrigeElDiez([comida, { propina: 'aparte', hotelChargeId: 'c1' }]), 'Configuración del restaurante');
  assert.equal(dondeSeCorrigeElDiez([hab, comida]), 'Configuración de Hotel y en Configuración del restaurante');
  // Un pedido del Restaurante cobrado allá: el 10 % es del carrito, no de sus líneas.
  assert.equal(dondeSeCorrigeElDiez([{ restaurantItemId: 'i1' }]), 'Configuración del restaurante');
});

test('«No acepta cargos»: se lee de la estadía y solo se ofrece en casa, con Restaurante y permiso de editar', () => {
  assert.equal(rowToHotelStay({ accepts_charges: false }).acceptsCharges, false);
  assert.equal(rowToHotelStay({ accepts_charges: true }).acceptsCharges, true);
  assert.equal(rowToHotelStay({}).acceptsCharges, true); // una base sin la columna todavía
  const hay = (stay, puede) => accionesDeEstadia(stay, laCuenta([cargo()], [linea()]), puede).has('cargos');
  assert.equal(hay(estadia({}), { ...TODO, restaurante: true }), true);
  assert.equal(hay(estadia({}), TODO), false);
  assert.equal(hay(estadia({}), { ...TODO, editar: false, restaurante: true }), false);
  assert.equal(hay(estadia({ status: 'checked_out' }), { ...TODO, restaurante: true }), false);
});

// ── La estadía ───────────────────────────────────────────────────────────────
const cargo = (o) => ({ id: 'c1', kind: 'lodging', name: 'Habitación', quantity: 1, unitPrice: 800, value: 800, billed: 0, status: 'active', ...o });
const linea = (o) => ({ chargeId: 'c1', kind: 'lodging', productId: 'p1', name: 'Habitación', quantity: 1, unitPrice: 800, itbis: true, ...o });
const laCuenta = (charges, pending = [], o = {}) => ({
  charges, pending, pendingTotal: pending.reduce((s, l) => s + l.quantity * l.unitPrice, 0), overpaid: 0, overdueMinutes: 0, ...o,
});
const TODO = { editar: true, cobrar: true, bajar: true };

test('acciones: en casa, según el rol', () => {
  const debe = laCuenta([cargo()], [linea()]);
  const de = (puede, stay = estadia({}), cuenta = debe) => [...accionesDeEstadia(stay, cuenta, puede)].sort();
  const deRecepcion = ['habitacion', 'huesped', 'producto', 'salida', 'tarifa', 'tiempo'];
  assert.deepEqual(de({ editar: false, cobrar: false, bajar: false }), []); // quien solo ve, ve
  assert.deepEqual(de({ editar: true, cobrar: false, bajar: false }), deRecepcion);
  assert.deepEqual(de({ editar: true, cobrar: true, bajar: false }), ['cobrar', ...deRecepcion].sort());
  // Anular y cerrar piden solo `hotel-void`; lo demás que baja la cuenta, también editar.
  assert.deepEqual(de({ editar: false, cobrar: false, bajar: true }), ['anular', 'sin-pagar']);
  assert.deepEqual(de(TODO), ['anular', 'cobrar', ...deRecepcion, 'precio', 'quitar-producto', 'sin-pagar'].sort());
});

test('acciones: quitar noches, perdonar y cobrar, solo si hay qué', () => {
  const con = (charges, pending, stay = nocheStay({})) => accionesDeEstadia(stay, laCuenta(charges, pending), TODO);
  const noches = cargo({ quantity: 2, unitPrice: 1800, value: 3600 });
  assert.equal(con([noches]).has('quitar-noches'), true);
  assert.equal(con([cargo({ quantity: 1 })]).has('quitar-noches'), false); // tiene que quedar una
  assert.equal(con([cargo({ quantity: 1 }), cargo({ id: 'c2', quantity: 1 })]).has('quitar-noches'), true); // dos precios
  assert.equal(con([cargo({ quantity: 1 }), cargo({ id: 'c2', quantity: 5, status: 'void', value: 0 })]).has('quitar-noches'), false);
  assert.equal(con([cargo({ quantity: 3 })], [], estadia({})).has('quitar-noches'), false); // por horas no hay noches
  const extra = (o) => cargo({ id: 'x', kind: 'extra', quantity: 2, unitPrice: 200, value: 400, ...o });
  assert.equal(con([noches, extra()]).has('perdonar'), true);
  assert.equal(con([noches, extra({ billed: 400 })]).has('perdonar'), false);
  assert.equal(con([noches, extra({ status: 'waived', value: 0 })]).has('perdonar'), false);
  // Se cobró y se devolvió todo: la venta sigue ahí y la base dice «No hay tiempo extra por perdonar».
  assert.equal(con([noches, extra({ value: 0 })]).has('perdonar'), false);
  assert.equal(con([noches, extra({ value: 200 })]).has('perdonar'), true); // la devolución de otro cargo le quitó una parte
  assert.equal(con([noches], []).has('cobrar'), false);
  assert.equal(con([noches], []).has('sin-pagar'), false); // sin deuda se usa «Dar salida»
  assert.equal(con([noches], []).has('salida'), true);
});

test('acciones: la que ya salió solo tiene algo si quedó por cobrar', () => {
  const de = (o, pending = []) => [...accionesDeEstadia(estadia(o), laCuenta([cargo()], pending), TODO)].sort();
  assert.deepEqual(de({ status: 'checked_out', unpaidAmount: null }), []);
  const porCobrar = ['anular', 'cobrar', 'huesped', 'sin-pagar'];
  assert.deepEqual(de({ status: 'checked_out', unpaidAmount: null }, [linea()]), porCobrar); // le anularon la venta
  // Cerrada sin pagar: no sale por cobrar, pero si el huésped vuelve a pagar, se cobra.
  assert.deepEqual(de({ status: 'checked_out', unpaidAmount: 800 }, [linea()]), ['cobrar']);
  assert.deepEqual(de({ status: 'checked_out', unpaidAmount: 500 }, [linea()]), porCobrar); // y después le anularon otra venta
  assert.deepEqual(de({ status: 'void', unpaidAmount: null }, [linea()]), []);
});

test('cobrar una cerrada sin pagar: lo pide el permiso y que quede algo', () => {
  const cerrada = estadia({ status: 'checked_out', unpaidAmount: 800 });
  const debe = laCuenta([cargo()], [linea()]);
  assert.equal(seCobra(cerrada, debe), true);
  assert.equal(quedaPorCobrar(cerrada, debe), false); // los textos y las listas siguen diciendo «sin pagar»
  assert.equal(seCobra(cerrada, laCuenta([cargo({ billed: 800 })], [])), false); // ya lo pagó todo
  assert.equal(seCobra(estadia({ status: 'void', unpaidAmount: 800 }), debe), false);
  assert.deepEqual([...accionesDeEstadia(cerrada, debe, { editar: true, cobrar: false, bajar: true })], []);
  // Pagó una parte: lo que falta sigue siendo menos de lo perdido, y se puede cobrar el resto.
  assert.equal(seCobra(estadia({ status: 'checked_out', unpaidAmount: 800 }), laCuenta([cargo()], [linea({ unitPrice: 300 })])), true);
});

test('lo que falta, lo devuelto y lo cubierto de un cargo', () => {
  const de = (c, l) => restoDeCargo(cargo(c), l ? [linea(l)] : []);
  assert.deepEqual(de({}, {}), { falta: 800, devuelto: 0, cubierto: 0 });
  assert.deepEqual(de({ billed: 800 }), { falta: 0, devuelto: 0, cubierto: 0 });
  // Se devolvieron 300 de una noche ya cobrada.
  assert.deepEqual(de({ value: 500, billed: 500 }), { falta: 0, devuelto: 300, cubierto: 0 });
  // Pagó 4 horas (800) y se cambió a noche (1,800): faltan 1,000.
  assert.deepEqual(de({ unitPrice: 1800, value: 1800 }, { unitPrice: 1000, name: 'resto' }), { falta: 1000, devuelto: 0, cubierto: 800 });
  // Quitado y con algo cobrado: ni falta ni se devolvió.
  assert.deepEqual(de({ value: 0, billed: 800, status: 'void' }), { falta: 0, devuelto: 0, cubierto: 0 });
  assert.deepEqual(de({ unitPrice: 0, value: 0 }, { unitPrice: 0 }), { falta: 0, devuelto: 0, cubierto: 0 });
  // El depósito vale cero en la cuenta: eso no es que se devolvió. Devuelto es lo que ya no está cobrado.
  const deposito = { kind: 'deposit', unitPrice: 1800, value: 0 };
  assert.deepEqual(de({ ...deposito, billed: 1800 }), { falta: 0, devuelto: 0, cubierto: 0 });
  assert.deepEqual(de({ ...deposito, billed: 900 }), { falta: 0, devuelto: 900, cubierto: 0 });
  // Los centavos no dejan restos de flotante.
  assert.deepEqual(de({ quantity: 3, unitPrice: 33.1, value: 99.3, billed: 66.2 }, { quantity: 1, unitPrice: 33.1 }), { falta: 33.1, devuelto: 0, cubierto: 0 });
});

test('noches de la cuenta: las activas de todos los precios', () => {
  assert.equal(nochesDeLaCuenta(laCuenta([
    cargo({ quantity: 2 }), cargo({ quantity: 1, unitPrice: 1500 }), cargo({ quantity: 4, status: 'void' }), cargo({ kind: 'extra', quantity: 3 }),
  ])), 3);
});

test('«Se pasó de la hora»: solo cuando nadie lo está sumando', () => {
  const ajustes = { graceMinutes: 15 };
  const de = (o, min) => avisoDePasada(estadia(o), min, ajustes);
  assert.equal(de({}, 120), null); // la base ya lo suma
  assert.equal(de({ chargesOvertime: false }, 15), null); // dentro de la gracia
  assert.deepEqual(de({ chargesOvertime: false }, 16), { cubre: 1, seAgrega: true });
  assert.deepEqual(de({ chargesOvertime: false }, 60), { cubre: 1, seAgrega: true });
  assert.deepEqual(de({ chargesOvertime: false }, 121), { cubre: 3, seAgrega: true });
  // Encendido, pero la tarifa no tiene precio de hora extra: por horas hay que cambiar la tarifa.
  assert.deepEqual(de({ extraHourPrice: null }, 60), { cubre: 1, seAgrega: false });
  const noche = (o, min) => avisoDePasada(nocheStay(o), min, ajustes);
  assert.deepEqual(noche({ extraHourPrice: null }, 1441), { cubre: 2, seAgrega: true });
  assert.equal(de({ chargesOvertime: false, status: 'checked_out' }, 120), null);
  assert.deepEqual([tiempoPasado(120), tiempoPasado(1439), tiempoPasado(1440), tiempoPasado(4000)], ['2:00', '23:59', '1 día', '2 días']);
});

test('la hora de la estadía la pone la base, aunque el reloj del equipo esté mal', () => {
  const salida = rd('2026-12-15T18:00');
  const de = (pasados, ahora, desde = 0) => horaDeLaEstadia(estadia({ expectedOutAt: salida }), pasados, rd(ahora), desde);
  assert.deepEqual(de(22, '2026-12-15T17:00'), rd('2026-12-15T18:22')); // equipo atrasado
  assert.deepEqual(de(22, '2026-12-15T21:00', 60_000), rd('2026-12-15T18:23')); // adelantado, y un minuto después de leer
  assert.deepEqual(de(0, '2026-12-15T17:30'), rd('2026-12-15T17:30'));
  assert.deepEqual(de(0, '2026-12-15T21:00'), rd('2026-12-15T18:00')); // la base dice que no se ha pasado
  assert.deepEqual(de(0, '2026-12-15T21:00', 60_000), rd('2026-12-15T18:01'));
});

test('la hora de una estadía que ya no está en casa es la de ahora', () => {
  // De esa la base no cuenta minutos: la salida prevista no dice nada de qué día es hoy.
  const ahora = rd('2026-12-21T09:00');
  for (const status of ['checked_out', 'void']) {
    const s = estadia({ status, checkedInAt: rd('2026-12-10T08:40'), expectedOutAt: rd('2026-12-10T12:40') });
    const vista = horaDeLaEstadia(s, 0, ahora, 5_000);
    assert.deepEqual(vista, ahora, status);
    assert.equal(cuando(rd('2026-12-10T12:40'), vista), 'el jue 10 de dic. a las 12:40 p. m.', status);
  }
});

test('cambiar la tarifa: cuánto queda y si baja', () => {
  const sucursal = { checkoutTime: '13:00', nightCutoff: '06:00', graceMinutes: 15, overtimeHourly: true, overtimeNightly: false };
  const t4 = { id: 'r4', kind: 'hours', hours: 4, price: 800, extraHourPrice: 200, checkoutTime: null };
  const tn = { id: 'rn', kind: 'night', hours: null, price: 1800, extraHourPrice: 300, checkoutTime: null };
  const de = (tarifa, noches, charges, ahora, ajustes = sucursal) =>
    cuentaConTarifa({ stay: estadia({}), cuenta: laCuenta(charges), tarifa, noches, ajustes, ahora: rd(ahora), perdonadas: [], preciosDesde: fijo(tarifa) });
  // De 4 horas con 2 horas extra (1,200) a una noche de 1,800; el agua no cuenta.
  const horas = [cargo({}), cargo({ id: 'x', kind: 'extra', quantity: 2, unitPrice: 200, value: 400 }), cargo({ id: 'a', kind: 'product', value: 50, unitPrice: 50 })];
  assert.deepEqual(de(tn, 1, horas, '2026-12-15T19:30'), { salida: rd('2026-12-16T13:00'), antes: 1200, despues: 1800, extra: 0, baja: false });
  // De una noche a 4 horas, a las 5 horas de haber entrado: una hora extra que el reloj vuelve a sumar.
  assert.deepEqual(de(t4, null, [cargo({ unitPrice: 1800, value: 1800 })], '2026-12-15T19:00'),
    { salida: rd('2026-12-15T18:00'), antes: 1800, despues: 1000, extra: 200, baja: true });
  // Con el interruptor de esa forma apagado no suma nada.
  assert.equal(de(t4, null, [cargo({})], '2026-12-15T19:00', { ...sucursal, overtimeHourly: false }).despues, 800);
  assert.equal(de(t4, null, [cargo({})], '2026-12-15T17:00').baja, false); // igual no es bajar
  // Lo devuelto ya no vale: 1,800 con 600 devueltos son 1,200.
  assert.equal(de(tn, 1, [cargo({ unitPrice: 1800, value: 1200 })], '2026-12-15T19:00').baja, false);
  // Por noche con su hora de salida, y las noches de más corren la salida.
  const conExtra = de({ ...tn, checkoutTime: '08:00' }, 1, [cargo({})], '2026-12-17T09:00', { ...sucursal, overtimeNightly: true });
  assert.deepEqual(conExtra, { salida: rd('2026-12-17T08:00'), antes: 800, despues: 3900, extra: 2100, baja: false });
});

test('cambiar la tarifa: lo perdonado no se vuelve a cobrar, si es de esa misma salida', () => {
  // `_hotel_horas_contadas`: cuentan las horas perdonadas con `for_out_at` igual a la salida nueva.
  const sucursal = { checkoutTime: '13:00', nightCutoff: '06:00', graceMinutes: 15, overtimeHourly: true, overtimeNightly: true };
  const otra4 = { kind: 'hours', hours: 4, price: 700, extraHourPrice: 200, checkoutTime: null };
  const charges = [cargo({}), cargo({ id: 'x', kind: 'extra', quantity: 2, unitPrice: 200, value: 0, status: 'waived' })];
  const de = (perdonadas, ahora = '2026-12-15T19:30', tarifa = otra4, noches = null) =>
    cuentaConTarifa({ stay: estadia({}), cuenta: laCuenta(charges), tarifa, noches, ajustes: sucursal, ahora: rd(ahora), perdonadas, preciosDesde: fijo(tarifa) });
  const dos = [{ horas: 2, salida: rd('2026-12-15T18:00') }];
  // Entró a las 14:00, 2 horas perdonadas, y pasa a otra de 4 horas a 700: quedan 700.
  assert.deepEqual(de(dos), { salida: rd('2026-12-15T18:00'), antes: 800, despues: 700, extra: 0, baja: true });
  assert.equal(de([]).despues, 1100);
  assert.equal(de(dos, '2026-12-15T20:30').despues, 900); // ya va por la tercera hora: esa sí
  assert.equal(de(dos, '2026-12-15T19:30', { ...otra4, hours: 3 }).despues, 1300); // sale a las 17:00: son otras horas
  assert.equal(de([{ horas: 5, salida: rd('2026-12-15T18:00') }]).despues, 700); // nunca resta
  // Por noche: la salida que se compara es la corrida por las noches de más.
  const deNoche = { kind: 'night', hours: null, price: 1800, extraHourPrice: 300, checkoutTime: null };
  assert.deepEqual(de([{ horas: 1, salida: rd('2026-12-17T13:00') }], '2026-12-17T14:30', deNoche, 1),
    { salida: rd('2026-12-17T13:00'), antes: 800, despues: 3900, extra: 2100, baja: false });
});

test('agregar noches u horas: a qué hora sale', () => {
  const gracia = { graceMinutes: 15 };
  assert.deepEqual(salidaAlAgregar(nocheStay({}), 2, rd('2026-12-16T10:00'), gracia), rd('2026-12-20T13:00'));
  assert.deepEqual(salidaAlAgregar(estadia({}), 2, rd('2026-12-15T17:00'), gracia), rd('2026-12-15T20:00'));
  // Ya corrieron y se contaron 2 horas extra: las nuevas van detrás.
  assert.deepEqual(salidaAlAgregar(estadia({}), 1, rd('2026-12-15T19:20'), gracia), rd('2026-12-15T21:00'));
  assert.deepEqual(salidaAlAgregar(estadia({ chargesOvertime: false }), 1, rd('2026-12-15T19:20'), gracia), rd('2026-12-15T19:00'));
});

test('la cantidad de un producto, como la acepta la base', () => {
  for (const [texto, entera, conDecimales] of [
    ['1', 1, 1], ['12', 12, 12], ['2.5', null, 2.5], ['2.55', null, 2.55], ['2.555', null, null], ['0', null, null], ['', null, null],
    ['9999', 9999, 9999], ['10000', null, null], ['-1', null, null], ['1e3', null, null], [' 3 ', 3, 3], ['.5', null, 0.5], ['2,5', null, 2.5], ['.', null, null],
  ]) assert.deepEqual([cantidadDe(texto, false), cantidadDe(texto, true)], [entera, conDecimales], texto);
  assert.equal(enteroHasta('3', 2), null); // al quitar noches tiene que quedar una
  assert.equal(enteroHasta('2', 2), 2);
});

test('la huella cambia con lo que cambia la cuenta, y no con lo que la cobra', () => {
  const base = huellaDeEstadia(estadia({}), laCuenta([cargo()], [linea()]));
  const con = (s, c) => huellaDeEstadia(estadia(s), laCuenta(c ?? [cargo()]));
  assert.equal(con({}), base);
  assert.equal(con({}, [cargo({ billed: 800 })]), base); // otra caja cobró
  assert.equal(con({ guest: { name: 'Ana', companions: [] } }), base); // se guardó antes de cambiar la tarifa
  for (const s of [{ roomId: 'r2' }, { rateId: 'a2' }, { unitPrice: 700 }, { expectedOutAt: rd('2026-12-15T19:00') }, { status: 'void' }, { unpaidAmount: 800 }]) {
    assert.notEqual(con(s), base, JSON.stringify(s));
  }
  assert.notEqual(con({}, [cargo(), cargo({ id: 'c2' })]), base);
  assert.notEqual(con({}, [cargo({ quantity: 2 })]), base);
  assert.notEqual(con({}, [cargo({ status: 'waived' })]), base);
});

test('la bitácora en palabras', () => {
  const dinero = (n) => `$${n}`;
  const de = (action, details = {}, o = {}, conHuesped = true) => {
    const r = renglonDeBitacora({ action, details, amountBefore: 800, amountAfter: 800, ...o }, dinero, conHuesped);
    return [r.titulo, ...r.detalles];
  };
  assert.deepEqual(de('add_nights', { nights: 1 }), ['Agregó 1 noche']);
  assert.deepEqual(de('add_hours', { hours: 3 }), ['Agregó 3 horas']);
  assert.deepEqual(de('remove_nights', { from_rate: 'Noche', from_price: 1800, from_nights: 3, nights: 2 }), ['Quitó 2 noches', 'Tenía 3 noches']);
  assert.deepEqual(de('change_price', { from_price: 1800, from_nights: 2, to_price: 1500 }), ['Cambió el precio', '$1800 → $1500']);
  assert.deepEqual(de('change_rate', { from_rate: '4 horas', from_price: 800, from_hours: 4, from_extra_hours: 2, to_rate: 'Noche', to_price: 1800, to_nights: 1 }),
    ['Cambió la tarifa', '4 horas a $800, con 2 horas extra → Noche a $1800, 1 noche']);
  assert.deepEqual(de('change_rate', { from_rate: 'Noche', from_price: 1800, from_nights: 2, to_rate: '4 horas', to_price: 800, to_hours: 4 }),
    ['Cambió la tarifa', 'Noche a $1800, 2 noches → 4 horas a $800']);
  assert.deepEqual(de('change_room', { from_room: '101', to_room: '102' }), ['Cambió de habitación', '101 → 102']);
  assert.deepEqual(de('change_room', { from_room: '101', to_room: '201', from_rate: 'Noche', from_price: 1800, from_nights: 1, to_rate: 'Suite', to_price: 3000, to_nights: 2 }),
    ['Cambió de habitación', '101 → 201', 'Noche a $1800, 1 noche → Suite a $3000, 2 noches']);
  assert.deepEqual(de('remove_charge', { name: 'Agua', quantity: 2, unit_price: 50 }), ['Quitó 2 × Agua', 'A $50 cada uno']);
  assert.deepEqual(de('waive_extra', { hours: 1 }), ['Perdonó el tiempo extra', '1 hora']);
  assert.deepEqual(de('late_no_charge', { minutes: 135 }), ['Dio salida tarde sin cobrar', 'Se pasó 2:15']);
  assert.deepEqual(de('closed_unpaid', {}, { amountBefore: 1800, amountAfter: 800 }), ['Cerró sin pagar', 'Faltaron $1000']);
  assert.deepEqual(de('void_stay'), ['Anuló la estadía']);
  // Algo de una entrega que este navegador todavía no tiene.
  assert.deepEqual(de('move_booking', { x: 1 }), ['Hizo otro cambio en la estadía']);
});

test('la bitácora: con noches a distinto precio dice el menor y el mayor', () => {
  const dinero = (n) => `$${n}`;
  const de = (action, details) => renglonDeBitacora({ action, details, amountBefore: 4300, amountAfter: 4000 }, dinero, true).detalles;
  const antes = { from_rate: 'Noche', from_price: 1800, from_nights: 2, from_prices: [2500, 1800] };
  assert.deepEqual(de('change_price', { ...antes, to_price: 2000 }), ['varios precios ($1800 a $2500) → $2000']);
  assert.deepEqual(de('change_rate', { ...antes, to_rate: '4 horas', to_price: 800, to_hours: 4 }),
    ['Noche a varios precios ($1800 a $2500), 2 noches → 4 horas a $800']);
  assert.deepEqual(de('change_room', {
    from_room: '101', to_room: '201', from_rate: 'Noche', from_price: 1800, from_nights: 1,
    to_rate: 'Suite', to_price: 3000, to_nights: 2, to_prices: [3000, 3500],
  }), ['101 → 201', 'Noche a $1800, 1 noche → Suite a varios precios ($3000 a $3500), 2 noches']);
});

test('del formulario solo se toma lo que la persona cambió', () => {
  const antes = { name: 'Ana', docType: 'cedula', doc: '001', phone: '809', companions: [{ name: 'Luis' }] };
  assert.deepEqual(cambiosDelFormulario(antes, { ...antes, name: 'Ana María' }), { name: 'Ana María' });
  assert.deepEqual(cambiosDelFormulario(antes, { ...antes, phone: '' }), { phone: '' }); // borrarlo es cambiarlo
  assert.deepEqual(cambiosDelFormulario(antes, { ...antes, companions: [] }), { companions: [] });
  assert.deepEqual(cambiosDelFormulario(antes, { ...antes }), {});
  assert.deepEqual(cambiosDelFormulario({ companions: [] }, { companions: [], docType: 'cedula', doc: '1' }).doc, '1');
});

test('la bitácora: los datos del huésped, solo a quien los puede ver', () => {
  const e = { action: 'edit_guest', amountBefore: 800, amountAfter: 800, details: { from: {
    guest_name: 'Ana Pérez', guest_doc_type: 'passport', guest_doc: null, guest_phone: '809', customer_id: 'uuid-1',
    companions: [{ name: 'Luis', doc: '001' }, { name: 'Eva' }], notes: null, updated_at: 'x',
  } } };
  const visto = renglonDeBitacora(e, String, true);
  assert.equal(visto.titulo, 'Cambió los datos del huésped');
  assert.deepEqual(visto.detalles, [
    'Nombre: antes «Ana Pérez»', 'Tipo de documento: antes «Pasaporte»', 'Documento: antes vacío', 'Teléfono: antes «809»',
    'Acompañantes: antes «Luis (001), Eva»', 'A nombre de quién se factura', 'Notas: antes vacío',
  ]);
  assert.deepEqual(renglonDeBitacora(e, String, false), { titulo: 'Cambió los datos del huésped', detalles: [] });
  assert.deepEqual(renglonDeBitacora({ ...e, details: { from: { companions: [] } } }, String, true).detalles, ['Acompañantes: antes vacío']);
});

// ── Módulo, rubro y permisos ─────────────────────────────────────────────────
import { APP_MODULES, resolveEnabledModules, moduleForRoute } from '../../src/lib/modules.ts';
import { BUSINESS_TYPE_PRESETS, OPTIONAL_VERTICALS } from '../../src/lib/business-types.ts';
import {
  PERMISSION_RESOURCES, RESOURCE_MODULE, REPORT_ITEMS, DEFAULT_CASHIER_PERMISSIONS, actionsFor, reportSlugForRoute,
} from '../../src/lib/permissions.ts';

test('el módulo Hotel nace apagado y manda sus rutas', () => {
  assert.equal(APP_MODULES.find((m) => m.key === 'hotel')?.label, 'Hotel');
  assert.equal(resolveEnabledModules([]).has('hotel'), false);
  assert.equal(resolveEnabledModules([{ module_key: 'hotel', enabled: true }]).has('hotel'), true);
  assert.equal(moduleForRoute('/hotel'), 'hotel');
  assert.equal(moduleForRoute('/hotel/estadia'), 'hotel');
  assert.equal(moduleForRoute('/hotel/config'), 'hotel');
  assert.equal(moduleForRoute('/reports/hotel-anulaciones'), 'hotel'); // y no 'reports'
  assert.equal(moduleForRoute('/hoteles'), null);
});

test('el rubro Hotel enciende solo su módulo y siembra sus categorías', () => {
  const preset = BUSINESS_TYPE_PRESETS.hotel;
  assert.equal(preset.label, 'Hotel / Hospedaje');
  assert.deepEqual(preset.modules, ['hotel']);
  assert.deepEqual(preset.productCategories, ['Hospedaje', 'Bebidas']); // «Hospedaje» es donde la base pone las tarifas
  // Sin esto, escoger otro rubro no lo dejaría apagado.
  assert.ok(OPTIONAL_VERTICALS.includes('hotel'));
});

test('los permisos del Hotel: del módulo, con las acciones que pide la base', () => {
  const esperado = {
    hotel: ['view', 'create', 'edit'],
    'hotel-void': ['edit'],
    'hotel-housekeeping': ['view', 'edit'],
    'hotel-config': ['view', 'edit'],
  };
  for (const [recurso, acciones] of Object.entries(esperado)) {
    assert.ok(PERMISSION_RESOURCES.some((r) => r.key === recurso), recurso);
    assert.deepEqual(actionsFor(recurso), acciones, recurso);
    assert.equal(RESOURCE_MODULE[recurso], 'hotel', recurso);
    // Un cajero no trae nada del Hotel: en la base tampoco (hotel_tiene_permiso).
    assert.equal(DEFAULT_CASHIER_PERMISSIONS[recurso], undefined, recurso);
  }
});

test('el reporte de anulaciones sale en los roles solo con el módulo', () => {
  const reporte = REPORT_ITEMS.find((r) => r.slug === reportSlugForRoute('/reports/hotel-anulaciones'));
  assert.equal(reporte?.label, 'Anulaciones de Hotel');
  assert.equal(reporte?.module, 'hotel');
});

function sqlDelHotel() {
  const carpeta = new URL('../../supabase/migrations/', import.meta.url);
  return readdirSync(carpeta)
    // `hotel_acepta_cargos` nace con las cosas del Restaurante a la habitación.
    .filter((f) => /^202612\d+_(hotel_.*|restaurante_a_habitacion)\.sql$/.test(f))
    .map((f) => readFileSync(new URL(f, carpeta), 'utf8'))
    .join('\n');
}

// La pantalla decide con dos mensajes de la base: si cambian allá, tiene que romper aquí.
test('los mensajes de la base que la pantalla reconoce están en las migraciones', () => {
  const sql = sqlDelHotel();
  const funcion = (nombre) => {
    const desde = sql.indexOf(`create or replace function public.${nombre}(`);
    assert.ok(desde >= 0, nombre);
    return sql.slice(desde, sql.indexOf('$$;', desde));
  };
  assert.ok(funcion('_hotel_registrar').includes(`raise exception '${FALTA_MOTIVO}'`));
  assert.ok(funcion('hotel_cuenta').includes(`raise exception '${ESTADIA_NO_ENCONTRADA}'`));
});

// Las RPC se llaman con los nombres de la base. Esta prueba lee el texto de las dos partes (sin
// resolver `@/`) para que renombrar un argumento en un lado y no en el otro rompa aquí y no en
// la caja de recepción.
test('las RPC de hotel-api.ts llevan los mismos nombres y argumentos que las funciones de la base', () => {
  const sql = sqlDelHotel();
  const enLaBase = new Map();
  for (const m of sql.matchAll(/create (?:or replace )?function public\.(hotel_\w+)\(([^)]*)\)/g)) {
    const args = m[2].split(',').map((a) => a.trim().split(/\s+/)[0]).filter(Boolean);
    enLaBase.set(m[1], args.sort());
  }
  assert.ok(enLaBase.size >= 15, 'no se leyeron las funciones de las migraciones');

  const ts = readFileSync(new URL('../../src/lib/hotel-api.ts', import.meta.url), 'utf8');
  const llamadas = [...ts.matchAll(/llamar\(\s*'(hotel_\w+)',\s*\{/g)];
  assert.ok(llamadas.length >= 15, 'no se leyeron las llamadas de hotel-api.ts');
  for (const m of llamadas) {
    // El objeto de argumentos, sin lo que va dentro de sus llaves anidadas: quedan sus claves.
    let hondo = 1;
    let i = m.index + m[0].length;
    let superior = '';
    for (; hondo > 0 && i < ts.length; i++) {
      const c = ts[i];
      if (c === '{') hondo++;
      else if (c === '}') hondo--;
      else if (hondo === 1) superior += c;
    }
    const claves = [...superior.matchAll(/\b(p_\w+|p)\s*:/g)].map((k) => k[1]).sort();
    assert.ok(enLaBase.has(m[1]), `${m[1]}: la base no tiene esa función`);
    assert.deepEqual(claves, enLaBase.get(m[1]), `${m[1]}: los argumentos no coinciden con la base`);
  }
});

// Lecturas que se cruzan (lo que decide useLectura). Un banco de pruebas mínimo con la misma
// mecánica que el hook: pedir una lectura da un turno; después llega su acierto o su fallo.
function banco(claveInicial) {
  const b = { turnos: SIN_TURNOS, estado: ESTADO_INICIAL, clave: claveInicial };
  b.pedir = (clave = b.clave) => {
    b.clave = clave;
    const r = iniciarTurno(b.turnos);
    b.turnos = r.turnos;
    return { turno: r.turno, clave };
  };
  const aplicar = (r) => { b.turnos = r.turnos; b.estado = r.estado; };
  b.acierto = (l, datos) => aplicar(recibirAcierto(b.turnos, b.estado, l.turno, l.clave, b.clave, datos));
  b.fallo = (l, msg = 'falló') => aplicar(recibirFallo(b.turnos, b.estado, l.turno, l.clave, b.clave, msg));
  // Lo que ve la pantalla para la clave actual.
  b.ve = () => (b.estado.clave === b.clave ? { datos: b.estado.datos, error: b.estado.error } : { datos: null, error: null });
  return b;
}

test('lecturas cruzadas: 1 y luego 2', () => {
  const b = banco('A');
  const l1 = b.pedir(); const l2 = b.pedir();
  b.acierto(l1, 'uno'); assert.deepEqual(b.ve(), { datos: 'uno', error: null }); // la 1 sirve aunque la 2 siga en camino
  b.acierto(l2, 'dos'); assert.deepEqual(b.ve(), { datos: 'dos', error: null });
});

test('lecturas cruzadas: la 2 llega y la 1 tardía no la pisa', () => {
  const b = banco('A');
  const l1 = b.pedir(); const l2 = b.pedir();
  b.acierto(l2, 'dos'); b.acierto(l1, 'uno');
  assert.deepEqual(b.ve(), { datos: 'dos', error: null });
});

test('lecturas cruzadas: 2 bien, 1 tardía, 3 falla: quedan los datos de la 2 con el aviso', () => {
  const b = banco('A');
  const l1 = b.pedir(); const l2 = b.pedir();
  b.acierto(l2, 'dos'); b.acierto(l1, 'uno');
  const l3 = b.pedir(); b.fallo(l3, 'sin red');
  assert.deepEqual(b.ve(), { datos: 'dos', error: 'sin red' });
});

test('lecturas cruzadas: 1 en camino, la 2 falla y la 1 llega: datos de la 1 y el aviso sigue', () => {
  const b = banco('A');
  const l1 = b.pedir(); const l2 = b.pedir();
  b.fallo(l2, 'sin red'); assert.deepEqual(b.ve(), { datos: null, error: 'sin red' });
  b.acierto(l1, 'uno');
  assert.deepEqual(b.ve(), { datos: 'uno', error: 'sin red' });
  const l3 = b.pedir(); b.acierto(l3, 'tres'); // uno más nuevo que el fallo sí lo quita
  assert.deepEqual(b.ve(), { datos: 'tres', error: null });
});

test('lecturas cruzadas: un fallo que ya no es el último no avisa', () => {
  const b = banco('A');
  const l1 = b.pedir(); const l2 = b.pedir();
  b.fallo(l1); b.acierto(l2, 'dos');
  assert.deepEqual(b.ve(), { datos: 'dos', error: null });
});

test('lecturas cruzadas: A, B, A: la de B no tapa lo de A y un fallo de A no lo pierde', () => {
  const b = banco('A');
  const a1 = b.pedir(); b.acierto(a1, 'datos A');
  const lb = b.pedir('B'); const a2 = b.pedir('A');
  b.acierto(lb, 'datos B'); // llega primero, pero ya no es la sucursal actual
  assert.deepEqual(b.ve(), { datos: 'datos A', error: null });
  b.fallo(a2, 'sin red');
  assert.deepEqual(b.ve(), { datos: 'datos A', error: 'sin red' });
});

test('lecturas cruzadas: una A tardía después de pasar a B no se ve en B', () => {
  const b = banco('A');
  const a1 = b.pedir(); const lb = b.pedir('B');
  b.acierto(a1, 'datos A');
  assert.deepEqual(b.ve(), { datos: null, error: null });
  b.acierto(lb, 'datos B');
  assert.deepEqual(b.ve(), { datos: 'datos B', error: null });
});

test('lecturas cruzadas: la primera carga que llega bien no la descarta nadie', () => {
  const b = banco('A');
  const l1 = b.pedir(); b.acierto(l1, 'uno');
  assert.deepEqual(b.ve(), { datos: 'uno', error: null });
  // y si la primera carga de una clave falla, el aviso se ve con la clave vigente
  const c = banco('B'); c.fallo(c.pedir(), 'sin red');
  assert.deepEqual(c.ve(), { datos: null, error: 'sin red' });
});

// ── Reporte de anulaciones ───────────────────────────────────────────────────

test('resumen de anulaciones', () => {
  const r = resumenAnulaciones([
    { action: 'remove_nights', isReduction: true, before: 3600, after: 1800 },
    { action: 'void_stay', isReduction: true, before: 800, after: 0 },
    { action: 'closed_unpaid', isReduction: true, before: 1500, after: 1000 },
    { action: 'late_no_charge', isReduction: false, before: 900, after: 900 },
    { action: 'add_nights', isReduction: false, before: 900, after: 1800 }, // sube: no cuenta
  ]);
  assert.deepEqual(r, { anuladas: 1, rebajado: 1800, sinPagar: 500, tardeSinCobrar: 1 });
  assert.deepEqual(resumenAnulaciones([]), { anuladas: 0, rebajado: 0, sinPagar: 0, tardeSinCobrar: 0 });
});

test('resumen de anulaciones: lo sin pagar es lo que sigue perdido hoy, una vez por estadía', () => {
  const cierre = (stayId, before, after, extra) => ({ action: 'closed_unpaid', isReduction: true, before, after, stayId, ...extra });
  // Pagó después: lo perdido ya no lo es.
  assert.equal(resumenAnulaciones([cierre('a', 1500, 1000, { unpaidNow: null, stayStatus: 'checked_out' })]).sinPagar, 0);
  // Pagó una parte.
  assert.equal(resumenAnulaciones([cierre('a', 1500, 1000, { unpaidNow: 200, stayStatus: 'checked_out' })]).sinPagar, 200);
  // Sigue igual.
  assert.equal(resumenAnulaciones([cierre('a', 1500, 1000, { unpaidNow: 500, stayStatus: 'checked_out' })]).sinPagar, 500);
  // Cerrada dos veces por el mismo dinero (pagó, anularon la venta, la cerraron otra vez): una sola vez.
  const dos = [cierre('a', 1500, 1000, { unpaidNow: 500, stayStatus: 'checked_out' }),
    cierre('a', 1500, 1000, { unpaidNow: 500, stayStatus: 'checked_out' })];
  assert.equal(resumenAnulaciones(dos).sinPagar, 500);
  // Dos estadías distintas suman.
  assert.equal(resumenAnulaciones([...dos, cierre('b', 300, 100, { unpaidNow: 200, stayStatus: 'checked_out' })]).sinPagar, 700);
  // Anulada después de cerrarla sin pagar: `unpaid_amount` no se borra, pero ya no es dinero perdido.
  const anulada = resumenAnulaciones([cierre('a', 1500, 1000, { unpaidNow: 500, stayStatus: 'void' }),
    { action: 'void_stay', isReduction: true, before: 1000, after: 0, stayId: 'a', stayStatus: 'void', unpaidNow: 500 }]);
  assert.deepEqual(anulada, { anuladas: 1, rebajado: 0, sinPagar: 0, tardeSinCobrar: 0 });
  // Nunca más que lo que se registró en el período.
  assert.equal(resumenAnulaciones([cierre('a', 1500, 1000, { unpaidNow: 900, stayStatus: 'checked_out' })]).sinPagar, 500);
});

test('notas de lo cerrado sin pagar', () => {
  const d = (n) => `RD$${n}`;
  const f = (id, stayId, extra) => ({ id, action: 'closed_unpaid', isReduction: true, before: 1500, after: 1000, stayId, stayStatus: 'checked_out', ...extra });
  assert.equal(notasDeCierres([f('1', 'a', { unpaidNow: 500 })], d).get('1'), undefined);
  assert.equal(notasDeCierres([f('1', 'a', { unpaidNow: null })], d).get('1'), 'Se cobró después.');
  assert.equal(notasDeCierres([f('1', 'a', { unpaidNow: 200 })], d).get('1'), 'Se cobró una parte después: hoy faltan RD$200.');
  assert.equal(notasDeCierres([f('1', 'a', { unpaidNow: 500, stayStatus: 'void' })], d).get('1'), 'La estadía se anuló después.');
  // Sin datos de la estadía no hay nota.
  assert.equal(notasDeCierres([{ id: '1', action: 'closed_unpaid', isReduction: true, before: 5, after: 0 }], d).size, 0);
});

// C21 de la suite SQL: cada cierre anota solo lo que se sumó (50 y luego 3,600): son dineros distintos.
test('dos cierres: cada renglón es dinero distinto y la estadía dice lo que falta en total', () => {
  const d = (n) => `RD$${n}`;
  const c21 = (extra) => [
    { id: '1', action: 'closed_unpaid', isReduction: true, before: 3650, after: 3600, stayId: 'a', stayStatus: 'checked_out', ...extra },
    { id: '2', action: 'closed_unpaid', isReduction: true, before: 3600, after: 0, stayId: 'a', stayStatus: 'checked_out', ...extra },
  ];
  const dice = 'Se cerró sin pagar 2 veces. Hoy faltan RD$3650 en total.';
  assert.equal(resumenAnulaciones(c21({ unpaidNow: 3650 })).sinPagar, 3650);
  assert.equal(notasDeCierres(c21({ unpaidNow: 3650 }), d).get('1'), dice);
  assert.equal(notasDeCierres(c21({ unpaidNow: 3650 }), d).get('2'), dice);
  // Cobraron 3,600 después: quedan 50.
  assert.equal(resumenAnulaciones(c21({ unpaidNow: 50 })).sinPagar, 50);
  assert.equal(notasDeCierres(c21({ unpaidNow: 50 }), d).get('1'), 'Se cerró sin pagar 2 veces. Hoy faltan RD$50 en total.');
  // Pagado todo: nada perdido y ninguna frase de «una sola vez».
  assert.equal(resumenAnulaciones(c21({ unpaidNow: null })).sinPagar, 0);
  assert.equal(notasDeCierres(c21({ unpaidNow: null }), d).get('1'), 'Se cobró después.');
  // Anulada.
  assert.equal(resumenAnulaciones(c21({ unpaidNow: 3650, stayStatus: 'void' })).sinPagar, 0);
  assert.equal(notasDeCierres(c21({ unpaidNow: 3650, stayStatus: 'void' }), d).get('1'), 'La estadía se anuló después.');
  for (const n of [3650, 50, null]) assert.doesNotMatch(notasDeCierres(c21({ unpaidNow: n }), d).get('1'), /una sola vez/);
});

// C23: se cobró, se tomó el efectivo y se anuló la venta. `unpaid_amount` queda en null pero la cuenta vuelve a
// deber, y `hotel_saldos` la devuelve (`debeMas`). Cobrada otra vez, ya no: el aviso se apaga.
test('venta anulada después del cierre: se avisa mientras no se vuelva a cobrar', () => {
  const d = (n) => `RD$${n}`;
  const f = (id, extra) => ({ id, action: 'closed_unpaid', isReduction: true, before: 800, after: 0, stayId: 'a', stayStatus: 'checked_out', ...extra });
  const aviso = 'Se cobró después, pero se anuló una venta de esta estadía. Mira la estadía: puede estar por cobrar.';
  // Debe más de lo que dice.
  assert.equal(notasDeCierres([f('1', { unpaidNow: null, debeMas: true })], d).get('1'), aviso);
  // Se volvió a cobrar, o la anulada era de antes del cierre (ya está contada): se cobró.
  assert.equal(notasDeCierres([f('1', { unpaidNow: null, debeMas: false })], d).get('1'), 'Se cobró después.');
  assert.equal(notasDeCierres([f('1', { unpaidNow: null })], d).get('1'), 'Se cobró después.');
  // Con dos cierres la estadía es una sola: lo que diga ella vale para los dos renglones.
  const dos = (debeMas) => [f('1', { unpaidNow: null, debeMas }), f('2', { unpaidNow: null, debeMas })];
  assert.equal(notasDeCierres(dos(false), d).get('1'), 'Se cobró después.');
  assert.equal(notasDeCierres(dos(true), d).get('2'), aviso);
  // Cobrada solo una parte: lo que falta puede ser más que eso.
  assert.equal(notasDeCierres([f('1', { unpaidNow: 300, debeMas: true })], d).get('1'),
    'Se cobró una parte después, pero se anuló una venta de esta estadía: hoy faltan RD$300. Mira la estadía: puede estar por cobrar más.');
  assert.equal(notasDeCierres([f('1', { unpaidNow: 300, debeMas: false })], d).get('1'), 'Se cobró una parte después: hoy faltan RD$300.');
  // La tarjeta sigue diciendo `unpaid_amount`.
  assert.equal(resumenAnulaciones([f('1', { unpaidNow: null, debeMas: true })]).sinPagar, 0);
  // Qué estadías hay que revisar: solo las que deben más.
  assert.deepEqual([...estadiasPorRevisar([f('1', { unpaidNow: null, debeMas: true }), f('2', { stayId: 'b', unpaidNow: null, debeMas: false })], d)], ['a']);
  assert.equal(estadiasPorRevisar(dos(false), d).size, 0);
});

// Lo cobrado antes del cierre no está en `unpaid_amount`: si se anula después, la cuenta debe más de lo que él dice.
test('venta de antes del cierre, anulada después: se avisa aunque nada se cobrara luego', () => {
  const d = (n) => `RD$${n}`;
  const f = (id, extra) => ({ id, action: 'closed_unpaid', isReduction: true, before: 4400, after: 3600, stayId: 'a', stayStatus: 'checked_out', unpaidNow: 800, ...extra });
  const aviso = 'Después se anuló una venta de esta estadía. Mira la estadía: puede estar por cobrar más.';
  const una = [f('1', { debeMas: true })];
  assert.equal(notasDeCierres(una, d).get('1'), aviso);
  assert.deepEqual([...estadiasPorRevisar(una, d)], ['a']);
  // La tarjeta sigue diciendo `unpaid_amount`.
  assert.equal(resumenAnulaciones(una).sinPagar, 800);
  // Ya no debe más (se volvió a cobrar, o la anulada era de antes del cierre): sin nota.
  const cobrada = [f('1', { debeMas: false })];
  assert.equal(notasDeCierres(cobrada, d).get('1'), undefined);
  assert.equal(estadiasPorRevisar(cobrada, d).size, 0);
  // Con dos cierres, el aviso va después de lo que falta en total.
  const dos = (debeMas, unpaidNow) => [
    f('1', { unpaidNow, debeMas }),
    f('2', { before: 3600, after: 0, unpaidNow, debeMas }),
  ];
  assert.equal(notasDeCierres(dos(false, 4400), d).get('2'), 'Se cerró sin pagar 2 veces. Hoy faltan RD$4400 en total.');
  assert.equal(estadiasPorRevisar(dos(false, 4400), d).size, 0);
  assert.equal(notasDeCierres(dos(true, 4400), d).get('2'), `Se cerró sin pagar 2 veces. Hoy faltan RD$4400 en total. ${aviso}`);
  assert.equal(notasDeCierres(dos(true, 800), d).get('1'), `Se cerró sin pagar 2 veces. Hoy faltan RD$800 en total. ${aviso}`);
  assert.deepEqual([...estadiasPorRevisar(dos(true, 4400), d)], ['a']);
  // Si la estadía se anuló, no hay nada que mirar.
  const anulada = [f('1', { stayStatus: 'void', debeMas: true })];
  assert.equal(notasDeCierres(anulada, d).get('1'), 'La estadía se anuló después.');
  assert.equal(estadiasPorRevisar(anulada, d).size, 0);
});

test('valor de las estadías anuladas', () => {
  assert.equal(valorAnulado([
    { action: 'void_stay', isReduction: true, before: 800, after: 0 },
    { action: 'void_stay', isReduction: true, before: 1000.5, after: 0 },
    { action: 'closed_unpaid', isReduction: true, before: 700, after: 0 },
  ]), 1800.5);
});

// ── Noches a distinto precio ─────────────────────────────────────────────────

test('tiempo extra por noche: el tope es el precio de cada noche que viene', () => {
  // Salida el jueves 17; las noches que vienen: 1,000, 2,500 y 1,800. La hora tarde, 300.
  const x = (ahora, preciosNoches = [1000, 2500, 1800]) => {
    const r = tiempoExtra({ kind: 'night', salida: rd('2026-12-17T13:00'), ahora: rd(ahora), gracia: 15, precioExtra: 300, preciosNoches });
    return [r.noches, r.horas, r.monto];
  };
  assert.deepEqual(x('2026-12-17T16:00'), [0, 3, 900]);
  assert.deepEqual(x('2026-12-17T17:00'), [1, 0, 1000]); // 4 horas (1,200) pasan de la noche de 1,000
  assert.deepEqual(x('2026-12-18T21:00'), [1, 8, 3400]); // la segunda vale 2,500: 8 horas (2,400) no llegan
  assert.deepEqual(x('2026-12-18T22:00'), [2, 0, 3500]);
  // Sin más precios en la lista, como en la base, cada vuelta es una noche que no suma.
  assert.deepEqual(x('2026-12-17T14:00', []), [1, 0, 0]);
});

test('cambiar la tarifa con precios por fecha: cada noche a lo suyo', () => {
  const sucursal = { checkoutTime: '13:00', nightCutoff: '06:00', graceMinutes: 15, overtimeHourly: true, overtimeNightly: true };
  const reglas = [{ id: 'p', rateId: 'rn', weekdays: [5, 6], startsOn: null, endsOn: null, price: 2500 }]; // viernes y sábado
  const tn = { id: 'rn', kind: 'night', hours: null, price: 1800, extraHourPrice: 300, checkoutTime: null };
  const de = (noches, ahora, tarifa = tn) => cuentaConTarifa({
    stay: estadia({ checkedInAt: rd('2026-12-17T20:00') }), cuenta: laCuenta([cargo()]), tarifa, noches, ajustes: sucursal,
    ahora: rd(ahora), perdonadas: [],
    preciosDesde: (desde, n) => preciosDeNoches({ base: tarifa.price, reglas, desde, noches: n }),
  });
  // Jueves y viernes.
  assert.deepEqual(de(2, '2026-12-17T21:00'), { salida: rd('2026-12-19T13:00'), antes: 800, despues: 4300, extra: 0, baja: false });
  // Se pasó 7 horas de la salida del viernes: 2,100 no llegan a la noche del viernes (2,500).
  assert.equal(de(1, '2026-12-18T20:00').extra, 2100);
  // 9 horas (2,700) sí: es la noche del viernes, a 2,500.
  assert.deepEqual(de(1, '2026-12-18T22:00'), { salida: rd('2026-12-19T13:00'), antes: 800, despues: 4300, extra: 2500, baja: false });
  // Por horas, el día de la entrada.
  const viernes = cuentaConTarifa({
    stay: estadia({ checkedInAt: rd('2026-12-18T14:00') }), cuenta: laCuenta([cargo()]),
    tarifa: { ...tn, kind: 'hours', hours: 4 }, noches: null, ajustes: sucursal, ahora: rd('2026-12-18T15:00'), perdonadas: [],
    preciosDesde: (desde, n) => preciosDeNoches({ base: 1800, reglas, desde, noches: n }),
  });
  assert.equal(viernes.despues, 2500);
});

const tresNoches = (o = {}) => laCuenta([
  cargo({ quantity: 1, unitPrice: 1800, value: 1800 }),
  cargo({ id: 'c2', quantity: 2, unitPrice: 2500, value: 5000, ...o }),
  cargo({ id: 'v', quantity: 4, unitPrice: 9, value: 0, status: 'void' }),
  cargo({ id: 'x', kind: 'extra', quantity: 1, unitPrice: 300, value: 300 }),
]);

test('el precio de cada noche de la cuenta', () => {
  assert.deepEqual(preciosDeLaCuenta(tresNoches()), [1800, 2500, 2500]);
});

test('quitar noches: se va el valor de las últimas; primero las ya devueltas', () => {
  assert.equal(valorDeNochesQuitadas(tresNoches(), 1), 2500);
  assert.equal(valorDeNochesQuitadas(tresNoches(), 2), 5000);
  // La primera noche está devuelta entera (vale 0): se quita ella y la cuenta no baja.
  const conDevuelta = laCuenta([cargo({ unitPrice: 1800, value: 0 }), cargo({ id: 'c2', unitPrice: 2500, value: 2500 })]);
  assert.equal(valorDeNochesQuitadas(conDevuelta, 1), 0);
  // Devuelta a medias (1,000 de 2,500): al quitar esa noche bajan los 1,500 que valía.
  assert.equal(valorDeNochesQuitadas(tresNoches({ value: 4000 }), 1), 1500);
});

test('cambiar el precio: baja según el total de la habitación', () => {
  assert.deepEqual(habitacionConPrecio(tresNoches(), 2000), { antes: 6800, despues: 6000 });
  assert.deepEqual(habitacionConPrecio(tresNoches(), 2300), { antes: 6800, despues: 6900 }); // menor que una noche, y sube
  // Lo devuelto se ajusta en proporción: 1,000 devueltos de 2,500 son 800 de 2,000.
  assert.deepEqual(habitacionConPrecio(tresNoches({ value: 4000 }), 2000), { antes: 5800, despues: 5200 });
});
