// Reglas puras de las reservas del Hotel: horas de llegada y salida, choques entre apartados,
// estado de la reserva, calendario, precios por fecha, depósito, mensaje de confirmación, las filas de
// la base y el registro de huéspedes. Sin React ni Supabase, y solo `import type` (Node la carga en las
// pruebas). La base aplica las mismas horas: no las cambies sueltas.
import type {
  Apartado, DepositoDeReserva, HotelBlock, HotelRate, HotelRateKind, HotelRatePrice, HotelReservation, HotelRoom,
  HotelSettings, HotelStay,
} from './types';

const MIN = 60_000;
const HORA = 60 * MIN;
const DIA = 24 * HORA;
// Hora de RD: UTC−4 fijo. Se trabaja con «reloj local» = UTC − 4 h, como en hotel.ts.
const OFFSET = 4 * HORA;

const aLocal = (d: Date) => new Date(d.getTime() - OFFSET);
const alMinuto = (d: Date) => Math.floor(d.getTime() / MIN) * MIN;
/** El día de calendario en RD, 'YYYY-MM-DD'. */
export const diaDe = (d: Date) => aLocal(d).toISOString().slice(0, 10);
/** La hora en RD, 'HH:MM'. */
export const hhmmDe = (d: Date) => aLocal(d).toISOString().slice(11, 16);
/** El instante de las `hhmm` del día `dia` en RD. */
const instante = (dia: string, hhmm: string) => new Date(`${dia}T${hhmm}:00-04:00`);
export const sumarDias = (dia: string, n: number) => new Date(Date.parse(dia) + n * DIA).toISOString().slice(0, 10);

/** El día de la «noche» a la que pertenece `d`: antes de `corte` todavía es la del día anterior. */
function diaBase(d: Date, corte: string): string {
  const hhmm = aLocal(d).toISOString().slice(11, 16);
  return hhmm < corte ? sumarDias(diaDe(d), -1) : diaDe(d);
}

/** Cuándo llega y cuándo sale una reserva. Por noche usa las horas de entrada y de salida; por
 *  horas, la `hora` de llegada. */
export function llegadaYSalida(o: {
  kind: HotelRateKind; dia: string; hora?: string; noches: number; horas: number;
  horaEntrada: string; horaSalida: string;
}): { llega: Date; sale: Date } {
  if (o.kind === 'hours') {
    const llega = instante(o.dia, o.hora ?? o.horaEntrada);
    return { llega, sale: new Date(llega.getTime() + o.horas * HORA) };
  }
  return { llega: instante(o.dia, o.horaEntrada), sale: instante(sumarDias(o.dia, o.noches), o.horaSalida) };
}

/** Un bloqueo «del 18 al 20» no choca con quien sale el 18 ni con quien llega el 21. */
export const apartadoDeBloqueo = (o: { desde: string; hasta: string; horaSalida: string }): { desde: Date; hasta: Date } => ({
  desde: instante(o.desde, o.horaSalida),
  hasta: instante(sumarDias(o.hasta, 1), o.horaSalida),
});

/** Lo que tiene tomadas las habitaciones, con las mismas horas que los apartados de la base (la
 *  app no puede leer esa tabla). `horaSalida` es la de la sucursal. */
export function apartadosDe(o: {
  reservas: HotelReservation[]; stays: HotelStay[]; bloqueos: HotelBlock[]; horaSalida: string;
}): Apartado[] {
  return [
    ...o.reservas.flatMap((r): Apartado[] => (r.status === 'confirmed' && r.roomId
      ? [{ desde: r.arrivesAt, hasta: r.departsAt, tipo: 'reserva', id: r.id, roomId: r.roomId }] : [])),
    ...o.stays.filter((s) => s.status === 'in_house')
      .map((s): Apartado => ({ desde: s.checkedInAt, hasta: s.expectedOutAt, tipo: 'estadia', id: s.id, roomId: s.roomId })),
    ...o.bloqueos.filter((b) => !b.removedAt)
      .map((b): Apartado => ({
        ...apartadoDeBloqueo({ desde: b.startsOn, hasta: b.endsOn, horaSalida: o.horaSalida }),
        tipo: 'bloqueo', id: b.id, roomId: b.roomId,
      })),
  ];
}

// Las filas viven aquí, y no en mappers.ts, para que Node las pruebe; mappers.ts las vuelve a exportar.
const hora = (v: string) => v.slice(0, 5); // la base la da 'HH:MM:SS'
const opcional = (v: any) => (v == null ? undefined : v);

export const rowToHotelSettings = (r: any): HotelSettings => ({
  branchId: r.branch_id,
  rentsNightly: !!r.rents_nightly,
  rentsHourly: !!r.rents_hourly,
  checkinTime: hora(r.checkin_time ?? '15:00'),
  checkoutTime: hora(r.checkout_time),
  nightCutoff: hora(r.night_cutoff),
  chargeNightly: r.charge_nightly,
  chargeHourly: r.charge_hourly,
  overtimeHourly: !!r.overtime_hourly,
  overtimeNightly: !!r.overtime_nightly,
  graceMinutes: Number(r.grace_minutes),
  warnMinutes: Number(r.warn_minutes),
  guestRequiredNightly: !!r.guest_required_nightly,
  guestRequiredHourly: !!r.guest_required_hourly,
  housekeeping: !!r.housekeeping,
  depositMode: r.deposit_mode ?? 'none',
  depositPercent: r.deposit_percent != null ? Number(r.deposit_percent) : null,
  tipMode: r.tip_mode ?? 'none',
  linkEnabled: !!r.link_enabled,
  linkCode: r.link_code ?? null,
});
export const hotelSettingsToRow = (s: HotelSettings) => ({
  branch_id: s.branchId,
  rents_nightly: s.rentsNightly,
  rents_hourly: s.rentsHourly,
  checkin_time: s.checkinTime,
  checkout_time: s.checkoutTime,
  night_cutoff: s.nightCutoff,
  charge_nightly: s.chargeNightly,
  charge_hourly: s.chargeHourly,
  overtime_hourly: s.overtimeHourly,
  overtime_nightly: s.overtimeNightly,
  grace_minutes: s.graceMinutes,
  warn_minutes: s.warnMinutes,
  guest_required_nightly: s.guestRequiredNightly,
  guest_required_hourly: s.guestRequiredHourly,
  housekeeping: s.housekeeping,
  deposit_mode: s.depositMode,
  deposit_percent: s.depositMode === 'percent' ? s.depositPercent : null,
  tip_mode: s.tipMode,
});
/** Encender o apagar el enlace. Solo eso: los demás ajustes los guarda `hotelSettingsToRow`, que no lleva el enlace. */
export const enlaceToRow = (branchId: string, encendido: boolean) => ({ branch_id: branchId, link_enabled: encendido });

