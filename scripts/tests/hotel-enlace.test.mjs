// Pruebas de las reglas puras del enlace de reservas del Hotel. Node quita los tipos del .ts
// (solo `import type`).
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  MAX_NOCHES_ENLACE, MAX_FOTOS_DE_TIPO, TEXTO_DE_PETICION, faltaEnBusqueda, faltaDelCliente, telefonoLimpio,
  lineasDelEnlace, enlaceDeReservas, faltaParaElEnlace, quedaLaOpcion, loQueIncluye, hayQueReleer, yaRespondida, avisoEnDuda,
  laQueLlego, esLaEnviada, totalConImpuestos, depositoConImpuestos,
} from '../../src/lib/hotel-enlace.ts';
import { totalesPorLinea } from '../../src/lib/totales-venta.ts';

// A las 11:50 p. m. del 5 en RD ya es 6 en Madrid: «hoy» sigue siendo el 5.
const casiMedianoche = new Date('2027-03-05T23:50:00-04:00');
const noche = (dia, noches = '1') => faltaEnBusqueda({ forma: 'night', dia, noches, hora: '' }, casiMedianoche);
const horas = (dia, hora) => faltaEnBusqueda({ forma: 'hours', dia, noches: '', hora }, casiMedianoche);

test('límites y textos de la petición', () => {
  assert.equal(MAX_NOCHES_ENLACE, 30);
  assert.equal(MAX_FOTOS_DE_TIPO, 6);
  assert.deepEqual(TEXTO_DE_PETICION, {
    'por-confirmar': 'Por confirmar',
    confirmada: 'Confirmada',
    rechazada: 'No se aceptó',
    cancelada: 'Cancelada',
    vencida: 'Venció sin confirmar',
    'en-el-hotel': 'Ya entraste',
  });
});

test('teléfono: solo dígitos, sin el 1 de delante', () => {
  assert.equal(telefonoLimpio('+1 (809) 555-0101'), '8095550101');
  assert.equal(telefonoLimpio('809-555-0101'), '8095550101');
  assert.equal(telefonoLimpio('+34 612 345 678'), '34612345678');
  assert.equal(telefonoLimpio('555-0101'), null);
  assert.equal(telefonoLimpio('123456789012345'), '123456789012345');
  assert.equal(telefonoLimpio('1234567890123456'), null);
});

test('búsqueda: el día es el de RD, desde hoy hasta un año', () => {
  assert.equal(noche('2027-03-05'), null);
  assert.deepEqual(noche('2027-03-04'), { campo: 'dia', texto: 'La llegada no puede ser antes de hoy.' });
  assert.equal(noche('2028-03-04'), null); // 365 días después
  assert.deepEqual(noche('2028-03-05'), { campo: 'dia', texto: 'Solo se puede pedir hasta un año antes.' });
  assert.equal(noche('2028-03-06').texto, 'Solo se puede pedir hasta un año antes.');
  for (const dia of ['', '5/3/2027', '2027-02-30', '2027-13-01']) {
    assert.deepEqual(noche(dia), { campo: 'dia', texto: 'Escoge el día de llegada.' }, dia);
  }
});

test('búsqueda por noche: de 1 a 30 noches', () => {
  assert.equal(noche('2027-03-06', '30'), null);
  for (const n of ['', '0', '31', '1.5', 'dos']) {
    assert.deepEqual(noche('2027-03-06', n), { campo: 'noches', texto: 'Escribe cuántas noches: de 1 a 30.' }, n);
  }
  // El día va primero.
  assert.equal(noche('2027-03-04', '31').campo, 'dia');
});

test('búsqueda por horas: la hora de hoy no puede haber pasado', () => {
  assert.deepEqual(horas('2027-03-05', ''), { campo: 'hora', texto: 'Escoge la hora de llegada.' });
  assert.equal(horas('2027-03-05', '25:00').texto, 'Escoge la hora de llegada.');
  assert.deepEqual(horas('2027-03-05', '23:00'), { campo: 'hora', texto: 'La hora de llegada ya pasó.' });
  assert.equal(horas('2027-03-05', '23:49').texto, 'La hora de llegada ya pasó.');
  assert.equal(horas('2027-03-05', '23:50'), null);
  assert.equal(horas('2027-03-06', '08:00'), null);
});

