'use client';

import type { EcfDocumento, Sale } from '@/lib/types';
import { useTicketProfile } from '@/hooks/use-ticket-profile';
import { formatCurrency } from '@/lib/utils';
import { formatLineQty } from '@/lib/line-format';
import { itbisDeLaLinea } from '@/lib/totales-venta';
import { ECF_QR_ATRIBUTO, ecfConProblema, esEcf, nombreDeEncf } from '@/lib/ecf';
import { Separator } from '@/components/ui/separator';
import { Badge } from '../ui/badge';
import { cn } from '@/lib/utils';
import { useState, useEffect } from 'react';
import { useCompanyProfile } from '@/context/company-profile-provider';
import { lineasDatosCliente } from '@/lib/datos-cliente';
import { pagadoEnDinero } from '@/lib/parte-de-pago';
import { DescuentoDeRecibido } from '@/components/compras/descuento-de-recibido';

interface ReceiptProps {
  sale: Sale;
}

const ncfTypeText = {
    consumer: 'Consumidor Final',
    fiscal: 'Crédito Fiscal',
    gubernamental: 'Gubernamental',
    regimen_especial: 'Régimen Especial',
}

const paymentMethodText = {
  cash: 'Efectivo',
  card: 'Tarjeta',
  transfer: 'Transferencia',
  credit: 'Crédito',
  financing: 'Financiamiento'
};

interface ReceiptHeaderProps extends ReceiptProps {
  /** El cajero marcó "Incluir datos del cliente en la factura". Solo surte
   *  efecto si la empresa tiene la opción encendida en Ajustes. */
  showCustomerInfo?: boolean;
}

export function ReceiptHeader({ sale, showCustomerInfo = false }: ReceiptHeaderProps) {
  // Perfil efectivo del ticket: datos de la sucursal donde se hizo la venta
  // (sale.branchId guarda el nombre), con herencia de la empresa por campo.
  const profile = useTicketProfile(sale.branchId);
  const { profile: company } = useCompanyProfile();
  // Para el chofer que entrega: dirección, teléfono... lo que la empresa eligió.
  const datosCliente = showCustomerInfo && company.receiptCustomerInfoEnabled
    ? lineasDatosCliente(sale.customer, company.receiptCustomerFields)
    : [];

  return (
    <div className="text-left space-y-1">
      {profile.ticketLogoUrl && (
        <div className="flex justify-center pb-1">
          <img src={profile.ticketLogoUrl} alt="" style={{ maxHeight: 85, maxWidth: '80%', objectFit: 'contain' }} />
        </div>
      )}
      <h3 className="text-lg font-semibold text-center">{profile.name}</h3>
      {profile.secondaryName && <p className="text-sm font-medium text-center">{profile.secondaryName}</p>}
       <div className="text-xs text-muted-foreground text-center">
        {profile.address && <p>{profile.address}</p>}
        {profile.rnc && <p>RNC: {profile.rnc}</p>}
        {profile.phone && <p>Tel: {profile.phone}</p>}
      </div>
      <Separator className="my-2" />
      <div className="text-sm pt-1">
        <p className="text-left text-xs font-semibold uppercase">Recibo de Venta</p>
        <p className="text-left text-xs uppercase">ID: #{sale.id.slice(0, 8).toUpperCase()}</p>
        <p className="text-left text-xs uppercase">Fecha: {new Date(sale.createdAt).toLocaleString('es-DO')}</p>
        <p className="text-left text-xs uppercase">Sucursal: {sale.branchId}</p>
        {sale.userName && <p className="text-left text-xs uppercase">Le atendió: {sale.userName}</p>}
      </div>
       <Separator className="my-2" />
       <div className="text-left pt-1 text-xs">
          <p className="font-semibold uppercase">CLIENTE: {sale.customer?.name ?? 'Consumidor Final'}</p>
          {sale.customer?.rnc && <p><span className="font-semibold uppercase">RNC:</span> {sale.customer.rnc}</p>}
          {datosCliente.map((l) => (
            <p key={l.etiqueta} className="break-words">
              <span className="font-semibold uppercase">{l.etiqueta}:</span> {l.valor}
            </p>
          ))}
       </div>
       {/* Solo las ventas que pidieron comprobante llevan NCF. Imprimir
           "NCF: N/A" en las demás hacía parecer que el fiscal falló. Un e-NCF
           (E + tipo + secuencia) se titula con el nombre de su tipo. */}
       {sale.ncf && (
         <>
           <Separator className="my-2" />
           <div className="text-left pt-1 text-xs">
              {esEcf(sale.ncf) ? (
                <>
                  <p className="font-semibold">{nombreDeEncf(sale.ncf)}</p>
                  <p className="font-semibold">e-NCF: {sale.ncf}</p>
                </>
              ) : (
                <>
                  <p className="font-semibold uppercase">COMPROBANTE: {ncfTypeText[sale.ncfType]}</p>
                  <p className="font-semibold uppercase">NCF: {sale.ncf}</p>
                </>
              )}
           </div>
         </>
       )}
    </div>
  );
}

