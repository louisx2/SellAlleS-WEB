'use client';

import { useCallback, useEffect, useState } from 'react';
import { supabase } from '@/lib/supabase/client';
import { useAuth } from '@/context/auth-provider';
import { exigir, useLectura } from '@/hooks/use-lectura';
import { comprasPorResolver, leerCompras } from '@/hooks/use-comprobantes-compra';
import type { ComprobanteCompra } from '@/lib/comprobante-compra';
import { rowToTradeInType } from '@/lib/supabase/mappers';
import { fetchAllRows } from '@/lib/supabase/paginate';
import { sigueDisponible, totalRecibido, type TradeInStatus, type TradeInType } from '@/lib/parte-de-pago';

/** Los tipos de artículo de la empresa, también los inactivos. `activo: false` no lee nada. */
export function useTiposDeRecibido(activo = true) {
  const { appUser } = useAuth();
  const companyId = appUser?.impersonatedCompanyId || appUser?.companyId;
  const { datos, error, loading, reload } = useLectura<TradeInType[]>(activo && companyId ? companyId : '', async () =>
    (exigir(await supabase.from('trade_in_types').select('*').eq('company_id', companyId!).order('position').order('name')) ?? [])
      .map(rowToTradeInType));
  return { tipos: datos ?? [], error, loading, reload };
}

/** Si la empresa recibe vehículos: tiene activo un tipo de artículo marcado así. */
export function useRecibeVehiculos(activo = true): boolean {
  return useTiposDeRecibido(activo).tipos.some((t) => t.isVehicle && t.isActive);
}

/** Los artículos de una venta recién hecha, en el orden en que se escribieron en el cobro. */
export async function idsDeRecibidos(saleId: string): Promise<string[]> {
  const filas = exigir(await supabase.from('trade_ins').select('id').eq('sale_id', saleId).order('position'));
  return (filas ?? []).map((f) => f.id as string);
}

export type Recibido = {
  id: string;
  branchId: string;
  saleId: string;
  customerName?: string;
  typeId?: string;
  typeName: string;
  name: string;
  identifier?: string;
  condition?: string;
  data: Record<string, string | number>;
  /** Lo que se le reconoció al cliente. */
  value: number;
  /** Lo que se acordó; más que `value` si se le descontó el ITBIS o el ISR. */
  agreedValue: number;
  /** De lo descontado, lo que es ISR. */
  isrDescontado: number;
  /** El comprobante de lo recibido en su venta, con su nota. Sin él, la empresa no los lleva. */
  compra?: ComprobanteCompra;
  status: TradeInStatus;
  notes?: string;
  discardReason?: string;
  productId?: string;
  vehicleId?: string;
  createdAt: Date;
  createdByName?: string;
  reviewedByName?: string;
  reviewedAt?: Date;
  /** En venta y todavía aquí. En venta y `false` = ya se vendió o se movió. */
  disponible: boolean;
  /** La primera foto, firmada por una hora. */
  foto?: string;
};

const PAGINA = 50;
const SELECT = '*, customers(name), products(stock, is_active, branch_id), vehicles(status, branch_id), trade_in_photos(path, created_at)';

const aRecibido = (r: any, fotos: Map<string, string>, compras: Map<string, ComprobanteCompra>): Recibido => ({
  id: r.id,
  branchId: r.branch_id,
  saleId: r.sale_id,
  customerName: r.customers?.name ?? undefined,
  typeId: r.type_id ?? undefined,
  typeName: r.type_name,
  name: r.name,
  identifier: r.identifier ?? undefined,
  condition: r.condition ?? undefined,
  data: r.data ?? {},
  value: Number(r.value),
  agreedValue: Number(r.agreed_value ?? r.value),
  isrDescontado: Number(r.isr_descontado ?? 0),
  compra: compras.get(r.purchase_receipt_id),
  status: r.status,
  notes: r.notes ?? undefined,
  discardReason: r.discard_reason ?? undefined,
  productId: r.product_id ?? undefined,
  vehicleId: r.vehicle_id ?? undefined,
  createdAt: new Date(r.created_at),
  createdByName: r.created_by_name ?? undefined,
  reviewedByName: r.reviewed_by_name ?? undefined,
  reviewedAt: r.reviewed_at ? new Date(r.reviewed_at) : undefined,
  // Con id y sin fila: la tapa el permiso de quien mira (p. ej. sin acceso a Vehículos). No se da por vendido.
  disponible: (r.status === 'for_sale' && ((r.vehicle_id && !r.vehicles) || (r.product_id && !r.products))) || sigueDisponible({
    status: r.status,
    branchId: r.branch_id,
    product: r.products ? { stock: Number(r.products.stock), isActive: r.products.is_active, branchId: r.products.branch_id } : undefined,
    vehicle: r.vehicles ? { status: r.vehicles.status, branchId: r.vehicles.branch_id } : undefined,
  }),
  foto: fotos.get(primeraFoto(r) ?? ''),
});

const primeraFoto = (r: any): string | undefined =>
  [...(r.trade_in_photos ?? [])].sort((a: any, b: any) => (a.created_at < b.created_at ? -1 : 1))[0]?.path;

// Lo escrito va entre comillas en el `or` de PostgREST: una coma o un paréntesis no rompe el filtro.
const contiene = (t: string) => `"%${t.replace(/[\\%_]/g, '\\$&').replace(/["\\]/g, '\\$&')}%"`;

