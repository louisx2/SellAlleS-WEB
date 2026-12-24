// Pruebas de las reglas puras del Restaurante: plato armado, estaciones, tiempos
// y estado de la mesa. Node quita los tipos del .ts (solo `import type`).
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  fechaDeNegocio, precioDelPlato, nombreDelPlato, validarEleccion, estacionesDelPlato,
  colorDelTiempo, pedidoActivo, estadoDeLaMesa, ORDER_TYPE_LABEL, ITEM_STATUS_LABEL,
  propinaAplica, ajustesDeLaCuenta, accionDePropina, propinaAGuardar,
  nombreBaseDelPlato, lineasDelTicket, mesasDelPedido, nombreDeMesa, rutaDelPedido,
  lugarDelPedido, habitacionDelPedido, conHabitacion, estadoDelPedidoEnTexto, tiposDisponibles, tiposQueSeConfiguran,
  ordenarHabitaciones, buscarHabitaciones, textoDeHabitacion, grupoDelPedido, filtroDePedidos, momentoDeCarga,
} from '../../src/lib/restaurante.ts';
import { propinaSinDesglosar, totalesDeCobro } from '../../src/lib/totales-venta.ts';

test('propinaAplica', () => {
  const s = { tipEnabled: true, tipOrderTypes: ['table'] };
  assert.equal(propinaAplica(s, { orderType: 'table', tipWaived: false }), true);
  assert.equal(propinaAplica(s, { orderType: 'counter', tipWaived: false }), false);
  assert.equal(propinaAplica(s, { orderType: 'table', tipWaived: true }), false);
  assert.equal(propinaAplica({ ...s, tipEnabled: false }, { orderType: 'table', tipWaived: false }), false);
});

test('la cuenta del pedido: ITBIS siempre, y el 10 % solo si aplica', () => {
  const lineas = [{ bruto: 350, itbis: true }, { bruto: 100, itbis: false }];
  const mesa = { orderType: 'table', tipWaived: false };
  const cuenta = (s, o, itbisIncluido) => totalesDeCobro(lineas, ajustesDeLaCuenta(s, o, itbisIncluido), false);
  const apagada = { tipEnabled: false, tipOrderTypes: ['table'], tipIncluded: false };
  const aparte = { ...apagada, tipEnabled: true };

  assert.deepEqual(cuenta(apagada, mesa, false), { subtotal: 450, itbisAmount: 63, propinaLegal: 0, total: 513 });
  assert.deepEqual(cuenta(apagada, mesa, true), { subtotal: 396.61, itbisAmount: 53.39, propinaLegal: 0, total: 450 });
  assert.deepEqual(cuenta(aparte, mesa, false), { subtotal: 450, itbisAmount: 63, propinaLegal: 45, total: 558 });
  assert.deepEqual(cuenta(aparte, { ...mesa, tipWaived: true }, false), cuenta(apagada, mesa, false));
  assert.deepEqual(cuenta(aparte, { ...mesa, orderType: 'counter' }, false), cuenta(apagada, mesa, false));
});

test('10 % incluido sin precios con ITBIS incluido: la cuenta sale sin propina y se avisa', () => {
  const s = { tipEnabled: true, tipOrderTypes: ['table'], tipIncluded: true };
  const mesa = { orderType: 'table', tipWaived: false };
  const lineas = [{ bruto: 448, itbis: true }];
  const mala = ajustesDeLaCuenta(s, mesa, false);
  assert.equal(propinaSinDesglosar(mala), true);
  assert.deepEqual(totalesDeCobro(lineas, mala, false), { subtotal: 448, itbisAmount: 80.64, propinaLegal: 0, total: 528.64 });
  const buena = ajustesDeLaCuenta(s, mesa, true);
  assert.equal(propinaSinDesglosar(buena), false);
  assert.deepEqual(totalesDeCobro(lineas, buena, false), { subtotal: 350, itbisAmount: 63, propinaLegal: 35, total: 448 });
  // Sin el 10 % en este pedido no hay nada que arreglar para cobrarlo.
  assert.equal(propinaSinDesglosar(ajustesDeLaCuenta(s, { ...mesa, tipWaived: true }, false)), false);
});

