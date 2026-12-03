// Pruebas del armado del JSON del e-CF (módulo puro, sin red). `npm test` corre
// `node --test`; Node quita los tipos de armar.ts al importarlo, por eso ese
// archivo solo puede usar sintaxis borrable (nada de enum ni namespace).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
  armarEcf,
  lineasDesdeItems,
  fechaLocal,
  aFechaDgii,
  ITBIS_TASA,
  PROPINA_TASA,
  totalesConPropina,
  propinaIncluidaEnLineas,
  montoTexto,
} from '../../supabase/functions/_shared/ecf/armar.ts';
import { datosEcf } from '../../supabase/functions/_shared/ecf/datos.ts';
import { totalesConPropina as totalesConPropinaDeLaVenta } from '../../src/lib/totales-venta.ts';

// Datos mínimos de una factura de consumo; cada prueba pisa lo que necesita.
const datos = (over = {}) => ({
  tipo: 32,
  encf: 'E320000000001',
  fechaEmision: '2026-10-30',
  emisor: {
    rnc: '130000001',
    razonSocial: 'Supermercado Ejemplo SRL',
    direccion: 'Av. Principal #50, Santo Domingo',
  },
  comprador: null,
  itbisIncluido: false,
  aCredito: false,
  lineas: [{ nombre: 'Detergente', cantidad: 1, precio: 100, itbis: true, servicio: false }],
  totalGuardado: 118,
  itbisGuardado: 18,
  ...over,
});

// Armado que debe salir bien: devuelve el contenido de `ECF`.
const armar = (over = {}) => {
  const r = armarEcf(datos(over));
  assert.equal(r.ok, true, r.ok ? '' : r.error);
  return r.json.ECF;
};

const gravado = (nombre, cantidad, precio) => ({ nombre, cantidad, precio, itbis: true, servicio: false });
const exento = (nombre, cantidad, precio) => ({ nombre, cantidad, precio, itbis: false, servicio: false });

test('ITBIS_TASA es 18%', () => {
  assert.equal(ITBIS_TASA, 0.18);
});

test('E32 sin comprador va como Consumidor Final', () => {
  const ecf = armar({ vencimientoSecuencia: '2028-12-31' });
  assert.deepEqual(ecf.Encabezado.Comprador, {
    RNCComprador: '00000000000',
    RazonSocialComprador: 'Consumidor Final',
  });
  // La factura de consumo no lleva vencimiento de secuencia, aunque se lo pasen.
  assert.equal(ecf.Encabezado.IdDoc.FechaVencimientoSecuencia, undefined);
  assert.equal(ecf.Encabezado.Emisor.FechaEmision, '30-10-2026');
  assert.equal(ecf.Encabezado.Version, '1.0');
  assert.equal(ecf.Encabezado.IdDoc.TipoeCF, 32);
  assert.equal(ecf.Encabezado.IdDoc.eNCF, 'E320000000001');
  assert.equal(ecf.Encabezado.IdDoc.TipoIngresos, '01');
});

test('E32 contado: TipoPago 1 y sin fecha límite de pago', () => {
  const ecf = armar();
  assert.equal(ecf.Encabezado.IdDoc.TipoPago, 1);
  assert.equal(ecf.Encabezado.IdDoc.FechaLimitePago, undefined);
});

test('E32 a crédito: TipoPago 2 pero sin fecha límite (solo la lleva el E31)', () => {
  const ecf = armar({ aCredito: true, fechaLimitePago: '2026-11-29' });
  assert.equal(ecf.Encabezado.IdDoc.TipoPago, 2);
  assert.equal(ecf.Encabezado.IdDoc.FechaLimitePago, undefined);
});

test('Emisor: nombre comercial solo si viene', () => {
  const sin = armar({ emisor: { rnc: '130000001', razonSocial: 'A SRL', nombreComercial: null, direccion: 'Calle 1' } });
  assert.equal('NombreComercial' in sin.Encabezado.Emisor, false);
  const con = armar({ emisor: { rnc: '130000001', razonSocial: 'A SRL', nombreComercial: 'Tienda A', direccion: 'Calle 1' } });
  assert.equal(con.Encabezado.Emisor.NombreComercial, 'Tienda A');
  assert.equal(con.Encabezado.Emisor.RNCEmisor, '130000001');
  assert.equal(con.Encabezado.Emisor.RazonSocialEmisor, 'A SRL');
  assert.equal(con.Encabezado.Emisor.DireccionEmisor, 'Calle 1');
});

test('ITBIS aparte: gravado y exento', () => {
  const ecf = armar({
    lineas: [gravado('Cable', 1, 100), exento('Agua', 1, 50)],
    totalGuardado: 168,
    itbisGuardado: 18,
  });
  const t = ecf.Encabezado.Totales;
  assert.equal(t.MontoGravadoTotal, 100);
  assert.equal(t.MontoGravadoI1, 100);
  assert.equal(t.MontoExento, 50);
  assert.equal(t.ITBIS1, 18);
  assert.equal(t.TotalITBIS, 18);
  assert.equal(t.TotalITBIS1, 18);
  assert.equal(t.MontoTotal, 168);
  assert.equal(ecf.Encabezado.IdDoc.IndicadorMontoGravado, 0);
  const items = ecf.DetallesItems.Item;
  assert.equal(items[0].IndicadorFacturacion, 1);
  assert.equal(items[1].IndicadorFacturacion, 4);
});

test('ITBIS incluido: el precio y el monto de la línea llevan el ITBIS', () => {
  const ecf = armar({
    itbisIncluido: true,
    lineas: [gravado('Cable', 1, 118)],
    totalGuardado: 118,
    itbisGuardado: 18,
  });
  const t = ecf.Encabezado.Totales;
  assert.equal(ecf.Encabezado.IdDoc.IndicadorMontoGravado, 1);
  assert.equal(t.MontoGravadoTotal, 100);
  assert.equal(t.MontoGravadoI1, 100);
  assert.equal(t.TotalITBIS, 18);
  assert.equal(t.TotalITBIS1, 18);
  assert.equal(t.MontoTotal, 118);
  assert.equal(ecf.DetallesItems.Item[0].MontoItem, 118);
  assert.equal(ecf.DetallesItems.Item[0].PrecioUnitarioItem, 118);
});

test('ITBIS incluido con una línea exenta: el exento no se descompone', () => {
  const ecf = armar({
    itbisIncluido: true,
    lineas: [gravado('Cable', 1, 118), exento('Agua', 1, 50)],
    totalGuardado: 168,
    itbisGuardado: 18,
  });
  const t = ecf.Encabezado.Totales;
  assert.equal(t.MontoGravadoTotal, 100);
  assert.equal(t.MontoExento, 50);
  assert.equal(t.TotalITBIS, 18);
  assert.equal(t.MontoTotal, 168);
});

test('El ITBIS se calcula sobre el total gravado, no línea por línea', () => {
  // Tres líneas de 0.30: por línea saldría 0.05 + 0.05 + 0.05 = 0.15,
  // sobre el total (0.90) sale 0.16, que es lo que guarda el carrito.
  const ecf = armar({
    lineas: [gravado('A', 1, 0.3), gravado('B', 1, 0.3), gravado('C', 1, 0.3)],
    totalGuardado: 1.06,
    itbisGuardado: 0.16,
  });
  assert.equal(ecf.Encabezado.Totales.TotalITBIS, 0.16);
  assert.equal(ecf.Encabezado.Totales.MontoTotal, 1.06);
});

