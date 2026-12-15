'use client';

import * as React from 'react';
import type { DateRange } from 'react-day-picker';
import { Loader2, Soup } from 'lucide-react';
import { PageHeader } from '@/components/page-header';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Table, TableBody, TableCell, TableFooter, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { ExportButton } from '@/components/reports/export-button';
import { SelectorRango, rangoMesActual } from '@/components/reports/filtro-periodo';
import { useAuth } from '@/context/auth-provider';
import { useBranches } from '@/context/branch-provider';
import { useReporteIngredientes, type IngredienteConsumo } from '@/hooks/use-reporte-ingredientes';
import type { ReportColumn } from '@/lib/report-export';
import { formatQuantity } from '@/lib/units';
import { formatCurrency } from '@/lib/utils';

const columnasExport: ReportColumn<IngredienteConsumo>[] = [
  { header: 'Ingrediente', value: (f) => f.nombre },
  { header: 'Unidad', value: (f) => f.unidad },
  { header: 'Usado', value: (f) => f.usado },
  { header: 'Costo', value: (f) => f.costo },
  { header: 'Queda', value: (f) => f.existencia },
];

export default function IngredientesReportPage() {
  const { appUser } = useAuth();
  const { branches } = useBranches();
  const esAdmin = appUser?.role === 'admin';
  const [rango, setRango] = React.useState<DateRange | undefined>(rangoMesActual);
  const [elegida, setElegida] = React.useState<string | null>(null);
  // Los ingredientes son de cada sucursal: el reporte es de una sola.
  const branchId = elegida ?? appUser?.activeBranchId ?? branches[0]?.id ?? null;
  const { filas, loading, error } = useReporteIngredientes(rango, branchId);
  const total = filas.reduce((s, f) => s + f.costo, 0);

  let cuerpo: React.ReactNode;
  if (loading) cuerpo = <div className="flex items-center justify-center py-10"><Loader2 className="h-6 w-6 animate-spin" /></div>;
  else if (error) cuerpo = <p className="py-10 text-center text-sm text-destructive">{error}</p>;
  else if (filas.length === 0) cuerpo = <p className="py-6 text-center text-sm text-muted-foreground">No hay datos en este período.</p>;
  else cuerpo = (
    <div className="overflow-x-auto">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Ingrediente</TableHead>
            <TableHead className="text-right">Usado</TableHead>
            <TableHead className="text-right">Costo</TableHead>
            <TableHead className="text-right">Queda</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {filas.map((f) => (
            <TableRow key={f.ingredientId}>
              <TableCell className="font-medium">{f.nombre}</TableCell>
              <TableCell className="text-right">{formatQuantity(f.usado, f.unidad)}</TableCell>
              <TableCell className="text-right">{formatCurrency(f.costo)}</TableCell>
              <TableCell className={`text-right ${f.existencia < 0 ? 'font-semibold text-red-600' : ''}`}>
                {formatQuantity(f.existencia, f.unidad)}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
        <TableFooter>
          <TableRow>
            <TableCell className="font-semibold">Total</TableCell>
            <TableCell />
            <TableCell className="text-right font-semibold">{formatCurrency(total)}</TableCell>
            <TableCell />
          </TableRow>
        </TableFooter>
      </Table>
    </div>
  );

  return (
    <div className="space-y-6">
      <PageHeader title="Consumo de ingredientes">
        <div className="flex flex-wrap items-center gap-2">
          {esAdmin && branchId && (
            <Select value={branchId} onValueChange={setElegida}>
              <SelectTrigger className="w-[200px]"><SelectValue placeholder="Sucursal" /></SelectTrigger>
              <SelectContent>
                {branches.map((b) => <SelectItem key={b.id} value={b.id}>{b.name}</SelectItem>)}
              </SelectContent>
            </Select>
          )}
          <SelectorRango rango={rango} onRango={setRango} />
          <ExportButton filename="consumo-ingredientes" rows={filas} columns={columnasExport} />
        </div>
      </PageHeader>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2"><Soup className="h-5 w-5" /><span>Consumo de ingredientes</span></CardTitle>
          <CardDescription>
            Lo que bajaron las ventas del período según la receta de cada plato, ya sin lo devuelto. Las ventas anuladas no cuentan. «Queda» es la existencia de hoy.
          </CardDescription>
        </CardHeader>
        <CardContent>{cuerpo}</CardContent>
      </Card>
    </div>
  );
}
