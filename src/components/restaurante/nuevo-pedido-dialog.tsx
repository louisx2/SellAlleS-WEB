'use client';

import { useEffect, useMemo, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from '@/components/ui/dialog';
import { useToast } from '@/hooks/use-toast';
import { useModules } from '@/context/modules-provider';
import { abrirPedido, habitacionesParaCargar } from '@/lib/restaurante-api';
import { ORDER_TYPE_LABEL, textoDeHabitacion, tiposDisponibles, type HabitacionParaCargar } from '@/lib/restaurante';
import type {
  RestaurantOrder, RestaurantOrderType, RestaurantPlace, RestaurantSettings, RestaurantStaff, RestaurantZone,
} from '@/lib/types';

// Dentro de diálogos va <select> nativo (el Select de Radix congela la página aquí).
export const SELECT_CLASS =
  'flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm ring-offset-background focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50';

const SIN_CAMARERO = '';

type Props = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  branchId: string;
  settings: RestaurantSettings;
  zones: RestaurantZone[];
  places: RestaurantPlace[];
  staff: RestaurantStaff[];
  /** Mesas que ya tienen una cuenta abierta (no se pueden elegir). */
  ocupadas: Set<string>;
  /** Mesa elegida desde el mapa. */
  initialPlaceId?: string | null;
  /** Ficha de personal enlazada al usuario que abre (viene elegida). */
  defaultStaffId?: string | null;
  onCreated: (order: RestaurantOrder) => void;
};

