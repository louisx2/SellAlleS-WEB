// Pruebas del armado del Comprobante de Compras (e-CF 41) y de la nota que lo
// modifica (e-CF 34). El orden de las claves importa: es el del esquema de la DGII,
// por eso se comparan también como texto.
import test from 'node:test';
import assert from 'node:assert/strict';

import { armarCompra, datosDeCompra } from '../../supabase/functions/_shared/ecf/armar-compra.ts';

const emisor = { rnc: '130-00000-1', razonSocial: 'Negocio Ejemplo SRL', nombreComercial: 'Ejemplo', direccion: 'Calle 1' };
const datos = (over = {}) => ({
  tipo: 41,
  encf: 'E410000000001',
  fechaEmision: '2027-01-10',
  vencimientoSecuencia: '2028-12-31',
  emisor,
  vendedor: { documento: '00100000017', nombre: 'Persona Inventada' },
  lineas: [{ nombre: 'Artículo usado', base: 8000, itbis: 1440 }],
  itbisGuardado: 1440,
  totalGuardado: 9440,
  ...over,
});
const armar = (over) => {
  const r = armarCompra(datos(over));
  assert.equal(r.ok, true, r.ok ? '' : r.error);
  return r.json.ECF;
};
const igual = (real, esperado) => assert.equal(JSON.stringify(real, null, 1), JSON.stringify(esperado, null, 1));

test('E41 con ITBIS: lo que recibe la DGII, en su orden', () => {
  igual(armar(), {
    Encabezado: {
      Version: '1.0',
      IdDoc: {
        TipoeCF: 41,
        eNCF: 'E410000000001',
        FechaVencimientoSecuencia: '31-12-2028',
        IndicadorMontoGravado: 0,
        TipoPago: 1,
        TablaFormasPago: { FormaDePago: [{ FormaPago: 6, MontoPago: 9440 }] },
      },
      Emisor: {
        RNCEmisor: '130000001',
        RazonSocialEmisor: 'Negocio Ejemplo SRL',
        NombreComercial: 'Ejemplo',
        DireccionEmisor: 'Calle 1',
        FechaEmision: '10-01-2027',
      },
      Comprador: { RNCComprador: '00100000017', RazonSocialComprador: 'Persona Inventada' },
      Totales: {
        MontoGravadoTotal: 8000,
        MontoGravadoI1: 8000,
        ITBIS1: 18,
        TotalITBIS: 1440,
        TotalITBIS1: 1440,
        MontoTotal: 9440,
        TotalITBISRetenido: 1440,
      },
    },
    DetallesItems: {
      Item: [{
        NumeroLinea: 1,
        IndicadorFacturacion: 1,
        Retencion: { IndicadorAgenteRetencionoPercepcion: 1, MontoITBISRetenido: 1440 },
        NombreItem: 'Artículo usado',
        IndicadorBienoServicio: 1,
        CantidadItem: 1,
        PrecioUnitarioItem: 8000,
        MontoItem: 8000,
      }],
    },
    FechaHoraFirma: '',
  });
});

test('E41 sin ITBIS: exento y con retención en cero', () => {
  const ecf = armar({ lineas: [{ nombre: 'Artículo usado', base: 8000, itbis: 0 }], itbisGuardado: 0, totalGuardado: 8000 });
  // La DGII rechaza el comprobante sin el total retenido, aunque sea cero (TesteCF, 29-dic-2026).
  igual(ecf.Encabezado.Totales, { MontoExento: 8000, MontoTotal: 8000, TotalITBISRetenido: 0 });
  assert.equal(ecf.DetallesItems.Item[0].IndicadorFacturacion, 4);
  assert.deepEqual(ecf.DetallesItems.Item[0].Retencion, { IndicadorAgenteRetencionoPercepcion: 1, MontoITBISRetenido: 0 });
});

