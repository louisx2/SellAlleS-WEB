'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import type { DateRange } from 'react-day-picker';
import { supabase } from '@/lib/supabase/client';
import { fetchAllRows, fetchAllByIds } from '@/lib/supabase/paginate';
import { rowToSale } from '@/lib/supabase/mappers';
import { useSales } from '@/context/sales-provider';
import { useAuth } from '@/context/auth-provider';
import { useVentasPeriodo } from '@/hooks/use-ventas-periodo';
import {
  ABONO_COBRADO_SELECT, rowToAbonoCobrado, repartoDeAbono, type AbonoCobrado,
} from '@/lib/ganancia-realizada';
import type { Sale } from '@/lib/types';
import { ventaNeta } from '@/lib/devolucion';

/**
 * Lo que hace falta para la ganancia según se cobra de un rango, en la sucursal
 * activa: las ventas y los abonos. La usan el reporte de Ganancias y el panel
 * general de Reportes, para que los dos den la misma ganancia del mismo período.
 *
 * Las ventas se piden a la base en tres grupos (el provider solo trae las 1,000
 * más recientes):
 *  1. las hechas en el rango (cantidades, y las de contado se cobran ese día);
 *  2. las de cualquier fecha que recibieron un abono en el rango: el abono de
 *     hoy puede ser de una venta de hace meses;
 *  3. las abiertas, para lo que falta por cobrar (vienen completas del provider).
 * Todo se recarga cuando el provider recarga (una venta, un abono, una anulación).
 */
export function useVentasDeGanancia(rango: DateRange | undefined) {
  const { sales: provider, financingSales } = useSales();
  const { appUser } = useAuth();
  const activeBranchId = appUser?.activeBranchId;
  const sucursal = appUser?.branch;

  // Abonos vigentes de la empresa: dicen cuándo se cobró cada pedazo de las
  // ventas a crédito y financiadas.
  const [abonos, setAbonos] = useState<AbonoCobrado[]>([]);
  useEffect(() => {
    let cancelado = false;
    fetchAllRows((desde, hasta) =>
      supabase
        .from('credit_payments')
        .select(ABONO_COBRADO_SELECT)
        .is('voided_at', null)
        .order('id', { ascending: true })
        .range(desde, hasta)
    )
      .then((filas) => { if (!cancelado) setAbonos(filas.map(rowToAbonoCobrado)); })
      // Sin abonos, lo cobrado de cada venta a plazos cae el día de la venta:
      // se pierde la fecha del cobro, no el monto.
      .catch(() => { if (!cancelado) setAbonos([]); });
    return () => { cancelado = true; };
  }, [provider]);

  const enRango = useCallback(
    (d: Date) => {
      if (!rango?.from) return true;
      const desde = new Date(rango.from);
      desde.setHours(0, 0, 0, 0);
      const hasta = rango.to ? new Date(rango.to) : new Date(rango.from);
      hasta.setHours(23, 59, 59, 999);
      return d >= desde && d <= hasta;
    },
    [rango]
  );

  // 1. Las del rango.
  const { ventas: ventasDelRango, loading: cargando, error: errorRango } = useVentasPeriodo({
    rango, branchId: activeBranchId ?? '', conItems: true, refrescarCon: provider,
  });

  // 3. Las abiertas propias (sin las del pool compartido, que son de otra sucursal).
  const abiertasPropias = useMemo(
    () => financingSales.filter((s) => s.branchId === sucursal),
    [financingSales, sucursal]
  );

  // 2. Las que recibieron abonos en el rango y no llegaron por los otros caminos.
  const faltanKey = useMemo(() => {
    // Sin rango no se consulta nada (tampoco las ventas del rango).
    if (!rango?.from) return '';
    const yaEstan = new Set<string>();
    ventasDelRango.forEach((s) => yaEstan.add(s.id));
    abiertasPropias.forEach((s) => yaEstan.add(s.id));
    const faltan = new Set<string>();
    for (const a of abonos) {
      if (!enRango(a.date)) continue;
      for (const p of repartoDeAbono(a)) if (!yaEstan.has(p.saleId)) faltan.add(p.saleId);
    }
    return Array.from(faltan).sort().join(',');
  }, [abonos, enRango, ventasDelRango, abiertasPropias, rango?.from]);

  const [ventasAbonadas, setVentasAbonadas] = useState<Sale[]>([]);
  const [errorAbonadas, setErrorAbonadas] = useState<string | null>(null);
  useEffect(() => {
    const ids = faltanKey.split(',').filter(Boolean);
    if (!activeBranchId || ids.length === 0) { setVentasAbonadas([]); setErrorAbonadas(null); return; }
    let cancelado = false;
    fetchAllByIds(ids, (lote, desde, hasta) =>
      supabase
        .from('sales')
        .select('*, sale_items(*), customers(*), branches(name)')
        .in('id', lote)
        .eq('branch_id', activeBranchId)
        .order('id', { ascending: true })
        .range(desde, hasta)
    )
      .then((filas) => { if (!cancelado) { setVentasAbonadas(filas.map(rowToSale)); setErrorAbonadas(null); } })
      .catch((e: any) => {
        if (!cancelado) { setVentasAbonadas([]); setErrorAbonadas(e?.message ?? 'No se pudieron cargar las ventas abonadas.'); }
      });
    return () => { cancelado = true; };
  }, [faltanKey, activeBranchId, provider]);

  // Las tres juntas, sin repetir. Las anuladas no cuentan como ingreso ni como costo; las demás van sin lo devuelto.
  const ventas = useMemo(() => {
    const porId = new Map<string, Sale>();
    for (const s of [...ventasAbonadas, ...abiertasPropias, ...ventasDelRango]) porId.set(s.id, s);
    return Array.from(porId.values()).filter((s) => !s.cancelledAt).map(ventaNeta);
  }, [ventasAbonadas, abiertasPropias, ventasDelRango]);

  return { ventas, abonos, enRango, cargando, error: errorRango ?? errorAbonadas };
}
