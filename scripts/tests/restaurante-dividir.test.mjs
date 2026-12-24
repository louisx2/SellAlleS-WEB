// Restaurante: lo pagado y lo que falta de una cuenta que se cobra en varias partes.
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  pagadoPorPlato, faltaPorPlato, faltaAlgo, hayPartesCobradas, sumaDeVentas, parteIgual, validarParte,
  partesQueQuedan, ventasDelPedido, hayQueCargar, cobroConHabitacion, PEDIDO_CON_VENTAS, LINEAS_DE_LA_HABITACION,
} from '../../src/lib/restaurante-dividir.ts';

const viva = (lineas, total = 0) => ({ cancelled: false, lineas, totals: { subtotal: total, itbisAmount: 0, propinaLegal: 0, total } });
const anulada = (lineas, total = 0) => ({ ...viva(lineas, total), cancelled: true });
const items = [
  { id: 'a', status: 'delivered', quantity: 4 },
  { id: 'b', status: 'ready', quantity: 4 },
  { id: 'c', status: 'void', quantity: 1 },
];

test('pagado y falta cuentan solo las ventas vivas', () => {
  const ventas = [viva([{ itemId: 'a', quantity: 1.33 }]), anulada([{ itemId: 'b', quantity: 4 }]), viva([{ itemId: 'a', quantity: 0.67 }])];
  assert.deepEqual([...pagadoPorPlato(ventas)], [['a', 2]]);
  assert.deepEqual([...faltaPorPlato(items, ventas)], [['a', 2], ['b', 4]]);
  assert.equal(faltaAlgo(items, ventas), true);
  assert.equal(faltaAlgo(items, [viva([{ itemId: 'a', quantity: 4 }, { itemId: 'b', quantity: 4 }])]), false);
  assert.equal(hayPartesCobradas([anulada([])]), false);
  assert.equal(hayPartesCobradas([anulada([]), viva([])]), true);
});

test('pagadoPorPlato resta lo devuelto', () => {
  const ventas = [
    viva([{ itemId: 'a', quantity: 1, returnedQuantity: 1 }]),
    viva([{ itemId: 'a', quantity: 1 }]),
  ];
  assert.deepEqual([...pagadoPorPlato(ventas)], [['a', 1]]);
  // Sin devoluciones da lo mismo de siempre.
  assert.deepEqual([...pagadoPorPlato([viva([{ itemId: 'a', quantity: 2 }])])], [['a', 2]]);
});

test('sumaDeVentas suma solo las vivas', () => {
  assert.deepEqual(sumaDeVentas([viva([], 399.5), anulada([], 100), viva([], 399)]),
    { subtotal: 798.5, itbisAmount: 0, propinaLegal: 0, total: 798.5 });
});

test('sumaDeVentas resta lo devuelto de cada venta viva', () => {
  const conTodo = (total, itbis, propina, devuelto) => ({
    cancelled: false, lineas: [],
    totals: { subtotal: total - itbis - propina, itbisAmount: itbis, propinaLegal: propina, total },
    devuelto,
  });
  // Plato A (100) cobrado en la parte 1 y devuelto; plato B (100) en la parte 2.
  const parte1 = conTodo(129.99, 18, 10, { subtotal: 101.99, itbisAmount: 18, propinaLegal: 10, total: 129.99 });
  const parte2 = conTodo(129.99, 18, 10, { subtotal: 0, itbisAmount: 0, propinaLegal: 0, total: 0 });
  assert.deepEqual(sumaDeVentas([parte1]), { subtotal: 0, itbisAmount: 0, propinaLegal: 0, total: 0 });
  assert.deepEqual(sumaDeVentas([parte1, parte2]), { subtotal: 101.99, itbisAmount: 18, propinaLegal: 10, total: 129.99 });
  // Una parte a medias: 1 de 3 a 100 devuelto.
  const aMedias = conTodo(300, 0, 0, { subtotal: 100, itbisAmount: 0, propinaLegal: 0, total: 100 });
  assert.deepEqual(sumaDeVentas([aMedias]), { subtotal: 200, itbisAmount: 0, propinaLegal: 0, total: 200 });
  // Lo devuelto de una venta anulada no cuenta (la venta ya no cuenta).
  assert.deepEqual(sumaDeVentas([{ ...aMedias, cancelled: true }]), { subtotal: 0, itbisAmount: 0, propinaLegal: 0, total: 0 });
  // Sin devoluciones (devuelto en 0 o sin el campo), lo mismo de siempre.
  const sinDevolver = conTodo(300, 0, 0, { subtotal: 0, itbisAmount: 0, propinaLegal: 0, total: 0 });
  assert.deepEqual(sumaDeVentas([sinDevolver]), sumaDeVentas([{ ...sinDevolver, devuelto: undefined }]));
  assert.deepEqual(sumaDeVentas([sinDevolver]), { subtotal: 300, itbisAmount: 0, propinaLegal: 0, total: 300 });
});

