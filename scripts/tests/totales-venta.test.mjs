// Pruebas de los totales que se cobran y se guardan (src/lib/totales-venta.ts).
// `npm test` corre `node --test`; Node quita los tipos del archivo al importarlo.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
  ventaExentaDeItbis, totalesDeLaVenta, totalesConPropina, propinaDentroDelPrecio, itbisDentroDelPrecio, lineasSinPropina,
  totalesPorLinea, totalesDelCarrito, totalesDeCobro, propinaSinDesglosar, propinaFueraDelPrecio, itbisDeLaLinea,
} from '../../src/lib/totales-venta.ts';

test('propina encima de los precios', () => {
  assert.deepEqual(totalesConPropina([{ bruto: 350, itbis: true }], { itbisIncluido: false, propinaIncluida: false }),
    { subtotal: 350, itbisAmount: 63, propinaLegal: 35, total: 448 });
  assert.deepEqual(totalesConPropina([{ bruto: 350, itbis: true }, { bruto: 100, itbis: false }], { itbisIncluido: false, propinaIncluida: false }),
    { subtotal: 450, itbisAmount: 63, propinaLegal: 45, total: 558 });
  assert.deepEqual(totalesConPropina([{ bruto: 333.33, itbis: true }], { itbisIncluido: false, propinaIncluida: false }),
    { subtotal: 333.33, itbisAmount: 60, propinaLegal: 33.33, total: 426.66 });
});

test('ITBIS y 10 % incluidos en el precio', () => {
  assert.deepEqual(totalesConPropina([{ bruto: 448, itbis: true }], { itbisIncluido: true, propinaIncluida: true }),
    { subtotal: 350, itbisAmount: 63, propinaLegal: 35, total: 448 });
  assert.deepEqual(totalesConPropina([{ bruto: 448, itbis: true }, { bruto: 110, itbis: false }], { itbisIncluido: true, propinaIncluida: true }),
    { subtotal: 450, itbisAmount: 63, propinaLegal: 45, total: 558 });
  assert.throws(() => totalesConPropina([{ bruto: 100, itbis: true }], { itbisIncluido: false, propinaIncluida: true }), /ITBIS incluido/);
});

test('ITBIS incluido y propina encima: el precio de góndola lleva ITBIS, la propina se suma', () => {
  assert.deepEqual(totalesConPropina([{ bruto: 413, itbis: true }], { itbisIncluido: true, propinaIncluida: false }),
    { subtotal: 350, itbisAmount: 63, propinaLegal: 35, total: 448 });
});

test('Régimen especial con comprobante: la venta va exenta de ITBIS', () => {
  assert.equal(ventaExentaDeItbis(true, 'regimen_especial'), true);
});

test('Sin comprobante el tipo del cliente no cambia el ITBIS', () => {
  assert.equal(ventaExentaDeItbis(false, 'regimen_especial'), false);
});

test('Los demás tipos llevan ITBIS como siempre', () => {
  for (const tipo of ['consumer', 'fiscal', 'gubernamental', undefined, null]) {
    assert.equal(ventaExentaDeItbis(true, tipo), false, String(tipo));
  }
});

test('ITBIS aparte: exenta cobra el subtotal, sin ITBIS', () => {
  const t = totalesDeLaVenta({ subtotal: 300, itbisAmount: 54, total: 354, itbisIncluded: false }, true);
  assert.deepEqual(t, { subtotal: 300, itbisAmount: 0, total: 300 });
});

test('ITBIS incluido: exenta cobra el precio de góndola completo, sin desglosar ITBIS', () => {
  const t = totalesDeLaVenta({ subtotal: 254.24, itbisAmount: 45.76, total: 300, itbisIncluded: true }, true);
  assert.deepEqual(t, { subtotal: 300, itbisAmount: 0, total: 300 });
});

test('No exenta: los totales del carrito, redondeados a centavos', () => {
  const t = totalesDeLaVenta({ subtotal: 300, itbisAmount: 54, total: 354, itbisIncluded: false }, false);
  assert.deepEqual(t, { subtotal: 300, itbisAmount: 54, total: 354 });
});

