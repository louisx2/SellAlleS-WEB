'use client';

import { useState } from 'react';
import { Copy, ExternalLink, Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { useCompanyProfile } from '@/context/company-profile-provider';
import { useToast } from '@/hooks/use-toast';
import type { useHotel } from '@/hooks/use-hotel';
import { encenderEnlace, nuevoCodigoDeEnlace } from '@/lib/hotel-api';
import { enlaceDeReservas, faltaParaElEnlace } from '@/lib/hotel-enlace';
import { slugParaEnlace } from '@/lib/receipt-sharing';
import { Pendiente } from './pendiente';

type Hotel = ReturnType<typeof useHotel>;

export function EnlaceTab({ branchId, hotel, canEdit }: { branchId: string; hotel: Hotel; canEdit: boolean }) {
  const { toast } = useToast();
  const { profile } = useCompanyProfile();
  const { settings, types, rooms, rates } = hotel;
  const [trabajando, setTrabajando] = useState(false);
  const [confirmando, setConfirmando] = useState(false);
  /** El código que devolvió la base al cambiarlo, en vez del `viejo`: vale mientras la recarga no traiga otro. */
  const [cambiado, setCambiado] = useState<{ viejo: string | null; nuevo: string } | null>(null);

  // Sin haber leído los ajustes no se sabe si está encendido.
  if (settings.branchId !== branchId) {
    return <Pendiente error={hotel.error} que="el enlace de reservas" />;
  }

  const empresa = slugParaEnlace(profile.linkSlug) || slugParaEnlace(profile.name);
  const codigo = cambiado && cambiado.viejo === settings.linkCode ? cambiado.nuevo : settings.linkCode;
  const enlace = codigo ? enlaceDeReservas(codigo, empresa) : '';
  const falta = faltaParaElEnlace({ tipos: types, habitaciones: rooms, tarifas: rates, ajustes: settings });

  // El interruptor sale de lo leído: se mueve cuando la base ya respondió bien y se recargó. Hasta
  // entonces los botones siguen apagados. El código nuevo se enseña aunque la recarga falle: el viejo ya no sirve.
  const encender = async (v: boolean) => {
    if (trabajando) return;
    setTrabajando(true); setConfirmando(false);
    const r = await encenderEnlace(branchId, v);
    if (!r.ok) {
      toast({ title: r.sinRespuesta ? 'Mira si se guardó' : 'No se pudo guardar', description: r.error, variant: 'destructive' });
    }
    await hotel.reload();
    setTrabajando(false);
  };

  const cambiar = async () => {
    if (trabajando) return;
    setTrabajando(true);
    const r = await nuevoCodigoDeEnlace(branchId);
    if (!r.ok) {
      toast({ title: r.sinRespuesta ? 'Mira si cambió el código' : 'No se pudo cambiar el código', description: r.error, variant: 'destructive' });
    } else {
      setCambiado({ viejo: settings.linkCode, nuevo: r.data });
      toast({ title: 'Código cambiado', description: 'Comparte el enlace nuevo.' });
    }
    await hotel.reload();
    if (r.ok) setConfirmando(false);
    setTrabajando(false);
  };

  const copiar = async () => {
    try {
      await navigator.clipboard.writeText(enlace);
      toast({ title: 'Enlace copiado' });
    } catch {
      toast({ title: 'No se pudo copiar', description: 'Selecciona el enlace y cópialo a mano.', variant: 'destructive' });
    }
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle>Enlace de reservas</CardTitle>
        <CardDescription>
          Comparte este enlace por WhatsApp o en tus redes: el cliente ve lo que hay libre y pide la reserva. Recepción la
          confirma o la rechaza; nada se aparta hasta que la confirmes.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="flex max-w-md items-center justify-between gap-3 rounded-md border p-3">
          <Label htmlFor="h-enlace">Recibir reservas por el enlace</Label>
          <Switch id="h-enlace" checked={settings.linkEnabled} disabled={!canEdit || trabajando} onCheckedChange={encender} />
        </div>

        {falta && (
          <p className="max-w-md rounded-md border border-amber-500 p-3 text-sm text-amber-700 dark:text-amber-400">
            {settings.linkEnabled ? 'El enlace todavía no ofrece nada. ' : 'Antes de compartirlo: '}{falta}
          </p>
        )}

        {settings.linkEnabled && enlace && (
          <div className="max-w-xl space-y-3">
            <Input readOnly value={enlace} aria-label="Enlace de reservas" onFocus={(e) => e.currentTarget.select()} />
            <div className="flex flex-wrap gap-2">
              <Button variant="outline" onClick={copiar}><Copy className="mr-2 h-4 w-4" />Copiar</Button>
              <Button variant="outline" asChild>
                <a href={enlace} target="_blank" rel="noopener"><ExternalLink className="mr-2 h-4 w-4" />Abrir</a>
              </Button>
              {canEdit && !confirmando && (
                <Button variant="outline" disabled={trabajando} onClick={() => setConfirmando(true)}>Cambiar código</Button>
              )}
            </div>
            {canEdit && confirmando && (
              <div role="alert" className="space-y-2 rounded-md border border-destructive p-3 text-sm">
                <p>
                  ¿Seguro? El enlace que ya compartiste dejará de funcionar. Quien ya pidió no verá tu respuesta hasta
                  que le mandes el nuevo.
                </p>
                <div className="flex gap-2">
                  <Button variant="destructive" size="sm" disabled={trabajando} onClick={cambiar}>
                    {trabajando && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}Sí, cambiar
                  </Button>
                  <Button variant="outline" size="sm" disabled={trabajando} onClick={() => setConfirmando(false)}>Cancelar</Button>
                </div>
              </div>
            )}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
