// Pruebas de los totales del carrito del POS, con y sin la propina legal
// (src/lib/totales-venta.ts: totalesDelCarrito y totalesDeCobro). Lo primero es que
// un carrito sin propina dé exactamente lo mismo que antes de que existiera.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { totalesDelCarrito, totalesDeCobro, totalesDeLaVenta, propinaSinDesglosar } from '../../src/lib/totales-venta.ts';

// El cálculo del carrito tal como estaba en cart-provider.tsx antes de la propina.
function carritoDeAntes(lineas, itbisIncluded) {
  const round2 = (n) => Math.round(n * 100) / 100;
  const ITBIS_RATE = 0.18;
  const grossTotal = lineas.reduce((acc, l) => acc + l.bruto, 0) || 0;
  const taxableGross = lineas.reduce((acc, l) => (l.itbis ? acc + l.bruto : acc), 0) || 0;
  const itbisAmount = itbisIncluded
    ? round2(taxableGross * ITBIS_RATE / (1 + ITBIS_RATE))
    : round2(taxableGross * ITBIS_RATE);
  const subtotal = itbisIncluded ? round2(grossTotal - itbisAmount) : grossTotal;
  const total = itbisIncluded ? grossTotal : grossTotal + itbisAmount;
  return { subtotal, itbisAmount, total };
}

const CARRITOS = {
  vacío: [],
  'un plato': [{ bruto: 350, itbis: true }],
  'gravado y exento': [{ bruto: 350, itbis: true }, { bruto: 100, itbis: false }],
  'cantidades decimales': [{ bruto: 2.375 * 47.5, itbis: true }, { bruto: 1.7 * 33.33, itbis: false }],
  'medio centavo': [{ bruto: 1.005, itbis: false }, { bruto: 8.325, itbis: true }],
  'precio cero': [{ bruto: 0, itbis: true }],
  'precio dañado': [{ bruto: NaN, itbis: true }, { bruto: 100, itbis: false }],
};

test('sin propina el carrito muestra exactamente los totales de siempre', () => {
  for (const [nombre, lineas] of Object.entries(CARRITOS)) {
    for (const itbisIncluido of [false, true]) {
      assert.deepEqual(
        totalesDelCarrito(lineas, { itbisIncluido }),
        { ...carritoDeAntes(lineas, itbisIncluido), propinaLegal: 0 },
        `${nombre}, ITBIS incluido: ${itbisIncluido}`,
      );
    }
  }
});

test('sin propina se cobra y se guarda exactamente lo de siempre, también exento (E44)', () => {
  for (const [nombre, lineas] of Object.entries(CARRITOS)) {
    for (const itbisIncluido of [false, true]) {
      for (const exenta of [false, true]) {
        assert.deepEqual(
          totalesDeCobro(lineas, { itbisIncluido }, exenta),
          {
            ...totalesDeLaVenta({ ...carritoDeAntes(lineas, itbisIncluido), itbisIncluded: itbisIncluido }, exenta),
            propinaLegal: 0,
          },
          `${nombre}, ITBIS incluido: ${itbisIncluido}, exenta: ${exenta}`,
        );
      }
    }
  }
});

test('con propina el carrito la suma al total, y cobrar da lo mismo que se ve', () => {
  const lineas = CARRITOS['gravado y exento'];
  const ajustes = { itbisIncluido: false, propina: { incluida: false } };
  const esperado = { subtotal: 450, itbisAmount: 63, propinaLegal: 45, total: 558 };
  assert.deepEqual(totalesDelCarrito(lineas, ajustes), esperado);
  assert.deepEqual(totalesDeCobro(lineas, ajustes, false), esperado);
});

test('10 % incluido en el precio: el total no cambia y la propina se desglosa', () => {
  const ajustes = { itbisIncluido: true, propina: { incluida: true } };
  const esperado = { subtotal: 350, itbisAmount: 63, propinaLegal: 35, total: 448 };
  assert.deepEqual(totalesDelCarrito([{ bruto: 448, itbis: true }], ajustes), esperado);
  assert.deepEqual(totalesDeCobro([{ bruto: 448, itbis: true }], ajustes, false), esperado);
});

