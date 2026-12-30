'use client';

import { useRef, useState, type ReactNode } from 'react';
import { Download, Loader2, Printer } from 'lucide-react';
import { useReactToPrint } from 'react-to-print';
import { EstadoCompra } from '@/components/compras/estado-compra';
import { GuiaCompraDialog } from '@/components/compras/guia-compra-dialog';
import { avisarCambioDeEcf } from '@/components/ecf/ecf-problemas-banner';
import { QrDeEcf } from '@/components/pos/receipt-content';
import { CompartirDocumento } from '@/components/sharing/compartir-documento';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Separator } from '@/components/ui/separator';
import { useAuth } from '@/context/auth-provider';
import { useCompanyProfile } from '@/context/company-profile-provider';
import { ejecutarAccionDeCompra, leerCompras } from '@/hooks/use-comprobantes-compra';
import { usePermission } from '@/hooks/use-permission';
import { useTicketProfile } from '@/hooks/use-ticket-profile';
import { useToast } from '@/hooks/use-toast';
import { useVenta } from '@/hooks/use-venta';
import {
  SECCION_DE_COMPRA, avisoDeOtroMes, conceptoDe, estadoDeCompra, rotuloIsr, type AccionCompra, type ComprobanteCompra,
} from '@/lib/comprobante-compra';
import { esperarQrEcf, fechaDMA, nombreDeEncf } from '@/lib/ecf';
import { formatCedulaOrRnc } from '@/lib/format';
import { downloadReceiptPdfFile } from '@/lib/receipt-sharing';
import { hoyLocal } from '@/lib/subscription-status';
import { formatCurrency } from '@/lib/utils';

const BOTON: Record<AccionCompra, string> = {
  consultar: 'Volver a consultar',
  emitir: 'Emitir',
  anotar: 'Ya lo emití fuera',
  reintentar: 'Reintentar',
  reemitir: 'Reemitir',
};

const quienEs = (c: ComprobanteCompra) => `${c.documento.length === 9 ? 'RNC' : 'Cédula'} ${formatCedulaOrRnc(c.documento)}`;

/** Tras resolver algo, con el comprobante como quedó (sin él si no se pudo volver a leer). */
type OnCambio = (nueva?: ComprobanteCompra) => unknown;

/** Un comprobante de compra, y su nota de crédito si la tiene: cómo está, qué falta y el documento.
 *  En el detalle de un artículo recibido, de su venta, de un gasto y de una factura. */
export function ComprobanteDeCompra({ compra, onCambio }: { compra: ComprobanteCompra; onCambio: OnCambio }) {
  return (
    <div className="space-y-3 rounded-md border p-3 text-sm print:hidden">
      <div className="flex items-center justify-between gap-2">
        <p className="font-semibold">Comprobante de compra</p>
        <GuiaCompraDialog de={compra.origen === 'venta' ? 'venta' : 'pago'} />
      </div>
      <Uno compra={compra} onCambio={onCambio} />
      {compra.nota && (
        <>
          <Separator />
          <Uno compra={compra.nota} onCambio={onCambio} />
        </>
      )}
      <Documento compra={compra} />
    </div>
  );
}

