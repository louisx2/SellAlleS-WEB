// Pruebas de las reglas puras del Hotel: salida prevista, tiempo extra, estado de
// la habitación, conteos y líneas del cobro. Node quita los tipos del .ts (solo `import type`).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';

import {
  salidaPrevista, tiempoExtra, estadoDeHabitacion, conteos, lineasDelCobro, hora12, aLas, cuando,
  nombreDePiso, pisosDelMapa, seccionesDelMapa, accionDeHabitacion, noSePuedeEntrar,
  tarifasParaEntrar, huespedObligatorio, cobraAlEntrar, faltaDelHuesped, nochesDe, sinRespuesta,
} from '../../src/lib/hotel.ts';
import { SIN_TURNOS, ESTADO_INICIAL, iniciarTurno, recibirAcierto, recibirFallo } from '../../src/lib/lectura-turnos.ts';
import { totalesDeCobro } from '../../src/lib/totales-venta.ts';
import { formatCedula } from '../../src/lib/format.ts';

const rd = (s, segundos = ':00') => new Date(s + segundos + '-04:00');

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
  const x = (ahora, precioExtra = 200) => tiempoExtra({ kind: 'hours', salida: rd('2026-12-15T18:00'), ahora: rd(ahora), gracia: 15, precioExtra, precioNoche: 800 });
  assert.deepEqual(x('2026-12-15T18:00'), { noches: 0, horas: 0, monto: 0, minutosPasados: 0 }); // justo a la salida
  assert.equal(x('2026-12-15T18:10').monto, 0);
  assert.equal(x('2026-12-15T18:15').monto, 0); // 15 minutos: gracia
  assert.equal(x('2026-12-15T18:16').monto, 200); // 16: ya no
  assert.equal(x('2026-12-15T18:20').monto, 200);
  assert.equal(x('2026-12-15T19:05').monto, 400);
  assert.deepEqual(x('2026-12-15T19:05', null), { noches: 0, horas: 0, monto: 0, minutosPasados: 65 });
});

test('tiempo extra: antes de la salida no hay nada', () => {
  const r = tiempoExtra({ kind: 'hours', salida: rd('2026-12-15T18:00'), ahora: rd('2026-12-15T17:00'), gracia: 15, precioExtra: 200, precioNoche: 800 });
  assert.deepEqual(r, { noches: 0, horas: 0, monto: 0, minutosPasados: 0 });
});

test('tiempo extra por noche', () => {
  const x = (ahora) => tiempoExtra({ kind: 'night', salida: rd('2026-12-16T13:00'), ahora: rd(ahora), gracia: 15, precioExtra: 300, precioNoche: 1800 });
  assert.deepEqual([x('2026-12-16T14:30').noches, x('2026-12-16T14:30').horas, x('2026-12-16T14:30').monto], [0, 2, 600]);
  assert.deepEqual([x('2026-12-16T18:30').noches, x('2026-12-16T18:30').horas], [1, 0]);
  assert.equal(x('2026-12-19T13:05').noches, 3); // tres días de más = tres noches
});

test('tiempo extra por noche: recargo bajo, sin recargo y con centavos', () => {
  const x = (ahora, precioExtra, precioNoche = 1800) => {
    const r = tiempoExtra({ kind: 'night', salida: rd('2026-12-16T13:00'), ahora: rd(ahora), gracia: 15, precioExtra, precioNoche });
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

// Las RPC se llaman con los nombres de la base. Esta prueba lee el texto de las dos partes (sin
// resolver `@/`) para que renombrar un argumento en un lado y no en el otro rompa aquí y no en
// la caja de recepción.
test('las RPC de hotel-api.ts llevan los mismos nombres y argumentos que las funciones de la base', () => {
  const carpeta = new URL('../../supabase/migrations/', import.meta.url);
  const sql = readdirSync(carpeta)
    .filter((f) => /^202612161\d*_hotel_.*\.sql$/.test(f))
    .map((f) => readFileSync(new URL(f, carpeta), 'utf8'))
    .join('\n');
  const enLaBase = new Map();
  for (const m of sql.matchAll(/create or replace function public\.(hotel_\w+)\(([^)]*)\)/g)) {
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
