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
  totalesPorLinea,
} from '../../supabase/functions/_shared/ecf/armar.ts';
import { datosEcf, lineasDeNota } from '../../supabase/functions/_shared/ecf/datos.ts';
import { propinaDentroDelPrecio, totalesConPropina as totalesConPropinaDeLaVenta, totalesPorLinea as totalesPorLineaDeLaVenta } from '../../src/lib/totales-venta.ts';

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

test('E32 a crédito: TipoPago 2 y con su fecha límite de pago', () => {
  const ecf = armar({ aCredito: true, fechaLimitePago: '2026-11-29' });
  assert.equal(ecf.Encabezado.IdDoc.TipoPago, 2);
  assert.equal(ecf.Encabezado.IdDoc.FechaLimitePago, '29-11-2026');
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

test('Ninguna factura a crédito se arma sin la fecha límite de pago', () => {
  for (const tipo of [31, 32, 44, 45]) {
    const r = armarEcf(datos({
      tipo,
      vencimientoSecuencia: '2028-12-31',
      comprador: { rnc: '101023122', nombre: 'Cliente Prueba SRL' },
      lineas: [exento('Cover', 1, 300)],
      totalGuardado: 300,
      itbisGuardado: 0,
      aCredito: true,
    }));
    assert.equal(r.ok, false, String(tipo));
    assert.match(r.error, /fecha límite de pago/, String(tipo));
  }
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

// La DGII rechazó el E440000000006 de la demo (24-dic-2026, código 1100) por ir a crédito
// sin FechaLimitePago. En su formato v1.0 el campo es condicional «a que el tipo de pago
// sea a crédito» en el 31, el 32, el 44 y el 45, no solo en el 31.
test('E44 a crédito lleva la fecha límite de pago, justo después de TipoPago', () => {
  const ecf = armar(datosE44({
    lineas: [exento('Habitación', 1, 800)], totalGuardado: 800, itbisGuardado: 0,
    aCredito: true, fechaLimitePago: '2027-01-23',
  }));
  assert.equal(ecf.Encabezado.IdDoc.FechaLimitePago, '23-01-2027');
  assert.deepEqual(Object.keys(ecf.Encabezado.IdDoc), [
    'TipoeCF', 'eNCF', 'FechaVencimientoSecuencia', 'TipoIngresos', 'TipoPago', 'FechaLimitePago',
  ]);
});

test('E45 a crédito lleva la fecha límite de pago', () => {
  const ecf = armar({
    tipo: 45,
    encf: 'E450000000001',
    vencimientoSecuencia: '2028-12-31',
    comprador: { rnc: '401506254', nombre: 'DGII' },
    aCredito: true,
    fechaLimitePago: '2026-11-29',
  });
  assert.equal(ecf.Encabezado.IdDoc.TipoPago, 2);
  assert.equal(ecf.Encabezado.IdDoc.FechaLimitePago, '29-11-2026');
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
// la propina (commit 3cc12c6): los casos de este archivo y 10 carritos al azar. Lo único
// que cambió después es la FechaLimitePago del «E32 a crédito» (24-dic-2026).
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
const totalesPropina = (propina) => ({
  ImpuestoAdicional: [{ TipoImpuesto: '001', TasaImpuestoAdicional: 10, OtrosImpuestosAdicionales: propina }],
});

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
  assert.equal(item.PrecioUnitarioItem, 350);
  assert.equal(item.MontoItem, 350);

  const t = ecf.Encabezado.Totales;
  assert.equal(t.MontoImpuestoAdicional, 35);
  assert.deepEqual(t.ImpuestosAdicionales.ImpuestoAdicional[0], {
    TipoImpuesto: '001', TasaImpuestoAdicional: 10, OtrosImpuestosAdicionales: 35,
  });
  assert.equal(t.MontoTotal, 448);
  assert.equal(t.MontoGravadoTotal, 350, 'la propina no entra en la base del ITBIS');
  assert.equal(t.TotalITBIS, 63);
  assert.deepEqual(Object.keys(t), [
    'MontoGravadoTotal', 'MontoGravadoI1', 'ITBIS1', 'TotalITBIS', 'TotalITBIS1',
    'MontoImpuestoAdicional', 'ImpuestosAdicionales', 'MontoTotal',
  ]);
  assert.equal(ecf.Encabezado.IdDoc.IndicadorMontoGravado, 0);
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
    MontoImpuestoAdicional: 45,
    ImpuestosAdicionales: totalesPropina(45),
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
  assert.equal(t.MontoImpuestoAdicional, 35);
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
  assert.equal(t.MontoImpuestoAdicional, 35);
  assert.deepEqual(t.ImpuestosAdicionales, totalesPropina(35));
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
    MontoImpuestoAdicional: 45,
    ImpuestosAdicionales: totalesPropina(45),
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
  assert.equal(t.MontoImpuestoAdicional, 117.19);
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
    MontoImpuestoAdicional: 0.02,
    ImpuestosAdicionales: totalesPropina(0.02),
    MontoTotal: 0.16,
  });
});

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
        assert.ok(!(tt[clave] < 0), `${clave} = ${tt[clave]} ${caso}`);
      }
      for (const item of r.json.ECF.DetallesItems.Item) {
        assert.ok(item.MontoItem >= 0 && item.PrecioUnitarioItem >= 0, caso);
      }
      assert.equal(c(tt.MontoGravadoTotal) + c(tt.MontoExento) + c(tt.TotalITBIS) + c(tt.MontoImpuestoAdicional), c(tt.MontoTotal), caso);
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
    assert.equal(tn.MontoImpuestoAdicional, venta.propina_legal);
    assert.deepEqual(tn.ImpuestosAdicionales, tf.ImpuestosAdicionales);
    assert.deepEqual(tn.ImpuestosAdicionales, totalesPropina(venta.propina_legal));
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
  // El recibo usa la misma regla (propinaDentroDelPrecio, en src/lib/totales-venta.ts).
  const incluida = (lineas, v) => {
    const r = propinaIncluidaEnLineas(lineas, v);
    const items = lineas.map((l) => ({ quantity: l.cantidad, product: { price: l.precio } }));
    assert.equal(propinaDentroDelPrecio({ itbisIncluded: v.itbisIncluido, propinaLegal: v.propinaLegal, total: v.total, items }), r);
    return r;
  };
  assert.equal(incluida(plato(448), venta()), true);
  // ITBIS incluido y la propina encima: las líneas suman 413, se cobraron 448.
  assert.equal(incluida(plato(413), venta()), false);
  // ITBIS aparte: la propina siempre va encima.
  assert.equal(incluida(plato(448), venta({ itbisIncluido: false })), false);
  // Sin propina no hay nada incluido.
  assert.equal(incluida(plato(448), venta({ propinaLegal: 0 })), false);
  // Un centavo de holgura (redondeo del total), dos no.
  assert.equal(incluida(plato(448), venta({ total: 448.01 })), true);
  assert.equal(incluida(plato(448), venta({ total: 447.99 })), true);
  assert.equal(incluida(plato(448), venta({ total: 448.02 })), false);
  // Mixta: 448 gravada + 110 exenta = 558.
  assert.equal(
    incluida([gravado('Chivo guisado', 1, 448), exento('Agua', 1, 110)], venta({ total: 558, propinaLegal: 45 })),
    true,
  );
  // Cantidades: 2 x 224 = 448.
  assert.equal(incluida([gravado('Chivo guisado', 2, 224)], venta()), true);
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
      assert.equal(tt.MontoImpuestoAdicional, t.propinaLegal, caso);
      // Base gravada + exento + ITBIS + propina = MontoTotal, al centavo.
      assert.equal(c(tt.MontoGravadoTotal) + c(tt.MontoExento) + c(tt.TotalITBIS) + c(tt.MontoImpuestoAdicional), c(tt.MontoTotal), caso);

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

// ---------------------------------------------------------------------------
// El 10 % por línea (`LineaEcf.propina`): los mismos casos que totales-venta.test.mjs
// ---------------------------------------------------------------------------

const CASOS = JSON.parse(readFileSync(new URL('./fixtures/propina-por-linea.json', import.meta.url), 'utf8'));
const SIN_PROPINA_POR_LINEA = JSON.parse(readFileSync(new URL('./fixtures/ecf/sin-propina-por-linea.json', import.meta.url), 'utf8'));
const lineasDeCaso = (lineas) => lineas.map((l, i) => ({
  nombre: `L${i + 1}`, cantidad: 1, precio: l.bruto, itbis: l.itbis, servicio: false, propina: l.propina,
}));
const enCentavos = (x) => Math.round((x ?? 0) * 100);
const sumanElTotal = (t, caso) => assert.equal(
  enCentavos(t.MontoGravadoTotal) + enCentavos(t.MontoExento) + enCentavos(t.TotalITBIS) + enCentavos(t.MontoImpuestoAdicional),
  enCentavos(t.MontoTotal), caso);
// Lo que se le quita a una línea «incluida»: el 10 %; la gravada se queda con su ITBIS.
const sin10 = (precio, itbis) => Math.round((itbis ? (precio * 1.18) / 1.28 : precio / 1.1) * 10000) / 10000;

for (const caso of CASOS) {
  test(`e-CF con el 10 % por línea: ${caso.nombre}`, () => {
    const { esperado } = caso;
    const especial = caso.nombre === 'E44'
      ? { tipo: 44, encf: 'E440000000001', vencimientoSecuencia: '2028-12-31', comprador: { rnc: '130000002', nombre: 'Zona Franca SRL' } }
      : {};
    assert.deepEqual(totalesPorLinea(caso.lineas, { itbisIncluido: caso.itbisIncluido }), esperado);
    const ecf = armar({
      ...especial,
      itbisIncluido: caso.itbisIncluido,
      lineas: lineasDeCaso(caso.lineas),
      totalGuardado: esperado.total,
      itbisGuardado: esperado.itbisAmount,
      propinaLegal: esperado.propinaLegal,
    });
    ecf.DetallesItems.Item.forEach((item, i) => {
      const l = caso.lineas[i];
      assert.deepEqual(item.TablaImpuestoAdicional, l.propina === 'no' ? undefined : PROPINA_001, `línea ${i + 1}`);
      const precio = l.propina === 'incluida' ? sin10(l.bruto, l.itbis) : l.bruto;
      assert.equal(item.PrecioUnitarioItem, precio, `línea ${i + 1}`);
      assert.equal(item.MontoItem, Math.round(precio * 100) / 100, `línea ${i + 1}`);
      if (l.propina !== 'no') {
        assert.deepEqual(Object.keys(item).slice(-3), ['PrecioUnitarioItem', 'TablaImpuestoAdicional', 'MontoItem']);
      }
    });
    const t = ecf.Encabezado.Totales;
    assert.equal(t.MontoTotal, esperado.total);
    assert.equal(t.TotalITBIS ?? 0, esperado.itbisAmount);
    assert.equal(t.MontoImpuestoAdicional, esperado.propinaLegal);
    assert.deepEqual(t.ImpuestosAdicionales, totalesPropina(esperado.propinaLegal));
    sumanElTotal(t, caso.nombre);
  });
}

test('e-CF con el 10 % por línea: con líneas por modo no se miran propinaIncluida ni el total de las líneas', () => {
  const caso = CASOS[1];
  const base = {
    itbisIncluido: true,
    lineas: lineasDeCaso(caso.lineas),
    totalGuardado: caso.esperado.total,
    itbisGuardado: caso.esperado.itbisAmount,
    propinaLegal: caso.esperado.propinaLegal,
  };
  assert.deepEqual(armar({ ...base, propinaIncluida: true }), armar(base));
});

test('e-CF con el 10 % por línea: lo que no cuadra con la venta no se arma', () => {
  const lineas = [{ ...gravado('Chivo guisado', 1, 350), propina: 'aparte' }, { ...gravado('Noche', 1, 1000), propina: 'no' }];
  const base = { lineas, totalGuardado: 1628, itbisGuardado: 243 };
  assert.equal(armarEcf(datos({ ...base, propinaLegal: 35 })).ok, true);
  const otra = armarEcf(datos({ ...base, propinaLegal: 40 }));
  assert.equal(otra.ok, false);
  assert.match(otra.error, /propina/i);
  assert.equal(armarEcf(datos(base)).ok, false, 'las líneas llevan 10 % y la venta no guardó propina');
  const todasNo = lineas.map((l) => ({ ...l, propina: 'no' }));
  assert.equal(armarEcf(datos({ lineas: todasNo, totalGuardado: 1593, itbisGuardado: 243, propinaLegal: 35 })).ok, false,
    'la venta guardó propina y ninguna línea la lleva');
  const incluida = armarEcf(datos({ ...base, lineas: [{ ...lineas[0], propina: 'incluida' }, lineas[1]], propinaLegal: 27.34 }));
  assert.equal(incluida.ok, false);
  assert.match(incluida.error, /ITBIS incluido/);
});

test('e-CF: con todas las líneas en «no» y sin propina guardada sale el JSON de siempre', () => {
  for (const itbisIncluido of [false, true]) {
    const lineas = [gravado('Detergente', 2.5, 47.5), exento('Arroz', 1, 33.33)];
    const t = totalesPorLineaDeLaVenta(lineas.map((l) => ({ bruto: l.precio * l.cantidad, itbis: l.itbis })), { itbisIncluido });
    const base = { itbisIncluido, lineas, totalGuardado: t.total, itbisGuardado: t.itbisAmount };
    assert.equal(
      JSON.stringify(armar({ ...base, lineas: lineas.map((l) => ({ ...l, propina: 'no' })) })),
      JSON.stringify(armar(base)));
  }
});

// Lo que entra en la copia de armar.ts: si alguna línea lleva el 10 %, armarEcf redondea antes cada una
// a centavos, como la app (que lo hace dentro de `totalesPorLinea`).
const paraLaCopia = (lineas) => (lineas.some((l) => l.propina !== 'no')
  ? lineas.map((l) => ({ ...l, bruto: Math.round(Math.round(l.bruto * 1e5) / 1e3) / 100 })) : lineas);

test('e-CF con el 10 % por línea al azar: la misma cuenta que la app, se arma y las piezas suman', () => {
  let semilla = 20261227;
  const azar = () => {
    semilla = (semilla * 1664525 + 1013904223) % 4294967296;
    return semilla / 4294967296;
  };
  for (let n = 0; n < 500; n++) {
    const itbisIncluido = azar() < 0.5;
    const modos = itbisIncluido ? ['no', 'aparte', 'incluida'] : ['no', 'aparte'];
    const lineas = Array.from({ length: 1 + Math.floor(azar() * 4) }, (_, i) => ({
      nombre: `P${i}`,
      cantidad: Math.round((0.1 + azar() * 2.9) * 100) / 100,
      precio: azar() < 0.2 ? 0 : Math.round(azar() * 50000) / 100,
      itbis: azar() < 0.6,
      servicio: false,
      propina: modos[Math.floor(azar() * modos.length)],
    }));
    const paraLaCuenta = lineas.map((l) => ({ bruto: l.precio * l.cantidad, itbis: l.itbis, propina: l.propina }));
    const t = totalesPorLineaDeLaVenta(paraLaCuenta, { itbisIncluido });
    const caso = JSON.stringify({ itbisIncluido, lineas, t });
    const delEcf = totalesPorLinea(paraLaCopia(paraLaCuenta), { itbisIncluido });
    for (const k of ['subtotal', 'itbisAmount', 'propinaLegal', 'total']) {
      assert.equal(enCentavos(delEcf[k]), enCentavos(t[k]), `${k} ${caso}`);
    }
    const r = armarEcf(datos({ itbisIncluido, lineas, totalGuardado: t.total, itbisGuardado: t.itbisAmount, propinaLegal: t.propinaLegal }));
    assert.equal(r.ok, true, `${r.ok ? '' : r.error} ${caso}`);
    const tt = r.json.ECF.Encabezado.Totales;
    // Al centavo, no solo dentro de la holgura con que armarEcf acepta la venta.
    for (const [clave, k] of [['MontoTotal', 'total'], ['TotalITBIS', 'itbisAmount'], ['MontoImpuestoAdicional', 'propinaLegal']]) {
      assert.equal(enCentavos(tt[clave]), enCentavos(t[k]), `${clave} ${caso}`);
    }
    if (t.propinaLegal > 0) sumanElTotal(tt, caso);
    for (const clave of ['MontoGravadoTotal', 'MontoExento', 'TotalITBIS', 'MontoImpuestoAdicional', 'MontoTotal']) {
      assert.ok(!(tt[clave] < 0), `${clave} = ${tt[clave]} ${caso}`);
    }
  }
});

test('lineasDesdeItems y lineasDeNota copian el modo del 10 % solo si la línea lo trae', () => {
  const item = { product_name: 'Chivo', quantity: 1, price: 350, custom_price: null, itbis: true };
  assert.equal(lineasDesdeItems([{ ...item, propina: 'incluida' }])[0].propina, 'incluida');
  assert.equal(lineasDesdeItems([{ ...item, propina: 'no' }])[0].propina, 'no');
  assert.equal('propina' in lineasDesdeItems([{ ...item, propina: null }])[0], false);
  assert.equal('propina' in lineasDesdeItems([item])[0], false);

  // credit_notes.items es jsonb: los números pueden venir como texto.
  const guardado = { nombre: 'Chivo', cantidad: '1', precio: '350', itbis: true, servicio: false };
  const linea = { nombre: 'Chivo', cantidad: 1, precio: 350, itbis: true, servicio: false };
  assert.deepEqual(lineasDeNota([guardado, { ...guardado, propina: 'aparte' }]), [linea, { ...linea, propina: 'aparte' }]);
  assert.equal('propina' in lineasDeNota([{ ...guardado, propina: null }])[0], false);
});

test('datosEcf: E34 que anula una venta con el 10 % por línea, y el de una devolución con sus líneas', () => {
  const zona = 'America/Santo_Domingo';
  const emisor = { rnc: '130000001', razonSocial: 'Hotel Ejemplo SRL', direccion: 'Calle El Conde #1' };
  const caso = CASOS[1]; // Plato incluido
  const venta = {
    created_at: '2026-12-26T20:00:00Z', payment_status: 'paid', itbis_included: true,
    total: caso.esperado.total, itbis_amount: caso.esperado.itbisAmount, propina_legal: caso.esperado.propinaLegal,
  };
  const comun = { zona, emisor, venta, lineas: lineasDeCaso(caso.lineas), cliente: null };
  const nota = { created_at: '2026-12-27T15:00:00Z', total: venta.total, itbis_amount: venta.itbis_amount, encfOriginal: 'E320000000010' };

  const factura = armarEcf(datosEcf({ ...comun, tipo: 32, encf: 'E320000000010' }));
  const anula = armarEcf(datosEcf({ ...comun, tipo: 34, encf: 'E340000000010', nota }));
  assert.equal(factura.ok, true, factura.ok ? '' : factura.error);
  assert.equal(anula.ok, true, anula.ok ? '' : anula.error);
  assert.deepEqual(anula.json.ECF.Encabezado.Totales, factura.json.ECF.Encabezado.Totales);

  // Devuelve solo el plato: 500 con ITBIS y 10 % dentro.
  const devuelve = datosEcf({
    ...comun, tipo: 34, encf: 'E340000000011',
    nota: {
      ...nota, total: 500, itbis_amount: 70.31, propina_legal: 39.06, codigoModificacion: 3,
      lineas: [lineasDeCaso(caso.lineas)[1]],
    },
  });
  assert.equal(devuelve.propinaLegal, 39.06);
  const r = armarEcf(devuelve);
  assert.equal(r.ok, true, r.ok ? '' : r.error);
  assert.equal(r.json.ECF.Encabezado.Totales.MontoImpuestoAdicional, 39.06);
  assert.equal(r.json.ECF.Encabezado.Totales.MontoTotal, 500);
});

test('e-CF y datosEcf: `propina: null` es no traer el dato, y el 10 % de la venta sigue', () => {
  const sinClave = [gravado('Chivo guisado', 1, 448), exento('Agua', 1, 110)];
  const conNull = sinClave.map((l) => ({ ...l, propina: null }));
  const venta = { itbisIncluido: true, propinaIncluida: true, totalGuardado: 558, itbisGuardado: 63, propinaLegal: 45 };
  assert.equal(JSON.stringify(armar({ ...venta, lineas: conNull })), JSON.stringify(armar({ ...venta, lineas: sinClave })));

  const d = datosEcf({
    tipo: 32, encf: 'E320000000010', zona: 'America/Santo_Domingo',
    emisor: { rnc: '130000001', razonSocial: 'Restaurante Ejemplo SRL', direccion: 'Calle El Conde #1' },
    venta: { created_at: '2026-12-26T20:00:00Z', payment_status: 'paid', itbis_included: true, total: 558, itbis_amount: 63, propina_legal: 45 },
    lineas: conNull, cliente: null,
  });
  assert.equal(d.propinaIncluida, true);
});

// Carritos al azar para E44 y E34: precios de 1 en adelante, así una línea con 10 % siempre
// deja propina en la factura.
const azarDe = (semilla) => () => {
  semilla = (semilla * 1664525 + 1013904223) % 4294967296;
  return semilla / 4294967296;
};
const carritoAlAzar = (azar, modos, itbis) => Array.from({ length: 2 + Math.floor(azar() * 3) }, (_, i) => ({
  nombre: `P${i}`,
  cantidad: Math.round((0.5 + azar() * 2.5) * 100) / 100,
  precio: Math.round((1 + azar() * 500) * 100) / 100,
  itbis: itbis(i),
  servicio: false,
  propina: modos[i % modos.length === 0 ? 0 : Math.floor(azar() * modos.length)],
}));
const cuentaDeLaApp = (lineas, itbisIncluido) => totalesPorLineaDeLaVenta(
  lineas.map((l) => ({ bruto: l.precio * l.cantidad, itbis: l.itbis, propina: l.propina })), { itbisIncluido });
const cuadraElComprobante = (ecf, lineas, t, caso) => {
  const tt = ecf.Encabezado.Totales;
  sumanElTotal(tt, caso);
  assert.equal(tt.MontoTotal, t.total, caso);
  assert.equal(tt.MontoImpuestoAdicional ?? 0, t.propinaLegal, caso);
  ecf.DetallesItems.Item.forEach((item, i) => assert.deepEqual(
    item.TablaImpuestoAdicional, lineas[i].propina === 'no' ? undefined : PROPINA_001, `línea ${i + 1} ${caso}`));
};

test('con cantidades decimales el e-CF da los totales de la venta: cada línea a centavos antes de sumar', () => {
  // Sin redondear por línea suma 19,948.15, y no se armaba.
  const linea = (cantidad, precio, itbis, propina) => ({ nombre: 'Plato', cantidad, precio, itbis, servicio: false, propina });
  const lineas = [linea(1, 3877.75, true, 'incluida'), linea(1.88, 3936.26, true, 'aparte'), linea(2.25, 3249.74, false, 'aparte')];
  const t = cuentaDeLaApp(lineas, true);
  assert.equal(t.total, 19948.17);
  const ecf = armar({ itbisIncluido: true, lineas, totalGuardado: t.total, itbisGuardado: t.itbisAmount, propinaLegal: t.propinaLegal });
  cuadraElComprobante(ecf, lineas, t, 'dos centavos');
});

test('sin el 10 % por línea el comprobante no cambia ni un carácter', () => {
  // `json` es lo que armaba armar.ts antes de redondear por línea (01dfea2), con cantidades decimales.
  for (const { nombre, datos: d, json } of SIN_PROPINA_POR_LINEA) {
    assert.equal(JSON.stringify(armarEcf(d).json), json, nombre);
    // Con todas en «no», lo mismo. No va con el 10 % del pedido entero, que es de la venta y no de las líneas.
    if (!d.propinaLegal) {
      const lineas = d.lineas.map((l) => ({ ...l, propina: 'no' }));
      assert.equal(JSON.stringify(armarEcf({ ...d, lineas }).json), json, `${nombre}, todas en «no»`);
    }
  }
});

test('E44 con el 10 % por línea al azar: todo exento, se arma y las piezas suman', () => {
  const azar = azarDe(20261228);
  for (let n = 0; n < 300; n++) {
    const itbisIncluido = azar() < 0.5;
    // La primera línea siempre lleva el 10 %: `aparte`, o `incluida` si los precios lo admiten.
    const primero = itbisIncluido && azar() < 0.5 ? 'incluida' : 'aparte';
    const modos = itbisIncluido ? [primero, 'no', 'aparte', 'incluida'] : [primero, 'no', 'aparte'];
    const lineas = carritoAlAzar(azar, modos, () => false);
    lineas[0].propina = primero;
    const t = cuentaDeLaApp(lineas, itbisIncluido);
    const caso = JSON.stringify({ itbisIncluido, lineas, t });
    const r = armarEcf(datos({
      tipo: 44, encf: 'E440000000001', vencimientoSecuencia: '2028-12-31',
      comprador: { rnc: '130000002', nombre: 'Zona Franca SRL' },
      itbisIncluido, lineas, totalGuardado: t.total, itbisGuardado: t.itbisAmount, propinaLegal: t.propinaLegal,
    }));
    assert.equal(r.ok, true, `${r.ok ? '' : r.error} ${caso}`);
    cuadraElComprobante(r.json.ECF, lineas, t, caso);
  }
});

test('E34 con líneas propias al azar: modos mezclados y una exenta, se arma y las piezas suman', () => {
  const azar = azarDe(20261229);
  for (let n = 0; n < 300; n++) {
    const itbisIncluido = azar() < 0.5;
    const modos = itbisIncluido ? ['no', 'aparte', 'incluida'] : ['no', 'aparte'];
    // La primera gravada, la segunda exenta, con modos distintos.
    const lineas = carritoAlAzar(azar, modos, (i) => i === 0 || (i > 1 && azar() < 0.5));
    lineas[0].propina = 'no';
    lineas[1].propina = itbisIncluido && azar() < 0.5 ? 'incluida' : 'aparte';
    const t = cuentaDeLaApp(lineas, itbisIncluido);
    const caso = JSON.stringify({ itbisIncluido, lineas, t });
    const r = armarEcf(datosEcf({
      tipo: 34, encf: 'E340000000012', zona: 'America/Santo_Domingo',
      emisor: { rnc: '130000001', razonSocial: 'Hotel Ejemplo SRL', direccion: 'Calle El Conde #1' },
      venta: {
        created_at: '2026-12-26T20:00:00Z', payment_status: 'paid', itbis_included: itbisIncluido,
        total: 100000, itbis_amount: 0, propina_legal: 0,
      },
      lineas: [gravado('Línea de la venta', 1, 100000)], cliente: null,
      nota: {
        created_at: '2026-12-27T15:00:00Z', total: t.total, itbis_amount: t.itbisAmount, propina_legal: t.propinaLegal,
        encfOriginal: 'E320000000010', codigoModificacion: 3, lineas,
      },
    }));
    assert.equal(r.ok, true, `${r.ok ? '' : r.error} ${caso}`);
    cuadraElComprobante(r.json.ECF, lineas, t, caso);
  }
});