// Réplica de las fórmulas de cart-provider.tsx (sumas sin redondear por línea):
// lo que el carrito guarda en sales.total y sales.itbis_amount.
const redondear = (n) => Math.round(n * 100) / 100;
const totalesDelCarrito = (lineas, incluido) => {
  const bruto = lineas.reduce((acc, l) => acc + l.precio * l.cantidad, 0);
  const gravada = lineas.reduce((acc, l) => (l.itbis ? acc + l.precio * l.cantidad : acc), 0);
  const itbis = incluido
    ? redondear((gravada * ITBIS_TASA) / (1 + ITBIS_TASA))
    : redondear(gravada * ITBIS_TASA);
  return { total: incluido ? bruto : bruto + itbis, itbis };
};

// Tres líneas con cantidades de 2 decimales (lo más que acepta la DGII); sumar
// los renglones ya redondeados da 633.98 y el carrito guarda 633.973 de bruto.
const lineasDecimales = [
  gravado('Tubo', 1.37, 42.48),
  gravado('Cable', 2.03, 117.89),
  gravado('Cuerda', 2.83, 118.89),
];

test('Cantidades decimales, ITBIS aparte: los totales son los que guarda el carrito', () => {
  const { total, itbis } = totalesDelCarrito(lineasDecimales, false);
  const ecf = armar({ lineas: lineasDecimales, totalGuardado: total, itbisGuardado: itbis });
  const t = ecf.Encabezado.Totales;
  assert.equal(t.MontoTotal, 748.09);
  assert.equal(t.TotalITBIS, itbis);
  assert.equal(t.TotalITBIS, 114.12);
  assert.equal(t.TotalITBIS1, 114.12);
  assert.equal(t.MontoGravadoTotal, 633.97);
  // Cada renglón va redondeado; su suma (633.98) puede diferir de Totales.
  assert.deepEqual(ecf.DetallesItems.Item.map((i) => i.MontoItem), [58.2, 239.32, 336.46]);
});

test('Cantidades decimales, ITBIS incluido: los totales son los que guarda el carrito', () => {
  const { total, itbis } = totalesDelCarrito(lineasDecimales, true);
  const ecf = armar({
    itbisIncluido: true,
    lineas: lineasDecimales,
    totalGuardado: total,
    itbisGuardado: itbis,
  });
  const t = ecf.Encabezado.Totales;
  assert.equal(t.MontoTotal, 633.97);
  assert.equal(t.TotalITBIS, 96.71);
  assert.equal(t.MontoGravadoTotal, 537.26);
});

test('Cantidades decimales: lo guardado ya redondeado a centavos también cuadra', () => {
  const ecf = armar({ lineas: lineasDecimales, totalGuardado: 748.09, itbisGuardado: 114.12 });
  assert.equal(ecf.Encabezado.Totales.MontoTotal, 748.09);
});

test('Cantidad con 3 decimales no se arma: la DGII acepta 2 como máximo', () => {
  // MSeller la rechaza con CANTIDAD_ITEM_DECIMAL_OVERFLOW (E310000000009 de la
  // demo, 2.375 lb, 15-nov-2026); se corta antes de gastar el envío.
  const r = armarEcf(datos({ lineas: [gravado('Clavos (lb)', 2.375, 47.5)], totalGuardado: 133.12, itbisGuardado: 20.31 }));
  assert.equal(r.ok, false);
  assert.match(r.error, /Clavos \(lb\)/);
  assert.match(r.error, /2 decimales/);
});

test('Carritos con cantidades de 2 decimales siempre cuadran con lo que guarda el carrito', () => {
  // Generador determinista (LCG) para que la prueba no sea intermitente.
  let semilla = 20261102;
  const azar = () => {
    semilla = (semilla * 1664525 + 1013904223) % 4294967296;
    return semilla / 4294967296;
  };
  let armados = 0;
  for (let n = 0; n < 3000; n++) {
    const cuantas = 1 + Math.floor(azar() * 10);
    const lineas = [];
    for (let i = 0; i < cuantas; i++) {
      const cantidad = Math.round((0.1 + azar() * 9.9) * 100) / 100;
      const precio = Math.round((1 + azar() * 499) * 100) / 100;
      lineas.push({ nombre: `P${i}`, cantidad, precio, itbis: azar() < 0.7, servicio: false });
    }
    for (const incluido of [false, true]) {
      const { total, itbis } = totalesDelCarrito(lineas, incluido);
      const r = armarEcf(datos({ itbisIncluido: incluido, lineas, totalGuardado: total, itbisGuardado: itbis }));
      assert.equal(r.ok, true, r.ok ? '' : `${r.error} ${JSON.stringify({ lineas, incluido })}`);
      armados++;
    }
  }
  assert.equal(armados, 6000);
});

test('Solo exentas: no lleva claves de monto gravado ni de ITBIS', () => {
  const ecf = armar({
    itbisIncluido: true,
    lineas: [exento('Agua', 2, 25)],
    totalGuardado: 50,
    itbisGuardado: 0,
  });
  const t = ecf.Encabezado.Totales;
  assert.deepEqual(t, { MontoExento: 50, MontoTotal: 50 });
  // Sin líneas gravadas no hay nada que "incluir".
  assert.equal(ecf.Encabezado.IdDoc.IndicadorMontoGravado, 0);
});

test('Solo gravadas: no lleva MontoExento', () => {
  const t = armar().Encabezado.Totales;
  assert.equal('MontoExento' in t, false);
});

test('Cantidad decimal: 2.5 x 10 da MontoItem 25', () => {
  const ecf = armar({
    lineas: [exento('Arroz (lb)', 2.5, 10)],
    totalGuardado: 25,
    itbisGuardado: 0,
  });
  const item = ecf.DetallesItems.Item[0];
  assert.equal(item.CantidadItem, 2.5);
  assert.equal(item.PrecioUnitarioItem, 10);
  assert.equal(item.MontoItem, 25);
});

test('E31 a crédito', () => {
  const ecf = armar({
    tipo: 31,
    encf: 'E310000000005',
    vencimientoSecuencia: '2028-12-31',
    comprador: { rnc: '101023122', nombre: 'Cliente Prueba SRL' },
    aCredito: true,
    fechaLimitePago: '2026-11-29',
  });
  const id = ecf.Encabezado.IdDoc;
  assert.equal(id.TipoeCF, 31);
  assert.equal(id.TipoPago, 2);
  assert.equal(id.FechaLimitePago, '29-11-2026');
  assert.equal(id.FechaVencimientoSecuencia, '31-12-2028');
  assert.deepEqual(ecf.Encabezado.Comprador, {
    RNCComprador: '101023122',
    RazonSocialComprador: 'Cliente Prueba SRL',
  });
});

test('E31 al contado no lleva fecha límite de pago', () => {
  const ecf = armar({
    tipo: 31,
    vencimientoSecuencia: '2028-12-31',
    comprador: { rnc: '101023122', nombre: 'Cliente Prueba SRL' },
    fechaLimitePago: '2026-11-29',
  });
  assert.equal(ecf.Encabezado.IdDoc.TipoPago, 1);
  assert.equal(ecf.Encabezado.IdDoc.FechaLimitePago, undefined);
});

test('E31 sin comprador no se arma', () => {
  const r = armarEcf(datos({ tipo: 31, vencimientoSecuencia: '2028-12-31', comprador: null }));
  assert.equal(r.ok, false);
  assert.match(r.error, /RNC del cliente/);
});

