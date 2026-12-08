// Reglas puras del reporte «Cocina» del Restaurante: normaliza lo que devuelve
// la RPC restaurante_reporte_cocina y resume los tiempos.

export type EstacionTiempo = {
  stationId: string | null; nombre: string; platos: number; promedioMin: number; maxMin: number; atrasados: number;
};
export type HoraTiempo = { hora: number; platos: number; promedioMin: number };
export type PlatoVendido = { productId: string; nombre: string; cantidad: number; vendido: number };
export type OpcionVendida = { grupo: string; nombre: string; cantidad: number; extra: number };
export type MesaReporte = {
  placeId: string; nombre: string; zona: string | null; cuentas: number; platos: number; vendido: number; minutosPromedio: number;
};
export type ReporteCocina = {
  estaciones: EstacionTiempo[]; horas: HoraTiempo[]; platos: PlatoVendido[]; opciones: OpcionVendida[]; mesas: MesaReporte[];
};

const num = (v: unknown): number => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};
const texto = (v: unknown): string => (v == null ? '' : String(v));
const textoONulo = (v: unknown): string | null => (v == null ? null : String(v));
const lista = (v: unknown): any[] => (Array.isArray(v) ? v : []);

/** Convierte el jsonb de la RPC: números que llegan como texto pasan a número y lo que falte, a []. */
export function deReporteCocina(raw: unknown): ReporteCocina {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  return {
    estaciones: lista(r.estaciones).map((e) => ({
      stationId: textoONulo(e?.stationId), nombre: texto(e?.nombre), platos: num(e?.platos),
      promedioMin: num(e?.promedioMin), maxMin: num(e?.maxMin), atrasados: num(e?.atrasados),
    })),
    horas: lista(r.horas).map((h) => ({ hora: num(h?.hora), platos: num(h?.platos), promedioMin: num(h?.promedioMin) })),
    platos: lista(r.platos).map((p) => ({
      productId: texto(p?.productId), nombre: texto(p?.nombre), cantidad: num(p?.cantidad), vendido: num(p?.vendido),
    })),
    opciones: lista(r.opciones).map((o) => ({
      grupo: texto(o?.grupo), nombre: texto(o?.nombre), cantidad: num(o?.cantidad), extra: num(o?.extra),
    })),
    mesas: lista(r.mesas).map((m) => ({
      placeId: texto(m?.placeId), nombre: texto(m?.nombre), zona: textoONulo(m?.zona), cuentas: num(m?.cuentas),
      platos: num(m?.platos), vendido: num(m?.vendido), minutosPromedio: num(m?.minutosPromedio),
    })),
  };
}

/** Total de platos, promedio ponderado por platos (1 decimal) y atrasados de todas las estaciones. */
export function resumenDeTiempos(estaciones: EstacionTiempo[]): { platos: number; promedioMin: number; atrasados: number } {
  let platos = 0, suma = 0, atrasados = 0;
  for (const e of estaciones) {
    platos += e.platos;
    suma += e.platos * e.promedioMin;
    atrasados += e.atrasados;
  }
  return { platos, promedioMin: platos > 0 ? Math.round((suma / platos) * 10) / 10 : 0, atrasados };
}

/** 0 → «12:00 a. m.», 13 → «1:00 p. m.». */
export function horaConAmPm(hora: number): string {
  const h12 = hora % 12 === 0 ? 12 : hora % 12;
  return `${h12}:00 ${hora < 12 ? 'a. m.' : 'p. m.'}`;
}
