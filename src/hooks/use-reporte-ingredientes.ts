'use client';

import { useEffect, useMemo, useState } from 'react';
import type { DateRange } from 'react-day-picker';
import { supabase } from '@/lib/supabase/client';

export interface IngredienteConsumo {
  ingredientId: string;
  nombre: string;
  unidad: string;
  usado: number;
  costo: number;
  existencia: number;
}

/** Consumo de ingredientes del período (RPC reporte_consumo_ingredientes, período [desde, hasta)). */
export function useReporteIngredientes(rango: DateRange | undefined, branchId: string | 'all' | null) {
  const [filas, setFilas] = useState<IngredienteConsumo[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const desde = rango?.from;
  const hasta = rango?.to ?? rango?.from;
  const desdeIso = useMemo(() => {
    if (!desde || isNaN(desde.getTime())) return null;
    const d = new Date(desde); d.setHours(0, 0, 0, 0); return d.toISOString();
  }, [desde]);
  // Hasta es exclusivo: la medianoche del día siguiente al último día elegido.
  const hastaIso = useMemo(() => {
    if (!hasta || isNaN(hasta.getTime())) return null;
    const d = new Date(hasta); d.setHours(0, 0, 0, 0); d.setDate(d.getDate() + 1); return d.toISOString();
  }, [hasta]);

  useEffect(() => {
    if (!desdeIso || !hastaIso || !branchId || branchId === 'all') {
      setFilas([]); setError(null); setLoading(false); return;
    }
    let cancelado = false;
    setFilas([]);
    setLoading(true);
    setError(null);
    (async () => {
      const { data, error: err } = await supabase.rpc('reporte_consumo_ingredientes', {
        p_branch_id: branchId,
        p_desde: desdeIso,
        p_hasta: hastaIso,
      } as any);
      if (cancelado) return;
      if (err) { setFilas([]); setError(err.message ?? 'No se pudo cargar el reporte.'); }
      else {
        setFilas(((data ?? []) as any[]).map((r) => ({
          ingredientId: String(r.ingredient_id),
          nombre: String(r.nombre ?? ''),
          unidad: String(r.unidad ?? 'und'),
          usado: Number(r.usado) || 0,
          costo: Number(r.costo) || 0,
          existencia: Number(r.existencia) || 0,
        })));
      }
      setLoading(false);
    })().catch((e: any) => {
      if (!cancelado) { setFilas([]); setError(e?.message ?? 'No se pudo cargar el reporte.'); setLoading(false); }
    });
    return () => { cancelado = true; };
  }, [desdeIso, hastaIso, branchId]);

  return { filas, loading, error };
}