test('quitar o poner el 10 %: solo en pedidos abiertos que lo llevan', () => {
  const s = { tipEnabled: true, tipOrderTypes: ['table'] };
  const o = { status: 'open', orderType: 'table', tipWaived: false };
  assert.equal(accionDePropina(s, o), 'quitar');
  assert.equal(accionDePropina(s, { ...o, tipWaived: true }), 'poner');
  assert.equal(accionDePropina(s, { ...o, orderType: 'takeout' }), null);
  assert.equal(accionDePropina({ ...s, tipEnabled: false }, { ...o, tipWaived: true }), null);
  for (const status of ['paid', 'cancelled']) assert.equal(accionDePropina(s, { ...o, status }), null);
});

test('guardar el 10 %: exige un tipo de pedido de los que usa la sucursal', () => {
  const p = { tipEnabled: true, tipOrderTypes: ['table'], tipIncluded: false };
  const falta = { ok: false, error: 'Elige en qué tipos de pedido se cobra el 10 % de ley.' };
  assert.deepEqual(propinaAGuardar(p, ['table', 'counter'], false), { ok: true, data: p });
  assert.deepEqual(propinaAGuardar({ ...p, tipOrderTypes: [] }, ['table'], false), falta);
  // «Mesa» viene marcada de fábrica: en una sucursal sin mesas no se cobraría nunca.
  assert.deepEqual(propinaAGuardar(p, ['counter', 'takeout'], false), falta);
  // Apagado no se exige nada, pero la base no acepta la lista vacía.
  assert.deepEqual(propinaAGuardar({ ...p, tipEnabled: false, tipOrderTypes: [] }, ['counter'], false),
    { ok: true, data: { ...p, tipEnabled: false, tipOrderTypes: ['table'] } });
});

test('guardar el 10 % incluido: solo con precios que ya traen el ITBIS', () => {
  const p = { tipEnabled: true, tipOrderTypes: ['table'], tipIncluded: true };
  assert.equal(propinaAGuardar(p, ['table'], true).data.tipIncluded, true);
  assert.equal(propinaAGuardar(p, ['table'], false).data.tipIncluded, false);
  // Sin saber aún cómo trabaja la sucursal, se queda como estaba.
  assert.equal(propinaAGuardar(p, ['table'], undefined).data.tipIncluded, true);
});

const hoy = '2026-12-01';
const op = (id, groupId, name, extra = {}) => ({
  id, groupId, name, priceDelta: 0, isAvailable: true, soldOutOn: null, stationId: null, position: 0, ...extra,
});
const grupo = (id, name, minSelect, maxSelect, position, options) => ({
  id, productId: 'p', name, minSelect, maxSelect, position, options,
});
const g = [
  grupo('g1', 'Arroz', 1, 1, 0, [op('blanco', 'g1', 'Blanco'), op('moro', 'g1', 'Moro')]),
  grupo('g2', 'Carne', 1, 1, 1, [
    op('pollo', 'g2', 'Pollo'), op('res', 'g2', 'Res'), op('chivo', 'g2', 'Chivo', { soldOutOn: hoy }),
  ]),
  grupo('g3', 'Extras', 0, 2, 2, [op('a', 'g3', 'A'), op('b', 'g3', 'B'), op('c', 'g3', 'C')]),
];

