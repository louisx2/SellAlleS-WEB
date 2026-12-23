'use client';

import { useMemo, useState } from 'react';
import Link from 'next/link';
import { AlertTriangle } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from '@/components/ui/dialog';
import { useToast } from '@/hooks/use-toast';
import { nombreDePiso, pisosDelMapa, rutaDeEstadia } from '@/lib/hotel';
import { quitarBloqueo } from '@/lib/hotel-api';
import {
  columnas, columnasDeEstadia, diaDe, estadoDeReserva, fechas, horaDe, ocupadaHasta, rutaDeReserva, ubicarBarras,
} from '@/lib/hotel-reservas';
import { cn } from '@/lib/utils';
import type {
  HotelBlock, HotelReservation, HotelRoom, HotelRoomType, HotelSettings, HotelStay,
} from '@/lib/types';
import { CLASE_ERROR } from './campos';

const SEMANA = ['dom', 'lun', 'mar', 'mié', 'jue', 'vie', 'sáb'];
const diaDeLaSemana = (dia: string) => SEMANA[new Date(`${dia}T12:00:00Z`).getUTCDay()];
/** «lun 21 de dic.». */
export const diaLargo = (dia: string) => `${diaDeLaSemana(dia)} ${fechas(dia, dia).slice(3)}`;

type Color = 'estadia' | 'salio' | 'reserva' | 'tarde' | 'conflicto' | 'bloqueo';

const ESTILO: Record<Color, string> = {
  estadia: 'border-blue-600 bg-blue-100 text-blue-950 dark:border-blue-400 dark:bg-blue-950 dark:text-blue-50',
  salio: 'border-slate-400 bg-slate-100 text-slate-800 dark:border-slate-500 dark:bg-slate-800 dark:text-slate-100',
  reserva: 'border-emerald-600 bg-emerald-100 text-emerald-950 dark:border-emerald-500 dark:bg-emerald-950 dark:text-emerald-50',
  tarde: 'border-amber-500 bg-amber-100 text-amber-950 dark:border-amber-400 dark:bg-amber-950 dark:text-amber-50',
  conflicto: 'border-red-600 bg-red-100 text-red-950 dark:border-red-400 dark:bg-red-950 dark:text-red-50',
  bloqueo: 'border-dashed border-muted-foreground/70 bg-muted text-foreground',
};

// El color solo no dice nada a quien no lo distingue: la leyenda y cada barra llevan su palabra.
const LEYENDA: [Color, string][] = [
  ['estadia', 'En casa'], ['salio', 'Salió'], ['reserva', 'Reserva'], ['tarde', 'No ha llegado'],
  ['conflicto', 'Habitación ocupada'], ['bloqueo', 'Bloqueo'],
];

type Barra = {
  clave: string;
  primera: string;
  ultima: string;
  texto: string;
  /** Lo que lee el lector de pantalla y sale al pasar el ratón. */
  dicho: string;
  color: Color;
  href?: string;
  bloqueo?: HotelBlock;
};

/** Lo de por horas de una habitación en un día. */
type DeHoras = {
  clave: string;
  desde: Date;
  hasta: Date;
  texto: string;
  estado: string;
  conflicto: boolean;
  href: string;
};

type QueSeVe = { que: 'horas'; roomId: string; dia: string } | { que: 'bloqueo'; bloqueo: HotelBlock };
type Detalle = { vez: number; abierto: boolean } & QueSeVe;

/** Las habitaciones por piso y los días arriba, con una barra por estadía, reserva o bloqueo. Lo de
 *  por horas va junto en su día («2 por horas»). Sin permiso de recepción no llega nada que pintar. */
