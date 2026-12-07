'use client';

import * as React from 'react';
import Link from 'next/link';
import { useAuth } from '@/context/auth-provider';
import { useModules } from '@/context/modules-provider';
import { useSales } from '@/context/sales-provider';
import { useExpenses } from '@/context/expense-provider';
import { useProducts } from '@/context/product-provider';
import { useLoans } from '@/context/loan-provider';
import { useBranches } from '@/context/branch-provider';
import { PageHeader } from '@/components/page-header';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { formatCurrency, ITBIS_RATE } from '@/lib/utils';
import { formatQty } from '@/lib/units';
import { isReportVisible, unionPermissions } from '@/lib/permissions';
import { isUncostedQuick, lineBase } from '@/lib/quick-sales';
import { realizaciones } from '@/lib/ganancia-realizada';
import { lineasSinPropina } from '@/lib/totales-venta';
import { useVentasDeGanancia } from '@/hooks/use-ventas-de-ganancia';
import { SelectorRango, rangoMesActual } from '@/components/reports/filtro-periodo';
import type { DateRange } from 'react-day-picker';
import { 
  BarChart, Bar, XAxis, YAxis, ResponsiveContainer, Tooltip, Legend 
} from 'recharts';
import { 
  TrendingUp, DollarSign, ArrowDownRight, Wallet, Package, ArrowUpRight, Percent, FileText, CheckSquare, ListFilter, Store, ArrowRight
} from 'lucide-react';

