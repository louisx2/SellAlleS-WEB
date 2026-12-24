// Pruebas de las reglas puras del reporte «Cocina» del Restaurante.
import test from 'node:test';
import assert from 'node:assert/strict';

import { deReporteCocina, horaConAmPm } from '../../src/lib/restaurante-reportes.ts';
import { pedidosCobrados } from '../../src/lib/restaurante-dividir.ts';
import { porCamarero, repartoDePropina, propinaDeHabitaciones } from '../../src/lib/restaurante.ts';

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

// Un pedido como lo trae usePedidosCobrados: sus ventas del Restaurante y su reparto en la
// factura de la habitación.
const montos = (subtotal, itbis, propina, devuelto = false) => ({
  subtotal, itbis_amount: itbis, propina_legal: propina, total: subtotal + itbis + propina,
  returned_subtotal: devuelto ? subtotal : 0, returned_itbis: devuelto ? itbis : 0,
  returned_propina: devuelto ? propina : 0, returned_total: devuelto ? subtotal + itbis + propina : 0,
});
const viva = { id: 'f1', created_at: '2026-12-24T12:00:00Z', cancelled_at: null };
const anulada = { ...viva, id: 'f0', cancelled_at: '2026-12-24T13:00:00Z' };
const enHabitacion = (m, venta = viva) => ({ ...m, sales: venta });
const pedido = (id, staff, rate, sales, habitacion) => ({
  id, staff_id: staff, commission_rate: rate, sales, restaurant_room_sales: habitacion,
});
const paraPropina = (pedidos) => pedidos.map((p) => ({ staffId: p.staffId, propina: p.sale.propinaLegal, cancelled: p.sale.cancelled }));

test('pedido cobrado con la habitación: cuenta con lo suyo (850 y 85), sin las noches', () => {
  const p = pedidosCobrados([
    pedido('cena', 'ana', 3, [], [enHabitacion(montos(850, 153, 85))]),
    pedido('desayuno', null, null, [], [enHabitacion(montos(400, 72, 40))]),
  ]);
  assert.deepEqual(porCamarero(p), [
    { staffId: 'ana', pedidos: 1, vendido: 850, comision: 25.5 },
    { staffId: null, pedidos: 1, vendido: 400, comision: 0 },
  ]);
  assert.deepEqual(repartoDePropina(paraPropina(p)), [
    { staffId: 'ana', pedidos: 1, propina: 85 },
    { staffId: null, pedidos: 1, propina: 40 },
  ]);
});

test('devuelto el plato en la factura de la habitación: el camarero queda en 0', () => {
  const p = pedidosCobrados([pedido('cena', 'ana', 3, [], [enHabitacion(montos(850, 153, 85, true))])]);
  assert.deepEqual(porCamarero(p), [{ staffId: 'ana', pedidos: 1, vendido: 0, comision: 0 }]);
  assert.deepEqual(repartoDePropina(paraPropina(p)), []);
});

test('pedido con una parte en el Restaurante y otra con la habitación: un pedido, la suma de las vivas', () => {
  const p = pedidosCobrados([pedido('cena', 'ana', 3,
    [{ ...viva, id: 'v1', ...montos(200, 36, 20) }],
    [enHabitacion(montos(850, 153, 85)), enHabitacion(montos(850, 153, 85), anulada)])]);
  assert.deepEqual(porCamarero(p), [{ staffId: 'ana', pedidos: 1, vendido: 1050, comision: 31.5 }]);
  assert.deepEqual(repartoDePropina(paraPropina(p)), [{ staffId: 'ana', pedidos: 1, propina: 105 }]);
});

test('factura anulada: no cuenta aunque el reparto siga; sin ventas, el pedido no sale', () => {
  const p = pedidosCobrados([
    pedido('cena', 'ana', 3, [], [enHabitacion(montos(850, 153, 85), anulada)]),
    pedido('vacio', 'ana', 3, [], []),
  ]);
  assert.equal(p.length, 1);
  assert.deepEqual(porCamarero(p), []);
});

test('una venta del Restaurante de siempre cuenta igual que hoy, con la respuesta sin reparto', () => {
  const p = pedidosCobrados([
    { id: 'm', staff_id: 'ana', commission_rate: 3, sales: [{ ...viva, ...montos(1000, 180, 100) }] },
  ]);
  assert.deepEqual(porCamarero(p), [{ staffId: 'ana', pedidos: 1, vendido: 1000, comision: 30 }]);
});

const venta = (propina, pedidos = [], devuelta = 0) => ({
  propina_legal: propina, returned_propina: devuelta,
  restaurant_room_sales: pedidos.map(([p, d = 0]) => ({ propina_legal: p, returned_propina: d })),
});

test('el 10 % de las habitaciones es el de las facturas menos el de sus pedidos', () => {
  // La del diseño: todo el 10 % es de la comida.
  assert.equal(propinaDeHabitaciones([venta(125, [[85], [40]])]), 0);
  // Con 10 % en las noches (360), y un depósito (sin pedidos).
  assert.equal(propinaDeHabitaciones([venta(485, [[85], [40]]), venta(90.5)]), 450.5);
  assert.equal(propinaDeHabitaciones([]), 0);
});

test('el 10 % de las habitaciones resta lo devuelto y no baja de 0 en ninguna factura', () => {
  assert.equal(propinaDeHabitaciones([venta(485, [[85, 85], [40]], 85)]), 360);
  // Un centavo devuelto de más en la venta no le quita nada a la otra factura.
  assert.equal(propinaDeHabitaciones([venta(125, [[85], [40]], 0.01), venta(10)]), 10);
});