export function ReceiptItems({ sale }: ReceiptProps) {
    // Venta con precios ITBIS incluido: el impuesto se desglosa hacia adentro
    // (parte del precio), no se suma encima.
    const included = !!sale.itbisIncluded;
    return (
        <div className="space-y-3 font-mono text-xs py-3 border-t border-b border-dashed border-foreground/50">
            {sale.items.map(item => {
              const price = item.customPrice ?? item.product.price;
              const originalPrice = item.product.price;
              const hasDiscount = item.customPrice !== undefined && item.customPrice < originalPrice;
              // El renglón se imprime en bruto (precio de lista) y la rebaja se
              // resta aparte: impreso ya rebajado, la línea "Desc." se lee como
              // una segunda rebaja y el papel no cuadra contra el total.
              // Un precio manual por encima del de lista no es descuento: ahí el
              // bruto es lo que se cobró, si no el ticket mostraría de menos.
              const unitPrice = hasDiscount ? originalPrice : price;
              const itemGross = unitPrice * item.quantity;
              // El ITBIS es el que se cobró de verdad: sobre el precio rebajado.
              const itemItbis = itbisDeLaLinea(sale, item);
              const itemDiscountAmount = hasDiscount ? (originalPrice - (item.customPrice ?? 0)) * item.quantity : 0;

              return (
                <div key={item.cartItemId}>
                  <p>{item.product.name}</p>
                  <div className="flex justify-between pl-2">
                    <span>{formatLineQty(item)} x {formatCurrency(unitPrice)}</span>
                    <span>{formatCurrency(itemGross)}</span>
                  </div>
                   {hasDiscount && (
                      <div className="flex justify-between text-green-600 pl-2">
                          <span>Desc.</span>
                          <span>-{formatCurrency(itemDiscountAmount)}</span>
                      </div>
                  )}
                  {item.product.itbis && (
                    <div className="flex justify-between text-muted-foreground pl-2">
                        <span>{included ? 'ITBIS incl.' : 'ITBIS'}</span>
                        <span>{formatCurrency(itemItbis)}</span>
                    </div>
                  )}
                </div>
              )
            })}
        </div>
    );
}

