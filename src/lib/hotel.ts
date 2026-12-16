// Reglas puras del Hotel: salida prevista, tiempo extra, estado de la habitación, el mapa,
// qué pide dar entrada y líneas del cobro. Sin React ni Supabase, y solo `import type` (Node la carga en las pruebas).
// La base aplica las mismas reglas: no las cambies sueltas.
import type {
  CartItem, HotelGuest, HotelRate, HotelRateKind, HotelRoom, HotelSettings, HotelStay, LineaPendiente, Product,
} from './types';

const MIN = 60_000;
const HORA = 60 * MIN;
const DIA = 24 * HORA;
// Hora de RD: UTC−4 fijo, sin horario de verano. Se trabaja con «reloj local» = UTC − 4 h
// y los getUTC*, así la zona de la máquina no importa.
const OFFSET = 4 * HORA;

const aLocal = (d: Date) => new Date(d.getTime() - OFFSET);
const deLocal = (ms: number) => new Date(ms + OFFSET);

function minutosDelDia(hhmm: string): number {
  const [h, m] = hhmm.split(':').map(Number);
  return h * 60 + (m || 0);
}

/** Medianoche local (en ms de reloj local) de la «noche» a la que pertenece `d`:
 *  antes de `corte` todavía es la noche del día anterior. */
function diaBaseLocal(d: Date, corte: string): number {
  const l = aLocal(d);
  const dia = Date.UTC(l.getUTCFullYear(), l.getUTCMonth(), l.getUTCDate());
  const minutos = l.getUTCHours() * 60 + l.getUTCMinutes();
  return minutos < minutosDelDia(corte) ? dia - DIA : dia;
}

/** Salida prevista. `cantidad` son noches u horas. */
export function salidaPrevista(o: {
  kind: HotelRateKind; entrada: Date; cantidad: number; horaSalida: string; corte: string;
}): Date {
  if (o.kind === 'hours') return new Date(o.entrada.getTime() + o.cantidad * HORA);
  const base = diaBaseLocal(o.entrada, o.corte);
  let salida = deLocal(base + o.cantidad * DIA + minutosDelDia(o.horaSalida) * MIN);
  // Una hora de salida que no es posterior a la entrada (Amanecida 22:00 → 08:00) es del día siguiente.
  if (salida.getTime() <= o.entrada.getTime()) salida = new Date(salida.getTime() + DIA);
  return salida;
}

/** Tiempo extra al momento `ahora`, sin descontar lo que ya se cobró. Los minutos pasados se cuentan siempre desde `salida`. */
export function tiempoExtra(o: {
  kind: HotelRateKind; salida: Date; ahora: Date; gracia: number; precioExtra: number | null; precioNoche: number;
}): { noches: number; horas: number; monto: number; minutosPasados: number } {
  const minutosPasados = Math.max(0, Math.floor((o.ahora.getTime() - o.salida.getTime()) / MIN));
  if (o.precioExtra == null) return { noches: 0, horas: 0, monto: 0, minutosPasados };

  // En centavos enteros, para comparar exacto como la base: 15 × 16.40 son 246, no 245.99…
  const extra = Math.round(o.precioExtra * 100);
  const noche = Math.round(o.precioNoche * 100);
  let noches = 0;
  let horas = 0;
  let corrida = o.salida.getTime();
  for (;;) {
    const pasados = Math.floor((o.ahora.getTime() - corrida) / MIN);
    if (pasados <= o.gracia) { horas = 0; break; }
    horas = Math.ceil(pasados / 60);
    // Por noche, tantas horas valen una noche: la salida corre un día y se vuelve a contar.
    if (o.kind === 'night' && (horas * extra >= noche || horas >= 24)) {
      noches += 1;
      corrida += DIA;
      continue;
    }
    break;
  }
  return { noches, horas, monto: (noches * noche + horas * extra) / 100, minutosPasados };
}

