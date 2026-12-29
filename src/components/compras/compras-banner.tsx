'use client';

import { useCallback, useState } from 'react';
import Link from 'next/link';
import { AlertTriangle } from 'lucide-react';
import { useAlDia } from '@/components/ecf/ecf-problemas-banner';
import { Button } from '@/components/ui/button';
import { useBranches } from '@/context/branch-provider';
import { comprasPorResolver, type CompraPorResolver } from '@/hooks/use-comprobantes-compra';
import { avisoDePendientes } from '@/lib/comprobante-compra';
import { hoyLocal } from '@/lib/subscription-status';

/** Los comprobantes de compra que alguien tiene que resolver: los que la DGII devolvió o no
 *  salieron, siempre; los pendientes, al acercarse el fin de mes. */
export function ComprasBanner({ companyId, branchId }: { companyId?: string; branchId?: string }) {
  const { branches } = useBranches();
  const [compras, setCompras] = useState<CompraPorResolver[]>([]);

  const contar = useCallback(async () => {
    if (!companyId) return;
    try { setCompras(await comprasPorResolver(companyId)); } catch { /* se queda lo último que se leyó */ }
  }, [companyId]);
  useAlDia(contar);

  const problemas = compras.filter((c) => !c.pendiente);
  const pendientes = compras.filter((c) => c.pendiente);
  const deLosPendientes = avisoDePendientes(pendientes.map((c) => c.operadoEl), hoyLocal());
  if (problemas.length === 0 && !deLosPendientes) return null;

  const avisadas = deLosPendientes ? compras : problemas;
  // Recibidos muestra la sucursal activa: sin decirlo, uno de otra sucursal no se encontraría.
  const otras = branches.filter((b) => b.id !== branchId && avisadas.some((c) => c.sucursalId === b.id)).map((b) => b.name);
  const n = problemas.length;

  return (
    <div
      role="status"
      className="mb-4 flex flex-col gap-3 rounded-lg border border-amber-300 bg-amber-50 p-3 text-amber-950 dark:border-amber-900 dark:bg-amber-950/50 dark:text-amber-100 sm:flex-row sm:items-center"
    >
      <AlertTriangle className="hidden h-5 w-5 shrink-0 text-amber-600 dark:text-amber-400 sm:block" />
      <div className="min-w-0 flex-1 text-sm">
        {n > 0 && <p className="font-semibold">{n === 1 ? 'Hay 1 comprobante de compra que no salió bien.' : `Hay ${n} comprobantes de compra que no salieron bien.`}</p>}
        {deLosPendientes && <p className="font-semibold">{deLosPendientes}</p>}
        {otras.length > 0 && <p className="opacity-90">Cambia de sucursal para ver los de: {otras.join(', ')}.</p>}
      </div>
      <Button asChild size="sm" className="bg-amber-500 text-white hover:bg-amber-600 sm:flex-none">
        <Link href="/recibidos?comprobante=pendiente">Ver en Recibidos</Link>
      </Button>
    </div>
  );
}
