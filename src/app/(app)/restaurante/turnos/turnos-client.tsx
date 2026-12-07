'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { Maximize, Minimize, Volume2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useAuth } from '@/context/auth-provider';
import { usePermission } from '@/hooks/use-permission';
import { useSonido } from '@/hooks/use-sonido';
import { usePedidos } from '@/hooks/use-restaurante';
import { fechaDeNegocio, turnosDePedidos, type Turno } from '@/lib/restaurante';

const PARPADEO_MS = 10_000;
/** Cada cuánto se mira la hora: el día nuevo a la medianoche y el corte de 3 horas de lo de anoche. */
const RELOJ_MS = 30_000;

function Tarjeta({ turno, parpadea, listo }: { turno: Turno; parpadea: boolean; listo: boolean }) {
  return (
    <div
      className={`rounded-2xl border-4 px-4 py-5 text-center ${
        listo ? 'border-emerald-500 bg-emerald-50 text-emerald-900' : 'border-amber-400 bg-amber-50 text-amber-900'
      } ${parpadea ? 'turno-parpadeo' : ''}`}
    >
      <div className="text-6xl font-extrabold leading-none sm:text-7xl">#{turno.numero}</div>
      {turno.nombre && <div className="mt-2 truncate text-2xl font-semibold sm:text-3xl">{turno.nombre}</div>}
    </div>
  );
}

function Columna({ titulo, turnos, listo, parpadeando }: { titulo: string; turnos: Turno[]; listo: boolean; parpadeando: Set<string> }) {
  return (
    <section className="min-w-0 flex-1 rounded-2xl border bg-card p-4">
      <h2 className={`mb-4 text-center text-3xl font-bold sm:text-4xl ${listo ? 'text-emerald-700' : 'text-amber-700'}`}>{titulo}</h2>
      {turnos.length === 0 ? (
        <div className="flex h-40 items-center justify-center text-5xl text-muted-foreground">—</div>
      ) : (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 2xl:grid-cols-3">
          {turnos.map((t) => (
            <Tarjeta key={t.orderId} turno={t} listo={listo} parpadea={parpadeando.has(t.orderId)} />
          ))}
        </div>
      )}
    </section>
  );
}

export default function TurnosClient() {
  const { appUser } = useAuth();
  const branchId = appUser?.activeBranchId ?? '';
  const canView = usePermission('restaurant-kitchen', 'view');
  const efectiva = canView ? branchId : '';
  const { orders, itemsByOrder, loading, error } = usePedidos(efectiva);
  const { activo: sonido, pitar } = useSonido();

  // Los turnos de hoy, y de anoche solo los de las últimas 3 horas: la pantalla queda
  // prendida toda la noche y el número se repite cada día.
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), RELOJ_MS);
    return () => clearInterval(t);
  }, []);

  const { preparando, listos } = useMemo(
    () => turnosDePedidos(orders, itemsByOrder, fechaDeNegocio(new Date(now)), new Date(now)),
    [orders, itemsByOrder, now],
  );

  // «Pasó a listo»: estaba fuera de «listos» en la carga anterior de esta misma
  // sucursal. La primera carga de una sucursal solo toma la foto de partida.
  const previos = useRef<Set<string> | null>(null);
  const cargando = useRef(false);
  const [parpadeando, setParpadeando] = useState<Set<string>>(new Set());
  const timers = useRef<ReturnType<typeof setTimeout>[]>([]);

  useEffect(() => {
    previos.current = null;
    cargando.current = false;
    setParpadeando(new Set());
  }, [efectiva]);

  useEffect(() => () => { timers.current.forEach(clearTimeout); }, []);

  useEffect(() => {
    // Al cambiar de sucursal el hook trae lo viejo un instante: hasta ver pasar
    // la carga nueva no se toma la foto de partida.
    if (!efectiva) return;
    if (loading) { cargando.current = true; return; }
    if (!cargando.current) return;
    const ids = new Set(listos.map((t) => t.orderId));
    if (previos.current) {
      const nuevos = [...ids].filter((id) => !previos.current!.has(id));
      if (nuevos.length > 0) {
        pitar();
        setParpadeando((p) => new Set([...p, ...nuevos]));
        timers.current.push(setTimeout(() => {
          setParpadeando((p) => { const n = new Set(p); nuevos.forEach((id) => n.delete(id)); return n; });
        }, PARPADEO_MS));
      }
    }
    previos.current = ids;
  }, [listos, loading, pitar, efectiva]);

  // Pantalla completa.
  const raiz = useRef<HTMLDivElement>(null);
  const [soportaCompleta, setSoportaCompleta] = useState(false);
  const [enCompleta, setEnCompleta] = useState(false);
  useEffect(() => {
    setSoportaCompleta(typeof document !== 'undefined' && !!document.documentElement.requestFullscreen);
    const onChange = () => setEnCompleta(!!document.fullscreenElement);
    document.addEventListener('fullscreenchange', onChange);
    return () => document.removeEventListener('fullscreenchange', onChange);
  }, []);
  const alternarCompleta = () => {
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    else (raiz.current ?? document.documentElement).requestFullscreen?.()?.catch(() => {});
  };

  if (!canView) {
    return <p className="text-sm text-muted-foreground">No tienes permiso para ver la pantalla de turnos.</p>;
  }
  if (!branchId) {
    return <p className="text-sm text-muted-foreground">Elige una sucursal para ver la pantalla de turnos.</p>;
  }

  return (
    <div ref={raiz} className="min-h-[calc(100vh-6rem)] space-y-4 bg-background p-3 text-foreground">
      <style>{`
        @keyframes turno-parpadeo { 0%, 100% { opacity: 1; transform: scale(1); } 50% { opacity: 0.35; transform: scale(1.04); } }
        .turno-parpadeo { animation: turno-parpadeo 0.8s ease-in-out infinite; }
      `}</style>
      <div className="flex flex-wrap items-center gap-2">
        <h1 className="mr-2 text-2xl font-bold">Pantalla de turnos</h1>
        <div className="ml-auto flex flex-wrap items-center gap-2">
          {!sonido && (
            <span className="inline-flex items-center gap-1 rounded-full bg-amber-100 px-3 py-1 text-xs font-medium text-amber-900">
              <Volume2 className="h-3.5 w-3.5" /> Toca la pantalla para activar el sonido
            </span>
          )}
          {soportaCompleta && (
            <Button variant="outline" size="sm" onClick={alternarCompleta}>
              {enCompleta ? <Minimize className="mr-1 h-4 w-4" /> : <Maximize className="mr-1 h-4 w-4" />}
              {enCompleta ? 'Salir de pantalla completa' : 'Pantalla completa'}
            </Button>
          )}
        </div>
      </div>

      {error && (
        <p role="alert" className="rounded-md border border-red-300 bg-red-50 px-3 py-2 text-sm text-red-800">{error}</p>
      )}

      <div className="flex flex-col gap-4 lg:flex-row">
        <Columna titulo="Preparando" turnos={preparando} listo={false} parpadeando={parpadeando} />
        <Columna titulo="Listo para recoger" turnos={listos} listo parpadeando={parpadeando} />
      </div>
    </div>
  );
}
