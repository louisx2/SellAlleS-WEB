'use client';

import { useEffect, useMemo, useState } from 'react';
import type { DateRange } from 'react-day-picker';
import { supabase } from '@/lib/supabase/client';
import { fetchAllRows } from '@/lib/supabase/paginate';
import { pedidosCobrados } from '@/lib/restaurante-dividir';
import { propinaDeHabitaciones } from '@/lib/restaurante';

type FilaPedido = {
  id: string;
  staff_id: string | null;
  commission_rate: number | null;
  restaurant_staff: { name: string } | null;
  sales: Record<string, unknown>[] | null;
  restaurant_room_sales: Record<string, unknown>[] | null;
};

const MONTOS = 'subtotal, total, itbis_amount, propina_legal, returned_total, returned_subtotal, returned_itbis, returned_propina';

/** El rango elegido como instantes: del primer segundo del primer día al último del último. */
function useRangoIso(rango: DateRange | undefined) {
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
  return { desdeIso, hastaIso };
}

const SIN_CAMARERO = 'Sin camarero';

/** Pedidos del restaurante cobrados en el período, con su venta, para los reportes por
 *  camarero. `branchId` 'all' = todas las que el usuario puede ver. */
export function usePedidosCobrados(rango: DateRange | undefined, branchId: string) {
  const [filas, setFilas] = useState<FilaPedido[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const { desdeIso, hastaIso } = useRangoIso(rango);

  useEffect(() => {
    if (!desdeIso || !hastaIso || !branchId) { setFilas([]); setError(null); setLoading(false); return; }
    let cancelado = false;
    setLoading(true);
    setError(null);
    fetchAllRows<FilaPedido>((ini, fin) => {
      let q = supabase
        .from('restaurant_orders')
        // Con sus ventas del Restaurante y, si se cobró con la habitación, lo suyo de esa factura.
        .select(`id, staff_id, commission_rate, restaurant_staff(name), sales(${MONTOS}, cancelled_at, created_at), restaurant_room_sales(${MONTOS}, sales(cancelled_at, created_at))`)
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

  const pedidos = useMemo(() => pedidosCobrados(filas), [filas]);

  const nombreDe = useMemo(() => {
    const m = new Map<string, string>();
    for (const p of filas) if (p.staff_id && p.restaurant_staff) m.set(p.staff_id, p.restaurant_staff.name);
    return (staffId: string | null) => (staffId ? m.get(staffId) ?? 'Camarero' : SIN_CAMARERO);
  }, [filas]);

  return { pedidos, nombreDe, loading, error };
}

/** El 10 % cobrado en habitaciones (Hotel) en el período, sin el de los pedidos. Las facturas de
 *  Hotel son las que tienen líneas de Hotel: las de una estadía y las de un depósito. Con
 *  `activo` en false no se consulta nada. */
export function usePropinaDeHabitaciones(rango: DateRange | undefined, branchId: string, activo: boolean) {
  // Lo leído, con la consulta a la que responde: lo de otro período no se enseña.
  const [leido, setLeido] = useState({ clave: '', monto: 0, error: false });
  const { desdeIso, hastaIso } = useRangoIso(rango);
  const clave = activo && desdeIso && hastaIso && branchId ? `${desdeIso}|${hastaIso}|${branchId}` : '';

  useEffect(() => {
    // Al cambiar el período o la sucursal no se queda el monto anterior a la vista.
    setLeido({ clave: '', monto: 0, error: false });
    if (!clave) return;
    let cancelado = false;
    fetchAllRows<any>((ini, fin) => {
      let q = supabase
        .from('sales')
        .select('id, propina_legal, returned_propina, sale_items!inner(hotel_charge_id), restaurant_room_sales(propina_legal, returned_propina)')
        .not('sale_items.hotel_charge_id', 'is', null)
        .is('cancelled_at', null)
        .gt('propina_legal', 0)
        .gte('created_at', desdeIso)
        .lte('created_at', hastaIso)
        .order('created_at', { ascending: false })
        .order('id', { ascending: true })
        .range(ini, fin);
      if (branchId !== 'all') q = q.eq('branch_id', branchId);
      return q as any;
    })
      .then((ventas) => { if (!cancelado) setLeido({ clave, monto: propinaDeHabitaciones(ventas), error: false }); })
      .catch((e: any) => {
        if (cancelado) return;
        console.error('No se pudo leer el 10 % de las habitaciones:', e);
        setLeido({ clave, monto: 0, error: true });
      });
    return () => { cancelado = true; };
    // `desdeIso`, `hastaIso` y `branchId` van dentro de `clave`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [clave]);

  const alDia = !!clave && leido.clave === clave;
  return { monto: alDia ? leido.monto : 0, error: alDia && leido.error, loading: !!clave && !alDia };
}
