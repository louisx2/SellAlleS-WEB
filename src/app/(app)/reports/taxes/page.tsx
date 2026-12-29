'use client';

import { useEffect, useMemo, useState } from 'react';
import { format } from 'date-fns';
import { PageHeader } from '@/components/page-header';
import { useSales } from '@/context/sales-provider';
import { usePayables } from '@/context/payables-provider';
import { useExpenses } from '@/context/expense-provider';
import { useCompanyProfile } from '@/context/company-profile-provider';
import { useAuth } from '@/context/auth-provider';
import { supabase } from '@/lib/supabase/client';
import { fetchAllRows } from '@/lib/supabase/paginate';
import { rowToCreditNote } from '@/lib/supabase/mappers';
import { useVentasPeriodo } from '@/hooks/use-ventas-periodo';
import { useComprasDelMes } from '@/hooks/use-comprobantes-compra';
import { rangoDelMes } from '@/lib/periodo';
import type { CreditNote, Sale } from '@/lib/types';
import { classify606, totales606 } from '@/lib/dgii-606';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { cn, formatCurrency } from '@/lib/utils';
import { itbisQueRebajaLaNota } from '@/lib/motos-recuperacion';
import { Receipt, DollarSign, Hash, ArrowUpCircle, ArrowDownCircle, Scale } from 'lucide-react';
import { ExportButton } from '@/components/reports/export-button';

// Período por defecto: el mes anterior (la IT-1 se declara el mes siguiente).
const defaultPeriod = () => {
  const d = new Date();
  d.setDate(1);
  d.setMonth(d.getMonth() - 1);
  return d.toISOString().slice(0, 7); // yyyy-mm
};