test('E31 con RNC en blanco tampoco se arma', () => {
  const r = armarEcf(datos({
    tipo: 31,
    vencimientoSecuencia: '2028-12-31',
    comprador: { rnc: '  ', nombre: 'Cliente' },
  }));
  assert.equal(r.ok, false);
  assert.match(r.error, /RNC del cliente/);
});

test('E31 sin vencimiento de la secuencia no se arma', () => {
  const r = armarEcf(datos({
    tipo: 31,
    comprador: { rnc: '101023122', nombre: 'Cliente Prueba SRL' },
  }));
  assert.equal(r.ok, false);
  assert.match(r.error, /vencimiento/i);
});

test('E31 a crédito sin fecha límite de pago no se arma', () => {
  const r = armarEcf(datos({
    tipo: 31,
    vencimientoSecuencia: '2028-12-31',
    comprador: { rnc: '101023122', nombre: 'Cliente Prueba SRL' },
    aCredito: true,
  }));
  assert.equal(r.ok, false);
  assert.match(r.error, /fecha límite/i);
});

test('E34 anula con referencia', () => {
  const referencia = { encf: 'E320000000007', fechaEmision: '2026-10-01', masDe30Dias: false };
  const ecf = armar({
    tipo: 34,
    encf: 'E340000000001',
    vencimientoSecuencia: '2028-12-31',
    referencia,
  });
  assert.deepEqual(ecf.InformacionReferencia, {
    NCFModificado: 'E320000000007',
    FechaNCFModificado: '01-10-2026',
    CodigoModificacion: 1,
  });
  assert.equal(ecf.Encabezado.IdDoc.IndicadorNotaCredito, 0);
  assert.equal(ecf.Encabezado.IdDoc.FechaVencimientoSecuencia, undefined);

  const vieja = armar({
    tipo: 34,
    encf: 'E340000000001',
    referencia: { ...referencia, masDe30Dias: true },
  });
  assert.equal(vieja.Encabezado.IdDoc.IndicadorNotaCredito, 1);
});

test('E34 que corrige montos (recuperación) lleva CodigoModificacion 3; sin código sigue siendo 1', () => {
  const referencia = { encf: 'E320000000007', fechaEmision: '2026-10-01', masDe30Dias: true };
  const corrige = armar({ tipo: 34, encf: 'E340000000002', referencia: { ...referencia, codigoModificacion: 3 } });
  assert.equal(corrige.InformacionReferencia.CodigoModificacion, 3);
  const anula = armar({ tipo: 34, encf: 'E340000000003', referencia });
  assert.equal(anula.InformacionReferencia.CodigoModificacion, 1);
});

test('E34 sin comprador (venta a consumidor final) usa Consumidor Final', () => {
  const ecf = armar({
    tipo: 34,
    encf: 'E340000000001',
    referencia: { encf: 'E320000000007', fechaEmision: '2026-10-01', masDe30Dias: false },
  });
  assert.equal(ecf.Encabezado.Comprador.RNCComprador, '00000000000');
});

test('E34 sin referencia no se arma', () => {
  const r = armarEcf(datos({ tipo: 34, encf: 'E340000000001' }));
  assert.equal(r.ok, false);
  assert.match(r.error, /referencia/i);
});

test('Solo el E34 lleva InformacionReferencia ni IndicadorNotaCredito', () => {
  const ecf = armar({ referencia: { encf: 'E320000000007', fechaEmision: '2026-10-01', masDe30Dias: true } });
  assert.equal('InformacionReferencia' in ecf, false);
  assert.equal(ecf.Encabezado.IdDoc.IndicadorNotaCredito, undefined);
});

// E44 (régimen especial: zonas francas y demás): solo admite líneas exentas o no
// facturables. Con ITBIS MSeller lo rechaza (INDICADOR_FACTURACION_NOT_ALLOWED_FOR_TYPE,
// E440000000001 de la demo, 15-nov-2026).
const datosE44 = (over = {}) => ({
  tipo: 44,
  encf: 'E440000000001',
  vencimientoSecuencia: '2028-12-31',
  comprador: { rnc: '132662067', nombre: 'ZONA FRANCA INDUSTRIAL CABALLONA SRL' },
  ...over,
});

test('E44 exento se arma: líneas con IndicadorFacturacion 4 y sin ITBIS', () => {
  const ecf = armar(datosE44({ lineas: [exento('Cover', 1, 300)], totalGuardado: 300, itbisGuardado: 0 }));
  assert.equal(ecf.Encabezado.IdDoc.TipoeCF, 44);
  assert.equal(ecf.DetallesItems.Item[0].IndicadorFacturacion, 4);
  assert.deepEqual(ecf.Encabezado.Totales, { MontoExento: 300, MontoTotal: 300 });
  // El esquema del 44 no tiene IndicadorMontoGravado: la DGII lo rechazó con código 3.
  assert.equal('IndicadorMontoGravado' in ecf.Encabezado.IdDoc, false);
  assert.deepEqual(Object.keys(ecf.Encabezado.IdDoc), [
    'TipoeCF', 'eNCF', 'FechaVencimientoSecuencia', 'TipoIngresos', 'TipoPago',
  ]);
});

test('Los demás tipos sí llevan IndicadorMontoGravado (el E45 lo llevó y fue aceptado)', () => {
  for (const tipo of [31, 32, 45]) {
    const comprador = tipo === 32 ? null : { rnc: '401506254', nombre: 'DGII' };
    const ecf = armar({ tipo, comprador, vencimientoSecuencia: '2028-12-31' });
    assert.equal(ecf.Encabezado.IdDoc.IndicadorMontoGravado, 0, String(tipo));
  }
});

test('E44 con una línea gravada no se arma', () => {
  const r = armarEcf(datos(datosE44({ lineas: [gravado('Cover', 1, 300)], totalGuardado: 354, itbisGuardado: 54 })));
  assert.equal(r.ok, false);
  assert.match(r.error, /régimen especial/i);
  assert.match(r.error, /exent/i);
});

test('Servicio marca IndicadorBienoServicio 2', () => {
  const ecf = armar({
    lineas: [
      { nombre: 'Instalación', cantidad: 1, precio: 100, itbis: true, servicio: true },
      gravado('Cable', 1, 100),
    ],
    totalGuardado: 236,
    itbisGuardado: 36,
  });
  assert.equal(ecf.DetallesItems.Item[0].IndicadorBienoServicio, 2);
  assert.equal(ecf.DetallesItems.Item[1].IndicadorBienoServicio, 1);
});

test('Cuadre: un centavo de diferencia pasa, dos no', () => {
  const lineas = [gravado('Cable', 1, 100), exento('Agua', 1, 50)];
  const mal = armarEcf(datos({ lineas, totalGuardado: 168.02, itbisGuardado: 18 }));
  assert.equal(mal.ok, false);
  assert.match(mal.error, /no cuadra/);
  const bien = armarEcf(datos({ lineas, totalGuardado: 168.01, itbisGuardado: 18 }));
  assert.equal(bien.ok, true);
});

test('Cuadre: el ITBIS guardado también se compara', () => {
  const r = armarEcf(datos({ totalGuardado: 118, itbisGuardado: 17 }));
  assert.equal(r.ok, false);
  assert.match(r.error, /no cuadra/);
  assert.match(r.error, /ITBIS/);
});

test('Sin líneas o con líneas inválidas no se arma', () => {
  assert.equal(armarEcf(datos({ lineas: [] })).ok, false);
  assert.equal(armarEcf(datos({ lineas: [gravado('X', 0, 100)] })).ok, false);
  assert.equal(armarEcf(datos({ lineas: [gravado('X', 1, -5)] })).ok, false);
});

