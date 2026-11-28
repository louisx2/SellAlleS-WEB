'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import type { DateRange } from 'react-day-picker';
import { supabase } from '@/lib/supabase/client';
import { fetchAllRows } from '@/lib/supabase/paginate';
import { rowToSale } from '@/lib/supabase/mappers';
import { SALE_SELECT } from '@/context/sales-provider';
import type { Sale } from '@/lib/types';

// Ventas de un rango de fechas, de una sucursal o de todas (lo que la RLS deje
// ver). Los reportes no usan el provider de ventas: ese solo trae la sucursal
// activa y PostgREST lo corta en 1000 filas, así que un ranking de un año
// saldría con lo de las últimas semanas. Aquí se pide por páginas.
//
// `conItems` trae las líneas (para el producto estrella); sin ellas la
// consulta es mucho más liviana (cliente estrella, comisiones). `completas`
// trae lo mismo que el provider (líneas, cuotas y e-CF), para las pantallas
// que abren o anulan la venta desde la lista.
export function useVentasPeriodo(opts: {
  rango: DateRange | undefined;
  /** 'all' = todas las que deje ver la RLS; un uuid = esa sucursal; '' = aún no se sabe y no se consulta. */
  branchId: string;
  conItems: boolean;
  completas?: boolean;
  /**
   * Cuando cambia, se vuelve a consultar. Se le pasa la lista del provider para
   * seguirle el paso: el provider recarga con el realtime y tras cada abono o
   * anulación, y el reporte se pone al día con él.
   */
  refrescarCon?: unknown;
}) {
  const { rango, branchId, conItems, completas = false, refrescarCon } = opts;
  const [ventas, setVentas] = useState<Sale[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [version, setVersion] = useState(0);

  const desde = rango?.from;
  const hasta = rango?.to ?? rango?.from;
  // Una fecha inválida (un campo de fecha borrado) cuenta como sin rango.
  const desdeIso = useMemo(() => {
    if (!desde || isNaN(desde.getTime())) return null;
    const d = new Date(desde);
    d.setHours(0, 0, 0, 0);
    return d.toISOString();
  }, [desde]);
  const hastaIso = useMemo(() => {
    if (!hasta || isNaN(hasta.getTime())) return null;
    const d = new Date(hasta);
    d.setHours(23, 59, 59, 999);
    return d.toISOString();
  }, [hasta]);

  // Lo que identifica la consulta. Si cambia, la lista anterior ya no sirve y se
  // muestra que se está cargando; si solo es una recarga (realtime, `recargar`),
  // se cambia en silencio y la pantalla no parpadea.
  const select = completas
    ? SALE_SELECT
    : conItems
      ? '*, sale_items(*), customers(*), branches(name)'
      : '*, customers(*), branches(name)';
  const clave = `${desdeIso}|${hastaIso}|${branchId}|${select}`;
  const claveCargada = useRef<string | null>(null);

  useEffect(() => {
    // Sin rango o sin sucursal no hay nada que pedir; tampoco nada que esperar.
    if (!desdeIso || !hastaIso || !branchId) {
      claveCargada.current = null;
      setVentas([]);
      setError(null);
      setLoading(false);
      return;
    }
    let cancelado = false;
    const esRecarga = claveCargada.current === clave;
    if (!esRecarga) {
      setVentas([]);
      setLoading(true);
      setError(null);
    }
    fetchAllRows((ini, fin) => {
      let q = supabase
        .from('sales')
        .select(select)
        .gte('created_at', desdeIso)
        .lte('created_at', hastaIso)
        .order('created_at', { ascending: false })
        .order('id', { ascending: true })
        .range(ini, fin);
      if (branchId !== 'all') q = q.eq('branch_id', branchId);
      return q;
    })
      .then((filas) => {
        if (cancelado) return;
        setVentas(filas.map(rowToSale));
        setError(null);
        claveCargada.current = clave;
      })
      .catch((e: any) => {
        if (cancelado) return;
        // Si falla una recarga se queda la lista completa que ya había. Si falla
        // la primera, mejor nada que un reporte a medias que parezca completo.
        if (esRecarga) { console.error('No se pudieron recargar las ventas:', e); return; }
        setVentas([]);
        setError(e?.message ?? 'No se pudieron cargar las ventas.');
      })
      .finally(() => {
        if (!cancelado) setLoading(false);
      });
    return () => { cancelado = true; };
    // `select` va dentro de `clave`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [clave, version, refrescarCon]);

  return { ventas, loading, error, recargar: () => setVersion((v) => v + 1) };
}
