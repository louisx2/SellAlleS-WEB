// Reglas puras de las reservas del Hotel: horas de llegada y salida, choques entre apartados,
// estado de la reserva, calendario, mensaje de confirmación y la fila de una reserva. Sin React ni
// Supabase, y solo `import type` (Node la carga en las pruebas). La base aplica las mismas horas:
// no las cambies sueltas.
import type { Apartado, HotelBlock, HotelRateKind, HotelReservation, HotelSettings, HotelStay } from './types';

const MIN = 60_000;
const HORA = 60 * MIN;
const DIA = 24 * HORA;
// Hora de RD: UTC−4 fijo. Se trabaja con «reloj local» = UTC − 4 h, como en hotel.ts.
const OFFSET = 4 * HORA;

const aLocal = (d: Date) => new Date(d.getTime() - OFFSET);
const alMinuto = (d: Date) => Math.floor(d.getTime() / MIN) * MIN;
/** El día de calendario en RD, 'YYYY-MM-DD'. */
const diaDe = (d: Date) => aLocal(d).toISOString().slice(0, 10);
/** El instante de las `hhmm` del día `dia` en RD. */
const instante = (dia: string, hhmm: string) => new Date(`${dia}T${hhmm}:00-04:00`);
const sumarDias = (dia: string, n: number) => new Date(Date.parse(dia) + n * DIA).toISOString().slice(0, 10);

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

/** Una fila de `hotel_reservations`. Vive aquí, y no en mappers.ts, para que Node la pruebe;
 *  mappers.ts la vuelve a exportar. */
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
  closedReason: r.closed_reason ?? undefined,
  closedAt: r.closed_at ? new Date(r.closed_at) : undefined,
});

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

type ClaveDeReserva = 'confirmada' | 'llega-hoy' | 'no-ha-llegado' | 'en-conflicto' | 'en-casa' | 'cancelada' | 'no-llego';

const TEXTO_DE_RESERVA: Record<ClaveDeReserva, string> = {
  confirmada: 'Confirmada',
  'llega-hoy': 'Llega hoy',
  'no-ha-llegado': 'No ha llegado',
  'en-conflicto': 'Habitación ocupada',
  'en-casa': 'En casa',
  cancelada: 'Cancelada',
  'no-llego': 'No llegó',
};

function claveDeReserva(o: {
  r: HotelReservation; ahora: Date; ocupadaHasta: Date | null;
  ajustes: Pick<HotelSettings, 'graceMinutes' | 'nightCutoff'>;
}): ClaveDeReserva {
  const { r, ahora, ocupadaHasta, ajustes } = o;
  if (r.status === 'checked_in') return 'en-casa';
  if (r.status === 'cancelled' || r.status === 'rejected') return 'cancelada';
  if (r.status === 'no_show') return 'no-llego';
  if (ocupadaHasta && alMinuto(ocupadaHasta) > alMinuto(r.arrivesAt)) return 'en-conflicto';

  const llega = diaDe(r.arrivesAt);
  const tarde = r.kind === 'night'
    ? alMinuto(ahora) >= instante(sumarDias(llega, 1), ajustes.nightCutoff).getTime()
    : alMinuto(ahora) - alMinuto(r.arrivesAt) > ajustes.graceMinutes * MIN;
  if (tarde) return 'no-ha-llegado';
  return diaDe(ahora) >= llega ? 'llega-hoy' : 'confirmada';
}

/** Cómo se muestra una reserva ahora. `ocupadaHasta` es la salida prevista de quien está en su
 *  habitación (o `ahora` si ya se pasó); null si no hay nadie. */
export function estadoDeReserva(o: Parameters<typeof claveDeReserva>[0]): { clave: ClaveDeReserva; texto: string } {
  const clave = claveDeReserva(o);
  return { clave, texto: TEXTO_DE_RESERVA[clave] };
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

export const diasDelCalendario = (desde: string, cuantos: number): string[] =>
  Array.from({ length: cuantos }, (_, i) => sumarDias(desde, i));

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

/** El texto que recepción manda por WhatsApp. `dinero` le da formato a un monto. */
export function mensajeDeConfirmacion(o: {
  negocio: string; r: HotelReservation; tipo: string; habitacion: string; total: number;
  dinero: (n: number) => string; deposito?: { monto: number; pagado: boolean };
}): string {
  const { r, deposito } = o;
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
    `Total: ${o.dinero(o.total)}`,
    ...(deposito ? [`Depósito ${deposito.pagado ? 'pagado' : 'pendiente'}: ${o.dinero(deposito.monto)}`] : []),
  ].join('\n');
}