export const rowToHotelStay = (r: any): HotelStay => ({
  id: r.id, branchId: r.branch_id, number: Number(r.number), roomId: r.room_id,
  rateId: r.rate_id, rateName: r.rate_name, kind: r.kind,
  unitPrice: Number(r.unit_price),
  priceFixed: !!r.price_fixed,
  extraHourPrice: r.extra_hour_price != null ? Number(r.extra_hour_price) : null,
  chargesOvertime: !!r.charges_overtime,
  status: r.status,
  checkedInAt: new Date(r.checked_in_at),
  expectedOutAt: new Date(r.expected_out_at),
  checkedOutAt: r.checked_out_at ? new Date(r.checked_out_at) : undefined,
  guest: {
    name: opcional(r.guest_name), docType: opcional(r.guest_doc_type), doc: opcional(r.guest_doc),
    nationality: opcional(r.guest_nationality), phone: opcional(r.guest_phone), plate: opcional(r.guest_plate),
    companions: r.companions ?? [],
  },
  customerId: r.customer_id ?? null,
  notes: opcional(r.notes),
  unpaidAmount: r.unpaid_amount != null ? Number(r.unpaid_amount) : null,
  closedReason: opcional(r.closed_reason),
  acceptsCharges: r.accepts_charges !== false,
});

/** Una fila de `hotel_rate_prices`. */
export const rowToHotelRatePrice = (r: any): HotelRatePrice => ({
  id: r.id, rateId: r.rate_id,
  weekdays: r.weekdays ? r.weekdays.map(Number) : null,
  startsOn: r.starts_on ?? null, endsOn: r.ends_on ?? null,
  price: Number(r.price),
  label: opcional(r.label),
});

/** Una fila de `hotel_reservations`. */
export const rowToHotelReservation = (r: any): HotelReservation => ({
  id: r.id, number: Number(r.number), roomId: r.room_id ?? null, rateId: r.rate_id, rateName: r.rate_name, kind: r.kind,
  nights: r.nights != null ? Number(r.nights) : null,
  hours: r.hours != null ? Number(r.hours) : null,
  arrivesAt: new Date(r.arrives_at),
  departsAt: new Date(r.departs_at),
  unitPrice: Number(r.unit_price),
  guestName: r.guest_name,
  guestPhone: r.guest_phone ?? undefined,
  people: r.people != null ? Number(r.people) : null,
  customerId: r.customer_id ?? null,
  notes: r.notes ?? undefined,
  status: r.status,
  stayId: r.stay_id ?? null,
  nightPrices: r.night_prices ? r.night_prices.map(Number) : null,
  depositAmount: r.deposit_amount != null ? Number(r.deposit_amount) : null,
  closedReason: r.closed_reason ?? undefined,
  closedAt: r.closed_at ? new Date(r.closed_at) : undefined,
  fromLink: r.link_device != null,
  createdAt: new Date(r.created_at),
});

// ── Precios por fecha y depósito ─────────────────────────────────────────────

/** Lo que vale la noche (o las horas) que empieza el día `dia`: una regla entre fechas manda sobre
 *  una de día de la semana, y esta sobre el precio base. La base no deja que dos de una clase se
 *  pisen. */
export function precioDelDia(o: { base: number; reglas: HotelRatePrice[]; dia: string }): number {
  const { base, reglas, dia } = o;
  // Un 'YYYY-MM-DD' solo se lee como medianoche UTC: no depende de la zona de la máquina.
  const semana = new Date(dia).getUTCDay();
  const regla = reglas.find((x) => x.startsOn != null && x.endsOn != null && x.startsOn <= dia && dia <= x.endsOn)
    ?? reglas.find((x) => x.weekdays?.includes(semana));
  return regla ? regla.price : base;
}

/** El precio de cada noche desde `desde`. */
export const preciosDeNoches = (o: { base: number; reglas: HotelRatePrice[]; desde: string; noches: number }): number[] =>
  diasDelCalendario(o.desde, o.noches).map((dia) => precioDelDia({ base: o.base, reglas: o.reglas, dia }));

/** Las noches seguidas del mismo precio, juntas. */
export function tramos(precios: number[], desde: string): { desde: string; noches: number; precio: number }[] {
  const juntos: { desde: string; noches: number; precio: number }[] = [];
  precios.forEach((precio, i) => {
    const ultimo = juntos[juntos.length - 1];
    if (ultimo?.precio === precio) ultimo.noches += 1;
    else juntos.push({ desde: sumarDias(desde, i), noches: 1, precio });
  });
  return juntos;
}

// Lo que enseñan las pantallas. Cada noche puede tener su precio: el total es la suma, como en la base.

/** El precio de una tarifa el día `dia`, con sus reglas (`reglas` puede traer las de otras). */
export const precioDeTarifa = (tarifa: Pick<HotelRate, 'id' | 'price'>, reglas: HotelRatePrice[], dia: string): number =>
  precioDelDia({ base: tarifa.price, reglas: reglas.filter((x) => x.rateId === tarifa.id), dia });

/** Los precios de las noches seguidas que empiezan el día `desde`. */
export type Noches = { desde: string; precios: number[] };

/** Lo que pagaría quien entra o reserva ahora, como `_hotel_poner_tarifa` y `_hotel_guardar_reserva`:
 *  las noches se cuentan desde la salida hacia atrás; por horas es un solo precio, el del día de
 *  calendario en que llega. */