test('NumeroLinea empieza en 1 y es consecutivo; FechaHoraFirma va vacía', () => {
  const ecf = armar({
    lineas: [gravado('A', 1, 10), gravado('B', 1, 10), exento('C', 1, 10)],
    totalGuardado: 33.6,
    itbisGuardado: 3.6,
  });
  assert.deepEqual(ecf.DetallesItems.Item.map((i) => i.NumeroLinea), [1, 2, 3]);
  assert.equal(ecf.FechaHoraFirma, '');
});

test('NombreItem se recorta a 80 caracteres', () => {
  const largo = 'X'.repeat(120);
  const ecf = armar({ lineas: [gravado(`  ${largo}  `, 1, 100)] });
  assert.equal(ecf.DetallesItems.Item[0].NombreItem.length, 80);
});

test('Fechas con formato inválido no se arman', () => {
  const r = armarEcf(datos({ fechaEmision: '30/10/2026' }));
  assert.equal(r.ok, false);
  assert.match(r.error, /fecha/i);
});

test('fechaLocal: pasada la medianoche UTC sigue siendo el día anterior en Santo Domingo', () => {
  assert.equal(fechaLocal('2026-10-31T03:30:00Z', 'America/Santo_Domingo'), '2026-10-30');
  assert.equal(fechaLocal('2026-10-31T04:30:00Z', 'America/Santo_Domingo'), '2026-10-31');
  assert.equal(fechaLocal('2026-10-31T03:30:00Z', 'UTC'), '2026-10-31');
});

test('aFechaDgii pasa de YYYY-MM-DD a DD-MM-YYYY', () => {
  assert.equal(aFechaDgii('2026-10-30'), '30-10-2026');
  assert.throws(() => aFechaDgii('30-10-2026'));
});

test('lineasDesdeItems usa custom_price cuando existe', () => {
  const [l] = lineasDesdeItems([
    { product_name: 'Cable', quantity: 2, price: 500, custom_price: 450, itbis: true },
  ]);
  assert.deepEqual(l, { nombre: 'Cable', cantidad: 2, precio: 450, itbis: true, servicio: false });
});

test('lineasDesdeItems: custom_price null usa price; es_servicio null es falso', () => {
  const ls = lineasDesdeItems([
    { product_name: 'A', quantity: 1, price: 500, custom_price: null, itbis: false, es_servicio: null },
    { product_name: 'B', quantity: 1, price: 80, custom_price: null, itbis: true, es_servicio: true },
  ]);
  assert.equal(ls[0].precio, 500);
  assert.equal(ls[0].servicio, false);
  assert.equal(ls[1].servicio, true);
});

test('Una venta de 2 x 450 con ITBIS aparte (desde sale_items) cuadra con 1062', () => {
  const lineas = lineasDesdeItems([
    { product_name: 'Cable', quantity: 2, price: 500, custom_price: 450, itbis: true },
  ]);
  const r = armarEcf(datos({ lineas, totalGuardado: 1062, itbisGuardado: 162 }));
  assert.equal(r.ok, true, r.ok ? '' : r.error);
  assert.equal(r.json.ECF.Encabezado.Totales.MontoTotal, 1062);
});

// ---------------------------------------------------------------------------
// Propina legal (10 % de ley): impuesto adicional 001 del e-CF
// ---------------------------------------------------------------------------

// JSON de referencia SIN propina, generado el 2026-12-02 con el armar.ts de antes de
// la propina (commit 3cc12c6): los casos de este archivo y 10 carritos al azar.
const SIN_PROPINA = JSON.parse(readFileSync(new URL('./fixtures/ecf/sin-propina.json', import.meta.url), 'utf8'));

test('Sin propina el JSON sale idéntico, byte a byte, al de antes de la propina', () => {
  assert.ok(SIN_PROPINA.length >= 30);
  const variantes = [{}, { propinaLegal: 0 }, { propinaLegal: 0, propinaIncluida: false }, { propinaLegal: 0, propinaIncluida: true }];
  for (const caso of SIN_PROPINA) {
    for (const extra of variantes) {
      const r = armarEcf({ ...caso.datos, ...extra });
      const nombre = `${caso.nombre} ${JSON.stringify(extra)}`;
      assert.equal(r.ok, true, `${nombre}: ${r.ok ? '' : r.error}`);
      assert.deepEqual(r.json, caso.ecf, nombre);
      // deepEqual no mira el orden de las claves; el JSON que se firma sí.
      assert.equal(JSON.stringify(r.json), JSON.stringify(caso.ecf), nombre);
    }
  }
});

const PROPINA_001 = { ImpuestoAdicional: [{ TipoImpuesto: '001' }] };
// Los montos de la propina van como texto con 2 decimales ('25.00'): con número entero
// la DGII respondió 500 en TesteCF. La tasa sigue siendo el número 10.
const totalesPropina = (propinaTexto) => ({
  ImpuestoAdicional: [{ TipoImpuesto: '001', TasaImpuestoAdicional: 10, OtrosImpuestosAdicionales: propinaTexto }],
});
const MONTO_TEXTO = /^\d+\.\d{2}$/;

// Un plato de 350 con ITBIS aparte y la propina encima: 350 + 63 + 35 = 448.
const conPropina = (over = {}) => ({
  lineas: [gravado('Chivo guisado', 1, 350)],
  totalGuardado: 448,
  itbisGuardado: 63,
  propinaLegal: 35,
  ...over,
});

test('PROPINA_TASA es 10%', () => {
  assert.equal(PROPINA_TASA, 0.1);
});

test('E32 con propina encima: impuesto adicional 001 en la línea y en los totales; MontoTotal la incluye', () => {
  const ecf = armar(conPropina());
  const item = ecf.DetallesItems.Item[0];
  assert.deepEqual(item.TablaImpuestoAdicional, PROPINA_001);
  assert.deepEqual(Object.keys(item), [
    'NumeroLinea', 'IndicadorFacturacion', 'NombreItem', 'IndicadorBienoServicio', 'CantidadItem',
    'PrecioUnitarioItem', 'TablaImpuestoAdicional', 'MontoItem',
  ]);
  // Con propina la línea gravada va con su ITBIS (IndicadorMontoGravado 1): 350 + 18 % = 413.
  assert.equal(item.PrecioUnitarioItem, 413);
  assert.equal(item.MontoItem, 413);

  const t = ecf.Encabezado.Totales;
  assert.equal(t.MontoImpuestoAdicional, '35.00');
  assert.deepEqual(t.ImpuestosAdicionales.ImpuestoAdicional[0], {
    TipoImpuesto: '001', TasaImpuestoAdicional: 10, OtrosImpuestosAdicionales: '35.00',
  });
  assert.equal(t.MontoTotal, 448);
  assert.equal(t.MontoGravadoTotal, 350, 'la propina no entra en la base del ITBIS');
  assert.equal(t.TotalITBIS, 63);
  assert.deepEqual(Object.keys(t), [
    'MontoGravadoTotal', 'MontoGravadoI1', 'ITBIS1', 'TotalITBIS', 'TotalITBIS1',
    'MontoImpuestoAdicional', 'ImpuestosAdicionales', 'MontoTotal',
  ]);
  assert.equal(ecf.Encabezado.IdDoc.IndicadorMontoGravado, 1);
});

