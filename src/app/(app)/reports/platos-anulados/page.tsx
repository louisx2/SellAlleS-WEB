'use client';

import * as React from 'react';
import type { DateRange } from 'react-day-picker';
import { format } from 'date-fns';
import { Ban, Loader2 } from 'lucide-react';
import { PageHeader } from '@/components/page-header';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Table, TableBody, TableCell, TableFooter, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { ExportButton } from '@/components/reports/export-button';
import { FiltroPeriodo, rangoMesActual, useFiltroSucursal } from '@/components/reports/filtro-periodo';
import { supabase } from '@/lib/supabase/client';
import { fetchAllByIds, fetchAllRows } from '@/lib/supabase/paginate';
import { formatCurrency } from '@/lib/utils';

// Lo que exige el diseño: un plato anulado después de enviarlo a cocina queda a
// la vista de alguien. Los platos que nunca salieron se borran (no se cocinaron).
type FilaPlato = {
  id: string;
  name: string;
  quantity: number;
  unit_price: number;
  cancelled_at: string;
  cancel_reason: string | null;
  // cancelled_by es la única FK de los platos a profiles; aun así el embed va
  // con el nombre de la FK para que una tabla nueva no lo vuelva ambiguo.
  profiles: { name: string | null } | null;
  restaurant_orders: { number: number; business_date: string; status: string } | null;
};

type FilaPedido = {
  id: string;
  number: number;
  business_date: string;
  customer_name: string | null;
  cancelled_at: string;
  cancelled_by: string | null;
  cancel_reason: string | null;
};

const fecha = (iso: string) => format(new Date(iso), 'dd/MM/yyyy h:mm a');