test('Cantidades decimales: el total se redondea a centavos (2.375 lb x 47.50 con ITBIS)', () => {
  // El carrito da 112.8125 + 20.31 = 133.1225; se cobra y se guarda 133.12. Sin
  // redondear, "Monto Pagado" salía 133.1225 y pagar 133.12 justo no dejaba confirmar.
  const t = totalesDeLaVenta({ subtotal: 112.8125, itbisAmount: 20.31, total: 133.1225, itbisIncluded: false }, false);
  assert.deepEqual(t, { subtotal: 112.81, itbisAmount: 20.31, total: 133.12 });
});

test('Exenta con cantidades decimales también se redondea', () => {
  const t = totalesDeLaVenta({ subtotal: 112.8125, itbisAmount: 20.31, total: 133.1225, itbisIncluded: false }, true);
  assert.deepEqual(t, { subtotal: 112.81, itbisAmount: 0, total: 112.81 });
});

test('propina: medio centavo hacia arriba en centavos enteros (40.15 y 41.05)', () => {
  const o = { itbisIncluido: false, propinaIncluida: false };
  assert.equal(totalesConPropina([{ bruto: 40.15, itbis: false }], o).propinaLegal, 4.02);
  assert.equal(totalesConPropina([{ bruto: 41.05, itbis: false }], o).propinaLegal, 4.11);
  assert.equal(totalesConPropina([{ bruto: 40.15, itbis: false }], o).total, 44.17);
});

test('propina: todos los subtotales de 0.01 a 1999.99 dan el medio centavo hacia arriba', () => {
  for (let c = 1; c <= 199999; c++) {
    const esperado = Math.floor((c + 5) / 10);
    const t = totalesConPropina([{ bruto: c / 100, itbis: false }], { itbisIncluido: false, propinaIncluida: false });
    assert.equal(Math.round(t.propinaLegal * 100), esperado, String(c));
  }
});

test('propina con cantidades decimales: subtotal e ITBIS iguales a totalesDeLaVenta, total = el suyo + propina', () => {
  // 2.375 lb x 47.50 con ITBIS: el carrito da subtotal 112.8125, ITBIS 20.31, total 133.1225.
  const bruto = 2.375 * 47.5;
  const hoy = totalesDeLaVenta({ subtotal: bruto, itbisAmount: 20.31, total: bruto + 20.31, itbisIncluded: false }, false);
  const t = totalesConPropina([{ bruto, itbis: true }], { itbisIncluido: false, propinaIncluida: false });
  assert.equal(t.subtotal, hoy.subtotal);
  assert.equal(t.itbisAmount, hoy.itbisAmount);
  assert.equal(t.propinaLegal, 11.28);
  assert.equal(t.total, Math.round((hoy.total + t.propinaLegal) * 100) / 100);
  assert.equal(t.total, 144.4);
});

test('en el recibo: cuándo el 10 % venía dentro del precio', () => {
  const items = [{ quantity: 1, customPrice: 448, product: { price: 400 } }];
  const v = { itbisIncluded: true, propinaLegal: 35, total: 448, items };
  assert.equal(propinaDentroDelPrecio(v), true);
  // Sumado encima (413 con ITBIS + 35), con ITBIS aparte, o una venta normal.
  assert.equal(propinaDentroDelPrecio({ ...v, items: [{ quantity: 1, product: { price: 413 } }] }), false);
  assert.equal(propinaDentroDelPrecio({ ...v, itbisIncluded: false, items: [{ quantity: 1, product: { price: 350 } }] }), false);
  assert.equal(propinaDentroDelPrecio({ ...v, propinaLegal: 0 }), false);
  assert.equal(propinaDentroDelPrecio({ ...v, propinaLegal: undefined }), false);
});

test('en el recibo: el ITBIS que lleva dentro cada línea', () => {
  assert.equal(itbisDentroDelPrecio(118, false), 118 * 0.18 / 1.18);
  assert.equal(Math.round(itbisDentroDelPrecio(448, true) * 100) / 100, 63);
});