export function ReceiptTotals({ sale }: ReceiptProps) {
  // Renglones: sumar cantidades no cuenta artículos si se mezclan libras con
  // unidades ("Artículos: 4.7" no le dice nada al cliente).
  const totalLines = sale.items.length;
  const totalDiscount = sale.items.reduce((acc, item) => {
    const originalPrice = item.product.price;
    if (item.customPrice !== undefined && item.customPrice < originalPrice) {
      return acc + (originalPrice - item.customPrice) * item.quantity;
    }
    return acc;
  }, 0);

  // sale.subtotal se guarda ya neto de descuentos, así que imprimirlo tal cual
  // junto a la línea "Descuentos" no cuadra a la vista (7,800 - 75 ≠ 7,800).
  // El ticket lo muestra en bruto y deja que la resta lleve al total.
  const grossSubtotal = sale.subtotal + totalDiscount;

  // Lo pagado con artículos recibidos; `amountPaid` lo incluye.
  const recibido = sale.tradeInTotal ?? 0;
  const paymentMethodStyles = {
    cash: 'bg-green-100 border-green-600 text-green-800',
    card: 'bg-blue-100 border-blue-600 text-blue-800',
    transfer: 'bg-orange-100 border-orange-500 text-orange-800',
    credit: 'bg-red-100 border-red-500 text-red-800',
    financing: 'bg-purple-100 border-purple-600 text-purple-800',
  };

  return (
    <>
      <div className="space-y-0.5 text-xs">
          <div className="flex justify-between">
              <span className="uppercase font-medium">Total de Artículos:</span>
              <span>{totalLines}</span>
          </div>
          <div className="flex justify-between">
              <span className="uppercase">Subtotal:</span>
              <span>{formatCurrency(grossSubtotal)}</span>
          </div>
          {totalDiscount > 0 && (
              <div className="flex justify-between text-green-600">
                  <span className="uppercase">Descuentos:</span>
                  <span>-{formatCurrency(totalDiscount)}</span>
              </div>
          )}
          <div className="flex justify-between">
              <span className="uppercase">{sale.itbisIncluded ? 'ITBIS Incluido:' : 'ITBIS Total:'}</span>
              <span>{formatCurrency(sale.itbisAmount)}</span>
          </div>
          {!!sale.propinaLegal && (
              <div className="flex justify-between">
                  <span className="uppercase">Propina legal (10 %):</span>
                  <span>{formatCurrency(sale.propinaLegal)}</span>
              </div>
          )}
      </div>
      
      <Separator className="my-2 border-dashed" />
      <div className="flex justify-between items-baseline font-bold">
        <span className="text-base uppercase">TOTAL:</span>
        <span className="text-lg">{formatCurrency(sale.total)}</span>
      </div>
      {recibido > 0 && (
        <div className="mt-1 space-y-1 text-sm">
          {/* Sin permiso para ver Recibidos no llegan los nombres: queda el valor. */}
          {(sale.tradeIns ?? [{ name: '', identifier: undefined, value: recibido, agreedValue: undefined }]).map((t, i) => (
            <div key={i} className="flex justify-between gap-2">
              <span className="min-w-0 break-words">
                Artículo recibido{t.name ? `: ${t.name}` : ''}{t.identifier ? ` · ${t.identifier}` : ''}
                <DescuentoDeRecibido item={t} />
              </span>
              <span className="shrink-0">−{formatCurrency(t.value)}</span>
            </div>
          ))}
        </div>
      )}

     <Separator className="my-2" />

     <div className="space-y-1 text-sm">
       <div className="flex justify-between items-center">
          <span className="uppercase">Método de Pago:</span>
          <Badge 
            variant="outline" 
            className={cn("capitalize font-semibold", paymentMethodStyles[sale.paymentMethod])}
          >
            {recibido > 0 && recibido >= sale.total ? 'Artículo recibido' : paymentMethodText[sale.paymentMethod]}
          </Badge>
       </div>
       {sale.paymentReference && (
          <div className="flex justify-between items-center">
              <span className="uppercase">Referencia:</span>
              <span>{sale.paymentReference}</span>
          </div>
       )}
       <div className="flex justify-between items-center">
          <span className="uppercase">{recibido > 0 ? 'Pagado en dinero:' : 'Monto Pagado:'}</span>
          <span className="font-medium">{formatCurrency(recibido > 0 ? pagadoEnDinero(sale) : sale.amountPaid)}</span>
       </div>
        <div className="flex justify-between items-center font-semibold">
            <span className="uppercase">Devolución:</span>
            <span>{formatCurrency(sale.paymentMethod === 'cash' ? Math.max(0, sale.amountPaid - sale.total) : 0)}</span>
        </div>
       {sale.paymentStatus !== 'paid' && (
          <div className="flex justify-between items-center font-bold text-red-600 mt-1">
              <span className="uppercase">BALANCE PENDIENTE:</span>
              <span>{formatCurrency(sale.total - sale.amountPaid)}</span>
          </div>
       )}
     </div>
    </>
  );
}