test('una línea gravada y una exenta: el ITBIS es la suma de las líneas', () => {
  // Tres de 0.03: cada una redondea su ITBIS a 0.01 y el 18 % del total sería 0.02.
  const tres = [1, 2, 3].map((n) => ({ nombre: `Pieza ${n}`, base: 0.03, itbis: 0.01 }));
  const ecf = armar({ lineas: [...tres, { nombre: 'Exenta', base: 500, itbis: 0 }], itbisGuardado: 0.03, totalGuardado: 500.12 });
  igual(ecf.Encabezado.Totales, {
    MontoGravadoTotal: 0.09,
    MontoGravadoI1: 0.09,
    MontoExento: 500,
    ITBIS1: 18,
    TotalITBIS: 0.03,
    TotalITBIS1: 0.03,
    MontoTotal: 500.12,
    TotalITBISRetenido: 0.03,
  });
  assert.deepEqual(ecf.DetallesItems.Item.map((i) => [i.NumeroLinea, i.IndicadorFacturacion]), [[1, 1], [2, 1], [3, 1], [4, 4]]);
});

const fila = (over = {}) => ({
  kind: 'compra', ncf: 'E410000000001', document: '00100000017', customer_name: 'Persona Inventada',
  lines: [{ nombre: 'Uno', base: '8000.00', itbis: '1440.00' }, { nombre: 'Dos', base: 500, itbis: 0 }],
  itbis: '1440.00', total: '9940.00', issued_on: '2027-01-10', ...over,
});

test('de las filas de la base: el E41', () => {
  assert.deepEqual(datosDeCompra({ fila: fila(), encf: 'E410000000001', emisor, vencimientoSecuencia: '2028-12-31' }), {
    tipo: 41, encf: 'E410000000001', fechaEmision: '2027-01-10', vencimientoSecuencia: '2028-12-31', emisor,
    vendedor: { documento: '00100000017', nombre: 'Persona Inventada' },
    lineas: [{ nombre: 'Uno', base: 8000, itbis: 1440 }, { nombre: 'Dos', base: 500, itbis: 0 }],
    itbisGuardado: 1440, totalGuardado: 9940,
  });
});

const nota = (over = {}) => armarCompra(datosDeCompra({
  fila: fila({ kind: 'nota', ncf: 'E340000000009', issued_on: '2027-02-09', ...over }),
  original: fila(), encf: 'E340000000009', emisor,
})).json.ECF;

test('la nota de crédito: sin vencimiento, con su referencia y la misma retención', () => {
  const ecf = nota();
  igual(ecf.Encabezado.IdDoc, {
    TipoeCF: 34, eNCF: 'E340000000009', IndicadorNotaCredito: 0, IndicadorMontoGravado: 0, TipoPago: 1,
  });
  igual(ecf.InformacionReferencia, { NCFModificado: 'E410000000001', FechaNCFModificado: '10-01-2027', CodigoModificacion: 1 });
  assert.equal(ecf.Encabezado.Totales.TotalITBISRetenido, 1440);
  assert.deepEqual(Object.keys(ecf), ['Encabezado', 'DetallesItems', 'InformacionReferencia', 'FechaHoraFirma']);
});

test('la nota: a los 31 días lleva el indicador, y por una parte corrige montos', () => {
  assert.equal(nota({ issued_on: '2027-02-10' }).Encabezado.IdDoc.IndicadorNotaCredito, 1);
  const parte = nota({ lines: [{ nombre: 'Dos', base: 500, itbis: 0 }], itbis: 0, total: 500 });
  assert.equal(parte.InformacionReferencia.CodigoModificacion, 3);
});

// En el 41 la retención va en todas las líneas, aunque sea cero; en el 34 solo «si existe»,
// y la DGII observa el cero (código 263, TesteCF, 29-dic-2026).
test('la nota: una línea exenta va sin retención, y sin líneas gravadas no hay total retenido', () => {
  const mixta = nota();
  assert.deepEqual(mixta.DetallesItems.Item.map((i) => i.Retencion), [
    { IndicadorAgenteRetencionoPercepcion: 1, MontoITBISRetenido: 1440 }, undefined,
  ]);
  const exenta = nota({ lines: [{ nombre: 'Dos', base: 500, itbis: 0 }], itbis: 0, total: 500 });
  igual(exenta.DetallesItems.Item, [{
    NumeroLinea: 1, IndicadorFacturacion: 4, NombreItem: 'Dos', IndicadorBienoServicio: 1,
    CantidadItem: 1, PrecioUnitarioItem: 500, MontoItem: 500,
  }]);
  igual(exenta.Encabezado.Totales, { MontoExento: 500, MontoTotal: 500 });
});