function Uno({ compra, onCambio }: { compra: ComprobanteCompra; onCambio: OnCambio }) {
  const { toast } = useToast();
  const { appUser } = useAuth();
  const { profile } = useCompanyProfile();
  const seccion = SECCION_DE_COMPRA[compra.origen];
  const puedeEditar = usePermission(seccion.permiso, 'edit');
  const esAdmin = !!appUser?.isCompanyAdmin || !!appUser?.isSuperAdmin;
  const [enCurso, setEnCurso] = useState<AccionCompra | null>(null);
  // Anotar pide el número y la fecha, y Reemitir gasta un número: los dos se confirman aquí mismo.
  const [abierta, setAbierta] = useState<'anotar' | 'reemitir' | null>(null);
  const [ncf, setNcf] = useState('');
  const [fecha, setFecha] = useState('');

  const vista = estadoDeCompra(compra, profile.ecfActiva);
  // Lo mismo que exige la base: el envío lo resuelve un administrador; un pendiente, quien edita en su sección.
  const acciones = vista.acciones.filter((a) => (a === 'reintentar' || a === 'reemitir' ? esAdmin : puedeEditar));
  const otroMes = vista.acciones.some((a) => a === 'emitir' || a === 'consultar') ? avisoDeOtroMes(compra.operadoEl, hoyLocal()) : null;

  const ejecutar = async (accion: AccionCompra) => {
    setEnCurso(accion);
    let nueva: ComprobanteCompra | undefined;
    try {
      await ejecutarAccionDeCompra(accion, compra, { ncf, fecha });
      setAbierta(null);
      // Se dice cómo quedó, no que la acción corrió.
      [nueva] = await leerCompras({ ids: [compra.modificaA ?? compra.id] });
      const queda = nueva && (compra.kind === 'nota' ? nueva.nota : nueva);
      const v = queda ? estadoDeCompra(queda, profile.ecfActiva) : null;
      toast({
        title: v ? `${v.etiqueta}${queda?.ncf ? `: ${queda.ncf}` : ''}` : 'Listo',
        description: v?.explicacion || undefined,
        variant: v?.porResolver ? 'destructive' : undefined,
      });
    } catch (e: any) {
      toast({ title: 'No se pudo completar', description: e?.message || 'Inténtalo de nuevo.', variant: 'destructive' });
    } finally {
      setEnCurso(null);
      avisarCambioDeEcf();
      await onCambio(nueva);
    }
  };

  const boton = (accion: AccionCompra, texto: string, onClick: () => void, variant: 'default' | 'outline' = 'outline', listo = true) => (
    <Button key={accion} type="button" size="sm" variant={variant} disabled={enCurso !== null || !listo} onClick={onClick}>
      {enCurso === accion && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />}
      {texto}
    </Button>
  );

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="font-mono">{compra.ncf ?? (compra.kind === 'nota' ? 'Nota sin número' : 'Sin número')}</span>
        <EstadoCompra compra={compra} ecfActiva={profile.ecfActiva} />
      </div>
      {vista.explicacion && <p className="text-xs text-muted-foreground">{vista.explicacion}</p>}
      {compra.status !== 'no_corresponde' && (
        <dl className="space-y-0.5 text-xs">
          <Renglon label="A nombre de" valor={`${compra.nombre}, ${quienEs(compra)}`} />
          {compra.origen !== 'venta' && <Renglon label="Qué fue" valor={conceptoDe(compra.concepto).nombre} />}
          <Renglon label={compra.origen === 'venta' ? 'Artículos' : 'Monto'} valor={formatCurrency(compra.base)} />
          <Renglon label="ITBIS que retiene la empresa" valor={formatCurrency(compra.itbisRetenido)} />
          {compra.isr > 0 && <Renglon label={rotuloIsr(compra.tasaIsr)} valor={formatCurrency(compra.isr)} />}
          <Renglon label="Total del comprobante" valor={formatCurrency(compra.total)} />
          {compra.kind === 'compra' && (compra.origen !== 'venta' || compra.isr > 0) && (
            <Renglon label={compra.origen === 'venta' ? 'Se le reconoció a la persona' : 'Le pagas a la persona'} valor={formatCurrency(loQueRecibe(compra))} />
          )}
        </dl>
      )}
      {compra.status === 'emitido' && !!compra.ecf?.mensajesDgii.length && (
        <div className="text-xs">
          <p className="font-medium">Mensajes de la DGII</p>
          <ul className="text-muted-foreground">
            {compra.ecf.mensajesDgii.map((m, i) => <li key={`${m.codigo}-${i}`}><span className="font-mono">{m.codigo}</span> · {m.valor}</li>)}
          </ul>
        </div>
      )}
      {vista.porResolver && !!compra.ecf?.ultimoError && !compra.ecf.mensajesDgii.length && (
        <p className="line-clamp-4 break-words text-xs text-muted-foreground">Detalle: {compra.ecf.ultimoError}</p>
      )}
      {otroMes && <p className="text-xs text-amber-700 dark:text-amber-400" role="alert">{otroMes}</p>}
      {vista.porResolver && acciones.length === 0 && (
        <p className="text-xs text-muted-foreground">Lo resuelve {vista.acciones.includes('anotar') ? `quien puede editar ${seccion.nombre}` : 'un administrador'}.</p>
      )}

      {abierta === null && acciones.length > 0 && (
        <div className="flex flex-wrap justify-end gap-2">
          {acciones.map((a, i) => boton(a, BOTON[a],
            a === 'anotar' || a === 'reemitir' ? () => { setNcf(''); setFecha(hoyLocal()); setAbierta(a); } : () => void ejecutar(a),
            i === 0 ? 'default' : 'outline'))}
        </div>
      )}
      {abierta === 'anotar' && (
        <div className="space-y-2 rounded-md bg-muted/50 p-3">
          <div className="grid gap-2 sm:grid-cols-2">
            <div className="space-y-1">
              <Label htmlFor={`ncf-${compra.id}`} className="text-xs">Número</Label>
              <Input
                id={`ncf-${compra.id}`} className="font-mono" autoComplete="off" maxLength={13} value={ncf}
                placeholder={compra.kind === 'nota' ? 'E340000000000' : 'E410000000000'}
                onChange={(e) => setNcf(e.target.value.toUpperCase().trim())} disabled={enCurso !== null}
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor={`fecha-${compra.id}`} className="text-xs">Fecha del comprobante</Label>
              <Input
                id={`fecha-${compra.id}`} type="date" min={compra.operadoEl} max={hoyLocal()} value={fecha}
                onChange={(e) => setFecha(e.target.value)} disabled={enCurso !== null}
              />
            </div>
          </div>
          <Confirmar onCancelar={() => setAbierta(null)} disabled={enCurso !== null}>
            {boton('anotar', 'Guardar número', () => void ejecutar('anotar'), 'default', ncf.length === 13 && !!fecha)}
          </Confirmar>
        </div>
      )}
      {abierta === 'reemitir' && (
        <div className="space-y-2 rounded-md bg-muted/50 p-3">
          <p className="text-xs">
            Recibirá un número nuevo y el {compra.ncf}, rechazado por la DGII, quedará reemplazado. No se puede deshacer.
          </p>
          <Confirmar onCancelar={() => setAbierta(null)} disabled={enCurso !== null}>
            {boton('reemitir', 'Reemitir', () => void ejecutar('reemitir'), 'default')}
          </Confirmar>
        </div>
      )}
    </div>
  );
}