export function preciosDeEstadia(o: {
  tarifa: Pick<HotelRate, 'id' | 'kind' | 'price'>; reglas: HotelRatePrice[]; llega: Date; sale: Date; noches: number;
}): Noches {
  const porNoche = o.tarifa.kind === 'night';
  const desde = porNoche ? sumarDias(diaDe(o.sale), -o.noches) : diaDe(o.llega);
  return {
    desde,
    precios: diasDelCalendario(desde, porNoche ? o.noches : 1).map((dia) => precioDeTarifa(o.tarifa, o.reglas, dia)),
  };
}

/** Los precios congelados de una reserva; sin los de cada noche, todas al suyo. */
export function preciosDeReserva(
  r: Pick<HotelReservation, 'kind' | 'nights' | 'arrivesAt' | 'unitPrice' | 'nightPrices'>,
): Noches {
  return {
    desde: diaDe(r.arrivesAt),
    precios: r.kind === 'night' ? r.nightPrices ?? Array<number>(r.nights ?? 1).fill(r.unitPrice) : [r.unitPrice],
  };
}

/** Lo que se cambia en el diálogo de una reserva. `mismasFechas`: el día, la hora y las noches son
 *  los suyos, según la forma que ella tiene y no la de la tarifa escogida; entonces su tarifa enseña
 *  el precio congelado. `cambia`: es otro trato y toma los precios de hoy. Sin `r`, es nueva. */
export function cambioDeReserva(
  r: Pick<HotelReservation, 'kind' | 'rateId' | 'arrivesAt' | 'nights'> | undefined,
  o: {
    /** La tarifa escogida y su forma; sin ninguna, '' y undefined. */
    tarifaId: string; kind: HotelRateKind | undefined;
    dia: string; hora: string; noches: number | null;
  },
): { mismasFechas: boolean; cambia: boolean } {
  const mismasFechas = !!r && o.dia === diaDe(r.arrivesAt)
    && (r.kind === 'night' ? o.noches === r.nights : o.hora === hhmmDe(r.arrivesAt));
  return { mismasFechas, cambia: !r || o.tarifaId !== r.rateId || o.kind !== r.kind || !mismasFechas };
}

/** Las que se cobran al dar entrada: las últimas `noches` (`hotel_entrada_de_reserva`). */
export function preciosQueQuedan(r: Parameters<typeof preciosDeReserva>[0], noches: number): Noches {
  const todas = preciosDeReserva(r);
  if (r.kind !== 'night') return todas;
  const precios = todas.precios.slice(-noches);
  return { desde: sumarDias(todas.desde, todas.precios.length - precios.length), precios };
}

/** Sumados en centavos enteros. */
export const sumaDePrecios = (precios: number[]): number => precios.reduce((s, p) => s + Math.round(p * 100), 0) / 100;

/** El precio de todas si cuestan igual; si no, null. */
export const precioUnico = (precios: number[]): number | null =>
  (precios.length > 0 && precios.every((p) => p === precios[0]) ? precios[0] : null);

export const mismosPrecios = (a: number[], b: number[]): boolean => a.length === b.length && a.every((p, i) => p === b[i]);

const DIAS_CORTOS = ['dom', 'lun', 'mar', 'mié', 'jue', 'vie', 'sáb'];
const diaDeSemana = (dia: string) => DIAS_CORTOS[new Date(dia).getUTCDay()];

/** «vie RD$1,800.00», «sáb RD$2,500.00». De 8 noches en adelante el día lleva su número, y desde 10
 *  las seguidas del mismo precio van juntas, para que no crezca sin fin. */
export function partesDeNoches(precios: number[], desde: string, dinero: (n: number) => string): string[] {
  if (precios.length >= 10) {
    return tramos(precios, desde).map((t) =>
      `${diaDeSemana(t.desde)} ${fechaDelDia(t.desde)}: ${t.noches > 1 ? `${t.noches} noches a ` : ''}${dinero(t.precio)}`);
  }
  return precios.map((p, i) => {
    const dia = sumarDias(desde, i);
    return `${diaDeSemana(dia)}${precios.length > 7 ? ` ${Number(dia.slice(8, 10))}` : ''} ${dinero(p)}`;
  });
}

const DIAS_LARGOS = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'];
// La semana como se lee: de lunes a domingo.
const desdeLunes = (d: number) => (d + 6) % 7;

/** «Sábado: RD$2,500.00», «24 al 26 de dic. (Navidad): RD$3,000.00». El año sale si no es el de `hoy`. */
export function textoDeRegla(
  r: Pick<HotelRatePrice, 'weekdays' | 'startsOn' | 'endsOn' | 'price' | 'label'>, dinero: (n: number) => string, hoy: string,
): string {
  let cuales: string;
  if (r.weekdays) {
    const dias = [...r.weekdays].sort((a, b) => desdeLunes(a) - desdeLunes(b)).map((d) => DIAS_LARGOS[d]);
    cuales = dias.length > 1 ? `${dias.slice(0, -1).join(', ')} y ${dias[dias.length - 1]}` : dias[0];
  } else {
    const anio = r.endsOn!.slice(0, 4);
    cuales = `${fechas(r.startsOn!, r.endsOn!).replace(/^(del|el) /, '')}${anio === hoy.slice(0, 4) ? '' : ` de ${anio}`}`;
  }
  return `${cuales[0].toUpperCase()}${cuales.slice(1)}${r.label ? ` (${r.label})` : ''}: ${dinero(r.price)}`;
}

/** Entre fechas que ya terminaron. Las de días de la semana no terminan. */
export const reglaPasada = (r: Pick<HotelRatePrice, 'endsOn'>, hoy: string): boolean => r.endsOn != null && r.endsOn < hoy;

/** Primero las de días de la semana, luego las de fechas por su comienzo, y las pasadas al final. */
export function reglasEnOrden<T extends Pick<HotelRatePrice, 'weekdays' | 'startsOn' | 'endsOn'>>(reglas: T[], hoy: string): T[] {
  const lugar = (r: T) => (reglaPasada(r, hoy) ? 2 : r.weekdays ? 0 : 1);
  const clave = (r: T) => r.startsOn ?? String(Math.min(...(r.weekdays ?? []).map(desdeLunes)));
  return [...reglas].sort((a, b) => lugar(a) - lugar(b) || clave(a).localeCompare(clave(b)));
}

