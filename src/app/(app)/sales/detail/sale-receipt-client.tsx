'use client';

import { useCallback, useMemo, useRef, useState, useEffect } from 'react';
import { useSearchParams } from 'next/navigation';
import { useReactToPrint } from 'react-to-print';
import { useSales } from '@/context/sales-provider';
import { useAuth } from '@/context/auth-provider';
import { Button } from '@/components/ui/button';
import { ArrowLeft, Loader2, RefreshCw, FilePlus2, QrCode, ShieldCheck, RotateCcw, Undo2 } from 'lucide-react';
import { usePermission } from '@/hooks/use-permission';
import { useModules } from '@/context/modules-provider';
import Link from 'next/link';
import { Card, CardContent, CardHeader, CardFooter } from '@/components/ui/card';
import { ReceiptBarcode, ReceiptContent, ReceiptEcf, ReceiptHeader, ReceiptItems, ReceiptTotals } from '@/components/pos/receipt-content';
import { useToast } from '@/hooks/use-toast';
import { SalePaymentsCard } from '@/components/sales/sale-payments-card';
import { ContratoBoton } from '@/components/motos/contrato-boton';
import { IncluirDatosCliente } from '@/components/pos/incluir-datos-cliente';
import { CompartirDocumento } from '@/components/sharing/compartir-documento';
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { EcfEstadoBadge } from '@/components/ecf/ecf-estado-badge';
import { ComprobanteDeCompra } from '@/components/compras/comprobante-compra';
import { useCompraDeVenta } from '@/hooks/use-comprobantes-compra';
import { NotaCreditoEcf } from '@/components/ecf/nota-credito-ecf';
import { avisarCambioDeEcf } from '@/components/ecf/ecf-problemas-banner';
import { supabase } from '@/lib/supabase/client';
import { rowToEcfDocumento } from '@/lib/supabase/mappers';
import { emitirEcf } from '@/lib/ecf-client';
import { cuentaComoProblemaEcf, ecfConProblema, esEcf, esperarQrEcf, puedeReemitir, puedeReintentar, resultadoDeEcf } from '@/lib/ecf';
import type { ResultadoEcf } from '@/lib/ecf';
import { cn, formatCurrency } from '@/lib/utils';
import type { EcfDocumento, EcfEstado, Vehicle } from '@/lib/types';
import { fetchVehicle } from '@/hooks/use-vehiculos';
import { useRecuperaciones } from '@/hooks/use-recuperaciones';
import { useVenta } from '@/hooks/use-venta';
import { accionesDeRecuperacion } from '@/lib/motos-recuperacion';
import { vehicleLabel } from '@/lib/motos';
import { DevolverArticulosDialog } from '@/components/sales/devolver-articulos-dialog';
import { verDevolverArticulos } from '@/lib/devolucion';
import { RecuperarVentaDialog } from '@/components/motos/recuperacion/recuperar-venta-dialog';

// Todo el documento menos `request_json` (la copia de lo enviado, solo para soporte).
const ECF_COLUMNAS = 'id, tipo_ecf, encf, estado, security_code, qr_url, signed_at, mensajes_dgii, reemplazado_por, created_at';

// Qué pasa con un comprobante que no salió bien, para quien lo ve en el detalle.
const PISTA_ECF: Partial<Record<EcfEstado, string>> = {
  rechazado: 'La DGII rechazó este comprobante. Hay que reemitirlo: saldrá con un e-NCF nuevo.',
  error_datos: 'No se pudo armar el comprobante con los datos de la venta. Cuando se corrija, se reintenta el envío.',
  sin_cupo: 'No había cupo para enviarlo. Se puede reintentar cuando el plan lo permita.',
};

type AccionEcf = 'reintentar' | 'reemitir' | 'reimprimir';

const TITULO_ACCION_ECF: Record<AccionEcf, string> = {
  reintentar: 'Reintento enviado',
  reemitir: 'Comprobante reemitido',
  reimprimir: 'Comprobante actualizado',
};

