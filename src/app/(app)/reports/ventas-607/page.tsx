'use client';

import { useEffect, useMemo, useState } from 'react';
import { format } from 'date-fns';
import { PageHeader } from '@/components/page-header';
import { useSales } from '@/context/sales-provider';
import { useCompanyProfile } from '@/context/company-profile-provider';
import { useBranches } from '@/context/branch-provider';
import { useAuth } from '@/context/auth-provider';
import { supabase } from '@/lib/supabase/client';
import { fetchAllRows } from '@/lib/supabase/paginate';
import { rowToCreditNote } from '@/lib/supabase/mappers';
import { useVentasPeriodo } from '@/hooks/use-ventas-periodo';
import { rangoDelMes } from '@/lib/periodo';
import type { CreditNote } from '@/lib/types';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
} from '@/components/ui/table';
import { formatCurrency } from '@/lib/utils';
import { ExportButton } from '@/components/reports/export-button';
import {
  DGII_607_HEADERS, classify607, build607Txt, dgii607FileName, download607Txt,
  type Dgii607Row,
} from '@/lib/dgii-607';
import { FileDown, FileWarning, Hash, Info, Receipt, TrendingUp, ShieldAlert } from 'lucide-react';

// Período por defecto: el mes anterior (el 607 se remite el mes siguiente).
const defaultPeriod = () => {
  const d = new Date();
  d.setDate(1);
  d.setMonth(d.getMonth() - 1);
  return d.toISOString().slice(0, 7); // yyyy-mm
};