/** El depósito que pide la sucursal; null si no pide, o si sale en cero. El porciento redondea la mitad hacia arriba,
 *  como `round(x, 2)` en la base: se cuenta en enteros porque en binario 2.01 / 2 es 1.00499… */
export function depositoSugerido(o: {
  modo: HotelSettings['depositMode']; porciento: number | null; precios: number[];
}): number | null {
  const { modo, porciento, precios } = o;
  if (modo === 'none' || precios.length === 0) return null;
  if (modo === 'first_night') return precios[0] || null;
  if (porciento == null) return null;
  const centavos = precios.reduce((suma, p) => suma + Math.round(p * 100), 0);
  return Math.floor((centavos * Math.round(porciento * 100) + 5000) / 10000) / 100 || null;
}

/** Pasados 30 días de la venta, el ITBIS del depósito ya no se recupera (DGII). */
export const itbisDelDepositoPerdido = (venta: Date, ahora: Date): boolean =>
  ahora.getTime() - venta.getTime() > 30 * DIA;

/** El porciento tecleado en los ajustes: un número entero de 1 a 100 (así lo guarda la base). */
export function porcientoDe(texto: string): number | null {
  const t = texto.trim();
  const n = /^\d+$/.test(t) ? Number(t) : 0;
  return n >= 1 && n <= 100 ? n : null;
}

/** El campo «Depósito» del diálogo de la reserva. Sin tocarlo (`escrito` null), una nueva propone el
 *  que pide la sucursal y sigue a la tarifa y las fechas; una que se cambia enseña el que tiene.
 *  Vacío o 0 es sin depósito. `monto` es lo que se manda a la base (`deposit`) y `maximo` viene
 *  cuando se pasó de lo que vale la habitación. Uno ya cobrado no cambia. */
export function campoDeDeposito(o: {
  escrito: string | null;
  /** La que se cambia; sin ella, es nueva. */
  reserva?: Pick<HotelReservation, 'depositAmount'>;
  modo: HotelSettings['depositMode']; porciento: number | null;
  /** El precio de cada noche; null mientras no haya tarifa y fechas. */
  precios: number[] | null;
  cobrado: boolean;
}): { visible: boolean; texto: string; monto: number | null; maximo: number | null } {
  const { reserva, modo, porciento, precios, cobrado } = o;
  const escrito = cobrado ? null : o.escrito;
  const propuesto = reserva ? reserva.depositAmount
    : precios ? depositoSugerido({ modo, porciento, precios }) : null;
  const tecleado = Math.round(Number(escrito) * 100) / 100;
  const monto = escrito == null ? propuesto : tecleado > 0 ? tecleado : null;
  const valor = precios ? sumaDePrecios(precios) : null;
  return {
    visible: modo !== 'none' || reserva?.depositAmount != null,
    texto: escrito ?? (propuesto != null ? String(propuesto) : ''),
    monto,
    maximo: !cobrado && monto != null && valor != null && monto > valor ? valor : null,
  };
}

export const avisoDeDepositoDeMas = (maximo: number, dinero: (n: number) => string): string =>
  `El depósito no puede pasar de lo que vale la habitación (${dinero(maximo)}).`;

/** Lo que queda por pagar al dar entrada, con lo cobrado del depósito ya restado. */
export const alDarEntrada = (o: { total: number; cobrado: number }): number =>
  Math.max(0, Math.round(o.total * 100) - Math.round(o.cobrado * 100)) / 100;

/** Si cambia el precio de alguna noche: que haya más o menos noches no cuenta. Con la misma
 *  cantidad se comparan una con otra; si no, las de los mismos días (y si no comparten ninguno,
 *  una con otra hasta donde alcance). */
export function cambiaAlgunPrecio(antes: Noches, despues: Noches): boolean {
  const corrida = Math.round((Date.parse(despues.desde) - Date.parse(antes.desde)) / DIA);
  const comparten = corrida < antes.precios.length && -corrida < despues.precios.length;
  const salto = antes.precios.length !== despues.precios.length && comparten ? corrida : 0;
  return despues.precios.some((p, i) => antes.precios[i + salto] !== undefined && antes.precios[i + salto] !== p);
}

/** Una parte del depósito. «a crédito» cuenta como cobrada, pero el cliente no la ha pagado todavía. */
export type ParteDelDeposito = { monto: number; estado: 'pagado' | 'a crédito' | 'pendiente' };

/** Lo pagado, lo vendido a crédito y lo que falta del depósito; con una devolución a medias puede salir
 *  más de una. Cancelada o ya en casa sin haberlo cobrado, ninguna. La venta (`sale`) es la de la primera
 *  que no esté pendiente. */
export const partesDelDeposito = (d: Pick<DepositoDeReserva, 'billed' | 'credit' | 'due'>): ParteDelDeposito[] => {
  const partes: ParteDelDeposito[] = [
    { monto: (Math.round(d.billed * 100) - Math.round(d.credit * 100)) / 100, estado: 'pagado' },
    { monto: d.credit, estado: 'a crédito' },
    { monto: d.due, estado: 'pendiente' },
  ];
  return partes.filter((p) => p.monto > 0);
};

/** Lo que se le suma a una parte del depósito. A lo pendiente, lo de hoy (`mas`, de `masImpuestos`).
 *  A lo ya cobrado, el ITBIS como hoy y el 10 % solo si su venta lo sumó al precio: el ajuste pudo
 *  cambiar desde entonces, y manda lo que dice la factura. */
export const masDelDeposito = (estado: ParteDelDeposito['estado'], venta: DepositoDeReserva['sale'], mas: string): string =>
  (estado === 'pendiente' ? mas
    : `${mas.includes('ITBIS') ? ' + ITBIS' : ''}${venta?.propina === 'aparte' ? ' + 10 %' : ''}`);

/** Si dos ratos [desde, hasta) se pisan, contados al minuto como en la base. */
export const seCruzan = (a: { desde: Date; hasta: Date }, b: { desde: Date; hasta: Date }): boolean =>
  alMinuto(a.desde) < alMinuto(b.hasta) && alMinuto(b.desde) < alMinuto(a.hasta);