const cliente = { nombre: 'Ana Pérez', telefono: '809-555-0101', personas: '2', nota: '' };
const falta = (cambio) => faltaDelCliente({ ...cliente, ...cambio });

test('datos del cliente: un texto por cada falta', () => {
  assert.equal(falta({}), null);
  assert.equal(falta({ nombre: 'a'.repeat(80), nota: 'a'.repeat(300), personas: '99' }), null);
  assert.deepEqual(falta({ nombre: '  ' }), { campo: 'nombre', texto: 'Escribe tu nombre.' });
  assert.deepEqual(falta({ nombre: 'a'.repeat(81) }), { campo: 'nombre', texto: 'El nombre es muy largo.' });
  assert.deepEqual(falta({ telefono: '555-0101' }),
    { campo: 'telefono', texto: 'Escribe un teléfono válido, con su código de área.' });
  for (const personas of ['', '0', '100', '2.5']) {
    assert.deepEqual(falta({ personas }), { campo: 'personas', texto: 'Escribe cuántas personas: de 1 a 99.' }, personas);
  }
  assert.deepEqual(falta({ nota: 'a'.repeat(301) }), { campo: 'nota', texto: 'La nota es muy larga.' });
});

test('datos del cliente: en orden nombre, teléfono, personas y nota', () => {
  const todo = { nombre: '', telefono: '', personas: '', nota: 'a'.repeat(301) };
  assert.equal(falta(todo).campo, 'nombre');
  assert.equal(falta({ ...todo, nombre: 'Ana' }).campo, 'telefono');
  assert.equal(falta({ ...todo, nombre: 'Ana', telefono: '8095550101' }).campo, 'personas');
});

test('las noches seguidas del mismo precio van en una línea', () => {
  assert.deepEqual(lineasDelEnlace([1800, 1800, 2500, 1800], false, 'no'), [
    { bruto: 3600, itbis: false, propina: 'no' },
    { bruto: 2500, itbis: false, propina: 'no' },
    { bruto: 1800, itbis: false, propina: 'no' },
  ]);
});

test('el total del enlace es el del POS', () => {
  const t = totalesPorLinea(lineasDelEnlace([1800, 1800], true, 'aparte'), { itbisIncluido: false });
  assert.deepEqual([t.subtotal, t.itbisAmount, t.propinaLegal, t.total], [3600, 648, 360, 4608]);
  // Con ITBIS incluido el precio no cambia; con el 10 % aparte se le suma sobre la base.
  assert.equal(totalesPorLinea(lineasDelEnlace([2360], true, 'no'), { itbisIncluido: true }).total, 2360);
  assert.equal(totalesPorLinea(lineasDelEnlace([2360], true, 'aparte'), { itbisIncluido: true }).total, 2560);
});

test('el total que vio el cliente, con los impuestos dichos como en su página', () => {
  const total = (o) => totalConImpuestos({
    precios: [1800, 1800], gravado: true, itbisIncluido: false, propina: 'aparte', totales: totalesPorLinea, ...o,
  });
  assert.deepEqual(total({}), { total: 4608, incluye: 'ITBIS y 10 % de ley incluidos' });
  assert.deepEqual(total({ precios: [2000, 2560], itbisIncluido: true, propina: 'incluida' }),
    { total: 4560, incluye: 'ITBIS y 10 % de ley incluidos' });
  assert.deepEqual(total({ gravado: false, propina: 'no' }), { total: 3600, incluye: '' });
});

test('el total que vio el cliente: «incluida» sin ITBIS incluido va sin el 10 %, como en el enlace', () => {
  // `totalesPorLinea` no lo admite: sin esto se caería la pantalla.
  assert.deepEqual(
    totalConImpuestos({ precios: [1000], gravado: true, itbisIncluido: false, propina: 'incluida', totales: totalesPorLinea }),
    { total: 1180, incluye: 'ITBIS incluido' },
  );
});

