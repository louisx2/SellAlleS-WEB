'use client';

// Datos del Restaurante por sucursal. Los cuatro hooks leen por tabla (la RLS
// decide qué se ve); lo que escribe va por restaurante-api.ts (RPC).
import { useCallback, useEffect, useState } from 'react';
import { supabase } from '@/lib/supabase/client';
import { useRealtimeReload } from '@/lib/use-realtime-reload';
import { fechaDeNegocio, pedidoActivo } from '@/lib/restaurante';
import {
  defaultRestaurantSettings, rowToKitchenTicket, rowToOptionGroup, rowToProduct,
  rowToRestaurantOrder, rowToRestaurantOrderItem, rowToRestaurantPlace, rowToRestaurantSettings,
  rowToRestaurantStaff, rowToRestaurantStation, rowToRestaurantZone,
} from '@/lib/supabase/mappers';
import type {
  KitchenTicket, OptionGroup, Product, RestaurantOrder, RestaurantOrderItem, RestaurantPlace,
  RestaurantSettings, RestaurantStaff, RestaurantStation, RestaurantZone,
} from '@/lib/types';

const AYER_MS = 86_400_000;

/** Configuración de la sucursal. Sin fila de settings valen los valores por defecto. */
export function useRestauranteConfig(branchId: string) {
  const [settings, setSettings] = useState<RestaurantSettings>(() => defaultRestaurantSettings(branchId));
  const [zones, setZones] = useState<RestaurantZone[]>([]);
  const [places, setPlaces] = useState<RestaurantPlace[]>([]);
  const [stations, setStations] = useState<RestaurantStation[]>([]);
  const [staff, setStaff] = useState<RestaurantStaff[]>([]);
  const [loading, setLoading] = useState(true);

  const reload = useCallback(async () => {
    if (!branchId) {
      setSettings(defaultRestaurantSettings(''));
      setZones([]); setPlaces([]); setStations([]); setStaff([]);
      setLoading(false);
      return;
    }
    const [s, z, p, st, sf] = await Promise.all([
      supabase.from('restaurant_settings').select('*').eq('branch_id', branchId).maybeSingle(),
      supabase.from('restaurant_zones').select('*').eq('branch_id', branchId).order('position').order('id'),
      supabase.from('restaurant_places').select('*').eq('branch_id', branchId).order('position').order('id'),
      supabase.from('restaurant_stations').select('*').eq('branch_id', branchId).order('position').order('id'),
      supabase.from('restaurant_staff').select('*').eq('branch_id', branchId).order('position').order('id'),
    ]);
    setSettings(s.data ? rowToRestaurantSettings(s.data) : defaultRestaurantSettings(branchId));
    setZones((z.data ?? []).map(rowToRestaurantZone));
    setPlaces((p.data ?? []).map(rowToRestaurantPlace));
    setStations((st.data ?? []).map(rowToRestaurantStation));
    setStaff((sf.data ?? []).map(rowToRestaurantStaff));
    setLoading(false);
  }, [branchId]);

  useEffect(() => { setLoading(true); void reload(); }, [reload]);

  return { settings, zones, places, stations, staff, loading, reload };
}

/** Pedidos de hoy y de ayer que siguen activos (abiertos, pagados con platos por entregar, o pagados con la venta anulada). */
export function usePedidos(branchId: string) {
  const [orders, setOrders] = useState<RestaurantOrder[]>([]);
  const [itemsByOrder, setItemsByOrder] = useState<Map<string, RestaurantOrderItem[]>>(new Map());
  const [loading, setLoading] = useState(true);

  const reload = useCallback(async () => {
    if (!branchId) { setOrders([]); setItemsByOrder(new Map()); setLoading(false); return; }
    const desde = fechaDeNegocio(new Date(Date.now() - AYER_MS));
    const { data, error } = await supabase
      .from('restaurant_orders')
      .select('*, sales(id, date, cancelled_at)')
      .eq('branch_id', branchId)
      .in('status', ['open', 'paid'])
      .gte('business_date', desde)
      .order('business_date', { ascending: false })
      .order('number', { ascending: false });
    if (error) { setLoading(false); return; }
    const todos = (data ?? []).map(rowToRestaurantOrder);

    const ids = todos.map((o) => o.id);
    const porPedido = new Map<string, RestaurantOrderItem[]>();
    if (ids.length > 0) {
      const { data: platos } = await supabase
        .from('restaurant_order_items')
        .select('*')
        .in('order_id', ids)
        .order('created_at')
        .order('id');
      for (const r of platos ?? []) {
        const it = rowToRestaurantOrderItem(r);
        const lista = porPedido.get(it.orderId);
        if (lista) lista.push(it); else porPedido.set(it.orderId, [it]);
      }
    }
    // Un pedido cobrado cuya venta se anuló sigue a la vista aunque ya se haya
    // entregado todo: desde aquí se abre de nuevo para cobrarlo.
    const activos = todos.filter((o) =>
      pedidoActivo(o, porPedido.get(o.id) ?? []) || (o.status === 'paid' && o.saleCancelled === true));
    const vivos = new Map<string, RestaurantOrderItem[]>();
    for (const o of activos) vivos.set(o.id, porPedido.get(o.id) ?? []);
    setOrders(activos);
    setItemsByOrder(vivos);
    setLoading(false);
  }, [branchId]);

  useEffect(() => { setLoading(true); void reload(); }, [reload]);
  useRealtimeReload('restaurant_orders', reload);
  useRealtimeReload('restaurant_order_items', reload);

  return { orders, itemsByOrder, loading, reload };
}