test('un comprobante cancelado no se envía, aunque siga en la cola', () => {
  const r = armarCompra(datosDeCompra({ fila: fila({ status: 'cancelado' }), encf: 'E410000000001', emisor, vencimientoSecuencia: '2028-12-31' }));
  assert.equal(r.ok, false);
  assert.match(r.error, /Se anuló antes de enviarse/);
});

// Lo que sale de un gasto o de una factura de suplidor: trae el concepto, la forma de pago y el ISR.
const servicio = (over = {}) => fila({
  concept: 'tecnico', payment_form: '01', due_on: null,
  lines: [{ nombre: 'Reparación', base: '5000.00', itbis: '900.00', isr: '150.00' }], itbis: '900.00', total: '5900.00', ...over,
});
const armarFila = (f, original) => armarCompra(datosDeCompra({
  fila: f, original, encf: f.kind === 'nota' ? 'E340000000009' : 'E410000000001', emisor,
  ...(f.kind !== 'nota' && { vencimientoSecuencia: '2028-12-31' }),
})).json.ECF;

test('un servicio lleva el ISR retenido, en la línea y en los totales', () => {
  const ecf = armarFila(servicio());
  igual(ecf.Encabezado.Totales, {
    MontoGravadoTotal: 5000, MontoGravadoI1: 5000, ITBIS1: 18, TotalITBIS: 900, TotalITBIS1: 900, MontoTotal: 5900,
    TotalITBISRetenido: 900, TotalISRRetencion: 150,
  });
  igual(ecf.DetallesItems.Item, [{
    NumeroLinea: 1, IndicadorFacturacion: 1,
    Retencion: { IndicadorAgenteRetencionoPercepcion: 1, MontoITBISRetenido: 900, MontoISRRetenido: 150 },
    NombreItem: 'Reparación', IndicadorBienoServicio: 2, CantidadItem: 1, PrecioUnitarioItem: 5000, MontoItem: 5000,
  }]);
});

test('un bien no lleva ISR en el e-CF, aunque se haya retenido: el formato solo lo admite en servicios', () => {
  const ecf = armarFila(servicio({ concept: 'matricula' }));
  assert.equal(ecf.DetallesItems.Item[0].IndicadorBienoServicio, 1);
  assert.doesNotMatch(JSON.stringify(ecf), /ISRRet/);
});

test('un servicio al que no se le retuvo ISR no lo menciona', () => {
  const ecf = armarFila(servicio({ lines: [{ nombre: 'Reparación', base: 5000, itbis: 900, isr: 0 }] }));
  assert.equal(ecf.DetallesItems.Item[0].IndicadorBienoServicio, 2);
  assert.doesNotMatch(JSON.stringify(ecf), /ISRRet/);
});

test('un servicio exento con ISR: retención de ITBIS en cero y su ISR', () => {
  const ecf = armarFila(servicio({ lines: [{ nombre: 'Alquiler', base: 5000, itbis: 0, isr: 750 }], concept: 'alquiler', itbis: 0, total: 5000 }));
  igual(ecf.Encabezado.Totales, { MontoExento: 5000, MontoTotal: 5000, TotalITBISRetenido: 0, TotalISRRetencion: 750 });
});

test('la forma de pago del 606 pasa a la del e-CF', () => {
  const formas = { '01': 1, '02': 2, '03': 3, '05': 6, '06': 7, '07': 8 };
  for (const [de606, esperada] of Object.entries(formas)) {
    const { IdDoc } = armarFila(servicio({ payment_form: de606 })).Encabezado;
    assert.equal(IdDoc.TipoPago, 1, de606);
    assert.deepEqual(IdDoc.TablaFormasPago, { FormaDePago: [{ FormaPago: esperada, MontoPago: 5900 }] }, de606);
  }
});

