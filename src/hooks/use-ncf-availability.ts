'use client';

import { useCallback, useEffect, useState } from 'react';
import { supabase } from '@/lib/supabase/client';
import type { NcfType } from '@/lib/types';

// Tipos de comprobante de venta. Las secuencias incluyen además nota_credito y
// nota_debito, que no se emiten desde el cobro.
const TIPOS_DE_VENTA: NcfType[] = ['consumer', 'fiscal', 'gubernamental', 'regimen_especial'];

/**
 * Tipos que la base podría emitir ahora mismo: espeja el filtro de assign_ncf
 * (activa, con números y sin vencer). Sin esto el cobro ofrece tipos que no
 * tienen secuencia y la venta muere al confirmar — justo lo que no puede pasar
 * en caja. RLS ya limita las filas a la empresa del usuario.
 *
 * `electronica` dice de qué serie contar: una empresa con e-CF activo solo emite
 * de las secuencias E, y una sin él solo de las B (igual que assign_ncf). Sin
 * este filtro las B que le quedaron cargadas harían ofrecer tipos que no tienen
 * secuencia electrónica.
 */
export const useNcfAvailability = (enabled: boolean, electronica = false) => {
  // null mientras no se ha consultado; [] es "consultado y no hay ninguna".
  const [tiposDisponibles, setTiposDisponibles] = useState<NcfType[] | null>(null);
  // ¿Quedan números para el comprobante de compra (E41)? Va aparte: no es un tipo de venta.
  const [hayCompras, setHayCompras] = useState<boolean | null>(null);

  const load = useCallback(async () => {
    if (!enabled) {
      setTiposDisponibles(null);
      setHayCompras(null);
      return;
    }
    const hoy = new Date().toLocaleDateString('en-CA');
    const { data, error } = await supabase
      .from('ncf_sequences')
      .select('tipo, range_to, current_val, expires_at')
      .eq('active', true)
      .eq('electronica', electronica);

    if (error || !data) {
      setTiposDisponibles([]);
      setHayCompras(null);
      return;
    }

    const usables = data
      .filter((s) => s.current_val <= s.range_to && (!s.expires_at || s.expires_at >= hoy))
      .map((s) => s.tipo as NcfType | 'compras');

    setTiposDisponibles(TIPOS_DE_VENTA.filter((t) => usables.includes(t)));
    setHayCompras(usables.includes('compras'));
  }, [enabled, electronica]);

  useEffect(() => { load(); }, [load]);

  return { tiposDisponibles, hayCompras, recargarNcf: load };
};