test('para la ganancia: el precio de la línea sin el 10 % que llevaba dentro', () => {
  const linea = (price, itbis, extra = {}) => ({ quantity: 1, product: { price, itbis }, ...extra });
  const items = [linea(448, true), linea(200, false, { customPrice: 110 })];
  const venta = { itbisIncluded: true, propinaLegal: 45, total: 558, items };
  // 448 = 350 + 63 de ITBIS + 35 de propina; 110 = 100 + 10 de propina.
  assert.deepEqual(lineasSinPropina(venta).map((i) => Math.round(i.customPrice * 100) / 100), [413, 100]);
  // Sumada encima, o sin propina: las mismas líneas.
  assert.equal(lineasSinPropina({ ...venta, total: 603 }), items);
  assert.equal(lineasSinPropina({ ...venta, propinaLegal: 0 }), items);
});

// ---------------------------------------------------------------------------
// El 10 % por línea. Los casos son los mismos del e-CF (ecf-armar.test.mjs) y los de
// supabase/tests/propina_por_linea.sql repite sus números.
// ---------------------------------------------------------------------------

const CASOS = JSON.parse(readFileSync(new URL('./fixtures/propina-por-linea.json', import.meta.url), 'utf8'));
const c = (n) => Math.round(n * 100);

for (const caso of CASOS) {
  test(`10 % por línea: ${caso.nombre}`, () => {
    const ajustes = { itbisIncluido: caso.itbisIncluido };
    assert.deepEqual(totalesPorLinea(caso.lineas, ajustes), caso.esperado);
    assert.deepEqual(totalesDelCarrito(caso.lineas, ajustes), caso.esperado);
    assert.deepEqual(totalesDeCobro(caso.lineas, ajustes, false), caso.esperado);
  });
}

test('10 % por línea en una venta exenta (E44): sin ITBIS y el 10 % sobre la base', () => {
  const lineas = [{ bruto: 3600, itbis: true, propina: 'no' }, { bruto: 850, itbis: true, propina: 'aparte' }];
  assert.deepEqual(totalesDeCobro(lineas, { itbisIncluido: false }, true),
    { subtotal: 4450, itbisAmount: 0, propinaLegal: 85, total: 4535 });
});

test('10 % por línea: la línea sin el dato cuenta como «no», y manda sobre la propina del pedido', () => {
  const lineas = [{ bruto: 3600, itbis: true }, { bruto: 850, itbis: true, propina: 'aparte' }];
  const esperado = { subtotal: 4450, itbisAmount: 801, propinaLegal: 85, total: 5336 };
  assert.deepEqual(totalesDelCarrito(lineas, { itbisIncluido: false }), esperado);
  assert.deepEqual(totalesDelCarrito(lineas, { itbisIncluido: false, propina: { incluida: false } }), esperado);
  assert.deepEqual(totalesDeCobro(lineas, { itbisIncluido: false, propina: { incluida: false } }, false), esperado);
});

test('10 % por línea: «incluida» con ITBIS aparte no se calcula; el carrito queda sin propina', () => {
  const lineas = [{ bruto: 500, itbis: true, propina: 'incluida' }, { bruto: 100, itbis: true, propina: 'aparte' }];
  assert.throws(() => totalesPorLinea(lineas, { itbisIncluido: false }),
    { message: 'El 10 % incluido exige precios con ITBIS incluido.' });
  assert.throws(() => totalesPorLinea([lineas[0]], { itbisIncluido: false }),
    { message: 'El 10 % incluido exige precios con ITBIS incluido.' });
  assert.equal(propinaSinDesglosar({ itbisIncluido: false }, lineas), true);
  assert.equal(propinaSinDesglosar({ itbisIncluido: true }, lineas), false);
  assert.equal(propinaSinDesglosar({ itbisIncluido: false }, [lineas[1]]), false);
  assert.equal(propinaSinDesglosar({ itbisIncluido: false }), false);
  const sinNada = { subtotal: 600, itbisAmount: 108, propinaLegal: 0, total: 708 };
  assert.deepEqual(totalesDelCarrito(lineas, { itbisIncluido: false }), sinNada);
  assert.deepEqual(totalesDeCobro(lineas, { itbisIncluido: false, propina: { incluida: false } }, false), sinNada);
});

