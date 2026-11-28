'use client';

import { useEffect, useState } from 'react';
import { useSales, fetchSale } from '@/context/sales-provider';
import type { Sale } from '@/lib/types';

/**
 * Una venta por su id: la del provider si la tiene y, si no, de la base. El
 * provider solo trae las 1,000 más recientes de la sucursal (más las abiertas),
 * así que el recibo de una venta vieja daba "Venta no encontrada".
 *
 * La copia de la base se vuelve a pedir cada vez que el provider recarga, que es
 * lo que pasa tras anular, abonar o reemitir: así no se queda vieja.
 */
export function useVenta(saleId: string): { sale: Sale | undefined; buscando: boolean } {
  const { sales, financingSales } = useSales();
  const enLista = sales.find((s) => s.id === saleId) ?? financingSales.find((s) => s.id === saleId);
  const estaEnLista = !!enLista;
  // undefined = no se ha buscado; null = se buscó y no está.
  const [deLaBase, setDeLaBase] = useState<Sale | null | undefined>(undefined);

  useEffect(() => {
    if (!saleId || estaEnLista) { setDeLaBase(undefined); return; }
    let cancelado = false;
    fetchSale(saleId)
      .then((v) => { if (!cancelado) setDeLaBase(v); })
      .catch(() => { if (!cancelado) setDeLaBase(null); });
    return () => { cancelado = true; };
  }, [saleId, estaEnLista, sales]);

  return {
    sale: enLista ?? deLaBase ?? undefined,
    buscando: !!saleId && !estaEnLista && deLaBase === undefined,
  };
}
