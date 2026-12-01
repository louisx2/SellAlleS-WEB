'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { ExternalLink, Moon, Sun, Volume2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { useAuth } from '@/context/auth-provider';
import { usePermission } from '@/hooks/use-permission';
import { useToast } from '@/hooks/use-toast';
import { VENTANA_LISTOS_MS, useCocina, useRestauranteConfig, type TicketDeCocina } from '@/hooks/use-restaurante';
import { colorDelTiempo } from '@/lib/restaurante';
import { deshacerListo, marcarListo } from '@/lib/restaurante-api';
import { TicketCocina } from '@/components/restaurante/ticket-cocina';
import { ListosRecientes } from '@/components/restaurante/listos-recientes';


function leer(key: string): string | null {
  try { return localStorage.getItem(key); } catch { return null; }
}
function guardar(key: string, v: string) {
  try { localStorage.setItem(key, v); } catch { /* sin almacenamiento: no pasa nada */ }
}

/** Dos pitidos cortos con Web Audio, sin archivo. */
function pitar(ctx: AudioContext) {
  const t0 = ctx.currentTime;
  [880, 1175].forEach((f, i) => {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.value = f;
    const ini = t0 + i * 0.18;
    gain.gain.setValueAtTime(0.0001, ini);
    gain.gain.exponentialRampToValueAtTime(0.3, ini + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, ini + 0.15);
    osc.connect(gain).connect(ctx.destination);
    osc.start(ini);
    osc.stop(ini + 0.16);
  });
}

