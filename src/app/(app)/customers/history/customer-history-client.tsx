'use client';

import { useEffect, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import Link from 'next/link';
import { useCustomers } from '@/context/customer-provider';
import { useSales } from '@/context/sales-provider';
import { useModules } from '@/context/modules-provider';
import { useSharing } from '@/context/sharing-provider';
import { useAuth } from '@/context/auth-provider';
import { supabase } from '@/lib/supabase/client';
import { rowToService, rowToCoupon, rowToSale, SERVICE_SELECT } from '@/lib/supabase/mappers';
import { fetchAllRows } from '@/lib/supabase/paginate';
import { caseNumber, equipmentLabel, statusCtx } from '@/lib/taller';
import { StatusBadge } from '@/components/taller/status-badge';
import { formatCurrency } from '@/lib/utils';
import type { Service, Coupon, Sale } from '@/lib/types';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter,
} from '@/components/ui/dialog';
import { ArrowLeft, KeyRound, Star } from 'lucide-react';
import { useClientesEstrella } from '@/hooks/use-clientes-estrella';
import { useToast } from '@/hooks/use-toast';
import { PasswordInput } from '@/components/ui/password-input';

const PAYMENT_METHOD_LABEL: Record<string, string> = {
  cash: 'Efectivo', card: 'Tarjeta', transfer: 'Transferencia', credit: 'Crédito', financing: 'Financiamiento',
};

const PAYMENT_STATUS_LABEL: Record<string, string> = {
  paid: 'Pagada', credit: 'A crédito', in_financing: 'En financiamiento',
};


const COUPON_STATUS_BADGE: Record<string, { label: string; variant: 'default' | 'secondary' | 'destructive' | 'outline' }> = {
  active: { label: 'Activo', variant: 'default' },
  redeemed: { label: 'Canjeado', variant: 'secondary' },
  expired: { label: 'Expirado', variant: 'outline' },
};