test('fecha del negocio en hora de RD', () => {
  assert.equal(fechaDeNegocio(new Date('2026-12-02T01:30:00Z')), '2026-12-01'); // 9:30 PM RD
  assert.equal(fechaDeNegocio(new Date('2026-12-02T04:00:00Z')), '2026-12-02'); // medianoche RD
});
test('precio y nombre del plato armado', () => {
  const el = [{ name: 'Moro', priceDelta: 0 }, { name: 'Habichuela', priceDelta: 0 }, { name: 'Chivo', priceDelta: 100 }];
  assert.equal(precioDelPlato(250, el), 350);
  assert.equal(precioDelPlato(0.1, [{ priceDelta: 0.2 }]), 0.3, 'redondea a centavos');
  assert.equal(nombreDelPlato('Plato del día', el), 'Plato del día (Moro, Habichuela, Chivo)');
  assert.equal(nombreDelPlato('Jugo', []), 'Jugo');
});
test('validar la elección', () => {
  assert.equal(validarEleccion(g, ['moro', 'pollo'], hoy), null);
  assert.equal(validarEleccion(g, ['pollo'], hoy), 'Elige Arroz.');
  assert.equal(validarEleccion(g, ['moro', 'pollo', 'res'], hoy), 'En Carne van como máximo 1.');
  assert.equal(validarEleccion(g, ['moro', 'chivo'], hoy), '«Chivo» no hay hoy.');
  assert.equal(validarEleccion(g, ['moro', 'pollo', 'otro'], hoy), 'Esa opción no es de este plato.');
  assert.equal(validarEleccion(g, ['moro', 'pollo', 'a', 'b', 'c'], hoy), 'En Extras van como máximo 2.');
  const g2 = [grupo('x', 'Salsas', 2, 3, 0, [op('s1', 'x', 'S1'), op('s2', 'x', 'S2')])];
  assert.equal(validarEleccion(g2, ['s1'], hoy), 'Elige al menos 2 en Salsas.');
  const g3 = [grupo('x', 'Salsas', 0, 3, 0, [op('s1', 'x', 'S1', { isAvailable: false })])];
  assert.equal(validarEleccion(g3, ['s1'], hoy), '«S1» no hay hoy.');
  assert.equal(validarEleccion(g, ['moro', 'pollo'], '2026-12-02'), null, 'agotado solo ese día');
});
test('el plato se reparte entre estaciones', () => {
  const el = [{ name: 'Moro', stationId: null }, { name: 'Chivo', stationId: 'parrilla' }];
  assert.deepEqual(estacionesDelPlato('cocina', el, 'Plato del día'), [
    { stationId: 'cocina', parts: ['Plato del día', 'Moro'] },
    { stationId: 'parrilla', parts: ['Chivo'] },
  ]);
  assert.deepEqual(estacionesDelPlato(null, [{ name: 'Chivo', stationId: 'parrilla' }], 'Plato'),
    [{ stationId: 'parrilla', parts: ['Chivo'] }]);
  assert.deepEqual(estacionesDelPlato(null, [], 'Jugo'), [{ stationId: null, parts: ['Jugo'] }]);
  assert.deepEqual(estacionesDelPlato('cocina', [{ name: 'Chivo', stationId: 'parrilla' }], 'Plato'), [
    { stationId: 'cocina', parts: ['Plato'] },
    { stationId: 'parrilla', parts: ['Chivo'] },
  ]);
});
test('color del tiempo', () => {
  const s = { warnMinutes: 10, lateMinutes: 20 };
  assert.equal(colorDelTiempo(9, s), 'normal');
  assert.equal(colorDelTiempo(10, s), 'warn');
  assert.equal(colorDelTiempo(20, s), 'late');
});
test('pedido activo y estado de la mesa', () => {
  assert.equal(pedidoActivo({ status: 'paid' }, [{ status: 'delivered' }, { status: 'void' }]), false);
  assert.equal(pedidoActivo({ status: 'paid' }, [{ status: 'in_kitchen' }]), true);
  assert.equal(pedidoActivo({ status: 'open' }, []), true);
  assert.equal(pedidoActivo({ status: 'cancelled' }, [{ status: 'pending' }]), false);
  assert.equal(estadoDeLaMesa({ activo: true, items: [{ status: 'ready' }, { status: 'in_kitchen' }] }), 'ready');
  assert.equal(estadoDeLaMesa({ activo: true, items: [{ status: 'in_kitchen' }] }), 'busy');
  assert.equal(estadoDeLaMesa({ activo: false, items: [{ status: 'ready' }] }), 'free');
  assert.equal(estadoDeLaMesa(null), 'free');
});
test('etiquetas', () => {
  assert.deepEqual(Object.values(ORDER_TYPE_LABEL), ['Mesa', 'Mostrador', 'Para llevar', 'Delivery', 'Habitación']);
  assert.deepEqual(Object.values(ITEM_STATUS_LABEL), ['Por enviar', 'En cocina', 'Listo', 'Entregado', 'Anulado']);
});

// ── Módulo ───────────────────────────────────────────────────────────────────
import { resolveEnabledModules, moduleForRoute } from '../../src/lib/modules.ts';