/** Código de barras o QR con el ID de la venta, según la configuración de
 *  impresión. Se genera aquí mismo como imagen `data:` en vez de pedírselo a
 *  bwipjs-api / qrserver: así no depende de que esos servicios respondan, y
 *  html2canvas lo puede pintar en el PDF que se le envía al cliente (una imagen
 *  de otro dominio sin CORS sale en blanco o rompe el lienzo). */
export function ReceiptBarcode({ sale, className }: ReceiptProps & { className?: string }) {
  const [showBarcode, setShowBarcode] = useState(true);
  const [barcodeType, setBarcodeType] = useState<'code128' | 'qr'>('code128');
  const [src, setSrc] = useState<string | null>(null);

  useEffect(() => {
    if (typeof window !== 'undefined') {
      setShowBarcode(localStorage.getItem('showBarcode') !== 'false');
      setBarcodeType((localStorage.getItem('barcodeType') as any) || 'code128');
    }
  }, []);

  // En un e-CF el único QR que vale es el de la DGII (ReceiptEcf): otro al lado
  // se confunde con él y un lector podría tomar el equivocado. El código de
  // barras sí se queda.
  const omitir = esEcf(sale.ncf) && barcodeType === 'qr';

  useEffect(() => {
    if (!showBarcode || omitir) return;
    let cancelado = false;
    (async () => {
      try {
        let url: string;
        if (barcodeType === 'qr') {
          const QRCode = (await import('qrcode')).default;
          url = await QRCode.toDataURL(sale.id, { margin: 1, width: 200 });
        } else {
          const JsBarcode = (await import('jsbarcode')).default;
          const canvas = document.createElement('canvas');
          JsBarcode(canvas, sale.id.slice(0, 8).toUpperCase(), {
            format: 'CODE128',
            displayValue: false,
            height: 40,
            margin: 0,
          });
          url = canvas.toDataURL('image/png');
        }
        if (!cancelado) setSrc(url);
      } catch (error) {
        console.error('No se pudo generar el código de la factura', error);
      }
    })();
    return () => {
      cancelado = true;
    };
  }, [showBarcode, omitir, barcodeType, sale.id]);

  if (!showBarcode || omitir || !src) return null;

  return (
    <div className={cn('flex flex-col items-center justify-center mt-6 pt-4 border-t border-dashed gap-1', className)}>
      {barcodeType === 'code128' ? (
        <img src={src} alt="Código de barras" className="h-10 w-auto mix-blend-multiply" />
      ) : (
        <img src={src} alt="Código QR" className="w-20 h-20" />
      )}
    </div>
  );
}

/** Lo que hace válido un e-CF impreso: el QR de la DGII, el código de seguridad y
 *  la fecha de firma. Sin firma todavía (el servidor la sigue intentando) no hay
 *  nada de eso, y el ticket lo dice en vez de salir sin QR sin explicación. El QR
 *  se genera aquí como imagen `data:`, igual que en ReceiptBarcode, para que
 *  html2canvas lo pinte en el PDF. No imprime nada si la venta no es e-CF.
 *
 *  Mientras el QR se dibuja, el bloque lleva `data-ecf-qr="cargando"`: el PDF y
 *  la impresión esperan con `esperarQrEcf` a que deje de estarlo. */
export function ReceiptEcf({ sale, className }: ReceiptProps & { className?: string }) {
  return esEcf(sale.ncf) ? <QrDeEcf ecf={sale.ecf} className={className} /> : null;
}

