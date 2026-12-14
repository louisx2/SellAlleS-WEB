'use client';

import { useCallback, useEffect, useState } from 'react';
import { supabase } from '@/lib/supabase/client';
import type { LineaReceta } from '@/lib/recetas';

export type LineaDeReceta = LineaReceta & { nombre: string; unidad: string; costo: number; archivado: boolean };
export type DestinoReceta = { productId: string } | { optionId: string };

/** Receta de un plato o de una opción, en el orden en que se guardó. */
export function useReceta(destino: DestinoReceta | null) {
  const productId = destino && 'productId' in destino ? destino.productId : null;
  const optionId = destino && 'optionId' in destino ? destino.optionId : null;
  const [lineas, setLineas] = useState<LineaDeReceta[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [version, setVersion] = useState(0);
  const reload = useCallback(() => setVersion((v) => v + 1), []);

  useEffect(() => {
    if (!productId && !optionId) { setLineas([]); setError(null); setLoading(false); return; }
    let cancelado = false;
    setLoading(true);
    setError(null);
    (async () => {
      let q = supabase
        .from('recipe_items')
        // La FK se nombra: recipe_items tiene dos hacia products y sin nombre PostgREST responde 300.
        .select('ingredient_id, quantity, position, ingredient:products!recipe_items_ingredient_id_fkey(name, unit, cost, archived_at)');
      q = productId ? q.eq('product_id', productId) : q.eq('option_id', optionId as string);
      const { data, error: err } = await q.order('position', { ascending: true });
      if (cancelado) return;
      if (err) { setError(err.message); setLoading(false); return; }
      setLineas((data ?? []).map((r: any) => ({
        ingredienteId: r.ingredient_id as string,
        cantidad: Number(r.quantity),
        nombre: r.ingredient?.name ?? '',
        unidad: r.ingredient?.unit ?? 'und',
        costo: Number(r.ingredient?.cost ?? 0),
        archivado: !!r.ingredient?.archived_at,
      })));
      setLoading(false);
    })().catch((e: any) => { if (!cancelado) { setError(e?.message ?? 'No se pudo leer la receta.'); setLoading(false); } });
    return () => { cancelado = true; };
  }, [productId, optionId, version]);

  return { lineas, loading, error, reload };
}
