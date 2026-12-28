// Reglas puras del enlace de reservas del Hotel: lo que el cliente busca y escribe en la página
// pública, el total que ve y el enlace corto. Sin React ni Supabase, y solo `import type` (Node la
// carga en las pruebas). La base repite las reglas: no las cambies sueltas.
import type { LineaDelCarrito } from './totales-venta';
import type {
  HotelRate, HotelRateKind, HotelRoom, HotelRoomType, HotelSettings, PropinaDeLinea,
} from './types';

/** El hotel como lo ve quien abre el enlace. `hoy` es el día de RD, 'YYYY-MM-DD'. */
export type HotelDelEnlace = {
  negocio: string; logo: string | null; sucursal: string; hoy: string;
  porNoche: boolean; porHoras: boolean; itbisIncluido: boolean; propina: PropinaDeLinea;
};
/** Una tarifa libre para lo que se buscó. `llega` y `sale` son texto ISO; `precios`, el de cada noche. */
export type OpcionDelEnlace = {
  rateId: string; tarifa: string; horas: number | null; llega: string; sale: string;
  precios: number[]; gravado: boolean; deposito: number | null;
};
export type TipoDelEnlace = {
  tipoId: string; nombre: string; descripcion: string | null; capacidad: number | null;
  fotos: string[]; opciones: OpcionDelEnlace[];
};
export type EstadoDePeticion =
  'por-confirmar' | 'confirmada' | 'rechazada' | 'cancelada' | 'vencida' | 'en-el-hotel';
/** Una petición como la ve quien la hizo. */
export type PeticionDelEnlace = {
  numero: number; estado: EstadoDePeticion; tipo: string; tarifa: string; llega: string; sale: string;
  personas: number | null; precios: number[]; gravado: boolean; motivo: string | null;
  deposito: number | null; depositoRecibido: boolean;
};
/** Lo que se envió sin recibir respuesta, para buscarlo en «Tus peticiones». */
export type PeticionEnviada = Pick<OpcionDelEnlace, 'rateId' | 'tarifa' | 'llega' | 'sale'> & { tipo: string };
export type Busqueda = { forma: HotelRateKind; dia: string; noches: string; hora: string };
export type DatosDelCliente = { nombre: string; telefono: string; personas: string; nota: string };

export const MAX_NOCHES_ENLACE = 30;
export const MAX_FOTOS_DE_TIPO = 6;

export const TEXTO_DE_PETICION: Record<EstadoDePeticion, string> = {
  'por-confirmar': 'Por confirmar',
  confirmada: 'Confirmada',
  rechazada: 'No se aceptó',
  cancelada: 'Cancelada',
  vencida: 'Venció sin confirmar',
  'en-el-hotel': 'Ya entraste',
};

// Hora de RD: UTC−4 fijo, como en hotel-reservas.ts (que no se importa para que Node cargue este
// archivo sin dependencias). El «reloj local» sale como 'YYYY-MM-DDTHH:MM…'.
const relojRD = (d: Date) => new Date(d.getTime() - 4 * 3_600_000).toISOString();
const DIA = 24 * 3_600_000;

/** Un 'YYYY-MM-DD' que existe en el calendario. */
const esDia = (dia: string) =>
  /^\d{4}-\d{2}-\d{2}$/.test(dia) && !Number.isNaN(Date.parse(dia)) && new Date(dia).toISOString().startsWith(dia);

/** El número escrito, si es un entero de 1 a `maximo`; si no, null. */
const entero = (texto: string, maximo: number) => {
  const t = texto.trim();
  const n = /^\d+$/.test(t) ? Number(t) : 0;
  return n >= 1 && n <= maximo ? n : null;
};

/** Lo primero que le falta a la búsqueda; null si se puede buscar. */
export function faltaEnBusqueda(b: Busqueda, ahora: Date): { campo: keyof Busqueda; texto: string } | null {
  const reloj = relojRD(ahora);
  const hoy = reloj.slice(0, 10);
  if (!esDia(b.dia)) return { campo: 'dia', texto: 'Escoge el día de llegada.' };
  if (b.dia < hoy) return { campo: 'dia', texto: 'La llegada no puede ser antes de hoy.' };
  if (Date.parse(b.dia) - Date.parse(hoy) > 365 * DIA) {
    return { campo: 'dia', texto: 'Solo se puede pedir hasta un año antes.' };
  }
  if (b.forma === 'night') {
    return entero(b.noches, MAX_NOCHES_ENLACE) ? null
      : { campo: 'noches', texto: `Escribe cuántas noches: de 1 a ${MAX_NOCHES_ENLACE}.` };
  }
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(b.hora)) return { campo: 'hora', texto: 'Escoge la hora de llegada.' };
  return b.dia === hoy && b.hora < reloj.slice(11, 16) ? { campo: 'hora', texto: 'La hora de llegada ya pasó.' } : null;
}