// Compuerta T4 (TesteCF, 2-dic-2026): con IndicadorMontoGravado 0 y la propina la DGII
// respondió 500 (E320000000012 y 14); con 1 aceptó (E320000000013 y la nota E340000000008).
test('Propina encima con ITBIS aparte: 1 x 250 va a 295 con IndicadorMontoGravado 1 y los Totales no cambian', () => {
  const ecf = armar(conPropina({
    lineas: [gravado('Mofongo', 1, 250)],
    totalGuardado: 320,
    itbisGuardado: 45,
    propinaLegal: 25,
  }));
  assert.equal(ecf.Encabezado.IdDoc.IndicadorMontoGravado, 1);
  const item = ecf.DetallesItems.Item[0];
  assert.equal(item.PrecioUnitarioItem, 295);
  assert.equal(item.MontoItem, 295);
  assert.deepEqual(item.TablaImpuestoAdicional, PROPINA_001);
  assert.deepEqual(ecf.Encabezado.Totales, {
    MontoGravadoTotal: 250,
    MontoGravadoI1: 250,
    ITBIS1: 18,
    TotalITBIS: 45,
    TotalITBIS1: 45,
    MontoImpuestoAdicional: '25.00',
    ImpuestosAdicionales: totalesPropina('25.00'),
    MontoTotal: 320,
  });
});

test('Propina encima con ITBIS aparte y una exenta: la gravada lleva su ITBIS, la exenta queda igual', () => {
  const ecf = armar(conPropina({
    lineas: [gravado('Mofongo', 1, 250), exento('Agua', 1, 100)],
    totalGuardado: 430,
    itbisGuardado: 45,
    propinaLegal: 35,
  }));
  assert.equal(ecf.Encabezado.IdDoc.IndicadorMontoGravado, 1);
  const items = ecf.DetallesItems.Item;
  assert.deepEqual(items.map((i) => i.PrecioUnitarioItem), [295, 100]);
  assert.deepEqual(items.map((i) => i.MontoItem), [295, 100]);
  assert.deepEqual(items.map((i) => i.IndicadorFacturacion), [1, 4]);
  assert.deepEqual(ecf.Encabezado.Totales, {
    MontoGravadoTotal: 250,
    MontoGravadoI1: 250,
    MontoExento: 100,
    ITBIS1: 18,
    TotalITBIS: 45,
    TotalITBIS1: 45,
    MontoImpuestoAdicional: '35.00',
    ImpuestosAdicionales: totalesPropina('35.00'),
    MontoTotal: 430,
  });
});

test('Propina encima con ITBIS aparte, cantidad 3: el precio unitario con ITBIS lleva 4 decimales', () => {
  // 3 x 99.99 = 299.97; ITBIS 53.99; propina 30; total 383.96.
  const ecf = armar(conPropina({
    lineas: [gravado('Picalonga', 3, 99.99)],
    totalGuardado: 383.96,
    itbisGuardado: 53.99,
    propinaLegal: 30,
  }));
  assert.equal(ecf.Encabezado.IdDoc.IndicadorMontoGravado, 1);
  const item = ecf.DetallesItems.Item[0];
  assert.equal(item.CantidadItem, 3);
  assert.equal(item.PrecioUnitarioItem, 117.9882);
  assert.equal(item.MontoItem, 353.96);
  const t = ecf.Encabezado.Totales;
  assert.equal(t.MontoGravadoTotal, 299.97);
  assert.equal(t.TotalITBIS, 53.99);
  assert.equal(t.MontoImpuestoAdicional, '30.00');
  assert.equal(t.MontoTotal, 383.96);
});

// Compuerta T4, ajuste 2 (TesteCF, 2-dic-2026): con la propina entera en el JSON (25, 65)
// la DGII respondió 500 (E320000000012, 14, 15, 16); con centavos (12.5, 82.03) aceptó
// (E320000000013, E320000000017, E340000000008). Va como texto con 2 decimales.
test('Los montos de la propina van como texto con 2 decimales: 1 x 250 da "25.00" y 0.5 x 250 da "12.50"', () => {
  const uno = armar(conPropina({ lineas: [gravado('Mofongo', 1, 250)], totalGuardado: 320, itbisGuardado: 45, propinaLegal: 25 }));
  const t1 = uno.Encabezado.Totales;
  assert.equal(t1.MontoImpuestoAdicional, '25.00');
  assert.equal(t1.ImpuestosAdicionales.ImpuestoAdicional[0].OtrosImpuestosAdicionales, '25.00');
  assert.equal(t1.ImpuestosAdicionales.ImpuestoAdicional[0].TasaImpuestoAdicional, 10, 'la tasa sigue siendo número');
  // Los demás montos enteros siguen como número (la DGII los acepta así).
  assert.equal(t1.MontoTotal, 320);
  assert.equal(t1.TotalITBIS, 45);
  assert.equal(t1.MontoGravadoI1, 250);
  assert.match(JSON.stringify(t1), /"MontoImpuestoAdicional":"25\.00"/);
  assert.match(JSON.stringify(t1), /"OtrosImpuestosAdicionales":"25\.00"/);

  // El diagnóstico A5 aceptado en TesteCF (E320000000017): 0.5 x 250, línea 295 → 147.5.
  const medio = armar(conPropina({ lineas: [gravado('Mofongo', 0.5, 250)], totalGuardado: 160, itbisGuardado: 22.5, propinaLegal: 12.5 }));
  const item = medio.DetallesItems.Item[0];
  assert.equal(item.PrecioUnitarioItem, 295);
  assert.equal(item.CantidadItem, 0.5);
  assert.equal(item.MontoItem, 147.5);
  const t2 = medio.Encabezado.Totales;
  assert.equal(t2.MontoImpuestoAdicional, '12.50');
  assert.deepEqual(t2.ImpuestosAdicionales, totalesPropina('12.50'));
  assert.equal(t2.MontoTotal, 160);
});

test('montoTexto: 2 decimales exactos, sin ruido de coma flotante ni "-0.00"', () => {
  assert.equal(montoTexto(25), '25.00');
  assert.equal(montoTexto(12.5), '12.50');
  assert.equal(montoTexto(82.03), '82.03');
  assert.equal(montoTexto(0.1 + 0.2), '0.30');
  assert.equal(montoTexto(117.19), '117.19');
  assert.equal(montoTexto(1000000.07), '1000000.07');
  assert.equal(montoTexto(0), '0.00');
  assert.equal(montoTexto(-0), '0.00');
  assert.equal(montoTexto(-0.001), '0.00');
  // Toda propina en centavos enteros de 0.01 a 20,000.00 sale con sus 2 decimales.
  for (let c = 0; c <= 2000000; c += 7) {
    const esperado = `${Math.floor(c / 100)}.${String(c % 100).padStart(2, '0')}`;
    if (montoTexto(c / 100) !== esperado) assert.fail(`${c / 100}: ${montoTexto(c / 100)} ≠ ${esperado}`);
    // Y la propina de la regla (centavos / 100) pasada por una suma con ruido.
    if (montoTexto(c / 100 + 1e-9) !== esperado) assert.fail(`${c / 100} + ruido: ${montoTexto(c / 100 + 1e-9)}`);
  }
});

test('Con propina siempre IndicadorMontoGravado 1, en los tres modos y con solo exentas; el E44 no lo lleva', () => {
  const casos = [
    conPropina(),
    conPropina({ itbisIncluido: true, lineas: [gravado('Chivo guisado', 1, 413)] }),
    conPropina({ itbisIncluido: true, propinaIncluida: true, lineas: [gravado('Chivo guisado', 1, 448)] }),
    conPropina({ lineas: [exento('Agua', 1, 350)], totalGuardado: 385, itbisGuardado: 0 }),
  ];
  for (const c of casos) {
    assert.equal(armar(c).Encabezado.IdDoc.IndicadorMontoGravado, 1, JSON.stringify(c.lineas));
  }
  const e44 = armar(datosE44(conPropina({ lineas: [exento('Cover', 1, 300)], totalGuardado: 330, itbisGuardado: 0, propinaLegal: 30 })));
  assert.equal('IndicadorMontoGravado' in e44.Encabezado.IdDoc, false);
  assert.equal(e44.DetallesItems.Item[0].MontoItem, 300);
  assert.equal(e44.Encabezado.Totales.MontoImpuestoAdicional, '30.00');
});