test('10 % por línea: cada línea se redondea a centavos antes de sumar', () => {
  // La misma cuenta que Q8 de supabase/tests/hotel.sql: 2,017.58 y 2,177.345, que son 2,177.35.
  const cuenta = [{ bruto: 2 * 1008.79, itbis: false, propina: 'incluida' }, { bruto: 4.915 * 443, itbis: false, propina: 'aparte' }];
  assert.deepEqual(totalesPorLinea(cuenta, { itbisIncluido: true }),
    { subtotal: 4011.51, itbisAmount: 0, propinaLegal: 401.16, total: 4412.67 });

  // 1.4 × 33.31 = 46.634, que son 46.63: cuatro suman 186.52. Sin redondear, 186.54.
  const cuatro = (propina) => Array.from({ length: 4 }, () => ({ bruto: 1.4 * 33.31, itbis: false, propina }));
  const incluido = { itbisIncluido: true };
  assert.deepEqual(totalesDeCobro(cuatro('incluida'), incluido, false), { subtotal: 169.56, itbisAmount: 0, propinaLegal: 16.96, total: 186.52 });
  assert.deepEqual(totalesDeCobro(cuatro('aparte'), incluido, false), { subtotal: 186.52, itbisAmount: 0, propinaLegal: 18.65, total: 205.17 });
  assert.deepEqual(totalesDeCobro([...cuatro('aparte'), { bruto: 100, itbis: false, propina: 'no' }], incluido, false),
    { subtotal: 286.52, itbisAmount: 0, propinaLegal: 18.65, total: 305.17 });
  // Sin 10 % en ninguna línea, la suma de siempre: las ventas de hoy no se mueven un centavo.
  for (const propina of ['no', null, undefined]) {
    assert.deepEqual(totalesDeCobro(cuatro(propina), incluido, false), { subtotal: 186.54, itbisAmount: 0, propinaLegal: 0, total: 186.54 });
  }
  // El 10 % del pedido entero (Restaurante) tampoco: ahí las líneas no lo traen.
  assert.equal(totalesDeCobro(cuatro(undefined), { ...incluido, propina: { incluida: true } }, false).total, 186.54);

  // Medio centavo hacia arriba aunque el número de coma flotante quede un pelo por debajo.
  for (const [cantidad, precio, centavos] of [[4.915, 443, 217735], [1.005, 1, 101], [1.5, 33.35, 5003], [0.145, 100, 1450], [2.675, 1, 268]]) {
    assert.equal(c(totalesPorLinea([{ bruto: cantidad * precio, itbis: false, propina: 'incluida' }], incluido).total), centavos, `${cantidad} × ${precio}`);
  }
});

test('10 % por línea: 200 carritos al azar (un solo modo = la cuenta de siempre; mezclados, las partes suman el total)', () => {
  let semilla = 20261226;
  const azar = () => {
    semilla = (semilla * 1664525 + 1013904223) % 4294967296;
    return semilla / 4294967296;
  };
  const elegir = (xs) => xs[Math.floor(azar() * xs.length)];
  let mezclas = 0;
  for (let n = 0; n < 200; n++) {
    // Cantidad y precio en centésimas: `redondo` es el producto a centavos, con enteros.
    const alAzar = Array.from({ length: 1 + Math.floor(azar() * 5) }, () => (
      { cantidad: Math.round(azar() * 300), precio: Math.round(azar() * 100000), itbis: azar() < 0.6 }));
    const hoy = alAzar.map((l) => ({ bruto: (l.cantidad / 100) * (l.precio / 100), itbis: l.itbis }));
    const redondo = alAzar.map((l) => ({ bruto: Math.floor((l.cantidad * l.precio + 50) / 100) / 100, itbis: l.itbis }));
    const todas = (propina) => hoy.map((l) => ({ ...l, propina }));
    const caso = JSON.stringify(hoy);
    for (const itbisIncluido of [false, true]) {
      const a = { itbisIncluido };
      assert.deepEqual(totalesDelCarrito(todas('no'), a), totalesDelCarrito(hoy, a), caso);
      for (const exenta of [false, true]) {
        assert.deepEqual(totalesDeCobro(todas('no'), a, exenta), totalesDeCobro(hoy, a, exenta), caso);
        assert.deepEqual(totalesDeCobro(todas('aparte'), a, exenta),
          totalesDeCobro(redondo, { ...a, propina: { incluida: false } }, exenta), caso);
      }
      assert.deepEqual(totalesPorLinea(todas('aparte'), a),
        totalesConPropina(redondo, { itbisIncluido, propinaIncluida: false }), caso);

      const modos = itbisIncluido ? ['no', 'aparte', 'incluida'] : ['no', 'aparte'];
      const mezcla = hoy.map((l) => ({ ...l, propina: elegir(modos) }));
      // Solo las mezclas: con un solo modo es la cuenta de siempre, con sus propios redondeos.
      if (new Set(mezcla.map((l) => l.propina)).size > 1) {
        const t = totalesPorLinea(mezcla, a);
        assert.equal(c(t.subtotal) + c(t.itbisAmount) + c(t.propinaLegal), c(t.total), JSON.stringify(mezcla));
        mezclas++;
      }
    }
    assert.deepEqual(totalesPorLinea(todas('incluida'), { itbisIncluido: true }),
      totalesConPropina(redondo, { itbisIncluido: true, propinaIncluida: true }), caso);
    for (const exenta of [false, true]) {
      assert.deepEqual(totalesDeCobro(todas('incluida'), { itbisIncluido: true }, exenta),
        totalesDeCobro(redondo, { itbisIncluido: true, propina: { incluida: true } }, exenta), caso);
    }
  }
  assert.ok(mezclas > 150, String(mezclas));
});