test('el módulo Restaurante nace apagado y manda sus rutas', () => {
  assert.equal(resolveEnabledModules([]).has('restaurant'), false);
  assert.equal(resolveEnabledModules([{ module_key: 'restaurant', enabled: true }]).has('restaurant'), true);
  assert.equal(moduleForRoute('/restaurante'), 'restaurant');
  assert.equal(moduleForRoute('/restaurante/cocina'), 'restaurant');
  assert.equal(moduleForRoute('/reports/camareros'), 'restaurant');
  assert.equal(moduleForRoute('/reports/platos-anulados'), 'restaurant');
  assert.equal(moduleForRoute('/reports/propina-legal'), 'restaurant');
  assert.equal(moduleForRoute('/reports/cocina'), 'restaurant');
  assert.equal(moduleForRoute('/reports/sales-summary'), 'reports');
});

// ── Permisos ─────────────────────────────────────────────────────────────────
import { PERMISSION_RESOURCES, RESOURCE_MODULE, actionsFor } from '../../src/lib/permissions.ts';

test('quitar el 10 % tiene su permiso, del módulo, con la acción que pide la base', () => {
  assert.equal(PERMISSION_RESOURCES.find((r) => r.key === 'restaurant-tip')?.label, 'Restaurante: quitar el 10 % de ley');
  assert.equal(RESOURCE_MODULE['restaurant-tip'], 'restaurant');
  assert.deepEqual(actionsFor('restaurant-tip'), ['edit']);
});

// ── Reporte de camareros ─────────────────────────────────────────────────────
import { porCamarero, repartoDePropina } from '../../src/lib/restaurante.ts';

test('porCamarero: base sin ITBIS, anuladas fuera, sin camarero y orden', () => {
  const venta = (total, itbisAmount, cancelled = false) => ({ total, itbisAmount, cancelled });
  const r = porCamarero([
    { staffId: 'juan', commissionRate: 5, sale: venta(1180, 180) },
    { staffId: 'juan', commissionRate: 5, sale: venta(500, 0) },
    { staffId: 'juan', commissionRate: 5, sale: venta(1000, 0, true) },
    { staffId: null, commissionRate: null, sale: venta(300, 0) },
    { staffId: 'ana', commissionRate: null, sale: venta(2000, 0) },
  ]);
  assert.deepEqual(r, [
    { staffId: 'ana', pedidos: 1, vendido: 2000, comision: 0 },
    { staffId: 'juan', pedidos: 2, vendido: 1500, comision: 75 },
    { staffId: null, pedidos: 1, vendido: 300, comision: 0 },
  ]);
});

test('porCamarero: la propina legal no comisiona', () => {
  assert.deepEqual(
    porCamarero([{ staffId: 'juan', commissionRate: 5, sale: { total: 448, itbisAmount: 63, propinaLegal: 35, cancelled: false } }]),
    [{ staffId: 'juan', pedidos: 1, vendido: 350, comision: 17.5 }],
  );
});

test('repartoDePropina: lo que generó cada camarero, sin anuladas ni pedidos sin el 10 %', () => {
  assert.deepEqual(repartoDePropina([
    { staffId: 'juan', propina: 35, cancelled: false },
    { staffId: null, propina: 12.5, cancelled: false },
    { staffId: 'juan', propina: 30, cancelled: false },
    { staffId: 'juan', propina: 40, cancelled: true },
    { staffId: 'ana', propina: 0, cancelled: false },
    { staffId: 'ana', propina: 80.1, cancelled: false },
    { staffId: 'ana', propina: 0.2, cancelled: false },
  ]), [
    { staffId: 'ana', pedidos: 2, propina: 80.3 },
    { staffId: 'juan', pedidos: 2, propina: 65 },
    { staffId: null, pedidos: 1, propina: 12.5 },
  ]);
  assert.deepEqual(repartoDePropina([]), []);
});

// ── Pantalla de turnos ───────────────────────────────────────────────────────
import { turnosDePedidos } from '../../src/lib/restaurante.ts';