// Lo que se le dice a quien pulsó la acción, según cómo quedó el comprobante.
// 'con_problemas' tiene su propio aviso (destructivo) y no pasa por aquí.
const DESCRIPCION_RESULTADO_ECF: Record<Exclude<ResultadoEcf, 'con_problemas'>, string> = {
  listo: 'Ya tiene su código QR: puedes imprimirlo.',
  en_proceso: 'Aún no tiene código QR. Se sigue enviando a la DGII; vuelve a revisar en unos minutos.',
  desconocido: 'Revisa el estado del comprobante en esta pantalla.',
};

export default function SaleReceiptClient() {
  const searchParams = useSearchParams();
  const saleId = searchParams.get('id') ?? '';
  const { reload } = useSales();
  const { appUser } = useAuth();
  // Del provider si la tiene; si es más vieja que las 1,000 recientes, de la base.
  const { sale: baseSale, buscando } = useVenta(saleId);
  const { compra, reload: reloadCompra } = useCompraDeVenta(saleId, !!baseSale?.tradeInTotal);
  const receiptRef = useRef<HTMLDivElement>(null);
  const pdfContentRef = useRef<HTMLDivElement>(null);
  
  const { toast } = useToast();
  // Garantía de lo vendido: se ingresa a Servicios enlazada a esta venta. Solo si la
  // empresa tiene algún tipo de ficha de reparación activo (la garantía es de
  // reparación): un salón o una peluquería de mascotas no ve el botón.
  const { isModuleEnabled } = useModules();
  const puedeCrearServicios = usePermission('services', 'create') && isModuleEnabled('services');
  const empresaId = appUser?.impersonatedCompanyId ?? appUser?.companyId;
  const [hayFichaDeReparacion, setHayFichaDeReparacion] = useState(false);
  useEffect(() => {
    setHayFichaDeReparacion(false);
    if (!puedeCrearServicios || !empresaId) return;
    let cancelado = false;
    supabase.from('service_equipment_types').select('id')
      .eq('company_id', empresaId).eq('is_repair', true).eq('is_active', true).limit(1)
      .then(({ data }) => { if (!cancelado) setHayFichaDeReparacion((data ?? []).length > 0); });
    return () => { cancelado = true; };
  }, [puedeCrearServicios, empresaId]);
  const puedeIngresarAlTaller = puedeCrearServicios && hayFichaDeReparacion;

  // No se guarda en la venta: al reimprimir para el chofer se vuelve a marcar.
  const [incluirDatosCliente, setIncluirDatosCliente] = useState(false);


  // El e-CF vigente se lee fresco al abrir y tras cada acción: el que viene con
  // la lista de ventas puede tener minutos. La lista se pone al día al recargar.
  const [ecfFresco, setEcfFresco] = useState<EcfDocumento | undefined>(undefined);
  const [accionEcf, setAccionEcf] = useState<AccionEcf | null>(null);
  const [confirmarReemision, setConfirmarReemision] = useState(false);
  const esVentaEcf = esEcf(baseSale?.ncf);

  // Motopréstamos 4A: la moto de esta venta (si es una sola) para recuperarla,
  // y, ya recuperada, cuál era (la venta deja de tenerla enlazada).
  const motosActivo = isModuleEnabled('motoprestamos');
  const esAdmin = !!appUser?.isCompanyAdmin || !!appUser?.isSuperAdmin;
  const [motoVendida, setMotoVendida] = useState<Vehicle | null>(null);
  const [motoRecuperada, setMotoRecuperada] = useState<string | null>(null);
  const [recuperar, setRecuperar] = useState(false);
  const [devolverOpen, setDevolverOpen] = useState(false);
  const { recuperarVenta, emitirNotaDeCredito } = useRecuperaciones(undefined, { enabled: false });
  const recuperada = !!baseSale?.recoveredAt;

  useEffect(() => {
    setMotoVendida(null);
    setMotoRecuperada(null);
    if (!motosActivo || !saleId) return;
    let cancelado = false;
    (async () => {
      if (recuperada) {
        const { data } = await supabase.from('vehicle_recoveries').select('vehicle_id')
          .eq('sale_id', saleId).eq('kind', 'venta').order('created_at', { ascending: false }).limit(1).maybeSingle();
        if (!cancelado) setMotoRecuperada(data?.vehicle_id ?? null);
        return;
      }
      // Con dos motos en la misma venta no se ofrece: el saldo es de la venta entera.
      const { data } = await supabase.from('vehicles').select('id').eq('sale_id', saleId).limit(2);
      if (cancelado || (data ?? []).length !== 1) return;
      const v = await fetchVehicle(data![0].id);
      if (!cancelado) setMotoVendida(v);
    })();
    return () => { cancelado = true; };
  }, [motosActivo, saleId, recuperada]);

  // Motopréstamos 4B: la nota de crédito por lo no cobrado de la venta recuperada.
  const [notaRec, setNotaRec] = useState<{ id: string; ncf: string | null; total: number; estado?: EcfEstado } | null>(null);
  const [notaVersion, setNotaVersion] = useState(0);
  const [emitiendoNota, setEmitiendoNota] = useState(false);
  useEffect(() => {
    setNotaRec(null);
    if (!recuperada || !saleId) return;
    let cancelado = false;
    (async () => {
      const { data: n } = await supabase.from('credit_notes').select('id, ncf, total')
        .eq('sale_id', saleId).eq('kind', 'recuperacion').maybeSingle();
      if (cancelado || !n) return;
      const { data: d } = await supabase.from('ecf_documentos').select('estado')
        .eq('credit_note_id', n.id).order('created_at', { ascending: false }).limit(1).maybeSingle();
      if (!cancelado) setNotaRec({ id: n.id, ncf: n.ncf, total: Number(n.total), estado: (d?.estado as EcfEstado | undefined) ?? undefined });
    })();
    return () => { cancelado = true; };
  }, [recuperada, saleId, notaVersion]);

  const cargarEcf = useCallback(async (): Promise<EcfDocumento | undefined> => {
    const { data, error } = await supabase
      .from('ecf_documentos')
      .select(ECF_COLUMNAS)
      .eq('sale_id', saleId)
      .is('reemplazado_por', null)
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();
    // Si la consulta falla se sigue con el de la lista: no se borra el estado.
    return !error && data ? rowToEcfDocumento(data) : undefined;
  }, [saleId]);

  useEffect(() => {
    setEcfFresco(undefined);
    if (!esVentaEcf) return;
    let cancelado = false;
    cargarEcf().then((doc) => { if (!cancelado) setEcfFresco(doc); });
    return () => { cancelado = true; };
  }, [esVentaEcf, cargarEcf]);

  // La venta con el comprobante al día: de aquí salen el recibo, el PDF y el panel.
  const sale = useMemo(
    () => (baseSale ? { ...baseSale, ecf: ecfFresco ?? baseSale.ecf } : undefined),
    [baseSale, ecfFresco],
  );

  const handlePrint = useReactToPrint({
    content: () => receiptRef.current,
    // El QR del e-CF se dibuja después de montar el recibo: imprimir enseguida
    // lo dejaba fuera del ticket.
    onBeforeGetContent: () => esperarQrEcf(receiptRef.current),
  });

  if (!sale && buscando) {
    return <p className="py-10 text-center text-muted-foreground">Buscando la venta…</p>;
  }

  if (!sale) {
    return (
        <div className="flex flex-col items-center justify-center h-full text-center py-10">
            <h1 className="text-2xl font-bold mb-4">Venta no encontrada</h1>
            <p className="text-muted-foreground mb-6">No pudimos encontrar los detalles para la venta con ID: {saleId}</p>
            <Button asChild>
                <Link href="/sales">
                    <ArrowLeft className="mr-2 h-4 w-4" />
                    Volver a Movimientos
                </Link>
            </Button>
        </div>
    );
  }

  // Reintentar, Reemitir y Reimprimir terminan igual: se le pide al servidor que
  // firme y envíe lo que quedó por enviar, se lee el comprobante como quedó y se
  // avisa al aviso del menú, que cuenta los comprobantes con problemas.
  const ejecutarAccionEcf = async (accion: AccionEcf) => {
    if (!sale.ecf) return;
    setAccionEcf(accion);
    try {
      if (accion === 'reintentar') {
        const { error } = await supabase.rpc('ecf_reintentar', { p_documento: sale.ecf.id });
        if (error) throw error;
      } else if (accion === 'reemitir') {
        const { error } = await supabase.rpc('reemitir_ecf', { p_sale_id: sale.id });
        if (error) throw error;
        // La venta tiene ahora otro e-NCF: se suelta el documento anterior (el
        // rechazado) para no verlo junto al número nuevo, y se recarga para que
        // el recibo lo muestre.
        setEcfFresco(undefined);
        await reload();
      }
      // null = no respondió a tiempo; el servidor sigue y lo reintenta solo.
      await emitirEcf({ saleId: sale.id });
      const nuevo = await cargarEcf();
      if (nuevo) setEcfFresco(nuevo);
      avisarCambioDeEcf();
      // Lo que se dice depende de cómo quedó, no de que la acción haya corrido:
      // un comprobante que vuelve a fallar no se "sigue enviando", nadie lo reintenta solo.
      const resultado = resultadoDeEcf(nuevo);
      if (resultado === 'con_problemas') {
        toast({
          title: 'Comprobante con problemas',
          description: 'Sigue con problemas: revisa el estado y los mensajes de la DGII.',
          variant: 'destructive',
        });
      } else {
        toast({
          title: TITULO_ACCION_ECF[accion],
          description: DESCRIPCION_RESULTADO_ECF[resultado],
        });
      }
    } catch (error: any) {
      toast({
        title: `No se pudo ${accion}`,
        description: error?.message ?? 'Inténtalo de nuevo.',
        variant: 'destructive',
      });
    } finally {
      setAccionEcf(null);
    }
  };

  const ecf = sale.ecf;
  // Reintentar y Reemitir los resuelve el administrador (la base lo exige).
  // Siguen en modo solo facturación: sin eso la factura no sale. Reimprimir
  // solo trae los datos que faltan.
  const puedeAdministrarEcf = !!appUser?.isCompanyAdmin;
  const verReintentar = puedeAdministrarEcf && !!ecf && puedeReintentar(ecf);
  // Una venta anulada ya no se reemite: la base lo rechaza.
  const verReemitir = puedeAdministrarEcf && !!ecf && puedeReemitir(ecf) && !sale.cancelledAt;
  // Reimprimir trae el QR de lo que el servidor sigue enviando. Un rechazado, con
  // error o sin cupo no avanza hasta que se reintente o se reemita, así que ahí no sirve.
  const verReimprimir = !!ecf && !ecf.qrUrl && !ecfConProblema(ecf.estado);
  // Una venta anulada con el comprobante rechazado ya no tiene nada que resolver.
  const ecfPorResolver = !!ecf && cuentaComoProblemaEcf(ecf.estado, !!sale.cancelledAt);

  // Mismo permiso que «Anular venta»: administrador, y sin el modo solo facturación.
  const verDevolver = verDevolverArticulos(appUser, sale);
  const devoluciones = sale.devoluciones ?? [];

  const ventaAbierta = !sale.cancelledAt && (sale.paymentStatus === 'credit' || sale.paymentStatus === 'in_financing');
  const verRecuperar = !!motoVendida
    && accionesDeRecuperacion(motoVendida, { abierta: ventaAbierta }, undefined, esAdmin, false).includes('recuperar_venta');
  // Igual que la base: financiada, el total con interés; a crédito, el total.
  const totalAPagar = sale.paymentStatus === 'in_financing' ? (sale.financingDetails?.totalWithInterest ?? sale.total) : sale.total;
  const deudaDeLaVenta = Math.max(0, Math.round((totalAPagar - sale.amountPaid) * 100) / 100);
  const verEmitirNota = !!sale.recoveredAt && !notaRec && !!sale.ncf && esAdmin;

  const emitirNota = async () => {
    const n = await emitirNotaDeCredito(sale.id);
    setNotaVersion((v) => v + 1);
    return n;
  };

  const emitirNotaDesdeLaVenta = async () => {
    setEmitiendoNota(true);
    try {
      const n = await emitirNota();
      toast({ title: 'Nota de crédito emitida', description: `${n.ncf ?? 'Nota'} por ${formatCurrency(n.total)}.` });
    } catch (e: any) {
      toast({ title: 'No se pudo emitir la nota de crédito', description: e?.message, variant: 'destructive' });
    } finally {
      setEmitiendoNota(false);
    }
  };

  return (
    <div className="max-w-md mx-auto print:mx-0 print:max-w-full">
        <div className="mb-6 flex flex-wrap gap-2 print:hidden">
            <Button asChild variant="outline">
                <Link href="/sales">
                    <ArrowLeft className="mr-2 h-4 w-4" />
                    Volver al Historial
                </Link>
            </Button>
            {puedeIngresarAlTaller && !sale.cancelledAt && (
              <Button asChild variant="outline">
                <Link href={`/services/nuevo?garantia_venta=${sale.id}`}>
                  <ShieldCheck className="mr-2 h-4 w-4" />
                  Ingresar por garantía
                </Link>
              </Button>
            )}
            {/* Motopréstamos: contrato de venta condicional de la moto vendida a plazo. */}
            {(sale.paymentMethod === 'credit' || sale.paymentMethod === 'financing') && !sale.cancelledAt && (
              <ContratoBoton tipo="venta" id={sale.id} verificar />
            )}
            {verDevolver && (
              <Button variant="outline" onClick={() => setDevolverOpen(true)}>
                <Undo2 className="mr-2 h-4 w-4" />
                Devolver artículos
              </Button>
            )}
            {verRecuperar && (
              <Button variant="outline" onClick={() => setRecuperar(true)}>
                <RotateCcw className="mr-2 h-4 w-4" />
                Recuperar vehículo
              </Button>
            )}
        </div>
      {sale.recoveredAt && (
        <div className="mb-4 rounded-md border border-orange-300 bg-orange-50 p-3 text-center text-sm text-orange-900 dark:border-orange-800 dark:bg-orange-950/40 dark:text-orange-100 print:hidden">
          <p className="font-semibold">VENTA RECUPERADA el {sale.recoveredAt.toLocaleDateString('es-DO')}</p>
          <p>
            La moto volvió al inventario{sale.writtenOffAmount ? ` y se dieron de baja ${formatCurrency(sale.writtenOffAmount)}` : ''}. No se cobra ni se anula.
            {motoRecuperada && (
              <> <Link href={`/motos/ficha?id=${motoRecuperada}`} className="underline underline-offset-2">Ver la moto</Link></>
            )}
          </p>
          {notaRec && (
            <p className="mt-1 flex flex-wrap items-center justify-center gap-2">
              <span>Nota de crédito <span className="font-mono">{notaRec.ncf ?? ''}</span> por {formatCurrency(notaRec.total)}</span>
              {notaRec.estado && <EcfEstadoBadge estado={notaRec.estado} />}
            </p>
          )}
          {verEmitirNota && (
            <Button size="sm" variant="outline" className="mt-2" disabled={emitiendoNota} onClick={emitirNotaDesdeLaVenta}>
              {emitiendoNota ? 'Emitiendo…' : 'Emitir nota de crédito'}
            </Button>
          )}
        </div>
      )}
      {sale.cancelledAt && (
        <div className="mb-4 rounded-md border border-destructive bg-destructive/10 p-3 text-center text-sm font-semibold text-destructive">
          VENTA ANULADA el {sale.cancelledAt.toLocaleDateString('es-DO')} — se emitió nota de crédito
          {sale.notaCredito?.ncf ? <> <span className="font-mono">{sale.notaCredito.ncf}</span></> : null}.
        </div>
      )}
      {/* La E34 de la venta anulada o recuperada: dónde va en la DGII y, si la
          rechazó, cómo reemitirla. Va antes que el estado de la factura que anula. */}
      {sale.notaCredito?.ecf && (sale.cancelledAt || sale.recoveredAt) && (
        <NotaCreditoEcf
          nota={sale.notaCredito}
          tipo={sale.notaCredito.kind ?? (sale.recoveredAt ? 'recuperacion' : 'anulacion')}
          factura={ecf}
          puedeAdministrar={puedeAdministrarEcf}
          onCambio={reload}
        />
      )}
      {ecf && esEcf(sale.ncf) && (
        <div
          className={cn(
            'mb-4 rounded-md border p-3 text-sm print:hidden',
            ecfPorResolver && 'border-destructive/50 bg-destructive/5',
          )}
        >
          <div className="flex items-center justify-between gap-2">
            <p className="font-semibold">{sale.notaCredito?.ecf ? 'Factura en la DGII' : 'Estado en la DGII'}</p>
            <EcfEstadoBadge estado={ecf.estado} />
          </div>
          {ecfPorResolver && PISTA_ECF[ecf.estado] && (
            <p className="mt-2 text-xs text-muted-foreground">{PISTA_ECF[ecf.estado]}</p>
          )}
          {ecf.mensajesDgii.length > 0 && (
            <div className="mt-2 space-y-1 text-xs">
              <p className="font-medium">Mensajes de la DGII</p>
              <ul className="space-y-0.5 text-muted-foreground">
                {ecf.mensajesDgii.map((m, i) => (
                  <li key={`${m.codigo}-${i}`}>
                    <span className="font-mono">{m.codigo}</span> · {m.valor}
                  </li>
                ))}
              </ul>
            </div>
          )}
          {(verReintentar || verReemitir || verReimprimir) && (
            <div className="mt-3 flex flex-wrap justify-end gap-2">
              {verReintentar && (
                <Button variant="outline" size="sm" disabled={accionEcf !== null} onClick={() => ejecutarAccionEcf('reintentar')}>
                  {accionEcf === 'reintentar'
                    ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />
                    : <RefreshCw className="mr-1.5 h-4 w-4" />}
                  Reintentar
                </Button>
              )}
              {verReemitir && (
                <Button variant="outline" size="sm" disabled={accionEcf !== null} onClick={() => setConfirmarReemision(true)}>
                  {accionEcf === 'reemitir'
                    ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />
                    : <FilePlus2 className="mr-1.5 h-4 w-4" />}
                  Reemitir
                </Button>
              )}
              {verReimprimir && (
                <Button variant="outline" size="sm" disabled={accionEcf !== null} onClick={() => ejecutarAccionEcf('reimprimir')}>
                  {accionEcf === 'reimprimir'
                    ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />
                    : <QrCode className="mr-1.5 h-4 w-4" />}
                  Reimprimir
                </Button>
              )}
            </div>
          )}
        </div>
      )}
      {compra && <div className="mb-4"><ComprobanteDeCompra compra={compra} onCambio={reloadCompra} /></div>}
      {devoluciones.length > 0 && (
        <div className="mb-4 space-y-3 print:hidden">
          <h2 className="text-sm font-semibold">Devoluciones</h2>
          {devoluciones.map((d) => (
            <div key={d.id} className="space-y-2">
              <div className="rounded-md border p-3 text-sm">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-muted-foreground">
                    {d.createdAt ? d.createdAt.toLocaleDateString('es-DO') : ''}
                  </span>
                  <span className="font-semibold">{formatCurrency(d.total)}</span>
                </div>
                {d.ncf && <p className="font-mono text-xs">{d.ncf}</p>}
                {d.items && d.items.length > 0 && (
                  <ul className="mt-2 space-y-0.5 text-xs text-muted-foreground">
                    {/* El nombre ya trae la cantidad («Producto × 2»): así va en la nota. */}
                    {d.items.map((it, i) => (
                      <li key={i}>{it.nombre}</li>
                    ))}
                  </ul>
                )}
                {d.reason && <p className="mt-2 text-xs text-muted-foreground">{d.reason}</p>}
              </div>
              {d.ecf && (
                <NotaCreditoEcf nota={d} tipo="devolucion" factura={ecf} puedeAdministrar={puedeAdministrarEcf} onCambio={reload} />
              )}
            </div>
          ))}
        </div>
      )}
      {sale.items.some((i) => (i.returnedQuantity ?? 0) > 0) && (
        <ul className="mb-4 space-y-0.5 text-xs text-muted-foreground print:hidden">
          {sale.items.filter((i) => (i.returnedQuantity ?? 0) > 0).map((i) => (
            <li key={i.cartItemId}>{i.product.name}: {i.returnedQuantity} de {i.quantity} devuelto</li>
          ))}
        </ul>
      )}
      <Card className="print:shadow-none print:border-none">
        <CardHeader className="print:hidden" />
        <CardContent>
            <div ref={receiptRef} className="receipt-container">
                <ReceiptContent sale={sale} showCustomerInfo={incluirDatosCliente} />
            </div>
            <IncluirDatosCliente
              className="mt-4 print:hidden"
              customer={sale.customer}
              checked={incluirDatosCliente}
              onCheckedChange={setIncluirDatosCliente}
            />
        </CardContent>
        <CardFooter className="print:hidden">
            <CompartirDocumento
              sale={sale}
              documento="factura"
              pdfRef={pdfContentRef}
              onImprimir={handlePrint}
            />
        </CardFooter>
      </Card>

      {/* Los abonos se buscan aquí antes que en /financing/detail o en el
          estado de cuenta, que era donde vivía el único historial. */}
      <SalePaymentsCard sale={sale} />

      {/* Reemitir gasta un e-NCF nuevo de la secuencia: se confirma antes. */}
      <AlertDialog open={confirmarReemision} onOpenChange={setConfirmarReemision}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>¿Reemitir el comprobante?</AlertDialogTitle>
            <AlertDialogDescription>
              La venta recibirá un e-NCF nuevo y el comprobante rechazado por la DGII quedará
              reemplazado. Esta acción no se puede deshacer.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancelar</AlertDialogCancel>
            <AlertDialogAction onClick={() => ejecutarAccionEcf('reemitir')}>Reemitir</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Elemento fuera de pantalla del que se saca el PDF: sin barras de
          desplazamiento ni botones.

          Va a 100 mm de ancho porque el recibo está diseñado como ticket
          (globals.css lo imprime a 76 mm), no como hoja A4. Antes era un A4 con
          `scale-[1.3] transform-origin-top-left`, y esa clase no existe en
          Tailwind — la buena es `origin-top-left`. Al no aplicar el origen, el
          scale crecía desde el centro y html2canvas recortaba lo que
          sobresalía: el PDF salía sin el principio de cada línea ni el final de
          los totales. */}
      <div style={{ position: 'absolute', left: '-9999px', top: '-9999px' }}>
        <div ref={pdfContentRef} className="bg-white text-black w-[100mm] p-4 space-y-4">
          <ReceiptHeader sale={sale} showCustomerInfo={incluirDatosCliente} />
          <ReceiptItems sale={sale} />
          <div className="border-t pt-3">
            <ReceiptTotals sale={sale} />
          </div>
          <ReceiptEcf sale={sale} />
          <ReceiptBarcode sale={sale} className="mt-2" />
        </div>
      </div>
      {devolverOpen && (
        <DevolverArticulosDialog sale={sale} open={devolverOpen} onOpenChange={setDevolverOpen} />
      )}
      {motoVendida && (
        <RecuperarVentaDialog
          nombre={vehicleLabel(motoVendida)}
          deuda={deudaDeLaVenta}
          conComprobante={!!sale.ncf}
          totalFacturado={sale.total}
          totalAPagar={totalAPagar}
          emitirNota={emitirNota}
          open={recuperar}
          onOpenChange={setRecuperar}
          onRecuperar={async (input) => {
            const r = await recuperarVenta(motoVendida.id, input);
            await reload();
            return r;
          }}
        />
      )}
    </div>
  );
}
