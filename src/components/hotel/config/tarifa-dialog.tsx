'use client';

import { useCallback, useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from '@/components/ui/dialog';
import { useToast } from '@/hooks/use-toast';
import { guardarTarifa } from '@/lib/hotel-api';
import { hora12, tiempoExtra } from '@/lib/hotel';
import type { PrecioNuevo } from '@/lib/hotel-reservas';
import { formatCurrency } from '@/lib/utils';
import type { HotelRate, HotelRateKind, HotelRatePrice, HotelRoomType, HotelSettings } from '@/lib/types';
import { CLASE_SELECT, dineroDe, enfocar, siguienteOrden, soloDinero, textoDeFallo } from '../campos';
import { PreciosPorFecha } from './precios-por-fecha';

type Borrador = {
  kind: HotelRateKind; name: string; price: string; itbis: boolean; hours: string; extra: string;
  checkout: string; isActive: boolean; onLink: boolean;
};

// Con centavos, siempre dos decimales: 1500.50 y no 1500.5.
const dinero = (n: number | null) => (n == null ? '' : Number.isInteger(n) ? String(n) : n.toFixed(2));

const deTarifa = (t: HotelRate | null, formaInicial: HotelRateKind): Borrador => ({
  kind: t?.kind ?? formaInicial, name: t?.name ?? '', price: dinero(t?.price ?? null), itbis: t?.itbis ?? true,
  hours: t?.hours != null ? String(t.hours) : '', extra: dinero(t?.extraHourPrice ?? null),
  checkout: t?.checkoutTime ?? '', isActive: t?.isActive ?? true, onLink: t?.onLink ?? true,
});

/** El ejemplo del tiempo extra, calculado con la misma regla que usa el cobro. Vacío si los
 *  números no alcanzan: mejor nada que «NaN». */
function ejemploDeExtra(b: Borrador, ajustes: HotelSettings): string | null {
  const precio = dineroDe(b.price);
  const extra = dineroDe(b.extra);
  if (precio == null || extra == null || extra <= 0) return null;
  const minutos = ajustes.graceMinutes + 5;
  const salida = new Date(0);
  const r = tiempoExtra({
    kind: b.kind, salida, ahora: new Date(minutos * 60_000), gracia: ajustes.graceMinutes, precioExtra: extra, preciosNoches: [precio],
  });
  if (!(r.monto > 0)) return null;
  return `Si se pasan ${minutos} minutos: + ${formatCurrency(r.monto)}`;
}

export function TarifaDialog({ open, onClose, tipo, tarifa, tarifas, reglas, ajustes, onSaved }: {
  open: boolean;
  onClose: () => void;
  tipo: HotelRoomType | null;
  /** null = tarifa nueva. */
  tarifa: HotelRate | null;
  /** Las tarifas del tipo, para el número de orden de la nueva. */
  tarifas: HotelRate[];
  /** Los precios por fecha de `tarifa`. */
  reglas: HotelRatePrice[];
  ajustes: HotelSettings;
  onSaved: () => Promise<void> | void;
}) {
  const { toast } = useToast();
  const formaInicial: HotelRateKind = ajustes.rentsNightly ? 'night' : 'hours';
  const [b, setB] = useState<Borrador>(() => deTarifa(tarifa, formaInicial));
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  // El precio por fecha se guarda aparte, pero este diálogo no puede cerrarse por encima de él.
  const [precioNuevo, setPrecioNuevo] = useState<PrecioNuevo>('nada');
  const [sinAgregar, setSinAgregar] = useState(false);
  const verPrecioNuevo = useCallback((e: PrecioNuevo) => {
    setPrecioNuevo(e);
    if (e !== 'a medias') setSinAgregar(false);
  }, []);
  const ocupado = saving || precioNuevo === 'guardando';

  useEffect(() => {
    if (open) { setB(deTarifa(tarifa, formaInicial)); setError(''); setSaving(false); }
    // Solo al abrir: una recarga en vivo no borra lo que se está escribiendo.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, tarifa?.id]);

  const poner = (c: Partial<Borrador>) => setB((a) => ({ ...a, ...c }));
  // El precio de hora extra de una forma no es el recargo de la otra: al cambiar de forma cada
  // campo vuelve a lo que la tarifa tenía en esa forma, o queda vacío.
  const cambiarForma = (kind: HotelRateKind) => {
    const igual = tarifa?.kind === kind;
    poner({
      kind, extra: igual ? dinero(tarifa.extraHourPrice) : '',
      checkout: igual ? (tarifa.checkoutTime ?? '') : '', hours: igual && tarifa.hours != null ? String(tarifa.hours) : '',
    });
  };
  const porHoras = b.kind === 'hours';
  const interruptor = porHoras ? ajustes.overtimeHourly : ajustes.overtimeNightly;
  // Una tarifa por noche solo lleva recargo si la sucursal lo cobra; la de horas siempre pide su hora extra.
  const pideExtra = porHoras || ajustes.overtimeNightly;
  const ejemplo = interruptor && pideExtra ? ejemploDeExtra(b, ajustes) : null;
  const formas = [
    ...(ajustes.rentsNightly || tarifa?.kind === 'night' ? [['night', 'Por noche'] as const] : []),
    ...(ajustes.rentsHourly || tarifa?.kind === 'hours' ? [['hours', 'Por horas'] as const] : []),
  ];

  const save = async () => {
    if (ocupado || !tipo) return;
    if (precioNuevo === 'a medias') { setSinAgregar(true); enfocar('hp-agregar'); return; }
    const precio = dineroDe(b.price);
    const horas = Number(b.hours);
    const extra = dineroDe(b.extra);
    const falla = !b.name.trim() ? 'Escribe el nombre de la tarifa.'
      : precio == null ? 'Escribe el precio de la tarifa.'
      : porHoras && !(Number.isInteger(horas) && horas > 0) ? 'Escribe cuántas horas dura la tarifa.'
      : pideExtra && b.extra.trim() !== '' && (extra == null || extra <= 0) ? 'El precio por hora extra tiene que ser mayor que cero. Déjalo vacío si no lleva.'
      : '';
    setError(falla);
    if (falla || precio == null) return;

    // Una forma que la sucursal no cobra, y que por eso no se muestra, conserva lo que ya tenía.
    // Si cambió de forma, lo que tenía en la otra no pasa.
    const extraAGuardar = pideExtra ? (b.extra.trim() === '' ? null : extra) : (tarifa?.kind === b.kind ? tarifa.extraHourPrice : null);
    const datos = {
      roomTypeId: tipo.id, name: b.name.trim(), kind: b.kind, price: precio, itbis: b.itbis, isActive: b.isActive, onLink: b.onLink,
      hours: porHoras ? horas : null, extraHourPrice: extraAGuardar, checkoutTime: porHoras ? null : (b.checkout || null),
    };
    setSaving(true);
    const r = await guardarTarifa(tarifa ? { id: tarifa.id, ...datos } : { ...datos, position: siguienteOrden(tarifas) });
    // El error se queda aquí, donde se está mirando; un toast se perdería detrás del diálogo.
    if (!r.ok) {
      setSaving(false); setError(textoDeFallo(r));
      if (r.sinRespuesta) void onSaved(); // la lista dirá si quedó
      return;
    }
    toast({
      title: tarifa ? 'Tarifa guardada' : 'Tarifa agregada',
      description: porHoras && extraAGuardar == null ? 'No tiene precio de hora extra: no cobrará tiempo extra ni dejará agregar horas.' : undefined,
    });
    // Se cierra primero y `saving` sigue en true: un segundo toque no crea otra tarifa, y la
    // recarga ya no espera con el diálogo abierto.
    onClose();
    void onSaved();
  };

  return (
    <Dialog open={open} onOpenChange={(o) => !o && !ocupado && onClose()}>
      <DialogContent className="sm:max-w-lg max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{tarifa ? 'Editar tarifa' : 'Agregar tarifa'}{tipo ? ` · ${tipo.name}` : ''}</DialogTitle>
          <DialogDescription>Lo que se cobra por alquilar este tipo de habitación.</DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="ht-forma">Se cobra</Label>
            <select id="ht-forma" className={CLASE_SELECT} value={b.kind} onChange={(e) => cambiarForma(e.target.value as HotelRateKind)}>
              {formas.map(([k, t]) => <option key={k} value={k}>{t}</option>)}
            </select>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="ht-nombre">Nombre</Label>
            <Input id="ht-nombre" placeholder={porHoras ? 'Ej.: 3 horas' : 'Ej.: Noche'} value={b.name} onChange={(e) => poner({ name: e.target.value })} />
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="ht-precio">{porHoras ? 'Precio de las horas (RD$)' : 'Precio por noche (RD$)'}</Label>
              <Input id="ht-precio" inputMode="decimal" value={b.price} onChange={(e) => poner({ price: soloDinero(e.target.value) })} />
            </div>
            {porHoras && (
              <div className="space-y-1.5">
                <Label htmlFor="ht-horas">Cuántas horas incluye</Label>
                <Input id="ht-horas" inputMode="numeric" value={b.hours} onChange={(e) => poner({ hours: e.target.value.replace(/\D/g, '') })} />
              </div>
            )}
          </div>
          <div className="flex items-center justify-between gap-3 rounded-md border p-3">
            <Label htmlFor="ht-itbis">Lleva ITBIS</Label>
            <Switch id="ht-itbis" checked={b.itbis} onCheckedChange={(v) => poner({ itbis: v })} />
          </div>

          {!porHoras && (
            <div className="space-y-1.5">
              <Label htmlFor="ht-salida">Hora de salida de esta tarifa (opcional)</Label>
              <div className="flex items-center gap-2">
                <Input id="ht-salida" type="time" className="max-w-[160px]" value={b.checkout} onChange={(e) => poner({ checkout: e.target.value })} />
                {b.checkout && <Button type="button" variant="ghost" size="sm" onClick={() => poner({ checkout: '' })}>Quitar</Button>}
              </div>
              <p className="text-xs text-muted-foreground">
                {b.checkout ? 'Esta tarifa sale a esa hora (por ejemplo, una Amanecida).' : `Vacío: sale a la hora de la sucursal (${hora12(ajustes.checkoutTime)}).`}
              </p>
            </div>
          )}

          {pideExtra && (
            <div className="space-y-1.5">
              <Label htmlFor="ht-extra">{porHoras ? 'Precio de cada hora extra (RD$)' : 'Recargo por cada hora de salida tarde (RD$)'}</Label>
              <Input id="ht-extra" inputMode="decimal" className="max-w-[200px]" value={b.extra} onChange={(e) => poner({ extra: soloDinero(e.target.value) })} />
              <p className="text-xs text-muted-foreground">
                {porHoras
                  ? 'Opcional, pero sin este precio no se pueden agregar ni cobrar horas extra a esta tarifa.'
                  : 'Opcional. Vacío: esta tarifa no lleva recargo.'}
              </p>
            </div>
          )}

          <div className="space-y-1 rounded-md bg-muted p-3 text-sm" aria-live="polite">
            {!interruptor ? (
              <p>{porHoras ? 'No se suma solo. Recepción decide si agrega horas.' : 'No se suma solo. Recepción decide si agrega una noche.'}</p>
            ) : ejemplo ? (
              <>
                <p className="font-medium">{ejemplo}</p>
                <p className="text-xs text-muted-foreground">Hasta {ajustes.graceMinutes} minutos pasados de la salida no se cobra nada.</p>
              </>
            ) : b.extra.trim() === '' ? (
              <p className="text-muted-foreground">
                {porHoras
                  ? 'Sin precio de hora extra, esta tarifa no cobra tiempo extra solo.'
                  : 'Sin recargo, esta tarifa no cobra tiempo extra solo.'}
              </p>
            ) : (
              <p className="text-muted-foreground">Escribe el precio de la tarifa y el de la hora extra para ver un ejemplo.</p>
            )}
          </div>

          <section aria-labelledby="ht-fechas" className="space-y-2 rounded-md border p-3">
            <h3 id="ht-fechas" className="text-sm font-medium">Precios por fecha</h3>
            {tarifa ? (
              <>
                <p className="text-xs text-muted-foreground">
                  Para fines de semana o feriados. Los demás días valen el precio de arriba; entre fechas manda sobre el día de la semana.
                  Se guardan al momento. Lo ya cobrado o reservado no cambia.
                </p>
                <PreciosPorFecha key={tarifa.id} tarifaId={tarifa.id} reglas={reglas} onCambio={onSaved} onEstado={verPrecioNuevo} />
                {sinAgregar && <p role="alert" className="text-sm text-destructive">Agrega el precio por fecha o toca «No agregar».</p>}
              </>
            ) : (
              <p className="text-xs text-muted-foreground">Se agregan después de guardar la tarifa.</p>
            )}
          </section>

          {tarifa && (
            <div className="flex items-center justify-between gap-3 rounded-md border p-3">
              <Label htmlFor="ht-activa">Activa</Label>
              <Switch id="ht-activa" checked={b.isActive} onCheckedChange={(v) => poner({ isActive: v })} />
            </div>
          )}
          <div className="space-y-1 rounded-md border p-3">
            <div className="flex items-center justify-between gap-3">
              <Label htmlFor="ht-enlace">Sale en el enlace</Label>
              <Switch id="ht-enlace" aria-describedby="ht-enlace-nota" checked={b.onLink} onCheckedChange={(v) => poner({ onLink: v })} />
            </div>
            <p id="ht-enlace-nota" className="text-xs text-muted-foreground">Apagado: solo la ve recepción.</p>
          </div>
          {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={ocupado}>Cancelar</Button>
          <Button onClick={save} disabled={ocupado}>{saving ? 'Guardando…' : 'Guardar'}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