test('10 % por línea: `propina: null` es no traer el dato, y el 10 % del pedido se cobra', () => {
  const sinClave = [{ bruto: 350, itbis: true }, { bruto: 100, itbis: false }];
  const conNull = sinClave.map((l) => ({ ...l, propina: null }));
  for (const a of [
    { itbisIncluido: false, propina: { incluida: false } },
    { itbisIncluido: true, propina: { incluida: true } },
  ]) {
    assert.deepEqual(totalesDelCarrito(conNull, a), totalesDelCarrito(sinClave, a));
    for (const exenta of [false, true]) {
      assert.deepEqual(totalesDeCobro(conNull, a, exenta), totalesDeCobro(sinClave, a, exenta));
    }
    assert.ok(totalesDeCobro(conNull, a, false).propinaLegal > 0);
  }
  // Junto a una línea con modo, el null cuenta como «no».
  const mezcla = [{ bruto: 3600, itbis: true, propina: null }, { bruto: 850, itbis: true, propina: 'aparte' }];
  assert.deepEqual(totalesPorLinea(mezcla, { itbisIncluido: false }),
    { subtotal: 4450, itbisAmount: 801, propinaLegal: 85, total: 5336 });
});

// ---------------------------------------------------------------------------
// La venta ya hecha con el 10 % guardado en cada línea (sale_items.propina).
// ---------------------------------------------------------------------------

/** La venta que sale de un caso de la tabla: una unidad por línea, al precio `bruto`. */
const ventaDelCaso = (nombre) => {
  const caso = CASOS.find((x) => x.nombre === nombre);
  return {
    itbisIncluded: caso.itbisIncluido,
    ...caso.esperado,
    items: caso.lineas.map((l) => ({ quantity: 1, product: { price: l.bruto, itbis: l.itbis }, propina: l.propina })),
  };
};

test('para la ganancia: con el dato por línea solo pierde el 10 % la que lo lleva incluido', () => {
  const venta = ventaDelCaso('Los tres modos');
  const [habitacion, plato, suelto] = lineasSinPropina(venta);
  assert.equal(habitacion, venta.items[0]);
  assert.equal(c(plato.customPrice), c(500 * 1.18 / 1.28));
  assert.equal(c(plato.customPrice), 46094);
  assert.equal(suelto, venta.items[2]);
  // La exenta que lo lleva incluido se divide entre 1.10.
  assert.equal(c(lineasSinPropina(ventaDelCaso('Con exento'))[2].customPrice), 20000);
  // Sin ninguna «incluida», las mismas líneas, aunque las líneas sumen el total.
  const aparte = ventaDelCaso('Diseño §5.7');
  assert.equal(lineasSinPropina(aparte), aparte.items);
});