/** El comienzo del próximo apartado de la habitación que no ha terminado; puede ser anterior a
 *  `ahora` si ya empezó. null si no hay ninguno. */
export function hastaCuandoSePuede(apartados: Apartado[], roomId: string, ahora: Date): Date | null {
  const comienzos = apartados
    .filter((a) => a.roomId === roomId && alMinuto(a.hasta) > alMinuto(ahora))
    .map((a) => alMinuto(a.desde));
  return comienzos.length ? new Date(Math.min(...comienzos)) : null;
}

/** Las noches que se cobran al dar entrada desde una reserva: las que quedan hasta la salida. */
export const nochesQueQuedan = (o: { ahora: Date; sale: Date; corte: string }): number =>
  Math.max(1, (Date.parse(diaDe(o.sale)) - Date.parse(diaBase(o.ahora, o.corte))) / DIA);

type ClaveDeReserva = 'confirmada' | 'llega-hoy' | 'no-ha-llegado' | 'en-conflicto' | 'en-casa' | 'ya-entro' | 'cancelada' | 'no-llego'
  | 'por-confirmar' | 'vencida' | 'rechazada';

const TEXTO_DE_RESERVA: Record<ClaveDeReserva, string> = {
  confirmada: 'Confirmada',
  'llega-hoy': 'Llega hoy',
  'no-ha-llegado': 'No ha llegado',
  'en-conflicto': 'Habitación ocupada',
  'en-casa': 'En casa',
  'ya-entro': 'Ya entró',
  cancelada: 'Cancelada',
  'no-llego': 'No llegó',
  'por-confirmar': 'Por confirmar',
  vencida: 'Venció sin confirmar',
  rechazada: 'Rechazada',
};

function claveDeReserva(o: {
  r: HotelReservation; ahora: Date; ocupadaHasta: Date | null;
  ajustes: Pick<HotelSettings, 'graceMinutes' | 'nightCutoff'>;
  /** false: su estadía ya no está en casa (salió o se anuló). */
  enCasa?: boolean;
}): ClaveDeReserva {
  const { r, ahora, ocupadaHasta, ajustes } = o;
  if (r.status === 'checked_in') return o.enCasa === false ? 'ya-entro' : 'en-casa';
  if (r.status === 'cancelled') return 'cancelada';
  if (r.status === 'rejected') return 'rechazada';
  if (r.status === 'no_show') return 'no-llego';

  const llega = diaDe(r.arrivesAt);
  const pasoLaGracia = alMinuto(ahora) - alMinuto(r.arrivesAt) > ajustes.graceMinutes * MIN;
  // Una petición no tiene habitación: vence cuando ya no se puede confirmar sin cambiarle las fechas.
  if (r.status === 'requested') {
    return (r.kind === 'night' ? diaDe(ahora) > llega : pasoLaGracia) ? 'vencida' : 'por-confirmar';
  }
  if (ocupadaHasta && alMinuto(ocupadaHasta) > alMinuto(r.arrivesAt)) return 'en-conflicto';

  const tarde = r.kind === 'night'
    ? alMinuto(ahora) >= instante(sumarDias(llega, 1), ajustes.nightCutoff).getTime()
    : pasoLaGracia;
  if (tarde) return 'no-ha-llegado';
  return diaDe(ahora) >= llega ? 'llega-hoy' : 'confirmada';
}

/** Cómo se muestra una reserva ahora. `ocupadaHasta` es la salida prevista de quien está en su
 *  habitación (o `ahora` si ya se pasó); null si no hay nadie. */
export function estadoDeReserva(o: Parameters<typeof claveDeReserva>[0]): { clave: ClaveDeReserva; texto: string } {
  const clave = claveDeReserva(o);
  return { clave, texto: TEXTO_DE_RESERVA[clave] };
}

/** El `ocupadaHasta` de `estadoDeReserva`: la salida prevista de quien está en casa en la
 *  habitación, o `ahora` si ya se pasó; null si no hay nadie. */
export const ocupadaHasta = (enCasa: Pick<HotelStay, 'expectedOutAt'> | undefined, ahora: Date): Date | null =>
  (enCasa ? new Date(Math.max(enCasa.expectedOutAt.getTime(), ahora.getTime())) : null);

/** La pantalla de una reserva. Va por query: la app se exporta estática. */
export const rutaDeReserva = (id: string) => `/hotel/reserva?id=${id}`;

/** Si ya se le puede dar entrada, con las fechas de `hotel_entrada_de_reserva`: por noche, desde el
 *  día de llegada hasta el día antes de la salida, contado por la noche (antes del corte todavía es
 *  la de ayer); por horas, desde la llegada menos la gracia hasta la salida. */
export function enSuVentana(o: {
  r: Pick<HotelReservation, 'kind' | 'arrivesAt' | 'departsAt'>; ahora: Date;
  ajustes: Pick<HotelSettings, 'graceMinutes' | 'nightCutoff'>;
}): boolean {
  const { r, ahora, ajustes } = o;
  if (r.kind === 'night') {
    const noche = diaBase(ahora, ajustes.nightCutoff);
    return noche >= diaDe(r.arrivesAt) && noche < diaDe(r.departsAt);
  }
  return ahora.getTime() >= r.arrivesAt.getTime() - ajustes.graceMinutes * MIN && ahora < r.departsAt;
}

/** Cuántas reservas confirmadas llegan y cuántas estadías en casa salen en el día de hoy. */
export function conteosDelDia(o: { reservas: HotelReservation[]; stays: HotelStay[]; ahora: Date }):
  { lleganHoy: number; salenHoy: number } {
  const hoy = diaDe(o.ahora);
  return {
    lleganHoy: o.reservas.filter((r) => r.status === 'confirmed' && diaDe(r.arrivesAt) === hoy).length,
    salenHoy: o.stays.filter((s) => s.status === 'in_house' && diaDe(s.expectedOutAt) === hoy).length,
  };
}

/** La primera y la última columna (día) que ocupa en el calendario. */
export function columnas(o: { desde: Date; hasta: Date; corte: string }): { primera: string; ultima: string } {
  const primera = diaBase(o.desde, o.corte);
  const antes = sumarDias(diaDe(o.hasta), -1);
  return { primera, ultima: antes < primera ? primera : antes };
}

