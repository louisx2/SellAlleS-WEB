'use client';

import { useEffect, useRef, useState } from 'react';
import { useReactToPrint } from 'react-to-print';
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Separator } from '@/components/ui/separator';
import { Loader2, MessageSquare, Send } from 'lucide-react';
import { BotonesDocumento } from '@/components/sharing/compartir-documento';
import { useToast } from '@/hooks/use-toast';
import { useTicketProfile } from '@/hooks/use-ticket-profile';
import {
  abrirPestanaParaWhatsApp, abrirWhatsAppConTexto, compartirReciboDeRecepcion, downloadReceiptPdfFile,
  enviarReciboDeRecepcionPorCorreo, generateReceiptPdf,
} from '@/lib/receipt-sharing';
import { formatCurrency } from '@/lib/utils';
import { ANSWER_LABEL, camposDeFicha, caseNumber, valorDeFicha } from '@/lib/taller';
import { useEnlaceSeguimiento } from './use-enlace-seguimiento';
import type { EquipmentType, Service, TallerSettings } from '@/lib/types';

const fecha = (d: Date) => d.toLocaleString('es-DO', { dateStyle: 'short', timeStyle: 'short' });

function Linea({ k, v }: { k: string; v?: string | null }) {
  if (!v) return null;
  return (
    <p className="uppercase"><span className="font-semibold">{k}:</span> {v}</p>
  );
}

function Cuerpo({ service, equipmentType, settings }: {
  service: Service; equipmentType?: EquipmentType; settings?: TallerSettings | null;
}) {
  const profile = useTicketProfile(service.branchName);
  const extra = equipmentType?.extraFields ?? [];
  const esReparacion = service.isRepair;
  // QR con el enlace de seguimiento: el cliente lo escanea y ve cómo va su orden.
  const [qr, setQr] = useState<string | null>(null);
  const enlace = useEnlaceSeguimiento()(service.trackingCode);
  useEffect(() => {
    if (!enlace) return;
    let vivo = true;
    (async () => {
      const QRCode = (await import('qrcode')).default;
      const url = await QRCode.toDataURL(enlace, { margin: 1, width: 200 });
      if (vivo) setQr(url);
    })().catch(() => {});
    return () => { vivo = false; };
  }, [enlace]);
  return (
    <div className="text-left space-y-1 text-black">
      {profile.ticketLogoUrl && (
        <div className="flex justify-center pb-1">
          <img src={profile.ticketLogoUrl} alt="" style={{ maxHeight: 85, maxWidth: '80%', objectFit: 'contain' }} />
        </div>
      )}
      <h3 className="text-lg font-semibold text-center">{profile.name}</h3>
      {profile.secondaryName && <p className="text-sm font-medium text-center">{profile.secondaryName}</p>}
      <div className="text-xs text-center">
        {profile.address && <p>{profile.address}</p>}
        {profile.rnc && <p>RNC: {profile.rnc}</p>}
        {profile.phone && <p>Tel: {profile.phone}</p>}
      </div>
      <Separator className="my-2" />
      <div className="text-center">
        <p className="text-sm font-semibold uppercase">Recibo de recepción</p>
        <p className="text-2xl font-bold tracking-wide">{caseNumber(service.id)}</p>
      </div>
      <div className="text-xs space-y-0.5">
        <Linea k="Fecha" v={fecha(service.createdAt)} />
        <Linea k="Recibió" v={service.receivedByName} />
        {service.promisedAt && <Linea k="Prometido para" v={service.promisedAt.toLocaleDateString('es-DO')} />}
      </div>
      <Separator className="my-2" />
      <div className="text-xs space-y-0.5">
        <Linea k="Cliente" v={service.customer?.name ?? 'Consumidor final'} />
        <Linea k="Teléfono" v={service.customer?.phone} />
        {service.broughtByName && (
          <Linea k="Lo trajo" v={[service.broughtByName, service.broughtByPhone].filter(Boolean).join(' · ')} />
        )}
      </div>
      <Separator className="my-2" />
      <div className="text-xs space-y-0.5">
        {/* Los campos con los nombres de su tipo de ficha («Nombre», «Raza», «Placa»…). */}
        <Linea k={esReparacion ? 'Equipo' : 'Qué se atiende'} v={equipmentType?.name} />
        {camposDeFicha(equipmentType).map((f) => <Linea key={f.key} k={f.label} v={valorDeFicha(service, f.key)} />)}
        {/* La clave nunca se imprime: solo se dice que se anotó, y solo si el tipo la pide. */}
        {equipmentType?.asksPassword && service.equipmentPassword && <Linea k="Clave/patrón" v="anotada" />}
        {extra.map((f) => <Linea key={f.key} k={f.label} v={service.equipmentDetails[f.key]} />)}
        <Linea k={esReparacion ? 'Deja' : 'Lo que deja'} v={service.accessories} />
      </div>
      {service.description.trim() && (
        <div className="text-xs pt-1">
          <p className="font-semibold uppercase">{esReparacion ? 'Falla reportada' : 'Detalle'}</p>
          <p>{service.description}</p>
        </div>
      )}
      {service.intakeChecklist.length > 0 && (
        <>
          <Separator className="my-2" />
          <div className="text-xs">
            <p className="font-semibold uppercase">Cómo llegó</p>
            {service.intakeChecklist.map((c) => (
              <p key={c.itemId}>
                {c.label}: <span className="font-semibold">{ANSWER_LABEL[c.answer]}</span>{c.note ? ` — ${c.note}` : ''}
              </p>
            ))}
          </div>
        </>
      )}
      {(service.estimate != null || service.total > 0) && (
        <>
          <Separator className="my-2" />
          <div className="text-xs space-y-0.5">
            {service.estimate != null && <Linea k="Presupuesto aprox." v={formatCurrency(service.estimate)} />}
            {service.total > 0 && <Linea k="Total de la orden" v={formatCurrency(service.total)} />}
          </div>
        </>
      )}
      {settings?.terms && (
        <>
          <Separator className="my-2" />
          <p className="text-[10px] leading-snug whitespace-pre-line">{settings.terms}</p>
        </>
      )}
      <div className="pt-8 text-xs">
        <div className="border-t border-black pt-1 text-center">Firma del cliente</div>
      </div>
      {qr && (
        <div className="flex flex-col items-center pt-3">
          <img src={qr} alt="" style={{ width: 110, height: 110 }} />
          <p className="text-[10px] text-center">Escanea para ver cómo va {esReparacion ? 'tu equipo' : 'tu orden'}</p>
        </div>
      )}
      <p className="pt-2 text-center text-[10px]">
        {esReparacion ? 'Presente este recibo para retirar su equipo.' : 'Presente este recibo al retirar.'}
      </p>
    </div>
  );
}