/** 'HH:MM' como se dice en la app: 13:00 es «1:00 p. m.» y 00:00, «12:00 a. m.». */
export const hora12 = (hhmm: string) => {
  const [h, m] = hhmm.split(':').map(Number);
  if (!Number.isFinite(h) || !Number.isFinite(m)) return hhmm;
  return `${h % 12 === 0 ? 12 : h % 12}:${String(m).padStart(2, '0')} ${h < 12 ? 'a. m.' : 'p. m.'}`;
};

/** «a la 1:00 p. m.», «a las 11:00 a. m.»: solo la una va en singular. */
export const aLas = (hhmm: string) => {
  const hora = hora12(hhmm);
  return `${hora.startsWith('1:') ? 'a la' : 'a las'} ${hora}`;
};

const DIAS = ['dom', 'lun', 'mar', 'mié', 'jue', 'vie', 'sáb'];
// Los mismos de `_hotel_fecha`, que los pone en la factura.
const MESES = ['ene.', 'feb.', 'mar.', 'abr.', 'may.', 'jun.', 'jul.', 'ago.', 'sept.', 'oct.', 'nov.', 'dic.'];

/** «hoy a las 6:10 p. m.», «mañana a la 1:00 p. m.», «el vie 18 de dic. a la 1:00 p. m.». */
export function cuando(d: Date, ahora: Date): string {
  const l = aLocal(d);
  const dias = Math.floor(l.getTime() / DIA) - Math.floor(aLocal(ahora).getTime() / DIA);
  const dia = dias === 0 ? 'hoy' : dias === 1 ? 'mañana' : dias === -1 ? 'ayer'
    : `el ${DIAS[l.getUTCDay()]} ${l.getUTCDate()} de ${MESES[l.getUTCMonth()]}`;
  return `${dia} ${aLas(`${l.getUTCHours()}:${l.getUTCMinutes()}`)}`;
}

const hmm = (minutos: number) => `${Math.floor(minutos / 60)}:${String(minutos % 60).padStart(2, '0')}`;

export type ClaveEstado = 'libre' | 'ocupada' | 'por-vencer' | 'pasada' | 'limpiar' | 'fuera';

/** Cómo se pinta la habitación en el mapa. Del tiempo pasado se dice cuánto hace, no cuánto es:
 *  aquí no se sabe si ya pagó horas extra, ni el ITBIS, y el monto no sería el de la factura. */
export function estadoDeHabitacion(o: {
  room: HotelRoom;
  stay: HotelStay | null;
  ahora: Date;
  ajustes: Pick<HotelSettings, 'warnMinutes' | 'nightCutoff'>;
}): { clave: ClaveEstado; titulo: string; detalle: string } {
  const { room, stay, ahora, ajustes } = o;
  // Fuera de servicio gana a todo y nunca está ocupada.
  if (room.outOfServiceReason) return { clave: 'fuera', titulo: 'Fuera de servicio', detalle: room.outOfServiceReason };
  if (room.status === 'dirty') return { clave: 'limpiar', titulo: 'Limpiar', detalle: '' };
  if (room.status === 'ready') return { clave: 'libre', titulo: 'Libre', detalle: '' };
  // Ocupada; sin estadía visible (p. ej. rol Limpieza) no se muestra quién.
  if (!stay) return { clave: 'ocupada', titulo: 'Ocupada', detalle: '' };

  const titulo = stay.guest.name || stay.rateName;
  const salida = stay.expectedOutAt;
  // Desde el primer minuto completo: antes, «quedan 0:00» dice más que «Se pasó 0:00».
  const pasados = Math.floor((ahora.getTime() - salida.getTime()) / MIN);
  if (pasados >= 1) {
    const dias = Math.floor(pasados / 1440);
    return { clave: 'pasada', titulo, detalle: `Se pasó ${dias ? `${dias} ${dias === 1 ? 'día' : 'días'}` : hmm(pasados)}` };
  }

  const quedan = Math.max(0, Math.ceil((salida.getTime() - ahora.getTime()) / MIN));
  if (quedan <= ajustes.warnMinutes) return { clave: 'por-vencer', titulo, detalle: `quedan ${hmm(quedan)}` };
  if (stay.kind === 'hours') return { clave: 'ocupada', titulo, detalle: `quedan ${hmm(quedan)}` };

  // Por noche: «noche k de N» contando desde la noche de la entrada.
  const base = diaBaseLocal(stay.checkedInAt, ajustes.nightCutoff);
  const total = Math.max(1, Math.round((diaBaseLocal(salida, ajustes.nightCutoff) - base) / DIA));
  const actual = Math.round((diaBaseLocal(ahora, ajustes.nightCutoff) - base) / DIA) + 1;
  return { clave: 'ocupada', titulo, detalle: `noche ${Math.min(Math.max(actual, 1), total)} de ${total}` };
}

