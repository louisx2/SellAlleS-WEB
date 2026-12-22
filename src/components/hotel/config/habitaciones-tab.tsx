'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from '@/components/ui/dialog';
import { Pencil, Plus } from 'lucide-react';
import { useToast } from '@/hooks/use-toast';
import { nombreDePiso } from '@/lib/hotel';
import { agregarHabitaciones, guardarHabitacion, type DatosDeHabitacion } from '@/lib/hotel-api';
import type { useHotel } from '@/hooks/use-hotel';
import type { HotelRoom, HotelRoomType } from '@/lib/types';
import { CLASE_SELECT, siguienteOrden, textoDeFallo } from '../campos';
import { Pendiente } from './pendiente';

type Hotel = ReturnType<typeof useHotel>;

/** Lo más que se crea de una vez. */
const MAXIMO_VARIAS = 100;

function SelectorDeTipo({ id, tipos, valor, onChange }: {
  id: string; tipos: HotelRoomType[]; valor: string; onChange: (v: string) => void;
}) {
  return (
    <select id={id} className={CLASE_SELECT} value={valor} onChange={(e) => onChange(e.target.value)}>
      <option value="">Escoge un tipo</option>
      {tipos.map((t) => <option key={t.id} value={t.id}>{t.name}{t.isActive ? '' : ' (apagado)'}</option>)}
    </select>
  );
}