test('parteIgual: casi iguales, la última cuadra', () => {
  assert.deepEqual(parteIgual([{ itemId: 'a', falta: 4, precio: 250 }, { itemId: 'b', falta: 4, precio: 50 }], 3),
    [{ itemId: 'a', quantity: 1.33 }, { itemId: 'b', quantity: 1.34 }]);
  assert.deepEqual(parteIgual([{ itemId: 'a', falta: 2.67, precio: 250 }, { itemId: 'b', falta: 2.66, precio: 50 }], 2),
    [{ itemId: 'a', quantity: 1.33 }, { itemId: 'b', quantity: 1.33 }]);
  assert.deepEqual(parteIgual([{ itemId: 'a', falta: 1.34, precio: 250 }, { itemId: 'b', falta: 1.33, precio: 50 }], 1),
    [{ itemId: 'a', quantity: 1.34 }, { itemId: 'b', quantity: 1.33 }]);
  assert.deepEqual(parteIgual([{ itemId: 'a', falta: 0.02, precio: 300 }], 3), [{ itemId: 'a', quantity: 0.01 }]);
  assert.deepEqual(parteIgual([{ itemId: 'a', falta: 0.01, precio: 300 }], 5), []);
  assert.deepEqual(parteIgual([{ itemId: 'a', falta: 0, precio: 300 }, { itemId: 'b', falta: 1, precio: 60 }], 2),
    [{ itemId: 'b', quantity: 0.5 }]);
});

test('validarParte', () => {
  const falta = new Map([['a', 2], ['b', 0.5]]);
  assert.equal(validarParte([{ itemId: 'a', quantity: 1 }, { itemId: 'b', quantity: 0.5 }], falta), null);
  assert.equal(validarParte([], falta), 'Elige al menos un plato.');
  assert.equal(validarParte([{ itemId: 'a', quantity: 0 }], falta), 'Elige al menos un plato.');
  assert.equal(validarParte([{ itemId: 'a', quantity: 0.333 }], falta), 'La DGII acepta 2 decimales en la cantidad.');
  assert.equal(validarParte([{ itemId: 'a', quantity: 2.01 }], falta), 'Esa cantidad pasa de lo que falta.');
  assert.equal(validarParte([{ itemId: 'z', quantity: 1 }], falta), 'Esa cantidad pasa de lo que falta.');
});

test('partesQueQuedan: la última parte no se vuelve a dividir', () => {
  assert.equal(partesQueQuedan(3), 2);
  assert.equal(partesQueQuedan(2), 1);
  assert.equal(partesQueQuedan(1), null);
});

// ── Cargar a la habitación ──────────────────────────────────────────────────

// La fila como la trae PEDIDO_CON_VENTAS: las ventas del Restaurante en `sales` y, de la factura
// de la habitación, el reparto del pedido con las líneas de la factura.
const linea = (id, plato, orden, quantity, returned = 0) => ({
  id, restaurant_item_id: plato, quantity, returned_quantity: returned,
  restaurant_order_items: orden ? { order_id: orden } : null,
});
const factura = (cancelled_at = null, extra = []) => ({
  id: 'f1', ncf: 'E320000000001', created_at: '2026-12-24T15:00:00Z', cancelled_at,
  sale_items: [linea('l1', 'a', 'o1', 4), linea('l2', 'b', 'o1', 4), ...extra],
});
const reparto = (sales) => ({
  subtotal: '800.00', itbis_amount: '144.00', propina_legal: '80.00', total: '1024.00',
  returned_subtotal: '0.00', returned_itbis: '0.00', returned_propina: '0.00', returned_total: '0.00', sales,
});
const platos = [{ id: 'a', status: 'delivered', quantity: 4 }, { id: 'b', status: 'ready', quantity: 4 }];

