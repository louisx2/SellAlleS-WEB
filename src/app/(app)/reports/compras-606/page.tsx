'use client';

import { useMemo, useState } from 'react';
import { format } from 'date-fns';
import { PageHeader } from '@/components/page-header';
import { usePayables } from '@/context/payables-provider';
import { useExpenses } from '@/context/expense-provider';
import { useCompanyProfile } from '@/context/company-profile-provider';
import { useBranches } from '@/context/branch-provider';
import { useAuth } from '@/context/auth-provider';
import { useComprasDelMes } from '@/hooks/use-comprobantes-compra';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
} from '@/components/ui/table';
import { formatCurrency } from '@/lib/utils';
import { ExportButton } from '@/components/reports/export-button';
import {
  DGII_606_HEADERS, classify606, build606Txt, dgii606FileName, download606Txt, totales606,
  type Dgii606Kind, type Dgii606Row,
} from '@/lib/dgii-606';
import { FileDown, FileWarning, Hash, Receipt, ShoppingBag, ShieldAlert } from 'lucide-react';

// Período por defecto: el mes anterior (el 606 se remite el mes siguiente).
const defaultPeriod = () => {
  const d = new Date();
  d.setDate(1);
  d.setMonth(d.getMonth() - 1);
  return d.toISOString().slice(0, 7); // yyyy-mm
};

const ORIGEN: Record<Dgii606Kind, string> = {
  invoice: 'Factura CxP',
  expense: 'Gasto',
  purchase_receipt: 'Comprobante de compra',
  purchase_note: 'Nota de comprobante de compra',
};