test('el total que vio el cliente: ninguno a medias mientras falte la tarifa o la sucursal', () => {
  const o = { precios: [1000], gravado: true, itbisIncluido: true, propina: 'no', totales: totalesPorLinea };
  assert.equal(totalConImpuestos({ ...o, gravado: undefined }), null);
  assert.equal(totalConImpuestos({ ...o, itbisIncluido: undefined }), null);
  assert.equal(totalConImpuestos(o).total, 1000);
});

test('el depósito que ve el cliente es el que cobra la caja, con sus impuestos', () => {
  const deposito = (o) => depositoConImpuestos({
    deposito: 1800, gravado: true, itbisIncluido: false, propina: 'aparte', totales: totalesPorLinea, ...o,
  });
  assert.equal(deposito({}), 2304, 'ITBIS y 10 % aparte');
  assert.equal(deposito({ itbisIncluido: true }), 1952.54, 'ITBIS incluido y 10 % aparte');
  assert.equal(deposito({ itbisIncluido: true, propina: 'incluida' }), 1800, 'todo incluido');
  assert.equal(deposito({ gravado: false, propina: 'no' }), 1800, 'exento');
  assert.equal(deposito({ itbisIncluido: undefined }), null, 'sin saber cómo son los precios');
  assert.equal(deposito({ gravado: undefined }), null, 'sin haber leído la tarifa');
});

test('el enlace corto de reservas', () => {
  assert.equal(enlaceDeReservas('abcdefghjkmnpq', 'mi-hotel'), 'https://sellalles.com/mi-hotel/c/abcdefghjkmnpq');
  assert.equal(enlaceDeReservas('abcdefghjkmnpq', ''), 'https://sellalles.com/hotel/c/abcdefghjkmnpq');
});

// Lo que falta para que el enlace ofrezca algo.
const tipo = (id, isActive = true) => ({ id, isActive });
const cuarto = (typeId, otro = {}) => ({ typeId, isActive: true, ...otro });
const tarifa = (roomTypeId, otro = {}) => ({ roomTypeId, kind: 'night', isActive: true, onLink: true, ...otro });
const enlaceCon = (tipos, habitaciones, tarifas, ajustes = {}) =>
  faltaParaElEnlace({ tipos, habitaciones, tarifas, ajustes: { rentsNightly: true, rentsHourly: true, ...ajustes } });
const SIN_TIPO = 'Agrega un tipo de habitación en «Tipos y tarifas».';
const SIN_CUARTO = 'Agrega una habitación en «Habitaciones».';
const SIN_TARIFA = 'Ninguna tarifa sale en el enlace. Enciende «Sale en el enlace» en una tarifa activa.';
const SEPARADOS = 'Ningún tipo tiene a la vez una habitación y una tarifa que salga en el enlace.';

test('enlace listo: un tipo con habitación y tarifa que sale', () => {
  assert.equal(enlaceCon([tipo('a')], [cuarto('a')], [tarifa('a')]), null);
  assert.equal(enlaceCon([tipo('b'), tipo('a')], [cuarto('a')], [tarifa('a', { kind: 'hours' })]), null);
});

test('enlace: sin un tipo activo, eso es lo que falta', () => {
  assert.equal(enlaceCon([], [], []), SIN_TIPO);
  assert.equal(enlaceCon([tipo('a', false)], [cuarto('a')], [tarifa('a')]), SIN_TIPO);
});

test('enlace: la habitación apagada, fuera de servicio o de un tipo apagado no cuenta', () => {
  const falta = (habitaciones) => enlaceCon([tipo('a'), tipo('x', false)], habitaciones, [tarifa('a')]);
  assert.equal(falta([]), SIN_CUARTO);
  assert.equal(falta([cuarto('a', { isActive: false })]), SIN_CUARTO);
  assert.equal(falta([cuarto('a', { outOfServiceReason: 'Pintando' })]), SIN_CUARTO);
  assert.equal(falta([cuarto('x')]), SIN_CUARTO);
});