function Renglon({ label, valor }: { label: string; valor: string }) {
  return (
    <div className="flex justify-between gap-3">
      <dt className="shrink-0 text-muted-foreground">{label}</dt>
      <dd className="break-words text-right">{valor}</dd>
    </div>
  );
}

function Confirmar({ children, onCancelar, disabled }: { children: ReactNode; onCancelar: () => void; disabled: boolean }) {
  return (
    <div className="flex justify-end gap-2">
      <Button type="button" size="sm" variant="ghost" onClick={onCancelar} disabled={disabled}>Cancelar</Button>
      {children}
    </div>
  );
}

const loQueRecibe = (c: ComprobanteCompra) => c.total - c.itbisRetenido - c.isr;

/** Imprimir y PDF, y enviar si salió de una venta. Solo del que se emitió aquí y la DGII no devolvió. */
function Documento({ compra }: { compra: ComprobanteCompra }) {
  const { toast } = useToast();
  const { sale } = useVenta(compra.saleId ?? '');
  const ref = useRef<HTMLDivElement>(null);
  const [bajando, setBajando] = useState(false);
  const imprimir = useReactToPrint({ content: () => ref.current, onBeforeGetContent: () => esperarQrEcf(ref.current) });
  if (compra.status !== 'emitido' || estadoDeCompra(compra).porResolver || (compra.saleId && !sale)) return null;

  const bajar = async () => {
    if (!ref.current) return;
    setBajando(true);
    try {
      await downloadReceiptPdfFile(ref.current, `comprobante_de_compra_${compra.ncf}.pdf`);
    } catch (e: any) {
      toast({ title: 'No se pudo hacer el PDF', description: e?.message || 'Inténtalo de nuevo.', variant: 'destructive' });
    } finally {
      setBajando(false);
    }
  };

  return (
    <>
      {sale ? <CompartirDocumento sale={sale} documento="compra" pdfRef={ref} onImprimir={imprimir} /> : (
        <div className="grid grid-cols-2 gap-2">
          <Button type="button" variant="outline" size="sm" onClick={imprimir}><Printer className="mr-1.5 h-4 w-4" /> Imprimir</Button>
          <Button type="button" variant="outline" size="sm" onClick={bajar} disabled={bajando}>
            {bajando ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> : <Download className="mr-1.5 h-4 w-4" />} PDF
          </Button>
        </div>
      )}
      {/* Fuera de pantalla, a 100 mm: de aquí salen el PDF y la impresión, como en la factura. */}
      <div style={{ position: 'absolute', left: '-9999px', top: '-9999px' }} aria-hidden>
        <div ref={ref} className="receipt-container w-[100mm] bg-white p-4 text-black"><DocumentoCompra compra={compra} /></div>
      </div>
    </>
  );
}