test('turnosDePedidos: preparando, listos y lo que no sale', () => {
  const ped = (id, number, orderType = 'counter', extra = {}) => ({ id, number, orderType, status: 'open', businessDate: '2026-12-07', ...extra });
  const it = (status, sentAt, readyAt) => ({ status, sentAt: sentAt && new Date(sentAt), readyAt: readyAt && new Date(readyAt) });
  const orders = [
    ped('a', 1, 'counter', { customerName: 'Ana' }),
    ped('b', 2, 'takeout'),
    ped('c', 3),
    ped('d', 4),
    ped('e', 5, 'table'),
    ped('f', 6),
    ped('g', 7),
    ped('h', 8, 'counter', { status: 'cancelled' }),
    ped('i', 9, 'counter', { status: 'paid' }),
  ];
  const items = new Map([
    ['a', [it('in_kitchen', '2026-12-07T10:05:00Z'), it('in_kitchen', '2026-12-07T10:00:00Z'), it('ready', '2026-12-07T10:00:00Z', '2026-12-07T10:09:00Z')]],
    ['b', [it('ready', '2026-12-07T10:00:00Z', '2026-12-07T10:10:00Z'), it('ready', '2026-12-07T10:00:00Z', '2026-12-07T10:12:00Z')]],
    ['c', [it('ready', '2026-12-07T10:00:00Z', '2026-12-07T10:20:00Z'), it('delivered', '2026-12-07T10:00:00Z', '2026-12-07T10:15:00Z')]],
    ['d', [it('delivered', '2026-12-07T10:00:00Z', '2026-12-07T10:15:00Z')]],
    ['e', [it('in_kitchen', '2026-12-07T10:00:00Z')]],
    ['f', [it('pending')]],
    ['g', [it('void', '2026-12-07T10:00:00Z'), it('ready', '2026-12-07T10:00:00Z', '2026-12-07T10:30:00Z')]],
    ['h', [it('in_kitchen', '2026-12-07T10:00:00Z')]],
    ['i', [it('in_kitchen', '2026-12-07T10:30:00Z')]],
  ]);
  const r = turnosDePedidos(orders, items, '2026-12-07', new Date('2026-12-07T10:40:00Z'));
  assert.deepEqual(r.preparando.map((t) => t.numero), [1, 9]);
  assert.equal(r.preparando[0].nombre, 'Ana');
  assert.equal(r.preparando[1].nombre, null);
  assert.equal(r.preparando[0].desde.toISOString(), '2026-12-07T10:00:00.000Z');
  assert.deepEqual(r.listos.map((t) => t.numero), [7, 3, 2]);
  assert.equal(r.listos[2].desde.toISOString(), '2026-12-07T10:12:00.000Z');
  assert.equal(r.listos[0].orderId, 'g');
});

test('turnosDePedidos: los de hoy, y los de ayer solo si su hora fue hace menos de 3 h (el #2 de ayer no sale junto al #2 de hoy)', () => {
  const ped = (id, number, businessDate, status = 'paid') => ({ id, number, orderType: 'counter', status, businessDate });
  const it = (status, sentAt, readyAt) => ({ status, sentAt: new Date(sentAt), readyAt: readyAt && new Date(readyAt) });
  // Ahora: 2026-12-07 a las 12:30 a. m. de RD (04:30 UTC).
  const ahora = new Date('2026-12-07T04:30:00Z');
  const orders = [
    ped('ayer-cocina-1h', 41, '2026-12-06', 'open'),   // enviado a las 11:30 p. m.
    ped('ayer-listo-1h', 40, '2026-12-06'),            // listo a las 11:30 p. m.
    ped('ayer-cocina-4h', 5, '2026-12-06', 'open'),    // enviado a las 8:30 p. m.
    ped('ayer-listo-4h', 2, '2026-12-06'),             // listo a las 8:30 p. m.
    ped('hoy-listo', 2, '2026-12-07'),
    ped('hoy-cocina', 3, '2026-12-07', 'open'),
  ];
  const items = new Map([
    ['ayer-cocina-1h', [it('in_kitchen', '2026-12-07T03:30:00Z')]],
    ['ayer-listo-1h', [it('ready', '2026-12-07T03:00:00Z', '2026-12-07T03:30:00Z')]],
    ['ayer-cocina-4h', [it('in_kitchen', '2026-12-07T00:30:00Z')]],
    ['ayer-listo-4h', [it('ready', '2026-12-06T23:00:00Z', '2026-12-07T00:30:00Z')]],
    ['hoy-listo', [it('ready', '2026-12-07T04:10:00Z', '2026-12-07T04:20:00Z')]],
    // De hoy con la hora de hace más de 3 h: a los de hoy no se les mira la hora.
    ['hoy-cocina', [it('in_kitchen', '2026-12-06T20:00:00Z')]],
  ]);
  const r = turnosDePedidos(orders, items, '2026-12-07', ahora);
  assert.deepEqual(r.listos.map((t) => t.orderId), ['hoy-listo', 'ayer-listo-1h']);
  assert.deepEqual(r.preparando.map((t) => t.orderId), ['hoy-cocina', 'ayer-cocina-1h']);
  // Visto todavía el día anterior (11:55 p. m.), salen todos los de ese día, como antes.
  const deAyer = orders.filter((o) => o.businessDate === '2026-12-06');
  const antes = turnosDePedidos(deAyer, items, '2026-12-06', new Date('2026-12-07T03:55:00Z'));
  assert.deepEqual(antes.listos.map((t) => t.orderId), ['ayer-listo-1h', 'ayer-listo-4h']);
  assert.deepEqual(antes.preparando.map((t) => t.orderId), ['ayer-cocina-4h', 'ayer-cocina-1h']);
});

