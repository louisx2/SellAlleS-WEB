'use client';

import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Plus } from 'lucide-react';
import { PageHeader } from '@/components/page-header';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { useAuth } from '@/context/auth-provider';
import { useBranches } from '@/context/branch-provider';
import { usePermission } from '@/hooks/use-permission';
import { usePedidos, useRestauranteConfig, useSolicitudesQr } from '@/hooks/use-restaurante';
import { ORDER_TYPE_LABEL, ajustesDeLaCuenta, conHabitacion, lugarDelPedido, rutaDelPedido } from '@/lib/restaurante';
import { formatCurrency } from '@/lib/utils';
import { totalesDelPedido } from '@/components/restaurante/cobrar';
import { faltaAlgo, faltaPorPlato, hayPartesCobradas } from '@/lib/restaurante-dividir';
import { avisosPorMesa } from '@/lib/restaurante-qr';
import { SolicitudesQr } from '@/components/restaurante/solicitudes-qr';
import { AjustesPendientes } from '@/components/restaurante/ajustes-pendientes';
import { MapaMesas } from '@/components/restaurante/mapa-mesas';
import { CargadosAHabitaciones } from '@/components/restaurante/cargados-a-habitaciones';
import { NuevoPedidoDialog } from '@/components/restaurante/nuevo-pedido-dialog';
import type { RestaurantOrder, RestaurantPlace } from '@/lib/types';

