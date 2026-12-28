'use client';

import { supabase } from '@/lib/supabase/client';
import { useAuth } from '@/context/auth-provider';
import { exigir, useLectura } from '@/hooks/use-lectura';
import { rowToTradeInType } from '@/lib/supabase/mappers';
import type { TradeInType } from '@/lib/parte-de-pago';

/** Los tipos de artículo de la empresa, también los inactivos. `activo: false` no lee nada. */
export function useTiposDeRecibido(activo = true) {
  const { appUser } = useAuth();
  const companyId = appUser?.impersonatedCompanyId || appUser?.companyId;
  const { datos, error, loading, reload } = useLectura<TradeInType[]>(activo && companyId ? companyId : '', async () =>
    (exigir(await supabase.from('trade_in_types').select('*').eq('company_id', companyId!).order('position').order('name')) ?? [])
      .map(rowToTradeInType));
  return { tipos: datos ?? [], error, loading, reload };
}

/** Los artículos de una venta recién hecha, en el orden en que se escribieron en el cobro. */
export async function idsDeRecibidos(saleId: string): Promise<string[]> {
  const filas = exigir(await supabase.from('trade_ins').select('id').eq('sale_id', saleId).order('position'));
  return (filas ?? []).map((f) => f.id as string);
}
