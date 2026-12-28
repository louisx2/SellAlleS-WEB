'use client';

import { useEffect, useState } from 'react';
import { PageHeader } from '@/components/page-header';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Skeleton } from '@/components/ui/skeleton';
import { useAuth } from '@/context/auth-provider';
import { usePermission } from '@/hooks/use-permission';
import { useHotel } from '@/hooks/use-hotel';
import { AvisoDeCarga } from '@/components/hotel/aviso-de-carga';
import { AjustesTab } from '@/components/hotel/config/ajustes-tab';
import { EnlaceTab } from '@/components/hotel/config/enlace-tab';
import { TiposTab } from '@/components/hotel/config/tipos-tab';
import { HabitacionesTab } from '@/components/hotel/config/habitaciones-tab';

export default function HotelConfigPage() {
  const { appUser } = useAuth();
  const branchId = appUser?.activeBranchId ?? '';
  const hotel = useHotel(branchId);
  const canView = usePermission('hotel-config', 'view');
  const canEdit = usePermission('hotel-config', 'edit');
  // El esqueleto sale solo en la primera carga: si saliera en cada recarga, las
  // pestañas se desmontarían y la pantalla volvería sola a la primera.
  const [cargada, setCargada] = useState(false);
  useEffect(() => { if (!hotel.loading) setCargada(true); }, [hotel.loading]);
  const [pestana, setPestana] = useState('forma');

  if (!canView) {
    return (
      <div>
        <PageHeader title="Configuración del hotel" />
        <p className="text-sm text-muted-foreground">No tienes permiso para ver esta configuración.</p>
      </div>
    );
  }

  return (
    <div>
      <PageHeader title="Configuración del hotel" />
      {!branchId ? (
        <p className="text-sm text-muted-foreground">Elige una sucursal para configurar el hotel.</p>
      ) : !cargada ? (
        <div className="space-y-3">
          <Skeleton className="h-10 w-full max-w-xl" />
          <Skeleton className="h-64 w-full" />
        </div>
      ) : (
        <>
          <AvisoDeCarga error={hotel.error} onReintentar={hotel.reload} />
          <Tabs value={pestana} onValueChange={setPestana}>
            <div className="overflow-x-auto pb-1">
              <TabsList>
                <TabsTrigger value="forma">Forma de trabajo</TabsTrigger>
                <TabsTrigger value="tipos">Tipos y tarifas</TabsTrigger>
                <TabsTrigger value="habitaciones">Habitaciones</TabsTrigger>
                <TabsTrigger value="enlace">Enlace de reservas</TabsTrigger>
              </TabsList>
            </div>
            <TabsContent value="forma"><AjustesTab branchId={branchId} hotel={hotel} canEdit={canEdit} /></TabsContent>
            <TabsContent value="tipos"><TiposTab branchId={branchId} hotel={hotel} canEdit={canEdit} /></TabsContent>
            <TabsContent value="habitaciones"><HabitacionesTab branchId={branchId} hotel={hotel} canEdit={canEdit} /></TabsContent>
            <TabsContent value="enlace"><EnlaceTab branchId={branchId} hotel={hotel} canEdit={canEdit} /></TabsContent>
          </Tabs>
        </>
      )}
    </div>
  );
}