test('en el recibo: el ITBIS impreso de cada línea suma el de la venta', () => {
  const venta = ventaDelCaso('Los tres modos');
  const impresos = venta.items.map((i) => c(itbisDeLaLinea(venta, i)));
  assert.deepEqual(impresos, [54915, 7031, 1525]);
  assert.ok(Math.abs(impresos.reduce((a, b) => a + b, 0) - 63472) <= 1);
  // Exenta: nada. ITBIS aparte: 18 % sobre lo cobrado, con el precio rebajado.
  const exenta = ventaDelCaso('Con exento');
  assert.equal(itbisDeLaLinea(exenta, exenta.items[2]), 0);
  const aparte = ventaDelCaso('Diseño §5.7');
  assert.equal(c(itbisDeLaLinea(aparte, { quantity: 2, customPrice: 100, product: { price: 120, itbis: true } })), 3600);
});

test('10 % por línea: cuándo va dentro del precio, por línea y en la venta entera', () => {
  const venta = ventaDelCaso('Los tres modos');
  assert.deepEqual(venta.items.map((i) => propinaDentroDelPrecio(venta, i)), [false, true, false]);
  assert.equal(propinaDentroDelPrecio(venta), false);
  // Todo incluido o «no»: está dentro.
  const incluido = ventaDelCaso('Plato incluido');
  assert.equal(propinaDentroDelPrecio(incluido), true);
  assert.equal(propinaFueraDelPrecio(incluido), 0);
  // La línea sin el dato, en una venta que sí lo trae, cuenta como «no».
  const suelta = { quantity: 1, product: { price: 50, itbis: true } };
  assert.equal(propinaDentroDelPrecio({ ...incluido, items: [...incluido.items, suelta] }, suelta), false);
  // Sin 10 % no hay nada dentro ni fuera.
  assert.equal(propinaDentroDelPrecio({ ...incluido, propinaLegal: 0 }), false);
  assert.equal(propinaFueraDelPrecio({ ...venta, propinaLegal: 0 }), 0);
});

test('en financiamiento: la propina que se suma es solo la de fuera del precio', () => {
  const lineas = (v) => v.items.reduce((s, i) => s + c(i.product.price * i.quantity), 0);
  // Con una «incluida»: líneas + lo de fuera = total.
  const mezcla = ventaDelCaso('Los tres modos');
  assert.equal(propinaFueraDelPrecio(mezcla), 305.09);
  assert.equal(lineas(mezcla) + c(propinaFueraDelPrecio(mezcla)), c(mezcla.total));
  // Con cantidades decimales, las líneas a centavos: 2,017.58 + 4 × 46.63 + 18.65.
  const decimales = {
    itbisIncluded: true, propinaLegal: 202.07, total: 2222.75,
    items: [{ quantity: 2, product: { price: 1008.79 }, propina: 'incluida' },
      ...Array.from({ length: 4 }, () => ({ quantity: 1.4, product: { price: 33.31 }, propina: 'aparte' }))],
  };
  assert.equal(propinaFueraDelPrecio(decimales), 18.65);
  // Sin ninguna «incluida», la propina entera.
  const aparte = ventaDelCaso('Diseño §5.7');
  assert.equal(propinaFueraDelPrecio(aparte), aparte.propinaLegal);
});

test('una venta vieja del Restaurante con el 10 % incluido da lo mismo que hoy', () => {
  const items = [{ quantity: 1, product: { price: 448, itbis: true } }, { quantity: 1, product: { price: 110, itbis: false } }];
  const venta = { itbisIncluded: true, propinaLegal: 45, total: 558, items };
  assert.equal(propinaDentroDelPrecio(venta), true);
  assert.equal(propinaDentroDelPrecio(venta, items[0]), true);
  assert.equal(propinaFueraDelPrecio(venta), 0);
  assert.equal(c(itbisDeLaLinea(venta, items[0])), 6300);
  assert.deepEqual(lineasSinPropina(venta).map((i) => c(i.customPrice)), [41300, 10000]);
  // Sumada encima: fuera del precio, entera.
  assert.equal(propinaFueraDelPrecio({ ...venta, total: 603 }), 45);
});
