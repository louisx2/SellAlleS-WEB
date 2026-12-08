// Pruebas de las reglas puras del reporte «Cocina» del Restaurante.
import test from 'node:test';
import assert from 'node:assert/strict';

import { deReporteCocina, resumenDeTiempos, horaConAmPm } from '../../src/lib/restaurante-reportes.ts';

test('deReporteCocina: sin datos devuelve los cinco arreglos vacíos', () => {
  const r = deReporteCocina(null);
  assert.deepEqual(r, { estaciones: [], horas: [], platos: [], opciones: [], mesas: [] });
});

test('deReporteCocina: convierte números que llegan como texto y rellena lo que falta', () => {
  const r = deReporteCocina({
    estaciones: [{ stationId: null, nombre: 'Sin estación', platos: '3', promedioMin: '13.3', maxMin: 25, atrasados: 1 }],
  });
  assert.equal(r.estaciones.length, 1);
  assert.equal(r.estaciones[0].platos, 3);
  assert.equal(r.estaciones[0].promedioMin, 13.3);
  assert.equal(r.estaciones[0].stationId, null);
  assert.deepEqual([r.horas, r.platos, r.opciones, r.mesas], [[], [], [], []]);
});

test('resumenDeTiempos: promedio ponderado por platos', () => {
  const base = { stationId: null, nombre: 'x', maxMin: 0 };
  assert.deepEqual(
    resumenDeTiempos([
      { ...base, platos: 3, promedioMin: 10, atrasados: 1 },
      { ...base, platos: 1, promedioMin: 30, atrasados: 1 },
    ]),
    { platos: 4, promedioMin: 15, atrasados: 2 },
  );
  assert.deepEqual(resumenDeTiempos([]), { platos: 0, promedioMin: 0, atrasados: 0 });
});

test('horaConAmPm: estilo dominicano', () => {
  assert.equal(horaConAmPm(0), '12:00 a. m.');
  assert.equal(horaConAmPm(11), '11:00 a. m.');
  assert.equal(horaConAmPm(12), '12:00 p. m.');
  assert.equal(horaConAmPm(13), '1:00 p. m.');
  assert.equal(horaConAmPm(23), '11:00 p. m.');
});
