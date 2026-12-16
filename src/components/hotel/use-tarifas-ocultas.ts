'use client';

import { useEffect } from 'react';
import { useAuth } from '@/context/auth-provider';
import { useModules } from '@/context/modules-provider';
import { exigir, useLectura } from '@/hooks/use-lectura';
import { supabase } from '@/lib/supabase/client';
import { useRealtimeReload } from '@/lib/use-realtime-reload';

const NINGUNA: Set<string> = new Set();

/** Los artículos de las tarifas del Hotel de la sucursal activa (por `productId`), que no se
 *  ofrecen para vender: la habitación se cobra desde su estadía, y la base rechaza lo demás.
 *  Vacío, y sin consultar nada, con el módulo apagado. */
export function useTarifasOcultasEnPos(): Set<string> {
  const { appUser } = useAuth();
  const { isModuleEnabled } = useModules();
  const branchId = isModuleEnabled('hotel') ? appUser?.activeBranchId ?? '' : '';

  const { datos, error, reload } = useLectura(branchId, async () => {
    const filas = exigir(await supabase.from('hotel_rates').select('product_id').eq('branch_id', branchId));
    return new Set((filas ?? []).map((f) => f.product_id as string));
  });
  // Una lectura fallida no avisa a nadie en pantalla, pero tampoco se queda callada.
  useEffect(() => { if (error) console.error('Hotel: no se pudieron leer las tarifas', error); }, [error]);
  // Una tarifa nueva crea su artículo, y el POS abierto lo recibe en vivo: hay que esconderlo.
  useRealtimeReload(branchId ? 'products' : [], reload);

  return datos ?? NINGUNA;
}