test('las ventas del pedido traen la de la habitación, con lo suyo y nada más', () => {
  // Las noches (sin plato) y los platos de otro pedido van en la misma factura.
  const otros = [linea('noche', null, null, 1), linea('ajeno', 'z', 'o2', 2)];
  const [v, ...resto] = ventasDelPedido({ id: 'o1', sales: [], restaurant_room_sales: [reparto(factura(null, otros))] });
  assert.equal(resto.length, 0);
  assert.equal(v.habitacion, true);
  assert.equal(v.id, 'f1');
  assert.equal(v.ncf, 'E320000000001');
  assert.equal(v.cancelled, false);
  assert.deepEqual(v.totals, { subtotal: 800, itbisAmount: 144, propinaLegal: 80, total: 1024 });
  assert.deepEqual(v.devuelto, { subtotal: 0, itbisAmount: 0, propinaLegal: 0, total: 0 });
  assert.deepEqual(v.lineas, [
    { itemId: 'a', quantity: 4, saleItemId: 'l1', returnedQuantity: 0 },
    { itemId: 'b', quantity: 4, saleItemId: 'l2', returnedQuantity: 0 },
  ]);
  assert.equal(sumaDeVentas([v]).total, 1024);
});

test('pagado con la habitación no falta nada; con esa venta anulada, sí', () => {
  const de = (cancelled) => ventasDelPedido({ id: 'o1', restaurant_room_sales: [reparto(factura(cancelled))] });
  assert.equal(faltaAlgo(platos, de(null)), false);
  assert.deepEqual(cobroConHabitacion(de(null)), {
    todo: true, comprobantes: [{ id: 'f1', ncf: 'E320000000001', habitacion: true, total: 1024 }],
  });
  assert.equal(faltaAlgo(platos, de('2026-12-24T16:00:00Z')), true);
  assert.equal(cobroConHabitacion(de('2026-12-24T16:00:00Z')), undefined);
});

test('una parte en el Restaurante y el resto con la habitación: los dos comprobantes, cada uno con lo suyo', () => {
  const caja = {
    id: 'v1', ncf: 'E320000000000', created_at: '2026-12-24T12:00:00Z', cancelled_at: null,
    subtotal: 100, itbis_amount: 18, propina_legal: 0, total: 118, returned_total: 18, sale_items: [],
  };
  const ventas = ventasDelPedido({ id: 'o1', sales: [caja], restaurant_room_sales: [reparto(factura())] });
  assert.deepEqual(cobroConHabitacion(ventas), {
    todo: false,
    comprobantes: [
      { id: 'v1', ncf: 'E320000000000', habitacion: false, total: 100 },
      { id: 'f1', ncf: 'E320000000001', habitacion: true, total: 1024 },
    ],
  });
  // Anulada la del Restaurante, todo lo vivo es de la habitación; sin habitación no hay nada que decir.
  assert.equal(cobroConHabitacion(ventasDelPedido({
    id: 'o1', sales: [{ ...caja, cancelled_at: '2026-12-24T13:00:00Z' }], restaurant_room_sales: [reparto(factura())],
  })).todo, true);
  assert.equal(cobroConHabitacion(ventasDelPedido({ id: 'o1', sales: [caja] })), undefined);
});

// ── La consulta y lo que se lee de ella ─────────────────────────────────────

/** El `select` de PostgREST como árbol: columna → true, embed → su árbol. */
function arbol(select) {
  const t = {};
  let nivel = 0, desde = 0;
  const partes = [];
  [...select].forEach((c, i) => {
    if (c === '(') nivel += 1;
    else if (c === ')') nivel -= 1;
    else if (c === ',' && nivel === 0) { partes.push(select.slice(desde, i)); desde = i + 1; }
  });
  partes.push(select.slice(desde));
  for (const p of partes.map((x) => x.trim())) {
    const m = p.match(/^(\w+)\((.*)\)$/s);
    if (m) t[m[1]] = arbol(m[2]); else t[p] = true;
  }
  return t;
}