/** Recibo de recepción: solo para órdenes que se quedan en el negocio (quien lo
 *  abre lo decide con `service.staysInShop`). */
export function ReciboRecepcionDialog({ open, onOpenChange, service, equipmentType, settings }: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  service: Service;
  equipmentType?: EquipmentType;
  settings?: TallerSettings | null;
}) {
  const printRef = useRef<HTMLDivElement>(null);
  const print = useReactToPrint({ content: () => printRef.current });
  // El PDF sale de una copia fuera de pantalla, con ancho fijo y márgenes, como
  // el ticket de venta. Sacarlo del recibo del diálogo (con scroll y sin margen
  // propio) lo dejaba pegado al borde y cortado al final.
  const pdfRef = useRef<HTMLDivElement>(null);
  const { toast } = useToast();
  const profile = useTicketProfile(service.branchName);
  const seguimiento = useEnlaceSeguimiento()(service.trackingCode);
  const [trabajando, setTrabajando] = useState(false);
  const [correoAbierto, setCorreoAbierto] = useState(false);
  const [correo, setCorreo] = useState(service.customer?.email ?? '');
  // WhatsApp pregunta el número antes de mandar: viene el del cliente (o el de
  // quien lo trajo) y se puede cambiar. Vacío, WhatsApp abre para elegir el chat.
  const [whatsAbierto, setWhatsAbierto] = useState(false);
  // Texto ya armado, por si el navegador bloqueó la pestaña de WhatsApp.
  const [pendiente, setPendiente] = useState<string | null>(null);

  const telefono = service.customer?.phone || service.broughtByPhone || undefined;
  const [numero, setNumero] = useState(telefono ?? '');
  const nombre = (service.customer?.name ?? service.broughtByName ?? '').split(' ')[0];
  const archivo = `recibo-de-recepcion-${caseNumber(service.id).replace('#', '')}.pdf`;

  const pdf = async () => {
    if (!pdfRef.current) throw new Error('No se pudo ubicar el recibo para generar el PDF.');
    return generateReceiptPdf(pdfRef.current, archivo);
  };

  const porWhatsApp = async () => {
    const ventana = abrirPestanaParaWhatsApp(); // antes de cualquier await (escritorio)
    setTrabajando(true);
    setPendiente(null);
    try {
      const r = await compartirReciboDeRecepcion(service.id, await pdf(), (url, venceEl) => [
        `Hola${nombre ? ` ${nombre}` : ''}, aquí está el recibo de recepción de tu orden ${caseNumber(service.id)} en ${profile.name}:`,
        url,
        `(Disponible hasta el ${new Date(venceEl).toLocaleDateString('es-DO')}.)`,
        ...(seguimiento ? ['', `Mira cómo va tu orden: ${seguimiento}`] : []),
      ].join('\n'), numero.trim() || undefined, ventana);
      if (!r.abrioWhatsApp) {
        setPendiente(r.texto);
        toast({ title: 'Recibo listo', description: 'Toca «Abrir WhatsApp» para mandarlo.' });
      } else {
        setWhatsAbierto(false);
      }
    } catch (e) {
      ventana?.close();
      toast({ title: 'No se pudo enviar el recibo', description: e instanceof Error ? e.message : String(e), variant: 'destructive' });
    } finally {
      setTrabajando(false);
    }
  };

  const porCorreo = async () => {
    const destino = correo.trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(destino)) {
      toast({ title: 'Escribe un correo válido', variant: 'destructive' });
      return;
    }
    setTrabajando(true);
    try {
      await enviarReciboDeRecepcionPorCorreo(service.id, destino, await pdf());
      toast({ title: 'Recibo enviado', description: `Se mandó a ${destino}.` });
      setCorreoAbierto(false);
    } catch (e) {
      toast({ title: 'No se pudo enviar el correo', description: e instanceof Error ? e.message : String(e), variant: 'destructive' });
    } finally {
      setTrabajando(false);
    }
  };

  const descargar = async () => {
    if (!pdfRef.current) return;
    setTrabajando(true);
    try { await downloadReceiptPdfFile(pdfRef.current, archivo); }
    catch (e) { toast({ title: 'No se pudo generar el PDF', description: e instanceof Error ? e.message : String(e), variant: 'destructive' }); }
    finally { setTrabajando(false); }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-sm max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Recibo de recepción</DialogTitle>
          <DialogDescription>Imprímelo o mándaselo al cliente por WhatsApp o correo.</DialogDescription>
        </DialogHeader>
        <div className="rounded-md border bg-white p-3">
          <div ref={printRef} className="receipt-container">
            <Cuerpo service={service} equipmentType={equipmentType} settings={settings} />
          </div>
        </div>
        {/* Copia para el PDF (WhatsApp, correo y descarga): fuera de pantalla, a
            80 mm como un ticket, con su propio margen. */}
        <div aria-hidden="true" style={{ position: 'absolute', left: '-9999px', top: '-9999px' }}>
          <div ref={pdfRef} className="w-[80mm] bg-white p-4 text-black">
            <Cuerpo service={service} equipmentType={equipmentType} settings={settings} />
          </div>
        </div>
        <div className="space-y-2">
          <BotonesDocumento
            onImprimir={() => print()}
            onWhatsApp={() => { setCorreoAbierto(false); setPendiente(null); setWhatsAbierto(true); }}
            onCorreo={() => { setWhatsAbierto(false); setCorreoAbierto((v) => !v); }}
            onPdf={descargar}
            disabled={trabajando}
          />
          {trabajando && (
            <p className="flex items-center gap-2 text-xs text-muted-foreground"><Loader2 className="h-3.5 w-3.5 animate-spin" />Preparando el recibo…</p>
          )}
          {pendiente && (
            <Button variant="outline" size="sm" className="w-full" onClick={() => abrirWhatsAppConTexto(pendiente, numero.trim() || undefined)}>
              <MessageSquare className="mr-2 h-4 w-4" />Abrir WhatsApp
            </Button>
          )}
          {whatsAbierto && !pendiente && (
            // El envío sale del botón de este formulario: es un clic del usuario,
            // así el navegador deja abrir la pestaña de WhatsApp.
            <form className="space-y-1.5 rounded-md border p-3" onSubmit={(e) => { e.preventDefault(); porWhatsApp(); }}>
              <label htmlFor="recibo-whatsapp" className="text-sm font-medium">WhatsApp del cliente</label>
              <div className="flex gap-2">
                <Input
                  id="recibo-whatsapp" type="tel" inputMode="tel" autoFocus placeholder="809-000-0000"
                  value={numero} onChange={(e) => setNumero(e.target.value)} disabled={trabajando}
                />
                <Button type="submit" disabled={trabajando}><MessageSquare className="mr-1 h-4 w-4" />Enviar</Button>
              </div>
              <p className="text-xs text-muted-foreground">
                {numero.trim() ? 'Revisa que sea el número correcto.' : 'Sin número, WhatsApp abre para que elijas el chat.'}
              </p>
            </form>
          )}
          {correoAbierto && (
            <form className="space-y-1.5 rounded-md border p-3" onSubmit={(e) => { e.preventDefault(); porCorreo(); }}>
              <label htmlFor="recibo-correo" className="text-sm font-medium">Correo del cliente</label>
              <div className="flex gap-2">
                <Input
                  id="recibo-correo" type="email" placeholder="ejemplo@correo.com"
                  value={correo} onChange={(e) => setCorreo(e.target.value)} disabled={trabajando}
                />
                <Button type="submit" disabled={trabajando || !correo.trim()}><Send className="mr-1 h-4 w-4" />Enviar</Button>
              </div>
              {service.customer && !service.customer.email && (
                <p className="text-xs text-muted-foreground">El cliente no tiene correo registrado.</p>
              )}
            </form>
          )}
        </div>
        <DialogFooter>
          <Button variant="secondary" onClick={() => onOpenChange(false)}>Cerrar</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
