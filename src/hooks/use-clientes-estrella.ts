'use client';

import { useEffect, useState } from 'react';
import { supabase } from '@/lib/supabase/client';
import { fetchAllRows } from '@/lib/supabase/paginate';
import { rowToSale } from '@/lib/supabase/mappers';
import { useSales } from '@/context/sales-provider';
import { useAuth } from '@/context/auth-provider';
import { DIAS_ESTRELLA, haceDias, idsClientesEstrella } from '@/lib/estrellas';

/**
 * Los clientes con estrella de la sucursal activa: los que más compraron en los
 * últimos DIAS_ESTRELLA días. Se piden a la base con solo las columnas que hacen
 * falta, porque el provider se corta en 1,000 ventas y en una sucursal con mucho
 * movimiento eso no cubre los 90 días. Se recalcula cuando el provider recarga.
 */
export function useClientesEstrella(): Set<string> {
  const { sales } = useSales();
  const { appUser } = useAuth();
  const branchId = appUser?.activeBranchId;
  const [ids, setIds] = useState<Set<string>>(() => new Set());

  useEffect(() => {
    if (!branchId) { setIds(new Set()); return; }
    let cancelado = false;
    const desde = haceDias(DIAS_ESTRELLA).toISOString();
    fetchAllRows((ini, fin) => supabase
      .from('sales')
      .select('id, customer_id, total, returned_total, created_at, cancelled_at, customers(name)')
      .eq('branch_id', branchId)
      .gte('created_at', desde)
      .order('created_at', { ascending: false })
      .order('id', { ascending: true })
      .range(ini, fin))
      .then((filas) => { if (!cancelado) setIds(idsClientesEstrella(filas.map(rowToSale))); })
      // Sin la consulta, lo que haya en el provider: la estrella es un adorno.
      .catch(() => { if (!cancelado) setIds(idsClientesEstrella(sales)); });
    return () => { cancelado = true; };
  }, [branchId, sales]);

  return ids;
}
