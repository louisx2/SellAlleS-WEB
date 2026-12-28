'use client';

import { useEffect, useRef, useState } from 'react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from '@/components/ui/dialog';
import { Pencil, Plus } from 'lucide-react';
import { useAuth } from '@/context/auth-provider';
import { useToast } from '@/hooks/use-toast';
import { agregarTipo, guardarTarifa, guardarTipo, type DatosDeTipo } from '@/lib/hotel-api';
import { aLas } from '@/lib/hotel';
import { diaDe, reglaPasada } from '@/lib/hotel-reservas';
import { formatCurrency } from '@/lib/utils';
import type { useHotel } from '@/hooks/use-hotel';
import type { HotelRate, HotelRoomType, HotelSettings } from '@/lib/types';
import { siguienteOrden, textoDeFallo } from '../campos';
import { FotosDeTipo } from './fotos-de-tipo';
import { Pendiente } from './pendiente';
import { PreciosPorFecha } from './precios-por-fecha';
import { TarifaDialog } from './tarifa-dialog';

type Hotel = ReturnType<typeof useHotel>;

function TipoDialog({ open, tipo, tipos, branchId, onClose, onSaved }: {
  open: boolean; tipo: HotelRoomType | null; tipos: HotelRoomType[]; branchId: string;
  onClose: () => void; onSaved: () => Promise<void> | void;
}) {
  const { toast } = useToast();
  const { appUser } = useAuth();
  const [name, setName] = useState('');
  const [descripcion, setDescripcion] = useState('');
  const [capacidad, setCapacidad] = useState('');
  const [activo, setActivo] = useState(true);
  const [fotos, setFotos] = useState<string[]>([]);
  const [subiendo, setSubiendo] = useState(false);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const ocupado = saving || subiendo;
  // Cómo estaba el tipo al abrir: lo que se compara para mandar solo lo que la persona cambió.
  const alAbrir = useRef<HotelRoomType | null>(null);

  useEffect(() => {
    if (!open) return;
    alAbrir.current = tipo;
    setName(tipo?.name ?? ''); setDescripcion(tipo?.description ?? ''); setSaving(false); setCapacidad(tipo?.capacity != null ? String(tipo.capacity) : '');
    setActivo(tipo?.isActive ?? true); setError('');
    setFotos(tipo?.photos ?? []); setSubiendo(false);
    // Solo al abrir: una recarga en vivo no borra lo que se está escribiendo.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, tipo?.id]);

  const save = async () => {
    if (ocupado) return;
    const cap = capacidad === '' ? null : Number(capacidad);
    const falla = !name.trim() ? 'Escribe el nombre del tipo de habitación.'
      : cap != null && !(Number.isInteger(cap) && cap > 0) ? 'La capacidad tiene que ser mayor que cero. Déjala vacía si no la quieres decir.'
      : '';
    setError(falla);
    if (falla) return;
    const nuevos: DatosDeTipo = { name: name.trim(), description: descripcion.trim() || null, capacity: cap, isActive: activo, photos: fotos };
    // Al editar se manda solo lo que la persona cambió: así no se deshace lo que otro cambió mientras tanto.
    const antes = alAbrir.current;
    const cambios: Partial<DatosDeTipo> = {};
    if (!tipo || !antes) Object.assign(cambios, nuevos);
    else {
      if (nuevos.name !== antes.name) cambios.name = nuevos.name;
      if (nuevos.description !== (antes.description ?? null)) cambios.description = nuevos.description;
      if (nuevos.capacity !== antes.capacity) cambios.capacity = nuevos.capacity;
      if (nuevos.isActive !== antes.isActive) cambios.isActive = nuevos.isActive;
      if (JSON.stringify(nuevos.photos) !== JSON.stringify(antes.photos)) cambios.photos = nuevos.photos;
    }
    if (tipo && Object.keys(cambios).length === 0) { onClose(); return; }
    setSaving(true);
    const r = tipo ? await guardarTipo(tipo.id, cambios) : await agregarTipo(branchId, { ...nuevos, position: siguienteOrden(tipos) });
    if (!r.ok) {
      setSaving(false); setError(textoDeFallo(r));
      if (r.sinRespuesta) void onSaved(); // la lista dirá si quedó
      return;
    }
    toast({ title: tipo ? 'Tipo guardado' : 'Tipo agregado' });
    // Se cierra primero y `saving` sigue en true: un segundo toque no crea otro tipo.
    onClose();
    void onSaved();
  };

  return (
    <Dialog open={open} onOpenChange={(o) => !o && !ocupado && onClose()}>
      <DialogContent className="sm:max-w-md max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{tipo ? 'Editar tipo de habitación' : 'Agregar tipo de habitación'}</DialogTitle>
          <DialogDescription>Por ejemplo: Sencilla, Doble, Suite, Cabaña.</DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="htp-nombre">Nombre</Label>
            <Input id="htp-nombre" value={name} onChange={(e) => setName(e.target.value)} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="htp-desc">Descripción (opcional)</Label>
            <Textarea id="htp-desc" rows={2} value={descripcion} onChange={(e) => setDescripcion(e.target.value)} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="htp-cap">Cuántas personas caben (opcional)</Label>
            <Input id="htp-cap" inputMode="numeric" className="max-w-[140px]" value={capacidad} onChange={(e) => setCapacidad(e.target.value.replace(/\D/g, ''))} />
          </div>
          <FotosDeTipo
            companyId={appUser?.impersonatedCompanyId || appUser?.companyId}
            fotos={fotos} onChange={setFotos} onSubiendo={setSubiendo} disabled={saving}
          />
          {tipo && (
            <div className="flex items-center justify-between gap-3 rounded-md border p-3">
              <Label htmlFor="htp-activo">Activo</Label>
              <Switch id="htp-activo" aria-describedby="htp-activo-nota" checked={activo} onCheckedChange={setActivo} />
            </div>
          )}
          {tipo && (
            <p id="htp-activo-nota" className="-mt-2 text-xs text-muted-foreground">
              Apagado: no sale para habitaciones ni tarifas nuevas. Las que ya tiene siguen igual.
            </p>
          )}
          {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={ocupado}>Cancelar</Button>
          <Button onClick={save} disabled={ocupado}>{saving ? 'Guardando…' : subiendo ? 'Subiendo foto…' : 'Guardar'}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function detalleDeTarifa(t: HotelRate, ajustes: HotelSettings, conFechas: boolean) {
  const partes = [formatCurrency(t.price)];
  if (t.kind === 'hours' && t.hours) partes.push(`${t.hours} ${t.hours === 1 ? 'hora' : 'horas'}`);
  // El recargo por noche solo cuenta si la sucursal lo cobra.
  if (t.extraHourPrice != null && (t.kind === 'hours' || ajustes.overtimeNightly)) partes.push(`${t.kind === 'hours' ? 'hora extra' : 'recargo por hora'} ${formatCurrency(t.extraHourPrice)}`);
  if (t.kind === 'night' && t.checkoutTime) partes.push(`sale ${aLas(t.checkoutTime)}`);
  if (conFechas) partes.push('con precios por fecha');
  return partes.join(' · ');
}

export function TiposTab({ branchId, hotel, canEdit }: { branchId: string; hotel: Hotel; canEdit: boolean }) {
  const { toast } = useToast();
  const { settings, types, rates, reglas } = hotel;
  const [tipoDialog, setTipoDialog] = useState<{ tipo: HotelRoomType | null } | null>(null);
  const [tarifaDialog, setTarifaDialog] = useState<{ tipo: HotelRoomType; tarifa: HotelRate | null } | null>(null);

  const alternar = async (t: HotelRate, v: boolean) => {
    const r = await guardarTarifa({ id: t.id, isActive: v });
    if (!r.ok) toast({ title: r.sinRespuesta ? 'Mira si se guardó' : 'No se pudo guardar', description: r.error, variant: 'destructive' });
    await hotel.reload();
  };

  // Guardar sin haber leído los ajustes dejaría escoger formas que quizá la sucursal no usa.
  if (settings.branchId !== branchId) {
    return <Pendiente error={hotel.error} que="los tipos y las tarifas" />;
  }
  const formaApagada = (t: HotelRate) => (t.kind === 'night' ? !settings.rentsNightly : !settings.rentsHourly);
  const hoy = diaDe(new Date());
  const reglasDe = (t: HotelRate) => reglas.filter((x) => x.rateId === t.id);

  return (
    <Card>
      <CardHeader>
        <CardTitle>Tipos y tarifas</CardTitle>
        <CardDescription>
          Cada tipo de habitación lleva sus tarifas. Nada se borra: lo que ya no uses, apágalo con «Activa».
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {types.length === 0 && <p className="text-sm text-muted-foreground">Todavía no hay tipos de habitación. Empieza agregando uno.</p>}
        {types.map((tipo) => {
          const suyas = rates.filter((r) => r.roomTypeId === tipo.id);
          return (
            <div key={tipo.id} className="space-y-3 rounded-md border p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="min-w-0">
                  <p className="font-medium break-words">
                    {tipo.name} {!tipo.isActive && <Badge variant="secondary">Apagado</Badge>}
                  </p>
                  {tipo.description && <p className="text-xs text-muted-foreground break-words">{tipo.description}</p>}
                  {tipo.capacity != null && <p className="text-xs text-muted-foreground">Caben {tipo.capacity}</p>}
                </div>
                {canEdit && (
                  <Button variant="outline" size="sm" onClick={() => setTipoDialog({ tipo })} aria-label={`Editar el tipo ${tipo.name}`}>
                    <Pencil className="mr-1 h-4 w-4" /> Editar
                  </Button>
                )}
              </div>

              {suyas.length === 0 && <p className="text-sm text-muted-foreground">Sin tarifas: sin una tarifa no se puede dar entrada a este tipo.</p>}
              {suyas.map((t) => (
                <div key={t.id} className="flex flex-wrap items-center justify-between gap-2 rounded-md bg-muted/50 p-2">
                  <div className="min-w-0">
                    <p className="text-sm font-medium break-words">
                      {t.name} <span className="font-normal text-muted-foreground">· {t.kind === 'night' ? 'por noche' : 'por horas'}</span>
                    </p>
                    <p className="text-xs text-muted-foreground">{detalleDeTarifa(t, settings, reglasDe(t).some((x) => !reglaPasada(x, hoy)))}</p>
                    {formaApagada(t) && (
                      <p className="text-xs text-amber-700 dark:text-amber-400">No se puede usar: la forma «{t.kind === 'night' ? 'por noche' : 'por horas'}» está apagada en Forma de trabajo.</p>
                    )}
                  </div>
                  {/* Quien no puede editar no abre la tarifa: aquí ve sus precios por fecha. */}
                  {!canEdit && reglasDe(t).length > 0 && (
                    <div className="w-full"><PreciosPorFecha tarifaId={t.id} reglas={reglasDe(t)} /></div>
                  )}
                  {canEdit && (
                    <div className="flex items-center gap-2">
                      <Switch checked={t.isActive} onCheckedChange={(v) => alternar(t, v)} aria-label={`${t.name} activa`} />
                      <Button variant="ghost" size="icon" onClick={() => setTarifaDialog({ tipo, tarifa: t })} aria-label={`Editar la tarifa ${t.name}`}>
                        <Pencil className="h-4 w-4" />
                      </Button>
                    </div>
                  )}
                </div>
              ))}
              {canEdit && tipo.isActive && (
                <Button variant="secondary" size="sm" onClick={() => setTarifaDialog({ tipo, tarifa: null })}>
                  <Plus className="mr-1 h-4 w-4" /> Agregar tarifa
                </Button>
              )}
            </div>
          );
        })}
        {canEdit && <Button onClick={() => setTipoDialog({ tipo: null })}><Plus className="mr-1 h-4 w-4" /> Agregar tipo de habitación</Button>}
      </CardContent>

      <TipoDialog
        open={!!tipoDialog} tipo={tipoDialog?.tipo ?? null} tipos={types} branchId={branchId}
        onClose={() => setTipoDialog(null)} onSaved={hotel.reload}
      />
      <TarifaDialog
        open={!!tarifaDialog} tipo={tarifaDialog?.tipo ?? null} tarifa={tarifaDialog?.tarifa ?? null}
        tarifas={rates.filter((r) => r.roomTypeId === tarifaDialog?.tipo.id)} ajustes={settings}
        reglas={reglas.filter((x) => x.rateId === tarifaDialog?.tarifa?.id)}
        onClose={() => setTarifaDialog(null)} onSaved={hotel.reload}
      />
    </Card>
  );
}
