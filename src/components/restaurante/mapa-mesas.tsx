'use client';

import { useMemo, useState } from 'react';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { estadoDeLaMesa, estadoDelPedidoEnTexto } from '@/lib/restaurante';
import type { AvisosMesa } from '@/lib/restaurante-qr';
import type { RestaurantOrder, RestaurantOrderItem, RestaurantPlace, RestaurantZone } from '@/lib/types';

const ESTILO: Record<'free' | 'busy' | 'ready', string> = {
  free: 'border-muted-foreground/20 bg-muted text-muted-foreground',
  busy: 'border-blue-600 bg-blue-600 text-white',
  ready: 'border-green-600 bg-green-600 text-white',
};

const ESTADO_LABEL: Record<'free' | 'busy' | 'ready', string> = {
  free: 'Libre',
  busy: 'Ocupada',
  ready: 'Con platos listos',
};

type Props = {
  zones: RestaurantZone[];
  places: RestaurantPlace[];
  /** Pedidos activos de la sucursal (usePedidos). */
  orders: RestaurantOrder[];
  itemsByOrder: Map<string, RestaurantOrderItem[]>;
  /** id del pedido → número de habitación (usePedidos). */
  habitaciones: Map<string, string>;
  /** Para los minutos que lleva ocupada (se refresca desde la página). */
  now: number;
  /** Puede abrir pedidos (tocar una mesa libre). */
  canCreate: boolean;
  onFree: (place: RestaurantPlace) => void;
  onOpenOrder: (orderId: string) => void;
  /** Solicitudes del QR por mesa: aro ámbar y etiqueta corta. */
  avisos?: Map<string, AvisosMesa>;
};

/**
 * Mapa de mesas por zona. Una mesa puede tener a la vez su cuenta abierta y un
 * pedido ya cobrado (cobrar al pedir) o cargado a una habitación con platos por entregar: el color sale de
 * todos los platos vivos de la mesa, y al tocarla se abre la cuenta abierta; si
 * no hay, el pedido más reciente, o se pregunta cuál si hay varios.
 */