test('a crédito: tipo 2 con su fecha límite', () => {
  const idDoc = (over) => armarFila(servicio({ payment_form: '04', ...over })).Encabezado.IdDoc;
  igual(idDoc({ due_on: '2027-01-25' }), {
    TipoeCF: 41, eNCF: 'E410000000001', FechaVencimientoSecuencia: '31-12-2028', IndicadorMontoGravado: 0, TipoPago: 2, FechaLimitePago: '25-01-2027',
  });
  // Sin vencimiento, o ya vencida al emitirse: 30 días, como una venta fiada.
  assert.equal(idDoc({ due_on: null }).FechaLimitePago, '09-02-2027');
  assert.equal(idDoc({ due_on: '2027-01-09' }).FechaLimitePago, '09-02-2027');
});

test('la nota de un servicio a crédito devuelve el mismo ISR y va al contado', () => {
  const ecf = armarFila(servicio({ kind: 'nota', payment_form: '04', due_on: '2027-01-25' }), servicio());
  igual(ecf.Encabezado.IdDoc, { TipoeCF: 34, eNCF: 'E340000000009', IndicadorNotaCredito: 0, IndicadorMontoGravado: 0, TipoPago: 1 });
  assert.equal(ecf.Encabezado.Totales.TotalISRRetencion, 150);
  assert.deepEqual(ecf.DetallesItems.Item[0].Retencion, { IndicadorAgenteRetencionoPercepcion: 1, MontoITBISRetenido: 900, MontoISRRetenido: 150 });
  // Sin ITBIS, la línea de la nota lleva solo el ISR (con el cero o sin él, la DGII la acepta con la
  // observación 263: E340000000058 y 59 en TesteCF, 30-dic-2026; no se puede evitar), pero el total de
  // ITBIS retenido va: con una retención y sin él la DGII la rechaza (código 11160, TesteCF, 29-dic-2026).
  const exenta = servicio({ lines: [{ nombre: 'Alquiler', base: 5000, itbis: 0, isr: 750 }], concept: 'alquiler', itbis: 0, total: 5000 });
  const sinItbis = armarFila({ ...exenta, kind: 'nota' }, exenta);
  assert.deepEqual(sinItbis.DetallesItems.Item[0].Retencion, { IndicadorAgenteRetencionoPercepcion: 1, MontoISRRetenido: 750 });
  igual(sinItbis.Encabezado.Totales, { MontoExento: 5000, MontoTotal: 5000, TotalITBISRetenido: 0, TotalISRRetencion: 750 });
});

test('la nota sin su original lanza', () => {
  assert.throws(() => datosDeCompra({ fila: fila({ kind: 'nota' }), encf: 'E340000000009', emisor }), /comprobante que modifica/);
});

test('lo que no se arma, con su motivo', () => {
  const error = (over) => {
    const r = armarCompra(datos(over));
    assert.equal(r.ok, false);
    return r.error;
  };
  assert.match(error({ vencimientoSecuencia: undefined }), /vencimiento de la secuencia/);
  assert.match(error({ vendedor: { documento: '130000001', nombre: 'X' } }), /cédula/);
  assert.match(error({ vendedor: { documento: '', nombre: 'X' } }), /cédula/);
  assert.match(error({ vendedor: { documento: '00100000017', nombre: ' ' } }), /nombre/);
  assert.match(error({ lineas: [] }), /líneas/);
  assert.match(error({ lineas: [{ nombre: 'X', base: 0, itbis: 0 }] }), /monto inválido/);
  assert.match(error({ totalGuardado: 9440.02 }), /no cuadra con el total/);
  assert.match(error({ itbisGuardado: 1439.98 }), /no cuadra con el ITBIS/);
  assert.match(error({ tipo: 34, encf: 'E340000000001' }), /referencia/);
  assert.match(error({ fechaEmision: '10/01/2027' }), /AAAA-MM-DD/);
  assert.equal(armarCompra(datos({ totalGuardado: 9440.01 })).ok, true); // un centavo se tolera
});
