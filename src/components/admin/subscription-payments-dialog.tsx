'use client';

import { useEffect, useState, useCallback, useRef } from 'react';
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Switch } from '@/components/ui/switch';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { supabase } from '@/lib/supabase/client';
import { rowToSubscriptionPayment } from '@/lib/supabase/mappers';
import type { SubscriptionPayment, Company } from '@/lib/types';
import { useToast } from '@/hooks/use-toast';
import { cn, formatCurrency } from '@/lib/utils';
import { METODO_DE_PAGO, codigoDeFactura, numeroDeFactura, descargarFactura } from '@/lib/subscription-invoice';
import { adminDeEmpresa, enviarFactura as enviarFacturaPorCorreo } from '@/lib/subscription-emails';
import {
  ACCEPT_COMPROBANTE, TIPO_DE_CUENTA, cargarCuentasBancarias, fmtBytes, subirComprobante,
  urlDelComprobante, type CuentaBancaria,
} from '@/lib/payment-reports';
import {
  hoyLocal, montoProximaCuota, sumarMeses, type CobroEmpresa,
} from '@/lib/subscription-status';
import {
  Check, Download, FileText, ImageIcon, Loader2, Mail, Paperclip, PlusCircle, Upload, X,
} from 'lucide-react';

const fmtDate = (s?: string | null) => (s ? new Date(s.slice(0, 10) + 'T00:00:00').toLocaleDateString('es-DO') : '—');
const fmtInstante = (s?: string | null) => (s ? new Date(s).toLocaleDateString('es-DO') : '—');
// Fecha local: con toISOString, de noche en RD ya salía el día siguiente.
const today = () => hoyLocal();

interface PlanRates {
  monthlyPrice: number | null;
  annualPricePerMonth: number | null;
  customMonthlyPrice: number | null;
  /** La tarifa del plan se cobra por cada sucursal activa. */
  activeBranches: number;
  /** Lo que paga al mes cuando alguna sucursal tiene precio propio: entonces
   *  no es tarifa × sucursales, y el botón anual no aplica. */
  mensualReal?: number;
}

interface ComprobanteAdjunto {
  filePath: string;
  fileName: string | null;
  fileMime: string | null;
}

interface Props {
  company: Company | null;
  defaultPlanName?: string;
  /** Tarifas del plan activo de esta empresa, para autocompletar el monto. */
  planRates?: PlanRates;
  /** Cuenta corriente de la empresa (desde Cobros): da el saldo y fechas reales. */
  cuenta?: CobroEmpresa;
  onOpenChange: (open: boolean) => void;
  /** Se llama tras registrar un pago (para refrescar el listado de empresas). */
  onRecorded?: () => void;
  /** Lo que debe según su cuenta (Cobros): el monto y el período que deja
   *  cubierto si lo paga todo. Sin esto no se ofrece el botón. */
  pendiente?: { monto: number; desde: string; hasta: string } | null;
}

