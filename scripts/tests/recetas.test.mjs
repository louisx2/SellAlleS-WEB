// Pruebas de las reglas puras de recetas (src/lib/recetas.ts).
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  necesidad,
  usoDelCarrito,
  faltante,
  mensajeFaltante,
  costoDeReceta,
  faltantesDelMenu,
  decidirAlAgregar,
  decidirAlCambiar,
} from '../../src/lib/recetas.ts';

test('mensajeFaltante usa el texto exacto', () => {
  assert.equal(
    mensajeFaltante({ nombre: 'Arroz', unidad: 'lb', quedan: 0.5, necesita: 0.75 }),
    'Se acabó «Arroz»: quedan 0.5 lb y se necesitan 0.75 lb.',
  );
  assert.equal(
    mensajeFaltante({ nombre: 'Pan', unidad: 'und', quedan: 0, necesita: 1 }),
    'Se acabó «Pan»: quedan 0 und y se necesitan 1 und.',
  );
});

test('faltante: negativo, primero por nombre, justo, redondeo', () => {
  const ex = (n, s, u = 'lb') => ({ nombre: n, unidad: u, stock: s });
  const m = new Map([['a', ex('Arroz', 0.5)], ['p', ex('Pollo', 0.2)], ['n', ex('Neg', -2, 'und')]]);
  assert.deepEqual(faltante(new Map([['n', 1]]), m, new Map()),
    { nombre: 'Neg', unidad: 'und', quedan: 0, necesita: 1 });
  const f = faltante(new Map([['p', 1], ['a', 1]]), m, new Map());
  assert.equal(f.nombre, 'Arroz');
  assert.equal(f.quedan, 0.5);
  assert.equal(faltante(new Map([['a', 0.3]]), m, new Map([['a', 0.2]])), null);
  const m2 = new Map([['x', ex('X', 0.3)]]);
  assert.equal(faltante(new Map([['x', 0.2]]), m2, new Map([['x', 0.1]])), null);
  assert.equal(faltante(new Map(), m, new Map()), null);
});

test('necesidad suma repetidos y redondea a 3', () => {
  const r = necesidad([
    { ingredienteId: 'a', cantidad: 0.75 },
    { ingredienteId: 'a', cantidad: 0.25 },
    { ingredienteId: 'b', cantidad: 0.331 },
  ], 2);
  assert.equal(r.get('a'), 2);
  assert.equal(r.get('b'), 0.662);
});

test('usoDelCarrito: combo, suelto y no ingredientes', () => {
  const recetas = new Map([['combo', [{ ingredienteId: 'ref', cantidad: 1 }]]]);
  const uso = usoDelCarrito(
    [
      { productId: 'combo', cantidadBase: 2 },
      { productId: 'ref', cantidadBase: 1 },
      { productId: 'otro', cantidadBase: 5 },
    ],
    recetas,
    new Set(['ref']),
  );
  assert.equal(uso.get('ref'), 3);
  assert.equal(uso.has('otro'), false);
  assert.equal(uso.has('combo'), false);
});

test('costoDeReceta', () => {
  assert.equal(costoDeReceta([{ cantidad: 0.75, costo: 30 }, { cantidad: 0.331, costo: 120 }]), 62.22);
  assert.equal(costoDeReceta([]), 0);
});

test('faltantesDelMenu separa platos y opciones', () => {
  const r = faltantesDelMenu([
    { product_id: 'p1', option_id: null, ingrediente: 'Arroz' },
    { product_id: 'p2', option_id: 'o1', ingrediente: 'Pollo' },
  ]);
  assert.equal(r.platos.get('p1'), 'Arroz');
  assert.equal(r.opciones.get('o1'), 'Pollo');
  assert.equal(r.platos.size, 1);
  assert.equal(r.opciones.size, 1);
});

// ---------- El carrito del POS: plato con receta o ingrediente (regla R10) ----------

const ex = (nombre, stock, unidad = 'und') => ({ nombre, unidad, stock });
// Lo que el POS sabe de la sucursal: recetas de plato, ingredientes y existencias.
const pos = (recetas, ingredientes, existencias) => ({
  recetas: new Map(recetas),
  ingredientes: new Set(ingredientes),
  existencia: (id) => existencias.get(id),
});
const combo = (stockRefresco) =>
  pos([['combo', [{ ingredienteId: 'ref', cantidad: 1 }]]], ['ref'], new Map([['ref', ex('Refresco', stockRefresco)]]));
const plato = (stockArroz) =>
  pos([['plato', [{ ingredienteId: 'arroz', cantidad: 0.75 }]]], ['arroz'], new Map([['arroz', ex('Arroz', stockArroz, 'lb')]]));
const NORMAL = { accion: 'normal' };
const LIBRE = { accion: 'libre' };
const preguntar = (mensaje) => ({ accion: 'preguntar', mensaje });

