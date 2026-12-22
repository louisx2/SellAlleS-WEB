'use client';

import { memo, useMemo, useState } from 'react';
import { Button } from '@/components/ui/button';
import {
  accionDeHabitacion, conteos, estadoDeHabitacion, nombreDePiso, pisosDelMapa, seccionesDelMapa,
  type AccionDeHabitacion, type ClaveEstado, type GrupoDeHabitacion,
} from '@/lib/hotel';
import { conteosDelDia, horaDe, ocupadaHasta, reservaDeHoy, reservaEnEspera } from '@/lib/hotel-reservas';
import { cn } from '@/lib/utils';
import type { HotelReservation, HotelRoom, HotelRoomType, HotelSettings, HotelStay, SaldoDeEstadia } from '@/lib/types';
import { CLASE_SELECT } from './campos';
import { useAhora } from './use-ahora';

const ESTILO: Record<ClaveEstado, string> = {
  libre: 'border-emerald-600 bg-emerald-50 text-emerald-950 dark:border-emerald-500 dark:bg-emerald-950 dark:text-emerald-50',
  ocupada: 'border-blue-600 bg-blue-50 text-blue-950 dark:border-blue-400 dark:bg-blue-950 dark:text-blue-50',
  'por-vencer': 'border-amber-500 bg-amber-50 text-amber-950 dark:border-amber-400 dark:bg-amber-950 dark:text-amber-50',
  pasada: 'border-red-600 bg-red-100 text-red-950 dark:border-red-400 dark:bg-red-950 dark:text-red-50',
  limpiar: 'border-violet-600 bg-violet-50 text-violet-950 dark:border-violet-400 dark:bg-violet-950 dark:text-violet-50',
  fuera: 'border-dashed border-muted-foreground/60 bg-muted text-foreground',
};

// El color solo no dice nada a quien no lo distingue: cada tarjeta lleva además su palabra.
const PALABRA: Record<ClaveEstado, string> = {
  libre: 'Libre', ocupada: 'Ocupada', 'por-vencer': 'Por vencer', pasada: 'Se pasó de la hora', limpiar: 'Limpiar', fuera: 'Fuera de servicio',
};

const QUE_HACE: Record<AccionDeHabitacion, string> = {
  entrada: 'Dar entrada', estadia: 'Abrir la estadía', limpieza: 'Cambiar la limpieza', motivo: 'Ver el motivo',
};

const GRUPOS: { grupo: GrupoDeHabitacion; texto: string; punto: string; cuantas: 'libres' | 'ocupadas' | 'porLimpiar' | 'fuera' }[] = [
  { grupo: 'libre', texto: 'Libres', punto: 'bg-emerald-600', cuantas: 'libres' },
  { grupo: 'ocupada', texto: 'Ocupadas', punto: 'bg-blue-600', cuantas: 'ocupadas' },
  { grupo: 'limpiar', texto: 'Por limpiar', punto: 'bg-violet-600', cuantas: 'porLimpiar' },
  { grupo: 'fuera', texto: 'Fuera de servicio', punto: 'bg-muted-foreground', cuantas: 'fuera' },
];

/** `stayId`, si está ocupada y se puede ver su estadía. */
type AlTocar = (roomId: string, accion: AccionDeHabitacion, stayId?: string) => void;