export default function PlatosAnuladosReportPage() {
  const [rango, setRango] = React.useState<DateRange | undefined>(rangoMesActual);
  const { branchId, setBranchId, esAdmin } = useFiltroSucursal();
  const [platos, setPlatos] = React.useState<FilaPlato[]>([]);
  const [pedidos, setPedidos] = React.useState<FilaPedido[]>([]);
  const [nombres, setNombres] = React.useState<Map<string, string>>(new Map());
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
    if (!desdeIso || !hastaIso || !branchId) {
      setPlatos([]); setPedidos([]); setNombres(new Map()); setError(null); setLoading(false); return;
    }
    let cancelado = false;
    setLoading(true);
    setError(null);
    (async () => {
      const [filasPlatos, filasPedidos] = await Promise.all([
        fetchAllRows<FilaPlato>((ini, fin) => {
          let q = supabase
            .from('restaurant_order_items')
            .select('id, name, quantity, unit_price, cancelled_at, cancel_reason, '
              + 'profiles!restaurant_order_items_cancelled_by_fkey(name), '
              + 'restaurant_orders!restaurant_order_items_order_id_fkey(number, business_date, status)')
            .eq('status', 'void')
            .gte('cancelled_at', desdeIso)
            .lte('cancelled_at', hastaIso)
            .order('cancelled_at', { ascending: false })
            .order('id', { ascending: true })
            .range(ini, fin);
          if (branchId !== 'all') q = q.eq('branch_id', branchId);
          return q as any;
        }),
        fetchAllRows<FilaPedido>((ini, fin) => {
          let q = supabase
            .from('restaurant_orders')
            .select('id, number, business_date, customer_name, cancelled_at, cancelled_by, cancel_reason')
            .eq('status', 'cancelled')
            .is('merged_into', null)
            .gte('cancelled_at', desdeIso)
            .lte('cancelled_at', hastaIso)
            .order('cancelled_at', { ascending: false })
            .order('id', { ascending: true })
            .range(ini, fin);
          if (branchId !== 'all') q = q.eq('branch_id', branchId);
          return q as any;
        }),
      ]);
      // restaurant_orders.cancelled_by no tiene FK (opened_by ya apunta a
      // profiles y una segunda volvería ambiguo el embed): el nombre se busca aparte.
      const ids = [...new Set(filasPedidos.map((p) => p.cancelled_by).filter((x): x is string => !!x))];
      const perfiles = await fetchAllByIds<{ id: string; name: string | null }>(ids, (lote, ini, fin) =>
        supabase.from('profiles').select('id, name').in('id', lote).order('id').range(ini, fin) as any);
      return { filasPlatos, filasPedidos, perfiles };
    })()
      .then(({ filasPlatos, filasPedidos, perfiles }) => {
        if (cancelado) return;
        setPlatos(filasPlatos);
        setPedidos(filasPedidos);
        setNombres(new Map(perfiles.map((p) => [p.id, p.name ?? ''])));
      })
      .catch((e: any) => {
        if (cancelado) return;
        setPlatos([]); setPedidos([]);
        setError(e?.message ?? 'No se pudo cargar el reporte.');
      })
      .finally(() => { if (!cancelado) setLoading(false); });
    return () => { cancelado = true; };
  }, [desdeIso, hastaIso, branchId]);

  const totalPlatos = platos.reduce((s, p) => s + Number(p.quantity) * Number(p.unit_price), 0);
  const quienCancelo = (p: FilaPedido) => (p.cancelled_by ? nombres.get(p.cancelled_by) || 'Usuario' : '—');

  return (
    <div className="space-y-6">
      <PageHeader title="Platos anulados">
        <div className="flex flex-wrap items-center gap-2">
          <FiltroPeriodo rango={rango} onRango={setRango} branchId={branchId} onBranch={setBranchId} esAdmin={esAdmin} />
          <ExportButton
            filename="platos-anulados"
            rows={platos}
            columns={[
              { header: 'Fecha', value: (p) => fecha(p.cancelled_at) },
              { header: 'Pedido', value: (p) => (p.restaurant_orders ? `#${p.restaurant_orders.number} del ${p.restaurant_orders.business_date}` : '') },
              { header: 'Plato', value: (p) => p.name },
              { header: 'Cantidad', value: (p) => Number(p.quantity) },
              { header: 'Precio', value: (p) => Number(p.unit_price) },
              { header: 'Importe', value: (p) => Number(p.quantity) * Number(p.unit_price) },
              { header: 'Motivo', value: (p) => p.cancel_reason ?? '' },
              { header: 'Anulado por', value: (p) => p.profiles?.name ?? '' },
            ]}
          />
        </div>
      </PageHeader>

      <div className="grid gap-4 sm:grid-cols-3">
        <Card>
          <CardHeader className="pb-2"><CardDescription>Platos anulados</CardDescription></CardHeader>
          <CardContent><div className="text-2xl font-bold">{platos.length}</div></CardContent>
        </Card>
        <Card>
          <CardHeader className="pb-2"><CardDescription>Valor de lo anulado</CardDescription></CardHeader>
          <CardContent><div className="text-2xl font-bold text-red-700">{formatCurrency(totalPlatos)}</div></CardContent>
        </Card>
        <Card>
          <CardHeader className="pb-2"><CardDescription>Pedidos cancelados</CardDescription></CardHeader>
          <CardContent><div className="text-2xl font-bold">{pedidos.length}</div></CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2"><Ban className="h-5 w-5" /><span>Platos anulados después de enviarlos a cocina</span></CardTitle>
          <CardDescription>
            Incluye los platos de los pedidos cancelados que ya se habían enviado. Lo que se quitó antes de enviarlo no aparece: no se llegó a cocinar.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {loading ? (
            <div className="flex items-center justify-center py-10"><Loader2 className="h-6 w-6 animate-spin" /></div>
          ) : error ? (
            <p className="py-10 text-center text-sm text-destructive">{error}</p>
          ) : platos.length === 0 ? (
            <p className="py-10 text-center text-sm text-muted-foreground">No hay platos anulados en este período.</p>
          ) : (
            <div className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Fecha</TableHead>
                    <TableHead>Pedido</TableHead>
                    <TableHead>Plato</TableHead>
                    <TableHead className="text-right">Importe</TableHead>
                    <TableHead>Motivo</TableHead>
                    <TableHead>Anulado por</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {platos.map((p) => (
                    <TableRow key={p.id}>
                      <TableCell className="whitespace-nowrap">{fecha(p.cancelled_at)}</TableCell>
                      <TableCell className="whitespace-nowrap">
                        {p.restaurant_orders ? `#${p.restaurant_orders.number}` : '—'}
                        {p.restaurant_orders?.status === 'cancelled' && <span className="ml-1 text-xs text-muted-foreground">(cancelado)</span>}
                      </TableCell>
                      <TableCell className="font-medium">{p.name}</TableCell>
                      <TableCell className="whitespace-nowrap text-right">
                        {Number(p.quantity)} × {formatCurrency(Number(p.unit_price))} = {formatCurrency(Number(p.quantity) * Number(p.unit_price))}
                      </TableCell>
                      <TableCell>{p.cancel_reason || '—'}</TableCell>
                      <TableCell>{p.profiles?.name || '—'}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
                <TableFooter>
                  <TableRow>
                    <TableCell colSpan={3} className="font-bold">Total</TableCell>
                    <TableCell className="text-right font-bold">{formatCurrency(totalPlatos)}</TableCell>
                    <TableCell colSpan={2} />
                  </TableRow>
                </TableFooter>
              </Table>
            </div>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Pedidos cancelados</CardTitle>
          <CardDescription>La cuenta completa cancelada, con su motivo (se exige si ya había algo en cocina).</CardDescription>
        </CardHeader>
        <CardContent>
          {loading ? (
            <div className="flex items-center justify-center py-10"><Loader2 className="h-6 w-6 animate-spin" /></div>
          ) : error ? null : pedidos.length === 0 ? (
            <p className="py-10 text-center text-sm text-muted-foreground">No hay pedidos cancelados en este período.</p>
          ) : (
            <div className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Fecha</TableHead>
                    <TableHead>Pedido</TableHead>
                    <TableHead>Cliente</TableHead>
                    <TableHead>Motivo</TableHead>
                    <TableHead>Cancelado por</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {pedidos.map((p) => (
                    <TableRow key={p.id}>
                      <TableCell className="whitespace-nowrap">{fecha(p.cancelled_at)}</TableCell>
                      <TableCell className="whitespace-nowrap">#{p.number} <span className="text-xs text-muted-foreground">del {p.business_date}</span></TableCell>
                      <TableCell>{p.customer_name || '—'}</TableCell>
                      <TableCell>{p.cancel_reason || '—'}</TableCell>
                      <TableCell>{quienCancelo(p)}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