/** El estado sin mirar el reloj: es por lo que se cuenta y se filtra el mapa. */
export type GrupoDeHabitacion = 'libre' | 'ocupada' | 'limpiar' | 'fuera';

export const grupoDeHabitacion = (h: HotelRoom): GrupoDeHabitacion =>
  h.outOfServiceReason ? 'fuera' : h.status === 'ready' ? 'libre' : h.status === 'occupied' ? 'ocupada' : 'limpiar';

/** Conteos del mapa: solo activas; una fuera de servicio no cuenta como libre. */
export function conteos(rooms: HotelRoom[]): { libres: number; ocupadas: number; porLimpiar: number; fuera: number } {
  const cuantas = (g: GrupoDeHabitacion) => rooms.filter((h) => h.isActive && grupoDeHabitacion(h) === g).length;
  return { libres: cuantas('libre'), ocupadas: cuantas('ocupada'), porLimpiar: cuantas('limpiar'), fuera: cuantas('fuera') };
}

/** «2» es «Piso 2»; «2do piso», «Piso 2» y «Planta baja» se quedan igual. */
export const nombreDePiso = (piso: string) => (/^\d+$/.test(piso) ? `Piso ${piso}` : piso);

/** Los pisos con habitaciones activas, en el orden de las habitaciones; '' (sin piso), al final. */
export function pisosDelMapa(rooms: HotelRoom[]): string[] {
  const pisos = [...new Set(rooms.filter((h) => h.isActive).map((h) => h.floor ?? ''))];
  return [...pisos.filter((p) => p !== ''), ...pisos.filter((p) => p === '')];
}

/** Las tarjetas del mapa por piso, con los filtros puestos (null = sin filtro). */
export function seccionesDelMapa(
  rooms: HotelRoom[], filtro: { piso: string | null; grupo: GrupoDeHabitacion | null },
): { piso: string; rooms: HotelRoom[] }[] {
  return pisosDelMapa(rooms)
    .filter((piso) => filtro.piso == null || piso === filtro.piso)
    .map((piso) => ({
      piso,
      rooms: rooms.filter((h) => h.isActive && (h.floor ?? '') === piso && (!filtro.grupo || grupoDeHabitacion(h) === filtro.grupo)),
    }))
    .filter((s) => s.rooms.length > 0);
}

/** La pantalla de la estadía. Va por query: la app se exporta estática. */
export const rutaDeEstadia = (stayId: string) => `/hotel/estadia?id=${stayId}`;

export type AccionDeHabitacion = 'entrada' | 'estadia' | 'limpieza' | 'motivo';

/** Qué se abre al tocar la habitación; null = no se toca. */
export function accionDeHabitacion(
  clave: ClaveEstado, hayEstadia: boolean, puede: { ver: boolean; crear: boolean; marcar: boolean },
): AccionDeHabitacion | null {
  if (clave === 'fuera') return 'motivo';
  if (clave === 'limpiar') return puede.marcar ? 'limpieza' : null;
  if (clave === 'libre') return puede.crear ? 'entrada' : puede.marcar ? 'limpieza' : null;
  return puede.ver && hayEstadia ? 'estadia' : null;
}

// ── Dar entrada ──────────────────────────────────────────────────────────────

/** El tope de la base. */
export const MAX_NOCHES = 365;

/** Las noches escritas; null si no es un número entero de 1 a 365. */
export function nochesDe(texto: string): number | null {
  const n = /^\d+$/.test(texto.trim()) ? Number(texto) : 0;
  return n >= 1 && n <= MAX_NOCHES ? n : null;
}