test('nombreBaseDelPlato quita las opciones del nombre', () => {
  assert.equal(nombreBaseDelPlato('Plato del día (Moro, Res)', [{ name: 'Moro' }, { name: 'Res' }]), 'Plato del día');
  assert.equal(nombreBaseDelPlato('Refresco', []), 'Refresco');
  assert.equal(nombreBaseDelPlato('Pollo (asado)', [{ name: 'Moro' }]), 'Pollo (asado)');
});
test('lineasDelTicket no repite opciones y dice de qué plato es una parte suelta', () => {
  const item = { name: 'Plato del día (Moro, Chivo)', options: [{ name: 'Moro' }, { name: 'Chivo' }] };
  assert.deepEqual(lineasDelTicket(['Plato del día', 'Moro'], item), { lineas: ['Plato del día', 'Moro'], de: null, aparte: ['Chivo'] });
  assert.deepEqual(lineasDelTicket(['Chivo'], item), { lineas: ['Chivo'], de: 'Plato del día', aparte: [] });
  assert.deepEqual(lineasDelTicket(['Refresco'], { name: 'Refresco', options: [] }), { lineas: ['Refresco'], de: null, aparte: [] });
});
test('lineasDelTicket: el ticket principal dice qué opciones van aparte, en su orden', () => {
  const item = {
    name: 'Plato del día (Moro, Chivo, Habichuela, Tostones)',
    options: [{ name: 'Moro' }, { name: 'Chivo' }, { name: 'Habichuela' }, { name: 'Tostones' }],
  };
  // Chivo va a Parrilla y Tostones a Freidora; el resto, con el plato.
  assert.deepEqual(lineasDelTicket(['Plato del día', 'Moro', 'Habichuela'], item), {
    lineas: ['Plato del día', 'Moro', 'Habichuela'], de: null, aparte: ['Chivo', 'Tostones'],
  });
  // Todo en la misma estación: nada aparte.
  assert.deepEqual(lineasDelTicket(['Plato del día', 'Moro', 'Chivo', 'Habichuela', 'Tostones'], item).aparte, []);
  // El ticket de otra estación no lleva «Aparte»: ya dice de qué plato es.
  assert.deepEqual(lineasDelTicket(['Chivo'], item), { lineas: ['Chivo'], de: 'Plato del día', aparte: [] });
});

