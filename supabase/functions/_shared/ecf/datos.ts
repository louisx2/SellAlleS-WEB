// Armado de `DatosEcf` a partir de las filas que lee la Edge Function (módulo
// puro: sin red ni base de datos). La Edge Function solo busca las filas; las
// reglas de qué fecha, qué cliente y qué referencia lleva cada comprobante
// viven aquí para poder probarlas sin Deno.
//
// Lo comparten la Edge Function (Deno) y las pruebas de `npm test` (Node), que
// lo cargan quitando los tipos: por eso solo usa sintaxis borrable (nada de
// enum, namespace ni parameter properties), sin APIs de Node ni de Deno y con
// imports `.ts`.

import { fechaLocal, propinaIncluidaEnLineas } from './armar.ts';
import type { DatosEcf, LineaEcf, PropinaDeLinea, TipoEcf } from './armar.ts';

export const DIAS_LIMITE_PAGO_FIADO = 30;
export const DIAS_NOTA_SIN_INDICADOR = 30;

const MS_DIA = 86_400_000;

const partes = (ymd: string): [number, number, number] => {
  const [a, m, d] = ymd.split('-').map(Number);
  return [a, m - 1, d];
};

/** 'YYYY-MM-DD' más `dias` días (calendario, sin horas de por medio). */
export function sumarDias(ymd: string, dias: number): string {
  const [a, m, d] = partes(ymd);
  return new Date(Date.UTC(a, m, d + dias)).toISOString().slice(0, 10);
}

/** Días calendario entre dos 'YYYY-MM-DD' (negativo si `hasta` es anterior). */
export function diasEntre(desde: string, hasta: string): number {
  const [a1, m1, d1] = partes(desde);
  const [a2, m2, d2] = partes(hasta);
  return Math.round((Date.UTC(a2, m2, d2) - Date.UTC(a1, m1, d1)) / MS_DIA);
}

export interface FilaSecuencia {
  prefix: string | null;
  range_from: number | string;
  range_to: number | string;
  expires_at: string | null;
}

/**
 * Vencimiento de la secuencia electrónica de la que salió el e-NCF: la que tiene
 * el mismo prefijo (E31, E32...) y cuyo rango contiene el número.
 */
export function vencimientoDeSecuencia(encf: string, secuencias: FilaSecuencia[]): string | undefined {
  const prefijo = encf.slice(0, 3);
  const numero = Number(encf.slice(3));
  const s = secuencias.find(
    (x) => x.prefix === prefijo && numero >= Number(x.range_from) && numero <= Number(x.range_to),
  );
  return s?.expires_at ?? undefined;
}

export interface EntradaDatos {
  tipo: TipoEcf;
  encf: string;
  /** Zona horaria de la empresa: el día del comprobante es el de RD, no el de UTC. */
  zona: string;
  emisor: DatosEcf['emisor'];
  /** La venta (en una nota de crédito, la venta original que se anula). */
  venta: {
    created_at: string;
    total: number;
    itbis_amount: number;
    itbis_included: boolean | null;
    payment_status: string;
    /** sales.propina_legal (10 % de ley de un pedido del restaurante). Sin ella o en 0, nada cambia. */
    propina_legal?: number | null;
  };
  lineas: LineaEcf[];
  cliente: { name: string | null; rnc: string | null } | null;
  /** 'YYYY-MM-DD' de la última cuota si la venta es a plazos. */
  ultimaCuota?: string | null;
  vencimientoSecuencia?: string;
  /** Solo en una nota de crédito (E34). `lineas` y `codigoModificacion` solo en la de una
   *  venta recuperada: sus líneas ya prorrateadas y el código 3 (corrige montos). */
  nota?: {
    created_at: string;
    total: number;
    itbis_amount: number;
    encfOriginal: string;
    lineas?: LineaEcf[];
    codigoModificacion?: 1 | 3;
    /** credit_notes.propina_legal: el 10 % de una nota de devolución. Sin ella o en 0, la nota no lleva propina. */
    propina_legal?: number;
  };
}

/**
 * La fila de `sales` tal como la lee la Edge Function con `select('*')`: PostgREST
 * puede mandar los numeric como texto, y `propina_legal` no viene mientras la
 * migración 20261202120000_restaurante_propina no esté aplicada (por eso no se
 * pide por nombre: sin la columna, la lectura fallaría y no saldría ningún e-CF).
 */
export interface FilaVenta {
  created_at: string;
  total: number | string;
  itbis_amount: number | string;
  itbis_included: boolean | null;
  payment_status: string;
  propina_legal?: unknown;
}

/** `sales.propina_legal` como número finito ≥ 0. Sin la columna, null, texto que no
 *  es número, negativo o infinito: 0 (sin propina, el e-CF de siempre). */