export default function TaxesReportPage() {
  const { sales: salesRaw } = useSales();
  const { invoices } = usePayables();
  const { expenses } = useExpenses();
  const { profile } = useCompanyProfile();
  const { appUser } = useAuth();
  const [period, setPeriod] = useState(defaultPeriod());
  const [creditNotes, setCreditNotes] = useState<CreditNote[]>([]);

  // Las notas de crédito del período revierten ITBIS cobrado (igual que en el
  // 607) y se filtran por la sucursal activa, como las ventas y los gastos que
  // ya llegan filtrados de sus providers.
  const activeBranchId = appUser?.activeBranchId;
  const [errorNotas, setErrorNotas] = useState<string | null>(null);
  useEffect(() => {
    if (!activeBranchId) return;
    let cancelled = false;
    fetchAllRows((desde, hasta) => supabase
      .from('credit_notes')
      .select('*, customers(name, rnc), sales(created_at)')
      .or(`branch_id.eq.${activeBranchId},branch_id.is.null`)
      .order('created_at', { ascending: false })
      .order('id')
      .range(desde, hasta))
      .then((filas) => { if (!cancelled) { setCreditNotes(filas.map(rowToCreditNote)); setErrorNotas(null); } })
      .catch((e: any) => { if (!cancelled) { setCreditNotes([]); setErrorNotas(e?.message ?? 'No se pudieron cargar las notas de crédito.'); } });
    return () => { cancelled = true; };
  }, [activeBranchId, salesRaw]);

  // Ventas del mes local, pedidas a la base: las del provider son solo las 1,000
  // más recientes. Se incluyen las que luego se anularon: el ITBIS se cobró en
  // su mes y su nota de crédito lo revierte en el mes de la NC.
  const rangoMes = useMemo(() => rangoDelMes(period), [period]);
  const { ventas, loading: cargandoVentas, error: errorVentas } = useVentasPeriodo({
    rango: rangoMes, branchId: activeBranchId ?? '', conItems: false, refrescarCon: salesRaw,
  });
  const periodSales = useMemo(
    () => ventas.filter((s) => format(s.createdAt, 'yyyy-MM') === period),
    [ventas, period]
  );
  const periodNotes = useMemo(
    () => creditNotes.filter((n) => format(n.createdAt, 'yyyy-MM') === period),
    [creditNotes, period]
  );

  const stats = useMemo(() => {
    const salesItbis = periodSales.reduce((a, s) => a + s.itbisAmount, 0);
    const salesRevenue = periodSales.reduce((a, s) => a + s.total, 0);
    const propina = periodSales.reduce((a, s) => a + (s.propinaLegal ?? 0), 0);
    const taxable = periodSales.filter((s) => s.itbisAmount > 0).length;
    // La nota de una venta recuperada o de una devolución con más de 30 días no rebaja el ITBIS.
    const notesItbis = periodNotes.reduce((a, n) => a + itbisQueRebajaLaNota(n, n.saleCreatedAt), 0);
    const sinRebaja = periodNotes.filter((n) => n.itbisAmount > 0 && itbisQueRebajaLaNota(n, n.saleCreatedAt) === 0);
    const tiposSinRebaja = new Set(sinRebaja.map((n) => n.kind));
    return {
      salesRevenue,
      propina,
      taxable,
      // ITBIS cobrado neto (operaciones − devoluciones): la parte "output" de la IT-1.
      outputItbis: salesItbis - notesItbis,
      notasSinRebaja: sinRebaja.length,
      // «de recuperación», «de devolución» o, si hay de las dos, «de recuperación o devolución».
      tipoSinRebaja: tiposSinRebaja.size > 1
        ? 'de recuperación o devolución'
        : tiposSinRebaja.has('devolucion') ? 'de devolución' : 'de recuperación',
      itbisSinRebaja: sinRebaja.reduce((a, n) => a + n.itbisAmount, 0),
    };
  }, [periodSales, periodNotes]);

  // Del 606 del período: el ITBIS adelantable (casilla 15) y el retenido a quienes le
  // vendieron a la empresa (casilla 12), que se le paga a la DGII. Reutiliza classify606
  // para respetar el criterio "retención al pagar", los gastos y los comprobantes de compra.
  const { compras, error: errorCompras, loading: cargandoCompras } = useComprasDelMes(period);
  const { adelantar: inputItbis, itbisRetenido: withheldItbis, isrRetenido } = useMemo(() => {
    if (!profile.isFormalized) return totales606([]);
    const periodInvoices = invoices.filter(
      (i) => i.issueDate?.startsWith(period) || i.paymentDate?.startsWith(period)
    );
    const periodExpenses = expenses.filter((e) => format(e.date, 'yyyy-MM') === period);
    return totales606(classify606(periodInvoices, periodExpenses, period, compras).rows);
  }, [invoices, expenses, period, compras, profile.isFormalized]);

  const balance = stats.outputItbis - inputItbis + withheldItbis;
  const owed = balance > 0.005;

  const taxableSales = useMemo(() => periodSales.filter((s) => s.itbisAmount > 0), [periodSales]);

  return (
    <div>
      <PageHeader title="Impuestos (ITBIS / IT-1)">
        <ExportButton
          filename={`impuestos_itbis_${period.replace('-', '')}`}
          rows={cargandoVentas || errorVentas ? [] : taxableSales}
          columns={[
            { header: 'Fecha', value: (s) => new Date(s.createdAt).toLocaleString('es-DO') },
            { header: 'NCF', value: (s) => s.ncf ?? '' },
            { header: 'Cliente', value: (s) => s.customer?.name ?? '' },
            { header: 'Subtotal', value: (s) => s.subtotal },
            { header: 'ITBIS', value: (s) => s.itbisAmount },
            ...(stats.propina > 0 ? [{ header: 'Propina legal', value: (s: Sale) => s.propinaLegal ?? 0 }] : []),
            { header: 'Total', value: (s) => s.total },
          ]}
        />
      </PageHeader>

      <div className="mb-6 flex flex-wrap items-end gap-4">
        <div className="space-y-2">
          <Label htmlFor="periodo-itbis">Período (mes)</Label>
          <Input
            id="periodo-itbis"
            type="month"
            value={period}
            onChange={(e) => e.target.value && setPeriod(e.target.value)}
            className="w-[180px]"
          />
        </div>
        {(cargandoVentas || cargandoCompras) && <p className="text-sm text-muted-foreground">Cargando los comprobantes del período…</p>}
        {(errorVentas || errorNotas || errorCompras) && (
          <p className="text-sm text-destructive">
            No se pudo cargar todo el período ({errorVentas ?? errorNotas ?? errorCompras}): los montos no están completos. Recarga la página.
          </p>
        )}
      </div>

      {/* Estimado IT-1: solo aplica a empresas formalizadas (declaran ITBIS). */}
      {profile.isFormalized && (
        <div className={cn('grid gap-4 sm:grid-cols-2 mb-6', Math.abs(isrRetenido) > 0.005 ? 'lg:grid-cols-3' : 'lg:grid-cols-4')}>
          <Card className="border-emerald-500/30 bg-emerald-500/5">
            <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
              <CardTitle className="text-sm font-medium">ITBIS Cobrado en Ventas</CardTitle>
              <ArrowUpCircle className="h-4 w-4 text-emerald-600" />
            </CardHeader>
            <CardContent>
              <div className="text-2xl font-bold text-emerald-600">{formatCurrency(stats.outputItbis)}</div>
              <p className="text-xs text-muted-foreground">Operaciones menos notas de crédito del mes</p>
              {stats.notasSinRebaja > 0 && (
                <p className="mt-1 text-xs text-muted-foreground">
                  {stats.notasSinRebaja} {stats.notasSinRebaja === 1 ? 'nota' : 'notas'} {stats.tipoSinRebaja} con más de 30 días
                  no {stats.notasSinRebaja === 1 ? 'rebaja' : 'rebajan'} ITBIS ({formatCurrency(stats.itbisSinRebaja)}).
                </p>
              )}
            </CardContent>
          </Card>
          <Card className="border-blue-500/30 bg-blue-500/5">
            <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
              <CardTitle className="text-sm font-medium">ITBIS Adelantable en Compras</CardTitle>
              <ArrowDownCircle className="h-4 w-4 text-blue-600" />
            </CardHeader>
            <CardContent>
              <div className="text-2xl font-bold text-blue-600">{formatCurrency(inputItbis)}</div>
              <p className="text-xs text-muted-foreground">ITBIS por adelantar del 606 (facturas, gastos y comprobantes de compra)</p>
            </CardContent>
          </Card>
          <Card>
            <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
              <CardTitle className="text-sm font-medium">ITBIS Retenido por Pagar</CardTitle>
              <ArrowUpCircle className="h-4 w-4 text-muted-foreground" />
            </CardHeader>
            <CardContent>
              <div className="text-2xl font-bold">{formatCurrency(withheldItbis)}</div>
              <p className="text-xs text-muted-foreground">Lo que retuviste en tus compras del mes</p>
            </CardContent>
          </Card>
          <Card className={owed ? 'border-amber-500/40 bg-amber-500/5' : 'border-emerald-500/40 bg-emerald-500/5'}>
            <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
              <CardTitle className="text-sm font-medium">{owed ? 'ITBIS a Pagar (est.)' : 'Saldo a Favor (est.)'}</CardTitle>
              <Scale className={owed ? 'h-4 w-4 text-amber-600' : 'h-4 w-4 text-emerald-600'} />
            </CardHeader>
            <CardContent>
              <div className={owed ? 'text-2xl font-bold text-amber-600' : 'text-2xl font-bold text-emerald-600'}>
                {formatCurrency(Math.abs(balance))}
              </div>
              <p className="text-xs text-muted-foreground">Cobrado − adelantable + retenido del período</p>
            </CardContent>
          </Card>
          {/* Aparte: el ISR no va en la IT-1. */}
          {Math.abs(isrRetenido) > 0.005 && (
            <Card>
              <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
                <CardTitle className="text-sm font-medium">ISR Retenido por Pagar (IR-17)</CardTitle>
                <ArrowUpCircle className="h-4 w-4 text-muted-foreground" />
              </CardHeader>
              <CardContent>
                <div className="text-2xl font-bold">{formatCurrency(isrRetenido)}</div>
                <p className="text-xs text-muted-foreground">Lo que retuviste al pagar servicios y otros. Va aparte del ITBIS, a más tardar el día 10</p>
              </CardContent>
            </Card>
          )}
        </div>
      )}

      <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
        <Card>
          <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
            <CardTitle className="text-sm font-medium">ITBIS Recaudado</CardTitle>
            <Receipt className="h-4 w-4 text-muted-foreground" />
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold">{formatCurrency(stats.outputItbis)}</div>
            <p className="text-xs text-muted-foreground">ITBIS neto de ventas del período {period}</p>
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
            <CardTitle className="text-sm font-medium">Ingresos (Con ITBIS)</CardTitle>
            <DollarSign className="h-4 w-4 text-muted-foreground" />
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold">{formatCurrency(stats.salesRevenue)}</div>
            <p className="text-xs text-muted-foreground">Ingresos brutos del período</p>
            {stats.propina > 0 && (
              <p className="mt-1 text-xs text-muted-foreground">
                Incluye {formatCurrency(stats.propina)} de propina legal (10 %), que no lleva ITBIS.
              </p>
            )}
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
            <CardTitle className="text-sm font-medium">Ventas Gravadas</CardTitle>
            <Hash className="h-4 w-4 text-muted-foreground" />
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold">{stats.taxable}</div>
            <p className="text-xs text-muted-foreground">Transacciones con ITBIS en el período</p>
          </CardContent>
        </Card>
      </div>

      <p className="mt-6 text-xs text-muted-foreground">
        {profile.isFormalized ? (
          <>
            <span className="font-medium">Estimado preparatorio:</span> no sustituye la declaración IT-1. El ITBIS
            adelantable y el retenido salen del 606 del período y no consideran proporcionalidad especial, retenciones que te hicieron,
            ni arrastres de saldos a favor de meses anteriores. Confírmalo con tu contador antes de declarar.
          </>
        ) : (
          <>Este resumen muestra el ITBIS de tus ventas por mes. El estimado IT-1 (cobrado − adelantable + retenido) aparece cuando la empresa está formalizada en DGII.</>
        )}
      </p>
    </div>
  );
}
