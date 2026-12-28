// Reglas puras del reporte de Ocupación del Hotel: porcientos, sumas y los textos de las cifras.
// Los conteos los hace la base (`hotel_ocupacion`). Sin React ni Supabase, y solo `import type`
// (Node la carga en las pruebas).
import type { HotelRateKind, HotelSettings } from './types';

/** Lo de un tipo de habitación en el período, con las claves del jsonb de `hotel_ocupacion`. */
export interface FilaDeTipo {
  branchId: string;
  tipoId: string;
  tipo: string;
  habitaciones: number;
  /** Días de habitación: una habitación un día cuenta uno. */
  disponibles: number;
  ocupadas: number;
  noches: number;
  alquileres: number;
  salidasPorNoche: number;
  nochesDeSalidas: number;
  salidasPorHoras: number;
  horasDeSalidas: number;
}

export interface FilaDeTarifa {
  branchId: string;
  rateId: string;
  tarifa: string;
  tipoId: string;
  tipo: string;
  forma: HotelRateKind;
  estadias: number;
  ingreso: number;
}

export interface DatosDeOcupacion {
  /** Días del período que ya llegaron; 0 si todo está por venir. */
  dias: number;
  tipos: FilaDeTipo[];
  tarifas: FilaDeTarifa[];
}

export interface FormasVisibles {
  noche: boolean;
  horas: boolean;
}

const suma = <T>(filas: T[], valor: (f: T) => number) => filas.reduce((total, f) => total + valor(f), 0);
const unDecimal = (parte: number, entre: number) => (entre > 0 ? Math.round((parte / entre) * 10) / 10 : null);
const porciento = (ocupadas: number, disponibles: number) => unDecimal(ocupadas * 100, disponibles);
const dinero = (n: number) => Math.round(n * 100) / 100;

export function resumenDeOcupacion(d: DatosDeOcupacion) {
  // Un tipo puede tener ingreso y nada que contar (se cobró en el período lo de antes): sale con ceros.
  const filas = new Map<string, FilaDeTipo>(d.tipos.map((t) => [t.tipoId, t]));
  for (const { branchId, tipoId, tipo } of d.tarifas) {
    if (filas.has(tipoId)) continue;
    filas.set(tipoId, {
      branchId, tipoId, tipo, habitaciones: 0, disponibles: 0, ocupadas: 0, noches: 0, alquileres: 0,
      salidasPorNoche: 0, nochesDeSalidas: 0, salidasPorHoras: 0, horasDeSalidas: 0,
    });
  }
  const tipos = [...filas.values()].map((t) => ({
    ...t,
    ocupacion: porciento(t.ocupadas, t.disponibles),
    ingreso: dinero(suma(d.tarifas.filter((f) => f.tipoId === t.tipoId), (f) => f.ingreso)),
  }));
  return {
    // Las sucursales se suman por días; promediar sus porcientos daría otra cosa.
    ocupacion: porciento(suma(tipos, (t) => t.ocupadas), suma(tipos, (t) => t.disponibles)),
    noches: suma(tipos, (t) => t.noches),
    alquileres: suma(tipos, (t) => t.alquileres),
    nochesPorEstadia: unDecimal(suma(tipos, (t) => t.nochesDeSalidas), suma(tipos, (t) => t.salidasPorNoche)),
    horasPorAlquiler: unDecimal(suma(tipos, (t) => t.horasDeSalidas), suma(tipos, (t) => t.salidasPorHoras)),
    ingreso: dinero(suma(tipos, (t) => t.ingreso)),
    tipos,
    tarifas: d.tarifas,
  };
}

type Formas = Pick<HotelSettings, 'branchId' | 'rentsNightly' | 'rentsHourly'>;
/** Lo de una forma de alquilar (cifras y columnas) sale si alguna sucursal la tiene encendida o si hubo algo que
 *  contar. Cuentan las que guardaron sus ajustes; de las demás, solo las que salen en los datos, con los
 *  `deFabrica`: una tienda sin hotel no enciende nada. Si no cuenta ninguna, salen las dos. */
export function formasVisibles(d: DatosDeOcupacion, guardados: Formas[], deFabrica: Formas): FormasVisibles {
  const conFila = new Set(guardados.map((a) => a.branchId));
  const ajustes = [...d.tipos, ...d.tarifas].some((f) => !conFila.has(f.branchId)) ? [...guardados, deFabrica] : guardados;
  if (ajustes.length === 0) return { noche: true, horas: true };
  return {
    noche: ajustes.some((a) => a.rentsNightly) || d.tipos.some((t) => t.noches > 0 || t.salidasPorNoche > 0),
    horas: ajustes.some((a) => a.rentsHourly) || d.tipos.some((t) => t.alquileres > 0 || t.salidasPorHoras > 0),
  };
}

export const textoDePorcentaje = (n: number | null) => (n == null ? '—' : `${n} %`);

export function textoDeDias(tipos: Pick<FilaDeTipo, 'ocupadas' | 'disponibles'>[]) {
  const disponibles = suma(tipos, (t) => t.disponibles);
  return `${suma(tipos, (t) => t.ocupadas)} de ${disponibles} ${disponibles === 1 ? 'día' : 'días'} de habitación`;
}

/** Lo que duraron, en promedio, las estadías que salieron. Por noche y por horas van aparte: juntas parecen una sola duración. */
export function textoDeDuracion(
  r: { nochesPorEstadia: number | null; horasPorAlquiler: number | null }, formas: FormasVisibles,
): { cifra: string; detalle?: string } {
  const { nochesPorEstadia: noches, horasPorAlquiler: horas } = r;
  const deNoche = formas.noche && noches != null ? `${noches} ${noches === 1 ? 'noche' : 'noches'}` : null;
  const deHoras = formas.horas && horas != null ? `${horas} ${horas === 1 ? 'hora' : 'horas'}` : null;
  if (deNoche && deHoras) return { cifra: deNoche, detalle: `Por horas: ${deHoras}` };
  return { cifra: deNoche ?? deHoras ?? '—' };
}
