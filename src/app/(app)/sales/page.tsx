'use client';

import { Suspense, useState, useMemo, useEffect } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { useAuth } from '@/context/auth-provider';
import { addDays, format } from 'date-fns';
import { es } from 'date-fns/locale';
import type { DateRange } from 'react-day-picker';
import { AlertTriangle, Calendar as CalendarIcon, Search } from 'lucide-react';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Calendar } from '@/components/ui/calendar';
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover';
import { Input } from '@/components/ui/input';
import { PageHeader } from '@/components/page-header';
import { useSales } from '@/context/sales-provider';
import { useBranches } from '@/context/branch-provider';
import { SalesDataTable } from '@/components/sales/sales-data-table';
import { salesColumns } from '@/components/sales/sales-columns';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { ventaConProblemaEcf } from '@/lib/ecf';
import { useVentasPeriodo } from '@/hooks/use-ventas-periodo';
import { useVenta } from '@/hooks/use-venta';

// Lo que trae el provider: las ventas más recientes, hasta el tope de PostgREST.
const TOPE_RECIENTES = 1000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// La página se exporta estática y useSearchParams necesita su Suspense.
export default function SalesPage() {
  return (
    <Suspense>
      <SalesContent />
    </Suspense>
  );
}

function SalesContent() {
  const { sales } = useSales();
  const { branches } = useBranches();
  const { appUser } = useAuth();
  const router = useRouter();

  // El filtro vive en la URL (?filtro=ecf-problemas) para que el aviso de
  // comprobantes con problemas pueda llevar directo a la lista filtrada, aun
  // estando ya en Movimientos.
  const soloProblemasEcf = useSearchParams().get('filtro') === 'ecf-problemas';
  const alternarProblemasEcf = () => router.replace(soloProblemasEcf ? '/sales' : '/sales?filtro=ecf-problemas');
  // El botón sale solo si hay e-CF en la lista (o ya está puesto el filtro,
  // para poder quitarlo): una empresa sin e-CF no ve nada nuevo.
  const hayEcf = useMemo(() => sales.some((sale) => !!sale.ecf), [sales]);

  // Rol y sucursal desde el contexto (rol de la empresa activa), no de
  // localStorage: al cambiar de empresa el rol puede ser distinto.
  const userRole = appUser?.role ?? null;
  const userBranch = appUser?.branch ?? null;

  const [selectedBranch, setSelectedBranch] = useState('all');
  const [date, setDate] = useState<DateRange | undefined>(undefined);
  const [searchTerm, setSearchTerm] = useState('');

  useEffect(() => {
    if (userRole !== 'admin' && userBranch) {
      setSelectedBranch(userBranch);
    }
  }, [userRole, userBranch]);

  // Sin rango se listan las del provider (las más recientes). Con un rango
  // completo se piden a la base, que es la única forma de ver las de antes del
  // tope. Completas, porque desde la lista se abre y se anula cada venta.
  const rangoCompleto = date?.from && date.to ? date : undefined;
  const { ventas: ventasDelRango, loading: cargandoRango, error: errorRango } = useVentasPeriodo({
    rango: rangoCompleto,
    branchId: appUser?.activeBranchId ?? '',
    conItems: false,
    completas: true,
    refrescarCon: sales,
  });
  const base = rangoCompleto ? ventasDelRango : sales;
  const listaCortada = !rangoCompleto && sales.length >= TOPE_RECIENTES;

  // Un ID completo que no está en la lista (una venta vieja) se busca en la base.
  const idBuscado = UUID.test(searchTerm.trim()) ? searchTerm.trim().toLowerCase() : '';
  const { sale: ventaBuscada } = useVenta(idBuscado);

  const filteredSales = useMemo(() => {
    let filtered = base;

    // Filter by branch
    if (selectedBranch === 'all') {
      if (userRole !== 'admin') {
        filtered = filtered.filter(sale => sale.branchId === userBranch);
      }
    } else {
      filtered = filtered.filter(sale => sale.branchId === selectedBranch);
    }

    // Filter by date range
    if (date?.from && date.to) {
      const fromDate = new Date(date.from);
      fromDate.setHours(0, 0, 0, 0);

      const toDate = new Date(date.to);
      toDate.setHours(23, 59, 59, 999);

      filtered = filtered.filter(sale => {
        const saleDate = new Date(sale.createdAt);
        return saleDate >= fromDate && saleDate <= toDate;
      });
    }

    // Filter by search term
    if (searchTerm) {
      filtered = filtered.filter(sale =>
        sale.id.toLowerCase().includes(searchTerm.toLowerCase())
      );
    }

    // Solo los e-CF que una persona tiene que resolver (rechazado, con error, sin
    // cupo): el de la venta o el de su nota de crédito. Una venta anulada con el
    // comprobante rechazado ya no cuenta; su nota rechazada sí (la misma regla que el aviso).
    if (soloProblemasEcf) {
      filtered = filtered.filter(sale =>
        ventaConProblemaEcf(sale.ecf?.estado, !!sale.cancelledAt, sale.notaCredito?.ecf?.estado)
        // Una devolución con su E34 en problemas también cuenta (la misma regla de la nota).
        || (sale.devoluciones ?? []).some(d => ventaConProblemaEcf(undefined, false, d.ecf?.estado)));
    }

    // La venta del ID buscado, si la lista no la tenía (es de antes del tope o
    // de fuera del rango elegido).
    if (filtered.length === 0 && idBuscado && ventaBuscada) {
      filtered = [ventaBuscada];
    }

    return filtered;
  }, [base, selectedBranch, userRole, userBranch, date, searchTerm, soloProblemasEcf, idBuscado, ventaBuscada]);

  return (
    <div>
      {/* "Movimientos" y no "Historial de Ventas": la tabla lista tambien las
          anuladas, las de credito y las financiadas, no solo ventas cobradas.
          Es ademas el texto que ya llevaba el boton del menu lateral. */}
      <PageHeader title="Movimientos" />
      
      <div className="flex flex-col sm:flex-row gap-4 mb-6 items-center">
        <div className="relative w-full sm:w-auto sm:min-w-[240px]">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
          <Input
            placeholder="Buscar por ID de venta..."
            value={searchTerm}
            onChange={(event) => setSearchTerm(event.target.value.replace(/'/g, '-'))}
            className="pl-9 w-full"
          />
        </div>
        {userRole === 'admin' && (
          <Select value={selectedBranch} onValueChange={setSelectedBranch}>
              <SelectTrigger className="w-full sm:w-auto sm:min-w-[240px]">
                  <SelectValue placeholder="Filtrar por sucursal" />
              </SelectTrigger>
              <SelectContent>
                  <SelectItem value="all">Todas las sucursales</SelectItem>
                  {branches.map(branch => (
                      <SelectItem key={branch.id} value={branch.name}>{branch.name}</SelectItem>
                  ))}
              </SelectContent>
          </Select>
        )}
        <Popover>
            <PopoverTrigger asChild>
              <Button
                id="date"
                variant={'outline'}
                className={cn(
                  'w-full sm:w-auto sm:min-w-[300px] justify-start text-left font-normal',
                  !date && 'text-muted-foreground'
                )}
              >
                <CalendarIcon className="mr-2 h-4 w-4" />
                {date?.from ? (
                  date.to ? (
                    <>
                      {format(date.from, 'LLL dd, y', { locale: es })} -{' '}
                      {format(date.to, 'LLL dd, y', { locale: es })}
                    </>
                  ) : (
                    format(date.from, 'LLL dd, y', { locale: es })
                  )
                ) : (
                  <span>Selecciona un rango</span>
                )}
              </Button>
            </PopoverTrigger>
            <PopoverContent className="w-auto p-0" align="start">
              <Calendar
                initialFocus
                mode="range"
                defaultMonth={date?.from}
                selected={date}
                onSelect={setDate}
                numberOfMonths={2}
                locale={es}
              />
            </PopoverContent>
          </Popover>
          {date && (
            <Button variant="ghost" onClick={() => setDate(undefined)}>Limpiar</Button>
          )}
          {(hayEcf || soloProblemasEcf) && (
            <Button
              variant={soloProblemasEcf ? 'default' : 'outline'}
              aria-pressed={soloProblemasEcf}
              onClick={alternarProblemasEcf}
              className="w-full sm:w-auto"
            >
              <AlertTriangle className="mr-2 h-4 w-4" />
              Con problemas e-CF
            </Button>
          )}
      </div>

      {listaCortada && (
        <p className="mb-4 text-sm text-muted-foreground">
          Se muestran las {TOPE_RECIENTES.toLocaleString('es-DO')} ventas más recientes. Elige un rango de fechas para ver las anteriores.
        </p>
      )}
      {rangoCompleto && cargandoRango && (
        <p className="mb-4 text-sm text-muted-foreground">Cargando las ventas del rango…</p>
      )}
      {rangoCompleto && errorRango && (
        <p className="mb-4 text-sm text-destructive">No se pudieron cargar las ventas del rango ({errorRango}).</p>
      )}

      <SalesDataTable columns={salesColumns} data={filteredSales} />
    </div>
  );
}
