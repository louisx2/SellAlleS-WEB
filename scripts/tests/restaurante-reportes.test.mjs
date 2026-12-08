// Pruebas de las reglas puras del reporte «Cocina» del Restaurante.
import test from 'node:test';
import assert from 'node:assert/strict';

import { deReporteCocina, horaConAmPm } from '../../src/lib/restaurante-reportes.ts';

const RESUMEN_CERO = { platos: 0, promedioMin: 0, atrasados: 0 };

test('deReporteCocina: sin datos devuelve los cinco arreglos vacíos y el resumen en ceros', () => {
  const r = deReporteCocina(null);
  assert.deepEqual(r, { estaciones: [], horas: [], resumen: RESUMEN_CERO, platos: [], opciones: [], mesas: [] });
});

test('deReporteCocina: convierte números que llegan como texto y rellena lo que falta', () => {
  const r = deReporteCocina({
    estaciones: [{ stationId: null, nombre: 'Sin estación', platos: '3', promedioMin: '13.3', maxMin: 25, atrasados: 1 }],
  });
  assert.equal(r.estaciones.length, 1);
  assert.equal(r.estaciones[0].platos, 3);
  assert.equal(r.estaciones[0].promedioMin, 13.3);
  assert.equal(r.estaciones[0].stationId, null);
  assert.equal(r.estaciones[0].sucursal, null);
  assert.deepEqual(r.resumen, RESUMEN_CERO);
  assert.deepEqual([r.horas, r.platos, r.opciones, r.mesas], [[], [], [], []]);
});

test('deReporteCocina: el resumen pasa a número y lo que falte es 0', () => {
  assert.deepEqual(
    deReporteCocina({ resumen: { platos: '4.000', promedioMin: '12.8', atrasados: '2' } }).resumen,
    { platos: 4, promedioMin: 12.8, atrasados: 2 },
  );
  assert.deepEqual(deReporteCocina({ resumen: { platos: 5 } }).resumen, { platos: 5, promedioMin: 0, atrasados: 0 });
  assert.deepEqual(deReporteCocina({ resumen: 'nada' }).resumen, RESUMEN_CERO);
});

test('deReporteCocina: una fila de más vendidos con números como texto y su sucursal', () => {
  const r = deReporteCocina({
    platos: [{ productId: 'p1', nombre: 'Plato del día', sucursal: 'Principal', cantidad: '3.000', vendido: '1150.00' }],
  });
  assert.deepEqual(r.platos, [{ productId: 'p1', nombre: 'Plato del día', sucursal: 'Principal', cantidad: 3, vendido: 1150 }]);
});

test('deReporteCocina: una fila por mesa con números como texto, sin zona ni sucursal', () => {
  const r = deReporteCocina({
    mesas: [{ placeId: 'm1', nombre: 'Barra', zona: null, cuentas: '2', platos: '3.000', vendido: '1000.00', minutosPromedio: '40.0' }],
  });
  assert.deepEqual(r.mesas, [{
    placeId: 'm1', nombre: 'Barra', zona: null, sucursal: null, cuentas: 2, platos: 3, vendido: 1000, minutosPromedio: 40,
  }]);
});

test('horaConAmPm: estilo dominicano', () => {
  assert.equal(horaConAmPm(0), '12:00 a. m.');
  assert.equal(horaConAmPm(11), '11:00 a. m.');
  assert.equal(horaConAmPm(12), '12:00 p. m.');
  assert.equal(horaConAmPm(13), '1:00 p. m.');
  assert.equal(horaConAmPm(23), '11:00 p. m.');
});