/** Solo los dígitos, sin el 1 de delante de los 11; null si no quedan de 10 a 15. */
export function telefonoLimpio(t: string): string | null {
  const digitos = t.replace(/\D/g, '').replace(/^1(?=\d{10}$)/, '');
  return digitos.length >= 10 && digitos.length <= 15 ? digitos : null;
}

/** Lo primero que les falta a los datos del cliente; null si se pueden enviar. */
export function faltaDelCliente(d: DatosDelCliente): { campo: keyof DatosDelCliente; texto: string } | null {
  const nombre = d.nombre.trim();
  if (!nombre) return { campo: 'nombre', texto: 'Escribe tu nombre.' };
  if (nombre.length > 80) return { campo: 'nombre', texto: 'El nombre es muy largo.' };
  if (!telefonoLimpio(d.telefono)) return { campo: 'telefono', texto: 'Escribe un teléfono válido, con su código de área.' };
  if (!entero(d.personas, 99)) return { campo: 'personas', texto: 'Escribe cuántas personas: de 1 a 99.' };
  return d.nota.trim().length > 300 ? { campo: 'nota', texto: 'La nota es muy larga.' } : null;
}

/** Las líneas para `totalesPorLinea`: las noches seguidas del mismo precio van juntas, como en
 *  `tramos`, para que redondee igual que la factura. */
export function lineasDelEnlace(precios: number[], gravado: boolean, propina: PropinaDeLinea): LineaDelCarrito[] {
  const juntas: { precio: number; noches: number }[] = [];
  for (const precio of precios) {
    const ultima = juntas[juntas.length - 1];
    if (ultima?.precio === precio) ultima.noches += 1;
    else juntas.push({ precio, noches: 1 });
  }
  return juntas.map((j) => ({ bruto: j.precio * j.noches, itbis: gravado, propina }));
}

/** Lo que el total de una tarifa ya trae adentro, para decirlo debajo; '' si nada. */
export function loQueIncluye(gravado: boolean, propina: PropinaDeLinea): string {
  if (propina === 'no') return gravado ? 'ITBIS incluido' : '';
  return gravado ? 'ITBIS y 10 % de ley incluidos' : '10 % de ley incluido';
}

/** El total de una petición como lo vio el cliente en su página, con los impuestos de hoy, y lo que trae
 *  adentro. null mientras no se haya leído la tarifa (`gravado`) o la sucursal (`itbisIncluido`): nunca
 *  uno a medias. El 10 % «incluida» solo se puede sacar de un precio que ya trae el ITBIS: sin eso va
 *  como «no», igual que en `hotel_enlace_ver`. `totales` es `totalesPorLinea`: llega por aquí porque
 *  este archivo no importa otros. */
export function totalConImpuestos(o: {
  precios: number[]; gravado: boolean | undefined; itbisIncluido: boolean | undefined; propina: PropinaDeLinea;
  totales: (lineas: LineaDelCarrito[], o: { itbisIncluido: boolean }) => { total: number };
}): { total: number; incluye: string } | null {
  const { gravado, itbisIncluido } = o;
  if (gravado === undefined || itbisIncluido === undefined) return null;
  const propina = o.propina === 'incluida' && !itbisIncluido ? 'no' : o.propina;
  return {
    total: o.totales(lineasDelEnlace(o.precios, gravado, propina), { itbisIncluido }).total,
    incluye: loQueIncluye(gravado, propina),
  };
}

/** El depósito como lo cobra la caja: el monto es un precio más de la tarifa, y lleva sus mismos impuestos.
 *  null como en `totalConImpuestos`. */
export const depositoConImpuestos = (
  { deposito, ...o }: Omit<Parameters<typeof totalConImpuestos>[0], 'precios'> & { deposito: number },
): number | null => totalConImpuestos({ ...o, precios: [deposito] })?.total ?? null;

/** La tarifa escogida en lo que se acaba de buscar, con su precio de ahora; null si ya no está. */
export function quedaLaOpcion(tipos: TipoDelEnlace[], rateId: string): OpcionDelEnlace | null {
  for (const t of tipos) {
    const opcion = t.opciones.find((o) => o.rateId === rateId);
    if (opcion) return opcion;
  }
  return null;
}

