// Armado del Comprobante de Compras (e-CF 41) y de la nota de crédito que lo modifica
// (e-CF 34). Es el único comprobante en que la empresa compra: ella es el emisor, la
// persona que entregó el artículo va como comprador, y el ITBIS se retiene completo.
//
// Módulo puro, como armar.ts: lo cargan la Edge Function (Deno) y `npm test` (Node),
// que quita los tipos. Solo sintaxis borrable, sin APIs de Node ni de Deno y con
// imports `.ts`.

import { aFechaDgii, bloqueEmisor, ITBIS_TASA, MAX_NOMBRE_ITEM } from './armar.ts';
import type { DatosEcf, ResultadoArmado } from './armar.ts';
import { DIAS_NOTA_SIN_INDICADOR, diasEntre } from './datos.ts';

/** Un artículo recibido. `itbis` 0 = exento. */
export interface LineaCompra {
  nombre: string;
  base: number;
  itbis: number;
}

export interface DatosCompra {
  tipo: 41 | 34;
  encf: string;
  fechaEmision: string; // 'YYYY-MM-DD'
  vencimientoSecuencia?: string; // 'YYYY-MM-DD'; solo el 41
  emisor: DatosEcf['emisor'];
  vendedor: { documento: string; nombre: string };
  lineas: LineaCompra[];
  itbisGuardado: number;
  totalGuardado: number;
  /** Los artículos volvieron al cliente antes de enviarlo. */
  cancelado?: boolean;
  // codigoModificacion: 1 anula el comprobante; 3 corrige montos (volvió una parte).
  referencia?: { encf: string; fechaEmision: string; masDe30Dias: boolean; codigoModificacion: 1 | 3 };
}

/** La fila de `purchase_receipts`. PostgREST puede mandar los numeric como texto. */
export interface FilaCompra {
  kind: 'compra' | 'nota';
  status: string;
  ncf: string | null;
  document: string;
  customer_name: string;
  lines: Array<{ nombre: string; base: number | string; itbis: number | string }>;
  itbis: number | string;
  total: number | string;
  issued_on: string | null;
}

/** Forma de pago 6, «Permuta»: el artículo se recibe como parte de una venta. */
const PERMUTA = 6;

const aCentavos = (n: number) => Math.round(n * 100);
const sumar = (ns: number[]) => ns.reduce((s, n) => s + aCentavos(n), 0) / 100;

/** Lo que se le pasa a `armarCompra`. La nota: código 1 si es por el total del E41, 3 si no.
 *  Lanza si a una nota le falta el comprobante que modifica. */
export function datosDeCompra(e: {
  fila: FilaCompra;
  original?: FilaCompra;
  encf: string;
  emisor: DatosEcf['emisor'];
  vencimientoSecuencia?: string;
}): DatosCompra {
  const { fila, original } = e;
  const fechaEmision = fila.issued_on ?? '';
  const d: DatosCompra = {
    tipo: fila.kind === 'nota' ? 34 : 41,
    encf: e.encf,
    fechaEmision,
    emisor: e.emisor,
    vendedor: { documento: fila.document, nombre: fila.customer_name },
    lineas: fila.lines.map((l) => ({ nombre: l.nombre, base: Number(l.base), itbis: Number(l.itbis) })),
    itbisGuardado: Number(fila.itbis),
    totalGuardado: Number(fila.total),
  };
  if (fila.status === 'cancelado') d.cancelado = true;
  if (e.vencimientoSecuencia) d.vencimientoSecuencia = e.vencimientoSecuencia;
  if (fila.kind === 'nota') {
    if (!original?.ncf || !original.issued_on) {
      throw new Error('A la nota de crédito le falta el comprobante que modifica.');
    }
    d.referencia = {
      encf: original.ncf,
      fechaEmision: original.issued_on,
      masDe30Dias: diasEntre(original.issued_on, fechaEmision) > DIAS_NOTA_SIN_INDICADOR,
      codigoModificacion: aCentavos(Number(original.total)) === aCentavos(d.totalGuardado) ? 1 : 3,
    };
  }
  return d;
}

/**
 * El JSON del e-CF, o por qué no se puede armar. El ITBIS es la suma del de las líneas
 * (así lo guarda el comprobante), no el 18 % del total.
 */