/** Las columnas de una estadía: de la entrada a la salida prevista, o a la de verdad si ya salió.
 *  Quien sigue en casa con la salida ya pasada sigue en la habitación: llega hasta la noche de hoy.
 *  Quien sale hoy y todavía no es la hora, no. */
export function columnasDeEstadia(o: {
  stay: Pick<HotelStay, 'status' | 'checkedInAt' | 'expectedOutAt' | 'checkedOutAt'>; ahora: Date; corte: string;
}): { primera: string; ultima: string } {
  const { stay: s, ahora, corte } = o;
  const c = columnas({ desde: s.checkedInAt, hasta: s.checkedOutAt ?? s.expectedOutAt, corte });
  if (s.status !== 'in_house' || s.expectedOutAt.getTime() >= ahora.getTime()) return c;
  const hoy = diaBase(ahora, corte);
  return { primera: c.primera, ultima: c.ultima < hoy ? hoy : c.ultima };
}

export const diasDelCalendario = (desde: string, cuantos: number): string[] =>
  Array.from({ length: cuantos }, (_, i) => sumarDias(desde, i));

export type BarraUbicada<T> = T & {
  /** Primera y última columna, contadas desde el primer día que se ve y recortadas a lo que se ve. */
  col: number; fin: number;
  /** Sigue antes del primer día o después del último. */
  antes: boolean; despues: boolean;
  /** Las que se pisan van una debajo de otra: 0 es la de arriba. */
  carril: number;
};

/** Dónde va cada barra en la fila de su habitación (`primera` y `ultima` como las da `columnas`).
 *  Las que no caen en `dias`, que son seguidos, no salen. */
export function ubicarBarras<T extends { primera: string; ultima: string }>(barras: T[], dias: string[]): BarraUbicada<T>[] {
  if (dias.length === 0) return [];
  const desde = dias[0];
  const hasta = dias[dias.length - 1];
  const columna = (dia: string) => Math.round((Date.parse(dia) - Date.parse(desde)) / DIA);
  const vistas = barras
    .filter((b) => b.ultima >= desde && b.primera <= hasta)
    .map((b) => ({
      ...b,
      col: Math.max(0, columna(b.primera)), fin: Math.min(dias.length - 1, columna(b.ultima)),
      antes: b.primera < desde, despues: b.ultima > hasta,
    }))
    .sort((a, b) => a.col - b.col || a.fin - b.fin);
  // La última columna ocupada de cada carril.
  const ocupado: number[] = [];
  return vistas.map((b) => {
    const libre = ocupado.findIndex((fin) => fin < b.col);
    const carril = libre < 0 ? ocupado.length : libre;
    ocupado[carril] = b.fin;
    return { ...b, carril };
  });
}

/** Si una salida cabe antes del apartado que viene (`hastaCuandoSePuede`), al minuto como la base. */
export const cabeHasta = (sale: Date, hasta: Date | null): boolean => !hasta || alMinuto(sale) <= alMinuto(hasta);

/** Las confirmadas de una habitación que no han terminado, por hora de llegada. */
const porVenir = (reservas: HotelReservation[], roomId: string, ahora: Date): HotelReservation[] =>
  reservas.filter((r) => r.status === 'confirmed' && r.roomId === roomId && r.departsAt > ahora)
    .sort((a, b) => a.arrivesAt.getTime() - b.arrivesAt.getTime());

/** La reserva que tiene apartada hoy la habitación: llega hoy, o ya debió llegar. */
export const reservaDeHoy = (reservas: HotelReservation[], roomId: string, ahora: Date): HotelReservation | undefined =>
  porVenir(reservas, roomId, ahora).find((r) => r.arrivesAt <= ahora || diaDe(r.arrivesAt) === diaDe(ahora));

/** La reserva que no cabe porque quien está no ha salido (`ocupadaHasta`). */
export const reservaEnEspera = (
  reservas: HotelReservation[], roomId: string, ocupada: Date | null, ahora: Date,
): HotelReservation | undefined =>
  (ocupada ? porVenir(reservas, roomId, ahora).find((r) => alMinuto(ocupada) > alMinuto(r.arrivesAt)) : undefined);

/** La lista «Llegan hoy»: las confirmadas que llegan hoy y las que todavía no han llegado, por hora
 *  de llegada. `ocupada` es el `ocupadaHasta` de cada habitación. */
export function llegadasDeHoy(o: {
  reservas: HotelReservation[]; ahora: Date; ajustes: Pick<HotelSettings, 'graceMinutes' | 'nightCutoff'>;
  ocupada: (roomId: string) => Date | null;
}): { r: HotelReservation; estado: ReturnType<typeof estadoDeReserva> }[] {
  const { ahora, ajustes } = o;
  return o.reservas
    // Sin mirar quién está: una atrasada con la habitación ocupada sigue en la lista.
    .filter((r) => r.status === 'confirmed' && (diaDe(r.arrivesAt) === diaDe(ahora)
      || estadoDeReserva({ r, ahora, ajustes, ocupadaHasta: null }).clave === 'no-ha-llegado'))
    .sort((a, b) => a.arrivesAt.getTime() - b.arrivesAt.getTime())
    .map((r) => ({ r, estado: estadoDeReserva({ r, ahora, ajustes, ocupadaHasta: r.roomId ? o.ocupada(r.roomId) : null }) }));
}

/** El aviso de la entrada directa cuando la habitación tiene algo más tarde: una reserva si trae
 *  `numero`, si no un bloqueo. `cuando` es «hoy a las 3:00 p. m.» (de hotel.ts). «Por horas» solo si
 *  empieza hoy: para otro día también caben noches. */
export function avisoDeApartado(o: { desde: Date; ahora: Date; cuando: string; numero?: number }): string {
  const que = o.numero == null ? 'Bloqueada' : 'Reservada';
  const cual = o.numero == null ? '' : ` (R-${o.numero})`;
  const resto = diaDe(o.desde) === diaDe(o.ahora) ? 'por horas, hasta esa hora' : 'la salida no puede pasar de ahí';
  return `${que} desde ${o.cuando}${cual}: ${resto}.`;
}

