// Pruebas de las reglas puras de la página del QR de la mesa.
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  agregarAlCarrito, excedeElMaximo, subtotalDelCarrito, errorDelCarrito, paraEnviar, enlaceDeMesa, gruposDelPlato,
  ESTADO_SOLICITUD_CLIENTE, ESTADO_PLATO_CLIENTE, avisosPorMesa, estadoDeSolicitud,
  nuevoIdDeDispositivo, DISPOSITIVO_VALIDO, mensajeParaCliente, SIN_CONEXION, quitarLosQueYaNoHay,
  tiempoDeSolicitud, MAX_NOTA_PLATO_QR,
} from '../../src/lib/restaurante-qr.ts';
import { validarEleccion } from '../../src/lib/restaurante.ts';

const linea = (o = {}) => ({ productId: 'p1', cantidad: 1, opciones: [], nota: null, nombre: 'Plato', precio: 100, ...o });

test('agregarAlCarrito junta lo igual sin importar el orden de las opciones', () => {
  const a = [linea({ cantidad: 2, opciones: ['b', 'a'], nota: 'sin sal' })];
  const r = agregarAlCarrito(a, linea({ cantidad: 3, opciones: ['a', 'b'], nota: 'sin sal' }));
  assert.equal(r.length, 1);
  assert.equal(r[0].cantidad, 5);
  assert.equal(a[0].cantidad, 2, 'no muta la lista original');
});

test('agregarAlCarrito con otra nota o plato hace línea aparte', () => {
  const a = [linea({ cantidad: 2, nota: 'sin sal' })];
  assert.equal(agregarAlCarrito(a, linea({ cantidad: 1, nota: null })).length, 2);
  assert.equal(agregarAlCarrito(a, linea({ productId: 'p2', nota: 'sin sal' })).length, 2);
});

test('agregarAlCarrito topa en 20', () => {
  const r = agregarAlCarrito([linea({ cantidad: 15 })], linea({ cantidad: 10 }));
  assert.equal(r[0].cantidad, 20);
});

test('subtotalDelCarrito', () => {
  assert.equal(subtotalDelCarrito([linea({ precio: 350, cantidad: 2 }), linea({ precio: 50, cantidad: 1 })]), 750);
  assert.equal(subtotalDelCarrito([linea({ precio: 0.1, cantidad: 3 })]), 0.3);
});

test('errorDelCarrito', () => {
  assert.equal(errorDelCarrito([]), 'Agrega al menos un plato.');
  assert.equal(errorDelCarrito(Array.from({ length: 31 }, () => linea())), 'Son demasiados platos en un solo pedido.');
  assert.equal(errorDelCarrito(Array.from({ length: 30 }, () => linea())), null);
  assert.equal(errorDelCarrito([linea()]), null);
});

test('paraEnviar deja solo lo que el servidor pide', () => {
  assert.deepEqual(paraEnviar([linea({ opciones: ['a'], nota: 'x', cantidad: 2 })]),
    [{ productId: 'p1', cantidad: 2, opciones: ['a'], nota: 'x' }]);
});

test('enlaceDeMesa', () => {
  assert.equal(enlaceDeMesa('abcDEF234567', 'baco'), 'https://sellalles.com/baco/c/abcDEF234567');
  assert.equal(enlaceDeMesa('abcDEF234567', ''), 'https://sellalles.com/menu/c/abcDEF234567');
});

test('textos de estado', () => {
  assert.equal(ESTADO_SOLICITUD_CLIENTE.pending, 'Esperando que lo confirmen');
  assert.equal(ESTADO_SOLICITUD_CLIENTE.rejected, 'No se aceptó');
  assert.equal(ESTADO_PLATO_CLIENTE.pending, 'Confirmado');
  assert.equal(ESTADO_PLATO_CLIENTE.in_kitchen, 'En cocina');
  assert.equal(ESTADO_PLATO_CLIENTE.void, 'Anulado');
});

test('estadoDeSolicitud: la llamada y la cuenta no esperan confirmación', () => {
  assert.equal(estadoDeSolicitud('order', 'pending'), 'Esperando que lo confirmen');
  assert.equal(estadoDeSolicitud('waiter', 'pending'), 'Ya le avisamos');
  assert.equal(estadoDeSolicitud('bill', 'pending'), 'Ya le avisamos');
  assert.equal(estadoDeSolicitud('bill', 'done'), 'Atendido');
  assert.equal(estadoDeSolicitud('order', 'rejected'), 'No se aceptó');
});