export function propinaDeLaFila(valor: unknown): number {
  const n = typeof valor === 'number' ? valor : typeof valor === 'string' && valor.trim() !== '' ? Number(valor) : 0;
  return Number.isFinite(n) && n > 0 ? n : 0;
}

/** La venta de `EntradaDatos` a partir de su fila de `sales`. */
export function ventaDesdeFila(f: FilaVenta): EntradaDatos['venta'] {
  return {
    created_at: f.created_at,
    total: Number(f.total),
    itbis_amount: Number(f.itbis_amount),
    itbis_included: f.itbis_included,
    payment_status: String(f.payment_status),
    propina_legal: propinaDeLaFila(f.propina_legal),
  };
}

/** Una línea de `credit_notes.items` (jsonb: los números pueden venir como texto). */
export interface FilaLineaDeNota {
  nombre: string;
  cantidad: number | string;
  precio: number | string;
  itbis: boolean;
  servicio: boolean;
  propina?: PropinaDeLinea | null;
}

/** Las líneas propias de una nota de crédito (de una devolución o una venta recuperada). */
export function lineasDeNota(items: FilaLineaDeNota[]): LineaEcf[] {
  return items.map((it) => ({
    nombre: it.nombre,
    cantidad: Number(it.cantidad),
    precio: Number(it.precio),
    itbis: it.itbis === true,
    servicio: it.servicio === true,
    ...(it.propina ? { propina: it.propina } : {}),
  }));
}

/** Lo que se le pasa a `armarEcf`. Lanza si falta la nota de un E34. */
export function datosEcf(e: EntradaDatos): DatosEcf {
  const fechaVenta = fechaLocal(e.venta.created_at, e.zona);
  const comprador = e.cliente ? { rnc: e.cliente.rnc ?? '', nombre: e.cliente.name ?? '' } : null;
  const esNota = e.tipo === 34;

  if (esNota && !e.nota) throw new Error('Falta la nota de crédito para armar el E34.');

  // La nota de crédito siempre va "de contado" (R13): no lleva fecha límite de pago.
  const aCredito = !esNota && e.venta.payment_status !== 'paid';

  const d: DatosEcf = {
    tipo: e.tipo,
    encf: e.encf,
    fechaEmision: fechaVenta,
    emisor: e.emisor,
    comprador,
    itbisIncluido: e.venta.itbis_included === true,
    aCredito,
    lineas: e.lineas,
    totalGuardado: e.venta.total,
    itbisGuardado: e.venta.itbis_amount,
  };

  if (e.vencimientoSecuencia) d.vencimientoSecuencia = e.vencimientoSecuencia;

  if (aCredito) {
    // La última cuota si es a plazos; si es fiada, la venta más 30 días.
    d.fechaLimitePago = e.ultimaCuota || sumarDias(fechaVenta, DIAS_LIMITE_PAGO_FIADO);
  }

  if (esNota && e.nota) {
    const fechaNota = fechaLocal(e.nota.created_at, e.zona);
    d.fechaEmision = fechaNota;
    d.totalGuardado = e.nota.total;
    d.itbisGuardado = e.nota.itbis_amount;
    d.referencia = {
      encf: e.nota.encfOriginal,
      fechaEmision: fechaVenta,
      masDe30Dias: diasEntre(fechaVenta, fechaNota) > DIAS_NOTA_SIN_INDICADOR,
    };
    if (e.nota.codigoModificacion) d.referencia.codigoModificacion = e.nota.codigoModificacion;
    // La nota de una venta recuperada no acredita la venta entera: va con sus líneas.
    if (e.nota.lineas && e.nota.lineas.length > 0) d.lineas = e.nota.lineas;
  }

  // La propina legal. La venta y la nota que anula la venta entera llevan la de la
  // venta (credit_notes no la guarda, pero su total la incluye). La nota de una venta
  // recuperada va con sus líneas y sin propina. La de una devolución va con sus líneas
  // y con su propia propina (nota.propina_legal), si tiene. Si el 10 % venía dentro del
  // precio, se mira con las líneas y el total de la venta, igual que en la venta; salvo
  // que las líneas digan su modo (`LineaEcf.propina`), que entonces lo decide cada una.
  const lineasPropias = esNota && !!e.nota?.lineas && e.nota.lineas.length > 0;
  const propinaNota = lineasPropias ? propinaDeLaFila(e.nota?.propina_legal) : 0;
  const propina = lineasPropias ? propinaNota : propinaDeLaFila(e.venta.propina_legal);
  if (propina > 0) {
    d.propinaLegal = propina;
    if (!d.lineas.some((l) => l.propina !== undefined)) {
      d.propinaIncluida = propinaIncluidaEnLineas(lineasPropias ? e.lineas : d.lineas, {
        itbisIncluido: d.itbisIncluido,
        propinaLegal: propina,
        total: e.venta.total,
      });
    }
  }

  return d;
}