// Solo datos sueltos: así, cuando el reloj avanza, se repinta la tarjeta que cambió y no las 60.
const Tarjeta = memo(function Tarjeta({ roomId, nombre, tipo, clave, titulo, detalle, porCobrar, reservada, espera, actualizando, accion, onTocar, stayId }: {
  roomId: string; stayId?: string; nombre: string; tipo: string; clave: ClaveEstado; titulo: string; detalle: string;
  porCobrar: boolean;
  /** «Reservada · 3:00 p. m.», en una libre que tiene reserva hoy. */
  reservada?: string;
  /** «Reserva R-1 en espera»: quien está no ha salido y la que viene no cabe. */
  espera?: string;
  /** Se acaba de cambiar aquí y el mapa todavía no lo ha vuelto a leer. */
  actualizando: boolean;
  accion: AccionDeHabitacion | null;
  onTocar: AlTocar;
}) {
  const linea = actualizando ? 'Actualizando…' : clave === 'por-vencer' ? `${PALABRA[clave]} · ${detalle}` : detalle;
  const dicho = [
    `Habitación ${nombre}`, tipo, PALABRA[clave], titulo !== PALABRA[clave] && titulo, detalle,
    reservada, espera, porCobrar && 'Por cobrar', accion && QUE_HACE[accion],
  ].filter(Boolean).join(', ');
  return (
    <button
      type="button"
      disabled={!accion || actualizando}
      aria-label={dicho}
      onClick={() => accion && onTocar(roomId, accion, stayId)}
      className={cn(
        'flex min-h-24 w-full min-w-0 flex-col items-start gap-0.5 rounded-lg border-2 p-2.5 text-left transition',
        'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2',
        'active:scale-[0.98] disabled:cursor-default disabled:active:scale-100',
        ESTILO[clave], actualizando && 'opacity-60',
      )}
    >
      <span className="w-full break-words text-base font-bold leading-tight">{nombre}</span>
      <span className="w-full truncate text-xs opacity-80">{tipo}</span>
      <span className="line-clamp-2 w-full break-words text-sm font-medium leading-tight">{titulo}</span>
      {linea && <span className="line-clamp-2 w-full break-words text-xs">{linea}</span>}
      {reservada && <span className="w-full break-words text-xs font-semibold">{reservada}</span>}
      {espera && <span className="mt-0.5 max-w-full break-words rounded bg-red-600 px-1.5 text-[11px] font-semibold text-white">{espera}</span>}
      {porCobrar && <span className="mt-0.5 rounded bg-amber-300 px-1.5 text-[11px] font-semibold text-amber-950">Por cobrar</span>}
    </button>
  );
});

function Filtro({ activo, onClick, children }: { activo: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      aria-pressed={activo}
      onClick={onClick}
      className={cn(
        'inline-flex h-9 items-center gap-1.5 rounded-full border px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
        activo ? 'border-primary bg-primary font-semibold text-primary-foreground' : 'border-input bg-background hover:bg-accent hover:text-accent-foreground',
      )}
    >
      {children}
    </button>
  );
}

/** Las habitaciones activas por piso, con sus conteos, que también son el filtro. Quien no ve las
 *  estadías (limpieza) recibe `stays` y `saldos` vacíos: ni nombres ni dinero. */