test('exenta de ITBIS (E44) con propina: el 10 % va sobre la base', () => {
  const lineas = [{ bruto: 350, itbis: true }, { bruto: 100, itbis: false }];
  assert.deepEqual(totalesDeCobro(lineas, { itbisIncluido: false, propina: { incluida: false } }, true),
    { subtotal: 450, itbisAmount: 0, propinaLegal: 45, total: 495 });
  // Con ITBIS incluido la venta exenta cobra el precio de góndola completo, como siempre.
  assert.deepEqual(totalesDeCobro(lineas, { itbisIncluido: true, propina: { incluida: false } }, true),
    { subtotal: 450, itbisAmount: 0, propinaLegal: 45, total: 495 });
  assert.deepEqual(totalesDeCobro([{ bruto: 110, itbis: true }], { itbisIncluido: true, propina: { incluida: true } }, true),
    { subtotal: 100, itbisAmount: 0, propinaLegal: 10, total: 110 });
});

// Un carrito guardado con el 10 % incluido se abre antes de que cargue la sucursal (o
// en otra sucursal): la pantalla no puede romperse. Se calcula sin propina y el cobro
// se bloquea, porque ese total no es el del pedido.
test('propinaSinDesglosar: solo el 10 % incluido sin ITBIS incluido bloquea el cobro', () => {
  assert.equal(propinaSinDesglosar({ itbisIncluido: false, propina: { incluida: true } }), true);
  assert.equal(propinaSinDesglosar({ itbisIncluido: true, propina: { incluida: true } }), false);
  assert.equal(propinaSinDesglosar({ itbisIncluido: false, propina: { incluida: false } }), false);
  assert.equal(propinaSinDesglosar({ itbisIncluido: false }), false);
});

test('10 % incluido sin ITBIS incluido en la sucursal: no lanza, se calcula sin propina', () => {
  const lineas = [{ bruto: 448, itbis: true }];
  const ajustes = { itbisIncluido: false, propina: { incluida: true } };
  for (const exenta of [false, true]) {
    assert.deepEqual(totalesDeCobro(lineas, ajustes, exenta), totalesDeCobro(lineas, { itbisIncluido: false }, exenta));
  }
  assert.deepEqual(totalesDelCarrito(lineas, ajustes), totalesDelCarrito(lineas, { itbisIncluido: false }));
});

// Lo que comprueba restaurante_vincular_venta al guardar la venta de un pedido.
test('lo que se guarda pasa la comprobación de la base en los tres modos', () => {
  const modos = [
    { itbisIncluido: false, propina: { incluida: false } },
    { itbisIncluido: true, propina: { incluida: false } },
    { itbisIncluido: true, propina: { incluida: true } },
  ];
  const c = (n) => Math.round(n * 100);
  for (let centavos = 1; centavos <= 60000; centavos += 7) {
    const lineas = [{ bruto: centavos / 100, itbis: true }, { bruto: (centavos % 977) / 100, itbis: false }];
    for (const ajustes of modos) {
      for (const exenta of [false, true]) {
        const t = totalesDeCobro(lineas, ajustes, exenta);
        const caso = `${centavos} ${JSON.stringify(ajustes)} exenta ${exenta}: ${JSON.stringify(t)}`;
        assert.ok(Math.abs(c(t.total) - c(t.subtotal) - c(t.itbisAmount) - c(t.propinaLegal)) <= 1, caso);
        assert.ok(Math.abs(c(t.propinaLegal) - Math.floor((c(t.subtotal) + 5) / 10)) <= 2, caso);
      }
    }
  }
});

// El carrito de una habitación: sin `cart.propinaLegal`, el 10 % lo traen las líneas.
const CASOS = JSON.parse(readFileSync(new URL('./fixtures/propina-por-linea.json', import.meta.url), 'utf8'));
const caso = (nombre) => CASOS.find((x) => x.nombre === nombre);

test('líneas «aparte» y «no» sin propina de pedido: el total y el 10 % de la tabla', () => {
  const { itbisIncluido, lineas, esperado } = caso('Diseño §5.7');
  for (const t of [totalesDelCarrito(lineas, { itbisIncluido }), totalesDeCobro(lineas, { itbisIncluido }, false)]) {
    assert.equal(t.total, esperado.total);
    assert.equal(t.propinaLegal, esperado.propinaLegal);
  }
});

test('ese carrito en una venta exenta (E44): la última fila de la tabla', () => {
  const { itbisIncluido, lineas, esperado } = CASOS.at(-1);
  assert.deepEqual(totalesDeCobro(lineas.map((l) => ({ ...l, itbis: true })), { itbisIncluido }, true), esperado);
});