/** Si el fallo de una llamada vino sin respuesta de la base: el cambio pudo quedar hecho. La base
 *  siempre contesta con un código. Sin él es la red (estado 0), el tiempo límite o un intermediario;
 *  salvo un 4xx, que se devolvió antes de llegar a ella. */
export const sinRespuesta = (error: { code?: string | null }, estado: number): boolean =>
  estado === 0 || (!error.code && !(estado >= 400 && estado < 500));

/** Por qué no se puede entrar a la habitación, con las palabras de `_hotel_exigir_lista`. */
export function noSePuedeEntrar(h: HotelRoom): string | null {
  if (!h.isActive) return `La habitación ${h.name} está apagada.`;
  const grupo = grupoDeHabitacion(h);
  if (grupo === 'libre') return null;
  return `La habitación ${h.name} está ${grupo === 'ocupada' ? 'ocupada' : grupo === 'fuera' ? 'fuera de servicio' : 'por limpiar'}.`;
}

/** Las tarifas del tipo que la base aceptaría ahora (`_hotel_tarifa`). */
export const tarifasParaEntrar = (
  rates: HotelRate[], roomTypeId: string, ajustes: Pick<HotelSettings, 'rentsNightly' | 'rentsHourly'>,
): HotelRate[] =>
  rates.filter((t) => t.roomTypeId === roomTypeId && t.isActive && (t.kind === 'night' ? ajustes.rentsNightly : ajustes.rentsHourly));

/** Si hacen falta el nombre y el documento, según la forma de la tarifa. */
export const huespedObligatorio = (
  kind: HotelRateKind, ajustes: Pick<HotelSettings, 'guestRequiredNightly' | 'guestRequiredHourly'>,
) => (kind === 'night' ? ajustes.guestRequiredNightly : ajustes.guestRequiredHourly);

/** Si la sucursal cobra esa forma al entrar. */
export const cobraAlEntrar = (kind: HotelRateKind, ajustes: Pick<HotelSettings, 'chargeNightly' | 'chargeHourly'>) =>
  (kind === 'night' ? ajustes.chargeNightly : ajustes.chargeHourly) === 'checkin';

export type FaltaDelHuesped = { campo: 'name' | 'doc' | 'companions'; texto: string };

/** Lo primero que le falta al huésped, con el campo donde va; null si está completo. */
export function faltaDelHuesped(g: HotelGuest, obligatorio: boolean): FaltaDelHuesped | null {
  if (obligatorio && !g.name?.trim()) return { campo: 'name', texto: 'Escribe el nombre del huésped.' };
  if (obligatorio && !g.doc?.trim()) return { campo: 'doc', texto: 'Escribe el documento del huésped.' };
  // La base no guarda un acompañante sin nombre: su documento se perdería callado.
  if (g.companions.some((c) => !c.name.trim() && c.doc?.trim())) {
    return { campo: 'companions', texto: 'Escribe el nombre del acompañante, o quítalo.' };
  }
  return null;
}

/** Las líneas del carrito para cobrar la cuenta; `productos` trae los artículos por id.
 *  La habitación y el tiempo extra van con su nombre y su precio, fijos: el `customPrice` va
 *  aunque sea igual, para que el descuento del cliente no los toque. Un producto va como en el
 *  POS, con `customPrice` solo si en la cuenta entró a otro precio. */
export function lineasDelCobro(pendientes: LineaPendiente[], productos: Map<string, Product>): CartItem[] {
  return pendientes.map(({ chargeId, kind, productId, name, quantity, unitPrice }) => {
    const articulo = productos.get(productId)!;
    const linea = { cartItemId: `item-${chargeId}`, quantity, hotelChargeId: chargeId };
    if (kind !== 'product') {
      return { ...linea, product: { ...articulo, name, price: unitPrice }, customPrice: unitPrice, precioFijo: true };
    }
    return { ...linea, product: articulo, ...(unitPrice !== articulo.price ? { customPrice: unitPrice } : {}) };
  });
}
