'use client';

import { useEffect, useState } from 'react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { useToast } from '@/hooks/use-toast';
import { useBranches } from '@/context/branch-provider';
import { guardarAjustes } from '@/lib/hotel-api';
import { hotelSettingsToRow, porcientoDe } from '@/lib/hotel-reservas';
import type { useHotel } from '@/hooks/use-hotel';
import type { HotelSettings } from '@/lib/types';
import { CLASE_SELECT } from '../campos';
import { Pendiente } from './pendiente';

type Hotel = ReturnType<typeof useHotel>;

const NOTA_INTERRUPTOR = 'Apagado: el mapa avisa y recepción decide.';

function Interruptor({ id, titulo, ayuda, checked, onChange, disabled }: {
  id: string; titulo: string; ayuda: string; checked: boolean; onChange: (v: boolean) => void; disabled: boolean;
}) {
  return (
    <div className="space-y-1 rounded-md border p-3 max-w-md">
      <div className="flex items-center justify-between gap-3">
        <Label htmlFor={id}>{titulo}</Label>
        <Switch id={id} aria-describedby={`${id}-nota`} checked={checked} onCheckedChange={onChange} disabled={disabled} />
      </div>
      <p id={`${id}-nota`} className="text-xs text-muted-foreground">{ayuda}</p>
    </div>
  );
}

function CuandoSeCobra({ id, titulo, valor, onChange, disabled }: {
  id: string; titulo: string; valor: 'checkin' | 'checkout'; onChange: (v: 'checkin' | 'checkout') => void; disabled: boolean;
}) {
  return (
    <div className="space-y-1.5 max-w-sm">
      <Label htmlFor={id}>{titulo}</Label>
      <select id={id} className={CLASE_SELECT} disabled={disabled} value={valor} onChange={(e) => onChange(e.target.value as 'checkin' | 'checkout')}>
        <option value="checkin">Al entrar</option>
        <option value="checkout">Al salir</option>
      </select>
    </div>
  );
}

/** Los minutos se teclean como texto y se validan al guardar. */
const aMinutos = (t: string) => (/^\d+$/.test(t) ? Number(t) : NaN);
const enRango = (n: number) => Number.isInteger(n) && n >= 0 && n <= 120;

