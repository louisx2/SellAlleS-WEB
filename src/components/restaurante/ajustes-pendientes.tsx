'use client';

import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import type { useRestauranteConfig } from '@/hooks/use-restaurante';

/** En lugar de lo que depende de los ajustes de la sucursal mientras no se han leído:
 *  con los de fábrica la cuenta saldría sin el 10 %. */
export function AjustesPendientes({ config }: { config: ReturnType<typeof useRestauranteConfig> }) {
  if (!config.settingsError) return <Skeleton className="h-16 w-full" />;
  return (
    <div role="alert" className="flex flex-wrap items-center justify-between gap-2 text-sm">
      <span className="text-destructive">No se pudo leer la configuración del restaurante.</span>
      <Button variant="outline" size="sm" onClick={() => void config.reload()}>Reintentar</Button>
    </div>
  );
}