// Los mismos textos de hotel.ts (`hora12` y `_hotel_fecha`).
const MESES = ['ene.', 'feb.', 'mar.', 'abr.', 'may.', 'jun.', 'jul.', 'ago.', 'sept.', 'oct.', 'nov.', 'dic.'];
const fecha = (d: Date) => `${aLocal(d).getUTCDate()} de ${MESES[aLocal(d).getUTCMonth()]}`;
const hora12 = (d: Date) => {
  const h = aLocal(d).getUTCHours();
  return `${h % 12 === 0 ? 12 : h % 12}:${String(aLocal(d).getUTCMinutes()).padStart(2, '0')} ${h < 12 ? 'a. m.' : 'p. m.'}`;
};
const aLas = (d: Date) => `${hora12(d).startsWith('1:') ? 'a la' : 'a las'} ${hora12(d)}`;
/** «desde las 3:00 p. m.», «desde la 1:00 p. m.». */
const desdeLas = (d: Date) => `${hora12(d).startsWith('1:') ? 'la' : 'las'} ${hora12(d)}`;
const cuantas = (n: number, una: string, varias: string) => `${n} ${n === 1 ? una : varias}`;

/** «3:00 p. m.», en la hora de RD. */
export const horaDe = (d: Date) => hora12(d);

const fechaDelDia = (dia: string) => `${Number(dia.slice(8, 10))} de ${MESES[Number(dia.slice(5, 7)) - 1]}`;

/** «del 18 al 20 de dic.», «del 30 de dic. al 2 de ene.» o, si es un solo día, «el 18 de dic.»,
 *  como `_hotel_fechas`. Días 'YYYY-MM-DD'. */
export function fechas(desde: string, hasta: string): string {
  if (desde === hasta) return `el ${fechaDelDia(hasta)}`;
  if (desde.slice(0, 7) === hasta.slice(0, 7)) return `del ${Number(desde.slice(8, 10))} al ${fechaDelDia(hasta)}`;
  return `del ${fechaDelDia(desde)} al ${fechaDelDia(hasta)}`;
}

/** Con qué choca una habitación, con las palabras de `_hotel_choque` sin «La habitación 101»: va
 *  detrás de su nombre. */
export function conQueChoca(a: Apartado, o: {
  reservas: HotelReservation[]; estadias: HotelStay[]; bloqueos: HotelBlock[];
}): string {
  if (a.tipo === 'estadia') {
    const s = o.estadias.find((x) => x.id === a.id);
    if (s) return `está ocupada hasta el ${fecha(s.expectedOutAt)}, ${hora12(s.expectedOutAt)}`;
  } else if (a.tipo === 'reserva') {
    const r = o.reservas.find((x) => x.id === a.id);
    if (r?.kind === 'hours') {
      return `ya está apartada: reserva R-${r.number}, ${fecha(r.arrivesAt)} de ${hora12(r.arrivesAt)} a ${hora12(r.departsAt)}`;
    }
    if (r) return `ya está apartada: reserva R-${r.number} ${fechas(diaDe(r.arrivesAt), diaDe(r.departsAt))}`;
  } else {
    const b = o.bloqueos.find((x) => x.id === a.id);
    if (b) return `está bloqueada ${fechas(b.startsOn, b.endsOn)}: ${b.reason.trim().replace(/\.+$/, '')}.`;
  }
  return 'ya está apartada en esas horas.';
}

/** El texto que recepción manda por WhatsApp. `dinero` le da formato a un monto. */
export function mensajeDeConfirmacion(o: {
  negocio: string; r: HotelReservation; tipo: string; habitacion: string; total: number;
  /** Lo que se le suma al precio (`masImpuestos`): sin decirlo, el cliente espera pagar solo el total. */
  mas?: string;
  dinero: (n: number) => string;
  /** Uno, o sus partes (`partesDelDeposito`). */
  deposito?: ParteDelDeposito | ParteDelDeposito[];
  /** La venta que cobró el depósito (`sale`): de lo ya cobrado se dice lo que ella sumó. */
  venta?: DepositoDeReserva['sale'];
}): string {
  const { r } = o;
  const depositos = [o.deposito ?? []].flat();
  const nombre = r.guestName.trim().split(' ')[0];
  const cuando = r.kind === 'night'
    ? [
      `Del ${fecha(r.arrivesAt)} al ${fecha(r.departsAt)} (${cuantas(r.nights ?? 1, 'noche', 'noches')})`,
      `Entrada desde ${desdeLas(r.arrivesAt)}; salida ${aLas(r.departsAt)}`,
    ]
    : [`El ${fecha(r.arrivesAt)}, de ${hora12(r.arrivesAt)} a ${hora12(r.departsAt)} (${cuantas(r.hours ?? 0, 'hora', 'horas')})`];
  return [
    `${nombre ? `Hola ${nombre}` : 'Hola'}, tu reserva en ${o.negocio} está confirmada.`,
    `Reserva R-${r.number}`,
    `Habitación ${o.habitacion} (${o.tipo})`,
    ...cuando,
    `Total: ${o.dinero(o.total)}${o.mas ?? ''}`,
    ...depositos.map((d) => `Depósito: ${o.dinero(d.monto)}${masDelDeposito(d.estado, o.venta ?? null, o.mas ?? '')} (${d.estado})`),
  ].join('\n');
}

/** El texto con que recepción le escribe a quien pidió por el enlace, para seguir desde ahí: no dice que
 *  está confirmada, porque todavía no lo está. */
export function mensajeDePeticion(o: {
  negocio: string; r: Pick<HotelReservation, 'number' | 'kind' | 'arrivesAt' | 'departsAt' | 'guestName'>;
}): string {
  const { r } = o;
  const nombre = r.guestName.trim().split(' ')[0];
  // Las dos formas terminan en punto: «ene.», «p. m.».
  const cuando = r.kind === 'night' ? fechas(diaDe(r.arrivesAt), diaDe(r.departsAt))
    : `el ${fecha(r.arrivesAt)}, de ${hora12(r.arrivesAt)} a ${hora12(r.departsAt)}`;
  return `${nombre ? `Hola, ${nombre}` : 'Hola'}. Recibimos tu petición de reserva n.º ${r.number} en ${o.negocio}, ${cuando} `;
}