export function AjustesTab({ branchId, hotel, canEdit }: { branchId: string; hotel: Hotel; canEdit: boolean }) {
  const { toast } = useToast();
  const s = hotel.settings;
  // El 10 % incluido en el precio exige que el precio ya traiga el ITBIS. undefined = cargando.
  const { branches } = useBranches();
  const sucursal = branches.find((b) => b.id === branchId);
  const itbisIncluido = sucursal && !!sucursal.itbisIncluded;
  const [d, setD] = useState<HotelSettings>(s);
  const [gracia, setGracia] = useState(String(s.graceMinutes));
  const [aviso, setAviso] = useState(String(s.warnMinutes));
  const [porciento, setPorciento] = useState(String(s.depositPercent ?? ''));
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);

  // Se reinicia solo cuando lo guardado cambia de verdad: una recarga en vivo con los mismos
  // datos no borra lo que se está escribiendo.
  // Solo lo que este formulario guarda: encender el enlace o cambiar su código no lo reinicia.
  const huella = JSON.stringify(hotelSettingsToRow(s));
  useEffect(() => {
    setD(s); setGracia(String(s.graceMinutes)); setAviso(String(s.warnMinutes)); setPorciento(String(s.depositPercent ?? '')); setError('');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [huella]);

  const poner = (cambio: Partial<HotelSettings>) => setD((antes) => ({ ...antes, ...cambio }));

  const save = async () => {
    if (saving) return;
    const g = aMinutos(gracia); const w = aMinutos(aviso);
    const p = d.depositMode === 'percent' ? porcientoDe(porciento) : null;
    const falla = !d.rentsNightly && !d.rentsHourly ? 'Deja encendida al menos una forma de alquilar: por noche o por horas.'
      : !enRango(g) ? 'Los minutos de gracia van de 0 a 120.'
      : !enRango(w) ? 'Los minutos de aviso van de 0 a 120.'
      : !d.checkinTime || !d.checkoutTime || !d.nightCutoff ? 'Escribe las tres horas.'
      // Las dos son 'HH:MM' con ceros: como texto se comparan igual que como hora.
      : d.checkinTime < d.checkoutTime ? 'La hora de entrada no puede ser antes de la hora de salida.'
      : d.depositMode === 'percent' && p == null ? 'Escribe el porciento del depósito: un número entero de 1 a 100.'
      : d.tipMode === 'incluida' && itbisIncluido === false ? 'Para guardar, activa el ITBIS incluido o escoge otra opción en «10 % de ley en la habitación».'
      : '';
    setError(falla);
    if (falla) return;
    setSaving(true);
    const r = await guardarAjustes({ ...d, branchId, graceMinutes: g, warnMinutes: w, depositPercent: p });
    setSaving(false);
    if (!r.ok) {
      // Repetirlo no duplica nada. Si quedó guardado, el formulario se pone al día y el aviso se quita.
      setError(r.sinRespuesta ? 'No llegó la respuesta. Pudo quedar guardado: puedes guardarlo otra vez.' : r.error);
      if (r.sinRespuesta) void hotel.reload();
      return;
    }
    toast({ title: 'Forma de trabajo guardada' });
    await hotel.reload();
  };

  // Guardar sin haber leído los ajustes pondría los de fábrica encima.
  if (s.branchId !== branchId) {
    return <Pendiente error={hotel.error} que="la forma de trabajo" />;
  }

  const unaSola = d.rentsNightly !== d.rentsHourly; // la forma que queda no se puede apagar

  return (
    <Card>
      <CardHeader>
        <CardTitle>Forma de trabajo</CardTitle>
        <CardDescription>Cómo se alquilan las habitaciones de esta sucursal y cuándo se cobran.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-6">
        <div className="space-y-3">
          <p className="text-sm font-medium">¿Cómo alquilas?</p>
          <div className="flex items-center justify-between gap-3 rounded-md border p-3 max-w-md">
            <Label htmlFor="h-noche">Por noche</Label>
            <Switch id="h-noche" checked={d.rentsNightly} disabled={!canEdit || (unaSola && d.rentsNightly)} onCheckedChange={(v) => poner({ rentsNightly: v })} />
          </div>
          <div className="flex items-center justify-between gap-3 rounded-md border p-3 max-w-md">
            <Label htmlFor="h-horas">Por horas</Label>
            <Switch id="h-horas" checked={d.rentsHourly} disabled={!canEdit || (unaSola && d.rentsHourly)} onCheckedChange={(v) => poner({ rentsHourly: v })} />
          </div>
          <p className="text-xs text-muted-foreground">Siempre tiene que quedar una encendida.</p>
        </div>

        <div className="grid gap-4 sm:grid-cols-2 max-w-md">
          <div className="space-y-1.5">
            <Label htmlFor="h-entrada">Hora de entrada</Label>
            <Input id="h-entrada" type="time" disabled={!canEdit} value={d.checkinTime} onChange={(e) => poner({ checkinTime: e.target.value })} />
            <p className="text-xs text-muted-foreground">Desde esta hora queda apartada una reserva por noche.</p>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="h-salida">Hora de salida</Label>
            <Input id="h-salida" type="time" disabled={!canEdit} value={d.checkoutTime} onChange={(e) => poner({ checkoutTime: e.target.value })} />
            <p className="text-xs text-muted-foreground">A esta hora termina la noche. Cada tarifa puede tener la suya.</p>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="h-corte">La noche cambia a las</Label>
            <Input id="h-corte" type="time" disabled={!canEdit} value={d.nightCutoff} onChange={(e) => poner({ nightCutoff: e.target.value })} />
            <p className="text-xs text-muted-foreground">Quien llega antes de esta hora cuenta como la noche anterior.</p>
          </div>
        </div>

        {d.rentsNightly && (
          <CuandoSeCobra id="h-cobro-noche" titulo="¿Cuándo se cobra la habitación por noche?" valor={d.chargeNightly} disabled={!canEdit} onChange={(v) => poner({ chargeNightly: v })} />
        )}
        {d.rentsHourly && (
          <CuandoSeCobra id="h-cobro-horas" titulo="¿Cuándo se cobra la habitación por horas?" valor={d.chargeHourly} disabled={!canEdit} onChange={(v) => poner({ chargeHourly: v })} />
        )}

        <div className="space-y-3">
          <div className="space-y-1.5 max-w-sm">
            <Label htmlFor="h-deposito">Depósito de reserva</Label>
            <select
              id="h-deposito" className={CLASE_SELECT} disabled={!canEdit} value={d.depositMode} aria-describedby="h-deposito-nota"
              onChange={(e) => poner({ depositMode: e.target.value as HotelSettings['depositMode'] })}
            >
              <option value="none">No</option>
              <option value="first_night">Primera noche</option>
              <option value="percent">Un % de la estadía</option>
            </select>
            <p id="h-deposito-nota" className="text-xs text-muted-foreground">
              {d.depositMode === 'none'
                ? 'Al reservar no se pide depósito.'
                : 'Al reservar se propone este depósito y recepción lo puede cambiar.'}
            </p>
          </div>
          {d.depositMode === 'percent' && (
            <div className="space-y-1.5 max-w-[12rem]">
              <Label htmlFor="h-porciento">Porciento (%)</Label>
              <Input
                id="h-porciento" inputMode="numeric" maxLength={3} disabled={!canEdit} value={porciento}
                onChange={(e) => setPorciento(e.target.value.replace(/\D/g, ''))}
              />
            </div>
          )}
        </div>

        <div className="space-y-1.5 max-w-sm">
          <Label htmlFor="h-propina">10 % de ley en la habitación</Label>
          <select
            id="h-propina" className={CLASE_SELECT} disabled={!canEdit} value={d.tipMode} aria-describedby="h-propina-nota"
            onChange={(e) => poner({ tipMode: e.target.value as HotelSettings['tipMode'] })}
          >
            <option value="none">No se cobra</option>
            <option value="aparte">Se suma al precio</option>
            <option value="incluida" disabled={!itbisIncluido}>Ya va en el precio</option>
          </select>
          <p id="h-propina-nota" className="text-xs text-muted-foreground">
            Se cobra en las noches, las horas, el tiempo extra y el depósito. Los productos que agregas en recepción no lo llevan.
          </p>
          {itbisIncluido === false && (
            <p className="text-xs text-muted-foreground">
              Para escoger «Ya va en el precio», los precios de esta sucursal tienen que traer el ITBIS incluido. Se activa en
              Ajustes, en «Impuestos de la sucursal actual».
            </p>
          )}
          {s.tipMode === 'incluida' && itbisIncluido === false && (
            <p role="alert" className="text-xs text-destructive">
              Los precios de esta sucursal ya no traen el ITBIS: no se puede cobrar ninguna habitación hasta que vuelvas a
              activar el ITBIS incluido o escojas otra opción.
            </p>
          )}
        </div>

        <div className="space-y-3">
          <p className="text-sm font-medium">Tiempo extra</p>
          <div className="grid gap-4 sm:grid-cols-2 max-w-md">
            <div className="space-y-1.5">
              <Label htmlFor="h-gracia">Minutos de gracia</Label>
              <Input id="h-gracia" inputMode="numeric" disabled={!canEdit} value={gracia} onChange={(e) => setGracia(e.target.value.replace(/\D/g, ''))} />
              <p className="text-xs text-muted-foreground">Pasada la salida, esos minutos no se cobran.</p>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="h-aviso">Avisar cuando falten</Label>
              <Input id="h-aviso" inputMode="numeric" disabled={!canEdit} value={aviso} onChange={(e) => setAviso(e.target.value.replace(/\D/g, ''))} />
              <p className="text-xs text-muted-foreground">Minutos antes de la salida: el mapa la pone en aviso.</p>
            </div>
          </div>
          {d.rentsHourly && (
            <Interruptor
              id="h-extra-horas" titulo="Cobrar tiempo extra por horas" disabled={!canEdit}
              checked={d.overtimeHourly} onChange={(v) => poner({ overtimeHourly: v })}
              ayuda={d.overtimeHourly
                ? 'Quien se pasa de sus horas paga la hora extra de la tarifa, sin que recepción haga nada.'
                : NOTA_INTERRUPTOR}
            />
          )}
          {d.rentsNightly && (
            <Interruptor
              id="h-extra-noche" titulo="Cobrar a quien se queda de más por noche" disabled={!canEdit}
              checked={d.overtimeNightly} onChange={(v) => poner({ overtimeNightly: v })}
              ayuda={d.overtimeNightly
                ? 'Quien pasa la hora de salida paga el recargo por hora de su tarifa, y una noche más si se queda mucho.'
                : NOTA_INTERRUPTOR}
            />
          )}
        </div>

        <div className="space-y-3">
          <p className="text-sm font-medium">Huésped y limpieza</p>
          {d.rentsNightly && (
            <Interruptor
              id="h-huesped-noche" titulo="Pedir nombre y documento al dar entrada por noche" disabled={!canEdit}
              checked={d.guestRequiredNightly} onChange={(v) => poner({ guestRequiredNightly: v })}
              ayuda={d.guestRequiredNightly
                ? 'Sin el nombre y el documento del huésped no se puede dar entrada.'
                : 'Se puede dar entrada sin datos del huésped.'}
            />
          )}
          {d.rentsHourly && (
            <Interruptor
              id="h-huesped-horas" titulo="Pedir nombre y documento al dar entrada por horas" disabled={!canEdit}
              checked={d.guestRequiredHourly} onChange={(v) => poner({ guestRequiredHourly: v })}
              ayuda={d.guestRequiredHourly
                ? 'Sin el nombre y el documento del huésped no se puede dar entrada.'
                : 'Se puede dar entrada sin datos del huésped.'}
            />
          )}
          <Interruptor
            id="h-limpieza" titulo="Mandar a limpiar al dar salida" disabled={!canEdit}
            checked={d.housekeeping} onChange={(v) => poner({ housekeeping: v })}
            ayuda="Al salir el huésped, la habitación pasa a «Limpiar» hasta que alguien la marque lista."
          />
        </div>

        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        {canEdit && <Button onClick={save} disabled={saving}>{saving ? 'Guardando…' : 'Guardar'}</Button>}
      </CardContent>
    </Card>
  );
}