export function Calendario({ dias, hoy, ahora, rooms, types, reservas, bloqueos, estadias, enCasa, ajustes, puede, onHueco, onCambio }: {
  /** Seguidos. */
  dias: string[];
  hoy: string;
  ahora: Date;
  rooms: HotelRoom[];
  types: HotelRoomType[];
  reservas: HotelReservation[];
  bloqueos: HotelBlock[];
  estadias: HotelStay[];
  /** La estadía en casa de cada habitación, por `roomId`: dice si la reserva que viene choca. */
  enCasa: Map<string, HotelStay>;
  ajustes: HotelSettings;
  puede: { crear: boolean; editar: boolean };
  onHueco: (roomId: string, dia: string) => void;
  /** Vuelve a leer, y termina al acabar. */
  onCambio: () => Promise<void>;
}) {
  const [detalle, setDetalle] = useState<Detalle | null>(null);
  const abrir = (d: QueSeVe) => setDetalle((antes) => ({ ...d, vez: (antes?.vez ?? 0) + 1, abierto: true }));
  const cerrar = () => setDetalle((d) => d && { ...d, abierto: false });

  const corte = ajustes.nightCutoff;
  const nombreDelTipo = useMemo(() => new Map(types.map((t) => [t.id, t.name])), [types]);
  const pisos = useMemo(() => pisosDelMapa(rooms), [rooms]);

  // Por habitación: las barras de las noches y lo de por horas de cada día.
  const { barras, deHoras } = useMemo(() => {
    const barras = new Map<string, Barra[]>();
    const deHoras = new Map<string, Map<string, DeHoras[]>>();
    const poner = (roomId: string, b: Barra) => barras.set(roomId, [...(barras.get(roomId) ?? []), b]);
    const ponerDeHoras = (roomId: string, dia: string, h: DeHoras) => {
      const delCuarto = deHoras.get(roomId) ?? new Map<string, DeHoras[]>();
      delCuarto.set(dia, [...(delCuarto.get(dia) ?? []), h].sort((a, b) => a.desde.getTime() - b.desde.getTime()));
      deHoras.set(roomId, delCuarto);
    };

    for (const s of estadias) {
      if (s.status === 'void') continue;
      const enCasaAhora = s.status === 'in_house';
      const hasta = s.checkedOutAt ?? s.expectedOutAt;
      const nombre = s.guest.name || s.rateName;
      const estado = enCasaAhora ? 'En casa' : 'Salió';
      if (s.kind === 'hours') {
        ponerDeHoras(s.roomId, diaDe(s.checkedInAt), {
          clave: `e${s.id}`, desde: s.checkedInAt, hasta, texto: nombre, estado, conflicto: false, href: rutaDeEstadia(s.id),
        });
        continue;
      }
      // Quien se pasó de la salida sigue en la habitación: la barra llega hasta esta noche.
      const c = columnasDeEstadia({ stay: s, ahora, corte });
      poner(s.roomId, {
        clave: `e${s.id}`, ...c, texto: nombre, color: enCasaAhora ? 'estadia' : 'salio', href: rutaDeEstadia(s.id),
        dicho: `Estadía, ${nombre}, ${fechas(diaDe(s.checkedInAt), diaDe(hasta))}, ${estado}`,
      });
    }

    for (const r of reservas) {
      // La que ya entró se ve en su estadía.
      if (r.status !== 'confirmed' || !r.roomId) continue;
      const e = estadoDeReserva({ r, ahora, ocupadaHasta: ocupadaHasta(enCasa.get(r.roomId), ahora), ajustes });
      const texto = `R-${r.number} ${r.guestName}`;
      const conflicto = e.clave === 'en-conflicto';
      if (r.kind === 'hours') {
        ponerDeHoras(r.roomId, diaDe(r.arrivesAt), {
          clave: `r${r.id}`, desde: r.arrivesAt, hasta: r.departsAt, texto, estado: e.texto, conflicto, href: rutaDeReserva(r.id),
        });
        continue;
      }
      const c = columnas({ desde: r.arrivesAt, hasta: r.departsAt, corte });
      poner(r.roomId, {
        clave: `r${r.id}`, ...c, texto, href: rutaDeReserva(r.id),
        color: conflicto ? 'conflicto' : e.clave === 'no-ha-llegado' ? 'tarde' : 'reserva',
        dicho: `Reserva ${texto}, ${fechas(diaDe(r.arrivesAt), diaDe(r.departsAt))}, ${e.texto}`,
      });
    }

    for (const b of bloqueos) {
      if (b.removedAt) continue;
      poner(b.roomId, {
        clave: `b${b.id}`, primera: b.startsOn, ultima: b.endsOn, texto: b.reason, color: 'bloqueo', bloqueo: b,
        dicho: `Bloqueo ${fechas(b.startsOn, b.endsOn)}: ${b.reason}`,
      });
    }
    return { barras, deHoras };
  }, [estadias, reservas, bloqueos, enCasa, ahora, corte, ajustes]);

  // Una columna de la habitación y las de los días: en el teléfono no caben, y se desliza. El
  // ancho no lo deciden los textos (que se cortan): ocupa lo que haya, y nunca menos que 3.5rem
  // por día.
  const columnasDeLaFila = { gridTemplateColumns: `5.5rem repeat(${dias.length}, minmax(3.5rem, 1fr))` };
  const anchoMinimo = { minWidth: `calc(5.5rem + ${dias.length} * 3.5rem)` };
  const nombreDe = (roomId: string) => rooms.find((h) => h.id === roomId)?.name ?? '';

  const elDetalle = () => {
    if (!detalle) return null;
    if (detalle.que === 'bloqueo') {
      return (
        <DetalleDeBloqueo
          key={detalle.vez} open={detalle.abierto} onClose={cerrar} bloqueo={detalle.bloqueo} roomName={nombreDe(detalle.bloqueo.roomId)}
          sigue={bloqueos.some((b) => b.id === detalle.bloqueo.id && !b.removedAt)} puedeQuitar={puede.editar} onCambio={onCambio}
        />
      );
    }
    const lista = deHoras.get(detalle.roomId)?.get(detalle.dia) ?? [];
    return (
      <Dialog open={detalle.abierto} onOpenChange={(o) => !o && cerrar()}>
        <DialogContent className="max-h-[90vh] gap-3 overflow-y-auto p-4 sm:max-w-md sm:p-6">
          <DialogHeader>
            <DialogTitle className="break-words pr-4 leading-tight">Habitación {nombreDe(detalle.roomId)} · por horas</DialogTitle>
            <DialogDescription>{diaLargo(detalle.dia)}</DialogDescription>
          </DialogHeader>
          {lista.length === 0 ? <p className="text-sm text-muted-foreground">Ya no hay nada por horas ese día.</p> : (
            <ul className="space-y-2">
              {lista.map((h) => (
                <li key={h.clave}>
                  <Link
                    href={h.href} prefetch={false} onClick={cerrar}
                    className={cn(
                      'block rounded-md border p-3 text-sm hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                      h.conflicto && 'border-red-600 dark:border-red-400',
                    )}
                  >
                    <span className="block break-words font-medium">{h.texto}</span>
                    <span className={cn('block text-xs', h.conflicto ? CLASE_ERROR : 'text-muted-foreground')}>
                      {horaDe(h.desde)} a {horaDe(h.hasta)} · {h.estado}
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
          <DialogFooter><Button variant="outline" onClick={cerrar}>Cerrar</Button></DialogFooter>
        </DialogContent>
      </Dialog>
    );
  };

  return (
    <div className="space-y-3">
      <ul aria-label="Colores del calendario" className="flex flex-wrap gap-x-3 gap-y-1 text-xs">
        {LEYENDA.map(([color, texto]) => (
          <li key={color} className="flex items-center gap-1.5">
            <span aria-hidden className={cn('h-3 w-5 rounded-sm border', ESTILO[color])} />{texto}
          </li>
        ))}
      </ul>

      <div role="region" aria-label="Calendario" tabIndex={0} className="overflow-x-auto rounded-md border focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
        <div className="w-full" style={anchoMinimo}>
          <div className="grid border-b bg-muted/40 text-xs" style={columnasDeLaFila}>
            <div className="sticky left-0 z-20 border-r bg-muted px-2 py-1.5 font-medium">Habitación</div>
            {dias.map((dia) => (
              <div
                key={dia}
                className={cn('border-r px-1 py-1.5 text-center last:border-r-0', dia === hoy && 'bg-primary/10 font-bold text-primary')}
              >
                <span className="block">{diaDeLaSemana(dia)}</span>
                <span className="block text-sm tabular-nums">{Number(dia.slice(8, 10))}</span>
                {dia === hoy && <span className="sr-only">, hoy</span>}
              </div>
            ))}
          </div>

          {pisos.map((piso) => (
            <section key={piso} aria-label={piso ? nombreDePiso(piso) : 'Sin piso'}>
              {/* Un hotel que no usa pisos no necesita el rótulo. */}
              {(piso || pisos.length > 1) && (
                <div className="border-b bg-muted/20">
                  <h2 className="sticky left-0 inline-block px-2 py-1 text-xs font-semibold text-muted-foreground">
                    {piso ? nombreDePiso(piso) : 'Sin piso'}
                  </h2>
                </div>
              )}
              {rooms.filter((h) => h.isActive && (h.floor ?? '') === piso).map((room) => {
                const ubicadas = ubicarBarras(barras.get(room.id) ?? [], dias);
                const porDia = deHoras.get(room.id);
                const conHoras = !!porDia && dias.some((d) => porDia.has(d));
                const carrilesDeBarras = ubicadas.reduce((m, b) => Math.max(m, b.carril + 1), 0);
                const carriles = Math.max(1, carrilesDeBarras + (conHoras ? 1 : 0));
                const fuera = !!room.outOfServiceReason;
                return (
                  <div key={room.id} className="grid border-b last:border-b-0" style={columnasDeLaFila}>
                    <div className="sticky left-0 z-20 flex min-w-0 flex-col justify-center border-r bg-background px-2 py-1">
                      <span className="break-words text-sm font-semibold leading-tight">{room.name}</span>
                      <span className="truncate text-[11px] text-muted-foreground">
                        {fuera ? 'Fuera de servicio' : nombreDelTipo.get(room.typeId) ?? ''}
                      </span>
                    </div>
                    <div
                      className="relative grid"
                      style={{
                        gridColumn: `2 / span ${dias.length}`,
                        gridTemplateColumns: `repeat(${dias.length}, minmax(3.5rem, 1fr))`,
                        gridTemplateRows: `repeat(${carriles}, 2.25rem)`,
                      }}
                    >
                      {dias.map((dia, i) => {
                        const hueco = puede.crear && !fuera && dia >= hoy;
                        const clase = cn(
                          'border-r last:border-r-0', dia === hoy && 'bg-primary/5', fuera && 'bg-muted/60',
                          hueco && 'hover:bg-accent focus-visible:z-30 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring',
                        );
                        const lugar = { gridColumn: i + 1, gridRow: '1 / -1' };
                        return hueco ? (
                          <button
                            key={dia} type="button" className={clase} style={lugar}
                            aria-label={`Reservar la ${room.name} el ${diaLargo(dia)}`} onClick={() => onHueco(room.id, dia)}
                          />
                        ) : <div key={dia} aria-hidden className={clase} style={lugar} />;
                      })}

                      {ubicadas.map((b) => {
                        const clase = cn(
                          'z-10 mx-0.5 my-1 flex min-w-0 items-center gap-1 rounded border px-1.5 text-left text-xs font-medium [contain:inline-size]',
                          'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                          ESTILO[b.color], b.antes && 'ml-0 rounded-l-none border-l-0', b.despues && 'mr-0 rounded-r-none border-r-0',
                        );
                        const lugar = { gridColumn: `${b.col + 1} / ${b.fin + 2}`, gridRow: b.carril + 1 };
                        const dentro = (
                          <>
                            {b.color === 'conflicto' && <AlertTriangle aria-hidden className="h-3 w-3 shrink-0" />}
                            <span className="truncate">{b.texto}</span>
                          </>
                        );
                        return b.href ? (
                          <Link key={b.clave} href={b.href} prefetch={false} className={clase} style={lugar} aria-label={b.dicho} title={b.dicho}>
                            {dentro}
                          </Link>
                        ) : (
                          <button
                            key={b.clave} type="button" className={clase} style={lugar} aria-label={b.dicho} title={b.dicho}
                            onClick={() => b.bloqueo && abrir({ que: 'bloqueo', bloqueo: b.bloqueo })}
                          >
                            {dentro}
                          </button>
                        );
                      })}

                      {conHoras && dias.map((dia, i) => {
                        const lista = porDia.get(dia);
                        if (!lista) return null;
                        const conflicto = lista.some((h) => h.conflicto);
                        const texto = `${lista.length} por horas`;
                        return (
                          <button
                            key={`h${dia}`} type="button"
                            style={{ gridColumn: i + 1, gridRow: carrilesDeBarras + 1 }}
                            aria-label={`Habitación ${room.name}, ${diaLargo(dia)}: ${texto}${conflicto ? ', una con la habitación ocupada' : ''}. Ver la lista`}
                            onClick={() => abrir({ que: 'horas', roomId: room.id, dia })}
                            className={cn(
                              'z-10 mx-0.5 my-1 flex min-w-0 items-center justify-center rounded-2xl border px-1 text-[11px] font-semibold leading-[1.1] [contain:inline-size]',
                              'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                              conflicto ? ESTILO.conflicto : 'border-input bg-background hover:bg-accent',
                            )}
                          >
                            {/* En una columna angosta baja a dos líneas: cortado no se entiende. */}
                            <span className="line-clamp-2 min-w-0 text-center">
                              {conflicto && <AlertTriangle aria-hidden className="mr-0.5 inline h-3 w-3 align-[-2px]" />}
                              {texto}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                );
              })}
            </section>
          ))}
        </div>
      </div>
      {elDetalle()}
    </div>
  );
}

/** Un bloqueo: su motivo y, con permiso, quitarlo. */
function DetalleDeBloqueo({ open, onClose, bloqueo, roomName, sigue, puedeQuitar, onCambio }: {
  open: boolean;
  onClose: () => void;
  bloqueo: HotelBlock;
  roomName: string;
  /** Todavía está puesto: otra caja pudo quitarlo con esto abierto. */
  sigue: boolean;
  puedeQuitar: boolean;
  onCambio: () => Promise<void>;
}) {
  const { toast } = useToast();
  const [quitando, setQuitando] = useState(false);
  const [error, setError] = useState('');

  const quitar = async () => {
    if (quitando) return;
    setQuitando(true);
    setError('');
    const r = await quitarBloqueo(bloqueo.id);
    setQuitando(false);
    if (!r.ok) {
      setError(r.sinRespuesta ? 'No llegó la respuesta: el bloqueo pudo quedar quitado. Mira el calendario antes de repetirlo.' : r.error);
      void onCambio();
      return;
    }
    onClose();
    void onCambio();
    toast({ title: `Bloqueo quitado: habitación ${roomName}` });
  };

  return (
    <Dialog open={open} onOpenChange={(o) => !o && !quitando && onClose()}>
      <DialogContent className="max-h-[90vh] gap-3 overflow-y-auto p-4 sm:max-w-md sm:p-6">
        <DialogHeader>
          <DialogTitle className="break-words pr-4 leading-tight">Bloqueo: habitación {roomName}</DialogTitle>
          <DialogDescription>
            {/* «del 18 al 20 de dic.» ya termina en punto. */}
            {fechas(bloqueo.startsOn, bloqueo.endsOn).replace(/^./, (l) => l.toUpperCase())} Esos días no se puede reservar.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-1">
          <p className="text-xs text-muted-foreground">Motivo</p>
          <p className="whitespace-pre-wrap break-words text-sm">{bloqueo.reason}</p>
        </div>
        {!sigue && !quitando && <p role="status" className="text-sm">Este bloqueo ya se quitó.</p>}
        {error && <p role="alert" className={CLASE_ERROR}>{error}</p>}
        <DialogFooter className="gap-2 sm:space-x-0">
          <Button variant="outline" onClick={onClose} disabled={quitando}>Cerrar</Button>
          {puedeQuitar && sigue && (
            <Button variant="destructive" disabled={quitando} onClick={() => void quitar()}>
              {quitando ? 'Quitando…' : 'Quitar bloqueo'}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