export function MapaHabitaciones({ rooms, types, stays, saldos, reservas, ajustes, puede, actualizando, onTocar }: {
  rooms: HotelRoom[];
  types: HotelRoomType[];
  stays: Map<string, HotelStay>;
  saldos: Map<string, SaldoDeEstadia>;
  /** undefined mientras no se sepan, o si este rol no las ve: ni conteos del día ni avisos. */
  reservas: HotelReservation[] | undefined;
  ajustes: HotelSettings;
  puede: { ver: boolean; crear: boolean; marcar: boolean };
  actualizando: ReadonlySet<string>;
  /** Estable entre repintados, para que las tarjetas no se repinten todas. */
  onTocar: AlTocar;
}) {
  const ahora = useAhora(30_000, stays);
  const [pisoEscogido, setPiso] = useState<string | null>(null);
  const [grupo, setGrupo] = useState<GrupoDeHabitacion | null>(null);

  const pisos = useMemo(() => pisosDelMapa(rooms), [rooms]);
  // El piso escogido pudo quedarse sin habitaciones.
  const piso = pisoEscogido != null && pisos.includes(pisoEscogido) ? pisoEscogido : null;
  const secciones = useMemo(() => seccionesDelMapa(rooms, { piso, grupo }), [rooms, piso, grupo]);
  const cuenta = useMemo(() => conteos(piso == null ? rooms : rooms.filter((h) => (h.floor ?? '') === piso)), [rooms, piso]);
  const nombreDelTipo = useMemo(() => new Map(types.map((t) => [t.id, t.name])), [types]);
  const delDia = reservas && conteosDelDia({ reservas, stays: [...stays.values()], ahora });
  const tituloDelPiso = (p: string) => (p ? nombreDePiso(p) : 'Sin piso');

  return (
    <div className="space-y-4">
      {delDia && (
        <p className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
          <span>Llegan hoy <span className="font-semibold tabular-nums">{delDia.lleganHoy}</span></span>
          <span>Salen hoy <span className="font-semibold tabular-nums">{delDia.salenHoy}</span></span>
        </p>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <div role="group" aria-label="Filtrar por estado" className="flex flex-wrap gap-2">
          <Filtro activo={grupo == null} onClick={() => setGrupo(null)}>
            Todas <span className="tabular-nums">{cuenta.libres + cuenta.ocupadas + cuenta.porLimpiar + cuenta.fuera}</span>
          </Filtro>
          {GRUPOS.filter((g) => g.grupo !== 'fuera' || cuenta.fuera > 0 || grupo === 'fuera').map((g) => (
            <Filtro key={g.grupo} activo={grupo === g.grupo} onClick={() => setGrupo(grupo === g.grupo ? null : g.grupo)}>
              <span aria-hidden className={cn('h-2.5 w-2.5 rounded-full ring-1 ring-background', g.punto)} />
              {g.texto} <span className="tabular-nums">{cuenta[g.cuantas]}</span>
            </Filtro>
          ))}
        </div>
        {pisos.length > 1 && (
          <select
            aria-label="Piso"
            className={cn(CLASE_SELECT, 'h-9 w-auto max-w-full py-1')}
            // «t» es todos: el piso puede ser '' (habitaciones sin piso).
            value={piso == null ? 't' : `p${piso}`}
            onChange={(e) => setPiso(e.target.value === 't' ? null : e.target.value.slice(1))}
          >
            <option value="t">Todos los pisos</option>
            {pisos.map((p) => <option key={p} value={`p${p}`}>{tituloDelPiso(p)}</option>)}
          </select>
        )}
      </div>

      {secciones.length === 0 && (
        <div className="flex flex-wrap items-center gap-3 text-sm text-muted-foreground">
          <p>Ahora mismo no hay ninguna habitación con ese filtro.</p>
          <Button size="sm" variant="outline" onClick={() => { setPiso(null); setGrupo(null); }}>Ver todas</Button>
        </div>
      )}
      {secciones.map((s) => (
        <section key={s.piso} className="space-y-2">
          {/* Un hotel que no usa pisos no necesita el rótulo. */}
          {(s.piso || pisos.length > 1) && <h2 className="break-words text-sm font-semibold text-muted-foreground">{tituloDelPiso(s.piso)}</h2>}
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-5 xl:grid-cols-6">
            {s.rooms.map((room) => {
              const stay = stays.get(room.id) ?? null;
              const e = estadoDeHabitacion({ room, stay, ahora, ajustes });
              const saldo = room.status === 'occupied' && stay ? saldos.get(stay.id) : undefined;
              const deHoy = reservas && e.clave === 'libre' ? reservaDeHoy(reservas, room.id, ahora) : undefined;
              const enEspera = reservas && stay ? reservaEnEspera(reservas, room.id, ocupadaHasta(stay, ahora), ahora) : undefined;
              return (
                <Tarjeta
                  key={room.id}
                  roomId={room.id}
                  stayId={stay?.id}
                  nombre={room.name}
                  tipo={nombreDelTipo.get(room.typeId) ?? ''}
                  clave={e.clave}
                  titulo={e.titulo}
                  detalle={e.detalle}
                  // Sin monto: el saldo va antes de impuestos y no sería el de la factura.
                  porCobrar={!!saldo && (saldo.pending > 0 || saldo.extraRunning)}
                  reservada={deHoy && `Reservada · ${horaDe(deHoy.arrivesAt)}`}
                  espera={enEspera && `Reserva R-${enEspera.number} en espera`}
                  actualizando={actualizando.has(room.id)}
                  accion={accionDeHabitacion(e.clave, !!stay, puede)}
                  onTocar={onTocar}
                />
              );
            })}
          </div>
        </section>
      ))}
    </div>
  );
}