type Rato = Pick<OpcionDelEnlace, 'llega' | 'sale'>;
/** El mismo rato, aunque la base escriba la hora de otra manera. */
const mismoRato = (a: Rato, b: Rato) =>
  Date.parse(a.llega) === Date.parse(b.llega) && Date.parse(a.sale) === Date.parse(b.sale);

/** Si la tarifa escogida es la que se envió: la misma, para el mismo rato. */
export const esLaEnviada = (o: Rato & Pick<OpcionDelEnlace, 'rateId'>, enviada: PeticionEnviada): boolean =>
  o.rateId === enviada.rateId && mismoRato(o, enviada);

/** El número de la petición que se envió sin recibir respuesta; null si no está en la lista. `antes`
 *  es la lista que se conocía al enviar (null, ninguna al día): una que ya estaba respondida no es
 *  esta, y una por confirmar sí, porque la base devuelve esa misma. Sin `antes`, solo las que siguen
 *  en pie. */
export function laQueLlego({ peticiones, enviada, antes }: {
  peticiones: PeticionDelEnlace[]; enviada: PeticionEnviada; antes: PeticionDelEnlace[] | null;
}): number | null {
  const cuenta = (p: PeticionDelEnlace) => {
    if (!antes) return p.estado === 'por-confirmar' || p.estado === 'confirmada';
    const conocida = antes.find((a) => a.numero === p.numero);
    return !conocida || conocida.estado === 'por-confirmar';
  };
  const numeros = peticiones
    .filter((p) => p.tipo === enviada.tipo && p.tarifa === enviada.tarifa && mismoRato(p, enviada) && cuenta(p))
    .map((p) => p.numero);
  return numeros.length ? Math.max(...numeros) : null;
}

/** Si «Tus peticiones» se vuelve a leer cada rato: hay una por confirmar, la última lectura falló
 *  (`alDia` en false) o se envió una y no se sabe si llegó (`enDuda`). */
export const hayQueReleer = (o: { peticiones: PeticionDelEnlace[]; alDia: boolean; enDuda: boolean }): boolean =>
  !o.alDia || o.enDuda || o.peticiones.some((p) => p.estado === 'por-confirmar');

/** Si el hotel ya contestó la petición `numero`, o se venció. */
export const yaRespondida = (peticiones: PeticionDelEnlace[], numero: number | undefined): boolean =>
  peticiones.some((p) => p.numero === numero && p.estado !== 'por-confirmar');

/** Lo que se dice en «Tus peticiones» mientras no se sabe si la última llegó. Repetirla no la
 *  duplica: la base devuelve la que ya está. */
export function avisoEnDuda({ peticiones, alDia }: { peticiones: PeticionDelEnlace[]; alDia: boolean }): string {
  if (!alDia) return 'Todavía no hemos podido revisar si llegó. Lo intentamos otra vez en unos segundos.';
  return peticiones.length ? 'Si no la ves aquí, puedes pedirla otra vez.' : 'No ha llegado ninguna. Puedes pedirla otra vez.';
}

/** Lo que falta para que el enlace ofrezca algo; null si algún tipo activo tiene a la vez una
 *  habitación que se pueda usar y una tarifa que salga. */
export function faltaParaElEnlace({ tipos, habitaciones, tarifas, ajustes }: {
  tipos: HotelRoomType[]; habitaciones: HotelRoom[]; tarifas: HotelRate[]; ajustes: HotelSettings;
}): string | null {
  const activos = tipos.filter((t) => t.isActive);
  if (activos.length === 0) return 'Agrega un tipo de habitación en «Tipos y tarifas».';
  const conCuarto = activos.filter((t) =>
    habitaciones.some((h) => h.typeId === t.id && h.isActive && !h.outOfServiceReason));
  const conTarifa = activos.filter((t) => tarifas.some((r) =>
    r.roomTypeId === t.id && r.isActive && r.onLink && (r.kind === 'night' ? ajustes.rentsNightly : ajustes.rentsHourly)));
  if (conCuarto.some((t) => conTarifa.includes(t))) return null;
  if (conCuarto.length === 0) return 'Agrega una habitación en «Habitaciones».';
  if (conTarifa.length === 0) return 'Ninguna tarifa sale en el enlace. Enciende «Sale en el enlace» en una tarifa activa.';
  return 'Ningún tipo tiene a la vez una habitación y una tarifa que salga en el enlace.';
}

/** El enlace corto que el hotel comparte, como el del QR de la mesa. */
export function enlaceDeReservas(code: string, empresaSlug: string): string {
  return `https://sellalles.com/${empresaSlug || 'hotel'}/c/${code}`;
}
