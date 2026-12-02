'use client';

import { useEffect, useState } from 'react';
import { PageHeader } from '@/components/page-header';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Skeleton } from '@/components/ui/skeleton';
import { useAuth } from '@/context/auth-provider';
import { usePermission } from '@/hooks/use-permission';
import { useRestauranteConfig } from '@/hooks/use-restaurante';
import { FormasTab } from '@/components/restaurante/config/formas-tab';
import { MesasTab } from '@/components/restaurante/config/mesas-tab';
import { EstacionesTab } from '@/components/restaurante/config/estaciones-tab';
import { PersonalTab } from '@/components/restaurante/config/personal-tab';

export default function RestauranteConfigPage() {
  const { appUser } = useAuth();
  const branchId = appUser?.activeBranchId ?? '';
  const config = useRestauranteConfig(branchId);
  const canView = usePermission('restaurant-config', 'view');
  const canEdit = usePermission('restaurant-config', 'edit');
  // El esqueleto sale solo en la primera carga: si saliera en cada recarga, las
  // pestañas se desmontarían y la pantalla volvería sola a la primera.
  const [cargada, setCargada] = useState(false);
  useEffect(() => { if (!config.loading) setCargada(true); }, [config.loading]);
  const [pestana, setPestana] = useState('forma');

  if (!canView) {
    return (
      <div>
        <PageHeader title="Configuración del restaurante" />
        <p className="text-sm text-muted-foreground">No tienes permiso para ver esta configuración.</p>
      </div>
    );
  }

  return (
    <div>
      <PageHeader title="Configuración del restaurante" />
      {!branchId ? (
        <p className="text-sm text-muted-foreground">Elige una sucursal para configurar el restaurante.</p>
      ) : !cargada ? (
        <div className="space-y-3">
          <Skeleton className="h-10 w-full max-w-xl" />
          <Skeleton className="h-64 w-full" />
        </div>
      ) : (
        <Tabs value={pestana} onValueChange={setPestana}>
          <div className="overflow-x-auto pb-1">
            <TabsList>
              <TabsTrigger value="forma">Forma de trabajo</TabsTrigger>
              <TabsTrigger value="mesas">Mesas</TabsTrigger>
              <TabsTrigger value="estaciones">Estaciones</TabsTrigger>
              <TabsTrigger value="personal">Personal</TabsTrigger>
            </TabsList>
          </div>
          <TabsContent value="forma"><FormasTab branchId={branchId} config={config} canEdit={canEdit} /></TabsContent>
          <TabsContent value="mesas"><MesasTab branchId={branchId} config={config} canEdit={canEdit} /></TabsContent>
          <TabsContent value="estaciones"><EstacionesTab branchId={branchId} config={config} canEdit={canEdit} /></TabsContent>
          <TabsContent value="personal"><PersonalTab branchId={branchId} config={config} canEdit={canEdit} /></TabsContent>
        </Tabs>
      )}
    </div>
  );
}