export function armarCompra(d: DatosCompra): ResultadoArmado {
  if (d.cancelado) return { ok: false, error: 'Los artículos volvieron al cliente: este comprobante ya no se envía.' };
  const falla = (error: string): ResultadoArmado => ({ ok: false, error });
  const esNota = d.tipo === 34;
  const { referencia, vencimientoSecuencia: vencimiento } = d;

  if (!esNota && !vencimiento) return falla('Falta la fecha de vencimiento de la secuencia del e-NCF.');
  if (esNota && !referencia) return falla('La nota de crédito necesita la referencia al comprobante que modifica.');

  let emision: string;
  let vence = '';
  let modificado = '';
  try {
    emision = aFechaDgii(d.fechaEmision);
    if (!esNota && vencimiento) vence = aFechaDgii(vencimiento);
    if (referencia) modificado = aFechaDgii(referencia.fechaEmision);
  } catch (e) {
    return falla((e as Error).message);
  }

  const documento = d.vendedor.documento.replace(/\D/g, '');
  if (documento.length !== 11) return falla('Falta la cédula de quien entregó el artículo.');
  const nombre = d.vendedor.nombre.trim();
  if (!nombre) return falla('Falta el nombre de quien entregó el artículo.');

  if (d.lineas.length === 0) return falla('El comprobante no tiene líneas.');
  for (const l of d.lineas) {
    const valida = Number.isFinite(l.base) && l.base > 0 && Number.isFinite(l.itbis) && l.itbis >= 0;
    if (!valida) return falla(`La línea "${l.nombre}" tiene un monto inválido.`);
  }

  const gravadas = d.lineas.filter((l) => l.itbis > 0);
  const exentas = d.lineas.filter((l) => l.itbis === 0);
  const itbis = sumar(gravadas.map((l) => l.itbis));
  const gravado = sumar(gravadas.map((l) => l.base));
  const exento = sumar(exentas.map((l) => l.base));
  const total = sumar([gravado, exento, itbis]);

  const cuadra = (armado: number, guardado: number) => Math.abs(aCentavos(armado) - aCentavos(guardado)) <= 1;
  if (!cuadra(itbis, d.itbisGuardado)) {
    return falla(`El ITBIS del e-CF (${itbis}) no cuadra con el ITBIS guardado (${d.itbisGuardado}).`);
  }
  if (!cuadra(total, d.totalGuardado)) {
    return falla(`El total del e-CF (${total}) no cuadra con el total guardado (${d.totalGuardado}).`);
  }

  // Las claves van en el orden del esquema de la DGII. Ni el 41 ni su nota llevan TipoIngresos
  // (la empresa compra; en la nota la DGII lo observa) y el 34 no lleva la tabla de formas de pago.
  const idDoc: Record<string, unknown> = { TipoeCF: d.tipo, eNCF: d.encf };
  if (!esNota) idDoc.FechaVencimientoSecuencia = vence;
  if (referencia && esNota) idDoc.IndicadorNotaCredito = referencia.masDe30Dias ? 1 : 0;
  idDoc.IndicadorMontoGravado = 0; // las líneas van sin el ITBIS dentro
  idDoc.TipoPago = 1;
  if (!esNota) idDoc.TablaFormasPago = { FormaDePago: [{ FormaPago: PERMUTA, MontoPago: total }] };

  // El 41 lleva la retención en todas las líneas, aunque sea cero (sin ella la DGII lo rechaza).
  // En el 34 va solo donde existe: el cero lo observa.
  const llevaRetencion = (itbisRetenido: number) => !esNota || itbisRetenido > 0;

  const totales: Record<string, unknown> = {};
  if (gravadas.length > 0) {
    totales.MontoGravadoTotal = gravado;
    totales.MontoGravadoI1 = gravado;
  }
  if (exentas.length > 0) totales.MontoExento = exento;
  if (gravadas.length > 0) {
    totales.ITBIS1 = Math.round(ITBIS_TASA * 100);
    totales.TotalITBIS = itbis;
    totales.TotalITBIS1 = itbis;
  }
  totales.MontoTotal = total;
  if (llevaRetencion(itbis)) totales.TotalITBISRetenido = itbis;

  const ecf: Record<string, unknown> = {
    Encabezado: {
      Version: '1.0',
      IdDoc: idDoc,
      Emisor: bloqueEmisor(d.emisor, emision),
      Comprador: { RNCComprador: documento, RazonSocialComprador: nombre },
      Totales: totales,
    },
    DetallesItems: {
      Item: d.lineas.map((l, i) => ({
        NumeroLinea: i + 1,
        IndicadorFacturacion: l.itbis > 0 ? 1 : 4,
        // Se retiene el ITBIS completo.
        ...(llevaRetencion(l.itbis) && {
          Retencion: { IndicadorAgenteRetencionoPercepcion: 1, MontoITBISRetenido: l.itbis },
        }),
        NombreItem: (l.nombre.trim() || 'Artículo').slice(0, MAX_NOMBRE_ITEM),
        IndicadorBienoServicio: 1,
        CantidadItem: 1,
        PrecioUnitarioItem: l.base,
        MontoItem: l.base,
      })),
    },
  };
  if (referencia && esNota) {
    ecf.InformacionReferencia = {
      NCFModificado: referencia.encf,
      FechaNCFModificado: modificado,
      CodigoModificacion: referencia.codigoModificacion,
    };
  }
  ecf.FechaHoraFirma = ''; // la pone el proveedor al firmar

  return { ok: true, json: { ECF: ecf } };
}