test('Propina encima con una línea exenta: las dos líneas llevan el 001 y la propina sale de toda la base', () => {
  const ecf = armar(conPropina({
    lineas: [gravado('Chivo guisado', 1, 350), exento('Agua', 1, 100)],
    totalGuardado: 558,
    propinaLegal: 45,
  }));
  assert.deepEqual(ecf.DetallesItems.Item.map((i) => i.TablaImpuestoAdicional), [PROPINA_001, PROPINA_001]);
  assert.deepEqual(ecf.Encabezado.Totales, {
    MontoGravadoTotal: 350,
    MontoGravadoI1: 350,
    MontoExento: 100,
    ITBIS1: 18,
    TotalITBIS: 63,
    TotalITBIS1: 63,
    MontoImpuestoAdicional: '45.00',
    ImpuestosAdicionales: totalesPropina('45.00'),
    MontoTotal: 558,
  });
});

test('ITBIS incluido y propina encima: el precio de la línea lleva el ITBIS y no la propina', () => {
  const ecf = armar(conPropina({ itbisIncluido: true, lineas: [gravado('Chivo guisado', 1, 413)] }));
  const item = ecf.DetallesItems.Item[0];
  assert.equal(item.PrecioUnitarioItem, 413);
  assert.equal(item.MontoItem, 413);
  assert.deepEqual(item.TablaImpuestoAdicional, PROPINA_001);
  const t = ecf.Encabezado.Totales;
  assert.equal(ecf.Encabezado.IdDoc.IndicadorMontoGravado, 1);
  assert.equal(t.MontoGravadoTotal, 350);
  assert.equal(t.TotalITBIS, 63);
  assert.equal(t.MontoImpuestoAdicional, '35.00');
  assert.equal(t.MontoTotal, 448);
});

test('ITBIS y 10 % incluidos: la línea de 448 sale a 413 (con ITBIS, sin propina) y el total sigue en 448', () => {
  const ecf = armar(conPropina({ itbisIncluido: true, propinaIncluida: true, lineas: [gravado('Chivo guisado', 1, 448)] }));
  const item = ecf.DetallesItems.Item[0];
  assert.equal(item.PrecioUnitarioItem, 413);
  assert.equal(item.MontoItem, 413);
  assert.deepEqual(item.TablaImpuestoAdicional, PROPINA_001);
  const t = ecf.Encabezado.Totales;
  assert.equal(ecf.Encabezado.IdDoc.IndicadorMontoGravado, 1);
  assert.equal(t.MontoGravadoTotal, 350);
  assert.equal(t.TotalITBIS, 63);
  assert.equal(t.MontoImpuestoAdicional, '35.00');
  assert.deepEqual(t.ImpuestosAdicionales, totalesPropina('35.00'));
  assert.equal(t.MontoTotal, 448);
});

test('ITBIS y 10 % incluidos con una línea exenta (448 + 110) cuadran con el total guardado 558', () => {
  const ecf = armar(conPropina({
    itbisIncluido: true,
    propinaIncluida: true,
    lineas: [gravado('Chivo guisado', 2, 224), exento('Agua', 1, 110)],
    totalGuardado: 558,
    propinaLegal: 45,
  }));
  const items = ecf.DetallesItems.Item;
  assert.deepEqual(items.map((i) => i.PrecioUnitarioItem), [206.5, 100]);
  assert.deepEqual(items.map((i) => i.MontoItem), [413, 100]);
  assert.deepEqual(ecf.Encabezado.Totales, {
    MontoGravadoTotal: 350,
    MontoGravadoI1: 350,
    MontoExento: 100,
    ITBIS1: 18,
    TotalITBIS: 63,
    TotalITBIS1: 63,
    MontoImpuestoAdicional: '45.00',
    ImpuestosAdicionales: totalesPropina('45.00'),
    MontoTotal: 558,
  });
});

test('10 % incluido: un precio que no da exacto lleva el precio unitario con 4 decimales', () => {
  // 500 con ITBIS y 10 % dentro: base 390.625, sin la propina 460.9375.
  const r = armarEcf(datos(conPropina({
    itbisIncluido: true,
    propinaIncluida: true,
    lineas: [gravado('Parrillada', 3, 500)],
    totalGuardado: 1500,
    itbisGuardado: 210.94,
    propinaLegal: 117.19,
  })));
  assert.equal(r.ok, true, r.ok ? '' : r.error);
  const item = r.json.ECF.DetallesItems.Item[0];
  assert.equal(item.PrecioUnitarioItem, 460.9375);
  assert.equal(item.MontoItem, 1382.81);
  const t = r.json.ECF.Encabezado.Totales;
  assert.equal(t.MontoTotal, 1500);
  assert.equal(t.TotalITBIS, 210.94);
  assert.equal(t.MontoImpuestoAdicional, '117.19');
  assert.equal(t.MontoGravadoTotal, 1171.87, 'base = total − ITBIS − propina, al centavo');
});

test('10 % incluido con el gravado en 0 (cortesía) y una exenta: ningún monto negativo y todo suma el total', () => {
  // Revisión de la Task 3: con [0 gravado, 0.16 exento] el gravado salía -0.01 y el exento 0.15.
  const r = armarEcf(datos(conPropina({
    itbisIncluido: true,
    propinaIncluida: true,
    lineas: [gravado('Postre de cortesía', 1, 0), exento('Agua', 1, 0.16)],
    totalGuardado: 0.16,
    itbisGuardado: 0,
    propinaLegal: 0.02,
  })));
  assert.equal(r.ok, true, r.ok ? '' : r.error);
  assert.deepEqual(r.json.ECF.Encabezado.Totales, {
    MontoGravadoTotal: 0,
    MontoGravadoI1: 0,
    MontoExento: 0.14,
    ITBIS1: 18,
    TotalITBIS: 0,
    TotalITBIS1: 0,
    MontoImpuestoAdicional: '0.02',
    ImpuestosAdicionales: totalesPropina('0.02'),
    MontoTotal: 0.16,
  });
});

