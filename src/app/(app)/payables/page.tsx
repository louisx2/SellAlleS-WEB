'use client';

import { Suspense, useMemo, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { PageHeader } from '@/components/page-header';
import { usePayables } from '@/context/payables-provider';
import { useAuth } from '@/context/auth-provider';
import { useCompanyProfile } from '@/context/company-profile-provider';
import { AnularCompraDialog } from '@/components/compras/anular-compra-dialog';
import { PayablesDataTable } from '@/components/payables/payables-data-table';
import { buildPayableColumns } from '@/components/payables/payable-columns';
import { PayableDetailDialog } from '@/components/payables/payable-detail-dialog';
import { PayableInvoiceDialog } from '@/components/payables/payable-invoice-dialog';
import { VoidSupplierPaymentDialog } from '@/components/payables/void-supplier-payment-dialog';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { porResolver } from '@/lib/comprobante-compra';
import type { SupplierPayment } from '@/lib/types';
import { formatCurrency } from '@/lib/utils';
import { PlusCircle, AlertTriangle, CalendarClock, Wallet } from 'lucide-react';

type Filter = 'open' | 'all' | 'paid';

// La página se exporta estática y useSearchParams necesita su Suspense.
export default function PayablesPage() {
  return <Suspense><CuentasPorPagar /></Suspense>;
}

function CuentasPorPagar() {
  const { invoices, anuladas, reload } = usePayables();
  const { appUser } = useAuth();
  const { profile } = useCompanyProfile();
  const showFiscal = profile.isFormalized;
  const [filter, setFilter] = useState<Filter>('open');

  // El aviso de arriba llega aquí con ?comprobante=pendiente, también si la página ya estaba abierta.
  const router = useRouter();
  const soloPendientes = useSearchParams().get('comprobante') === 'pendiente';

  // Las anuladas quedan a la vista en «Todas», en su lugar por fecha.
  const todas = useMemo(
    () => [...invoices, ...anuladas].sort((a, b) => b.issueDate.localeCompare(a.issueDate)),
    [invoices, anuladas]
  );
  const pendientes = useMemo(() => todas.filter((i) => porResolver(i.compra)), [todas]);

  // Por id: al resolverla o anularla sale de la lista que se está viendo, y el diálogo sigue abierto.
  const [abierta, setAbierta] = useState<{ id: string; para: 'ver' | 'anular' } | null>(null);
  const factura = abierta ? todas.find((i) => i.id === abierta.id) : undefined;
  const [pagoPorAnular, setPagoPorAnular] = useState<{ pago: SupplierPayment; suplidor?: string } | null>(null);

  const columns = useMemo(() => buildPayableColumns({
    showFiscal, ecfActiva: profile.ecfActiva,
    onVer: (i) => setAbierta({ id: i.id, para: 'ver' }),
    onAnular: (i) => setAbierta({ id: i.id, para: 'anular' }),
  }), [showFiscal, profile.ecfActiva]);

  const { totalPending, totalOverdue, dueSoon } = useMemo(() => {
    const now = new Date();
    const todayStr = now.toISOString().slice(0, 10);
    const in7 = new Date(now.getTime() + 7 * 86400000).toISOString().slice(0, 10);
    let totalPending = 0, totalOverdue = 0, dueSoon = 0;
    for (const inv of invoices) {
      if (inv.balance <= 0) continue;
      totalPending += inv.balance;
      if (inv.dueDate && inv.dueDate < todayStr) totalOverdue += inv.balance;
      else if (inv.dueDate && inv.dueDate <= in7) dueSoon += inv.balance;
    }
    return { totalPending, totalOverdue, dueSoon };
  }, [invoices]);

  const filtered = useMemo(() => {
    if (soloPendientes) return pendientes;
    if (filter === 'open') return invoices.filter((i) => i.status !== 'paid');
    if (filter === 'paid') return invoices.filter((i) => i.status === 'paid');
    return todas;
  }, [invoices, todas, pendientes, soloPendientes, filter]);

  const elegir = (v: string) => {
    if (v === 'comprobante') return router.replace('/payables?comprobante=pendiente');
    setFilter(v as Filter);
    if (soloPendientes) router.replace('/payables');
  };

  return (
    <div>
      <PageHeader title="Cuentas por Pagar">
        <PayableInvoiceDialog>
          <Button>
            <PlusCircle className="mr-2 h-4 w-4" />
            Registrar Factura
          </Button>
        </PayableInvoiceDialog>
      </PageHeader>

      <div className="grid gap-4 sm:grid-cols-3 mb-6">
        <Card>
          <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
            <CardTitle className="text-sm font-medium">Total por Pagar</CardTitle>
            <Wallet className="h-4 w-4 text-muted-foreground" />
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold">{formatCurrency(totalPending)}</div>
            <p className="text-xs text-muted-foreground">Balance pendiente con suplidores</p>
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
            <CardTitle className="text-sm font-medium">Vencido</CardTitle>
            <AlertTriangle className="h-4 w-4 text-destructive" />
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold text-destructive">{formatCurrency(totalOverdue)}</div>
            <p className="text-xs text-muted-foreground">Facturas pasadas de su vencimiento</p>
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
            <CardTitle className="text-sm font-medium">Por Vencer (7 días)</CardTitle>
            <CalendarClock className="h-4 w-4 text-muted-foreground" />
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold">{formatCurrency(dueSoon)}</div>
            <p className="text-xs text-muted-foreground">Vencen en la próxima semana</p>
          </CardContent>
        </Card>
      </div>

      <Tabs value={soloPendientes ? 'comprobante' : filter} onValueChange={elegir} className="mb-4">
        <TabsList className="h-auto flex-wrap justify-start">
          <TabsTrigger value="open">Pendientes</TabsTrigger>
          <TabsTrigger value="paid">Pagadas</TabsTrigger>
          <TabsTrigger value="all">Todas</TabsTrigger>
          {(showFiscal || soloPendientes) && (
            <TabsTrigger value="comprobante">
              Comprobante pendiente{pendientes.length > 0 ? ` (${pendientes.length})` : ''}
            </TabsTrigger>
          )}
        </TabsList>
      </Tabs>

      <PayablesDataTable columns={columns} data={filtered} showNcfFilter={showFiscal} />

      {factura && abierta?.para === 'ver' && (
        <PayableDetailDialog
          invoice={factura}
          open
          onOpenChange={(o) => { if (!o) setAbierta(null); }}
          onCambio={reload}
          // Anular un pago es cosa de administradores: la RPC lo exige igual. Se cierra el detalle
          // para no apilar dos diálogos modales.
          onVoidPayment={appUser?.role === 'admin'
            ? (pago) => { setPagoPorAnular({ pago, suplidor: factura.supplier?.name }); setAbierta(null); }
            : undefined}
        />
      )}
      {factura?.compra && abierta?.para === 'anular' && (
        <AnularCompraDialog compra={factura.compra} onCerrar={() => setAbierta(null)} onAnulado={reload} />
      )}
      {pagoPorAnular && (
        <VoidSupplierPaymentDialog
          payment={pagoPorAnular.pago}
          supplierName={pagoPorAnular.suplidor}
          open
          onOpenChange={(o) => { if (!o) setPagoPorAnular(null); }}
        />
      )}
    </div>
  );
}