export default function ReportsDashboardPage() {
  const { appUser } = useAuth();
  const { isModuleEnabled } = useModules();
  const { financingSales } = useSales();
  const { expenses: allExpenses } = useExpenses();
  const { products: allProducts } = useProducts();
  const { loans: allLoans } = useLoans();
  const { branches: allBranches } = useBranches();

  const [selectedBranch, setSelectedBranch] = React.useState('all');
  // Ingresos, gastos y ganancia son del período (por defecto, el mes en curso):
  // sumar el histórico entero obligaba a traer todas las ventas. Lo que se debe,
  // el inventario y los préstamos son saldos a hoy y no dependen del período.
  const [rango, setRango] = React.useState<DateRange | undefined>(rangoMesActual);
  const { ventas: ventasDeGanancia, abonos, enRango, cargando, error } = useVentasDeGanancia(rango);

  React.useEffect(() => {
    if (appUser?.role !== 'admin' && appUser?.branch) {
      setSelectedBranch(appUser.branch);
    }
  }, [appUser]);

  // --- Determinar módulos activos ---
  const hasPos = isModuleEnabled('pos');
  const hasSales = isModuleEnabled('sales');
  const hasExpenses = isModuleEnabled('expenses');
  const hasCredit = isModuleEnabled('credit');
  const hasFinancing = isModuleEnabled('financing');
  const hasPrestamos = isModuleEnabled('prestamos');

  // El reporte de Ventas Rápidas se muestra con el módulo encendido y solo a quien
  // su rol deja verlo. Los permisos se unen igual que en el menú lateral
  // (authed-layout): el rol de la sucursal más los roles adicionales.
  const effectivePermissions = React.useMemo(
    () => unionPermissions([
      { permissions: appUser?.baseRolePermissions },
      ...(appUser?.customRoles ?? []),
    ]),
    [appUser?.baseRolePermissions, appUser?.customRoles],
  );
  const showQuickSalesReport = isModuleEnabled('quick-sales') && isReportVisible(effectivePermissions, 'ventas-rapidas');
  const showCommissionsReport = isModuleEnabled('commissions') && isReportVisible(effectivePermissions, 'comisiones');
  const showTallerReport = isModuleEnabled('services') && isReportVisible(effectivePermissions, 'taller');
  const showVehiculosReport = isModuleEnabled('motoprestamos') && isReportVisible(effectivePermissions, 'vehiculos');
  const showCobranzaReport = isModuleEnabled('motoprestamos') && isReportVisible(effectivePermissions, 'cobranza');
  const showCuadresReport = isModuleEnabled('motoprestamos') && isReportVisible(effectivePermissions, 'cuadres');
  const showRecuperacionesReport = isModuleEnabled('motoprestamos') && isReportVisible(effectivePermissions, 'recuperaciones');
  const showAgingReport = isReportVisible(effectivePermissions, 'antiguedad');

  // --- Filtrado por Sucursal (las ventas anuladas ya vienen fuera) ---
  // Ventas de cualquier fecha que hacen falta para la ganancia del período.
  const branchSales = React.useMemo(() => {
    if (appUser?.role !== 'admin') {
      return ventasDeGanancia.filter((s) => s.branchId === appUser?.branch);
    }
    return selectedBranch === 'all' ? ventasDeGanancia : ventasDeGanancia.filter((s) => s.branchId === selectedBranch);
  }, [ventasDeGanancia, selectedBranch, appUser]);

  // Las hechas en el período: los ingresos y la cantidad de transacciones.
  const filteredSales = React.useMemo(
    () => branchSales.filter((s) => enRango(new Date(s.createdAt))),
    [branchSales, enRango]
  );

  // Lo cobrado en el período, como en el reporte de Ganancias: lo de contado el
  // día de la venta y lo vendido a plazos el día de cada abono.
  const cobradas = React.useMemo(
    () => realizaciones(branchSales, abonos).filter((r) => enRango(new Date(r.date))),
    [branchSales, abonos, enRango]
  );

  // Las abiertas de la sucursal activa (sin las del pool compartido, que son
  // de otra sucursal), con el mismo filtro de sucursal de arriba.
  const filteredOpenSales = React.useMemo(() => {
    const propias = financingSales.filter((s) => s.branchId === appUser?.branch);
    if (appUser?.role !== 'admin') return propias;
    return selectedBranch === 'all' ? propias : propias.filter((s) => s.branchId === selectedBranch);
  }, [financingSales, selectedBranch, appUser]);

  // Gastos del período, con el mismo corte de fechas que el reporte de Ganancias.
  const filteredExpenses = React.useMemo(() => {
    const delPeriodo = allExpenses.filter((e) => enRango(new Date(e.date)));
    if (appUser?.role !== 'admin') {
      return delPeriodo.filter((e) => e.branchId === appUser?.branch);
    }
    return selectedBranch === 'all' ? delPeriodo : delPeriodo.filter((e) => e.branchId === selectedBranch);
  }, [allExpenses, selectedBranch, appUser, enRango]);

  const filteredLoans = React.useMemo(() => {
    if (appUser?.role !== 'admin') {
      return allLoans.filter((l) => l.branchId === appUser?.branch);
    }
    return selectedBranch === 'all' ? allLoans : allLoans.filter((l) => l.branchId === selectedBranch);
  }, [allLoans, selectedBranch, appUser]);

  // --- Cálculos Consolidados ---
  const stats = React.useMemo(() => {
    // 1. Ingresos totales (Ventas)
    const salesRevenue = filteredSales.reduce((sum, s) => sum + s.total, 0);
    const salesCount = filteredSales.length;

    // 2. Costo de venta y Ganancia Estimada de lo cobrado en el período. Una venta
    // a crédito o financiada aporta la parte que cubrió cada abono del período
    // (ver lib/ganancia-realizada): la misma cuenta que el reporte de Ganancias.
    let grossProfit = 0;
    cobradas.forEach(({ sale, fraction }) => {
      let saleCogs = 0;
      // Base (sin ITBIS) de las ventas rápidas sin costo: no se puede calcular su
      // ganancia, así que salen del ingreso en vez de contarse como ganancia pura.
      let uncostedQuickBase = 0;
      lineasSinPropina(sale).forEach((item) => {
        if (isUncostedQuick(item)) {
          uncostedQuickBase += lineBase(item, !!sale.itbisIncluded, ITBIS_RATE);
          return;
        }
        // Manda el costo congelado en la venta; solo si la línea no lo trae se
        // usa el del catálogo, que además solo tiene los productos activos (un
        // producto archivado o borrado caería en 0 y regalaría margen).
        const costo = item.cost ?? allProducts.find((p) => p.id === item.product.id)?.cost ?? 0;
        saleCogs += item.quantity * costo;
      });
      grossProfit += (sale.subtotal - uncostedQuickBase - saleCogs) * fraction;
    });

    // 3. Gastos
    const totalExpenses = filteredExpenses.reduce((sum, e) => sum + e.amount, 0);

    // 4. Ganancia Neta
    const netProfit = grossProfit - totalExpenses;

    // 5. Cuentas por Cobrar (Crédito + Financiamientos), a hoy. De las abiertas
    // propias, que vienen completas aunque la deuda sea vieja.
    let pendingReceivables = 0;
    filteredOpenSales.forEach((sale) => {
      const remaining = sale.total - sale.amountPaid;
      if (remaining > 0) pendingReceivables += remaining;
    });

    // 6. Inventario Valorado
    const totalStockValuation = allProducts.reduce((sum, p) => sum + (p.stock * (p.cost ?? 0)), 0);
    const totalStockCount = allProducts.reduce((sum, p) => sum + p.stock, 0);

    // 7. Préstamos Otorgados y Saldo Pendiente
    let loansPrincipalIssued = 0;
    let loansOutstandingBalance = 0;
    const activeLoans = filteredLoans.filter(l => l.status === 'active');
    activeLoans.forEach((l) => {
      loansPrincipalIssued += l.principal;
      // Saldo pendiente: el total que calculó la base (interés de TODOS los
      // meses del plan) menos lo cobrado, abonos parciales incluidos. Antes se
      // usaba capital × (1 + tasa), que contaba un solo mes de interés.
      loansOutstandingBalance += Math.max(l.totalWithInterest - l.amountPaid, 0);
    });

    return {
      revenue: salesRevenue,
      salesCount,
      netProfit,
      expenses: totalExpenses,
      receivables: pendingReceivables,
      inventoryValuation: totalStockValuation,
      inventoryItems: totalStockCount,
      loansIssued: loansPrincipalIssued,
      loansBalance: loansOutstandingBalance,
      activeLoansCount: activeLoans.length,
    };
  }, [filteredSales, cobradas, filteredOpenSales, filteredExpenses, filteredLoans, allProducts]);

  // --- Gráfico de Barra Comparativo ---
  const chartData = React.useMemo(() => {
    const data = [
      { name: 'Ingresos POS', Monto: stats.revenue, fill: '#10b981' },
      { name: 'Gastos', Monto: stats.expenses, fill: '#f97316' },
    ];

    if (hasCredit || hasFinancing) {
      data.push({ name: 'Por Cobrar', Monto: stats.receivables, fill: '#3b82f6' });
    }

    if (hasPrestamos) {
      data.push({ name: 'Saldo Préstamos', Monto: stats.loansBalance, fill: '#8b5cf6' });
    }

    data.push({ name: 'Valo. Inventario', Monto: stats.inventoryValuation, fill: '#eab308' });

    return data;
  }, [stats, hasCredit, hasFinancing, hasPrestamos]);

  return (
    <div className="space-y-6">
      {/* Cabecera y Selector */}
      <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-4">
        <PageHeader title="Panel Consolidado de Reportes" />

        <div className="flex flex-wrap items-center gap-2">
          {appUser?.role === 'admin' && (
            <Select value={selectedBranch} onValueChange={setSelectedBranch}>
              <SelectTrigger className="w-[200px] bg-card border-muted-foreground/20">
                <Store className="mr-2 h-4 w-4 text-muted-foreground" />
                <SelectValue placeholder="Sucursal" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">Todas las sucursales</SelectItem>
                {allBranches.map((branch) => (
                  <SelectItem key={branch.id} value={branch.name}>{branch.name}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
          <SelectorRango rango={rango} onRango={setRango} />
        </div>
      </div>

      {!rango?.from && (
        <p className="text-sm text-muted-foreground">Elige un período para ver ingresos, gastos y ganancia.</p>
      )}
      {cargando && <p className="text-sm text-muted-foreground">Cargando las ventas del período…</p>}
      {error && (
        <p className="text-sm text-destructive">
          No se pudo cargar todo el período ({error}): los ingresos y la ganancia no están completos. Recarga la página.
        </p>
      )}

      {/* --- Indicadores Principales Consolidados --- */}
      <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-4">
        {hasSales && (
          <Card className="bg-card/40 backdrop-blur-sm border-muted/50">
            <CardHeader className="pb-1">
              <CardDescription className="text-2xs uppercase font-bold tracking-wider">Ingresos del Período (POS)</CardDescription>
            </CardHeader>
            <CardContent>
              <div className="text-xl font-bold">{formatCurrency(stats.revenue)}</div>
              <p className="text-3xs text-muted-foreground mt-1">Vendido en {stats.salesCount} transacciones</p>
            </CardContent>
          </Card>
        )}

        {hasExpenses && (
          <Card className="bg-card/40 backdrop-blur-sm border-muted/50">
            <CardHeader className="pb-1">
              <CardDescription className="text-2xs uppercase font-bold tracking-wider">Egresos del Período</CardDescription>
            </CardHeader>
            <CardContent>
              <div className="text-xl font-bold text-orange-500">{formatCurrency(stats.expenses)}</div>
              <p className="text-3xs text-muted-foreground mt-1">Gastos de operación del negocio</p>
            </CardContent>
          </Card>
        )}

        {(hasCredit || hasFinancing) && (
          <Card className="bg-card/40 backdrop-blur-sm border-muted/50">
            <CardHeader className="pb-1">
              <CardDescription className="text-2xs uppercase font-bold tracking-wider">Cuentas por Cobrar</CardDescription>
            </CardHeader>
            <CardContent>
              <div className="text-xl font-bold text-blue-500">{formatCurrency(stats.receivables)}</div>
              <p className="text-3xs text-muted-foreground mt-1">Ventas a crédito pendientes de cobro, a hoy</p>
            </CardContent>
          </Card>
        )}

        {hasPrestamos && (
          <Card className="bg-card/40 backdrop-blur-sm border-muted/50 bg-gradient-to-br from-indigo-500/5 to-transparent">
            <CardHeader className="pb-1">
              <CardDescription className="text-2xs uppercase font-bold tracking-wider">Cartera de Préstamos</CardDescription>
            </CardHeader>
            <CardContent>
              <div className="text-xl font-bold text-indigo-500">{formatCurrency(stats.loansBalance)}</div>
              <p className="text-3xs text-muted-foreground mt-1">{stats.activeLoansCount} préstamos financieros activos</p>
            </CardContent>
          </Card>
        )}
      </div>

      {/* --- Gráfico Comparativo Principal --- */}
      <div className="grid gap-6 md:grid-cols-7">
        <Card className="md:col-span-4 bg-card/40 backdrop-blur-sm border-muted/50">
          <CardHeader>
            <CardTitle className="text-base font-semibold">Resumen General de Activos y Flujos</CardTitle>
            <CardDescription className="text-xs">Ingresos y gastos del período; por cobrar, préstamos e inventario a hoy</CardDescription>
          </CardHeader>
          <CardContent>
            <div className="h-[250px] w-full">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={chartData} margin={{ top: 10, right: 10, left: -25, bottom: 0 }}>
                  <XAxis dataKey="name" fontSize={11} stroke="#888888" tickLine={false} axisLine={false} />
                  <YAxis fontSize={11} stroke="#888888" tickLine={false} axisLine={false} tickFormatter={(v) => `$${v}`} />
                  <Tooltip formatter={(value) => formatCurrency(Number(value))} />
                  <Bar dataKey="Monto" radius={[4, 4, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          </CardContent>
        </Card>

        {/* --- Resumen Rápido de Estado --- */}
        <Card className="md:col-span-3 bg-card/40 backdrop-blur-sm border-muted/50 bg-gradient-to-br from-emerald-500/5 to-transparent">
          <CardHeader>
            <CardTitle className="text-base font-semibold">Ganancia Neta Estimada</CardTitle>
            <CardDescription className="text-xs">Del período: lo cobrado sin ITBIS, menos su costo y los gastos. Lo vendido a plazos cuenta el día de cada abono, como en el reporte de Ganancias.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="text-3xl font-extrabold text-emerald-500">
              {formatCurrency(stats.netProfit)}
            </div>
            
            <div className="space-y-2 pt-2 border-t text-xs">
              <div className="flex justify-between">
                <span className="text-muted-foreground">Valor del Inventario (Costo):</span>
                <span className="font-bold">{formatCurrency(stats.inventoryValuation)}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-muted-foreground">Productos en Stock:</span>
                <span className="font-bold">{formatQty(stats.inventoryItems)} en existencias</span>
              </div>
              {hasPrestamos && (
                <div className="flex justify-between">
                  <span className="text-muted-foreground">Capital Colocado Préstamos:</span>
                  <span className="font-bold">{formatCurrency(stats.loansIssued)}</span>
                </div>
              )}
            </div>
          </CardContent>
        </Card>
      </div>

      {/* --- Acceso Rápido a Reportes Específicos --- */}
      <div>
        <h3 className="text-sm font-bold text-muted-foreground uppercase tracking-wider mb-3">Reportes Detallados</h3>
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          
          {hasSales && (
            <Link href="/reports/sales-summary">
              <Card className="hover:bg-muted/30 transition-all cursor-pointer border-muted/50 group">
                <CardHeader className="p-4 flex flex-row items-center justify-between space-y-0">
                  <div>
                    <CardTitle className="text-sm font-bold">Ventas</CardTitle>
                    <CardDescription className="text-3xs mt-1">Análisis de ingresos y tickets</CardDescription>
                  </div>
                  <ArrowRight className="h-4 w-4 text-muted-foreground group-hover:translate-x-1 transition-transform" />
                </CardHeader>
              </Card>
            </Link>
          )}

          {hasSales && (
            <Link href="/reports/ganancias">
              <Card className="hover:bg-muted/30 transition-all cursor-pointer border-muted/50 group bg-gradient-to-br from-emerald-500/5 to-transparent">
                <CardHeader className="p-4 flex flex-row items-center justify-between space-y-0">
                  <div>
                    <CardTitle className="text-sm font-bold text-emerald-500">Ganancias</CardTitle>
                    <CardDescription className="text-3xs mt-1">Margen de utilidad neto</CardDescription>
                  </div>
                  <ArrowRight className="h-4 w-4 text-emerald-500 group-hover:translate-x-1 transition-transform" />
                </CardHeader>
              </Card>
            </Link>
          )}

          <Link href="/reports/top-products">
            <Card className="hover:bg-muted/30 transition-all cursor-pointer border-muted/50 group bg-gradient-to-br from-amber-500/5 to-transparent">
              <CardHeader className="p-4 flex flex-row items-center justify-between space-y-0">
                <div>
                  <CardTitle className="text-sm font-bold">Productos Estrella</CardTitle>
                  <CardDescription className="text-3xs mt-1">Los más vendidos del período</CardDescription>
                </div>
                <ArrowRight className="h-4 w-4 text-muted-foreground group-hover:translate-x-1 transition-transform" />
              </CardHeader>
            </Card>
          </Link>

          <Link href="/reports/top-customers">
            <Card className="hover:bg-muted/30 transition-all cursor-pointer border-muted/50 group bg-gradient-to-br from-amber-500/5 to-transparent">
              <CardHeader className="p-4 flex flex-row items-center justify-between space-y-0">
                <div>
                  <CardTitle className="text-sm font-bold">Clientes Estrella</CardTitle>
                  <CardDescription className="text-3xs mt-1">Quiénes más compran</CardDescription>
                </div>
                <ArrowRight className="h-4 w-4 text-muted-foreground group-hover:translate-x-1 transition-transform" />
              </CardHeader>
            </Card>
          </Link>

          {showCommissionsReport && (
            <Link href="/reports/comisiones">
              <Card className="hover:bg-muted/30 transition-all cursor-pointer border-muted/50 group bg-gradient-to-br from-emerald-500/5 to-transparent">
                <CardHeader className="p-4 flex flex-row items-center justify-between space-y-0">
                  <div>
                    <CardTitle className="text-sm font-bold text-emerald-500">Comisiones</CardTitle>
                    <CardDescription className="text-3xs mt-1">Lo que gana cada vendedor</CardDescription>
                  </div>
                  <ArrowRight className="h-4 w-4 text-emerald-500 group-hover:translate-x-1 transition-transform" />
                </CardHeader>
              </Card>
            </Link>
          )}

          {showTallerReport && (
            <Link href="/reports/servicios">
              <Card className="hover:bg-muted/30 transition-all cursor-pointer border-muted/50 group">
                <CardHeader className="p-4 flex flex-row items-center justify-between space-y-0">
                  <div>
                    <CardTitle className="text-sm font-bold">Servicios</CardTitle>
                    <CardDescription className="text-3xs mt-1">Personal, tiempos, materiales y fichas</CardDescription>
                  </div>
                  <ArrowRight className="h-4 w-4 text-muted-foreground group-hover:translate-x-1 transition-transform" />
                </CardHeader>
              </Card>
            </Link>
          )}

          {showVehiculosReport && (
            <Link href="/reports/vehiculos">
              <Card className="hover:bg-muted/30 transition-all cursor-pointer border-muted/50 group">
                <CardHeader className="p-4 flex flex-row items-center justify-between space-y-0">
                  <div>
                    <CardTitle className="text-sm font-bold">Vehículos</CardTitle>
                    <CardDescription className="text-3xs mt-1">Motos en inventario, vendidas a cuotas y ventas por modelo</CardDescription>
                  </div>
                  <ArrowRight className="h-4 w-4 text-muted-foreground group-hover:translate-x-1 transition-transform" />
                </CardHeader>
              </Card>
            </Link>
          )}

          {showCobranzaReport && (
            <Link href="/reports/cobranza">
              <Card className="hover:bg-muted/30 transition-all cursor-pointer border-muted/50 group">
                <CardHeader className="p-4 flex flex-row items-center justify-between space-y-0">
                  <div>
                    <CardTitle className="text-sm font-bold">Cobranza por Cobrador</CardTitle>
                    <CardDescription className="text-3xs mt-1">Por cobrar, cobrado, efectividad, promesas y efectivo en mano</CardDescription>
                  </div>
                  <ArrowRight className="h-4 w-4 text-muted-foreground group-hover:translate-x-1 transition-transform" />
                </CardHeader>
              </Card>
            </Link>
          )}

          {showCuadresReport && (
            <Link href="/reports/cuadres">
              <Card className="hover:bg-muted/30 transition-all cursor-pointer border-muted/50 group">
                <CardHeader className="p-4 flex flex-row items-center justify-between space-y-0">
                  <div>
                    <CardTitle className="text-sm font-bold">Cuadres de Cobradores</CardTitle>
                    <CardDescription className="text-3xs mt-1">Entregas de los cobradores: esperado, recibido y diferencias</CardDescription>
                  </div>
                  <ArrowRight className="h-4 w-4 text-muted-foreground group-hover:translate-x-1 transition-transform" />
                </CardHeader>
              </Card>
            </Link>
          )}

          {showRecuperacionesReport && (
            <Link href="/reports/recuperaciones">
              <Card className="hover:bg-muted/30 transition-all cursor-pointer border-muted/50 group">
                <CardHeader className="p-4 flex flex-row items-center justify-between space-y-0">
                  <div>
                    <CardTitle className="text-sm font-bold">Recuperaciones de Motos</CardTitle>
                    <CardDescription className="text-3xs mt-1">Motos incautadas, liquidadas y ventas recuperadas: lo recuperado contra lo dado de baja</CardDescription>
                  </div>
                  <ArrowRight className="h-4 w-4 text-muted-foreground group-hover:translate-x-1 transition-transform" />
                </CardHeader>
              </Card>
            </Link>
          )}

          {(hasCredit || hasFinancing) && (
            <Link href="/reports/receivables">
              <Card className="hover:bg-muted/30 transition-all cursor-pointer border-muted/50 group">
                <CardHeader className="p-4 flex flex-row items-center justify-between space-y-0">
                  <div>
                    <CardTitle className="text-sm font-bold">Cuentas por Cobrar</CardTitle>
                    <CardDescription className="text-3xs mt-1">Vencimientos y saldos pendientes</CardDescription>
                  </div>
                  <ArrowRight className="h-4 w-4 text-muted-foreground group-hover:translate-x-1 transition-transform" />
                </CardHeader>
              </Card>
            </Link>
          )}

          {(hasCredit || hasFinancing || hasPrestamos) && showAgingReport && (
            <Link href="/reports/antiguedad">
              <Card className="hover:bg-muted/30 transition-all cursor-pointer border-muted/50 group">
                <CardHeader className="p-4 flex flex-row items-center justify-between space-y-0">
                  <div>
                    <CardTitle className="text-sm font-bold">Antigüedad de Cartera</CardTitle>
                    <CardDescription className="text-3xs mt-1">Atrasos por tramos de días</CardDescription>
                  </div>
                  <ArrowRight className="h-4 w-4 text-muted-foreground group-hover:translate-x-1 transition-transform" />
                </CardHeader>
              </Card>
            </Link>
          )}

          {(hasCredit || hasFinancing || hasPrestamos) && (
            <Link href="/reports/cobros">
              <Card className="hover:bg-muted/30 transition-all cursor-pointer border-muted/50 group">
                <CardHeader className="p-4 flex flex-row items-center justify-between space-y-0">
                  <div>
                    <CardTitle className="text-sm font-bold">Cobros Recibidos</CardTitle>
                    <CardDescription className="text-3xs mt-1">Cuánto pagaron y por cuál vía</CardDescription>
                  </div>
                  <ArrowRight className="h-4 w-4 text-muted-foreground group-hover:translate-x-1 transition-transform" />
                </CardHeader>
              </Card>
            </Link>
          )}

          {hasFinancing && (
            <Link href="/reports/financiamientos">
              <Card className="hover:bg-muted/30 transition-all cursor-pointer border-muted/50 group bg-gradient-to-br from-emerald-500/5 to-transparent">
                <CardHeader className="p-4 flex flex-row items-center justify-between space-y-0">
                  <div>
                    <CardTitle className="text-sm font-bold text-emerald-500">Ganancias de Financiamiento</CardTitle>
                    <CardDescription className="text-3xs mt-1">Interés y mora cobrados</CardDescription>
                  </div>
                  <ArrowRight className="h-4 w-4 text-emerald-500 group-hover:translate-x-1 transition-transform" />
                </CardHeader>
              </Card>
            </Link>
          )}

          <Link href="/reports/inventory">
            <Card className="hover:bg-muted/30 transition-all cursor-pointer border-muted/50 group">
              <CardHeader className="p-4 flex flex-row items-center justify-between space-y-0">
                <div>
                  <CardTitle className="text-sm font-bold">Valor de Inventario</CardTitle>
                  <CardDescription className="text-3xs mt-1">Valorización total y stock</CardDescription>
                </div>
                <ArrowRight className="h-4 w-4 text-muted-foreground group-hover:translate-x-1 transition-transform" />
              </CardHeader>
            </Card>
          </Link>

          <Link href="/reports/taxes">
            <Card className="hover:bg-muted/30 transition-all cursor-pointer border-muted/50 group">
              <CardHeader className="p-4 flex flex-row items-center justify-between space-y-0">
                <div>
                  <CardTitle className="text-sm font-bold">Impuestos</CardTitle>
                  <CardDescription className="text-3xs mt-1">ITBIS recaudado en facturación</CardDescription>
                </div>
                <ArrowRight className="h-4 w-4 text-muted-foreground group-hover:translate-x-1 transition-transform" />
              </CardHeader>
            </Card>
          </Link>

          {showQuickSalesReport && (
            <Link href="/reports/ventas-rapidas">
              <Card className="hover:bg-muted/30 transition-all cursor-pointer border-muted/50 group">
                <CardHeader className="p-4 flex flex-row items-center justify-between space-y-0">
                  <div>
                    <CardTitle className="text-sm font-bold">Ventas Rápidas</CardTitle>
                    <CardDescription className="text-3xs mt-1">Artículos fuera del inventario y su costo</CardDescription>
                  </div>
                  <ArrowRight className="h-4 w-4 text-muted-foreground group-hover:translate-x-1 transition-transform" />
                </CardHeader>
              </Card>
            </Link>
          )}

          {hasSales && (
            <Link href="/reports/anulados">
              <Card className="hover:bg-muted/30 transition-all cursor-pointer border-muted/50 group">
                <CardHeader className="p-4 flex flex-row items-center justify-between space-y-0">
                  <div>
                    <CardTitle className="text-sm font-bold">Ventas Anuladas</CardTitle>
                    <CardDescription className="text-3xs mt-1">Motivo, quién anuló y devoluciones</CardDescription>
                  </div>
                  <ArrowRight className="h-4 w-4 text-muted-foreground group-hover:translate-x-1 transition-transform" />
                </CardHeader>
              </Card>
            </Link>
          )}

        </div>
      </div>
    </div>
  );
}