test('enlace: la tarifa apagada, escondida o de una forma apagada no cuenta', () => {
  const falta = (tarifas, ajustes) => enlaceCon([tipo('a')], [cuarto('a')], tarifas, ajustes);
  assert.equal(falta([]), SIN_TARIFA);
  assert.equal(falta([tarifa('a', { isActive: false })]), SIN_TARIFA);
  assert.equal(falta([tarifa('a', { onLink: false })]), SIN_TARIFA);
  assert.equal(falta([tarifa('a')], { rentsNightly: false }), SIN_TARIFA);
  assert.equal(falta([tarifa('a', { kind: 'hours' })], { rentsHourly: false }), SIN_TARIFA);
});

test('enlace: habitación y tarifa en tipos distintos; y el orden de los avisos', () => {
  assert.equal(enlaceCon([tipo('a'), tipo('b')], [cuarto('a')], [tarifa('b')]), SEPARADOS);
  assert.equal(enlaceCon([tipo('a')], [], []), SIN_CUARTO);
});

// La página del cliente.
const opcion = (rateId, precio) => ({ rateId, tarifa: rateId, precios: [precio] });
const tipoLibre = (tipoId, ...opciones) => ({ tipoId, opciones });

test('la tarifa escogida sigue: vuelve la opción nueva, con su precio de ahora', () => {
  const ahora = [tipoLibre('a', opcion('a1', 1800)), tipoLibre('b', opcion('b1', 2500), opcion('b2', 3000))];
  assert.equal(quedaLaOpcion(ahora, 'b2'), ahora[1].opciones[1]);
  assert.deepEqual(quedaLaOpcion(ahora, 'b2').precios, [3000]);
});

test('la tarifa escogida ya no está, o no hay ninguna escogida: null', () => {
  assert.equal(quedaLaOpcion([tipoLibre('a', opcion('a1', 1800))], 'b2'), null);
  assert.equal(quedaLaOpcion([], 'a1'), null);
  assert.equal(quedaLaOpcion([tipoLibre('a', opcion('a1', 1800))], ''), null);
});

test('lo que el total ya trae adentro', () => {
  assert.equal(loQueIncluye(true, 'aparte'), 'ITBIS y 10 % de ley incluidos');
  assert.equal(loQueIncluye(true, 'incluida'), 'ITBIS y 10 % de ley incluidos');
  assert.equal(loQueIncluye(true, 'no'), 'ITBIS incluido');
  assert.equal(loQueIncluye(false, 'aparte'), '10 % de ley incluido');
  assert.equal(loQueIncluye(false, 'incluida'), '10 % de ley incluido');
  assert.equal(loQueIncluye(false, 'no'), '');
});

const pedidas = (...estados) => estados.map((estado, i) => ({ numero: i + 1, estado }));

test('«Tus peticiones» se vuelve a leer mientras haya algo que esperar', () => {
  const releer = (peticiones, otro = {}) => hayQueReleer({ peticiones, alDia: true, enDuda: false, ...otro });
  assert.equal(releer([]), false);
  assert.equal(releer(pedidas('confirmada', 'rechazada', 'cancelada', 'vencida', 'en-el-hotel')), false);
  assert.equal(releer(pedidas('confirmada', 'por-confirmar')), true);
  // Sin señal al abrir la página puede haber una por confirmar que todavía no se ve.
  assert.equal(releer([], { alDia: false }), true);
  // Se envió una y no se sabe si llegó.
  assert.equal(releer([], { enDuda: true }), true);
});

// «Pedimos tu reserva n.º 2. El hotel la confirma o te escribe.» deja de ser verdad cuando contestó.
test('la petición que ya tuvo respuesta', () => {
  const lista = pedidas('por-confirmar', 'rechazada', 'confirmada', 'vencida');
  assert.equal(yaRespondida(lista, 1), false);
  assert.deepEqual([2, 3, 4].map((n) => yaRespondida(lista, n)), [true, true, true]);
  assert.equal(yaRespondida(lista, 9), false); // recién pedida: todavía no sale en la lista
  assert.equal(yaRespondida([], undefined), false);
});