export default function Compras606Page() {
  const { invoices } = usePayables();
  const { expenses } = useExpenses();
  const { profile } = useCompanyProfile();
  const { branches } = useBranches();
  const { appUser } = useAuth();
  const [period, setPeriod] = useState(defaultPeriod());

  // Criterio "retención al pagar": una factura entra al 606 del período si se
  // EMITIÓ en él (aporta la base) o si se PAGÓ en él (aporta la retención). Por
  // eso el filtro mira ambas fechas; classify606 decide qué casillas van.
  const periodInvoices = useMemo(
    () => invoices.filter(
      (i) => i.issueDate?.startsWith(period) || i.paymentDate?.startsWith(period)
    ),
    [invoices, period]
  );
  // Los gastos con datos fiscales (NCF) del período también entran al 606.
  const periodExpenses = useMemo(
    () => expenses.filter((e) => format(e.date, 'yyyy-MM') === period),
    [expenses, period]
  );
  // Y los comprobantes de compra (E41) que emitió la empresa en el período.
  const { compras, error: errorCompras, loading: cargandoCompras } = useComprasDelMes(period);
  const { rows, excluded, repetidos } = useMemo(
    () => classify606(periodInvoices, periodExpenses, period, compras),
    [periodInvoices, periodExpenses, period, compras]
  );
  // Sin ellos el archivo saldría incompleto: no se baja hasta tenerlos.
  const incompleto = cargandoCompras || !!errorCompras;

  const totals = useMemo(() => totales606(rows), [rows]);

  const activeBranch = branches.find((b) => b.id === appUser?.activeBranchId);
  const activeRnc = activeBranch?.rnc || profile.rnc || '';
  const companyRnc = activeRnc.replace(/\D/g, '');

  if (!profile.isFormalized) {
    return (
      <div>
        <PageHeader title="Compras (Formato 606)" />
        <div className="flex flex-col items-center justify-center py-24 text-center gap-3">
          <ShieldAlert className="h-10 w-10 text-muted-foreground" />
          <h2 className="text-lg font-semibold">Solo para empresas formalizadas</h2>
          <p className="text-sm text-muted-foreground max-w-md">
            El Formato 606 es la remisión mensual de compras de bienes y servicios a la DGII.
            Cuando tu empresa esté formalizada (RNC y comprobantes fiscales), podrás generarlo aquí
            a partir de las facturas de Cuentas por Pagar, los gastos con NCF y los comprobantes de compra.
          </p>
        </div>
      </div>
    );
  }

  const handleDownloadTxt = () => {
    const content = build606Txt(companyRnc, period, rows);
    download606Txt(dgii606FileName(companyRnc, period), content);
  };

  const modeLabel = (r: Dgii606Row) =>
    r.kind !== 'invoice' ? '' :
    r.mode === 'retention_only' ? 'Solo retención (pago)' :
    r.mode === 'base_only' ? 'Base (sin retención aún)' : '';

  const csvColumns = [
    { header: 'Suplidor', value: (r: Dgii606Row) => r.supplierName ?? '' },
    { header: 'Origen', value: (r: Dgii606Row) => ORIGEN[r.kind] },
    { header: 'Detalle', value: modeLabel },
    ...DGII_606_HEADERS.map((h, i) => ({ header: h, value: (r: Dgii606Row) => r.fields[i] })),
  ];

  return (
    <div>
      <PageHeader title="Compras (Formato 606)">
        <div className="flex items-center gap-2">
          <ExportButton filename={`compras_606_${period.replace('-', '')}`} rows={incompleto ? [] : rows} columns={csvColumns} />
          <Button onClick={handleDownloadTxt} disabled={rows.length === 0 || !companyRnc || incompleto}>
            <FileDown className="mr-2 h-4 w-4" />
            TXT DGII
          </Button>
        </div>
      </PageHeader>

      <div className="mb-6 flex flex-wrap items-end gap-4">
        <div className="space-y-2">
          <Label htmlFor="periodo-606">Período (mes)</Label>
          <Input
            id="periodo-606"
            type="month"
            value={period}
            onChange={(e) => e.target.value && setPeriod(e.target.value)}
            className="w-[180px]"
          />
        </div>
        {!companyRnc && (
          <p className="text-sm text-amber-600 dark:text-amber-400">
            La sucursal actual no tiene RNC configurado (Perfil de Sucursal): se necesita para el archivo de envío.
          </p>
        )}
        {errorCompras && (
          <p className="text-sm text-destructive" role="alert">
            No se pudieron cargar los comprobantes de compra ({errorCompras}): el 606 no está completo. Recarga la página.
          </p>
        )}
      </div>

      <div className="grid gap-4 sm:grid-cols-3 mb-6">
        <Card>
          <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
            <CardTitle className="text-sm font-medium">Registros del 606</CardTitle>
            <Hash className="h-4 w-4 text-muted-foreground" />
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold">{rows.length}</div>
            <p className="text-xs text-muted-foreground">Comprobantes del período {period}</p>
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
            <CardTitle className="text-sm font-medium">Total Compras</CardTitle>
            <ShoppingBag className="h-4 w-4 text-muted-foreground" />
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold">{formatCurrency(totals.compras)}</div>
            <p className="text-xs text-muted-foreground">Bienes + servicios facturados</p>
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
            <CardTitle className="text-sm font-medium">ITBIS Facturado</CardTitle>
            <Receipt className="h-4 w-4 text-muted-foreground" />
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold">{formatCurrency(totals.itbis)}</div>
            <p className="text-xs text-muted-foreground">
              Retenciones del período: {formatCurrency(totals.retenido)}
            </p>
          </CardContent>
        </Card>
      </div>

      {repetidos.length > 0 && (
        <div className="mb-6 rounded-md border border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/30 p-4 text-sm text-amber-800 dark:text-amber-300" role="alert">
          <p className="flex items-center gap-2 font-medium"><FileWarning className="h-4 w-4" /> Hay comprobantes anotados dos veces</p>
          <p className="mt-1">
            {repetidos.join(', ')}. Se reportarían dos veces a la DGII: deja uno solo. Los comprobantes de compra que emite tu
            empresa ya entran aquí por sí mismos, sin anotar su número en Gastos ni en Cuentas por Pagar.
          </p>
        </div>
      )}

      {excluded.length > 0 && (
        <div className="mb-6 rounded-md border border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/30 p-4">
          <div className="flex items-center gap-2 font-medium text-amber-800 dark:text-amber-300 mb-2">
            <FileWarning className="h-4 w-4" />
            {excluded.length} comprobante{excluded.length === 1 ? '' : 's'} del período que no va{excluded.length === 1 ? '' : 'n'} en el 606
          </div>
          <ul className="space-y-1 text-sm text-amber-800/90 dark:text-amber-300/90">
            {excluded.map((e) => (
              <li key={`${e.kind}-${e.id}`}>
                {e.kind === 'invoice' ? '' : `${ORIGEN[e.kind]} · `}
                {e.supplierName ?? 'Suplidor'} · {formatCurrency(e.total)} — {e.reason}
              </li>
            ))}
          </ul>
        </div>
      )}

      <div className="rounded-md border bg-card overflow-x-auto">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead className="whitespace-nowrap">Suplidor</TableHead>
              {DGII_606_HEADERS.map((h) => (
                <TableHead key={h} className="whitespace-nowrap">{h}</TableHead>
              ))}
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.length ? (
              rows.map((r) => (
                <TableRow key={`${r.kind}-${r.id}`}>
                  <TableCell className="whitespace-nowrap font-medium">
                    {r.kind !== 'invoice' && (
                      <Badge variant="secondary" className="mr-2 text-[10px]">{ORIGEN[r.kind]}</Badge>
                    )}
                    {r.mode === 'retention_only' && (
                      <Badge variant="outline" className="mr-2 text-[10px] border-blue-400 text-blue-600 dark:text-blue-400">Solo retención</Badge>
                    )}
                    {r.supplierName ?? '—'}
                  </TableCell>
                  {r.fields.map((f, i) => (
                    <TableCell key={i} className="whitespace-nowrap">{f || '—'}</TableCell>
                  ))}
                </TableRow>
              ))
            ) : (
              <TableRow>
                <TableCell colSpan={DGII_606_HEADERS.length + 1} className="h-24 text-center">
                  No hay comprobantes con NCF en este período.
                </TableCell>
              </TableRow>
            )}
          </TableBody>
        </Table>
      </div>

      <p className="mt-4 text-xs text-muted-foreground">
        Valida el archivo TXT con la herramienta de pre-validación de la DGII antes de remitirlo por Oficina Virtual.
        Entran al 606 las facturas de Cuentas por Pagar y los gastos con NCF, siempre que el suplidor tenga
        RNC/cédula válido y tipo de bienes/servicios. Los gastos sin NCF no aplican. También entran solos los
        comprobantes de compra (E41) que emite tu empresa: por artículos recibidos como parte de pago y por pagos a personas sin
        RNC. Uno pendiente no entra hasta emitirse.
      </p>
      <p className="mt-2 text-xs text-muted-foreground">
        <span className="font-medium">Retenciones:</span> se reportan en el mes en que se <span className="font-medium">paga</span> la
        factura, no en el que se emite. Una factura pagada en un mes posterior aparece como
        <Badge variant="outline" className="mx-1 text-[10px] border-blue-400 text-blue-600 dark:text-blue-400">Solo retención</Badge>
        en el 606 de ese mes: sale otra vez con todos sus montos, como pide la DGII, pero en los totales de arriba solo cuenta lo
        retenido. Las de un comprobante de compra van en el mes en que se emite, aunque se pague después.
      </p>
      <p className="mt-2 text-xs text-muted-foreground">
        <span className="font-medium">Notas de crédito de tus comprobantes de compra (E34):</span> la DGII no las recibe en el 606. Si la
        nota fue por una parte, el comprobante sale con el monto que quedó; si fue por todo, no sale ninguno de los dos. Cuando la nota
        es de un mes posterior, cambia el 606 del mes del comprobante: bájalo otra vez y envíalo de nuevo.
      </p>
      <p className="mt-2 text-xs text-muted-foreground">
        <span className="font-medium">Vehículos y motores:</span> si le retuviste ISR a la persona, el monto sale en Monto Servicios,
        aunque sea un bien, porque la DGII solo acepta esa retención en esa columna.
      </p>
    </div>
  );
}
