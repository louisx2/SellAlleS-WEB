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