export function NuevoPedidoDialog({
  open, onOpenChange, branchId, settings, zones, places, staff, ocupadas, initialPlaceId, defaultStaffId, onCreated,
}: Props) {
  const { toast } = useToast();
  const conHotel = useModules().isModuleEnabled('hotel');
  const tipos = useMemo(() => tiposDisponibles(settings, conHotel), [settings, conHotel]);
  const [tipo, setTipo] = useState<RestaurantOrderType | ''>('');
  const [placeId, setPlaceId] = useState('');
  const [nombre, setNombre] = useState('');
  const [telefono, setTelefono] = useState('');
  const [staffId, setStaffId] = useState(SIN_CAMARERO);
  const [busy, setBusy] = useState(false);
  // Servicio al cuarto: null = cargando las habitaciones.
  const [habitaciones, setHabitaciones] = useState<HabitacionParaCargar[] | null>(null);
  const [errorHabitaciones, setErrorHabitaciones] = useState<string | null>(null);
  const [stayId, setStayId] = useState('');
  const [intento, setIntento] = useState(0);
  const esCuarto = tipo === 'room';

  const activos = useMemo(() => staff.filter((s) => s.isActive), [staff]);
  const mesas = useMemo(() => {
    const zona = new Map(zones.map((z) => [z.id, z.name]));
    return places
      .filter((p) => p.isActive)
      .map((p) => ({ ...p, zona: p.zoneId ? zona.get(p.zoneId) : undefined }));
  }, [places, zones]);

  // Cada vez que se abre, arranca limpio (con la mesa del mapa y el camarero del usuario).
  useEffect(() => {
    if (!open) return;
    const conMesa = !!initialPlaceId && tipos.includes('table');
    setTipo(conMesa ? 'table' : (tipos.find((t) => t !== 'table') ?? tipos[0] ?? ''));
    setPlaceId(conMesa ? initialPlaceId! : '');
    setNombre('');
    setTelefono('');
    const enlazado = defaultStaffId && activos.some((s) => s.id === defaultStaffId) ? defaultStaffId : SIN_CAMARERO;
    setStaffId(enlazado);
    setStayId('');
    setBusy(false);
    // Solo al abrir: si la lista de personal se recarga no se pisa lo elegido.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  // Las habitaciones se piden al elegir «Habitación», y de nuevo si abrir falla (pudo salir).
  useEffect(() => {
    if (!open || !esCuarto) return;
    let viejo = false;
    setHabitaciones(null);
    setErrorHabitaciones(null);
    void habitacionesParaCargar(branchId).then((r) => {
      if (viejo) return;
      if (r.ok) setHabitaciones(r.data); else setErrorHabitaciones(r.error);
    });
    return () => { viejo = true; };
  }, [open, esCuarto, branchId, intento]);
  const elegida = habitaciones?.find((h) => h.stayId === stayId);

  const esMesa = tipo === 'table';

  const abrir = async () => {
    if (!tipo) return;
    if (esMesa && !placeId) { toast({ title: 'Elige la mesa', variant: 'destructive' }); return; }
    if (esCuarto && !elegida) { toast({ title: 'Elige la habitación', variant: 'destructive' }); return; }
    setBusy(true);
    const r = await abrirPedido({
      branchId,
      orderType: tipo,
      placeId: esMesa ? placeId : null,
      customerName: esMesa || esCuarto ? null : nombre.trim() || null,
      customerPhone: esMesa || esCuarto ? null : telefono.trim() || null,
      staffId: staffId || null,
      hotelStayId: esCuarto ? elegida!.stayId : null,
    });
    setBusy(false);
    if (!r.ok) {
      toast({ title: 'No se pudo abrir el pedido', description: r.error, variant: 'destructive' });
      if (esCuarto) setIntento((n) => n + 1);
      return;
    }
    onOpenChange(false);
    onCreated(r.data);
  };

  return (
    <Dialog open={open} onOpenChange={(o) => !busy && onOpenChange(o)}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Nuevo pedido</DialogTitle>
          <DialogDescription>Elige cómo es el pedido y quién lo atiende.</DialogDescription>
        </DialogHeader>

        {tipos.length === 0 ? (
          <p className="text-sm text-muted-foreground">No hay tipos de pedido activos. Actívalos en Configuración del restaurante.</p>
        ) : (
          <form
            id="nuevo-pedido"
            className="space-y-4"
            onSubmit={(e) => { e.preventDefault(); void abrir(); }}
          >
            <div className="space-y-2">
              <Label>Tipo</Label>
              <div className="grid grid-cols-2 gap-2">
                {tipos.map((t) => (
                  <button
                    key={t}
                    type="button"
                    onClick={() => setTipo(t)}
                    className={`min-h-11 rounded-md border px-3 py-2 text-sm font-medium ${tipo === t ? 'border-primary bg-primary/10 text-primary' : 'hover:bg-muted'}`}
                    aria-pressed={tipo === t}
                  >
                    {ORDER_TYPE_LABEL[t]}
                  </button>
                ))}
              </div>
            </div>

            {esMesa ? (
              <div className="space-y-2">
                <Label htmlFor="np-mesa">Mesa</Label>
                <select id="np-mesa" className={SELECT_CLASS} value={placeId} onChange={(e) => setPlaceId(e.target.value)}>
                  <option value="">Elige la mesa…</option>
                  {mesas.map((m) => (
                    <option key={m.id} value={m.id} disabled={ocupadas.has(m.id)}>
                      {m.zona ? `${m.zona} · ` : ''}{m.name}{ocupadas.has(m.id) ? ' (ocupada)' : ''}
                    </option>
                  ))}
                </select>
              </div>
            ) : esCuarto ? (
              <div className="space-y-2">
                <Label htmlFor="np-habitacion">Habitación</Label>
                {errorHabitaciones ? (
                  <div role="alert" className="flex flex-wrap items-center justify-between gap-2 text-sm text-destructive">
                    <span>{errorHabitaciones}</span>
                    <Button type="button" variant="outline" size="sm" onClick={() => setIntento((n) => n + 1)}>Reintentar</Button>
                  </div>
                ) : habitaciones && habitaciones.length === 0 ? (
                  <p className="text-sm text-muted-foreground">No hay habitaciones ocupadas que acepten cargos.</p>
                ) : (
                  <select id="np-habitacion" className={SELECT_CLASS} value={elegida?.stayId ?? ''} disabled={!habitaciones} onChange={(e) => setStayId(e.target.value)}>
                    <option value="">{habitaciones ? 'Elige la habitación…' : 'Cargando…'}</option>
                    {habitaciones?.map((h) => <option key={h.stayId} value={h.stayId}>{textoDeHabitacion(h)}</option>)}
                  </select>
                )}
              </div>
            ) : (
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-2">
                  <Label htmlFor="np-nombre">Nombre</Label>
                  <Input id="np-nombre" value={nombre} onChange={(e) => setNombre(e.target.value)} placeholder="Opcional" autoComplete="off" />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="np-tel">Teléfono</Label>
                  <Input id="np-tel" type="tel" inputMode="tel" value={telefono} onChange={(e) => setTelefono(e.target.value)} placeholder="Opcional" autoComplete="off" />
                </div>
              </div>
            )}

            <div className="space-y-2">
              <Label htmlFor="np-camarero">Camarero</Label>
              <select id="np-camarero" className={SELECT_CLASS} value={staffId} onChange={(e) => setStaffId(e.target.value)}>
                <option value={SIN_CAMARERO}>Sin camarero</option>
                {activos.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
              </select>
            </div>
          </form>
        )}

        <DialogFooter className="gap-2">
          <Button type="button" variant="outline" disabled={busy} onClick={() => onOpenChange(false)}>Cerrar</Button>
          {tipos.length > 0 && (
            <Button type="submit" form="nuevo-pedido" disabled={busy || !tipo || (esMesa && !placeId) || (esCuarto && !elegida)}>
              {busy ? 'Abriendo…' : 'Abrir pedido'}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