/** El pie fiscal de cualquier e-CF. `desde`: la pantalla donde se vuelve a imprimir. */
export function QrDeEcf({ ecf, desde = 'Movimientos', className }: { ecf?: EcfDocumento; desde?: string; className?: string }) {
  const qrUrl = ecf?.qrUrl;
  const [src, setSrc] = useState<string | null>(null);
  const [falloQr, setFalloQr] = useState(false);

  useEffect(() => {
    setSrc(null);
    setFalloQr(false);
    if (!qrUrl) return;
    let cancelado = false;
    (async () => {
      try {
        const QRCode = (await import('qrcode')).default;
        const url = await QRCode.toDataURL(qrUrl, { margin: 1, width: 200 });
        if (!cancelado) setSrc(url);
      } catch (error) {
        console.error('No se pudo generar el código QR del comprobante electrónico', error);
        // Sin esto el PDF esperaría el límite completo por un QR que no viene.
        if (!cancelado) setFalloQr(true);
      }
    })();
    return () => {
      cancelado = true;
    };
  }, [qrUrl]);

  if (!qrUrl) {
    // "En proceso" es lo que el servidor sigue intentando solo. Si el documento
    // quedó rechazado, con error o sin cupo, esperar no lo arregla: alguien
    // tiene que corregirlo, y el ticket no debe prometer que ya viene.
    return (
      <div className={cn('border-t border-dashed pt-3 text-center text-xs', className)}>
        <p>
          {ecfConProblema(ecf?.estado)
            ? `Comprobante electrónico pendiente de corrección. Reimprima desde ${desde} cuando se haya corregido.`
            : `Comprobante electrónico en proceso. Reimprima desde ${desde} para obtener el código QR.`}
        </p>
      </div>
    );
  }

  return (
    <div
      {...{ [ECF_QR_ATRIBUTO]: src ? 'listo' : falloQr ? 'error' : 'cargando' }}
      className={cn('flex flex-col items-center gap-1 border-t border-dashed pt-3 text-center text-xs', className)}
    >
      {src && <img src={src} alt="Código QR del comprobante electrónico" className="w-28 h-28" />}
      {ecf?.securityCode && <p>Código de seguridad: {ecf.securityCode}</p>}
      {ecf?.signedAt && <p>Fecha de firma: {ecf.signedAt}</p>}
    </div>
  );
}

export function ReceiptContent({ sale, showCustomerInfo = false }: ReceiptHeaderProps) {
  const profile = useTicketProfile(sale.branchId);

  return (
     <div className="space-y-4">
        <ReceiptHeader sale={sale} showCustomerInfo={showCustomerInfo} />
        <ReceiptItems sale={sale} />
        <div className="pt-2">
            <ReceiptTotals sale={sale} />
        </div>
        <ReceiptEcf sale={sale} />
        {sale.coupon && (
            <>
                <Separator className="my-2" />
                <div className="text-sm">
                    <p className="font-semibold mb-1 uppercase">Cupón Aplicado: {sale.coupon.code}</p>
                    <p className="text-xs text-muted-foreground">{sale.coupon.rewardDescription}</p>
                </div>
            </>
        )}
        {sale.notes && (
            <>
                <Separator className="my-2" />
                <div className="text-sm">
                    <p className="font-semibold mb-1 uppercase">NOTAS:</p>
                    <p className="text-xs text-muted-foreground whitespace-pre-wrap">{sale.notes}</p>
                </div>
            </>
        )}
        <p className="text-center mt-3 text-xs font-semibold">{profile.receiptFooter}</p>
        {[
          [profile.socialMedia.instagram, profile.socialMedia.facebook, profile.email],
          [profile.secondarySocialMedia?.instagram, profile.secondarySocialMedia?.facebook, profile.secondaryEmail],
        ]
          .map((datos) => datos.filter(Boolean).join(' • '))
          .filter(Boolean)
          .map((linea) => (
            <div key={linea} className="text-center text-xs mt-1">{linea}</div>
          ))}
        <ReceiptBarcode sale={sale} />
        <div className="text-center mt-4 pt-2 border-t border-dashed">
          <p className="text-[10px] text-muted-foreground font-mono">
            SellAlleS Web <span className="opacity-70">by SmartCore</span>
          </p>
        </div>
    </div>
  );
}
