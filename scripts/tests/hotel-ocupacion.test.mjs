// Pruebas de las reglas puras del reporte de Ocupación: porcientos, sumas entre sucursales,
// ingreso por tipo y qué cifras salen. Node quita los tipos del .ts (solo `import type`).
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  resumenDeOcupacion, formasVisibles, textoDePorcentaje, textoDeDias, textoDeDuracion,
} from '../../src/lib/hotel-ocupacion.ts';

const tipo = (o = {}) => ({
  branchId: 'b1', tipoId: 't1', tipo: 'Sencilla', habitaciones: 2, disponibles: 20, ocupadas: 3,
  noches: 0, alquileres: 0, salidasPorNoche: 0, nochesDeSalidas: 0, salidasPorHoras: 0, horasDeSalidas: 0, ...o,
});
const tarifa = (o = {}) => ({
  branchId: 'b1', rateId: 'r1', tarifa: 'Noche', tipoId: 't1', tipo: 'Sencilla', forma: 'night', estadias: 1, ingreso: 0, ...o,
});
const datos = (tipos = [], tarifas = [], dias = 10) => ({ dias, tipos, tarifas });

test('la ocupación es ocupadas entre disponibles: 3 de 20 es 15', () => {
  const r = resumenDeOcupacion(datos([tipo()]));
  assert.equal(r.ocupacion, 15);
  assert.equal(r.tipos[0].ocupacion, 15);
});

test('sin habitaciones disponibles no hay porciento, ni con salidas de días anteriores', () => {
  const r = resumenDeOcupacion(datos([tipo({ disponibles: 0, ocupadas: 0, salidasPorNoche: 1, nochesDeSalidas: 2 })]));
  assert.equal(r.ocupacion, null);
  assert.equal(r.tipos[0].ocupacion, null);
  assert.equal(resumenDeOcupacion(datos()).ocupacion, null);
});

test('varias sucursales se suman por días y no promediando porcientos', () => {
  const r = resumenDeOcupacion(datos([
    tipo(),
    tipo({ branchId: 'b2', tipoId: 't2', disponibles: 10, ocupadas: 10 }),
  ]));
  assert.equal(r.ocupacion, 43.3);
});

test('noches, alquileres y duración media', () => {
  const r = resumenDeOcupacion(datos([
    tipo({ noches: 4, alquileres: 1, salidasPorNoche: 1, nochesDeSalidas: 2, salidasPorHoras: 2, horasDeSalidas: 6.25 }),
    tipo({ tipoId: 't2', noches: 3, alquileres: 2, salidasPorNoche: 1, nochesDeSalidas: 3, salidasPorHoras: 1, horasDeSalidas: 3.4 }),
  ]));
  assert.equal(r.noches, 7);
  assert.equal(r.alquileres, 3);
  assert.equal(r.nochesPorEstadia, 2.5);
  assert.equal(r.horasPorAlquiler, 3.2);
  const vacio = resumenDeOcupacion(datos([tipo()]));
  assert.equal(vacio.nochesPorEstadia, null);
  assert.equal(vacio.horasPorAlquiler, null);
});

test('el ingreso de cada tipo es la suma de sus tarifas y el total la de los tipos', () => {
  const tarifas = [
    tarifa({ ingreso: 0.1 }),
    tarifa({ rateId: 'r2', ingreso: 0.2 }),
    tarifa({ rateId: 'r3', tipoId: 't2', ingreso: 1000 }),
  ];
  const r = resumenDeOcupacion(datos([tipo(), tipo({ tipoId: 't2' }), tipo({ tipoId: 't3' })], tarifas));
  assert.deepEqual(r.tipos.map((t) => t.ingreso), [0.3, 1000, 0]);
  assert.equal(r.ingreso, 1000.3);
  assert.deepEqual(r.tarifas, tarifas);
});

