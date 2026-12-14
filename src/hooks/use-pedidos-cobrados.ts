'use client';

import { useEffect, useMemo, useState } from 'react';
import type { DateRange } from 'react-day-picker';
import { supabase } from '@/lib/supabase/client';
import { fetchAllRows } from '@/lib/supabase/paginate';
import { hayPartesCobradas, sumaDeVentas } from '@/lib/restaurante-dividir';
import type { PedidoCobrado } from '@/lib/restaurante';

type FilaPedido = {
  id: string;
  staff_id: string | null;
  commission_rate: number | null;
  restaurant_staff: { name: string } | null;
  sales: {
    subtotal: number; total: number; itbis_amount: number; propina_legal: number; returned_total: number | null; returned_subtotal: number | null; returned_itbis: number | null; returned_propina: number | null; cancelled_at: string | null; created_at: string;
  }[] | null;
};

const SIN_CAMARERO = 'Sin camarero';

/** Pedidos del restaurante cobrados en el período, con su venta, para los reportes por
 *  camarero. `branchId` 'all' = todas las que el usuario puede ver. */
export function usePedidosCobrados(rango: DateRange | undefined, branchId: string) {
  const [filas, setFilas] = useState<FilaPedido[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const desde = rango?.from;
  const hasta = rango?.to ?? rango?.from;
  const desdeIso = useMemo(() => {
    if (!desde || isNaN(desde.getTime())) return null;
    const d = new Date(desde); d.setHours(0, 0, 0, 0); return d.toISOString();
  }, [desde]);
  const hastaIso = useMemo(() => {
    if (!hasta || isNaN(hasta.getTime())) return null;
    const d = new Date(hasta); d.setHours(23, 59, 59, 999); return d.toISOString();
  }, [hasta]);

  useEffect(() => {
    if (!desdeIso || !hastaIso || !branchId) { setFilas([]); setError(null); setLoading(false); return; }
    let cancelado = false;
    setLoading(true);
    setError(null);
    fetchAllRows<FilaPedido>((ini, fin) => {
      let q = supabase
        .from('restaurant_orders')
        .select('id, staff_id, commission_rate, restaurant_staff(name), sales(subtotal, total, itbis_amount, propina_legal, returned_total, returned_subtotal, returned_itbis, returned_propina, cancelled_at, created_at)')
        .eq('status', 'paid')
        .gte('paid_at', desdeIso)
        .lte('paid_at', hastaIso)
        .order('paid_at', { ascending: false })
        .order('id', { ascending: true })
        .range(ini, fin);
      if (branchId !== 'all') q = q.eq('branch_id', branchId);
      return q as any;
    })
      .then((f) => { if (!cancelado) setFilas(f); })
      .catch((e: any) => { if (!cancelado) { setFilas([]); setError(e?.message ?? 'No se pudo cargar el reporte.'); } })
      .finally(() => { if (!cancelado) setLoading(false); });
    return () => { cancelado = true; };
  }, [desdeIso, hastaIso, branchId]);

  const pedidos = useMemo(() => {
    const cobrados: (PedidoCobrado & { sale: { propinaLegal: number } })[] = [];
    for (const p of filas) {
      const ventas = p.sales ?? [];
      if (!ventas.length) continue;
      // Una cuenta puede cobrarse en varias partes: es un solo pedido con la suma de las vivas.
      const mapeadas = ventas.map((v) => ({
        cancelled: !!v.cancelled_at,
        // Lo devuelto se resta: el camarero cobra comisión de lo que se quedó.
        totals: {
          subtotal: Number(v.subtotal ?? 0) - Number(v.returned_subtotal ?? 0),
          itbisAmount: Number(v.itbis_amount) - Number(v.returned_itbis ?? 0),
          propinaLegal: Number(v.propina_legal ?? 0) - Number(v.returned_propina ?? 0),
          total: Number(v.total) - Number(v.returned_total ?? 0),
        },
      }));
      const suma = sumaDeVentas(mapeadas);
      cobrados.push({
        staffId: p.staff_id,
        commissionRate: p.commission_rate,
        sale: {
          total: suma.total, itbisAmount: suma.itbisAmount, propinaLegal: suma.propinaLegal,
          cancelled: !hayPartesCobradas(mapeadas),
        },
      });
    }
    return cobrados;
  }, [filas]);

  const nombreDe = useMemo(() => {
    const m = new Map<string, string>();
    for (const p of filas) if (p.staff_id && p.restaurant_staff) m.set(p.staff_id, p.restaurant_staff.name);
    return (staffId: string | null) => (staffId ? m.get(staffId) ?? 'Camarero' : SIN_CAMARERO);
  }, [filas]);

  return { pedidos, nombreDe, loading, error };
}
