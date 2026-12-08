'use client';

import { useEffect, useRef, useState } from 'react';
import { useReactToPrint } from 'react-to-print';
import { Copy, Loader2, Printer } from 'lucide-react';
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { useToast } from '@/hooks/use-toast';
import { useTicketProfile } from '@/hooks/use-ticket-profile';
import { useCompanyProfile } from '@/context/company-profile-provider';
import { slugParaEnlace } from '@/lib/receipt-sharing';
import { enlaceDeMesa } from '@/lib/restaurante-qr';
import { nuevoCodigoQrDeMesa } from '@/lib/restaurante-api';
import type { RestaurantPlace } from '@/lib/types';

/** Devuelve la función que arma el enlace del QR de una mesa con el nombre de la empresa. */
export function useEnlaceDeMesa(): (code: string) => string {
  const { profile } = useCompanyProfile();
  const empresa = slugParaEnlace(profile.linkSlug) || slugParaEnlace(profile.name);
  return (code) => enlaceDeMesa(code, empresa);
}

/** Imágenes QR (data URL) por enlace: una imagen vieja nunca se usa para un enlace nuevo. */
function useImagenesQr(enlaces: string[]): { imgs: Record<string, string>; error: boolean } {
  const [imgs, setImgs] = useState<Record<string, string>>({});
  const [error, setError] = useState(false);
  const clave = JSON.stringify(enlaces);
  useEffect(() => {
    let vivo = true;
    setError(false);
    (async () => {
      const QRCode = (await import('qrcode')).default;
      const out: Record<string, string> = {};
      for (const url of JSON.parse(clave) as string[]) {
        out[url] = await QRCode.toDataURL(url, { margin: 1, width: 300 });
      }
      if (vivo) setImgs(out);
    })().catch(() => { if (vivo) setError(true); });
    return () => { vivo = false; };
  }, [clave]);
  return { imgs, error };
}

function TarjetaQr({ nombre, negocio, logo, imagen, error }: { nombre: string; negocio: string; logo?: string | null; imagen?: string; error?: boolean }) {
  return (
    <div className="qr-tarjeta flex flex-col items-center gap-2 rounded-md border border-black bg-white p-4 text-center text-black" style={{ breakInside: 'avoid', pageBreakInside: 'avoid' }}>
      {logo && <img src={logo} alt="" style={{ maxHeight: 60, maxWidth: '70%', objectFit: 'contain' }} />}
      <p className="text-base font-semibold">{negocio}</p>
      <p className="text-2xl font-bold">{nombre}</p>
      {error && !imagen && <p className="text-sm text-destructive">No se pudo generar el QR.</p>}
      {imagen && <img src={imagen} alt={`QR de ${nombre}`} style={{ width: 200, height: 200 }} />}
      <p className="text-sm">Escanea para ver el menú y pedir</p>
    </div>
  );
}

/** Diálogo con el QR de una mesa: enlace, copiar, imprimir y cambiar el código. */
export function QrMesaDialog({ place, branchId, canEdit, onClose, onChanged }: {
  place: RestaurantPlace | null;
  branchId: string;
  canEdit: boolean;
  onClose: () => void;
  onChanged: () => void;
}) {
  const { toast } = useToast();
  const profile = useTicketProfile(branchId);
  const enlaceDe = useEnlaceDeMesa();
  const enlace = place ? enlaceDe(place.qrCode) : '';
  const { imgs, error: errorQr } = useImagenesQr(place ? [enlace] : []);
  const imagen = place ? imgs[enlace] : undefined;
  const printRef = useRef<HTMLDivElement>(null);
  const print = useReactToPrint({ content: () => printRef.current });
  const [confirmando, setConfirmando] = useState(false);
  const [trabajando, setTrabajando] = useState(false);

  useEffect(() => { setConfirmando(false); }, [place?.id]);

  const copiar = async () => {
    try {
      await navigator.clipboard.writeText(enlace);
      toast({ title: 'Enlace copiado' });
    } catch {
      toast({ title: 'No se pudo copiar', description: 'Selecciona el enlace y cópialo a mano.', variant: 'destructive' });
    }
  };

  const cambiar = async () => {
    if (!place) return;
    setTrabajando(true);
    const r = await nuevoCodigoQrDeMesa(place.id);
    setTrabajando(false);
    if (!r.ok) { toast({ title: 'No se pudo cambiar el código', description: r.error, variant: 'destructive' }); return; }
    setConfirmando(false);
    toast({ title: 'Código cambiado', description: 'Imprime el QR nuevo para esta mesa.' });
    onChanged();
  };

  return (
    <Dialog open={!!place} onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="sm:max-w-sm max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>QR de {place?.name}</DialogTitle>
          <DialogDescription>El cliente lo escanea con el celular para ver el menú y pedir.</DialogDescription>
        </DialogHeader>
        {place && (
          <div className="space-y-3">
            <div ref={printRef} className="qr-hoja p-4">
              <TarjetaQr nombre={place.name} negocio={profile.name} logo={profile.ticketLogoUrl} imagen={imagen} error={errorQr} />
            </div>
            <div className="flex gap-2">
              <Input readOnly value={enlace} aria-label="Enlace del QR" onFocus={(e) => e.currentTarget.select()} />
              <Button variant="outline" size="icon" aria-label="Copiar enlace" onClick={copiar}><Copy className="h-4 w-4" /></Button>
            </div>
            {confirmando && (
              <div role="alert" className="space-y-2 rounded-md border border-destructive p-3 text-sm">
                <p>¿Seguro? El QR impreso de esta mesa dejará de funcionar.</p>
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
        <DialogFooter className="gap-2 sm:gap-2">
          {canEdit && !confirmando && (
            <Button variant="outline" onClick={() => setConfirmando(true)}>Cambiar código</Button>
          )}
          <Button onClick={() => print()} disabled={!place || !imagen}><Printer className="mr-2 h-4 w-4" />Imprimir</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Botón «Imprimir todos»: una hoja con una tarjeta por mesa activa. */
export function ImprimirTodosQr({ mesas, branchId }: { mesas: RestaurantPlace[]; branchId: string }) {
  const profile = useTicketProfile(branchId);
  const enlaceDe = useEnlaceDeMesa();
  const { imgs, error: errorQr } = useImagenesQr(mesas.map((m) => enlaceDe(m.qrCode)));
  const printRef = useRef<HTMLDivElement>(null);
  const print = useReactToPrint({ content: () => printRef.current });
  const listo = mesas.length > 0 && mesas.every((m) => imgs[enlaceDe(m.qrCode)]);

  return (
    <>
      <Button variant="outline" disabled={!listo} onClick={() => print()}>
        <Printer className="mr-2 h-4 w-4" />Imprimir todos
      </Button>
      {/* Hoja fuera de pantalla: dos tarjetas por fila, sin partir ninguna. */}
      <div aria-hidden="true" style={{ position: 'absolute', left: '-9999px', top: '-9999px' }}>
        <div ref={printRef} className="qr-hoja grid grid-cols-2 gap-4 bg-white p-8" style={{ width: '190mm' }}>
          {mesas.map((m) => (
            <TarjetaQr key={m.id} nombre={m.name} negocio={profile.name} logo={profile.ticketLogoUrl} imagen={imgs[enlaceDe(m.qrCode)]} error={errorQr} />
          ))}
        </div>
      </div>
    </>
  );
}
