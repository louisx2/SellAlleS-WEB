// Reglas puras del reporte «Cocina» del Restaurante: normaliza lo que devuelve
// la RPC restaurante_reporte_cocina.

export type EstacionTiempo = {
  stationId: string | null; nombre: string; sucursal: string | null;
  platos: number; promedioMin: number; maxMin: number; atrasados: number;
};
export type HoraTiempo = { hora: number; platos: number; promedioMin: number };
export type PlatoVendido = { productId: string; nombre: string; sucursal: string | null; cantidad: number; vendido: number };
export type OpcionVendida = { grupo: string; nombre: string; cantidad: number; extra: number };
export type MesaReporte = {
  placeId: string; nombre: string; zona: string | null; sucursal: string | null;
  cuentas: number; platos: number; vendido: number; minutosPromedio: number;
};
/** Totales de Tiempos por plato (un plato de dos estaciones cuenta una vez). */
export type ResumenCocina = { platos: number; promedioMin: number; atrasados: number };
export type ReporteCocina = {
  estaciones: EstacionTiempo[]; horas: HoraTiempo[]; resumen: ResumenCocina;
  platos: PlatoVendido[]; opciones: OpcionVendida[]; mesas: MesaReporte[];
};

const num = (v: unknown): number => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};
const texto = (v: unknown): string => (v == null ? '' : String(v));
const textoONulo = (v: unknown): string | null => (v == null ? null : String(v));
const lista = (v: unknown): any[] => (Array.isArray(v) ? v : []);

/** Convierte el jsonb de la RPC: números que llegan como texto pasan a número y lo que falte, a [] (o ceros en el resumen). */
export function deReporteCocina(raw: unknown): ReporteCocina {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const s = (r.resumen && typeof r.resumen === 'object' ? r.resumen : {}) as Record<string, unknown>;
  return {
    estaciones: lista(r.estaciones).map((e) => ({
      stationId: textoONulo(e?.stationId), nombre: texto(e?.nombre), sucursal: textoONulo(e?.sucursal), platos: num(e?.platos),
      promedioMin: num(e?.promedioMin), maxMin: num(e?.maxMin), atrasados: num(e?.atrasados),
    })),
    horas: lista(r.horas).map((h) => ({ hora: num(h?.hora), platos: num(h?.platos), promedioMin: num(h?.promedioMin) })),
    resumen: { platos: num(s.platos), promedioMin: num(s.promedioMin), atrasados: num(s.atrasados) },
    platos: lista(r.platos).map((p) => ({
      productId: texto(p?.productId), nombre: texto(p?.nombre), sucursal: textoONulo(p?.sucursal),
      cantidad: num(p?.cantidad), vendido: num(p?.vendido),
    })),
    opciones: lista(r.opciones).map((o) => ({
      grupo: texto(o?.grupo), nombre: texto(o?.nombre), cantidad: num(o?.cantidad), extra: num(o?.extra),
    })),
    mesas: lista(r.mesas).map((m) => ({
      placeId: texto(m?.placeId), nombre: texto(m?.nombre), zona: textoONulo(m?.zona), sucursal: textoONulo(m?.sucursal),
      cuentas: num(m?.cuentas), platos: num(m?.platos), vendido: num(m?.vendido), minutosPromedio: num(m?.minutosPromedio),
    })),
  };
}

/** 0 → «12:00 a. m.», 13 → «1:00 p. m.». */
export function horaConAmPm(hora: number): string {
  const h12 = hora % 12 === 0 ? 12 : hora % 12;
  return `${h12}:00 ${hora < 12 ? 'a. m.' : 'p. m.'}`;
}