export default function RestaurantePedidosPage() {
  const router = useRouter();
  const { appUser } = useAuth();
  const branchId = appUser?.activeBranchId ?? '';
  const canView = usePermission('restaurant', 'view');
  const canCreate = usePermission('restaurant', 'create');
  const canEdit = usePermission('restaurant', 'edit') || !!appUser?.isCompanyAdmin;
  const config = useRestauranteConfig(branchId);
  const qr = useSolicitudesQr(canView ? branchId : '');
  const avisos = useMemo(() => avisosPorMesa(qr.solicitudes), [qr.solicitudes]);
  const { orders, cargados, itemsByOrder, habitaciones, loading, error } = usePedidos(branchId);
  const { branches } = useBranches();
  // undefined hasta tener los ajustes y la sucursal: sin los dos no se enseña un total.
  const itbisIncluido = config.settings.branchId === branchId
    ? branches.find((b) => b.id === branchId)?.itbisIncluded
    : undefined;
  const [nuevo, setNuevo] = useState<{ placeId: string | null } | null>(null);
  const [now, setNow] = useState(() => Date.now());
  // El esqueleto solo en la primera carga: las recargas en vivo no deben parpadear.
  const [cargada, setCargada] = useState(false);
  useEffect(() => { if (!loading && !config.loading) setCargada(true); }, [loading, config.loading]);
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(t);
  }, []);

  const mesas = useMemo(() => new Map(config.places.map((p) => [p.id, p.name])), [config.places]);
  const camareros = useMemo(() => new Map(config.staff.map((s) => [s.id, s.name])), [config.staff]);
  const miFicha = useMemo(
    () => (appUser ? config.staff.find((s) => s.isActive && s.profileId === appUser.id)?.id ?? null : null),
    [config.staff, appUser],
  );
  const ocupadas = useMemo(
    () => new Set(orders.filter((o) => o.status === 'open')
      .flatMap((o) => [...(o.placeId ? [o.placeId] : []), ...o.joinedPlaceIds])),
    [orders],
  );
  // Al aceptar un pedido del QR que abre la cuenta se pregunta quién atiende la mesa, solo
  // con la comisión de camarero encendida: los mismos camareros activos de «Nuevo pedido».
  const camarerosQr = useMemo(
    () => (config.settings.branchId === branchId && config.settings.waiterCommission
      ? config.staff.filter((s) => s.isActive && s.branchId === branchId).map((s) => ({ id: s.id, name: s.name }))
      : []),
    [config.settings.branchId, config.settings.waiterCommission, config.staff, branchId],
  );
  const lista = useMemo(
    () => [...orders].sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime()),
    [orders],
  );

  const abrirDetalle = (id: string) => router.push(rutaDelPedido(id));
  // Las mesas como en el encabezado del pedido («Mesa 3 + Mesa 4») o la habitación; sin eso, el cliente.
  const nombreDelPedido = (o: RestaurantOrder) =>
    lugarDelPedido(o, config.places, habitaciones.get(o.id)) || o.customerName || ORDER_TYPE_LABEL[o.orderType];

  if (!canView) {
    return (
      <div>
        <PageHeader title="Pedidos" />
        <p className="text-sm text-muted-foreground">No tienes permiso para ver los pedidos.</p>
      </div>
    );
  }

  return (
    <div>
      <PageHeader title="Pedidos">
        {canCreate && branchId && (
          <Button disabled={config.loading} onClick={() => setNuevo({ placeId: null })}>
            <Plus className="mr-1 h-4 w-4" /> Nuevo pedido
          </Button>
        )}
      </PageHeader>

      {branchId && error && (
        <p role="alert" className="mb-4 rounded-md border border-red-300 bg-red-50 px-3 py-2 text-sm text-red-800">{error}</p>
      )}

      {!branchId ? (
        <p className="text-sm text-muted-foreground">Elige una sucursal para ver los pedidos.</p>
      ) : !cargada ? (
        <div className="space-y-3">
          <Skeleton className="h-32 w-full" />
          <Skeleton className="h-48 w-full" />
        </div>
      ) : (
        <div className="space-y-6">
          {!config.loading && config.settingsError && config.settings.branchId !== branchId && <AjustesPendientes config={config} />}
          <SolicitudesQr
            solicitudes={qr.solicitudes} cargadaPara={qr.cargadaPara} branchId={branchId} error={qr.error} mesas={mesas}
            mesasConCuenta={ocupadas} camareros={camarerosQr} now={now} canEdit={canEdit} reload={qr.reload}
          />
          {config.settings.usesTables && (
            <Card>
              <CardContent className="p-3 sm:p-4">
                <MapaMesas
                  zones={config.zones}
                  places={config.places}
                  orders={orders}
                  itemsByOrder={itemsByOrder}
                  habitaciones={habitaciones}
                  now={now}
                  canCreate={canCreate}
                  onFree={(p: RestaurantPlace) => setNuevo({ placeId: p.id })}
                  onOpenOrder={abrirDetalle}
                  avisos={avisos}
                />
              </CardContent>
            </Card>
          )}

          <section className="space-y-2">
            <h2 className="text-sm font-semibold text-muted-foreground">
              Pedidos activos {lista.length > 0 && `(${lista.length})`}
            </h2>
            {lista.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                No hay pedidos activos.{canCreate ? ' Usa «Nuevo pedido» para abrir uno.' : ''}
              </p>
            ) : (
              <Card>
                <CardContent className="divide-y p-0">
                  {lista.map((o) => {
                    const items = (itemsByOrder.get(o.id) ?? []).filter((i) => i.status !== 'void');
                    const listos = items.filter((i) => i.status === 'ready').length;
                    const porEnviar = items.filter((i) => i.status === 'pending').length;
                    // El mismo total de la cuenta del pedido (con ITBIS y el 10 % si lo lleva); con
                    // partes cobradas, lo que falta.
                    const conPartes = o.status === 'open' && hayPartesCobradas(o.ventas);
                    const total = itbisIncluido !== undefined
                      ? totalesDelPedido(
                        items, ajustesDeLaCuenta(config.settings, o, itbisIncluido),
                        conPartes ? faltaPorPlato(items, o.ventas) : undefined,
                      )?.total
                      : null;
                    const minutos = Math.max(0, Math.floor((now - o.createdAt.getTime()) / 60_000));
                    const camarero = o.staffId ? camareros.get(o.staffId) : undefined;
                    return (
                      <Link
                        key={o.id}
                        href={rutaDelPedido(o.id)}
                        className="flex items-center gap-3 p-3 hover:bg-muted/50 active:bg-muted"
                      >
                        <div className="w-12 shrink-0 text-center">
                          <div className="text-lg font-bold leading-none">#{o.number}</div>
                          <div className="mt-1 text-[11px] text-muted-foreground">{minutos} min</div>
                        </div>
                        <div className="min-w-0 flex-1">
                          <div className="truncate font-medium">{nombreDelPedido(o)}</div>
                          <div className="truncate text-xs text-muted-foreground">
                            {ORDER_TYPE_LABEL[o.orderType]}
                            {camarero && ` · ${camarero}`}
                            {` · ${items.length} ${items.length === 1 ? 'plato' : 'platos'}`}
                            {porEnviar > 0 && ` · ${porEnviar} por enviar`}
                          </div>
                        </div>
                        <div className="flex shrink-0 flex-col items-end gap-1">
                          {listos > 0 && (
                            <span className="rounded-full bg-green-600 px-2 py-0.5 text-[11px] font-semibold text-white">
                              {listos} {listos === 1 ? 'listo' : 'listos'}
                            </span>
                          )}
                          {o.status === 'open' ? (
                            <span className="text-xs text-muted-foreground">
                              {total != null && (conPartes ? `Falta ${formatCurrency(total)}` : formatCurrency(total))}
                            </span>
                          ) : o.status === 'room_charged' ? (
                            <span className="max-w-[9rem] text-right text-xs font-medium text-purple-700">
                              {conHabitacion('Cargado a la habitación', habitaciones.get(o.id))}
                            </span>
                          ) : faltaAlgo(items, o.ventas) ? (
                            <span className="text-xs font-medium text-red-700">
                              {hayPartesCobradas(o.ventas) ? 'Parte anulada' : 'Venta anulada'}
                            </span>
                          ) : (
                            <span className="text-xs font-medium text-blue-700">Cobrado</span>
                          )}
                        </div>
                      </Link>
                    );
                  })}
                </CardContent>
              </Card>
            )}
          </section>

          {cargados.length > 0 && (
            <CargadosAHabitaciones
              key={branchId} branchId={branchId} orders={cargados} habitaciones={habitaciones} places={config.places} now={now}
            />
          )}
        </div>
      )}

      <NuevoPedidoDialog
        open={!!nuevo}
        onOpenChange={(o) => !o && setNuevo(null)}
        branchId={branchId}
        settings={config.settings}
        zones={config.zones}
        places={config.places}
        staff={config.staff}
        ocupadas={ocupadas}
        initialPlaceId={nuevo?.placeId ?? null}
        defaultStaffId={miFicha}
        onCreated={(o) => abrirDetalle(o.id)}
      />
    </div>
  );
}
