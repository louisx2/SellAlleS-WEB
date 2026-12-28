// Reglas puras del Hotel: salida prevista, tiempo extra, estado de la habitación, el mapa, qué
// pide dar entrada, la pantalla de la estadía y líneas del cobro. Sin React ni Supabase, y solo `import type` (Node la carga en las pruebas).
// La base aplica las mismas reglas: no las cambies sueltas.
import type {
  CargoDeEstadia, CartItem, CuentaDeEstadia, HotelGuest, HotelLogEntry, HotelRate, HotelRateKind, HotelRoom,
  HotelSettings, HotelStay, LineaPendiente, PedidoDeLaCuenta, Product, PropinaDeLinea,
} from './types';
import type { LineaDelCarrito } from './totales-venta';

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

/** Tiempo extra al momento `ahora`, sin descontar lo que ya se cobró. Los minutos pasados se cuentan siempre desde `salida`.
 *  `preciosNoches` son los de las noches que vienen, en orden desde la salida (`_hotel_extra`): las
 *  horas suman hasta que valen lo que la que sigue. Por horas no cuentan. */
export function tiempoExtra(o: {
  kind: HotelRateKind; salida: Date; ahora: Date; gracia: number; precioExtra: number | null; preciosNoches: number[];
}): { noches: number; horas: number; monto: number; minutosPasados: number } {
  const minutosPasados = Math.max(0, Math.floor((o.ahora.getTime() - o.salida.getTime()) / MIN));
  if (o.precioExtra == null) return { noches: 0, horas: 0, monto: 0, minutosPasados };

  // En centavos enteros, para comparar exacto como la base: 15 × 16.40 son 246, no 245.99…
  const extra = Math.round(o.precioExtra * 100);
  let sumaNoches = 0;
  let noches = 0;
  let horas = 0;
  let corrida = o.salida.getTime();
  for (;;) {
    const pasados = Math.floor((o.ahora.getTime() - corrida) / MIN);
    if (pasados <= o.gracia) { horas = 0; break; }
    horas = Math.ceil(pasados / 60);
    // Por noche, tantas horas valen una noche: la salida corre un día y se vuelve a contar. Sin
    // precio para esa noche también corre, como en la base.
    const noche = Math.round((o.preciosNoches[noches] ?? NaN) * 100);
    if (o.kind === 'night' && !(horas * extra < noche && horas < 24)) {
      sumaNoches += noche || 0;
      noches += 1;
      corrida += DIA;
      continue;
    }
    break;
  }
  return { noches, horas, monto: (sumaNoches + horas * extra) / 100, minutosPasados };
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

/** Cuánto se pasó de la hora: «2:05», y desde las 24 horas, «3 días». */
export function tiempoPasado(minutos: number): string {
  const dias = Math.floor(minutos / 1440);
  return dias ? `${dias} ${dias === 1 ? 'día' : 'días'}` : hmm(minutos);
}

export type ClaveEstado = 'libre' | 'ocupada' | 'por-vencer' | 'pasada' | 'limpiar' | 'fuera';

/** El tiempo de una estadía en casa: cuánto le queda, qué noche es o cuánto se pasó. */
export function tiempoDeEstadia(
  stay: Pick<HotelStay, 'kind' | 'checkedInAt' | 'expectedOutAt'>, ahora: Date,
  ajustes: Pick<HotelSettings, 'warnMinutes' | 'nightCutoff'>,
): { clave: 'ocupada' | 'por-vencer' | 'pasada'; detalle: string } {
  const salida = stay.expectedOutAt;
  // Desde el primer minuto completo: antes, «quedan 0:00» dice más que «Se pasó 0:00».
  const pasados = Math.floor((ahora.getTime() - salida.getTime()) / MIN);
  if (pasados >= 1) return { clave: 'pasada', detalle: `Se pasó ${tiempoPasado(pasados)}` };

  // Nunca más de lo que dura: el reloj del aparato puede ir unos segundos detrás del de la base.
  const desde = Math.max(ahora.getTime(), stay.checkedInAt.getTime());
  const quedan = Math.max(0, Math.ceil((salida.getTime() - desde) / MIN));
  if (quedan <= ajustes.warnMinutes) return { clave: 'por-vencer', detalle: `quedan ${hmm(quedan)}` };
  if (stay.kind === 'hours') return { clave: 'ocupada', detalle: `quedan ${hmm(quedan)}` };

  // Por noche: «noche k de N» contando desde la noche de la entrada.
  const base = diaBaseLocal(stay.checkedInAt, ajustes.nightCutoff);
  const total = Math.max(1, Math.round((diaBaseLocal(salida, ajustes.nightCutoff) - base) / DIA));
  const actual = Math.round((diaBaseLocal(ahora, ajustes.nightCutoff) - base) / DIA) + 1;
  return { clave: 'ocupada', detalle: `noche ${Math.min(Math.max(actual, 1), total)} de ${total}` };
}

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

  return { titulo: stay.guest.name || stay.rateName, ...tiempoDeEstadia(stay, ahora, ajustes) };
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

/** El número escrito; null si no es un entero de 1 a `max`. */
export function enteroHasta(texto: string, max: number): number | null {
  const n = /^\d+$/.test(texto.trim()) ? Number(texto) : 0;
  return n >= 1 && n <= max ? n : null;
}

/** Las noches escritas; null si no es un número entero de 1 a 365. */
export const nochesDe = (texto: string) => enteroHasta(texto, MAX_NOCHES);

/** Si el fallo de una llamada vino sin respuesta de la base: el cambio pudo quedar hecho. La base
 *  siempre contesta con un código. Sin él es la red (estado 0), el tiempo límite o un intermediario;
 *  salvo un 4xx, que se devolvió antes de llegar a ella. */
export const sinRespuesta = (error: { code?: string | null }, estado: number): boolean =>
  estado === 0 || (!error.code && !(estado >= 400 && estado < 500));

/** La base canceló el cambio entero porque chocó con otro en el mismo instante («deadlock detected»). */
export const chocoConOtro = (error: { code?: string | null } | null): boolean =>
  error?.code === '40P01' || error?.code === '40001';

/** Pide, y si chocó con otro lo repite una vez: de ese no se guardó nada. En la segunda el otro ya
 *  terminó, y la base contesta con su mensaje («La habitación 101 ya está apartada…») o lo guarda. */
export async function repetirSiChoca<T extends { error: { code?: string | null } | null }>(pedir: () => Promise<T>): Promise<T> {
  const r = await pedir();
  return chocoConOtro(r.error) ? pedir() : r;
}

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

/** Lo que la persona cambió en el formulario. Lo demás se guarda como esté en ese momento: otra caja
 *  pudo corregirlo mientras tanto. */
export function cambiosDelFormulario(antes: HotelGuest, despues: HotelGuest): Partial<HotelGuest> {
  const claves = Object.keys(despues) as (keyof HotelGuest)[];
  return Object.fromEntries(claves.filter((k) => despues[k] !== antes[k]).map((k) => [k, despues[k]]));
}

// ── La estadía ───────────────────────────────────────────────────────────────

// Los dos mensajes de la base que la pantalla reconoce, tal como están en las migraciones.
/** `_hotel_registrar`: la cuenta baja y no vino el motivo. */
export const FALTA_MOTIVO = 'Escribe el motivo.';
/** `hotel_cuenta`: no existe, o la base no la deja ver. */
export const ESTADIA_NO_ENCONTRADA = 'Estadía no encontrada.';

const centavos = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

export type AccionDeEstadia =
  | 'cobrar' | 'producto' | 'tiempo' | 'tarifa' | 'habitacion' | 'huesped' | 'salida'
  // El interruptor «No acepta cargos»: solo con el módulo Restaurante.
  | 'cargos'
  // Bajan la cuenta o la cierran: piden `hotel-void`.
  | 'quitar-producto' | 'quitar-noches' | 'precio' | 'perdonar' | 'sin-pagar' | 'anular';

/** Si la estadía sale por cobrar, en los textos y las listas. Una cerrada sin pagar, solo si falta
 *  más de lo que se dio por perdido: se le anuló una venta después. (Cobrarla se puede siempre que
 *  falte algo: `seCobra`.) */
export const quedaPorCobrar = (stay: Pick<HotelStay, 'status' | 'unpaidAmount'>, cuenta: CuentaDeEstadia) =>
  stay.status !== 'void' && cuenta.pendingTotal > (stay.unpaidAmount ?? 0);

/** Si hay algo que cobrar por el POS. También en una cerrada sin pagar: el huésped volvió a pagar,
 *  y lo que se dio por perdido baja al grabar la venta. */
export const seCobra = (stay: Pick<HotelStay, 'status'>, cuenta: CuentaDeEstadia) =>
  stay.status !== 'void' && cuenta.pendingTotal > 0;

/** Lo que se le puede hacer ahora a la estadía, según cómo está y el rol: `editar` es `hotel`
 *  editar; `cobrar` le suma el POS; `bajar` es `hotel-void`; `restaurante`, que el módulo está
 *  encendido. La que ya salió solo ofrece algo si quedó por cobrar, y cobrar también si se cerró sin
 *  pagar. Es lo que pide la base en cada RPC. */
export function accionesDeEstadia(
  stay: Pick<HotelStay, 'status' | 'kind' | 'unpaidAmount'>, cuenta: CuentaDeEstadia,
  puede: { editar: boolean; cobrar: boolean; bajar: boolean; restaurante?: boolean },
): Set<AccionDeEstadia> {
  const enCasa = stay.status === 'in_house';
  const debe = quedaPorCobrar(stay, cuenta);
  const rebaja = puede.editar && puede.bajar && enCasa;
  const reglas: Record<AccionDeEstadia, boolean> = {
    cobrar: puede.cobrar && seCobra(stay, cuenta),
    producto: puede.editar && enCasa,
    tiempo: puede.editar && enCasa,
    tarifa: puede.editar && enCasa,
    habitacion: puede.editar && enCasa,
    // Con la venta anulada se puede volver a cobrar a nombre de otro.
    huesped: puede.editar && (enCasa || debe),
    salida: puede.editar && enCasa,
    cargos: puede.editar && enCasa && !!puede.restaurante,
    'quitar-producto': rebaja,
    'quitar-noches': rebaja && stay.kind === 'night' && nochesDeLaCuenta(cuenta) > 1,
    precio: rebaja,
    perdonar: rebaja && extraSinCobrar(cuenta).length > 0,
    'sin-pagar': puede.bajar && debe,
    anular: puede.bajar && (enCasa || debe),
  };
  return new Set((Object.keys(reglas) as AccionDeEstadia[]).filter((a) => reglas[a]));
}

/** Las noches que tiene la cuenta, a cualquier precio. */
export const nochesDeLaCuenta = (cuenta: CuentaDeEstadia) =>
  cuenta.charges.reduce((s, c) => (c.kind === 'lodging' && c.status === 'active' ? s + c.quantity : s), 0);

/** El tiempo extra que todavía se puede perdonar. Uno cobrado y devuelto entero también tiene RD$0
 *  cobrados, pero ya no vale nada: no hay qué perdonar. */
export const extraSinCobrar = (cuenta: CuentaDeEstadia) =>
  cuenta.charges.filter((c) => c.kind === 'extra' && c.status === 'active' && c.billed === 0 && c.value > 0);

/** De un cargo: lo que falta por cobrar, lo que se devolvió y lo que cubre algo pagado de más en
 *  otro cargo (pagó 4 horas y se cambió a noche). Un depósito vale cero en la cuenta aunque esté
 *  cobrado entero: lo devuelto es lo que ya no está cobrado. */
export function restoDeCargo(c: CargoDeEstadia, pendientes: LineaPendiente[]): { falta: number; devuelto: number; cubierto: number } {
  const falta = centavos(pendientes.filter((l) => l.chargeId === c.id).reduce((s, l) => s + l.quantity * l.unitPrice, 0));
  const activo = c.status === 'active';
  return {
    falta,
    devuelto: activo ? centavos(centavos(c.quantity * c.unitPrice) - (c.kind === 'deposit' ? c.billed : c.value)) : 0,
    cubierto: activo ? Math.max(0, centavos(c.value - c.billed - falta)) : 0,
  };
}

/** Se pasó de la gracia y la base no lo suma sola: el interruptor está apagado, o la tarifa no
 *  tiene precio de tiempo extra. `cubre`, las horas o noches que alcanzan hasta ahora; `seAgrega`,
 *  si se pueden agregar (por horas hace falta el precio de la hora extra). */
export function avisoDePasada(
  stay: Pick<HotelStay, 'status' | 'kind' | 'chargesOvertime' | 'extraHourPrice'>, minutos: number,
  ajustes: Pick<HotelSettings, 'graceMinutes'>,
): { cubre: number; seAgrega: boolean } | null {
  if (stay.status !== 'in_house' || minutos <= ajustes.graceMinutes) return null;
  if (stay.chargesOvertime && stay.extraHourPrice != null) return null;
  const porNoche = stay.kind === 'night';
  return { cubre: Math.ceil(minutos / (porNoche ? 1440 : 60)), seAgrega: porNoche || stay.extraHourPrice != null };
}

/** La hora con que se cuenta el tiempo de una estadía en casa: la de la base, porque el reloj de este
 *  equipo puede estar mal. `pasados` son los minutos que la base dijo hace `desde` ms. De la que ya
 *  no está en casa la base no los cuenta: ahí es la de este equipo. */
export function horaDeLaEstadia(
  stay: Pick<HotelStay, 'status' | 'expectedOutAt'>, pasados: number, ahora: Date, desde: number,
): Date {
  if (stay.status !== 'in_house') return ahora;
  const salida = stay.expectedOutAt;
  if (pasados > 0) return new Date(salida.getTime() + pasados * MIN + desde);
  return new Date(Math.min(ahora.getTime(), salida.getTime() + desde));
}

/** Horas extra perdonadas, y de qué salida eran (`for_out_at`). */
export type HorasPerdonadas = { horas: number; salida: Date };

const cargosDeNoches = (cuenta: CuentaDeEstadia) =>
  cuenta.charges.filter((c) => c.kind === 'lodging' && c.status === 'active');

/** Lo que vale cada noche que tiene la cuenta, en orden: los cargos vienen como se crearon. */
export const preciosDeLaCuenta = (cuenta: CuentaDeEstadia): number[] =>
  cargosDeNoches(cuenta).flatMap((c) => Array<number>(c.quantity).fill(c.unitPrice));

// Lo devuelto de un cargo de noches: lo que costó menos lo que vale.
const devueltoDe = (c: CargoDeEstadia) => centavos(centavos(c.quantity * c.unitPrice) - c.value);

/** Cuánto baja la cuenta al quitar `n` noches (`hotel_quitar_noches`): primero se van las que ya se
 *  devolvieron enteras, que no valen nada, y luego las últimas. */
export function valorDeNochesQuitadas(cuenta: CuentaDeEstadia, n: number): number {
  const cargos = cargosDeNoches(cuenta).reverse()
    .map((c) => ({ precio: c.unitPrice, cantidad: c.quantity, devuelto: devueltoDe(c) }));
  let faltan = n;
  let baja = 0;
  for (const soloDevueltas of [true, false]) {
    for (const c of cargos) {
      let quita = Math.min(faltan, c.cantidad);
      if (soloDevueltas) quita = c.precio > 0 ? Math.min(quita, Math.floor(centavos(c.devuelto / c.precio))) : 0;
      if (quita <= 0) continue;
      const costo = centavos(quita * c.precio);
      const devuelto = Math.min(c.devuelto, costo);
      baja = centavos(baja + costo - devuelto);
      c.cantidad -= quita;
      c.devuelto = centavos(c.devuelto - devuelto);
      faltan -= quita;
    }
  }
  return baja;
}

/** Lo que vale la habitación hoy y con todas las noches a `precio` (`hotel_cambiar_precio`): lo
 *  devuelto se ajusta en proporción. */
export function habitacionConPrecio(cuenta: CuentaDeEstadia, precio: number): { antes: number; despues: number } {
  const cargos = cargosDeNoches(cuenta);
  return {
    antes: centavos(cargos.reduce((s, c) => s + c.value, 0)),
    despues: centavos(cargos.reduce((s, c) => {
      const devuelto = c.unitPrice > 0 ? centavos((devueltoDe(c) * precio) / c.unitPrice) : devueltoDe(c);
      return s + centavos(c.quantity * precio) - devuelto;
    }, 0)),
  };
}

/** Cómo quedaría la habitación con otra tarifa, contada desde la entrada (`_hotel_poner_tarifa`
 *  y el reloj). `antes` y `despues` son la habitación y el tiempo extra, sin los productos, en el
 *  precio de la tarifa. `extra`, lo que el reloj vuelve a sumar: las horas ya perdonadas de esa
 *  misma salida, no. */
export function cuentaConTarifa(o: {
  stay: Pick<HotelStay, 'checkedInAt'>;
  cuenta: CuentaDeEstadia;
  tarifa: Pick<HotelRate, 'kind' | 'hours' | 'extraHourPrice' | 'checkoutTime'>;
  /** Lo que vale con esa tarifa cada noche desde `desde` ('YYYY-MM-DD'); por horas, la primera. */
  preciosDesde: (desde: string, noches: number) => number[];
  noches: number | null;
  ajustes: Pick<HotelSettings, 'checkoutTime' | 'nightCutoff' | 'graceMinutes' | 'overtimeHourly' | 'overtimeNightly'>;
  ahora: Date;
  perdonadas: HorasPerdonadas[];
}): { salida: Date; antes: number; despues: number; extra: number; baja: boolean } {
  const { stay, cuenta, tarifa, ajustes, ahora } = o;
  const porNoche = tarifa.kind === 'night';
  const cantidad = porNoche ? o.noches ?? 1 : tarifa.hours ?? 0;
  let salida = salidaPrevista({
    kind: tarifa.kind, entrada: stay.checkedInAt, cantidad,
    horaSalida: tarifa.checkoutTime ?? ajustes.checkoutTime, corte: ajustes.nightCutoff,
  });
  const diaRd = (d: Date) => aLocal(d).toISOString().slice(0, 10);
  // Las noches de la tarifa se cuentan desde la salida hacia atrás; por horas, el día de la entrada.
  const contratadas = o.preciosDesde(
    porNoche ? diaRd(new Date(salida.getTime() - cantidad * DIA)) : diaRd(stay.checkedInAt), porNoche ? cantidad : 1);
  let extra = 0;
  if (porNoche ? ajustes.overtimeNightly : ajustes.overtimeHourly) {
    // Una noche por cada día empezado de atraso: son las que el reloj puede llegar a sumar.
    const dias = porNoche ? Math.max(0, Math.ceil((ahora.getTime() - salida.getTime()) / DIA)) : 0;
    const porVenir = dias ? o.preciosDesde(diaRd(salida), dias) : [];
    const t = tiempoExtra({
      kind: tarifa.kind, salida, ahora, gracia: ajustes.graceMinutes, precioExtra: tarifa.extraHourPrice, preciosNoches: porVenir,
    });
    salida = new Date(salida.getTime() + t.noches * DIA);
    const contadas = o.perdonadas.reduce((s, p) => (p.salida.getTime() === salida.getTime() ? s + p.horas : s), 0);
    extra = centavos(porVenir.slice(0, t.noches).reduce((s, p) => s + p, 0)
      + Math.max(t.horas - contadas, 0) * (tarifa.extraHourPrice ?? 0));
  }
  const antes = centavos(cuenta.charges.reduce((s, c) => (c.kind === 'product' ? s : s + c.value), 0));
  const despues = centavos(contratadas.reduce((s, p) => s + p, 0) + extra);
  return { salida, antes, despues, extra, baja: despues < antes };
}

/** A qué hora saldría con `n` noches u horas más. Las horas van detrás de las extra que el reloj ya contó. */
export function salidaAlAgregar(
  stay: Pick<HotelStay, 'kind' | 'expectedOutAt' | 'chargesOvertime' | 'extraHourPrice'>, n: number, ahora: Date,
  ajustes: Pick<HotelSettings, 'graceMinutes'>,
): Date {
  const salida = stay.expectedOutAt;
  if (stay.kind === 'night') return new Date(salida.getTime() + n * DIA);
  const contadas = stay.chargesOvertime ? tiempoExtra({
    kind: 'hours', salida, ahora, gracia: ajustes.graceMinutes, precioExtra: stay.extraHourPrice, preciosNoches: [],
  }).horas : 0;
  return new Date(salida.getTime() + (contadas + n) * HORA);
}

/** La cantidad escrita de un producto, con los límites de la base; null si no sirve. */
export function cantidadDe(texto: string, conDecimales: boolean): number | null {
  const limpio = texto.trim().replace(',', '.'); // la coma es la del teclado en RD
  if (!(conDecimales ? /^(\d+\.?\d{0,2}|\.\d{1,2})$/ : /^\d+$/).test(limpio)) return null;
  const n = Number(limpio);
  return n > 0 && n <= 9999 ? n : null;
}

/** Lo que un cambio de la estadía mueve, en un texto que se compara: si después de un envío sin
 *  respuesta no es el mismo, el cambio pudo quedar hecho. Lo cobrado no cuenta. `unpaidAmount` es lo
 *  único que mueve cerrar sin pagar una que ya salió. */
export const huellaDeEstadia = (s: HotelStay, cuenta: CuentaDeEstadia): string => JSON.stringify([
  s.status, s.roomId, s.rateId, s.unitPrice, s.expectedOutAt.getTime(), s.unpaidAmount ?? null,
  cuenta.charges.map((c) => [c.id, c.quantity, c.unitPrice, c.status]),
]);

const cuantas = (n: number, una: string, varias: string) => `${n} ${n === 1 ? una : varias}`;
export const enNoches = (n: number) => cuantas(n, 'noche', 'noches');
export const enHoras = (n: number) => cuantas(n, 'hora', 'horas');

const DATOS_DEL_HUESPED: [string, string][] = [
  ['guest_name', 'Nombre'], ['guest_doc_type', 'Tipo de documento'], ['guest_doc', 'Documento'],
  ['guest_nationality', 'Nacionalidad'], ['guest_phone', 'Teléfono'], ['guest_plate', 'Placa'],
  ['companions', 'Acompañantes'], ['customer_id', 'A nombre de quién se factura'], ['notes', 'Notas'],
];
export const DOCUMENTO: Record<string, string> = { cedula: 'Cédula', passport: 'Pasaporte', other: 'Otro' };

function cambiosDelHuesped(antes: Record<string, any>): string[] {
  return DATOS_DEL_HUESPED.filter(([k]) => k in antes).map(([k, nombre]) => {
    if (k === 'customer_id') return nombre; // es un id: no le dice nada a nadie
    const v = antes[k];
    const texto = k === 'companions' ? (v ?? []).map((c: any) => (c.doc ? `${c.name} (${c.doc})` : c.name)).join(', ')
      : k === 'guest_doc_type' ? DOCUMENTO[v] ?? v : v;
    return `${nombre}: antes ${texto ? `«${texto}»` : 'vacío'}`;
  });
}

/** Un renglón de `hotel_log` en palabras. `dinero` le da formato a un monto. Con `conHuesped` en
 *  false no dice qué datos del huésped cambiaron. El motivo, quién y la cuenta los pone la pantalla. */
export function renglonDeBitacora(
  e: Pick<HotelLogEntry, 'action' | 'details' | 'amountBefore' | 'amountAfter'>, dinero: (n: number) => string, conHuesped: boolean,
): { titulo: string; detalles: string[] } {
  const d = e.details;
  // `precios` llega solo cuando las noches no valían lo mismo; `precio` es entonces el de la primera.
  const varios = (precios: number[]) => `varios precios (${dinero(Math.min(...precios))} a ${dinero(Math.max(...precios))})`;
  const elPrecio = (precio: number, precios?: number[]) => (precios ? varios(precios) : dinero(precio));
  const conTarifa = (nombre: string, precio: number, precios?: number[], noches?: number, extra?: number) =>
    `${nombre} a ${elPrecio(precio, precios)}${noches ? `, ${enNoches(noches)}` : ''}${extra ? `, con ${enHoras(extra)} extra` : ''}`;
  const tarifas = d.to_rate != null
    ? [`${conTarifa(d.from_rate, d.from_price, d.from_prices, d.from_nights, d.from_extra_hours)} → ${conTarifa(d.to_rate, d.to_price, d.to_prices, d.to_nights)}`]
    : [];
  switch (e.action) {
    case 'add_nights': return { titulo: `Agregó ${enNoches(d.nights)}`, detalles: [] };
    case 'add_hours': return { titulo: `Agregó ${enHoras(d.hours)}`, detalles: [] };
    case 'remove_nights': return { titulo: `Quitó ${enNoches(d.nights)}`, detalles: [`Tenía ${enNoches(d.from_nights)}`] };
    case 'change_rate': return { titulo: 'Cambió la tarifa', detalles: tarifas };
    case 'change_room': return { titulo: 'Cambió de habitación', detalles: [`${d.from_room} → ${d.to_room}`, ...tarifas] };
    case 'change_price': return { titulo: 'Cambió el precio', detalles: [`${elPrecio(d.from_price, d.from_prices)} → ${dinero(d.to_price)}`] };
    case 'remove_charge': return { titulo: `Quitó ${d.quantity} × ${d.name}`, detalles: [`A ${dinero(d.unit_price)} cada uno`] };
    case 'waive_extra': return { titulo: 'Perdonó el tiempo extra', detalles: [enHoras(d.hours)] };
    case 'late_no_charge': return { titulo: 'Dio salida tarde sin cobrar', detalles: [`Se pasó ${tiempoPasado(d.minutes)}`] };
    case 'closed_unpaid': return { titulo: 'Cerró sin pagar', detalles: [`Faltaron ${dinero(centavos(e.amountBefore - e.amountAfter))}`] };
    case 'void_stay': return { titulo: 'Anuló la estadía', detalles: [] };
    case 'edit_guest': return { titulo: 'Cambió los datos del huésped', detalles: conHuesped ? cambiosDelHuesped(d.from ?? {}) : [] };
    default:
      // Una acción de otra entrega que este navegador, con código viejo, todavía no conoce.
      e.action satisfies never;
      return { titulo: 'Hizo otro cambio en la estadía', detalles: [] };
  }
}

// ── Impuestos que se suman al precio ─────────────────────────────────────────

/** El 10 % de ley de la habitación según el ajuste de la sucursal, como lo dice una línea. */
export const propinaDeHotel = (s: Pick<HotelSettings, 'tipMode'>): PropinaDeLinea =>
  (s.tipMode === 'none' ? 'no' : s.tipMode);

/** « + ITBIS», « + 10 %», los dos o nada: lo que el POS le suma a un precio. Sin saber cómo son los
 *  precios de la sucursal (`itbisIncluido` undefined), no se dice nada. */
export const masImpuestos = (itbisIncluido: boolean | undefined, gravado: boolean | undefined, propina: PropinaDeLinea) => (
  itbisIncluido === undefined ? ''
    : `${!itbisIncluido && gravado ? ' + ITBIS' : ''}${propina === 'aparte' ? ' + 10 %' : ''}`);

/** Lo de `masImpuestos`, para decirlo dentro de una frase. */
export const loQueSeSuma = (mas: string) => [
  mas.includes('ITBIS') && 'el ITBIS', mas.includes('10 %') && 'el 10 % de ley',
].filter(Boolean).join(' y ');

/** La nota del depósito: con los dos, «se le suman». */
export const alCobrarSeSuma = (mas: string) =>
  `Al cobrarlo se le ${mas.includes('ITBIS') && mas.includes('10 %') ? 'suman' : 'suma'} ${loQueSeSuma(mas)}.`;

/** «antes del ITBIS y del 10 % de ley»: «de» + «el» = «del», en cada uno. */
export const antesDe = (mas: string) => `antes d${loQueSeSuma(mas).replace(' y el ', ' y del ')}`;

/** Detrás de «sin»: el ITBIS solo va sin artículo («sin ITBIS»). */
export const sinQue = (mas: string) => (mas.includes('10 %') ? loQueSeSuma(mas) : 'ITBIS');

/** Lo que una venta les cobró a sus líneas de habitación: ITBIS, y el 10 % sumado aparte. null si
 *  a unas sí y a otras no. */
export function impuestosDeLasLineas(
  lineas: { itbis?: boolean | null; propina?: string | null }[], itbisDeLaVenta: number,
): { conItbis: boolean | null; propinaAparte: boolean | null } {
  const enCuantas = (n: number) => (n === lineas.length ? true : n === 0 ? false : null);
  return {
    conItbis: enCuantas(itbisDeLaVenta > 0 ? lineas.filter((l) => l.itbis).length : 0),
    propinaAparte: enCuantas(lineas.filter((l) => l.propina === 'aparte').length),
  };
}

/** La línea con que se calcula lo «pagado de más», con los impuestos de las ventas de habitación de
 *  la estadía, y lo que se dice aparte (`falta`): lo que unas cobraron y otras no, no se sabe de
 *  cuál sale. */
export function lineaDePagadoDeMas(
  monto: number, ventas: ReturnType<typeof impuestosDeLasLineas>[], itbisIncluido: boolean,
): { linea: LineaDelCarrito; falta: string } {
  const todas = (k: 'conItbis' | 'propinaAparte') =>
    (ventas.every((v) => v[k] === false) ? false : ventas.every((v) => v[k] === true) ? true : null);
  const itbis = todas('conItbis');
  const propina = todas('propinaAparte');
  // Con el ITBIS incluido el monto ya lo trae; el 10 % va sobre el precio sin él.
  const faltaItbis = !itbisIncluido && itbis === null;
  const faltaPropina = propina === null || (propina && itbisIncluido && itbis === null);
  const falta = [faltaItbis && 'su ITBIS', faltaPropina && 'su 10 %'].filter(Boolean).join(' y ');
  return {
    linea: { bruto: monto, itbis: itbis === true, ...(propina && !faltaPropina ? { propina: 'aparte' as const } : {}) },
    falta: falta && ` más ${falta}`,
  };
}

// ── Reporte de anulaciones ───────────────────────────────────────────────────

/** Un renglón de `hotel_log` para sumar. Los campos de la estadía son opcionales: con ellos, lo
 *  «sin pagar» es lo que sigue perdido hoy (`unpaidNow` = `hotel_stays.unpaid_amount`; null =
 *  ya se cobró todo) y se cuenta una sola vez por estadía; sin ellos, lo que dice cada renglón. */
export interface FilaDeAnulacion {
  action: string; isReduction: boolean; before: number; after: number;
  stayId?: string; stayStatus?: string; unpaidNow?: number | null;
  /** La estadía debe hoy más de lo que dice `unpaidNow`: después del último cierre o pago se le
   *  anuló una venta y no se ha vuelto a cobrar. Es estar en `hotel_saldos` habiendo salido. */
  debeMas?: boolean;
}

/** Lo que se perdió de verdad según la estadía: 0 si se anuló o se cobró; si no, lo que falta hoy,
 *  sin pasar de lo que se dio por perdido en los renglones. */
const perdidoHoy = (registrado: number, f: { stayStatus?: string; unpaidNow?: number | null }) =>
  f.stayStatus === 'void' ? 0 : Math.min(registrado, Math.max(0, f.unpaidNow ?? 0));

export function resumenAnulaciones(filas: FilaDeAnulacion[]):
  { anuladas: number; rebajado: number; sinPagar: number; tardeSinCobrar: number } {
  let anuladas = 0, rebajado = 0, sinPagar = 0, tardeSinCobrar = 0;
  const porEstadia = new Map<string, { registrado: number; f: FilaDeAnulacion }>();
  for (const f of filas) {
    if (f.action === 'void_stay') anuladas++;
    else if (f.action === 'late_no_charge') tardeSinCobrar++;
    else if (f.action === 'closed_unpaid') {
      const perdido = f.before - f.after;
      if (f.stayId == null || f.unpaidNow === undefined) sinPagar += perdido;
      else {
        const antes = porEstadia.get(f.stayId);
        porEstadia.set(f.stayId, { registrado: (antes?.registrado ?? 0) + perdido, f: antes?.f ?? f });
      }
    } else if (f.isReduction) rebajado += f.before - f.after;
  }
  for (const { registrado, f } of porEstadia.values()) sinPagar += perdidoHoy(registrado, f);
  return { anuladas, rebajado: centavos(rebajado), sinPagar: centavos(sinPagar), tardeSinCobrar };
}

/** Cuánto valían las estadías que se anularon (la cuenta que tenían al anularlas). */
export const valorAnulado = (filas: FilaDeAnulacion[]): number =>
  centavos(filas.filter((f) => f.action === 'void_stay').reduce((s, f) => s + f.before, 0));

/** Lo que dice la estadía sobre sus cierres sin pagar: la nota de cada renglón y si hay que
 *  mirarla porque debe más de lo que dice (se le anuló una venta y no se ha vuelto a cobrar). */
function notaDeEstadia(grupo: FilaDeAnulacion[], dinero: (n: number) => string): { texto?: string; revisar: boolean } {
  const { stayStatus, unpaidNow } = grupo[0];
  const registrado = centavos(grupo.reduce((s, f) => s + f.before - f.after, 0));
  // Cobrada otra vez, deja de estar: el aviso se apaga solo.
  const anulada = grupo.some((f) => f.debeMas);
  const mira = 'Mira la estadía: puede estar por cobrar';
  if (stayStatus === 'void') return { texto: 'La estadía se anuló después.', revisar: false };
  if (unpaidNow == null || unpaidNow <= 0) {
    return anulada
      ? { texto: `Se cobró después, pero se anuló una venta de esta estadía. ${mira}.`, revisar: true }
      : { texto: 'Se cobró después.', revisar: false };
  }
  // Con una venta anulada, lo que falta es más que esto: lo que ella cobró no está en `unpaidNow`.
  const falta = dinero(Math.min(registrado, unpaidNow));
  const despues = `Después se anuló una venta de esta estadía. ${mira} más.`;
  // Cada cierre anota solo lo que se sumó, así que el total de la estadía es lo que ella dice.
  if (grupo.length > 1) {
    return { texto: `Se cerró sin pagar ${grupo.length} veces. Hoy faltan ${falta} en total.${anulada ? ` ${despues}` : ''}`, revisar: anulada };
  }
  if (unpaidNow < registrado) {
    return { texto: `Se cobró una parte después${anulada ? ', pero se anuló una venta de esta estadía' : ''}: hoy faltan ${falta}.${anulada ? ` ${mira} más.` : ''}`, revisar: anulada };
  }
  return anulada ? { texto: despues, revisar: true } : { revisar: false };
}

const porEstadia = (filas: (FilaDeAnulacion & { id: string })[]) => {
  const grupos = new Map<string, (FilaDeAnulacion & { id: string })[]>();
  for (const f of filas) {
    if (f.action !== 'closed_unpaid' || f.stayId == null || f.unpaidNow === undefined) continue;
    grupos.set(f.stayId, [...(grupos.get(f.stayId) ?? []), f]);
  }
  return grupos;
};

/** Qué decirle a cada cierre sin pagar (por id de renglón) cuando la estadía ya dice otra cosa:
 *  se cobró, se anuló (ella o una venta suya) o se cerró varias veces. El renglón no cambia;
 *  esto solo lo aclara. */
export function notasDeCierres(filas: (FilaDeAnulacion & { id: string })[], dinero: (n: number) => string): Map<string, string> {
  const notas = new Map<string, string>();
  for (const grupo of porEstadia(filas).values()) {
    const { texto } = notaDeEstadia(grupo, dinero);
    if (texto) for (const f of grupo) notas.set(f.id, texto);
  }
  return notas;
}

/** Las estadías cerradas sin pagar que deben hoy más de lo que dicen: se les anuló una venta y no
 *  se han vuelto a cobrar. */
export function estadiasPorRevisar(filas: (FilaDeAnulacion & { id: string })[], dinero: (n: number) => string): Set<string> {
  const r = new Set<string>();
  for (const [id, grupo] of porEstadia(filas)) if (notaDeEstadia(grupo, dinero).revisar) r.add(id);
  return r;
}

// ── El cobro ─────────────────────────────────────────────────────────────────

/** Lo que se marca para cobrar aparte y se le manda a la base: el cargo, o el pedido entero. */
export const idDeCobro = (l: LineaPendiente): string => (l.orderId ?? l.chargeId)!;

/** Las líneas del carrito para cobrar la cuenta o un depósito; `productos` trae los artículos por id.
 *  La habitación, el tiempo extra y el depósito van con su nombre y su precio, fijos: el `customPrice` va
 *  aunque sea igual, para que el descuento del cliente no los toque. Un producto va como en el
 *  POS, con `customPrice` solo si en la cuenta entró a otro precio. Un plato va como en el cobro del
 *  Restaurante (`restaurantItemId`), y sin tope de existencias: la falta no tranca la salida. */
export function lineasDelCobro(pendientes: LineaPendiente[], productos: Map<string, Product>): CartItem[] {
  return pendientes.map(({ chargeId, itemId, kind, productId, name, quantity, unitPrice, propina }) => {
    const articulo = productos.get(productId)!;
    const conPropina = propina ? { propina } : {};
    if (kind === 'dish') {
      return {
        cartItemId: `item-${itemId}`, quantity, restaurantItemId: itemId!, sinTope: true, ...conPropina,
        // El nombre del plato lleva las opciones elegidas.
        product: { ...articulo, name }, ...(unitPrice !== articulo.price ? { customPrice: unitPrice } : {}),
      };
    }
    const linea = { cartItemId: `item-${chargeId}`, quantity, hotelChargeId: chargeId!, ...conPropina };
    if (kind !== 'product') {
      return { ...linea, product: { ...articulo, name, price: unitPrice }, customPrice: unitPrice, precioFijo: true };
    }
    return { ...linea, product: articulo, ...(unitPrice !== articulo.price ? { customPrice: unitPrice } : {}) };
  });
}

// ── Los pedidos del Restaurante ──────────────────────────────────────────────

export type EstadoDePedido = 'por-cobrar' | 'pagado' | 'anulado' | 'devuelto' | 'sin-costo';

/** Lo que vale un pedido de la cuenta (sus platos vigentes, antes de impuestos), lo que la base
 *  dice que le falta y cómo está. Con todo anulado, en uno pagado es que se devolvió. */
export function resumenDePedido(
  pedido: PedidoDeLaCuenta, pendientes: LineaPendiente[],
): { valor: number; falta: number; estado: EstadoDePedido } {
  const suma = (lineas: { quantity: number; unitPrice: number }[]) =>
    centavos(lineas.reduce((s, l) => s + centavos(l.quantity * l.unitPrice), 0));
  const vigentes = pedido.items.filter((i) => !i.void);
  const valor = suma(vigentes);
  const falta = suma(pendientes.filter((l) => l.orderId === pedido.id));
  const estado: EstadoDePedido = falta > 0 ? 'por-cobrar'
    : pedido.items.length > 0 && vigentes.length === 0 ? (pedido.status === 'paid' ? 'devuelto' : 'anulado')
      : pedido.status === 'paid' || valor > 0 ? 'pagado' : 'sin-costo';
  return { valor, falta, estado };
}

const MESES_ENTEROS = [
  'enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre',
];

/** «23 de diciembre, 8:15 p. m.», en la hora de RD; sin fecha, nada. */
export function momentoDelPedido(at: string | null): string {
  if (!at) return '';
  const l = aLocal(new Date(at));
  return `${l.getUTCDate()} de ${MESES_ENTEROS[l.getUTCMonth()]}, ${hora12(`${l.getUTCHours()}:${l.getUTCMinutes()}`)}`;
}

/** Los pedidos de servicio al cuarto que siguen abiertos: no suman ni frenan la salida. */
export function avisoDePedidosAbiertos(pedidos: { number: number }[]): string | null {
  if (pedidos.length === 0) return null;
  const numeros = pedidos.map((p) => `#${p.number}`);
  const cuales = numeros.length === 1 ? `abierto el pedido ${numeros[0]}`
    : `abiertos los pedidos ${numeros.slice(0, -1).join(', ')} y ${numeros[numeros.length - 1]}`;
  return `El Restaurante tiene ${cuales} para esta habitación.`;
}

/** Dónde se corrige un 10 % «incluido» con precios sin ITBIS: el de un plato, en el Restaurante; el
 *  de la habitación, en Hotel. Sin ninguna línea que lo diga, es el del pedido que se cobra. */
export function dondeSeCorrigeElDiez(lineas: { propina?: PropinaDeLinea; restaurantItemId?: string }[]): string {
  const incluidas = lineas.filter((l) => l.propina === 'incluida');
  const deHotel = incluidas.some((l) => !l.restaurantItemId);
  if (!deHotel) return 'Configuración del restaurante';
  return incluidas.some((l) => l.restaurantItemId)
    ? 'Configuración de Hotel y en Configuración del restaurante' : 'Configuración de Hotel';
}