function HabitacionDialog({ open, habitacion, tipos, habitaciones, branchId, onClose, onSaved }: {
  open: boolean; habitacion: HotelRoom | null; tipos: HotelRoomType[]; habitaciones: HotelRoom[]; branchId: string;
  onClose: () => void; onSaved: () => Promise<void> | void;
}) {
  const { toast } = useToast();
  const [name, setName] = useState('');
  const [typeId, setTypeId] = useState('');
  const [piso, setPiso] = useState('');
  const [orden, setOrden] = useState('');
  const [activa, setActiva] = useState(true);
  const [fuera, setFuera] = useState(false);
  const [motivo, setMotivo] = useState('');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  // Cómo estaba la habitación al abrir: lo que se compara para mandar solo lo que la persona cambió.
  const alAbrir = useRef<HotelRoom | null>(null);
  // Un tipo apagado no se ofrece para habitaciones nuevas; la que ya lo tiene lo sigue mostrando.
  const opciones = tipos.filter((t) => t.isActive || t.id === habitacion?.typeId);

  useEffect(() => {
    if (!open) return;
    alAbrir.current = habitacion; setSaving(false);
    setName(habitacion?.name ?? ''); setTypeId(habitacion?.typeId ?? (opciones.length === 1 ? opciones[0].id : ''));
    setPiso(habitacion?.floor ?? ''); setOrden(String(habitacion?.position ?? siguienteOrden(habitaciones)));
    setActiva(habitacion?.isActive ?? true); setFuera(!!habitacion?.outOfServiceReason);
    setMotivo(habitacion?.outOfServiceReason ?? ''); setError('');
    // Solo al abrir: una recarga en vivo (alguien da entrada) no borra lo que se está escribiendo.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, habitacion?.id]);

  const save = async () => {
    if (saving) return;
    const falla = !name.trim() ? 'Escribe el nombre o número de la habitación.'
      : !typeId ? 'Escoge el tipo de habitación.'
      : fuera && !motivo.trim() ? 'Escribe el motivo por el que está fuera de servicio.'
      : '';
    setError(falla);
    if (falla) return;
    const antes = alAbrir.current;
    // Vacío = lo que ya tenía, o el siguiente número si es nueva.
    const posicion = orden === '' ? (antes?.position ?? siguienteOrden(habitaciones)) : Number(orden);
    const nuevos: DatosDeHabitacion = {
      typeId, name: name.trim(), floor: piso.trim() || null, position: posicion, isActive: activa,
      // null = volver a servicio.
      outOfServiceReason: fuera ? motivo.trim() : null,
    };
    // Al editar se manda solo lo que la persona cambió: no se deshace lo que otro cambió mientras tanto.
    const cambios: Partial<DatosDeHabitacion> = {};
    if (!habitacion || !antes) Object.assign(cambios, nuevos);
    else {
      if (nuevos.typeId !== antes.typeId) cambios.typeId = nuevos.typeId;
      if (nuevos.name !== antes.name) cambios.name = nuevos.name;
      if (nuevos.floor !== (antes.floor ?? null)) cambios.floor = nuevos.floor;
      if (nuevos.position !== antes.position) cambios.position = nuevos.position;
      if (nuevos.isActive !== antes.isActive) cambios.isActive = nuevos.isActive;
      if (nuevos.outOfServiceReason !== (antes.outOfServiceReason ?? null)) cambios.outOfServiceReason = nuevos.outOfServiceReason;
      if (Object.keys(cambios).length === 0) { onClose(); return; }
    }
    setSaving(true);
    const r = habitacion ? await guardarHabitacion(habitacion.id, cambios) : await agregarHabitaciones(branchId, [nuevos]);
    // Una ocupada no se apaga ni sale de servicio: el mensaje de la base se queda aquí.
    if (!r.ok) {
      setSaving(false); setError(textoDeFallo(r));
      if (r.sinRespuesta) void onSaved(); // la lista dirá si quedó
      return;
    }
    toast({ title: habitacion ? 'Habitación guardada' : 'Habitación agregada' });
    // Se cierra primero y `saving` sigue en true: un segundo toque no crea otra habitación.
    onClose();
    void onSaved();
  };

  return (
    <Dialog open={open} onOpenChange={(o) => !o && !saving && onClose()}>
      <DialogContent className="sm:max-w-md max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{habitacion ? `Editar la habitación ${habitacion.name}` : 'Agregar habitación'}</DialogTitle>
          <DialogDescription>El nombre es lo que se ve en el mapa, por ejemplo 101 o Cabaña 3.</DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="hh-nombre">Nombre o número</Label>
            <Input id="hh-nombre" value={name} onChange={(e) => setName(e.target.value)} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="hh-tipo">Tipo de habitación</Label>
            <SelectorDeTipo id="hh-tipo" tipos={opciones} valor={typeId} onChange={setTypeId} />
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="hh-piso">Piso (opcional)</Label>
              <Input id="hh-piso" value={piso} onChange={(e) => setPiso(e.target.value)} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="hh-orden">Orden en el mapa</Label>
              <Input id="hh-orden" inputMode="numeric" value={orden} onChange={(e) => setOrden(e.target.value.replace(/\D/g, ''))} />
            </div>
          </div>
          {habitacion && (
            <div className="flex items-center justify-between gap-3 rounded-md border p-3">
              <Label htmlFor="hh-activa">Activa</Label>
              <Switch id="hh-activa" checked={activa} onCheckedChange={setActiva} />
            </div>
          )}
          <div className="space-y-2 rounded-md border p-3">
            <div className="flex items-center justify-between gap-3">
              <Label htmlFor="hh-fuera">Fuera de servicio</Label>
              <Switch id="hh-fuera" checked={fuera} onCheckedChange={setFuera} />
            </div>
            {fuera ? (
              <div className="space-y-1.5">
                <Label htmlFor="hh-motivo">Motivo</Label>
                <Input id="hh-motivo" placeholder="Ej.: aire dañado" value={motivo} onChange={(e) => setMotivo(e.target.value)} />
              </div>
            ) : habitacion?.outOfServiceReason ? (
              <p className="text-xs text-muted-foreground">Al guardar, la habitación vuelve a servicio.</p>
            ) : null}
          </div>
          {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={saving}>Cancelar</Button>
          <Button onClick={save} disabled={saving}>{saving ? 'Guardando…' : 'Guardar'}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function VariasDialog({ open, tipos, habitaciones, branchId, onClose, onSaved }: {
  open: boolean; tipos: HotelRoomType[]; habitaciones: HotelRoom[]; branchId: string;
  onClose: () => void; onSaved: () => Promise<void> | void;
}) {
  const { toast } = useToast();
  const [desde, setDesde] = useState('');
  const [hasta, setHasta] = useState('');
  const [typeId, setTypeId] = useState('');
  const [piso, setPiso] = useState('');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const opciones = tipos.filter((t) => t.isActive);

  useEffect(() => {
    if (!open) return;
    setSaving(false);
    setDesde(''); setHasta(''); setPiso(''); setError(''); setTypeId(opciones.length === 1 ? opciones[0].id : '');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  // Los nombres que ya hay (también de las apagadas) no se vuelven a crear.
  const plan = useMemo(() => {
    const a = desde === '' ? NaN : Number(desde);
    const b = hasta === '' ? NaN : Number(hasta);
    if (!Number.isInteger(a) || !Number.isInteger(b) || b < a) return null;
    const total = b - a + 1;
    if (total > MAXIMO_VARIAS) return { a, b, total, crear: [] as string[], existentes: [] as string[], demasiadas: true };
    const hay = new Set(habitaciones.map((h) => h.name.trim().toLowerCase()));
    // Con ceros al principio («01»), todos salen con el mismo largo: 01, 02… 20.
    const largo = desde.length > 1 && desde.startsWith('0') ? desde.length : 0;
    const nombres = Array.from({ length: total }, (_, i) => String(a + i).padStart(largo, '0'));
    return {
      a, b, total, demasiadas: false,
      crear: nombres.filter((n) => !hay.has(n)), existentes: nombres.filter((n) => hay.has(n)),
    };
  }, [desde, hasta, habitaciones]);

  const save = async () => {
    if (saving) return;
    const falla = !plan ? 'Escribe el número con el que empieza y el número con el que termina (el segundo no puede ser menor).'
      : plan.demasiadas ? `Se pueden agregar hasta ${MAXIMO_VARIAS} habitaciones de una vez.`
      : !typeId ? 'Escoge el tipo de habitación.'
      : plan.crear.length === 0 ? 'Todas esas habitaciones ya existen.'
      : '';
    setError(falla);
    if (falla || !plan) return;
    const base = siguienteOrden(habitaciones);
    setSaving(true);
    const r = await agregarHabitaciones(branchId, plan.crear.map((name, i) => ({
      typeId, name, floor: piso.trim() || null, position: base + i,
    })));
    if (!r.ok) {
      setSaving(false); setError(textoDeFallo(r));
      if (r.sinRespuesta) void onSaved(); // la lista dirá si quedó
      return;
    }
    toast({ title: `${plan.crear.length} habitaci${plan.crear.length === 1 ? 'ón agregada' : 'ones agregadas'}` });
    // Se cierra primero y `saving` sigue en true: un segundo toque no repite la tanda.
    onClose();
    void onSaved();
  };

  return (
    <Dialog open={open} onOpenChange={(o) => !o && !saving && onClose()}>
      <DialogContent className="sm:max-w-md max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Agregar varias habitaciones</DialogTitle>
          <DialogDescription>Escribe de qué número a qué número: de 101 a 110 crea la 101, la 102… hasta la 110.</DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="hv-desde">Desde</Label>
              <Input id="hv-desde" inputMode="numeric" value={desde} onChange={(e) => setDesde(e.target.value.replace(/\D/g, ''))} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="hv-hasta">Hasta</Label>
              <Input id="hv-hasta" inputMode="numeric" value={hasta} onChange={(e) => setHasta(e.target.value.replace(/\D/g, ''))} />
            </div>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="hv-tipo">Tipo de habitación</Label>
            <SelectorDeTipo id="hv-tipo" tipos={opciones} valor={typeId} onChange={setTypeId} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="hv-piso">Piso (opcional)</Label>
            <Input id="hv-piso" value={piso} onChange={(e) => setPiso(e.target.value)} />
          </div>
          {plan && !plan.demasiadas && (
            <div className="rounded-md bg-muted p-3 text-sm" aria-live="polite">
              <p className="font-medium">
                {plan.crear.length === 0
                  ? 'No se crea ninguna.'
                  : plan.crear.length === 1
                    ? `Se creará 1 habitación: la ${plan.crear[0]}.`
                    : `Se crearán ${plan.crear.length} habitaciones, de la ${plan.crear[0]} a la ${plan.crear[plan.crear.length - 1]}.`}
              </p>
              {plan.existentes.length > 0 && (
                <p className="text-xs text-muted-foreground break-words">Ya existen y se saltan: {plan.existentes.join(', ')}.</p>
              )}
            </div>
          )}
          {plan?.demasiadas && <p className="text-sm text-destructive">Son demasiadas: se pueden agregar hasta {MAXIMO_VARIAS} de una vez.</p>}
          {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={saving}>Cancelar</Button>
          <Button onClick={save} disabled={saving}>{saving ? 'Guardando…' : 'Agregar'}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function HabitacionesTab({ branchId, hotel, canEdit }: { branchId: string; hotel: Hotel; canEdit: boolean }) {
  const { types, rooms, settings } = hotel;
  const [dialogo, setDialogo] = useState<{ habitacion: HotelRoom | null } | null>(null);
  const [varias, setVarias] = useState(false);
  const nombreDelTipo = new Map(types.map((t) => [t.id, t.name]));

  // Sin haber leído la sucursal, «no hay tipos» sería mentira.
  if (settings.branchId !== branchId) return <Pendiente error={hotel.error} que="las habitaciones" />;
  const hayActivos = types.some((t) => t.isActive);

  return (
    <Card>
      <CardHeader>
        <CardTitle>Habitaciones</CardTitle>
        <CardDescription>
          Las habitaciones que salen en el mapa. Nada se borra: una que ya no uses, apágala. Una habitación ocupada no se puede apagar ni sacar de servicio.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        {!hayActivos && <p className="text-sm text-muted-foreground">Primero crea un tipo de habitación en la pestaña «Tipos y tarifas».</p>}
        {types.length > 0 && rooms.length === 0 && <p className="text-sm text-muted-foreground">Todavía no hay habitaciones.</p>}
        {rooms.map((h) => (
          <div key={h.id} className="flex flex-wrap items-center justify-between gap-2 rounded-md border p-2">
            <div className="min-w-0">
              <p className="text-sm font-medium break-words">{h.name}</p>
              <p className="text-xs text-muted-foreground break-words">
                {nombreDelTipo.get(h.typeId) ?? 'Sin tipo'}{h.floor ? ` · ${nombreDePiso(h.floor)}` : ''}
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {h.status === 'occupied' && <Badge variant="secondary">Ocupada</Badge>}
              {!h.isActive && <Badge variant="outline">Apagada</Badge>}
              {h.outOfServiceReason && <Badge variant="destructive" className="max-w-full whitespace-normal break-words text-left">Fuera de servicio: {h.outOfServiceReason}</Badge>}
              {canEdit && (
                <Button variant="ghost" size="icon" onClick={() => setDialogo({ habitacion: h })} aria-label={`Editar la habitación ${h.name}`}>
                  <Pencil className="h-4 w-4" />
                </Button>
              )}
            </div>
          </div>
        ))}
        {canEdit && hayActivos && (
          <div className="flex flex-wrap gap-2 pt-1">
            <Button onClick={() => setDialogo({ habitacion: null })}><Plus className="mr-1 h-4 w-4" /> Agregar habitación</Button>
            <Button variant="secondary" onClick={() => setVarias(true)}>Agregar varias</Button>
          </div>
        )}
      </CardContent>

      <HabitacionDialog
        open={!!dialogo} habitacion={dialogo?.habitacion ?? null} tipos={types} habitaciones={rooms} branchId={branchId}
        onClose={() => setDialogo(null)} onSaved={hotel.reload}
      />
      <VariasDialog open={varias} tipos={types} habitaciones={rooms} branchId={branchId} onClose={() => setVarias(false)} onSaved={hotel.reload} />
    </Card>
  );
}