// Comprobaciones de cada armado al azar CON propina (IndicadorMontoGravado 1):
// - Los montos de la propina van como texto con 2 decimales; los demás, como número.
// - Cada línea: |PrecioUnitarioItem × CantidadItem − MontoItem| ≤ 0.01. El precio va a
//   4 decimales (error ≤ 0.00005 × cantidad; con cantidades ≤ 10, ≤ 0.0005) y MontoItem a
//   2 (≤ 0.005): queda ≤ 0.0055, la misma holgura del 322.6563 que TesteCF aceptó.
// - |Σ MontoItem gravados − (MontoGravadoI1 + TotalITBIS1)| ≤ 1 centavo por línea: cada
//   MontoItem se redondea solo y los Totales sobre la suma (en centavos enteros).
// - Base gravada + exento + ITBIS + propina = MontoTotal, al centavo.
const revisarConPropina = (ecf, lineas, caso) => {
  const tt = ecf.Encabezado.Totales;
  const c = (x) => Math.round(Number(x ?? 0) * 100);
  assert.equal(ecf.Encabezado.IdDoc.IndicadorMontoGravado, 1, caso);
  assert.match(tt.MontoImpuestoAdicional, MONTO_TEXTO, caso);
  assert.equal(tt.ImpuestosAdicionales.ImpuestoAdicional[0].OtrosImpuestosAdicionales, tt.MontoImpuestoAdicional, caso);
  assert.equal(tt.ImpuestosAdicionales.ImpuestoAdicional[0].TasaImpuestoAdicional, 10, caso);
  for (const clave of ['MontoGravadoTotal', 'MontoGravadoI1', 'MontoExento', 'TotalITBIS', 'TotalITBIS1', 'MontoTotal']) {
    if (clave in tt) assert.equal(typeof tt[clave], 'number', `${clave} ${caso}`);
  }
  let gravados = 0;
  ecf.DetallesItems.Item.forEach((it, i) => {
    const diferencia = Math.abs(it.PrecioUnitarioItem * it.CantidadItem - it.MontoItem);
    assert.ok(diferencia <= 0.01, `línea ${i + 1}: ${it.PrecioUnitarioItem} × ${it.CantidadItem} vs ${it.MontoItem} ${caso}`);
    if (lineas[i].itbis) gravados += c(it.MontoItem);
  });
  if (lineas.some((l) => l.itbis)) {
    const totales = c(tt.MontoGravadoI1) + c(tt.TotalITBIS1);
    assert.ok(Math.abs(gravados - totales) <= lineas.length, `Σ gravados ${gravados} vs ${totales} ${caso}`);
  }
  assert.equal(c(tt.MontoGravadoTotal) + c(tt.MontoExento) + c(tt.TotalITBIS) + c(tt.MontoImpuestoAdicional), c(tt.MontoTotal), caso);
};

test('Con propina, montos chicos y cortesías a precio 0: ningún monto es negativo y las piezas suman MontoTotal', () => {
  const modos = [
    { itbisIncluido: false, propinaIncluida: false },
    { itbisIncluido: true, propinaIncluida: false },
    { itbisIncluido: true, propinaIncluida: true },
  ];
  const c = (x) => Math.round((x ?? 0) * 100);
  let semilla = 20261204;
  const azar = () => {
    semilla = (semilla * 1664525 + 1013904223) % 4294967296;
    return semilla / 4294967296;
  };
  let armados = 0;
  for (let n = 0; n < 4000; n++) {
    const lineas = [];
    const cuantas = 1 + Math.floor(azar() * 4);
    for (let i = 0; i < cuantas; i++) {
      const cantidad = Math.round((0.1 + azar() * 2.9) * 100) / 100;
      const precio = azar() < 0.3 ? 0 : Math.round(azar() * 200) / 100;
      lineas.push({ nombre: `P${i}`, cantidad, precio, itbis: azar() < 0.5, servicio: false });
    }
    for (const o of modos) {
      const t = totalesConPropinaDeLaVenta(lineas.map((l) => ({ bruto: l.precio * l.cantidad, itbis: l.itbis })), o);
      if (t.propinaLegal === 0) continue; // sin propina es el camino de siempre
      const caso = JSON.stringify({ lineas, o, t });
      const r = armarEcf(datos({
        ...o,
        lineas,
        totalGuardado: t.total,
        itbisGuardado: t.itbisAmount,
        propinaLegal: t.propinaLegal,
      }));
      assert.equal(r.ok, true, `${r.ok ? '' : r.error} ${caso}`);
      const tt = r.json.ECF.Encabezado.Totales;
      for (const clave of ['MontoGravadoTotal', 'MontoGravadoI1', 'MontoExento', 'TotalITBIS', 'TotalITBIS1', 'MontoImpuestoAdicional', 'MontoTotal']) {
        assert.ok(!(Number(tt[clave]) < 0), `${clave} = ${tt[clave]} ${caso}`);
      }
      for (const item of r.json.ECF.DetallesItems.Item) {
        assert.ok(item.MontoItem >= 0 && item.PrecioUnitarioItem >= 0, caso);
      }
      assert.equal(c(tt.MontoGravadoTotal) + c(tt.MontoExento) + c(tt.TotalITBIS) + c(Number(tt.MontoImpuestoAdicional)), c(tt.MontoTotal), caso);
      revisarConPropina(r.json.ECF, lineas, caso);
      armados++;
    }
  }
  assert.ok(armados > 8000, String(armados));
});

test('E34 que anula una venta con propina: la misma propina y el mismo MontoTotal que la venta', () => {
  const zona = 'America/Santo_Domingo';
  const emisor = { rnc: '130000001', razonSocial: 'Restaurante Ejemplo SRL', direccion: 'Calle El Conde #1' };
  for (const [venta, lineas] of [
    [{ total: 448, itbis_amount: 63, itbis_included: false, propina_legal: 35 }, [gravado('Chivo guisado', 1, 350)]],
    [{ total: 558, itbis_amount: 63, itbis_included: true, propina_legal: 45 }, [gravado('Chivo guisado', 1, 448), exento('Agua', 1, 110)]],
  ]) {
    const fila = { ...venta, created_at: '2026-12-02T20:00:00Z', payment_status: 'paid' };
    const comun = { zona, emisor, venta: fila, lineas, cliente: null };
    const factura = armarEcf(datosEcf({ ...comun, tipo: 32, encf: 'E320000000010' }));
    const nota = armarEcf(datosEcf({
      ...comun,
      tipo: 34,
      encf: 'E340000000010',
      // annul_sale copia el total y el ITBIS de la venta (con la propina dentro del total).
      nota: { created_at: '2026-12-03T15:00:00Z', total: venta.total, itbis_amount: venta.itbis_amount, encfOriginal: 'E320000000010' },
    }));
    assert.equal(factura.ok, true, factura.ok ? '' : factura.error);
    assert.equal(nota.ok, true, nota.ok ? '' : nota.error);
    const tf = factura.json.ECF.Encabezado.Totales;
    const tn = nota.json.ECF.Encabezado.Totales;
    assert.equal(tn.MontoImpuestoAdicional, venta.propina_legal.toFixed(2));
    assert.deepEqual(tn.ImpuestosAdicionales, tf.ImpuestosAdicionales);
    assert.deepEqual(tn.ImpuestosAdicionales, totalesPropina(venta.propina_legal.toFixed(2)));
    assert.equal(tn.MontoTotal, venta.total);
    assert.deepEqual(tn, tf);
    assert.deepEqual(nota.json.ECF.DetallesItems, factura.json.ECF.DetallesItems);
    assert.equal(nota.json.ECF.InformacionReferencia.NCFModificado, 'E320000000010');
  }
});

test('Cuadre con propina: la propina guardada también se compara', () => {
  const r = armarEcf(datos(conPropina({ propinaLegal: 36 })));
  assert.equal(r.ok, false);
  assert.match(r.error, /propina/i);
  assert.match(r.error, /no cuadra/);
  // Un centavo de diferencia pasa (como el total y el ITBIS).
  assert.equal(armarEcf(datos(conPropina({ propinaLegal: 35.01, totalGuardado: 448.01 }))).ok, true);
  // El total guardado sin la propina tampoco cuadra.
  const sinPropinaEnElTotal = armarEcf(datos(conPropina({ totalGuardado: 413 })));
  assert.equal(sinPropinaEnElTotal.ok, false);
  assert.match(sinPropinaEnElTotal.error, /total/);
});