export function MapaMesas({ zones, places, orders, itemsByOrder, habitaciones, now, canCreate, onFree, onOpenOrder, avisos }: Props) {
  const [elegir, setElegir] = useState<{ place: RestaurantPlace; orders: RestaurantOrder[] } | null>(null);

  const porMesa = useMemo(() => {
    const m = new Map<string, RestaurantOrder[]>();
    for (const o of orders) {
      for (const id of [...(o.placeId ? [o.placeId] : []), ...o.joinedPlaceIds]) {
        const l = m.get(id);
        if (l) l.push(o); else m.set(id, [o]);
      }
    }
    return m;
  }, [orders]);

  const secciones = useMemo(() => {
    const activas = places.filter((p) => p.isActive);
    const lista: { id: string; name: string; places: RestaurantPlace[] }[] = [];
    for (const z of [...zones].sort((a, b) => a.position - b.position)) {
      const ps = activas.filter((p) => p.zoneId === z.id);
      if (ps.length) lista.push({ id: z.id, name: z.name, places: ps });
    }
    const zonaIds = new Set(zones.map((z) => z.id));
    const sueltas = activas.filter((p) => !p.zoneId || !zonaIds.has(p.zoneId));
    if (sueltas.length) lista.push({ id: 'sin-zona', name: lista.length ? 'Sin zona' : 'Mesas', places: sueltas });
    return lista;
  }, [zones, places]);

  if (secciones.length === 0) {
    return <p className="text-sm text-muted-foreground">No hay mesas. Créalas en Configuración del restaurante.</p>;
  }

  const tocar = (place: RestaurantPlace) => {
    const suyos = porMesa.get(place.id) ?? [];
    if (suyos.length === 0) {
      if (canCreate) onFree(place);
      return;
    }
    const abierta = suyos.find((o) => o.status === 'open');
    if (abierta) { onOpenOrder(abierta.id); return; }
    if (suyos.length === 1) { onOpenOrder(suyos[0].id); return; }
    setElegir({ place, orders: [...suyos].sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime()) });
  };

  return (
    <div className="space-y-4">
      {secciones.map((s) => (
        <section key={s.id} className="space-y-2">
          <h2 className="text-sm font-semibold text-muted-foreground">{s.name}</h2>
          <div className="grid grid-cols-3 gap-2 sm:grid-cols-5 lg:grid-cols-8">
            {s.places.map((p) => {
              const suyos = porMesa.get(p.id) ?? [];
              const items = suyos.flatMap((o) => itemsByOrder.get(o.id) ?? []);
              const estado = estadoDeLaMesa(suyos.length ? { activo: true, items } : null);
              const desde = suyos.length ? Math.min(...suyos.map((o) => o.createdAt.getTime())) : null;
              const minutos = desde != null ? Math.max(0, Math.floor((now - desde) / 60_000)) : null;
              const aviso = avisos?.get(p.id);
              // Mesa unida a la cuenta de otra: «con Mesa 3» (el aviso del QR tiene prioridad).
              const unidaA = suyos.find((o) => o.status === 'open' && o.placeId !== p.id && o.joinedPlaceIds.includes(p.id));
              const conMesa = unidaA?.placeId ? `con ${places.find((x) => x.id === unidaA.placeId)?.name ?? 'otra mesa'}` : null;
              const etiqueta = aviso ? (aviso.pedidos > 0 ? 'Pedido QR' : aviso.cuenta ? 'Cuenta' : aviso.camarero ? 'Camarero' : null) : null;
              const textoEtiqueta = etiqueta ?? conMesa;
              const deshabilitada = estado === 'free' && !canCreate;
              return (
                <button
                  key={p.id}
                  type="button"
                  disabled={deshabilitada}
                  onClick={() => tocar(p)}
                  aria-label={`${p.name}: ${ESTADO_LABEL[estado]}${etiqueta ? `, ${etiqueta}` : ''}`}
                  className={`flex min-h-[4.5rem] flex-col items-center justify-center rounded-lg border-2 px-2 py-2 text-center transition active:scale-95 disabled:cursor-default disabled:active:scale-100 ${ESTILO[estado]}${etiqueta ? ' ring-4 ring-amber-400' : ''}`}
                >
                  <span className="line-clamp-2 text-sm font-semibold leading-tight">{p.name}</span>
                  {minutos != null && <span className="mt-0.5 text-xs opacity-90">{minutos} min</span>}
                  {etiqueta
                    ? <span className="mt-0.5 rounded bg-amber-400 px-1.5 text-[11px] font-semibold text-amber-950">{etiqueta}</span>
                    : conMesa && <span className="mt-0.5 line-clamp-1 text-[11px] font-medium opacity-90">{textoEtiqueta}</span>}
                  {estado === 'ready' && <span className="text-[11px] font-medium">Listo</span>}
                </button>
              );
            })}
          </div>
        </section>
      ))}
      <div className="flex flex-wrap gap-3 text-xs text-muted-foreground">
        {(['free', 'busy', 'ready'] as const).map((e) => (
          <span key={e} className="flex items-center gap-1.5">
            <span className={`inline-block h-3 w-3 rounded-sm border ${ESTILO[e]}`} /> {ESTADO_LABEL[e]}
          </span>
        ))}
      </div>

      <Dialog open={!!elegir} onOpenChange={(o) => !o && setElegir(null)}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>{elegir?.place.name}</DialogTitle>
            <DialogDescription>Esta mesa tiene varios pedidos activos. ¿Cuál abres?</DialogDescription>
          </DialogHeader>
          <div className="grid gap-2">
            {elegir?.orders.map((o) => (
              <button
                key={o.id}
                type="button"
                className="flex min-h-11 items-center justify-between rounded-md border px-3 py-2 text-left text-sm hover:bg-muted"
                onClick={() => { setElegir(null); onOpenOrder(o.id); }}
              >
                <span className="font-medium">Pedido #{o.number}</span>
                <span className="text-xs text-muted-foreground">
                  {estadoDelPedidoEnTexto(o.status, habitaciones.get(o.id))} · {Math.max(0, Math.floor((now - o.createdAt.getTime()) / 60_000))} min
                </span>
              </button>
            ))}
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