export default function CustomerHistoryClient() {
  const searchParams = useSearchParams();
  const customerId = searchParams.get('id') ?? '';
  const { customers } = useCustomers();
  const { sales } = useSales();
  const { appUser } = useAuth();
  const { isModuleEnabled } = useModules();
  const { branchesFor, loading: sharingLoading } = useSharing();
  const { toast } = useToast();
  const [services, setServices] = useState<Service[]>([]);
  const [coupons, setCoupons] = useState<Coupon[]>([]);
  const [portalStatus, setPortalStatus] = useState<{ cedulaValid: boolean; hasPortalAccess: boolean } | null>(null);
  const [resetOpen, setResetOpen] = useState(false);
  const [newPin, setNewPin] = useState('');
  const [working, setWorking] = useState(false);

  const customer = customers.find((c) => c.id === customerId);
  const servicesEnabled = isModuleEnabled('services');
  const loyaltyEnabled = isModuleEnabled('loyalty');
  const portalEnabled = isModuleEnabled('customer-portal');

  // Ver la ficha de un cliente no da acceso a las órdenes de servicio de una
  // sucursal con la que no se comparte: manda el pool de 'servicios'.
  const serviciosKey = branchesFor('servicios').join(',');

  useEffect(() => {
    if (!customerId || !servicesEnabled || sharingLoading) return;
    const branchIds = serviciosKey.split(',').filter(Boolean);
    if (branchIds.length === 0) { setServices([]); return; }
    (async () => {
      const { data } = await supabase
        .from('services')
        .select(SERVICE_SELECT)
        .eq('customer_id', customerId)
        .in('branch_id', branchIds)
        .order('created_at', { ascending: false });
      if (data) setServices(data.map(rowToService));
    })();
  }, [customerId, servicesEnabled, sharingLoading, serviciosKey]);

  useEffect(() => {
    if (!customerId || !loyaltyEnabled) return;
    (async () => {
      const { data } = await supabase
        .from('coupons')
        .select('*')
        .eq('customer_id', customerId)
        .order('issued_at', { ascending: false });
      if (data) setCoupons(data.map(rowToCoupon));
    })();
  }, [customerId, loyaltyEnabled]);

  useEffect(() => {
    if (!customerId || !portalEnabled) return;
    (async () => {
      const { data, error } = await supabase.functions.invoke('admin-portal-actions', {
        body: { action: 'status', customerId },
      });
      if (!error && data && !(data as any).error) {
        setPortalStatus(data as { cedulaValid: boolean; hasPortalAccess: boolean });
      }
    })();
  }, [customerId, portalEnabled]);

  // Todas las ventas del cliente en la sucursal activa, pedidas a la base: el
  // provider solo trae las 1,000 más recientes de la sucursal y una compra vieja
  // no salía (ni sumaba en «Total comprado»). Se refrescan con el provider.
  const activeBranchId = appUser?.activeBranchId;
  const [ventasCliente, setVentasCliente] = useState<Sale[] | null>(null);
  const [errorVentas, setErrorVentas] = useState(false);
  useEffect(() => {
    if (!customerId || !activeBranchId) return;
    let cancelado = false;
    fetchAllRows((desde, hasta) => supabase
      .from('sales')
      .select('*')
      .eq('branch_id', activeBranchId)
      .eq('customer_id', customerId)
      .order('created_at', { ascending: false })
      .order('id', { ascending: true })
      .range(desde, hasta))
      .then((filas) => { if (!cancelado) { setVentasCliente(filas.map(rowToSale)); setErrorVentas(false); } })
      .catch(() => { if (!cancelado) setErrorVentas(true); });
    return () => { cancelado = true; };
  }, [customerId, activeBranchId, sales]);
  const esEstrella = useClientesEstrella().has(customerId);

  const handleResetPin = async () => {
    if (!/^\d{6,}$/.test(newPin)) {
      toast({ title: 'PIN inválido', description: 'Debe tener al menos 6 dígitos.', variant: 'destructive' });
      return;
    }
    setWorking(true);
    try {
      const { data, error } = await supabase.functions.invoke('admin-portal-actions', {
        body: { action: 'reset_pin', customerId, newPin },
      });
      if (error) throw new Error((data as any)?.error ?? error.message);
      if ((data as any)?.error) throw new Error((data as any).error);
      toast({ title: 'PIN actualizado', description: `Se fijó un nuevo PIN para ${customer?.name}.` });
      setPortalStatus((prev) => (prev ? { ...prev, hasPortalAccess: true } : prev));
      setResetOpen(false);
      setNewPin('');
    } catch (err: any) {
      toast({ title: 'No se pudo cambiar', description: err?.message ?? 'Error.', variant: 'destructive' });
    } finally {
      setWorking(false);
    }
  };

  if (!customer) {
    return (
      <div className="flex flex-col items-center justify-center h-full text-center py-10">
        <h1 className="text-2xl font-bold mb-4">Cliente no encontrado</h1>
        <p className="text-muted-foreground mb-6">No encontramos el cliente con ID: {customerId}</p>
        <Button asChild>
          <Link href="/customers">
            <ArrowLeft className="mr-2 h-4 w-4" />
            Volver a Clientes
          </Link>
        </Button>
      </div>
    );
  }

  // Mientras llegan (o si la consulta falla), las que tenga el provider.
  const customerSales = (ventasCliente ?? sales.filter((s) => s.customerId === customer.id))
    .slice()
    .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
  // Lo que ha comprado (sin anuladas) y si está entre los que más compran.
  const totalComprado = customerSales.filter((s) => !s.cancelledAt).reduce((t, s) => t + s.total, 0);

  return (
    <div className="space-y-6">
      <Button asChild variant="outline">
        <Link href="/customers">
          <ArrowLeft className="mr-2 h-4 w-4" />
          Volver
        </Link>
      </Button>

      <Card>
        <CardHeader>
          <CardTitle className="flex flex-wrap items-center gap-2">
            {customer.name}
            {esEstrella && (
              <Badge className="gap-1 border-amber-300 bg-amber-100 text-amber-800 hover:bg-amber-100 dark:bg-amber-500/20 dark:text-amber-300">
                <Star className="h-3.5 w-3.5 fill-current" />
                Cliente estrella
              </Badge>
            )}
          </CardTitle>
          <CardDescription>
            {customer.phone && <>Tel: {customer.phone}</>}
            {customer.rnc && <> · RNC: {customer.rnc}</>}
          </CardDescription>
        </CardHeader>
        <CardContent>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 text-sm">
            <div className="rounded-lg border p-3">
              <p className="text-muted-foreground">Descuento automático</p>
              <p className="text-xl font-bold">{customer.discountPercentage > 0 ? `${customer.discountPercentage}%` : 'Sin descuento'}</p>
            </div>
            <div className="rounded-lg border p-3">
              <p className="text-muted-foreground">Total de compras/servicios</p>
              <p className="text-xl font-bold">{customer.loyaltyPurchaseCount}</p>
            </div>
            <div className="rounded-lg border p-3">
              <p className="text-muted-foreground">Ventas registradas</p>
              <p className="text-xl font-bold">{customerSales.length}</p>
            </div>
            <div className="rounded-lg border p-3">
              <p className="text-muted-foreground">Total comprado</p>
              <p className="text-xl font-bold">{formatCurrency(totalComprado)}</p>
            </div>
          </div>
        </CardContent>
      </Card>

      {portalEnabled && (
        <Card>
          <CardHeader>
            <CardTitle>Portal de Clientes ("Mi Estado de Cuenta")</CardTitle>
            <CardDescription>
              Consulta de préstamos/crédito en línea con cédula y PIN.
            </CardDescription>
          </CardHeader>
          <CardContent className="flex flex-wrap items-center justify-between gap-3">
            {!portalStatus ? (
              <p className="text-sm text-muted-foreground">Cargando…</p>
            ) : !portalStatus.cedulaValid ? (
              <p className="text-sm text-muted-foreground">
                Este cliente no tiene una cédula válida (11 dígitos) en el campo "RNC/Cédula" —
                no puede usar el portal todavía.
              </p>
            ) : (
              <>
                <Badge variant={portalStatus.hasPortalAccess ? 'outline' : 'secondary'}>
                  {portalStatus.hasPortalAccess ? 'PIN activado' : 'Aún no ha creado su PIN'}
                </Badge>
                <Button variant="outline" size="sm" onClick={() => setResetOpen(true)}>
                  <KeyRound className="mr-2 h-4 w-4" />
                  Restablecer PIN
                </Button>
              </>
            )}
          </CardContent>
        </Card>
      )}

      {loyaltyEnabled && (
        <Card>
          <CardHeader>
            <CardTitle>Cupones de Fidelidad</CardTitle>
          </CardHeader>
          <CardContent>
            {coupons.length === 0 ? (
              <p className="text-sm text-muted-foreground text-center py-6">
                Este cliente aún no tiene cupones.
              </p>
            ) : (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Código</TableHead>
                    <TableHead>Premio</TableHead>
                    <TableHead>Emitido</TableHead>
                    <TableHead>Vence</TableHead>
                    <TableHead>Estado</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {coupons.map((coupon) => (
                    <TableRow key={coupon.id}>
                      <TableCell className="font-mono">{coupon.code}</TableCell>
                      <TableCell>{coupon.rewardDescription}</TableCell>
                      <TableCell>{new Date(coupon.issuedAt).toLocaleDateString('es-DO')}</TableCell>
                      <TableCell>{new Date(coupon.expiresAt).toLocaleDateString('es-DO')}</TableCell>
                      <TableCell>
                        <Badge variant={COUPON_STATUS_BADGE[coupon.status].variant}>
                          {COUPON_STATUS_BADGE[coupon.status].label}
                        </Badge>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </CardContent>
        </Card>
      )}

      <Card>
        <CardHeader>
          <CardTitle>Historial de Ventas</CardTitle>
        </CardHeader>
        <CardContent>
          {errorVentas && (
            <p className="mb-3 text-sm text-destructive">
              No se pudo cargar todo el historial: puede faltar alguna compra vieja. Recarga la página.
            </p>
          )}
          {customerSales.length === 0 ? (
            <p className="text-sm text-muted-foreground text-center py-6">
              Este cliente no tiene ventas registradas.
            </p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Fecha</TableHead>
                  <TableHead>Método</TableHead>
                  <TableHead className="text-right">Total</TableHead>
                  <TableHead>Estado</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {customerSales.map((sale) => (
                  <TableRow key={sale.id}>
                    <TableCell>
                      <Link href={`/sales/detail?id=${sale.id}`} className="underline underline-offset-2">
                        {sale.createdAt.toLocaleDateString('es-DO')}
                      </Link>
                    </TableCell>
                    <TableCell>{PAYMENT_METHOD_LABEL[sale.paymentMethod] ?? sale.paymentMethod}</TableCell>
                    <TableCell className="text-right">{formatCurrency(sale.total)}</TableCell>
                    <TableCell>
                      <Badge variant={sale.paymentStatus === 'paid' ? 'outline' : 'destructive'}>
                        {sale.recoveredAt ? 'Recuperada' : PAYMENT_STATUS_LABEL[sale.paymentStatus] ?? sale.paymentStatus}
                      </Badge>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      {servicesEnabled && (
        <Card>
          <CardHeader>
            <CardTitle>Historial de Servicios</CardTitle>
          </CardHeader>
          <CardContent>
            {services.length === 0 ? (
              <p className="text-sm text-muted-foreground text-center py-6">
                Este cliente no tiene servicios registrados.
              </p>
            ) : (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Fecha</TableHead>
                    <TableHead>Orden</TableHead>
                    <TableHead className="text-right">Total</TableHead>
                    <TableHead>Estado</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {services.map((service) => (
                    <TableRow key={service.id}>
                      <TableCell>{service.createdAt.toLocaleDateString('es-DO')}</TableCell>
                      <TableCell>
                        <Link href={`/services/caso?id=${service.id}`} className="font-medium hover:underline">{caseNumber(service.number)}</Link>
                        <span className="text-muted-foreground"> · {[equipmentLabel(service), service.description].filter(Boolean).join(' — ')}</span>
                      </TableCell>
                      <TableCell className="text-right">{formatCurrency(service.total)}</TableCell>
                      <TableCell>
                        <StatusBadge status={service.status} ctx={statusCtx(service)} />
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </CardContent>
        </Card>
      )}

      <Dialog open={resetOpen} onOpenChange={(o) => { setResetOpen(o); if (!o) setNewPin(''); }}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Restablecer PIN</DialogTitle>
            <DialogDescription>
              Escribe el nuevo PIN para {customer.name}. Podrá entrar a "Mi Estado de Cuenta" con él de inmediato.
            </DialogDescription>
          </DialogHeader>
          <div className="grid gap-2 py-2">
            <Label htmlFor="newPin">Nuevo PIN</Label>
            <PasswordInput
              id="newPin" inputMode="numeric"
              value={newPin}
              onChange={(e) => setNewPin(e.target.value)}
              placeholder="Mínimo 6 dígitos"
              autoComplete="off"
            />
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setResetOpen(false)} disabled={working}>Cancelar</Button>
            <Button onClick={handleResetPin} disabled={working}>{working ? 'Guardando…' : 'Guardar'}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