test('10 % incluido sin ITBIS incluido no se arma', () => {
  const r = armarEcf(datos(conPropina({ propinaIncluida: true })));
  assert.equal(r.ok, false);
  assert.match(r.error, /ITBIS incluido/);
});

test('Una propina negativa o que no es número no se arma', () => {
  for (const propinaLegal of [-35, Number.NaN, Number.POSITIVE_INFINITY]) {
    const r = armarEcf(datos(conPropina({ propinaLegal })));
    assert.equal(r.ok, false, String(propinaLegal));
    assert.match(r.error, /propina/i);
  }
});

test('totalesConPropina del e-CF es la misma regla que la de la venta (src/lib/totales-venta.ts)', () => {
  const modos = [
    { itbisIncluido: false, propinaIncluida: false },
    { itbisIncluido: true, propinaIncluida: false },
    { itbisIncluido: true, propinaIncluida: true },
  ];
  const fijos = [
    [{ bruto: 350, itbis: true }],
    [{ bruto: 350, itbis: true }, { bruto: 100, itbis: false }],
    [{ bruto: 333.33, itbis: true }],
    [{ bruto: 448, itbis: true }, { bruto: 110, itbis: false }],
    [{ bruto: 413, itbis: true }],
    [{ bruto: 40.15, itbis: false }],
    [{ bruto: 41.05, itbis: false }],
    [{ bruto: 0, itbis: true }],
  ];
  for (const lineas of fijos) {
    for (const o of modos) {
      assert.deepEqual(totalesConPropina(lineas, o), totalesConPropinaDeLaVenta(lineas, o), JSON.stringify({ lineas, o }));
    }
  }
  assert.throws(() => totalesConPropina([{ bruto: 100, itbis: true }], { itbisIncluido: false, propinaIncluida: true }), /ITBIS incluido/);

  let semilla = 20261202;
  const azar = () => {
    semilla = (semilla * 1664525 + 1013904223) % 4294967296;
    return semilla / 4294967296;
  };
  for (let n = 0; n < 20000; n++) {
    const lineas = [];
    const cuantas = 1 + Math.floor(azar() * 8);
    for (let i = 0; i < cuantas; i++) {
      const cantidad = Math.round((0.1 + azar() * 9.9) * 100) / 100;
      const precio = Math.round((1 + azar() * 1999) * 100) / 100;
      lineas.push({ bruto: precio * cantidad, itbis: azar() < 0.7 });
    }
    const o = modos[n % 3];
    assert.deepEqual(totalesConPropina(lineas, o), totalesConPropinaDeLaVenta(lineas, o), JSON.stringify({ lineas, o }));
  }
});

test('propinaIncluidaEnLineas: con ITBIS incluido y propina, las líneas suman el total cobrado', () => {
  const plato = (precio) => [gravado('Chivo guisado', 1, precio)];
  const venta = (over = {}) => ({ itbisIncluido: true, propinaLegal: 35, total: 448, ...over });
  assert.equal(propinaIncluidaEnLineas(plato(448), venta()), true);
  // ITBIS incluido y la propina encima: las líneas suman 413, se cobraron 448.
  assert.equal(propinaIncluidaEnLineas(plato(413), venta()), false);
  // ITBIS aparte: la propina siempre va encima.
  assert.equal(propinaIncluidaEnLineas(plato(448), venta({ itbisIncluido: false })), false);
  // Sin propina no hay nada incluido.
  assert.equal(propinaIncluidaEnLineas(plato(448), venta({ propinaLegal: 0 })), false);
  // Un centavo de holgura (redondeo del total), dos no.
  assert.equal(propinaIncluidaEnLineas(plato(448), venta({ total: 448.01 })), true);
  assert.equal(propinaIncluidaEnLineas(plato(448), venta({ total: 447.99 })), true);
  assert.equal(propinaIncluidaEnLineas(plato(448), venta({ total: 448.02 })), false);
  // Mixta: 448 gravada + 110 exenta = 558.
  assert.equal(
    propinaIncluidaEnLineas([gravado('Chivo guisado', 1, 448), exento('Agua', 1, 110)], venta({ total: 558, propinaLegal: 45 })),
    true,
  );
  // Cantidades: 2 x 224 = 448.
  assert.equal(propinaIncluidaEnLineas([gravado('Chivo guisado', 2, 224)], venta()), true);
});

test('Carritos con propina (los tres modos) cuadran con lo que guarda la venta, y su nota E34 también', () => {
  const zona = 'America/Santo_Domingo';
  const emisor = { rnc: '130000001', razonSocial: 'Restaurante Ejemplo SRL', direccion: 'Calle El Conde #1' };
  const modos = [
    { itbisIncluido: false, propinaIncluida: false },
    { itbisIncluido: true, propinaIncluida: false },
    { itbisIncluido: true, propinaIncluida: true },
  ];
  const c = (x) => Math.round((x ?? 0) * 100);
  let semilla = 20261203;
  const azar = () => {
    semilla = (semilla * 1664525 + 1013904223) % 4294967296;
    return semilla / 4294967296;
  };
  let armados = 0;
  for (let n = 0; n < 1000; n++) {
    const lineas = [];
    const cuantas = 1 + Math.floor(azar() * 8);
    for (let i = 0; i < cuantas; i++) {
      const cantidad = Math.round((0.1 + azar() * 9.9) * 100) / 100;
      const precio = Math.round((5 + azar() * 995) * 100) / 100;
      lineas.push({ nombre: `P${i}`, cantidad, precio, itbis: azar() < 0.7, servicio: false });
    }
    for (const o of modos) {
      const t = totalesConPropinaDeLaVenta(lineas.map((l) => ({ bruto: l.precio * l.cantidad, itbis: l.itbis })), o);
      const venta = {
        created_at: '2026-12-02T20:00:00Z',
        total: t.total,
        itbis_amount: t.itbisAmount,
        itbis_included: o.itbisIncluido,
        payment_status: 'paid',
        propina_legal: t.propinaLegal,
      };
      const caso = JSON.stringify({ lineas, o, t });
      const d = datosEcf({ tipo: 32, encf: 'E320000000010', zona, emisor, venta, lineas, cliente: null });
      assert.equal(d.propinaIncluida, o.propinaIncluida, `modo deducido: ${caso}`);
      const r = armarEcf(d);
      assert.equal(r.ok, true, `${r.ok ? '' : r.error} ${caso}`);
      const tt = r.json.ECF.Encabezado.Totales;
      assert.equal(tt.MontoTotal, t.total, caso);
      assert.equal(tt.TotalITBIS ?? 0, t.itbisAmount, caso);
      assert.equal(tt.MontoImpuestoAdicional, t.propinaLegal.toFixed(2), caso);
      // Base gravada + exento + ITBIS + propina = MontoTotal, al centavo.
      assert.equal(c(tt.MontoGravadoTotal) + c(tt.MontoExento) + c(tt.TotalITBIS) + c(Number(tt.MontoImpuestoAdicional)), c(tt.MontoTotal), caso);
      revisarConPropina(r.json.ECF, lineas, caso);

      const nota = armarEcf(datosEcf({
        tipo: 34, encf: 'E340000000010', zona, emisor, venta, lineas, cliente: null,
        nota: { created_at: '2026-12-03T15:00:00Z', total: t.total, itbis_amount: t.itbisAmount, encfOriginal: 'E320000000010' },
      }));
      assert.equal(nota.ok, true, `${nota.ok ? '' : nota.error} ${caso}`);
      assert.deepEqual(nota.json.ECF.Encabezado.Totales, tt, caso);
      armados += 2;
    }
  }
  assert.equal(armados, 6000);
});