/** Al confirmar una petición con lo mismo que pidió el cliente: si hoy sale en otro precio, los dos
 *  totales con impuestos (el primero es el que él vio); null si es el mismo. */
export function avisoDePrecioNuevo(o: { pedido: number; hoy: number; dinero: (n: number) => string }): string | null {
  if (Math.round(o.pedido * 100) === Math.round(o.hoy * 100)) return null;
  return `Cuando la pidió salía en ${o.dinero(o.pedido)}. Hoy sale en ${o.dinero(o.hoy)}: avísale al cliente.`;
}

/** «La hizo» en la ficha. En una del enlace, `por` es quien la confirmó; antes de eso no hay nadie. */
export const quienLaHizo = (o: { fromLink: boolean; por?: string; cuando: string }): string =>
  (o.fromLink
    ? `Pedida por el enlace, ${o.cuando}${o.por ? ` · Confirmada por ${o.por}` : ''}`
    : [o.por, o.cuando].filter(Boolean).join(', '));

/** La tarjeta «Por confirmar»: las que todavía se pueden confirmar, que son las que se cuentan, y aparte las
 *  vencidas. Cada grupo queda en el orden en que venía. */
export function separarPeticiones(o: {
  peticiones: HotelReservation[]; ahora: Date; ajustes: Pick<HotelSettings, 'graceMinutes' | 'nightCutoff'>;
}): { porConfirmar: HotelReservation[]; vencidas: HotelReservation[] } {
  const vencida = (r: HotelReservation) =>
    claveDeReserva({ r, ahora: o.ahora, ajustes: o.ajustes, ocupadaHasta: null }) === 'vencida';
  return { porConfirmar: o.peticiones.filter((r) => !vencida(r)), vencidas: o.peticiones.filter(vencida) };
}

/** Si alguna habitación del tipo sirve: activa, en servicio y sin nada en esas fechas (`ocupadas`, por id). */
export const hayLibreDelTipo = (o: {
  rooms: Pick<HotelRoom, 'id' | 'typeId' | 'isActive' | 'outOfServiceReason'>[]; typeId: string; ocupadas: ReadonlyMap<string, unknown>;
}): boolean =>
  o.rooms.some((h) => h.typeId === o.typeId && h.isActive && !h.outOfServiceReason && !o.ocupadas.has(h.id));

/** Con qué se cobró el depósito: el comprobante o, sin él, el día de la venta. */
export const comprobanteDelDeposito = (venta: { ncf: string | null; fecha: Date }): string =>
  venta.ncf ?? `venta del ${fecha(venta.fecha)}`;

/** Lo que se avisa antes de cancelar o marcar «No llegó» con el depósito cobrado. */
export function avisosDelDepositoCobrado(o: {
  deposito: Pick<DepositoDeReserva, 'billed' | 'credit' | 'sale'>; ahora: Date; mas: string; dinero: (n: number) => string;
}): string[] {
  const { billed, credit, sale } = o.deposito;
  if (billed <= 0) return [];
  const suma = masDelDeposito(credit >= billed ? 'a crédito' : 'pagado', sale, o.mas);
  const cual = `El depósito de ${o.dinero(billed)}${suma}${sale ? ` (${comprobanteDelDeposito(sale)})` : ''}`;
  return [
    credit >= billed
      ? `${cual} quedó a crédito: el cliente lo sigue debiendo. Si no se le va a cobrar, un administrador anula esa venta en Movimientos.`
      : `${cual} se queda en su venta. Si se lo devuelven, un administrador anula esa venta en Movimientos.`,
    ...(sale && itbisDelDepositoPerdido(sale.fecha, o.ahora)
      ? ['Según la DGII, el ITBIS de un depósito cobrado hace más de 30 días ya no se recupera.'] : []),
  ];
}

/** «18 de dic., 1:00 p. m.», en la hora de RD. */
export const fechaYHora = (d: Date) => `${fecha(d)}, ${hora12(d)}`;

/** El registro de huéspedes: una fila por estadía, por orden de entrada. `rooms` va por id. */
export function filasDelRegistro(stays: HotelStay[], rooms: Map<string, HotelRoom>, _ahora: Date): {
  estadia: number; habitacion: string; huesped: string; documento: string; nacionalidad: string; telefono: string;
  acompanantes: string; placa: string; entrada: Date; salida: string;
}[] {
  return [...stays]
    .sort((a, b) => a.checkedInAt.getTime() - b.checkedInAt.getTime())
    .map((s) => ({
      estadia: s.number,
      habitacion: rooms.get(s.roomId)?.name ?? '',
      huesped: s.guest.name ?? '',
      documento: s.guest.doc ?? '',
      nacionalidad: s.guest.nationality ?? '',
      telefono: s.guest.phone ?? '',
      acompanantes: s.guest.companions.map((c) => (c.doc ? `${c.name} (${c.doc})` : c.name)).join('; '),
      placa: s.guest.plate ?? '',
      entrada: s.checkedInAt,
      // La hora en que salió o, si sigue en casa, la prevista.
      salida: s.checkedOutAt ? fechaYHora(s.checkedOutAt) : `En casa · sale el ${fechaYHora(s.expectedOutAt)}`,
    }));
}

/** Cómo está el precio por fecha nuevo del diálogo de la tarifa. Mientras está «guardando» el diálogo
 *  no se cierra; «a medias» es el formulario abierto con algo escrito, y la tarifa no se guarda así. */
export type PrecioNuevo = 'nada' | 'a medias' | 'guardando';

export function estadoDelPrecioNuevo(f: {
  guardando: boolean; agregando: boolean; dias: number[]; desde: string; hasta: string; precio: string; nombre: string;
}): PrecioNuevo {
  if (f.guardando) return 'guardando';
  const escrito = f.dias.length > 0 || !!(f.desde || f.hasta || f.precio || f.nombre.trim());
  return f.agregando && escrito ? 'a medias' : 'nada';
}