test('mesasDelPedido: la principal y las unidas, como el encabezado', () => {
  const places = [{ id: 'm3', name: 'Mesa 3' }, { id: 'm4', name: 'Mesa 4' }, { id: 'm5', name: 'Terraza' }];
  assert.equal(mesasDelPedido({ placeId: 'm3', joinedPlaceIds: [] }, places), 'Mesa 3');
  assert.equal(mesasDelPedido({ placeId: 'm3', joinedPlaceIds: ['m4', 'm5'] }, places), 'Mesa 3 + Mesa 4 + Terraza');
  assert.equal(mesasDelPedido({ placeId: null, joinedPlaceIds: ['m4'] }, places), 'Mesa 4');
  assert.equal(mesasDelPedido({ placeId: null, joinedPlaceIds: [] }, places), null);
  assert.equal(mesasDelPedido({ placeId: 'zz', joinedPlaceIds: ['m4'] }, places), 'Mesa + Mesa 4');
  assert.equal(nombreDeMesa(places, 'm5'), 'Terraza');
  assert.equal(nombreDeMesa([], 'm5'), 'Mesa');
  assert.equal(rutaDelPedido('abc'), '/restaurante/pedido?id=abc');
});

// ── Cargar a la habitación ──────────────────────────────────────────────────

const mesasDeHotel = [{ id: 'm3', name: 'Mesa 3' }, { id: 'm4', name: 'Mesa 4' }];
const sinMesa = { placeId: null, joinedPlaceIds: [], orderType: 'counter', status: 'open' };

test('pedidoActivo: uno cargado sigue activo mientras le quede algo por entregar', () => {
  const cargado = { status: 'room_charged' };
  assert.equal(pedidoActivo(cargado, [{ status: 'delivered' }, { status: 'ready' }]), true);
  assert.equal(pedidoActivo(cargado, [{ status: 'pending' }]), true);
  assert.equal(pedidoActivo(cargado, [{ status: 'delivered' }, { status: 'void' }]), false);
});

test('la mesa de un pedido cargado se comporta como la de uno cobrado', () => {
  for (const items of [[{ status: 'ready' }], [{ status: 'in_kitchen' }], [{ status: 'delivered' }]]) {
    const mesa = (status) => estadoDeLaMesa({ activo: pedidoActivo({ status }, items), items });
    assert.equal(mesa('room_charged'), mesa('paid'));
  }
});

test('lugarDelPedido: «Hab. 102» en servicio al cuarto y en uno cargado sin mesa', () => {
  assert.equal(lugarDelPedido({ ...sinMesa, orderType: 'room' }, mesasDeHotel, '102'), 'Hab. 102');
  assert.equal(lugarDelPedido({ ...sinMesa, status: 'room_charged' }, mesasDeHotel, '102'), 'Hab. 102');
  // Servicio al cuarto ya cobrado: sigue siendo de su habitación.
  assert.equal(lugarDelPedido({ ...sinMesa, orderType: 'room', status: 'paid' }, mesasDeHotel, '102'), 'Hab. 102');
  // Cargado desde su mesa: la mesa, como uno cobrado.
  assert.equal(lugarDelPedido({ ...sinMesa, placeId: 'm3', status: 'room_charged' }, mesasDeHotel, '102'), 'Mesa 3');
  // Sin el número todavía, la etiqueta no queda vacía.
  assert.equal(lugarDelPedido({ ...sinMesa, status: 'room_charged' }, mesasDeHotel, undefined), 'Habitación');
  // Lo de siempre no cambia.
  assert.equal(lugarDelPedido(sinMesa, mesasDeHotel, undefined), null);
  assert.equal(lugarDelPedido({ ...sinMesa, placeId: 'm3', joinedPlaceIds: ['m4'] }, mesasDeHotel), 'Mesa 3 + Mesa 4');
  assert.equal(habitacionDelPedido(sinMesa, '102'), null);
});

test('pagado con la habitación y sin mesa, con platos en cocina, sigue diciendo «Hab. 102»', () => {
  const pagado = { ...sinMesa, status: 'paid', hotelStayId: 's1' };
  assert.equal(lugarDelPedido(pagado, mesasDeHotel, '102'), 'Hab. 102');
  // Regresado o reabierto, la base le borra la habitación.
  assert.equal(lugarDelPedido({ ...pagado, status: 'open', hotelStayId: null }, mesasDeHotel, '102'), null);
});

