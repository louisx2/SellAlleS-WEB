'use client';

import * as React from 'react';
import Link from 'next/link';
import type { DateRange } from 'react-day-picker';
import { format } from 'date-fns';
import { BedDouble, Loader2 } from 'lucide-react';
import { PageHeader } from '@/components/page-header';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { ExportButton } from '@/components/reports/export-button';
import { FiltroPeriodo, rangoMesActual, useFiltroSucursal } from '@/components/reports/filtro-periodo';
import { useAuth } from '@/context/auth-provider';
import { useBranches } from '@/context/branch-provider';
import { usePermission } from '@/hooks/use-permission';
import {
  estadiasPorRevisar, notasDeCierres, renglonDeBitacora, resumenAnulaciones, rutaDeEstadia, valorAnulado,
  type FilaDeAnulacion,
} from '@/lib/hotel';
import { supabase } from '@/lib/supabase/client';
import { rowToHotelLog } from '@/lib/supabase/mappers';
import { fetchAllByIds, fetchAllRows } from '@/lib/supabase/paginate';
import { formatCurrency } from '@/lib/utils';
import type { HotelLogEntry } from '@/lib/types';

// Lo que se le quitó a una cuenta de Hotel: lo que baja la cuenta, lo anulado, lo cerrado sin
// pagar y las salidas tarde que no se cobraron. Los embeds nombran su llave foránea para que
// una tabla nueva no los vuelva ambiguos (la respuesta sería 300 y el reporte saldría vacío).
const SELECT = '*, profiles!hotel_log_user_id_fkey(name), branches!hotel_log_branch_id_fkey(name), '
  + 'hotel_stays!hotel_log_stay_id_fkey(number, status, unpaid_amount, guest_name, hotel_rooms!hotel_stays_room_id_fkey(name))';

type Fila = HotelLogEntry & {
  branchId: string;
  branchName: string;
  roomName: string;
  stayNumber: number;
  guestName?: string;
  stayStatus: string;
  unpaidNow: number | null;
  /** Cuándo se anularon las ventas de la estadía (solo se buscan para las cerradas sin pagar). */
  ventasAnuladas: Date[];
};

const aFila = (r: any, anuladas: Map<string, Date[]>): Fila => ({
  ...rowToHotelLog(r),
  branchId: r.branch_id,
  branchName: r.branches?.name ?? '',
  roomName: r.hotel_stays?.hotel_rooms?.name ?? '',
  stayNumber: Number(r.hotel_stays?.number ?? 0),
  guestName: r.hotel_stays?.guest_name || undefined,
  stayStatus: r.hotel_stays?.status ?? '',
  unpaidNow: r.hotel_stays?.unpaid_amount != null ? Number(r.hotel_stays.unpaid_amount) : null,
  ventasAnuladas: anuladas.get(r.stay_id) ?? [],
});

const aResumen = (f: Fila): FilaDeAnulacion & { id: string } => ({
  id: f.id, action: f.action, isReduction: f.isReduction, before: f.amountBefore, after: f.amountAfter,
  stayId: f.stayId, stayStatus: f.stayStatus, unpaidNow: f.unpaidNow, at: f.createdAt, voidedSales: f.ventasAnuladas,
});

const fecha = (d: Date) => format(d, 'dd/MM/yyyy h:mm a');
// Una salida tarde no baja nada: no hay antes ni después que mostrar.
const sinMonto = (f: Fila) => f.action === 'late_no_charge';
const quien = (f: Fila) => f.userName || 'Usuario eliminado';