test('sin saber si llegó: qué se dice en «Tus peticiones»', () => {
  assert.equal(avisoEnDuda({ peticiones: [], alDia: false }),
    'Todavía no hemos podido revisar si llegó. Lo intentamos otra vez en unos segundos.');
  // La lista de antes no dice nada de la que se acaba de enviar.
  assert.equal(avisoEnDuda({ peticiones: pedidas('por-confirmar'), alDia: false }),
    'Todavía no hemos podido revisar si llegó. Lo intentamos otra vez en unos segundos.');
  assert.equal(avisoEnDuda({ peticiones: [], alDia: true }), 'No ha llegado ninguna. Puedes pedirla otra vez.');
  assert.equal(avisoEnDuda({ peticiones: pedidas('por-confirmar'), alDia: true }), 'Si no la ves aquí, puedes pedirla otra vez.');
});

// Se perdió la respuesta: ¿está en la lista? Lo enviado viene de la búsqueda y la lista, de la base:
// el mismo instante puede venir escrito de otra manera.
const enviada = { rateId: 'r1', tipo: 'Suite', tarifa: 'Noche', llega: '2027-01-18T15:00:00-04:00', sale: '2027-01-20T11:00:00-04:00' };
const pedida = (numero, estado = 'por-confirmar', otro = {}) => ({
  numero, estado, tipo: 'Suite', tarifa: 'Noche', llega: '2027-01-18T19:00:00+00:00', sale: '2027-01-20T15:00:00+00:00', ...otro,
});
const llego = (peticiones, antes) => laQueLlego({ peticiones, enviada, antes });
const RESPONDIDAS = ['confirmada', 'rechazada', 'cancelada', 'vencida', 'en-el-hotel'];

test('la que se envió sí llegó: el mismo tipo, tarifa, llegada y salida', () => {
  assert.equal(llego([pedida(12)], []), 12);
  // Ya le respondieron antes de que la página la viera.
  for (const estado of RESPONDIDAS) assert.equal(llego([pedida(12, estado)], []), 12, estado);
  // La más nueva, vengan en el orden que vengan.
  assert.equal(llego([pedida(12), pedida(14), pedida(13)], []), 14);
});

test('la que se envió no llegó: nada en la lista es lo mismo', () => {
  assert.equal(llego([], []), null);
  assert.equal(llego([
    pedida(1, 'por-confirmar', { tipo: 'Doble' }),
    pedida(2, 'por-confirmar', { tarifa: 'Noche con desayuno' }),
    pedida(3, 'por-confirmar', { llega: '2027-01-17T19:00:00+00:00' }),
    pedida(4, 'por-confirmar', { sale: '2027-01-21T15:00:00+00:00' }),
  ], []), null);
});

test('una que ya estaba respondida al enviar no es la que se envió', () => {
  for (const estado of RESPONDIDAS) {
    const vieja = pedida(12, estado);
    assert.equal(llego([vieja], [vieja]), null, estado);
    assert.equal(llego([pedida(13), vieja], [vieja]), 13, estado);
  }
});

test('una que estaba por confirmar al enviar sí cuenta, esté ahora como esté', () => {
  for (const estado of ['por-confirmar', ...RESPONDIDAS]) {
    assert.equal(llego([pedida(12, estado)], [pedida(12)]), 12, estado);
  }
});

test('sin saber qué había al enviar, solo cuentan las que siguen en pie', () => {
  assert.equal(llego([pedida(12)], null), 12);
  assert.equal(llego([pedida(12, 'confirmada')], null), 12);
  for (const estado of ['rechazada', 'cancelada', 'vencida', 'en-el-hotel']) {
    assert.equal(llego([pedida(12, estado)], null), null, estado);
    assert.equal(llego([pedida(12, estado), pedida(11)], null), 11, estado);
  }
});

test('la escogida es la enviada: la misma tarifa para el mismo rato', () => {
  const escogida = { rateId: 'r1', llega: '2027-01-18T19:00:00+00:00', sale: '2027-01-20T15:00:00+00:00' };
  assert.equal(esLaEnviada(escogida, enviada), true);
  assert.equal(esLaEnviada({ ...escogida, rateId: 'r2' }, enviada), false);
  assert.equal(esLaEnviada({ ...escogida, llega: '2027-01-19T19:00:00+00:00' }, enviada), false);
  assert.equal(esLaEnviada({ ...escogida, sale: '2027-01-21T15:00:00+00:00' }, enviada), false);
});