export function SubscriptionPaymentsDialog({
  company, defaultPlanName, planRates, cuenta, onOpenChange, onRecorded, pendiente,
}: Props) {
  const { toast } = useToast();
  const [payments, setPayments] = useState<SubscriptionPayment[]>([]);
  const [comprobantes, setComprobantes] = useState<Record<string, ComprobanteAdjunto>>({});
  const [bancos, setBancos] = useState<CuentaBancaria[]>([]);
  const [loading, setLoading] = useState(true);
  const [showForm, setShowForm] = useState(false);
  const [fase, setFase] = useState<null | 'subiendo' | 'guardando'>(null);
  /** Acción en curso sobre una fila del historial: `${id}:descargar`, `${id}:reenviar` o `${id}:ver`. */
  const [ocupado, setOcupado] = useState<string | null>(null);

  const [amount, setAmount] = useState<number | ''>('');
  const [paidAt, setPaidAt] = useState(today());
  const [method, setMethod] = useState<'transfer' | 'cash' | 'card' | 'other'>('transfer');
  const [banco, setBanco] = useState<string | null>(null);
  const [reference, setReference] = useState('');
  const [periodStart, setPeriodStart] = useState('');
  const [periodEnd, setPeriodEnd] = useState('');
  const [planName, setPlanName] = useState('');
  const [notes, setNotes] = useState('');
  const [archivo, setArchivo] = useState<File | null>(null);
  const [vista, setVista] = useState<string | null>(null);
  const [arrastrando, setArrastrando] = useState(false);
  const [activate, setActivate] = useState(false);
  const [quitarSoloVentas, setQuitarSoloVentas] = useState(false);
  // Se pregunta en cada pago: un pago viejo que se registra tarde, o uno en
  // efectivo que ya se entregó en papel, no siempre amerita correo.
  const [enviarCorreo, setEnviarCorreo] = useState(true);
  // A quién le llegaría: el primer administrador activo con correo. undefined
  // mientras se busca, null si la empresa no tiene ninguno.
  const [destinatario, setDestinatario] = useState<{ name: string | null; email: string } | null | undefined>(undefined);
  const inputRef = useRef<HTMLInputElement>(null);

  const pend = cuenta?.pagarPendiente ?? pendiente ?? null;
  const saving = fase !== null;
  const companyId = company?.id;

  const load = useCallback(async () => {
    if (!companyId) return;
    setLoading(true);
    const [{ data, error }, { data: reps }] = await Promise.all([
      supabase
        .from('subscription_payments')
        .select('*')
        .eq('company_id', companyId)
        .order('paid_at', { ascending: false })
        .order('created_at', { ascending: false }),
      supabase
        .from('subscription_payment_reports')
        .select('payment_id, file_path, file_name, file_mime')
        .eq('company_id', companyId)
        .not('payment_id', 'is', null),
    ]);
    if (!error && data) setPayments(data.map(rowToSubscriptionPayment));
    const mapa: Record<string, ComprobanteAdjunto> = {};
    ((reps ?? []) as any[]).forEach((r) => {
      if (r.payment_id && r.file_path) {
        mapa[r.payment_id] = {
          filePath: r.file_path,
          fileName: r.file_name ?? null,
          fileMime: r.file_mime ?? null,
        };
      }
    });
    setComprobantes(mapa);
    setLoading(false);
  }, [companyId]);

  useEffect(() => {
    if (!companyId) return;
    load();
    setShowForm(false);
    setArchivo(null);
    let cancelado = false;
    setDestinatario(undefined);
    adminDeEmpresa(companyId).then((d) => { if (!cancelado) setDestinatario(d); });
    cargarCuentasBancarias().then((bs) => { if (!cancelado) setBancos(bs); }).catch(() => { if (!cancelado) setBancos([]); });
    return () => { cancelado = true; };
  }, [companyId, load]);

  // Vista previa local del comprobante adjunto antes de subirlo.
  useEffect(() => {
    if (!archivo || !/^image\/(jpeg|png|webp|gif)$/.test(archivo.type)) { setVista(null); return; }
    const url = URL.createObjectURL(archivo);
    setVista(url);
    return () => URL.revokeObjectURL(url);
  }, [archivo]);

  const periodoBase = () =>
    pend?.desde
    ?? cuenta?.proximoCobro
    ?? (company?.paid_until && company.paid_until >= today() ? company.paid_until : today());

  const abrirFormulario = () => {
    const mesesCiclo = cuenta?.ciclo === 'annual' ? 12 : 1;
    let montoInicial = 0;
    if (pend && pend.monto > 0) {
      montoInicial = Math.round(pend.monto * 100) / 100;
      setAmount(montoInicial);
      setPeriodStart(pend.desde);
      setPeriodEnd(pend.hasta);
    } else if (cuenta?.proximoCobro) {
      const sug = montoProximaCuota(cuenta);
      montoInicial = sug > 0 ? Math.round(sug * 100) / 100 : 0;
      setAmount(montoInicial > 0 ? montoInicial : '');
      setPeriodStart(cuenta.proximoCobro);
      setPeriodEnd(sumarMeses(cuenta.proximoCobro, mesesCiclo));
    } else {
      setAmount('');
      setPeriodStart('');
      setPeriodEnd('');
    }
    setPaidAt(today());
    setMethod('transfer');
    setBanco(bancos.length === 1 ? bancos[0].id : null);
    setReference('');
    setNotes('');
    setArchivo(null);
    setPlanName(defaultPlanName ?? '');
    // Activar solo a la que todavía no está activa (prueba/suspendida):
    // coincide con ConfirmarComprobanteDialog.
    setActivate(!!company && company.status !== 'active');
    setQuitarSoloVentas(!!company?.solo_ventas && (!cuenta || cuenta.saldo - montoInicial <= 0.005));
    setEnviarCorreo(true);
    setShowForm(true);
  };

  const enviarFactura = (pago: SubscriptionPayment, reenvio = false): Promise<string> => {
    if (!company) return Promise.reject(new Error('No hay empresa seleccionada.'));
    return enviarFacturaPorCorreo(company, pago, reenvio);
  };

  const descargar = async (pago: SubscriptionPayment) => {
    setOcupado(`${pago.id}:descargar`);
    try {
      await descargarFactura(pago);
    } catch (err: any) {
      toast({ title: 'No se pudo generar la factura', description: err?.message ?? 'Error generando el PDF.', variant: 'destructive' });
    } finally {
      setOcupado(null);
    }
  };

  const reenviar = async (pago: SubscriptionPayment) => {
    setOcupado(`${pago.id}:reenviar`);
    try {
      const destino = await enviarFactura(pago, true);
      toast({ title: 'Factura enviada', description: `Se envió a ${destino}.` });
    } catch (err: any) {
      toast({ title: 'No se pudo enviar la factura', description: err?.message ?? 'Error enviando el correo.', variant: 'destructive' });
    } finally {
      setOcupado(null);
    }
  };

  const verComprobante = async (pagoId: string, comp: ComprobanteAdjunto) => {
    // La pestaña se abre antes del await para que el navegador no la bloquee.
    const pestana = window.open('', '_blank');
    if (pestana) pestana.opener = null;
    setOcupado(`${pagoId}:ver`);
    try {
      const url = await urlDelComprobante(comp.filePath);
      if (pestana) pestana.location.href = url;
      else window.location.href = url;
    } catch (err: any) {
      pestana?.close();
      toast({ title: 'No se pudo abrir el comprobante', description: err?.message ?? 'Error de conexión.', variant: 'destructive' });
    } finally {
      setOcupado(null);
    }
  };

  const alPegar = (e: React.ClipboardEvent<HTMLFormElement>) => {
    const file = e.clipboardData?.files?.[0]
      ?? Array.from(e.clipboardData?.items ?? []).find((it) => it.kind === 'file')?.getAsFile()
      ?? null;
    if (file && (file.type.startsWith('image/') || file.type === 'application/pdf')) {
      e.preventDefault();
      setArchivo(file);
    }
  };

  const handleSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!company) return;
    const value = Number(amount);
    if (!value || value <= 0) {
      toast({ title: 'Monto inválido', description: 'Indica el monto del pago.', variant: 'destructive' });
      return;
    }
    try {
      let subido: Awaited<ReturnType<typeof subirComprobante>> | null = null;
      if (archivo) {
        setFase('subiendo');
        subido = await subirComprobante(company.id, archivo);
      }

      setFase('guardando');
      // La RPC devuelve la fila del pago entera, ya con el número de factura
      // que le puso la base, y si hay archivo lo guarda confirmado en
      // subscription_payment_reports.
      const { data: fila, error } = await supabase.rpc('registrar_pago_de_suscripcion', {
        p_company_id: company.id,
        p_amount: value,
        p_paid_at: paidAt || today(),
        p_method: method,
        p_reference: reference.trim() || null,
        p_period_start: periodStart || null,
        p_period_end: periodEnd || null,
        p_plan_name: planName.trim() || null,
        p_notes: notes.trim() || null,
        p_activate: activate,
        p_bank_account_id: method === 'transfer' ? banco : null,
        p_file_path: subido?.path ?? null,
        p_file_name: subido?.name ?? null,
        p_file_mime: subido?.mime ?? null,
        p_file_sha256: subido?.sha256 ?? null,
      });
      if (error) throw error;
      const pago = rowToSubscriptionPayment(fila);

      if (quitarSoloVentas && company.solo_ventas) {
        const { error: eSv } = await supabase.rpc('poner_solo_ventas', { p_company_id: company.id, p_activo: false });
        if (eSv) {
          toast({ title: 'No se pudo quitar el modo solo ventas', description: eSv.message, variant: 'destructive' });
        }
      }

      const factura = pago.invoiceNumber != null ? ` Factura No. ${codigoDeFactura(pago)}.` : '';
      const compTxt = subido ? ' Comprobante guardado.' : '';
      const correo = enviarCorreo && destinatario
        ? ` Enviando la factura a ${destinatario.email}.`
        : ' No se envió correo; la empresa la puede descargar en Mi Suscripción.';
      toast({
        title: 'Pago registrado',
        description: (activate ? `${company.name}: pago registrado y empresa activada.` : `${company.name}: pago registrado.`) + factura + compTxt + correo,
      });

      // La factura por correo es un extra: si falla, el pago YA quedó registrado
      // y no se debe hacer creer lo contrario. Por eso solo avisa, sin revertir
      // nada; desde el historial se puede reenviar.
      if (enviarCorreo && destinatario) {
        void enviarFactura(pago).catch((err: any) => {
          toast({
            title: 'El pago se registró, pero no se envió la factura',
            description: err?.message ?? 'Error enviando el correo.',
            variant: 'destructive',
          });
        });
      }

      setShowForm(false);
      setArchivo(null);
      await load();
      onRecorded?.();
    } catch (err: any) {
      toast({ title: 'No se pudo registrar el pago', description: err?.message ?? 'Error de conexión.', variant: 'destructive' });
    } finally {
      setFase(null);
    }
  };

  const valor = Number(amount) || 0;
  const saldoDespues = cuenta ? Math.round((cuenta.saldo - valor) * 100) / 100 : null;
  const esPdf = !!archivo && (archivo.type === 'application/pdf' || /\.pdf$/i.test(archivo.name));

  return (
    <Dialog open={company !== null} onOpenChange={(o) => { if (!saving) onOpenChange(o); }}>
      <DialogContent className="sm:max-w-3xl max-h-[92vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Pagos de suscripción — {company?.name}</DialogTitle>
          <DialogDescription>
            {cuenta ? (
              cuenta.estado === 'atrasada' || cuenta.estado === 'nunca_pago' ? (
                <span className="font-medium text-red-700 dark:text-red-400">
                  Debe {formatCurrency(cuenta.saldo)} · {cuenta.cuotasPendientes} {cuenta.cuotasPendientes === 1 ? 'cuota' : 'cuotas'} desde el {fmtDate(cuenta.debeDesde)}.
                </span>
              ) : cuenta.estado === 'al_dia' || cuenta.estado === 'por_vencer' ? (
                <span className="text-emerald-700 dark:text-emerald-400">
                  Al día · próxima cuota {fmtDate(cuenta.proximoCobro)} ({formatCurrency(montoProximaCuota(cuenta))})
                  {cuenta.saldo < -0.005 ? ` · ${formatCurrency(-cuenta.saldo)} a favor` : ''}.
                </span>
              ) : (
                <>Historial de pagos y registro de nuevos pagos.</>
              )
            ) : (
              <>
                Historial de pagos y registro de nuevos pagos.
                {company?.paid_until && <> · Pagado hasta el <strong>{fmtDate(company.paid_until)}</strong>.</>}
              </>
            )}
          </DialogDescription>
        </DialogHeader>

        {!showForm && (
          <div className="flex justify-end">
            <Button size="sm" onClick={abrirFormulario}>
              <PlusCircle className="mr-2 h-4 w-4" />
              Registrar pago
            </Button>
          </div>
        )}

        {showForm && (
          <form onSubmit={handleSubmit} onPaste={alPegar} className="space-y-4 rounded-lg border p-4">
            {pend && pend.monto > 0 && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-red-200 bg-red-50 p-3 dark:border-red-900 dark:bg-red-950/40">
                <div className="text-sm">
                  <p className="font-medium text-red-700 dark:text-red-400">Debe {formatCurrency(pend.monto)}</p>
                  <p className="text-xs text-muted-foreground">
                    Cuotas desde el {fmtDate(pend.desde)}; pagándolo queda al día hasta el {fmtDate(pend.hasta)}.
                  </p>
                </div>
                <Button
                  type="button" size="sm" variant="outline"
                  onClick={() => {
                    setAmount(Math.round(pend.monto * 100) / 100);
                    setPeriodStart(pend.desde);
                    setPeriodEnd(pend.hasta);
                  }}
                >
                  Pagar lo pendiente
                </Button>
              </div>
            )}

            {(planRates?.monthlyPrice != null || planRates?.customMonthlyPrice != null) && (() => {
              const sucursales = Math.max(planRates.activeBranches, 1);
              const porSucursal = sucursales > 1 ? ` × ${sucursales} sucursales` : '';
              return (
                <div className="space-y-1">
                  <Label>Tarifa del plan</Label>
                  <div className="flex flex-wrap gap-2">
                    {planRates.monthlyPrice == null && planRates.customMonthlyPrice != null ? (
                      <Button
                        type="button" variant="outline" size="sm"
                        onClick={() => {
                          setAmount(planRates.customMonthlyPrice as number);
                          const base = periodoBase();
                          setPeriodStart(base); setPeriodEnd(sumarMeses(base, 1));
                        }}
                      >
                        Mensual acordado ({formatCurrency(planRates.customMonthlyPrice)})
                      </Button>
                    ) : (
                      <>
                        {planRates.mensualReal != null ? (
                          <Button
                            type="button" variant="outline" size="sm"
                            onClick={() => {
                              setAmount(planRates.mensualReal as number);
                              const base = periodoBase();
                              setPeriodStart(base); setPeriodEnd(sumarMeses(base, 1));
                            }}
                          >
                            Mensual ({formatCurrency(planRates.mensualReal)}, con precios especiales)
                          </Button>
                        ) : planRates.monthlyPrice != null && (
                          <Button
                            type="button" variant="outline" size="sm"
                            onClick={() => {
                              setAmount((planRates.monthlyPrice as number) * sucursales);
                              const base = periodoBase();
                              setPeriodStart(base); setPeriodEnd(sumarMeses(base, 1));
                            }}
                          >
                            Mensual ({formatCurrency(planRates.monthlyPrice)}{porSucursal})
                          </Button>
                        )}
                        {planRates.annualPricePerMonth != null && planRates.mensualReal == null && (
                          <Button
                            type="button" variant="outline" size="sm"
                            onClick={() => {
                              setAmount((planRates.annualPricePerMonth as number) * 12 * sucursales);
                              const base = periodoBase();
                              setPeriodStart(base); setPeriodEnd(sumarMeses(base, 12));
                            }}
                          >
                            Anual ({formatCurrency(planRates.annualPricePerMonth)}/mes × 12{porSucursal})
                          </Button>
                        )}
                      </>
                    )}
                  </div>
                </div>
              );
            })()}

            <div className="grid grid-cols-2 gap-4">
              <div className="space-y-1">
                <Label htmlFor="sp-method">Método</Label>
                <Select value={method} onValueChange={(v: 'transfer' | 'cash' | 'card' | 'other') => setMethod(v)}>
                  <SelectTrigger id="sp-method"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="transfer">Transferencia</SelectItem>
                    <SelectItem value="cash">Efectivo</SelectItem>
                    <SelectItem value="card">Tarjeta</SelectItem>
                    <SelectItem value="other">Otro</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1">
                <Label htmlFor="sp-paid">Fecha de pago *</Label>
                <Input id="sp-paid" type="date" value={paidAt} onChange={(e) => setPaidAt(e.target.value)} required />
              </div>
            </div>

            {method === 'transfer' && bancos.length > 0 && (
              <div className="space-y-2">
                <Label>Cuenta donde llegó (opcional)</Label>
                <div className="grid gap-2 sm:grid-cols-2">
                  {bancos.map((b) => {
                    const activo = banco === b.id;
                    return (
                      <button
                        key={b.id}
                        type="button"
                        onClick={() => setBanco(activo ? null : b.id)}
                        className={cn(
                          'flex items-center gap-3 rounded-lg border p-2.5 text-left transition-colors',
                          activo ? 'border-primary bg-primary/5 ring-1 ring-primary' : 'hover:bg-muted/50',
                        )}
                      >
                        <span className={cn('flex h-5 w-5 shrink-0 items-center justify-center rounded-full border', activo && 'border-primary bg-primary text-primary-foreground')}>
                          {activo && <Check className="h-3 w-3" />}
                        </span>
                        <span className="min-w-0 text-sm">
                          <span className="font-medium">{b.bank}</span>
                          <span className="block truncate text-xs text-muted-foreground">
                            {TIPO_DE_CUENTA[b.accountType]} · <span className="font-mono">{b.accountNumber}</span>{b.currency !== 'DOP' ? ` · ${b.currency}` : ''}
                          </span>
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            <div className="grid grid-cols-2 gap-4">
              <div className="space-y-1">
                <Label htmlFor="sp-amount">Monto *</Label>
                <Input id="sp-amount" type="number" inputMode="decimal" step="0.01" min="0" value={amount}
                  onChange={(e) => setAmount(e.target.value === '' ? '' : Number(e.target.value))} required autoFocus placeholder="0.00" />
              </div>
              <div className="space-y-1">
                <Label htmlFor="sp-ref">Referencia</Label>
                <Input id="sp-ref" value={reference} onChange={(e) => setReference(e.target.value)} placeholder="No. de transferencia" />
              </div>
            </div>

            {saldoDespues != null && valor > 0 && (
              <p className={cn('-mt-2 text-xs font-medium', saldoDespues > 0.005 ? 'text-amber-700 dark:text-amber-400' : 'text-emerald-700 dark:text-emerald-400')}>
                {saldoDespues > 0.005
                  ? `Después de este pago seguiría debiendo ${formatCurrency(saldoDespues)}.`
                  : saldoDespues < -0.005
                    ? `Queda al día, con ${formatCurrency(-saldoDespues)} a favor.`
                    : 'Queda al día.'}
              </p>
            )}

            <div className="space-y-2">
              <Label>Comprobante (opcional)</Label>
              <input
                ref={inputRef}
                type="file"
                accept={ACCEPT_COMPROBANTE}
                className="hidden"
                onChange={(e) => { setArchivo(e.target.files?.[0] ?? null); e.target.value = ''; }}
              />
              {archivo ? (
                <div className="flex items-center gap-3 rounded-lg border p-2">
                  <div className="flex h-16 w-14 shrink-0 items-center justify-center overflow-hidden rounded border bg-muted/40">
                    {vista
                      // eslint-disable-next-line @next/next/no-img-element
                      ? <img src={vista} alt="" className="h-full w-full object-cover object-top" />
                      : esPdf ? <FileText className="h-6 w-6 text-muted-foreground" /> : <ImageIcon className="h-6 w-6 text-muted-foreground" />}
                  </div>
                  <div className="min-w-0 flex-1 text-sm">
                    <p className="truncate font-medium">{archivo.name}</p>
                    <p className="text-xs text-muted-foreground">
                      {fmtBytes(archivo.size)}{!esPdf && ' · se comprime antes de subir'}
                    </p>
                  </div>
                  <div className="flex items-center gap-1">
                    <Button type="button" size="sm" variant="ghost" onClick={() => inputRef.current?.click()} disabled={saving}>
                      Cambiar
                    </Button>
                    <Button
                      type="button" size="icon" variant="ghost" className="h-8 w-8 text-muted-foreground"
                      title="Quitar comprobante" aria-label="Quitar comprobante"
                      onClick={() => setArchivo(null)} disabled={saving}
                    >
                      <X className="h-4 w-4" />
                    </Button>
                  </div>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => inputRef.current?.click()}
                  onDragOver={(e) => { e.preventDefault(); setArrastrando(true); }}
                  onDragLeave={() => setArrastrando(false)}
                  onDrop={(e) => {
                    e.preventDefault();
                    setArrastrando(false);
                    const file = e.dataTransfer?.files?.[0];
                    if (file) setArchivo(file);
                  }}
                  className={cn(
                    'flex w-full flex-col items-center gap-1 rounded-lg border-2 border-dashed p-4 text-sm text-muted-foreground transition-colors hover:border-primary hover:text-primary',
                    arrastrando && 'border-primary bg-primary/5 text-primary',
                  )}
                >
                  <Upload className="h-5 w-5" />
                  <span className="font-medium">Subir foto, captura o PDF</span>
                  <span className="text-xs">Haz clic, arrastra el archivo o pega una captura (Ctrl+V). Queda confirmado al guardar.</span>
                </button>
              )}
            </div>

            <div className="space-y-1">
              <Label>Período en la factura</Label>
              <div className="flex flex-wrap gap-2">
                {[1, 3, 6, 12].map((m) => (
                  <Button
                    key={m}
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => {
                      const base = periodoBase();
                      setPeriodStart(base);
                      setPeriodEnd(sumarMeses(base, m));
                    }}
                  >
                    {m === 12 ? '1 año' : `${m} ${m === 1 ? 'mes' : 'meses'}`}
                  </Button>
                ))}
              </div>
            </div>
            <div className="grid grid-cols-2 gap-4">
              <div className="space-y-1">
                <Label htmlFor="sp-ps">Período desde</Label>
                <Input id="sp-ps" type="date" value={periodStart} onChange={(e) => setPeriodStart(e.target.value)} />
              </div>
              <div className="space-y-1">
                <Label htmlFor="sp-pe">Período hasta</Label>
                <Input id="sp-pe" type="date" value={periodEnd} onChange={(e) => setPeriodEnd(e.target.value)} />
              </div>
            </div>
            <p className="-mt-2 text-xs text-muted-foreground">
              El período sale en la factura. La cuenta de la empresa se calcula por lo pagado, cuota por cuota.
            </p>

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div className="space-y-1">
                <Label htmlFor="sp-plan">Plan</Label>
                <Input id="sp-plan" value={planName} onChange={(e) => setPlanName(e.target.value)} placeholder="Ej: Pro" />
              </div>
              <div className="space-y-1">
                <Label htmlFor="sp-notes">Notas (opcional)</Label>
                <Textarea id="sp-notes" rows={1} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Ej: enviado por WhatsApp" />
              </div>
            </div>

            {company?.status !== 'active' && (
              <div className="flex items-center justify-between gap-3 rounded-lg border p-3">
                <div className="space-y-0.5">
                  <Label htmlFor="sp-activate" className="font-normal">Activar la empresa</Label>
                  <p className="text-xs text-muted-foreground">
                    Está en {company?.status === 'trial' ? 'prueba' : 'estado suspendida'}: pasa a Activa.
                  </p>
                </div>
                <Switch id="sp-activate" checked={activate} onCheckedChange={setActivate} />
              </div>
            )}

            {company?.solo_ventas && (
              <div className="flex items-center justify-between gap-3 rounded-lg border p-3">
                <div className="space-y-0.5">
                  <Label htmlFor="sp-sv" className="font-normal">Quitarle el modo solo ventas</Label>
                  <p className="text-xs text-muted-foreground">
                    Está en solo ventas desde el {fmtInstante(company.solo_ventas_desde)}.
                  </p>
                </div>
                <Switch id="sp-sv" checked={quitarSoloVentas} onCheckedChange={setQuitarSoloVentas} />
              </div>
            )}

            <div className="flex items-center justify-between gap-3 rounded-lg border p-3">
              <div className="space-y-0.5">
                <Label htmlFor="sp-correo" className="font-normal">Enviar la factura por correo</Label>
                <p className="text-xs text-muted-foreground">
                  {destinatario === undefined
                    ? 'Buscando el correo del administrador…'
                    : destinatario
                      ? <>Le llega a {destinatario.name ? `${destinatario.name} ` : ''}&lt;{destinatario.email}&gt;, con el PDF adjunto.</>
                      : 'La empresa no tiene un administrador activo con correo: no se puede enviar.'}
                  {' '}Si no se envía, la descarga igual desde Mi Suscripción.
                </p>
              </div>
              <Switch
                id="sp-correo"
                checked={enviarCorreo && !!destinatario}
                disabled={!destinatario}
                onCheckedChange={setEnviarCorreo}
              />
            </div>

            <div className="flex justify-end gap-2">
              <Button type="button" variant="secondary" onClick={() => { setShowForm(false); setArchivo(null); }} disabled={saving}>Cancelar</Button>
              <Button type="submit" disabled={saving || !amount}>
                {saving && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                {fase === 'subiendo' ? 'Subiendo comprobante…' : fase === 'guardando' ? 'Guardando pago…' : 'Guardar pago'}
              </Button>
            </div>
          </form>
        )}

        <div className="overflow-x-auto">
          {loading ? (
            <p className="text-sm text-muted-foreground py-4 text-center">Cargando…</p>
          ) : payments.length === 0 ? (
            <p className="text-sm text-muted-foreground py-6 text-center">Sin pagos registrados.</p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Fecha</TableHead>
                  <TableHead className="text-right">Monto</TableHead>
                  <TableHead>Método</TableHead>
                  <TableHead>Referencia</TableHead>
                  <TableHead>Período</TableHead>
                  <TableHead>Comprobante</TableHead>
                  <TableHead>Factura</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {payments.map((p) => {
                  const comp = comprobantes[p.id];
                  return (
                    <TableRow key={p.id}>
                      <TableCell className="whitespace-nowrap">{fmtDate(p.paidAt)}</TableCell>
                      <TableCell className="text-right font-medium">{formatCurrency(p.amount)}</TableCell>
                      <TableCell>{METODO_DE_PAGO[p.method] ?? p.method}</TableCell>
                      <TableCell className="text-muted-foreground">{p.reference || '—'}</TableCell>
                      <TableCell className="whitespace-nowrap text-muted-foreground">
                        {p.periodStart || p.periodEnd ? `${fmtDate(p.periodStart)} – ${fmtDate(p.periodEnd)}` : '—'}
                      </TableCell>
                      <TableCell className="whitespace-nowrap">
                        {comp ? (
                          <Button
                            type="button" variant="outline" size="sm" className="h-7 px-2 text-xs"
                            title={comp.fileName ?? 'Ver comprobante'}
                            disabled={ocupado !== null}
                            onClick={() => verComprobante(p.id, comp)}
                          >
                            {ocupado === `${p.id}:ver`
                              ? <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" />
                              : <Paperclip className="mr-1 h-3.5 w-3.5" />}
                            Ver
                          </Button>
                        ) : (
                          <span className="text-muted-foreground">—</span>
                        )}
                      </TableCell>
                      <TableCell className="whitespace-nowrap">
                        {p.invoiceNumber != null ? (
                          <div className="flex items-center gap-1">
                            {/* El código es lo que ve la empresa; el consecutivo, solo aquí. */}
                            <div className="leading-tight">
                              <span className="font-mono text-xs">{codigoDeFactura(p)}</span>
                              <div className="text-[10px] text-muted-foreground">interno {numeroDeFactura(p.invoiceNumber)}</div>
                            </div>
                            <Button
                              type="button" variant="ghost" size="icon" className="h-7 w-7"
                              title="Descargar factura" aria-label={`Descargar factura ${codigoDeFactura(p)}`}
                              disabled={ocupado !== null} onClick={() => descargar(p)}
                            >
                              {ocupado === `${p.id}:descargar` ? <Loader2 className="h-4 w-4 animate-spin" /> : <Download className="h-4 w-4" />}
                            </Button>
                            <Button
                              type="button" variant="ghost" size="icon" className="h-7 w-7"
                              title="Reenviar factura por correo" aria-label={`Reenviar factura ${codigoDeFactura(p)}`}
                              disabled={ocupado !== null} onClick={() => reenviar(p)}
                            >
                              {ocupado === `${p.id}:reenviar` ? <Loader2 className="h-4 w-4 animate-spin" /> : <Mail className="h-4 w-4" />}
                            </Button>
                          </div>
                        ) : '—'}
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