test('PEDIDO_CON_VENTAS trae todo lo que lee ventasDelPedido', () => {
  const leidas = new Set();
  const faltan = new Set();
  // Una fila con lo que la consulta pide, que apunta qué se le lee.
  const fila = (t, ruta) => new Proxy(
    Object.fromEntries(Object.entries(t).filter(([k]) => k !== '*').map(([k, v]) => [k,
      v === true ? (k === 'order_id' || k === 'id' ? 'o1' : k === 'cancelled_at' ? null : 1)
        : k === 'restaurant_order_items' || (k === 'sales' && ruta) ? fila(v, `${ruta}${k}.`) : [fila(v, `${ruta}${k}.`)],
    ])),
    {
      get(o, k) {
        if (typeof k === 'string') {
          leidas.add(`${ruta}${k}`);
          if (!(k in o) && !(ruta === '' && k === 'id')) faltan.add(`${ruta}${k}`);
        }
        return o[k];
      },
    },
  );
  const consulta = arbol(PEDIDO_CON_VENTAS);
  assert.equal(ventasDelPedido(fila(consulta, '')).length, 2);
  assert.deepEqual([...faltan], []);
  // Que de verdad se haya recorrido la factura de la habitación.
  for (const k of ['restaurant_room_sales.returned_propina', 'restaurant_room_sales.sales.ncf',
    'restaurant_room_sales.sales.sale_items.restaurant_order_items.order_id', 'sales.sale_items.returned_quantity']) {
    assert.ok(leidas.has(k), k);
  }
  // El filtro de las líneas apunta a un embed y una columna que la consulta trae.
  const columna = LINEAS_DE_LA_HABITACION.split('.').reduce((t, k) => t?.[k], consulta);
  assert.equal(columna, true);
});

test('las ventas del Restaurante y las de la habitación van juntas, por fecha', () => {
  const caja = {
    id: 'v1', ncf: null, created_at: '2026-12-24T12:00:00Z', cancelled_at: null,
    subtotal: 100, itbis_amount: 18, propina_legal: 0, total: 118,
    sale_items: [{ id: 'x1', restaurant_item_id: 'a', quantity: 1 }],
  };
  const ventas = ventasDelPedido({ id: 'o1', sales: [caja], restaurant_room_sales: [reparto(factura())] });
  assert.deepEqual(ventas.map((v) => [v.id, !!v.habitacion]), [['v1', false], ['f1', true]]);
  assert.equal('habitacion' in ventas[0], false);
  // Sin reparto (o sin poder leer la factura) queda como antes.
  assert.deepEqual(ventasDelPedido({ id: 'o1', sales: [caja] }), ventas.slice(0, 1));
  assert.deepEqual(ventasDelPedido({ id: 'o1', restaurant_room_sales: [reparto(null)] }), []);
});

test('lo devuelto se lee de donde toca: del reparto en la habitación y de la venta en la caja', () => {
  const devuelto = { returned_subtotal: '100.00', returned_itbis: '18.00', returned_propina: '10.00', returned_total: '128.00' };
  const esperado = { subtotal: 100, itbisAmount: 18, propinaLegal: 10, total: 128 };
  // En la factura de la habitación manda el reparto, aunque la venta diga otra cosa.
  const room = ventasDelPedido({
    id: 'o1', restaurant_room_sales: [{ ...reparto({ ...factura(), total: 9999, returned_total: 5000 }), ...devuelto }],
  })[0];
  assert.deepEqual(room.devuelto, esperado);
  assert.equal(room.totals.total, 1024);
  const caja = ventasDelPedido({
    id: 'o1', sales: { id: 'v1', created_at: '2026-12-24T12:00:00Z', subtotal: 200, itbis_amount: 36, propina_legal: 20, total: 256, ...devuelto },
  })[0];
  assert.deepEqual(caja.devuelto, esperado);
  assert.deepEqual(sumaDeVentas([caja]), esperado);
});

test('hay algo que cargar solo si lo que falta suma más de RD$0', () => {
  const con = (status, quantity, unitPrice, id = 'a') => ({ id, status, quantity, unitPrice });
  assert.equal(hayQueCargar([con('ready', 2, 100)], []), true);
  assert.equal(hayQueCargar([con('ready', 2, 0)], []), false);
  assert.equal(hayQueCargar([con('void', 1, 100)], []), false);
  assert.equal(hayQueCargar([], []), false);
  assert.equal(hayQueCargar([con('ready', 2, 100)], [viva([{ itemId: 'a', quantity: 2 }])]), false);
});