function DocumentoCompra({ compra }: { compra: ComprobanteCompra }) {
  const emisor = useTicketProfile(compra.sucursalId);
  return (
    <div className="space-y-3 text-xs">
      <div className="space-y-1 text-center">
        {emisor.ticketLogoUrl && (
          <div className="flex justify-center pb-1">
            <img src={emisor.ticketLogoUrl} alt="" style={{ maxHeight: 85, maxWidth: '80%', objectFit: 'contain' }} />
          </div>
        )}
        <h3 className="text-lg font-semibold">{emisor.name}</h3>
        {emisor.secondaryName && <p className="text-sm font-medium">{emisor.secondaryName}</p>}
        {emisor.address && <p>{emisor.address}</p>}
        {emisor.rnc && <p>RNC: {emisor.rnc}</p>}
        {emisor.phone && <p>Tel: {emisor.phone}</p>}
      </div>
      <Separator />
      <div>
        <p className="font-semibold">{nombreDeEncf(compra.ncf)}</p>
        <p className="font-semibold">e-NCF: {compra.ncf}</p>
        {compra.emitidoEl && <p>Fecha: {fechaDMA(compra.emitidoEl)}</p>}
        {compra.saleId && <p>Venta: #{compra.saleId.slice(0, 8).toUpperCase()}</p>}
      </div>
      <Separator />
      <div>
        <p className="font-semibold uppercase">{compra.saleId ? 'Entregado por' : 'Pagado a'}: {compra.nombre}</p>
        <p>{quienEs(compra)}</p>
      </div>
      <div className="space-y-2 border-y border-dashed border-black/50 py-3 font-mono">
        {compra.lineas.map((l, i) => (
          <div key={l.tradeInId ?? i}>
            <p className="break-words">{l.nombre}</p>
            <div className="flex justify-between pl-2"><span>Valor</span><span>{formatCurrency(l.base)}</span></div>
            <div className="flex justify-between pl-2"><span>ITBIS</span><span>{l.itbis > 0 ? formatCurrency(l.itbis) : 'Exento'}</span></div>
          </div>
        ))}
      </div>
      <div className="space-y-0.5">
        <div className="flex justify-between"><span>Subtotal</span><span>{formatCurrency(compra.base)}</span></div>
        <div className="flex justify-between"><span>ITBIS</span><span>{formatCurrency(compra.itbis)}</span></div>
        <div className="flex justify-between text-base font-bold"><span>TOTAL</span><span>{formatCurrency(compra.total)}</span></div>
        <div className="flex justify-between"><span>ITBIS retenido por la empresa</span><span>−{formatCurrency(compra.itbisRetenido)}</span></div>
        {compra.isr > 0 && (
          <div className="flex justify-between"><span>ISR retenido por la empresa ({compra.tasaIsr} %)</span><span>−{formatCurrency(compra.isr)}</span></div>
        )}
        <div className="flex justify-between font-semibold">
          <span>{compra.saleId ? 'Reconocido como parte de pago' : 'Le corresponde a la persona'}</span><span>{formatCurrency(loQueRecibe(compra))}</span>
        </div>
      </div>
      <QrDeEcf ecf={compra.ecf} desde={SECCION_DE_COMPRA[compra.origen].nombre} />
    </div>
  );
}