export default function CocinaClient() {
  const { appUser } = useAuth();
  const { toast } = useToast();
  const branchId = appUser?.activeBranchId ?? '';
  const canView = usePermission('restaurant-kitchen', 'view');
  const canEdit = usePermission('restaurant-kitchen', 'edit');
  const params = useSearchParams();
  const estacionUrl = params.get('estacion');

  const config = useRestauranteConfig(branchId);
  const [estacionId, setEstacionId] = useState<string>('');
  const [listoEstacion, setListoEstacion] = useState(false);

  // La estación sale de la URL; si no viene, de lo último que se eligió en esta sucursal.
  useEffect(() => {
    if (!branchId) return;
    setEstacionId(estacionUrl ?? leer(`cocina-estacion-${branchId}`) ?? '');
    setListoEstacion(true);
  }, [branchId, estacionUrl]);

  // Si la estación guardada ya no existe (o se desactivó), vuelve a "todas".
  const estaciones = useMemo(() => config.stations.filter((s) => s.isActive), [config.stations]);
  // Mientras la configuración carga se confía en el id guardado, para no pasar por «Todas».
  const estacionValida = estacionId && (config.loading || estaciones.some((s) => s.id === estacionId)) ? estacionId : '';
  const { tickets, loading, error, reload } = useCocina(listoEstacion && canView ? branchId : '', estacionValida || null);

  const elegirEstacion = (id: string) => {
    setEstacionId(id);
    guardar(`cocina-estacion-${branchId}`, id);
  };

  // Reloj: refresca los minutos cada 30 s.
  const [ahora, setAhora] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setAhora(Date.now()), 30_000);
    return () => clearInterval(t);
  }, []);

  // Modo oscuro opcional, solo de esta pantalla.
  const [oscuro, setOscuro] = useState(false);
  useEffect(() => { setOscuro(leer('cocina-oscuro') === '1'); }, []);
  const alternarOscuro = () => {
    guardar('cocina-oscuro', oscuro ? '0' : '1');
    setOscuro(!oscuro);
  };

  const lugares = useMemo(() => new Map(config.places.map((p) => [p.id, p.name])), [config.places]);
  const lugarDe = useCallback((t: TicketDeCocina) => {
    if (t.order.placeId) return lugares.get(t.order.placeId) ?? 'Mesa';
    return t.order.customerName || 'Sin mesa';
  }, [lugares]);

  // Platos recién marcados: se esconden al instante, sin esperar la recarga.
  const [ocultos, setOcultos] = useState<Set<string>>(new Set());
  const pendientes = useMemo(
    () => tickets.filter((t) => t.status === 'in_kitchen' && !ocultos.has(t.id)),
    [tickets, ocultos],
  );
  const listos = useMemo(
    () => tickets
      .filter((t) => t.status === 'ready' && t.readyAt && ahora - t.readyAt.getTime() <= VENTANA_LISTOS_MS)
      .sort((a, b) => (b.readyAt?.getTime() ?? 0) - (a.readyAt?.getTime() ?? 0)),
    [tickets, ahora],
  );

  // Sonido: solo para tickets que no estaban en la carga anterior, y solo tras
  // la primera interacción (los navegadores no dejan sonar antes).
  const audioRef = useRef<AudioContext | null>(null);
  const [sonido, setSonido] = useState(false);
  useEffect(() => {
    const activar = () => {
      if (audioRef.current) return;
      try {
        const Ctx = window.AudioContext || (window as any).webkitAudioContext;
        const ctx = new Ctx();
        void ctx.resume();
        audioRef.current = ctx;
        setSonido(true);
      } catch { /* sin audio */ }
    };
    window.addEventListener('pointerdown', activar);
    window.addEventListener('keydown', activar);
    return () => {
      window.removeEventListener('pointerdown', activar);
      window.removeEventListener('keydown', activar);
      // Los navegadores limitan los contextos vivos: se cierra al salir.
      void audioRef.current?.close().catch(() => {});
      audioRef.current = null;
    };
  }, []);

  const vistos = useRef<Set<string> | null>(null);
  const vistoCargando = useRef(false);
  useEffect(() => { vistos.current = null; vistoCargando.current = false; }, [branchId, estacionValida]);
  useEffect(() => {
    // Al cambiar de estación el hook aún trae lo viejo un instante: hasta ver
    // pasar la carga nueva no se toma la foto de partida.
    if (loading) { vistoCargando.current = true; return; }
    if (!vistoCargando.current) return;
    const ids = new Set(pendientes.map((t) => t.id));
    if (vistos.current && pendientes.some((t) => !vistos.current!.has(t.id)) && audioRef.current) {
      try { pitar(audioRef.current); } catch { /* ignorar */ }
    }
    vistos.current = ids;
  }, [pendientes, loading]);

  // Selección y último marcado (para Retroceso).
  const [seleccionId, setSeleccionId] = useState<string | null>(null);
  const ultimos = useRef<string[]>([]);
  const idxSel = pendientes.findIndex((t) => t.id === seleccionId);
  useEffect(() => {
    if (pendientes.length > 0 && idxSel < 0) setSeleccionId(pendientes[0].id);
    if (pendientes.length === 0 && seleccionId) setSeleccionId(null);
  }, [pendientes, idxSel, seleccionId]);

  const enVuelo = useRef<Set<string>>(new Set());
  const listosIds = useRef<Set<string>>(new Set());
  listosIds.current = new Set(listos.map((t) => t.id));

  const marcar = useCallback(async (id: string) => {
    if (!canEdit || enVuelo.current.has(id)) return;
    enVuelo.current.add(id);
    setOcultos((o) => new Set(o).add(id));
    try {
      const r = await marcarListo(id);
      if (!r.ok) {
        toast({ title: 'No se pudo marcar listo', description: r.error, variant: 'destructive' });
      } else {
        ultimos.current.push(id);
      }
    } finally {
      await reload();
      enVuelo.current.delete(id);
      setOcultos((o) => { const n = new Set(o); n.delete(id); return n; });
    }
  }, [canEdit, reload, toast]);

  const deshacer = useCallback(async (id: string) => {
    if (!canEdit || enVuelo.current.has(id)) return;
    enVuelo.current.add(id);
    try {
      const r = await deshacerListo(id);
      if (!r.ok) {
        toast({ title: 'No se pudo deshacer', description: r.error, variant: 'destructive' });
      } else {
        ultimos.current = ultimos.current.filter((x) => x !== id);
        // Volver a la cola no es un plato nuevo: que no suene.
        vistos.current?.add(id);
      }
    } finally {
      await reload();
      enVuelo.current.delete(id);
    }
  }, [canEdit, reload, toast]);

  // Teclado: flechas, Enter y Retroceso. No se captura dentro de campos.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      if (el && (['INPUT', 'SELECT', 'TEXTAREA'].includes(el.tagName) || el.isContentEditable)) return;
      if (e.altKey || e.ctrlKey || e.metaKey) return;
      // Un botón o enlace con el foco ya reacciona al Enter por su cuenta.
      if (e.key === 'Enter' && el && (el.tagName === 'BUTTON' || el.tagName === 'A')) return;
      if (e.repeat && (e.key === 'Enter' || e.key === 'Backspace')) return;
      if (e.key === 'ArrowRight' || e.key === 'ArrowDown') {
        if (pendientes.length === 0) return;
        e.preventDefault();
        setSeleccionId(pendientes[idxSel < 0 ? 0 : Math.min(pendientes.length - 1, idxSel + 1)].id);
      } else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
        if (pendientes.length === 0) return;
        e.preventDefault();
        setSeleccionId(pendientes[Math.max(0, idxSel - 1)].id);
      } else if (e.key === 'Enter') {
        if (idxSel >= 0) { e.preventDefault(); void marcar(pendientes[idxSel].id); }
      } else if (e.key === 'Backspace') {
        // Solo lo que sigue en «Listos recientes»: lo más viejo ya salió de la ventana.
        ultimos.current = ultimos.current.filter((x) => listosIds.current.has(x));
        const ultimo = ultimos.current[ultimos.current.length - 1];
        if (ultimo) { e.preventDefault(); void deshacer(ultimo); }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [pendientes, idxSel, marcar, deshacer]);

  useEffect(() => {
    if (!seleccionId) return;
    document.querySelector(`[data-ticket-id="${seleccionId}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [seleccionId]);

  const abrirOtraVentana = () => {
    const q = estacionValida ? `?estacion=${encodeURIComponent(estacionValida)}` : '';
    window.open(`/restaurante/cocina${q}`, `cocina-${branchId}`, 'popup');
  };

  if (!canView) {
    return <p className="text-sm text-muted-foreground">No tienes permiso para ver la cocina.</p>;
  }
  if (!branchId) {
    return <p className="text-sm text-muted-foreground">Elige una sucursal para ver la cocina.</p>;
  }

  return (
    <div className={oscuro ? 'dark' : ''}>
      <div className="min-h-[calc(100vh-6rem)] space-y-3 rounded-xl bg-background p-3 text-foreground">
        <div className="flex flex-wrap items-center gap-2">
          <h1 className="mr-2 text-2xl font-bold">Cocina</h1>
          <select
            aria-label="Estación"
            value={estacionValida}
            onChange={(e) => elegirEstacion(e.target.value)}
            className="h-10 rounded-md border bg-background px-3 text-base"
          >
            <option value="">Todas las estaciones</option>
            {estaciones.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
          <span className="text-sm text-muted-foreground">{pendientes.length} por preparar</span>
          <div className="ml-auto flex flex-wrap items-center gap-2">
            {!sonido && (
              <span className="inline-flex items-center gap-1 rounded-full bg-amber-100 px-3 py-1 text-xs font-medium text-amber-900">
                <Volume2 className="h-3.5 w-3.5" /> Toca la pantalla para activar el sonido
              </span>
            )}
            <Button variant="outline" size="sm" onClick={alternarOscuro}>
              {oscuro ? <Sun className="mr-1 h-4 w-4" /> : <Moon className="mr-1 h-4 w-4" />}
              {oscuro ? 'Claro' : 'Oscuro'}
            </Button>
            <Button variant="outline" size="sm" onClick={abrirOtraVentana}>
              <ExternalLink className="mr-1 h-4 w-4" /> Abrir en otra ventana
            </Button>
          </div>
        </div>

        {error && (
          <p role="alert" className="rounded-md border border-red-300 bg-red-50 px-3 py-2 text-sm text-red-800">{error}</p>
        )}

        <div className="flex flex-col gap-3 lg:flex-row">
          <div className="min-w-0 flex-1">
            {loading && tickets.length === 0 ? (
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3">
                <Skeleton className="h-48" /><Skeleton className="h-48" /><Skeleton className="h-48" />
              </div>
            ) : pendientes.length === 0 ? (
              <div className="flex h-64 items-center justify-center rounded-xl border border-dashed text-xl text-muted-foreground">
                Sin platos por preparar
              </div>
            ) : (
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3">
                {pendientes.map((t) => {
                  const min = Math.max(0, Math.floor((ahora - t.sentAt.getTime()) / 60000));
                  return (
                    <TicketCocina
                      key={t.id}
                      ticket={t}
                      lugar={lugarDe(t)}
                      minutos={min}
                      tono={colorDelTiempo(min, config.settings)}
                      seleccionado={t.id === seleccionId}
                      puedeMarcar={canEdit}
                      onSeleccionar={() => setSeleccionId(t.id)}
                      onMarcar={() => void marcar(t.id)}
                    />
                  );
                })}
              </div>
            )}
          </div>
          <ListosRecientes
            tickets={listos}
            lugarDe={lugarDe}
            puedeDeshacer={canEdit}
            onDeshacer={(id) => void deshacer(id)}
            ahora={ahora}
          />
        </div>
      </div>
    </div>
  );
}
