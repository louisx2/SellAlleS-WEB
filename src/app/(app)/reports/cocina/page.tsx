'use client';

import * as React from 'react';
import type { DateRange } from 'react-day-picker';
import { ChefHat, Loader2 } from 'lucide-react';
import { PageHeader } from '@/components/page-header';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { ExportButton } from '@/components/reports/export-button';
import { FiltroPeriodo, rangoMesActual, useFiltroSucursal } from '@/components/reports/filtro-periodo';
import { useReporteCocina } from '@/hooks/use-reporte-cocina';
import { horaConAmPm, type PlatoVendido } from '@/lib/restaurante-reportes';
import type { ReportColumn } from '@/lib/report-export';
import { formatCurrency } from '@/lib/utils';

const SIN_DATOS = 'No hay datos en este período.';
const min = (n: number) => `${n} min`;
const RESUMEN_CERO = { platos: 0, promedioMin: 0, atrasados: 0 };

function Vacio() {
  return <p className="py-6 text-center text-sm text-muted-foreground">{SIN_DATOS}</p>;
}

export default function CocinaReportPage() {
  const [rango, setRango] = React.useState<DateRange | undefined>(rangoMesActual);
  const { branchId, setBranchId, esAdmin } = useFiltroSucursal();
  const { reporte, loading, error } = useReporteCocina(rango, branchId);

  const estaciones = reporte?.estaciones ?? [];
  const horas = reporte?.horas ?? [];
  const platos = reporte?.platos ?? [];
  const opciones = reporte?.opciones ?? [];
  const mesas = reporte?.mesas ?? [];
  const resumen = reporte?.resumen ?? RESUMEN_CERO;
  // Con todas las sucursales, las tablas dicen de cuál es cada fila.
  const todas = branchId === 'all';
  const columnasExport: ReportColumn<PlatoVendido>[] = [
    { header: 'Plato', value: (p) => p.nombre },
    ...(todas ? [{ header: 'Sucursal', value: (p: PlatoVendido) => p.sucursal ?? '' }] : []),
    { header: 'Cantidad', value: (p) => p.cantidad },
    { header: 'Vendido', value: (p) => p.vendido },
  ];

  // Cada parte decide qué muestra: cargando, error, vacío o su tabla.
  const cuerpo = (hayDatos: boolean, tabla: React.ReactNode) => {
    if (loading) return <div className="flex items-center justify-center py-10"><Loader2 className="h-6 w-6 animate-spin" /></div>;
    if (error) return <p className="py-10 text-center text-sm text-destructive">{error}</p>;
    if (!hayDatos) return <Vacio />;
    return tabla;
  };

  return (
    <div className="space-y-6">
      <PageHeader title="Cocina">
        <div className="flex flex-wrap items-center gap-2">
          <FiltroPeriodo rango={rango} onRango={setRango} branchId={branchId} onBranch={setBranchId} esAdmin={esAdmin} />
          <ExportButton
            filename="cocina-mas-vendidos"
            rows={platos}
            columns={columnasExport}
          />
        </div>
      </PageHeader>

      <div className="grid gap-4 sm:grid-cols-3">
        <Card>
          <CardHeader className="pb-2"><CardDescription>Platos preparados</CardDescription></CardHeader>
          <CardContent><div className="text-2xl font-bold">{resumen.platos}</div></CardContent>
        </Card>
        <Card>
          <CardHeader className="pb-2"><CardDescription>Tiempo promedio</CardDescription></CardHeader>
          <CardContent><div className="text-2xl font-bold">{min(resumen.promedioMin)}</div></CardContent>
        </Card>
        <Card>
          <CardHeader className="pb-2"><CardDescription>Atrasados</CardDescription></CardHeader>
          <CardContent><div className="text-2xl font-bold text-red-600">{resumen.atrasados}</div></CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2"><ChefHat className="h-5 w-5" /><span>Tiempos de cocina</span></CardTitle>
          <CardDescription>
            Desde que el plato se envía a cocina hasta que lo marcan listo. Atrasado = pasó del tiempo que pone la tarjeta en rojo.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-6">
          {cuerpo(estaciones.length > 0 || horas.length > 0, (
            <>
              {estaciones.length > 0 && (
                <div className="overflow-x-auto">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Estación</TableHead>
                        {todas && <TableHead>Sucursal</TableHead>}
                        <TableHead className="text-right">Platos</TableHead>
                        <TableHead className="text-right">Promedio</TableHead>
                        <TableHead className="text-right">Más lento</TableHead>
                        <TableHead className="text-right">Atrasados</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {estaciones.map((e, i) => (
                        <TableRow key={`${e.stationId ?? 'sin-estacion'}-${i}`}>
                          <TableCell className="font-medium">{e.nombre}</TableCell>
                          {todas && <TableCell>{e.sucursal ?? '—'}</TableCell>}
                          <TableCell className="text-right">{e.platos}</TableCell>
                          <TableCell className="text-right">{min(e.promedioMin)}</TableCell>
                          <TableCell className="text-right">{min(e.maxMin)}</TableCell>
                          <TableCell className="text-right">{e.atrasados}</TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </div>
              )}
              {horas.length > 0 && (
                <div className="overflow-x-auto">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Hora</TableHead>
                        <TableHead className="text-right">Platos</TableHead>
                        <TableHead className="text-right">Promedio</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {horas.map((h) => (
                        <TableRow key={h.hora}>
                          <TableCell className="font-medium">{horaConAmPm(h.hora)}</TableCell>
                          <TableCell className="text-right">{h.platos}</TableCell>
                          <TableCell className="text-right">{min(h.promedioMin)}</TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </div>
              )}
            </>
          ))}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Más vendidos</CardTitle>
          <CardDescription>Platos cobrados en el período, al precio de la cuenta (con ITBIS si el precio lo incluye). Las ventas anuladas no cuentan.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-6">
          {cuerpo(platos.length > 0 || opciones.length > 0, (
            <>
              {platos.length > 0 && (
                <div className="overflow-x-auto">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Plato</TableHead>
                        {todas && <TableHead>Sucursal</TableHead>}
                        <TableHead className="text-right">Cantidad</TableHead>
                        <TableHead className="text-right">Vendido</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {platos.map((p, i) => (
                        <TableRow key={`${p.productId}-${i}`}>
                          <TableCell className="font-medium">{p.nombre}</TableCell>
                          {todas && <TableCell>{p.sucursal ?? '—'}</TableCell>}
                          <TableCell className="text-right">{p.cantidad}</TableCell>
                          <TableCell className="text-right">{formatCurrency(p.vendido)}</TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </div>
              )}
              {opciones.length > 0 && (
                <div className="overflow-x-auto">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Grupo</TableHead>
                        <TableHead>Opción</TableHead>
                        <TableHead className="text-right">Veces</TableHead>
                        <TableHead className="text-right">Extra cobrado</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {opciones.map((o) => (
                        <TableRow key={`${o.grupo}|${o.nombre}`}>
                          <TableCell>{o.grupo}</TableCell>
                          <TableCell className="font-medium">{o.nombre}</TableCell>
                          <TableCell className="text-right">{o.cantidad}</TableCell>
                          <TableCell className="text-right">{formatCurrency(o.extra)}</TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </div>
              )}
            </>
          ))}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Por mesa</CardTitle>
          <CardDescription>
            Vendido sin ITBIS ni propina legal. Tiempo ocupada: desde que se abrió la cuenta hasta que se cobró o se entregó el último plato.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {cuerpo(mesas.length > 0, (
            <div className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Mesa</TableHead>
                    {todas && <TableHead>Sucursal</TableHead>}
                    <TableHead>Zona</TableHead>
                    <TableHead className="text-right">Cuentas</TableHead>
                    <TableHead className="text-right">Platos</TableHead>
                    <TableHead className="text-right">Vendido</TableHead>
                    <TableHead className="text-right">Tiempo promedio</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {mesas.map((m) => (
                    <TableRow key={m.placeId}>
                      <TableCell className="font-medium">{m.nombre}</TableCell>
                      {todas && <TableCell>{m.sucursal ?? '—'}</TableCell>}
                      <TableCell>{m.zona ?? '—'}</TableCell>
                      <TableCell className="text-right">{m.cuentas}</TableCell>
                      <TableCell className="text-right">{m.platos}</TableCell>
                      <TableCell className="text-right">{formatCurrency(m.vendido)}</TableCell>
                      <TableCell className="text-right">{min(m.minutosPromedio)}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          ))}
        </CardContent>
      </Card>
    </div>
  );
}