export type TicketDeCocina = KitchenTicket & { order: RestaurantOrder; item: RestaurantOrderItem };

/** Tickets de la cocina (en cocina y listos aún sin entregar). `stationId` null = todas las estaciones. */
export function useCocina(branchId: string, stationId: string | null) {
  const [tickets, setTickets] = useState<TicketDeCocina[]>([]);
  const [loading, setLoading] = useState(true);

  const reload = useCallback(async () => {
    if (!branchId) { setTickets([]); setLoading(false); return; }
    let q = supabase
      .from('restaurant_kitchen_tickets')
      .select('*, restaurant_order_items!inner(*), restaurant_orders!inner(*, sales(id, date, cancelled_at))')
      .eq('branch_id', branchId)
      .order('sent_at')
      .order('id');
    if (stationId) q = q.eq('station_id', stationId);
    const { data, error } = await q;
    if (error) { setLoading(false); return; }
    const lista: TicketDeCocina[] = [];
    for (const r of (data ?? []) as any[]) {
      const item = rowToRestaurantOrderItem(r.restaurant_order_items);
      const order = rowToRestaurantOrder(r.restaurant_orders);
      // La cocina solo ve lo vivo: un plato entregado o anulado, o un pedido cancelado, ya no.
      if (item.status === 'delivered' || item.status === 'void' || order.status === 'cancelled') continue;
      lista.push({ ...rowToKitchenTicket(r), order, item });
    }
    setTickets(lista);
    setLoading(false);
  }, [branchId, stationId]);

  useEffect(() => { setLoading(true); void reload(); }, [reload]);
  // El estado del plato vive en restaurant_order_items y el del pedido en
  // restaurant_orders: entregar o cobrar no toca el ticket.
  useRealtimeReload('restaurant_kitchen_tickets', reload);
  useRealtimeReload('restaurant_order_items', reload);
  useRealtimeReload('restaurant_orders', reload);

  return { tickets, loading, reload };
}

export type PlatoDelMenu = {
  product: Product;
  menu: { isAvailable: boolean; soldOutOn: string | null; position: number };
  groups: OptionGroup[];
};

/** Menú de la sucursal: los productos que se ofrecen, con sus grupos de opciones. */
export function useMenuDeHoy(branchId: string) {
  const [items, setItems] = useState<PlatoDelMenu[]>([]);
  const [loading, setLoading] = useState(true);

  const reload = useCallback(async () => {
    if (!branchId) { setItems([]); setLoading(false); return; }
    const { data, error } = await supabase
      .from('restaurant_menu_items')
      .select('is_available, sold_out_on, position, products(*, product_option_groups(*, product_options(*)))')
      .eq('branch_id', branchId)
      .order('position')
      .order('id');
    if (error) { setLoading(false); return; }
    const lista: PlatoDelMenu[] = [];
    for (const r of (data ?? []) as any[]) {
      if (!r.products) continue;
      const grupos = ((r.products.product_option_groups ?? []) as any[])
        .map(rowToOptionGroup)
        .sort((a, b) => a.position - b.position);
      lista.push({
        product: rowToProduct(r.products),
        menu: { isAvailable: r.is_available !== false, soldOutOn: r.sold_out_on ?? null, position: Number(r.position ?? 0) },
        groups: grupos,
      });
    }
    setItems(lista);
    setLoading(false);
  }, [branchId]);

  useEffect(() => { setLoading(true); void reload(); }, [reload]);
  useRealtimeReload('restaurant_menu_items', reload);
  useRealtimeReload('product_options', reload);

  return { items, loading, reload };
}