test('el ingreso de un tipo que no viene en los conteos no se pierde', () => {
  const r = resumenDeOcupacion(datos([tipo()], [
    tarifa({ rateId: 'r8', tipoId: 't9', branchId: 'b2', tipo: 'Suite', ingreso: 500 }),
    tarifa({ rateId: 'r9', tipoId: 't9', branchId: 'b2', tipo: 'Suite', ingreso: -100 }),
  ]));
  assert.equal(r.ingreso, 400);
  assert.equal(r.tipos.length, 2);
  assert.deepEqual(r.tipos[1], {
    ...tipo({ branchId: 'b2', tipoId: 't9', tipo: 'Suite', habitaciones: 0, disponibles: 0, ocupadas: 0 }),
    ocupacion: null, ingreso: 400,
  });
  assert.equal(r.ocupacion, 15);
});

const ajustes = (branchId, rentsNightly, rentsHourly) => ({ branchId, rentsNightly, rentsHourly });
const FABRICA = ajustes('', true, true);
const formas = (d, ...guardados) => formasVisibles(d, guardados, FABRICA);

test('una forma apagada y en cero no sale', () => {
  const soloNoche = ajustes('b1', true, false);
  assert.deepEqual(formas(datos([tipo()]), soloNoche), { noche: true, horas: false });
  // Apagada pero con algo que contar en el período: sale.
  assert.equal(formas(datos([tipo({ alquileres: 1 })]), soloNoche).horas, true);
  assert.equal(formas(datos([tipo({ salidasPorHoras: 1 })]), soloNoche).horas, true);
  const soloHoras = ajustes('b1', false, true);
  assert.deepEqual(formas(datos([tipo()]), soloHoras), { noche: false, horas: true });
  assert.equal(formas(datos([tipo({ noches: 1 })]), soloHoras).noche, true);
  assert.equal(formas(datos([tipo({ salidasPorNoche: 1 })]), soloHoras).noche, true);
  // Con varias sucursales basta que una alquile así.
  assert.deepEqual(formas(datos(), soloNoche, ajustes('b2', false, true)), { noche: true, horas: true });
});

test('la sucursal sin ajustes guardados cuenta, con lo de fábrica, solo si sale en los datos', () => {
  const soloNoche = ajustes('b1', true, false);
  // Una tienda sin hotel no está en los datos ni en los ajustes: no enciende las horas.
  assert.deepEqual(formas(datos([tipo()], [tarifa()]), soloNoche), { noche: true, horas: false });
  assert.equal(formas(datos([tipo(), tipo({ branchId: 'b2', tipoId: 't2' })]), soloNoche).horas, true, 'por sus habitaciones');
  assert.equal(formas(datos([tipo()], [tarifa({ branchId: 'b2', tipoId: 't2' })]), soloNoche).horas, true, 'por su ingreso');
  assert.deepEqual(formas(datos([tipo()])), { noche: true, horas: true }, 'ella sola');
  assert.deepEqual(formas(datos()), { noche: true, horas: true }, 'si no cuenta ninguna, las dos');
});

test('el porciento y los días de habitación en palabras', () => {
  assert.equal(textoDePorcentaje(43.3), '43.3 %');
  assert.equal(textoDePorcentaje(15), '15 %');
  assert.equal(textoDePorcentaje(0), '0 %');
  assert.equal(textoDePorcentaje(null), '—');
  assert.equal(textoDeDias([tipo(), tipo({ disponibles: 40, ocupadas: 23 })]), '26 de 60 días de habitación');
  assert.equal(textoDeDias([tipo({ disponibles: 1, ocupadas: 1 })]), '1 de 1 día de habitación');
});

test('la duración media en palabras', () => {
  const d = (noches, horas, formas = { noche: true, horas: true }) =>
    textoDeDuracion({ nochesPorEstadia: noches, horasPorAlquiler: horas }, formas);
  // Son dos promedios: juntos en una frase parecen una sola duración.
  assert.deepEqual(d(2.5, 3.2), { cifra: '2.5 noches', detalle: 'Por horas: 3.2 horas' });
  assert.deepEqual(d(1, 1), { cifra: '1 noche', detalle: 'Por horas: 1 hora' });
  assert.deepEqual(d(2.5, null), { cifra: '2.5 noches' });
  assert.deepEqual(d(null, 3), { cifra: '3 horas' });
  assert.deepEqual(d(null, null), { cifra: '—' });
  assert.deepEqual(d(2, 3, { noche: true, horas: false }), { cifra: '2 noches' });
  assert.deepEqual(d(2, 3, { noche: false, horas: true }), { cifra: '3 horas' });
});