test('carrito: sin recetas en la sucursal, el camino de siempre', () => {
  const sin = pos([], [], new Map([['x', ex('X', 0)]]));
  assert.deepEqual(decidirAlAgregar('x', 5, [{ productId: 'x', cantidadBase: 100 }], sin), NORMAL);
  assert.deepEqual(decidirAlCambiar({ productId: 'x', cantidadBase: 1 }, 50, [{ productId: 'x', cantidadBase: 1 }], sin), NORMAL);
  // Con recetas en la sucursal, un artículo que no es plato con receta ni ingrediente tampoco cambia.
  const r = plato(0.5);
  assert.deepEqual(decidirAlAgregar('otro', 1, [], r), NORMAL);
  assert.deepEqual(decidirAlCambiar({ productId: 'otro', cantidadBase: 1 }, 9, [{ productId: 'otro', cantidadBase: 1 }], r), NORMAL);
});

test('carrito: plato con receta al que no le alcanza pregunta con el texto exacto', () => {
  assert.deepEqual(decidirAlAgregar('plato', 1, [], plato(0.5)),
    preguntar('Se acabó «Arroz»: quedan 0.5 lb y se necesitan 0.75 lb.'));
  // Si alcanza, entra sin el tope de existencias del POS.
  assert.deepEqual(decidirAlAgregar('plato', 1, [], plato(0.75)), LIBRE);
  // Lo que ya usa el carrito cuenta: 2 platos (1.5 lb) y queda 2 lb.
  assert.deepEqual(decidirAlAgregar('plato', 1, [{ productId: 'plato', cantidadBase: 2 }], plato(2)),
    preguntar('Se acabó «Arroz»: quedan 0.5 lb y se necesitan 0.75 lb.'));
});

test('carrito: un ingrediente vendido solo sin existencias pregunta', () => {
  assert.deepEqual(decidirAlAgregar('ref', 1, [], combo(0)),
    preguntar('Se acabó «Refresco»: quedan 0 und y se necesitan 1 und.'));
  // Un paquete de 12 cuando quedan 5.
  assert.deepEqual(decidirAlAgregar('ref', 12, [], combo(5)),
    preguntar('Se acabó «Refresco»: quedan 5 und y se necesitan 12 und.'));
  assert.deepEqual(decidirAlAgregar('ref', 1, [], combo(1)), LIBRE);
});

test('carrito: combo y refresco con 1 refresco, el segundo pregunta en cualquier orden', () => {
  const r = combo(1);
  const msg = preguntar('Se acabó «Refresco»: quedan 0 und y se necesitan 1 und.');
  assert.deepEqual(decidirAlAgregar('combo', 1, [], r), LIBRE);
  assert.deepEqual(decidirAlAgregar('ref', 1, [{ productId: 'combo', cantidadBase: 1 }], r), msg);
  assert.deepEqual(decidirAlAgregar('ref', 1, [], r), LIBRE);
  assert.deepEqual(decidirAlAgregar('combo', 1, [{ productId: 'ref', cantidadBase: 1 }], r), msg);
});

test('carrito: subir la cantidad sin que alcance pregunta por el aumento', () => {
  const linea = { productId: 'ref', cantidadBase: 10 };
  assert.deepEqual(decidirAlCambiar(linea, 15, [linea], combo(10)),
    preguntar('Se acabó «Refresco»: quedan 0 und y se necesitan 5 und.'));
  const platos = { productId: 'plato', cantidadBase: 2 };
  assert.deepEqual(decidirAlCambiar(platos, 3, [platos], plato(2)),
    preguntar('Se acabó «Arroz»: quedan 0.5 lb y se necesitan 0.75 lb.'));
  // Si alcanza, se aplica sin el tope del POS.
  const cinco = { productId: 'ref', cantidadBase: 5 };
  assert.deepEqual(decidirAlCambiar(cinco, 10, [cinco], combo(10)), LIBRE);
});

test('carrito: bajar la cantidad nunca pregunta', () => {
  const linea = { productId: 'ref', cantidadBase: 15 };
  assert.deepEqual(decidirAlCambiar(linea, 12, [linea], combo(10)), LIBRE);
  assert.deepEqual(decidirAlCambiar(linea, 15, [linea], combo(10)), LIBRE);
  const platos = { productId: 'plato', cantidadBase: 3 };
  assert.deepEqual(decidirAlCambiar(platos, 1, [platos], plato(0)), LIBRE);
});

test('carrito: una línea ya aceptada con «Vender igual» no vuelve a preguntar', () => {
  const linea = { productId: 'ref', cantidadBase: 2, sinTope: true };
  assert.deepEqual(decidirAlCambiar(linea, 5, [linea], combo(1)), LIBRE);
  const platos = { productId: 'plato', cantidadBase: 1, sinTope: true };
  assert.deepEqual(decidirAlCambiar(platos, 4, [platos], plato(0)), LIBRE);
});