/** `comprobante`: los de cualquier estado cuyo comprobante de compra hay que resolver. */
export type FiltroDeRecibidos = TradeInStatus | 'todos' | 'comprobante';

/** Los recibidos de la sucursal activa, de 50 en 50, lo más nuevo primero. */
export function useRecibidos(filtro: { estado: FiltroDeRecibidos; texto: string }) {
  const { appUser } = useAuth();
  const branchId = appUser?.activeBranchId;
  const companyId = appUser?.impersonatedCompanyId || appUser?.companyId;
  const texto = filtro.texto.trim();
  const base = branchId ? `${branchId}|${filtro.estado}|${texto}` : '';
  const [paginas, setPaginas] = useState({ base, n: 1 });
  const n = paginas.base === base ? paginas.n : 1;

  const lista = useLectura(base, async () => {
    let q = supabase.from('trade_ins').select(SELECT, { count: 'exact' }).eq('branch_id', branchId!);
    if (filtro.estado === 'comprobante') {
      const porResolver = (await comprasPorResolver(companyId!)).filter((c) => c.origen === 'venta' && c.sucursalId === branchId);
      // Los ids viajan en la URL: con muchos, primero los más viejos; al resolverlos entran los demás.
      porResolver.sort((a, b) => a.operadoEl.localeCompare(b.operadoEl));
      q = q.in('purchase_receipt_id', [...new Set(porResolver.map((c) => c.id))].slice(0, 100));
    } else if (filtro.estado !== 'todos') q = q.eq('status', filtro.estado);
    if (texto) {
      const clientes = exigir(await supabase.from('customers').select('id').ilike('name', `%${texto.replace(/[\\%_]/g, '\\$&')}%`).limit(100)) ?? [];
      const partes = [`name.ilike.${contiene(texto)}`, `identifier.ilike.${contiene(texto)}`];
      if (clientes.length) partes.push(`customer_id.in.(${clientes.map((c) => c.id).join(',')})`);
      q = q.or(partes.join(','));
    }
    const r = await q.order('created_at', { ascending: false }).order('id').range(0, n * PAGINA - 1);
    const filas = exigir(r) ?? [];
    const rutas = filas.map(primeraFoto).filter((x): x is string => !!x);
    const urls = rutas.length ? (await supabase.storage.from('recibidos').createSignedUrls(rutas, 3600)).data ?? [] : [];
    const fotos = new Map(urls.flatMap((u) => (u.path && u.signedUrl ? [[u.path, u.signedUrl] as const] : [])));
    const ids = new Set(filas.map((f) => f.purchase_receipt_id).filter((x): x is string => !!x));
    const compras = new Map((await leerCompras({ ids: [...ids] })).map((c) => [c.id, c] as const));
    return { items: filas.map((f) => aRecibido(f, fotos, compras)), total: r.count ?? filas.length };
  });

  // Todo lo que está por revisar en la sucursal, sin importar el filtro.
  const porRevisar = useLectura(branchId ?? '', async () => {
    const filas = await fetchAllRows<{ value: number }>((desde, hasta) =>
      supabase.from('trade_ins').select('value').eq('branch_id', branchId!).eq('status', 'received').order('id').range(desde, hasta));
    return { cantidad: filas.length, valor: totalRecibido(filas.map((f) => ({ value: Number(f.value) }))) };
  });

  const { reload: reloadLista } = lista;
  const { reload: reloadTotal } = porRevisar;
  const reload = useCallback(async () => { await Promise.all([reloadLista(), reloadTotal()]); }, [reloadLista, reloadTotal]);

  // «Cargar más» vuelve a leer la misma clave con más filas.
  useEffect(() => { if (n > 1) void reloadLista(); }, [n, reloadLista]);

  const llamar = async (rpc: string, args: Record<string, unknown>) => {
    const datos = exigir(await supabase.rpc(rpc, args));
    await reload();
    return datos;
  };

  return {
    items: lista.datos?.items ?? [],
    total: lista.datos?.total ?? 0,
    error: lista.error,
    loading: lista.loading,
    porRevisar: porRevisar.datos,
    cargarMas: () => setPaginas({ base, n: n + 1 }),
    reload,
    editar: (id: string, p_datos: Record<string, unknown>) => llamar('trade_in_editar', { p_id: id, p_datos }),
    descartar: (id: string, p_motivo: string) => llamar('trade_in_descartar', { p_id: id, p_motivo }),
    ponerEnVenta: (id: string, p_datos: Record<string, unknown>): Promise<{ product_id: string | null; vehicle_id: string | null }> =>
      llamar('trade_in_poner_en_venta', { p_id: id, p_datos }),
  };
}

/** Copia las fotos del artículo a la ficha del vehículo. Devuelve cuántas no pasaron. */
export async function copiarFotosAlVehiculo(companyId: string, tradeInId: string, vehicleId: string): Promise<number> {
  const fotos = exigir(await supabase.from('trade_in_photos').select('path').eq('trade_in_id', tradeInId).order('created_at')) ?? [];
  let fallos = 0;
  for (const { path } of fotos) {
    const destino = `${companyId}/vehiculos/${vehicleId}/${crypto.randomUUID()}.${path.split('.').pop()}`;
    const { error } = await supabase.storage.from('recibidos').copy(path, destino, { destinationBucket: 'motos' });
    const fila = error ? null : await supabase.from('vehicle_photos').insert({ vehicle_id: vehicleId, path: destino });
    if (error || fila?.error) fallos += 1;
  }
  return fallos;
}
