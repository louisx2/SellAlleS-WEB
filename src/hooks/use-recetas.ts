'use client';

import { useCallback, useEffect, useState } from 'react';
import { supabase } from '@/lib/supabase/client';
import { fetchAllRows } from '@/lib/supabase/paginate';
import { useAuth } from '@/context/auth-provider';
import type { LineaReceta } from '@/lib/recetas';

export type LineaDeReceta = LineaReceta & { nombre: string; unidad: string; costo: number; archivado: boolean };
export type DestinoReceta = { productId: string } | { optionId: string };

/** Receta de un plato o de una opción, en el orden en que se guardó. Con `null` no lee
 *  nada (quien la usa pasa null con su diálogo cerrado). `loading` es true desde el primer
 *  render con un destino nuevo (o tras `reload`) hasta que llega la respuesta. */
export function useReceta(destino: DestinoReceta | null) {
  const productId = destino && 'productId' in destino ? destino.productId : null;
  const optionId = destino && 'optionId' in destino ? destino.optionId : null;
  const [lineas, setLineas] = useState<LineaDeReceta[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [version, setVersion] = useState(0);
  const reload = useCallback(() => setVersion((v) => v + 1), []);
  // Qué lectura está pedida y cuál ya respondió.
  const pedida = productId ? `p:${productId}:${version}` : optionId ? `o:${optionId}:${version}` : null;
  const [respondida, setRespondida] = useState<string | null>(null);
  const loading = pedida !== null && respondida !== pedida;

  useEffect(() => {
    if (!productId && !optionId) { setLineas([]); setError(null); setRespondida(null); return; }
    const esta = productId ? `p:${productId}:${version}` : `o:${optionId}:${version}`;
    let cancelado = false;
    setError(null);
    (async () => {
      let q = supabase
        .from('recipe_items')
        // La FK se nombra: recipe_items tiene dos hacia products y sin nombre PostgREST responde 300.
        .select('ingredient_id, quantity, position, ingredient:products!recipe_items_ingredient_id_fkey(name, unit, cost, archived_at)');
      q = productId ? q.eq('product_id', productId) : q.eq('option_id', optionId as string);
      const { data, error: err } = await q.order('position', { ascending: true });
      if (cancelado) return;
      if (err) { setError(err.message); setRespondida(esta); return; }
      setLineas((data ?? []).map((r: any) => ({
        ingredienteId: r.ingredient_id as string,
        cantidad: Number(r.quantity),
        nombre: r.ingredient?.name ?? '',
        unidad: r.ingredient?.unit ?? 'und',
        costo: Number(r.ingredient?.cost ?? 0),
        archivado: !!r.ingredient?.archived_at,
      })));
      setRespondida(esta);
    })().catch((e: any) => { if (!cancelado) { setError(e?.message ?? 'No se pudo leer la receta.'); setRespondida(esta); } });
    return () => { cancelado = true; };
  }, [productId, optionId, version]);

  return { lineas, loading, error, reload };
}

export type RecetasDeSucursal = { recetas: Map<string, LineaReceta[]>; ingredientes: Set<string> };

const SIN_RECETAS: RecetasDeSucursal = { recetas: new Map(), ingredientes: new Set() };

/** Para el POS: las recetas de plato de la empresa (por producto) y todos los
 *  ingredientes, también los de las opciones. Una consulta al montar, sin embed hacia
 *  products (no hace falta la FK), filtrada por la empresa (un super admin ve todas por
 *  RLS). Si falla, queda vacío y el POS sigue como sin recetas: la venta nunca se cae
 *  por ingredientes, solo no se pregunta. */
export function useRecetasDeSucursal(): RecetasDeSucursal {
  const { appUser } = useAuth();
  const companyId = appUser?.companyId;
  const [estado, setEstado] = useState<RecetasDeSucursal>(SIN_RECETAS);

  useEffect(() => {
    setEstado(SIN_RECETAS);
    if (!companyId) return;
    let cancelado = false;
    // Por páginas: PostgREST corta en 1,000 filas sin avisar.
    fetchAllRows<{ product_id: string | null; ingredient_id: string; quantity: number | string }>((desde, hasta) =>
      supabase.from('recipe_items').select('product_id, ingredient_id, quantity')
        .eq('company_id', companyId).order('id').range(desde, hasta))
      .then((filas) => {
        if (cancelado || filas.length === 0) return;
        const recetas = new Map<string, LineaReceta[]>();
        const ingredientes = new Set<string>();
        for (const f of filas) {
          ingredientes.add(f.ingredient_id);
          if (!f.product_id) continue; // línea de una opción: solo cuenta como ingrediente
          const lineas = recetas.get(f.product_id) ?? [];
          lineas.push({ ingredienteId: f.ingredient_id, cantidad: Number(f.quantity) });
          recetas.set(f.product_id, lineas);
        }
        setEstado({ recetas, ingredientes });
      })
      .catch(() => { /* sin recetas: el POS sigue como hoy */ });
    return () => { cancelado = true; };
  }, [companyId]);

  return estado;
}