export default function HotelAnulacionesReportPage() {
  const puedeVer = usePermission('hotel', 'view');
  const puedeVerVentas = usePermission('sales', 'view');
  const { appUser } = useAuth();
  const { branches } = useBranches();
  const [rango, setRango] = React.useState<DateRange | undefined>(rangoMesActual);
  const { branchId, setBranchId, esAdmin } = useFiltroSucursal();
  const [filas, setFilas] = React.useState<Fila[]>([]);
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
    // Al cambiar el período o la sucursal no se queda nada de lo anterior a la vista.
    setFilas([]);
    if (!puedeVer || !desdeIso || !hastaIso || !branchId) {
      setError(null); setLoading(false); return;
    }
    let cancelado = false;
    setLoading(true);
    setError(null);
    (async () => {
      const rows = await fetchAllRows<any>((ini, fin) => {
        let q = supabase
          .from('hotel_log')
          .select(SELECT)
          // Lo que bajó la cuenta, o lo anulado, cerrado sin pagar y salido tarde. Nunca lo que solo sube o cambia datos.
          .or('is_reduction.eq.true,action.in.(void_stay,closed_unpaid,late_no_charge)')
          .not('action', 'in', '(edit_guest,add_nights,add_hours)')
          .gte('created_at', desdeIso)
          .lte('created_at', hastaIso)
          .order('created_at', { ascending: false })
          .order('id', { ascending: true })
          .range(ini, fin);
        if (branchId !== 'all') q = q.eq('branch_id', branchId);
        return q as any;
      });
      // Las ventas anuladas de las estadías cerradas sin pagar: si una se anuló después del cierre,
      // `unpaid_amount` puede decir que ya se cobró cuando la cuenta volvió a deber. Si esta
      // lectura falla, falla todo el reporte.
      const anuladas = new Map<string, Date[]>();
      const cerradas = [...new Set(rows.filter((r) => r.action === 'closed_unpaid').map((r) => r.stay_id as string))];
      if (puedeVerVentas && cerradas.length) {
        const ventas = await fetchAllByIds<{ hotel_stay_id: string; cancelled_at: string }>(cerradas, (lote, ini, fin) =>
          supabase.from('sales').select('id, hotel_stay_id, cancelled_at')
            .in('hotel_stay_id', lote).not('cancelled_at', 'is', null).order('id').range(ini, fin) as any);
        for (const v of ventas) anuladas.set(v.hotel_stay_id, [...(anuladas.get(v.hotel_stay_id) ?? []), new Date(v.cancelled_at)]);
      }
      return rows.map((r) => aFila(r, anuladas));
    })()
      .then((f) => { if (!cancelado) setFilas(f); })
      .catch(() => {
        if (cancelado) return;
        setFilas([]);
        setError('No se pudo cargar el reporte. Cambia el período o vuelve a intentarlo en un momento.');
      })
      .finally(() => { if (!cancelado) setLoading(false); });
    return () => { cancelado = true; };
  }, [puedeVer, puedeVerVentas, desdeIso, hastaIso, branchId]);

  const listo = !loading && !error;
  const resumen = React.useMemo(() => resumenAnulaciones(filas.map(aResumen)), [filas]);
  const valorDeLoAnulado = React.useMemo(() => valorAnulado(filas.map(aResumen)), [filas]);
  const notas = React.useMemo(() => notasDeCierres(filas.map(aResumen), formatCurrency), [filas]);
  const porRevisar = React.useMemo(() => estadiasPorRevisar(filas.map(aResumen), formatCurrency), [filas]);
  const hayCierres = filas.some((f) => f.action === 'closed_unpaid');
  const enPalabras = (f: Fila) => renglonDeBitacora(f, formatCurrency, false);
  const queHizo = (f: Fila) => { const r = enPalabras(f); return [r.titulo, ...r.detalles].join('. '); };
  const habitacion = (f: Fila) => `${f.roomName || 'Habitación'} · Estadía ${f.stayNumber}`;
  // Los números de estadía y los nombres de habitación se repiten de una sucursal a otra.
  const conSucursal = branchId === 'all' && branches.length > 1;
  const sucursalActiva = appUser?.activeBranchId;
  const deOtraSucursal = (f: Fila) => !!sucursalActiva && f.branchId !== sucursalActiva;
  const cifra = (n: string | number) => (listo ? n : '—');

  // La habitación y su estadía; sin enlace si es de otra sucursal (ahí la pantalla solo avisa que no la encuentra).
  const enlace = (f: Fila) => deOtraSucursal(f) ? (
    <>
      <span className="break-words font-medium">{habitacion(f)}</span>
      <p className="text-xs text-muted-foreground">De otra sucursal: cámbiate a ella para ver la estadía.</p>
    </>
  ) : (
    <Link href={rutaDeEstadia(f.stayId)} className="break-words font-medium text-primary underline-offset-2 hover:underline">{habitacion(f)}</Link>
  );

  if (!puedeVer) {
    return (
      <div className="space-y-6">
        <PageHeader title="Anulaciones de Hotel" />
        <Card><CardContent className="py-10 text-center text-sm text-muted-foreground">
          Este reporte lleva datos de las estadías y de lo que se cobró en ellas. Para verlo necesitas el permiso de ver Hotel. Pídeselo a quien administra tu empresa.
        </CardContent></Card>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <PageHeader title="Anulaciones de Hotel">
        <div className="flex flex-wrap items-center gap-2">
          <FiltroPeriodo rango={rango} onRango={setRango} branchId={branchId} onBranch={setBranchId} esAdmin={esAdmin} />
          <ExportButton
            filename="anulaciones-de-hotel"
            rows={listo ? filas : []}
            columns={[
              { header: 'Fecha', value: (f) => fecha(f.createdAt) },
              { header: 'Sucursal', value: (f) => f.branchName },
              { header: 'Habitación', value: (f) => f.roomName },
              { header: 'Estadía', value: (f) => f.stayNumber },
              { header: 'Huésped', value: (f) => f.guestName ?? '' },
              { header: 'Qué pasó', value: queHizo },
              { header: 'Antes (sin ITBIS)', value: (f) => (sinMonto(f) ? '' : f.amountBefore) },
              { header: 'Después (sin ITBIS)', value: (f) => (sinMonto(f) ? '' : f.amountAfter) },
              { header: 'Motivo', value: (f) => f.reason ?? '' },
              { header: 'Quién', value: quien },
              { header: 'Nota', value: (f) => notas.get(f.id) ?? '' },
            ]}
          />
        </div>
      </PageHeader>

      {error && (
        <Card><CardContent role="alert" className="py-6 text-center text-sm text-destructive">{error}</CardContent></Card>
      )}

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Card>
          <CardHeader className="pb-2"><CardDescription>Estadías anuladas</CardDescription></CardHeader>
          <CardContent>
            <div className="text-2xl font-bold">{cifra(resumen.anuladas)}</div>
            {listo && resumen.anuladas > 0 && <p className="mt-1 text-xs text-muted-foreground">Valían {formatCurrency(valorDeLoAnulado)} en total.</p>}
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="pb-2"><CardDescription>Cuentas rebajadas</CardDescription></CardHeader>
          <CardContent>
            <div className="text-2xl font-bold text-amber-700 dark:text-amber-400">{cifra(formatCurrency(resumen.rebajado))}</div>
            <p className="mt-1 text-xs text-muted-foreground">Todo lo que bajó una cuenta: noches, cargos, tiempo extra, precio o tarifa.</p>
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="pb-2"><CardDescription>Sin pagar, hoy</CardDescription></CardHeader>
          <CardContent>
            <div className="text-2xl font-bold text-red-700 dark:text-red-400">{cifra(formatCurrency(resumen.sinPagar))}</div>
            <p className="mt-1 text-xs text-muted-foreground">Lo que sigue sin cobrarse de lo cerrado sin pagar en este período, una vez por estadía.</p>
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="pb-2"><CardDescription>Salidas tarde sin cobrar</CardDescription></CardHeader>
          <CardContent><div className="text-2xl font-bold">{cifra(resumen.tardeSinCobrar)}</div></CardContent>
        </Card>
      </div>

      {listo && porRevisar.size > 0 && (
        <p className="text-sm font-medium text-amber-700 dark:text-amber-400">
          {porRevisar.size === 1 ? 'Una estadía tiene' : `${porRevisar.size} estadías tienen`} una venta anulada después de darla por cobrada: la cifra de arriba puede quedarse corta. Mira la nota de sus renglones.
        </p>
      )}
      {listo && hayCierres && !puedeVerVentas && (
        <p className="text-sm text-muted-foreground">
          Tu rol no ve las ventas: no se puede comprobar si se anuló alguna venta de las estadías cerradas sin pagar.
        </p>
      )}

      {!error && (
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2"><BedDouble className="h-5 w-5" /><span>Lo que se quitó de las cuentas</span></CardTitle>
            <CardDescription>
              Los montos van sin ITBIS. Cada renglón es lo que pasó ese día. Una venta de Hotel anulada o devuelta no sale aquí: búscala en Movimientos.
            </CardDescription>
          </CardHeader>
          <CardContent>
            {loading ? (
              <div className="flex items-center justify-center py-10"><Loader2 className="h-6 w-6 animate-spin" /></div>
            ) : filas.length === 0 ? (
              <p className="py-10 text-center text-sm text-muted-foreground">No hubo anulaciones de Hotel en este período.</p>
            ) : (
              <>
                {/* En el teléfono, una tarjeta por renglón: la tabla dejaría el «qué pasó» fuera de la pantalla. */}
                <ul className="divide-y md:hidden">
                  {filas.map((f) => {
                    const { titulo, detalles } = enPalabras(f);
                    const nota = notas.get(f.id);
                    return (
                      <li key={f.id} className="space-y-1 py-3 text-sm">
                        <div className="flex flex-wrap items-baseline justify-between gap-x-3">
                          <span>{enlace(f)}</span>
                          <span className="text-xs text-muted-foreground">{fecha(f.createdAt)}</span>
                        </div>
                        {conSucursal && f.branchName && <p className="break-words text-xs text-muted-foreground">{f.branchName}</p>}
                        {f.guestName && <p className="break-words text-xs text-muted-foreground">{f.guestName}</p>}
                        <p className="break-words font-medium">{titulo}</p>
                        {detalles.map((d) => <p key={d} className="break-words text-xs text-muted-foreground">{d}</p>)}
                        {!sinMonto(f) && <p>{formatCurrency(f.amountBefore)} → {formatCurrency(f.amountAfter)}</p>}
                        {nota && <p className="break-words text-xs font-medium text-amber-700 dark:text-amber-400">{nota}</p>}
                        {f.reason && <p className="break-words"><span className="text-muted-foreground">Motivo:</span> {f.reason}</p>}
                        <p className="break-words text-xs text-muted-foreground">Por {quien(f)}</p>
                      </li>
                    );
                  })}
                </ul>
                <div className="hidden overflow-x-auto md:block">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Fecha</TableHead>
                        <TableHead>Habitación</TableHead>
                        <TableHead>Qué pasó</TableHead>
                        <TableHead className="text-right">Antes</TableHead>
                        <TableHead className="text-right">Después</TableHead>
                        <TableHead>Motivo</TableHead>
                        <TableHead>Quién</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {filas.map((f) => {
                        const { titulo, detalles } = enPalabras(f);
                        const nota = notas.get(f.id);
                        return (
                          <TableRow key={f.id}>
                            <TableCell className="whitespace-nowrap">{fecha(f.createdAt)}</TableCell>
                            <TableCell className="min-w-[8rem]">
                              {enlace(f)}
                              {conSucursal && f.branchName && <p className="break-words text-xs text-muted-foreground">{f.branchName}</p>}
                              {f.guestName && <p className="break-words text-xs text-muted-foreground">{f.guestName}</p>}
                            </TableCell>
                            <TableCell className="min-w-[12rem]">
                              <p className="break-words font-medium">{titulo}</p>
                              {detalles.map((d) => <p key={d} className="break-words text-xs text-muted-foreground">{d}</p>)}
                              {nota && <p className="mt-1 break-words text-xs font-medium text-amber-700 dark:text-amber-400">{nota}</p>}
                            </TableCell>
                            <TableCell className="whitespace-nowrap text-right">{sinMonto(f) ? '—' : formatCurrency(f.amountBefore)}</TableCell>
                            <TableCell className="whitespace-nowrap text-right">{sinMonto(f) ? '—' : formatCurrency(f.amountAfter)}</TableCell>
                            <TableCell className="min-w-[10rem] break-words">{f.reason || '—'}</TableCell>
                            <TableCell className="break-words">{quien(f)}</TableCell>
                          </TableRow>
                        );
                      })}
                    </TableBody>
                  </Table>
                </div>
              </>
            )}
          </CardContent>
        </Card>
      )}
    </div>
  );
}
