// Restaurante: lo pagado y lo que falta de una cuenta que se cobra en varias partes.
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  pagadoPorPlato, faltaPorPlato, faltaAlgo, hayPartesCobradas, sumaDeVentas, parteIgual, validarParte,
  partesQueQuedan,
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