export default function Ventas607Page() {
  const { sales } = useSales();
  const { profile } = useCompanyProfile();
  const { branches } = useBranches();
  const { appUser } = useAuth();
  const [period, setPeriod] = useState(defaultPeriod());
  const [creditNotes, setCreditNotes] = useState<CreditNote[]>([]);
  const [errorNotas, setErrorNotas] = useState<string | null>(null);

  // Las notas de crédito (B04) del período también van al 607. Se filtran por
  // la sucursal activa igual que las ventas del mismo reporte; las de branch_id
  // nulo entran siempre, que en un reporte fiscal es peor perder un documento
  // que ver uno de más. Por páginas, como las ventas.
  const activeBranchId = appUser?.activeBranchId;
  useEffect(() => {
    if (!activeBranchId) return;
    let cancelled = false;
    fetchAllRows((desde, hasta) => supabase
      .from('credit_notes')
      .select('*, customers(name, rnc), sales(propina_legal)')
      .or(`branch_id.eq.${activeBranchId},branch_id.is.null`)
      .order('created_at', { ascending: false })
      .order('id')
      .range(desde, hasta))
      .then((filas) => { if (!cancelled) { setCreditNotes(filas.map(rowToCreditNote)); setErrorNotas(null); } })
      .catch((e: any) => { if (!cancelled) { setCreditNotes([]); setErrorNotas(e?.message ?? 'No se pudieron cargar las notas de crédito.'); } });
    return () => { cancelled = true; };
  }, [activeBranchId, sales]);

  // Las ventas del mes se piden a la base: las del provider son solo las 1,000
  // más recientes y un mes viejo salía incompleto. `sales` las refresca cuando
  // alguien vende o anula.
  const rangoMes = useMemo(() => rangoDelMes(period), [period]);
  const { ventas, loading: cargandoVentas, error: errorVentas } = useVentasPeriodo({
    rango: rangoMes, branchId: activeBranchId ?? '', conItems: false, refrescarCon: sales,
  });
  // Un 607 a medias es peor que ninguno: sin todo cargado no se exporta.
  const incompleto = cargandoVentas || !!errorVentas || !!errorNotas;

  // Mes local del documento (createdAt es Date): evita que un documento de fin
  // de mes salte de período por el desfase UTC (RD es UTC-4).
  const periodSales = useMemo(
    () => ventas.filter((s) => format(s.createdAt, 'yyyy-MM') === period),
    [ventas, period]
  );
  const periodNotes = useMemo(
    () => creditNotes.filter((n) => format(n.createdAt, 'yyyy-MM') === period),
    [creditNotes, period]
  );
  const { rows, excluded, consumo, electronicos, neto } = useMemo(
    () => classify607(periodSales, periodNotes),
    [periodSales, periodNotes]
  );
  const notasEnArchivo = rows.filter((r) => r.kind === 'credit_note').length;
  const totalElectronicos = electronicos.ventas + electronicos.notas;

  // En el orden en que los pide el «Resumen General de Facturas de Consumo» de la Oficina Virtual.
  const resumenConsumo: { etiqueta: string; valor: string }[] = [
    { etiqueta: 'Cantidad de NCF emitidos', valor: String(consumo.cantidad) },
    { etiqueta: 'Total monto facturado (sin ITBIS)', valor: formatCurrency(consumo.facturado) },
    { etiqueta: 'Total ITBIS facturado', valor: formatCurrency(consumo.itbis) },
    { etiqueta: 'Total propina legal', valor: formatCurrency(consumo.propina) },
    { etiqueta: 'Efectivo', valor: formatCurrency(consumo.efectivo) },
    { etiqueta: 'Cheque, transferencia o depósito', valor: formatCurrency(consumo.transferencia) },
    { etiqueta: 'Tarjeta de débito o crédito', valor: formatCurrency(consumo.tarjeta) },
    { etiqueta: 'Venta a crédito', valor: formatCurrency(consumo.credito) },
    { etiqueta: 'Permuta', valor: formatCurrency(consumo.permuta) },
  ];

  const activeBranch = branches.find((b) => b.id === appUser?.activeBranchId);
  const activeRnc = activeBranch?.rnc || profile.rnc || '';
  const companyRnc = activeRnc.replace(/\D/g, '');

  if (!profile.isFormalized) {
    return (
      <div>
        <PageHeader title="Ventas (Formato 607)" />
        <div className="flex flex-col items-center justify-center py-24 text-center gap-3">
          <ShieldAlert className="h-10 w-10 text-muted-foreground" />
          <h2 className="text-lg font-semibold">Solo para empresas formalizadas</h2>
          <p className="text-sm text-muted-foreground max-w-md">
            El Formato 607 es la remisión mensual de ventas de bienes y servicios a la DGII.
            Cuando tu empresa esté formalizada (RNC y comprobantes fiscales), podrás generarlo aquí
            a partir de las ventas con NCF.
          </p>
        </div>
      </div>
    );
  }

  const handleDownloadTxt = () => {
    const content = build607Txt(companyRnc, period, rows);
    download607Txt(dgii607FileName(companyRnc, period), content);
  };

  const csvColumns = [
    { header: 'Cliente', value: (r: Dgii607Row) => r.customerName ?? '' },
    { header: 'Documento', value: (r: Dgii607Row) => (r.kind === 'credit_note' ? 'Nota de Crédito' : 'Venta') },
    ...DGII_607_HEADERS.map((h, i) => ({ header: h, value: (r: Dgii607Row) => r.fields[i] })),
  ];

  return (
    <div>
      <PageHeader title="Ventas (Formato 607)">
        <div className="flex items-center gap-2">
          <ExportButton filename={`ventas_607_${period.replace('-', '')}`} rows={incompleto ? [] : rows} columns={csvColumns} />
          <Button onClick={handleDownloadTxt} disabled={incompleto || rows.length === 0 || !companyRnc}>
            <FileDown className="mr-2 h-4 w-4" />
            TXT DGII
          </Button>
        </div>
      </PageHeader>

      <div className="mb-6 flex flex-wrap items-end gap-4">
        <div className="space-y-2">
          <Label htmlFor="periodo-607">Período (mes)</Label>
          <Input
            id="periodo-607"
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
        {cargandoVentas && <p className="text-sm text-muted-foreground">Cargando las ventas del período…</p>}
        {(errorVentas || errorNotas) && (
          <p className="text-sm text-destructive">
            No se pudo cargar todo el período ({errorVentas ?? errorNotas}). Recarga la página antes de exportar.
          </p>
        )}
      </div>

      <div className="grid gap-4 sm:grid-cols-3 mb-6">
        <Card>
          <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
            <CardTitle className="text-sm font-medium">Líneas del archivo</CardTitle>
            <Hash className="h-4 w-4 text-muted-foreground" />
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold">{rows.length}</div>
            <p className="text-xs text-muted-foreground">
              Comprobantes del período {period}
              {notasEnArchivo > 0 ? ` (incluye ${notasEnArchivo} nota${notasEnArchivo === 1 ? '' : 's'} de crédito)` : ''}
            </p>
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
            <CardTitle className="text-sm font-medium">Monto Facturado (neto)</CardTitle>
            <TrendingUp className="h-4 w-4 text-muted-foreground" />
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold">{formatCurrency(neto.facturado)}</div>
            <p className="text-xs text-muted-foreground">Archivo y resumen de consumo, sin ITBIS, menos notas de crédito</p>
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
            <CardTitle className="text-sm font-medium">ITBIS Facturado (neto)</CardTitle>
            <Receipt className="h-4 w-4 text-muted-foreground" />
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold">{formatCurrency(neto.itbis)}</div>
            <p className="text-xs text-muted-foreground">Archivo y resumen de consumo, menos notas de crédito</p>
          </CardContent>
        </Card>
      </div>

      {totalElectronicos > 0 && (
        <div className="mb-6 flex gap-2 rounded-md border bg-muted/50 p-4 text-sm">
          <Info className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" />
          <p>
            <span className="font-medium">
              {totalElectronicos} comprobante{totalElectronicos === 1 ? '' : 's'} electrónico{totalElectronicos === 1 ? '' : 's'} del
              período no va{totalElectronicos === 1 ? '' : 'n'} en el 607.
            </span>{' '}
            <span className="text-muted-foreground">
              La DGII recibe las facturas y notas electrónicas al emitirlas, y rechaza el archivo si trae una. Si todo lo que
              facturaste en el mes fue electrónico, no tienes que enviar el 607 ni el 608.
            </span>
          </p>
        </div>
      )}

      {consumo.cantidad > 0 && (
        <Card className="mb-6">
          <CardHeader className="pb-2">
            <CardTitle className="text-base">Resumen de facturas de consumo (B02)</CardTitle>
            <p className="text-sm text-muted-foreground">
              Las de menos de RD$250,000 sin ITBIS no van en el archivo. Al enviar el 607 en la Oficina Virtual, copia estos
              totales en «Resumen General de Facturas de Consumo»; lo que no está aquí va en cero.
            </p>
          </CardHeader>
          <CardContent>
            <dl className="grid gap-x-8 gap-y-2 text-sm sm:grid-cols-2 lg:grid-cols-3">
              {resumenConsumo.map(({ etiqueta, valor }) => (
                <div key={etiqueta} className="flex items-baseline justify-between gap-4 border-b pb-1">
                  <dt className="text-muted-foreground">{etiqueta}</dt>
                  <dd className="font-medium tabular-nums">{valor}</dd>
                </div>
              ))}
            </dl>
            <p className="mt-3 text-xs text-muted-foreground">
              Aquí están todas las de consumo del mes, también las de RD$250,000 o más, que además van una por una en el
              archivo. Las notas de crédito no se restan: van en el archivo. Si el archivo no lleva ninguna línea, no hay que
              adjuntarlo: marca la opción «Marcar sólo si remitirá Factura(s) de Consumo menores de RD$250,000.00».
            </p>
          </CardContent>
        </Card>
      )}

      {excluded.length > 0 && (
        <div className="mb-6 rounded-md border border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/30 p-4">
          <div className="flex items-center gap-2 font-medium text-amber-800 dark:text-amber-300 mb-2">
            <FileWarning className="h-4 w-4" />
            {excluded.length} documento{excluded.length === 1 ? '' : 's'} del período excluido{excluded.length === 1 ? '' : 's'} del 607
          </div>
          <ul className="space-y-1 text-sm text-amber-800/90 dark:text-amber-300/90">
            {excluded.map((e) => (
              <li key={`${e.kind}-${e.id}`}>
                {e.kind === 'credit_note' ? 'NC · ' : ''}
                {e.customerName ?? 'Consumidor final'} · {formatCurrency(e.total)} · {format(e.date, 'dd/MM/yyyy')} — {e.reason}
              </li>
            ))}
          </ul>
        </div>
      )}

      <div className="rounded-md border bg-card overflow-x-auto">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead className="whitespace-nowrap">Cliente</TableHead>
              {DGII_607_HEADERS.map((h) => (
                <TableHead key={h} className="whitespace-nowrap">{h}</TableHead>
              ))}
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.length ? (
              rows.map((r) => (
                <TableRow key={`${r.kind}-${r.id}`}>
                  <TableCell className="whitespace-nowrap font-medium">
                    {r.kind === 'credit_note' && (
                      <Badge variant="destructive" className="mr-2 text-[10px]">NC</Badge>
                    )}
                    {r.customerName ?? '—'}
                  </TableCell>
                  {r.fields.map((f, i) => (
                    <TableCell key={i} className="whitespace-nowrap">{f || '—'}</TableCell>
                  ))}
                </TableRow>
              ))
            ) : (
              <TableRow>
                <TableCell colSpan={DGII_607_HEADERS.length + 1} className="h-24 text-center">
                  No hay comprobantes que vayan en el archivo en este período.
                </TableCell>
              </TableRow>
            )}
          </TableBody>
        </Table>
      </div>

      <p className="mt-4 text-xs text-muted-foreground">
        Valida el archivo TXT con la herramienta de pre-validación de la DGII antes de remitirlo por Oficina Virtual.
        En el archivo van los comprobantes con valor fiscal (B01, B14 y B15), las facturas de consumo (B02) de RD$250,000 o
        más sin ITBIS y las notas de crédito (B04); todos con el RNC o la cédula del cliente, menos las notas de facturas de
        consumo pequeñas. Las ventas anuladas se reportan junto a su nota de crédito. Si en el mes no hubo ninguna venta con
        NCF, el 607 se envía en la Oficina Virtual como informativo, sin archivo.
      </p>
    </div>
  );
}
