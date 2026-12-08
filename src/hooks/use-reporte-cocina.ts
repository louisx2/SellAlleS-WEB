'use client';

import { useEffect, useMemo, useState } from 'react';
import type { DateRange } from 'react-day-picker';
import { supabase } from '@/lib/supabase/client';
import { deReporteCocina, type ReporteCocina } from '@/lib/restaurante-reportes';

/** Reporte «Cocina» del período (RPC restaurante_reporte_cocina). `branchId` 'all' = todas las que el usuario ve. */
export function useReporteCocina(rango: DateRange | undefined, branchId: string | 'all' | null) {
  const [reporte, setReporte] = useState<ReporteCocina | null>(null);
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
    if (!desdeIso || !hastaIso || !branchId) { setReporte(null); setError(null); setLoading(false); return; }
    let cancelado = false;
    // Lo del período anterior no se queda en pantalla mientras carga el nuevo.
    setReporte(null);
    setLoading(true);
    setError(null);
    (async () => {
      const { data, error: err } = await supabase.rpc('restaurante_reporte_cocina', {
        p_branch_id: branchId === 'all' ? null : branchId,
        p_desde: desdeIso,
        p_hasta: hastaIso,
      } as any);
      if (cancelado) return;
      if (err) { setReporte(null); setError(err.message ?? 'No se pudo cargar el reporte.'); }
      else setReporte(deReporteCocina(data));
      setLoading(false);
    })().catch((e: any) => {
      if (!cancelado) { setReporte(null); setError(e?.message ?? 'No se pudo cargar el reporte.'); setLoading(false); }
    });
    return () => { cancelado = true; };
  }, [desdeIso, hastaIso, branchId]);

  return { reporte, loading, error };
}