test('gruposDelPlato arma grupos que validarEleccion entiende', () => {
  const plato = {
    productId: 'p1', nombre: 'Plato del día', precio: 300, imagen: null, categoria: 'Fuertes', posicion: 0,
    grupos: [{ id: 'g1', nombre: 'Acompañante', min: 1, max: 1, posicion: 0, opciones: [
      { id: 'o1', nombre: 'Moro', delta: 0, posicion: 0 },
      { id: 'o2', nombre: 'Arroz blanco', delta: 25, posicion: 1 },
    ] }],
  };
  const grupos = gruposDelPlato(plato);
  assert.equal(grupos.length, 1);
  assert.equal(grupos[0].minSelect, 1);
  assert.equal(grupos[0].options[1].priceDelta, 25);
  assert.equal(validarEleccion(grupos, [], '2026-12-07'), 'Elige Acompañante.');
  assert.equal(validarEleccion(grupos, ['o1'], '2026-12-07'), null);
});

test('excedeElMaximo avisa cuando la suma pasa de 20', () => {
  assert.equal(excedeElMaximo([linea({ cantidad: 15 })], linea({ cantidad: 10 })), true);
  assert.equal(excedeElMaximo([linea({ cantidad: 15 })], linea({ cantidad: 5 })), false);
  assert.equal(excedeElMaximo([linea({ cantidad: 20 })], linea({ productId: 'p2', cantidad: 1 })), false);
  assert.equal(excedeElMaximo([], linea({ cantidad: 21 })), true);
});

test('avisosPorMesa cuenta solo las pendientes, por mesa', () => {
  const s = (placeId, kind, status = 'pending') => ({ placeId, kind, status });
  const r = avisosPorMesa([
    s('A', 'order'), s('A', 'order'), s('A', 'bill'), s('B', 'waiter'),
    s('B', 'order', 'accepted'), s('C', 'bill', 'done'), s('C', 'waiter', 'rejected'),
  ]);
  assert.deepEqual(r.get('A'), { pedidos: 2, camarero: false, cuenta: true });
  assert.deepEqual(r.get('B'), { pedidos: 0, camarero: true, cuenta: false });
  assert.equal(r.has('C'), false);
});

test('nuevoIdDeDispositivo: randomUUID, el respaldo en hexadecimal y nunca lanza', () => {
  // Con randomUUID: se usa tal cual (y como método del objeto, como lo exige el navegador).
  const con = { randomUUID() { if (this !== con) throw new TypeError('Illegal invocation'); return '1b4e28ba-2fa1-11d2-883f-0016d3cca427'; } };
  assert.equal(nuevoIdDeDispositivo(con), '1b4e28ba-2fa1-11d2-883f-0016d3cca427');

  // Sin randomUUID (iOS < 15.4): 16 bytes en hexadecimal, 32 caracteres que el servidor acepta.
  const sinUuid = { getRandomValues: (a) => { a.forEach((_, i) => { a[i] = i * 17; }); return a; } };
  const hex = nuevoIdDeDispositivo(sinUuid);
  assert.equal(hex, '00112233445566778899aabbccddeeff');
  assert.match(hex, DISPOSITIVO_VALIDO);

  // randomUUID que falla: también cae al respaldo.
  assert.equal(nuevoIdDeDispositivo({ randomUUID: () => { throw new Error('no'); }, ...sinUuid }), hex);
  // Con el crypto de Node (el de verdad).
  assert.match(nuevoIdDeDispositivo(globalThis.crypto), DISPOSITIVO_VALIDO);
  assert.match(nuevoIdDeDispositivo({ getRandomValues: (a) => globalThis.crypto.getRandomValues(a) }), /^[0-9a-f]{32}$/);

  // Sin nada: '' (los botones quedan desactivados), sin romper la página.
  assert.equal(nuevoIdDeDispositivo(undefined), '');
  assert.equal(nuevoIdDeDispositivo(null), '');
  assert.equal(nuevoIdDeDispositivo({}), '');
  assert.equal(nuevoIdDeDispositivo({ randomUUID: () => { throw new Error('a'); }, getRandomValues: () => { throw new Error('b'); } }), '');
  assert.equal(nuevoIdDeDispositivo({ randomUUID: () => 'corto' }), '');
});

