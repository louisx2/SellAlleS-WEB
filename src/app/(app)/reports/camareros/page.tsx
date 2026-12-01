'use client';

import * as React from 'react';
import type { DateRange } from 'react-day-picker';
import { Loader2, Utensils } from 'lucide-react';
import { PageHeader } from '@/components/page-header';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Table, TableBody, TableCell, TableFooter, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { ExportButton } from '@/components/reports/export-button';
import { FiltroPeriodo, rangoMesActual, useFiltroSucursal } from '@/components/reports/filtro-periodo';
import { supabase } from '@/lib/supabase/client';
import { fetchAllRows } from '@/lib/supabase/paginate';
import { formatCurrency } from '@/lib/utils';
import { porCamarero, type PedidoCobrado } from '@/lib/restaurante';

type FilaPedido = {
  id: string;
  staff_id: string | null;
  commission_rate: number | null;
  restaurant_staff: { name: string } | null;
  sales: { total: number; itbis_amount: number; cancelled_at: string | null; created_at: string }[] | null;
};

const SIN_CAMARERO = 'Sin camarero';

export default function CamarerosReportPage() {
  const [rango, setRango] = React.useState<DateRange | undefined>(rangoMesActual);
  const { branchId, setBranchId, esAdmin } = useFiltroSucursal();
  const [pedidos, setPedidos] = React.useState<FilaPedido[]>([]);
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState<string | null>(null);

  const desde = rango?.from;
  const hasta = rango?.to ?? rango?.from;
  const desdeIso = React.useMemo(() => {
    if (!desde || isNaN(desde.getTime())) return null;
    const d = new Date(desde); d.setHours(0, 0, 0, 0); return d.toISOString();
  }, [desde]);
  const hastaIso = React.useMemo(() => {
    if (!hasta || isNaN(hasta.getTime())) return null;
    const d = new Date(hasta); d.setHours(23, 59, 59, 999); return d.toISOString();
  }, [hasta]);

  React.useEffect(() => {
    if (!desdeIso || !hastaIso || !branchId) { setPedidos([]); setError(null); setLoading(false); return; }
    let cancelado = false;
    setLoading(true);
    setError(null);
    fetchAllRows<FilaPedido>((ini, fin) => {
      let q = supabase
        .from('restaurant_orders')
        .select('id, staff_id, commission_rate, restaurant_staff(name), sales(total, itbis_amount, cancelled_at, created_at)')
        .eq('status', 'paid')
        .gte('paid_at', desdeIso)
        .lte('paid_at', hastaIso)
        .order('paid_at', { ascending: false })
        .order('id', { ascending: true })
        .range(ini, fin);
      if (branchId !== 'all') q = q.eq('branch_id', branchId);
      return q as any;
    })
      .then((filas) => { if (!cancelado) setPedidos(filas); })
      .catch((e: any) => { if (!cancelado) { setPedidos([]); setError(e?.message ?? 'No se pudo cargar el reporte.'); } })
      .finally(() => { if (!cancelado) setLoading(false); });
    return () => { cancelado = true; };
  }, [desdeIso, hastaIso, branchId]);

  const nombres = React.useMemo(() => {
    const m = new Map<string, string>();
    for (const p of pedidos) if (p.staff_id && p.restaurant_staff) m.set(p.staff_id, p.restaurant_staff.name);
    return m;
  }, [pedidos]);

  const filas = React.useMemo(() => {
    const entradas: PedidoCobrado[] = [];
    for (const p of pedidos) {
      const ventas = p.sales ?? [];
      if (!ventas.length) continue;
      // Un pedido puede tener varias ventas (una anulada y otra cobrada de nuevo): cuenta la viva.
      const viva = ventas.find((s) => !s.cancelled_at);
      const v = viva ?? ventas[0];
      entradas.push({
        staffId: p.staff_id,
        commissionRate: p.commission_rate,
        sale: { total: Number(v.total), itbisAmount: Number(v.itbis_amount), cancelled: !viva },
      });
    }
    return porCamarero(entradas).map((f) => ({
      ...f,
      nombre: f.staffId ? nombres.get(f.staffId) ?? 'Camarero' : SIN_CAMARERO,
    }));
  }, [pedidos, nombres]);

  const totales = filas.reduce(
    (t, f) => ({ pedidos: t.pedidos + f.pedidos, vendido: t.vendido + f.vendido, comision: t.comision + f.comision }),
    { pedidos: 0, vendido: 0, comision: 0 },
  );

  return (
    <div className="space-y-6">
      <PageHeader title="Camareros">
        <div className="flex flex-wrap items-center gap-2">
          <FiltroPeriodo rango={rango} onRango={setRango} branchId={branchId} onBranch={setBranchId} esAdmin={esAdmin} />
          <ExportButton
            filename="camareros"
            rows={filas}
            columns={[
              { header: 'Camarero', value: (f) => f.nombre },
              { header: 'Pedidos', value: (f) => f.pedidos },
              { header: 'Vendido sin ITBIS', value: (f) => f.vendido },
              { header: 'Comision', value: (f) => f.comision },
            ]}
          />
        </div>
      </PageHeader>

      <div className="grid gap-4 sm:grid-cols-3">
        <Card>
          <CardHeader className="pb-2"><CardDescription>Comisiones del período</CardDescription></CardHeader>
          <CardContent><div className="text-2xl font-bold text-emerald-600">{formatCurrency(totales.comision)}</div></CardContent>
        </Card>
        <Card>
          <CardHeader className="pb-2"><CardDescription>Vendido sin ITBIS</CardDescription></CardHeader>
          <CardContent><div className="text-2xl font-bold">{formatCurrency(totales.vendido)}</div></CardContent>
        </Card>
        <Card>
          <CardHeader className="pb-2"><CardDescription>Pedidos cobrados</CardDescription></CardHeader>
          <CardContent><div className="text-2xl font-bold">{totales.pedidos}</div></CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2"><Utensils className="h-5 w-5" /><span>Ventas y comisión de cada camarero</span></CardTitle>
          <CardDescription>
            La comisión es el % que tenía el camarero cuando se cobró el pedido (queda fijo desde entonces) sobre lo vendido sin ITBIS (incluye los artículos sueltos). Los pedidos anulados no cuentan.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {loading ? (
            <div className="flex items-center justify-center py-10"><Loader2 className="h-6 w-6 animate-spin" /></div>
          ) : error ? (
            <p className="py-10 text-center text-sm text-destructive">{error}</p>
          ) : filas.length === 0 ? (
            <p className="py-10 text-center text-sm text-muted-foreground">No hay pedidos cobrados en este período.</p>
          ) : (
            <div className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Camarero</TableHead>
                    <TableHead className="text-right">Pedidos</TableHead>
                    <TableHead className="text-right">Vendido sin ITBIS</TableHead>
                    <TableHead className="text-right">Comisión</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {filas.map((f) => (
                    <TableRow key={f.staffId ?? 'sin'}>
                      <TableCell className="font-medium">{f.nombre}</TableCell>
                      <TableCell className="text-right">{f.pedidos}</TableCell>
                      <TableCell className="text-right">{formatCurrency(f.vendido)}</TableCell>
                      <TableCell className="text-right font-medium">{formatCurrency(f.comision)}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
                <TableFooter>
                  <TableRow>
                    <TableCell className="font-bold">Total</TableCell>
                    <TableCell className="text-right font-bold">{totales.pedidos}</TableCell>
                    <TableCell className="text-right font-bold">{formatCurrency(totales.vendido)}</TableCell>
                    <TableCell className="text-right font-bold">{formatCurrency(totales.comision)}</TableCell>
                  </TableRow>
                </TableFooter>
              </Table>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