test('qué va arriba y qué va en «Cargados a habitaciones»', () => {
  const entregado = [{ status: 'delivered' }, { status: 'void' }];
  const porEntregar = [{ status: 'delivered' }, { status: 'ready' }];
  const grupo = (status, items, anulada = false) => grupoDelPedido({ status }, items, anulada);
  assert.equal(grupo('room_charged', porEntregar), 'activo');
  assert.equal(grupo('room_charged', entregado), 'cargado');
  // En RD$0 o sin platos vivos sigue a mano.
  assert.equal(grupo('room_charged', []), 'cargado');
  // Lo de siempre no cambia.
  assert.equal(grupo('open', entregado), 'activo');
  assert.equal(grupo('paid', porEntregar), 'activo');
  assert.equal(grupo('paid', entregado), null);
  assert.equal(grupo('paid', entregado, true), 'activo');
  assert.equal(grupo('cancelled', porEntregar), null);
});

test('los pedidos que se consultan: cargados, solo los de los últimos 30 días', () => {
  assert.equal(
    filtroDePedidos(new Date('2026-12-24T02:00:00Z')),
    'status.eq.open,'
    + 'and(status.eq.room_charged,room_charged_at.gte."2026-11-24T02:00:00.000Z"),'
    // Ayer en hora de RD (a esa hora en RD todavía es 23).
    + 'and(status.eq.paid,business_date.gte.2026-12-22)',
  );
});

test('la hora en que se cargó, en hora de RD; otro día lleva la fecha', () => {
  const ahora = new Date('2026-12-24T23:00:00Z');
  const hoy = momentoDeCarga(new Date('2026-12-24T19:05:00Z'), ahora);
  assert.match(hoy, /^3:05/);
  assert.match(momentoDeCarga(new Date('2026-12-22T19:05:00Z'), ahora), /^22\/12 3:05/);
});

test('los textos de la habitación, con y sin número', () => {
  assert.equal(conHabitacion('Cargado a la habitación', '102'), 'Cargado a la habitación 102');
  assert.equal(conHabitacion('Cargado a la habitación', undefined), 'Cargado a la habitación');
  assert.equal(estadoDelPedidoEnTexto('open'), 'Por cobrar');
  assert.equal(estadoDelPedidoEnTexto('paid'), 'Cobrado');
  assert.equal(estadoDelPedidoEnTexto('room_charged', '102'), 'Cargado a la habitación 102');
  assert.equal(ORDER_TYPE_LABEL.room, 'Habitación');
});

test('tiposDisponibles ofrece «Habitación» solo con el tipo encendido y Hotel activo', () => {
  const s = { orderTypes: ['table', 'counter', 'room'], usesTables: true };
  assert.deepEqual(tiposDisponibles(s, true), ['table', 'counter', 'room']);
  assert.deepEqual(tiposDisponibles(s, false), ['table', 'counter']);
  assert.deepEqual(tiposDisponibles({ ...s, orderTypes: ['counter'] }, true), ['counter']);
  assert.deepEqual(tiposDisponibles({ ...s, usesTables: false }, false), ['counter']);
});

test('en Configuración «Habitación» solo sale con Hotel', () => {
  assert.deepEqual(tiposQueSeConfiguran(false), ['table', 'counter', 'takeout', 'delivery']);
  assert.deepEqual(tiposQueSeConfiguran(true), ['table', 'counter', 'takeout', 'delivery', 'room']);
});

test('las habitaciones van en orden natural y se buscan por número o nombre', () => {
  const lista = [
    { stayId: 'a', habitacion: '10', huesped: 'José Peña' },
    { stayId: 'b', habitacion: '2', huesped: null },
    { stayId: 'c', habitacion: '102', huesped: 'Ana Ruiz' },
  ];
  const nums = (l) => l.map((h) => h.habitacion);
  assert.deepEqual(nums(ordenarHabitaciones(lista)), ['2', '10', '102']);
  assert.deepEqual(nums(lista), ['10', '2', '102']);
  assert.deepEqual(nums(buscarHabitaciones(lista, '10')), ['10', '102']);
  assert.deepEqual(nums(buscarHabitaciones(lista, ' jose pena ')), ['10']);
  assert.deepEqual(nums(buscarHabitaciones(lista, '')), ['10', '2', '102']);
  assert.deepEqual(buscarHabitaciones(lista, 'zzz'), []);
  assert.equal(textoDeHabitacion(lista[2]), '102 · Ana Ruiz');
  assert.equal(textoDeHabitacion(lista[1]), '2 · Sin nombre');
});