test('mensajeParaCliente: solo los errores del negocio pasan; lo demás es «no se pudo conectar»', () => {
  assert.equal(mensajeParaCliente({ code: 'P0001', message: '«Mofongo» no hay hoy.' }), '«Mofongo» no hay hoy.');
  assert.equal(mensajeParaCliente({ code: '', message: 'TypeError: Failed to fetch' }), SIN_CONEXION);
  assert.equal(mensajeParaCliente({ code: 'PGRST202', message: 'Could not find the function' }), SIN_CONEXION);
  assert.equal(mensajeParaCliente({ code: 'P0001', message: '' }), SIN_CONEXION);
  assert.equal(mensajeParaCliente(null), SIN_CONEXION);
  assert.equal(SIN_CONEXION, 'No se pudo conectar. Revisa tu internet e intenta de nuevo.');
});

test('quitarLosQueYaNoHay deja solo las líneas de platos que siguen en el menú', () => {
  const menu = { platos: [{ productId: 'p1' }, { productId: 'p3' }] };
  const c = [linea({ productId: 'p1' }), linea({ productId: 'p2' }), linea({ productId: 'p1', nota: 'sin sal' })];
  assert.deepEqual(quitarLosQueYaNoHay(c, menu).map((l) => [l.productId, l.nota]), [['p1', null], ['p1', 'sin sal']]);
  assert.deepEqual(quitarLosQueYaNoHay(c, { platos: [] }), []);
  assert.equal(c.length, 3, 'no muta el carrito');
});

test('tiempoDeSolicitud: minutos, horas, ayer y otra fecha; vieja = más de 12 horas', () => {
  // 2026-12-07 15:00 en RD = 19:00 UTC.
  const now = Date.parse('2026-12-07T19:00:00Z');
  assert.deepEqual(tiempoDeSolicitud('2026-12-07T18:59:30Z', now), { texto: 'ahora', vieja: false });
  assert.deepEqual(tiempoDeSolicitud('2026-12-07T18:55:00Z', now), { texto: 'hace 5 min', vieja: false });
  assert.deepEqual(tiempoDeSolicitud('2026-12-07T18:00:01Z', now), { texto: 'hace 59 min', vieja: false });
  assert.deepEqual(tiempoDeSolicitud('2026-12-07T16:30:00Z', now), { texto: 'hace 2 h', vieja: false });
  // Justo 12 horas: todavía se acepta (el servidor rechaza solo las de más de 12 horas).
  assert.deepEqual(tiempoDeSolicitud('2026-12-07T07:00:00Z', now), { texto: 'hace 12 h', vieja: false });
  assert.deepEqual(tiempoDeSolicitud('2026-12-07T06:59:00Z', now), { texto: 'hace 12 h', vieja: true });
  // 00:10 de hoy en RD (04:10 UTC): todavía hoy, pero ya tiene más de 12 horas.
  assert.deepEqual(tiempoDeSolicitud('2026-12-07T04:10:00Z', now), { texto: 'hace 14 h', vieja: true });
  // 21:40 de ayer en RD (01:40 UTC de hoy): ayer, aunque en UTC sea el mismo día.
  assert.deepEqual(tiempoDeSolicitud('2026-12-07T01:40:00Z', now), { texto: 'ayer 9:40 p. m.', vieja: true });
  assert.deepEqual(tiempoDeSolicitud(new Date('2026-12-06T13:05:00Z'), now), { texto: 'ayer 9:05 a. m.', vieja: true });
  assert.deepEqual(tiempoDeSolicitud('2026-12-05T16:00:00Z', now), { texto: '5 dic 12:00 p. m.', vieja: true });
  assert.deepEqual(tiempoDeSolicitud('2026-11-30T04:30:00Z', now), { texto: '30 nov 12:30 a. m.', vieja: true });
  // Un minuto antes de la medianoche de RD, visto a las 00:20: «hace 21 min» y se acepta.
  assert.deepEqual(tiempoDeSolicitud('2026-12-07T03:59:00Z', Date.parse('2026-12-07T04:20:00Z')), { texto: 'hace 21 min', vieja: false });
  // A las 9:40 p. m. de ayer, visto a las 2:00 a. m.: «ayer 9:40 p. m.» y todavía se acepta.
  assert.deepEqual(tiempoDeSolicitud('2026-12-07T01:40:00Z', Date.parse('2026-12-07T06:00:00Z')), { texto: 'ayer 9:40 p. m.', vieja: false });
  // Reloj del teléfono un poco adelantado: no sale «hace -1 min».
  assert.deepEqual(tiempoDeSolicitud('2026-12-07T19:00:30Z', now), { texto: 'ahora', vieja: false });
  assert.deepEqual(tiempoDeSolicitud('no es fecha', now), { texto: '', vieja: false });
});

test('la nota del plato en el QR tiene el mismo tope que el servidor', () => {
  assert.equal(MAX_NOTA_PLATO_QR, 140);
});
