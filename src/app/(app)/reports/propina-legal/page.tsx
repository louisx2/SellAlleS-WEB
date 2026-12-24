'use client';

import * as React from 'react';
import type { DateRange } from 'react-day-picker';
import { HandCoins, Loader2 } from 'lucide-react';
import { PageHeader } from '@/components/page-header';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Table, TableBody, TableCell, TableFooter, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { ExportButton } from '@/components/reports/export-button';
import { FiltroPeriodo, rangoMesActual, useFiltroSucursal } from '@/components/reports/filtro-periodo';
import { usePedidosCobrados, usePropinaDeHabitaciones } from '@/hooks/use-pedidos-cobrados';
import { useModules } from '@/context/modules-provider';
import { formatCurrency } from '@/lib/utils';
import { repartoDePropina } from '@/lib/restaurante';

export default function PropinaLegalReportPage() {
  const [rango, setRango] = React.useState<DateRange | undefined>(rangoMesActual);
  const { branchId, setBranchId, esAdmin } = useFiltroSucursal();
  const { pedidos, nombreDe, loading, error } = usePedidosCobrados(rango, branchId);
  const { isModuleEnabled } = useModules();
  const conHabitaciones = isModuleEnabled('restaurant') && isModuleEnabled('hotel');
  const habitaciones = usePropinaDeHabitaciones(rango, branchId, conHabitaciones);
  // Con Hotel no se exporta a medias: ni mientras algo carga ni si una de las dos lecturas falló.
  const incompleto = conHabitaciones && (loading || habitaciones.loading || !!error || habitaciones.error);

  const filas = React.useMemo(
    () => repartoDePropina(pedidos.map((p) => ({
      staffId: p.staffId, propina: p.sale.propinaLegal, cancelled: p.sale.cancelled,
    }))).map((f) => ({ ...f, nombre: nombreDe(f.staffId) })),
    [pedidos, nombreDe],
  );

  const totales = filas.reduce(
    (t, f) => ({ pedidos: t.pedidos + f.pedidos, propina: t.propina + f.propina }),
    { pedidos: 0, propina: 0 },
  );

  return (
    <div className="space-y-6">
      <PageHeader title="Propina legal (10 %)">
        <div className="flex flex-wrap items-center gap-2">
          <FiltroPeriodo rango={rango} onRango={setRango} branchId={branchId} onBranch={setBranchId} esAdmin={esAdmin} />
          <ExportButton
            filename="propina_legal"
            // Con la línea de las habitaciones, como se ve en pantalla.
            rows={incompleto ? [] : habitaciones.monto > 0
              ? [...filas, { staffId: null, nombre: '10 % cobrado en habitaciones (Hotel)', pedidos: '', propina: habitaciones.monto }]
              : filas}
            columns={[
              { header: 'Camarero', value: (f) => f.nombre },
              { header: 'Pedidos', value: (f) => f.pedidos },
              { header: 'Propina legal', value: (f) => f.propina },
            ]}
          />
        </div>
      </PageHeader>

      <div className="grid gap-4 sm:grid-cols-2">
        <Card>
          <CardHeader className="pb-2"><CardDescription>Propina a repartir</CardDescription></CardHeader>
          <CardContent><div className="text-2xl font-bold text-emerald-600">{formatCurrency(totales.propina)}</div></CardContent>
        </Card>
        <Card>
          <CardHeader className="pb-2"><CardDescription>Pedidos con el 10 %</CardDescription></CardHeader>
          <CardContent><div className="text-2xl font-bold">{totales.pedidos}</div></CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2"><HandCoins className="h-5 w-5" /><span>Propina que dejaron los pedidos de cada camarero</span></CardTitle>
          <CardDescription>
            El 10 % de ley es del personal: no es ganancia del negocio ni paga comisión. Los pedidos anulados no cuentan.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {loading ? (
            <div className="flex items-center justify-center py-10"><Loader2 className="h-6 w-6 animate-spin" /></div>
          ) : error ? (
            <p className="py-10 text-center text-sm text-destructive">{error}</p>
          ) : filas.length === 0 ? (
            <p className="py-10 text-center text-sm text-muted-foreground">No hay pedidos con el 10 % en este período.</p>
          ) : (
            <div className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Camarero</TableHead>
                    <TableHead className="text-right">Pedidos</TableHead>
                    <TableHead className="text-right">Propina legal</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {filas.map((f) => (
                    <TableRow key={f.staffId ?? 'sin'}>
                      <TableCell className="font-medium">{f.nombre}</TableCell>
                      <TableCell className="text-right">{f.pedidos}</TableCell>
                      <TableCell className="text-right font-medium">{formatCurrency(f.propina)}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
                <TableFooter>
                  <TableRow>
                    <TableCell className="font-bold">Total</TableCell>
                    <TableCell className="text-right font-bold">{totales.pedidos}</TableCell>
                    <TableCell className="text-right font-bold">{formatCurrency(totales.propina)}</TableCell>
                  </TableRow>
                </TableFooter>
              </Table>
            </div>
          )}
          {habitaciones.monto > 0 && (
            <p className="mt-4 text-sm text-muted-foreground">
              Además, {formatCurrency(habitaciones.monto)} del 10 % cobrado en habitaciones (Hotel).
            </p>
          )}
          {habitaciones.error && (
            <p className="mt-4 text-sm text-destructive">No se pudo leer el 10 % cobrado en habitaciones (Hotel).</p>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
