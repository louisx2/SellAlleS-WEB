'use client';

// Datos del Restaurante por sucursal. Los cuatro hooks leen por tabla (la RLS
// decide qué se ve); lo que escribe va por restaurante-api.ts (RPC).
import { useCallback, useEffect, useRef, useState } from 'react';
import { supabase } from '@/lib/supabase/client';
import { fetchAllByIds, fetchAllRows } from '@/lib/supabase/paginate';
import { useRealtimeReload } from '@/lib/use-realtime-reload';
import { faltantes, habitacionDePedidos } from '@/lib/restaurante-api';
import { filtroDePedidos, grupoDelPedido } from '@/lib/restaurante';
import { faltaAlgo } from '@/lib/restaurante-dividir';
import {
  LINEAS_DE_LA_HABITACION, PEDIDO_CON_VENTAS, PLATO_CON_PRECIO, defaultRestaurantSettings, rowToKitchenTicket, rowToOptionGroup, rowToProduct,
  rowToRestaurantOrder, rowToRestaurantOrderItem, rowToRestaurantPlace, rowToRestaurantQrRequest, rowToRestaurantSettings,
  rowToRestaurantStaff, rowToRestaurantStation, rowToRestaurantZone,
} from '@/lib/supabase/mappers';
import type {
  KitchenTicket, OptionGroup, Product, RestaurantOrder, RestaurantOrderItem, RestaurantPlace,
  RestaurantQrRequest, RestaurantSettings, RestaurantStaff, RestaurantStation, RestaurantZone,
} from '@/lib/types';

const AYER_MS = 86_400_000;
/** Cuánto sigue un plato listo en la columna «Listos» de la cocina. */
export const VENTANA_LISTOS_MS = 10 * 60_000;

/** Configuración de la sucursal. Sin fila de settings valen los valores por defecto.
 *  `settings.branchId === branchId` solo cuando ya se leyeron: si la lectura falla no se
 *  ponen los de fábrica (la cuenta saldría sin el 10 % y el POS lo cobraría). */
export function useRestauranteConfig(branchId: string) {
  const [settings, setSettings] = useState<RestaurantSettings>(() => defaultRestaurantSettings(''));
  const [settingsError, setSettingsError] = useState<string | null>(null);
  const [zones, setZones] = useState<RestaurantZone[]>([]);
  const [places, setPlaces] = useState<RestaurantPlace[]>([]);
  const [stations, setStations] = useState<RestaurantStation[]>([]);
  const [staff, setStaff] = useState<RestaurantStaff[]>([]);
  const [loading, setLoading] = useState(true);
  const sucursal = useRef(branchId);
  sucursal.current = branchId;

  const reload = useCallback(async () => {
    if (!branchId) {
      setSettings(defaultRestaurantSettings('')); setSettingsError(null);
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
    // Respuesta tardía de la sucursal anterior.
    if (sucursal.current !== branchId) return;
    setSettingsError(s.error?.message ?? null);
    setSettings((antes) => {
      if (s.error) return antes.branchId === branchId ? antes : defaultRestaurantSettings('');
      return s.data ? rowToRestaurantSettings(s.data) : defaultRestaurantSettings(branchId);
    });
    setZones((z.data ?? []).map(rowToRestaurantZone));
    setPlaces((p.data ?? []).map(rowToRestaurantPlace));
    setStations((st.data ?? []).map(rowToRestaurantStation));
    setStaff((sf.data ?? []).map(rowToRestaurantStaff));
    setLoading(false);
  }, [branchId]);

  useEffect(() => { setLoading(true); void reload(); }, [reload]);

  return { settings, settingsError, zones, places, stations, staff, loading, reload };
}

/** La habitación de los pedidos que la tienen. Sin ninguno no se pregunta nada. null = falló:
 *  se conserva lo último que se supo. */
async function habitacionesDe(pedidos: RestaurantOrder[]): Promise<Map<string, string> | null> {
  const ids = [...new Set(pedidos.filter((o) => o.hotelStayId).map((o) => o.id))];
  if (ids.length === 0) return new Map();
  const r = await habitacionDePedidos(ids);
  return r.ok ? r.data : null;
}

/**
 * Pedidos que siguen activos: todos los abiertos (aunque sean de días atrás:
 * siguen ocupando su mesa), los cargados a una habitación con platos por entregar
 * y los cobrados de hoy y de ayer con platos por entregar o con la venta anulada.
 * `cargados` = los cargados sin nada por entregar (no van al mapa ni a turnos). De
 * los cargados solo se consultan los de los últimos 30 días.
 */
export function usePedidos(branchId: string) {
  const [orders, setOrders] = useState<RestaurantOrder[]>([]);
  const [cargados, setCargados] = useState<RestaurantOrder[]>([]);
  const [itemsByOrder, setItemsByOrder] = useState<Map<string, RestaurantOrderItem[]>>(new Map());
  /** id del pedido → número de habitación. */
  const [habitaciones, setHabitaciones] = useState<Map<string, string>>(new Map());
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const reload = useCallback(async () => {
    if (!branchId) { setOrders([]); setCargados([]); setItemsByOrder(new Map()); setError(null); setLoading(false); return; }
    let todos: RestaurantOrder[];
    const porPedido = new Map<string, RestaurantOrderItem[]>();
    try {
      const filas = await fetchAllRows((d, h) => supabase
        .from('restaurant_orders')
        .select(PEDIDO_CON_VENTAS)
        .eq('branch_id', branchId)
        .or(filtroDePedidos(new Date()))
        .not(LINEAS_DE_LA_HABITACION, 'is', null)
        .order('business_date', { ascending: false })
        .order('number', { ascending: false })
        .order('id')
        .range(d, h));
      todos = filas.map(rowToRestaurantOrder);

      // Los platos por lotes de ids: un `in` con cientos de uuids no cabe en la URL (414).
      const platos = await fetchAllByIds(todos.map((o) => o.id), (lote, d, h) => supabase
        .from('restaurant_order_items')
        .select(PLATO_CON_PRECIO)
        .in('order_id', lote)
        .order('created_at')
        .order('id')
        .range(d, h));
      for (const r of platos) {
        const it = rowToRestaurantOrderItem(r);
        const lista = porPedido.get(it.orderId);
        if (lista) lista.push(it); else porPedido.set(it.orderId, [it]);
      }
    } catch (e: any) {
      // Se deja lo último que se cargó bien y se avisa: una lista a medias engaña.
      setError(e?.message ? `No se pudieron cargar los pedidos: ${e.message}` : 'No se pudieron cargar los pedidos.');
      setLoading(false);
      return;
    }
    setError(null);
    // Un pedido cobrado al que le falta algo por cobrar (venta o parte anulada) sigue a la vista aunque ya se haya
    // entregado todo: desde aquí se abre de nuevo para cobrarlo.
    const activos: RestaurantOrder[] = [];
    const entregados: RestaurantOrder[] = [];
    for (const o of todos) {
      const platos = porPedido.get(o.id) ?? [];
      const grupo = grupoDelPedido(o, platos, o.status === 'paid' && faltaAlgo(platos, o.ventas));
      if (grupo === 'activo') activos.push(o);
      else if (grupo === 'cargado') entregados.push(o);
    }
    entregados.sort((a, b) => (b.roomChargedAt?.getTime() ?? 0) - (a.roomChargedAt?.getTime() ?? 0));
    const vivos = new Map<string, RestaurantOrderItem[]>();
    for (const o of activos) vivos.set(o.id, porPedido.get(o.id) ?? []);
    const cuartos = await habitacionesDe([...activos, ...entregados]);
    if (cuartos) setHabitaciones(cuartos);
    setOrders(activos);
    setCargados(entregados);
    setItemsByOrder(vivos);
    setLoading(false);
  }, [branchId]);

  useEffect(() => { setLoading(true); void reload(); }, [reload]);
  useRealtimeReload('restaurant_orders', reload);
  useRealtimeReload('restaurant_order_items', reload);

  return { orders, cargados, itemsByOrder, habitaciones, loading, error, reload };
}

/** Solicitudes del QR por confirmar en la sucursal, las más viejas primero. */
export function useSolicitudesQr(branchId: string) {
  const [solicitudes, setSolicitudes] = useState<RestaurantQrRequest[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  /** La sucursal de la que son `solicitudes` ('' antes de la primera carga). */
  const [cargadaPara, setCargadaPara] = useState('');

  const reload = useCallback(async () => {
    if (!branchId) { setSolicitudes([]); setCargadaPara(''); setError(null); setLoading(false); return; }
    let data: any[];
    try {
      data = await fetchAllRows((d, h) => supabase
        .from('restaurant_qr_requests')
        .select('*')
        .eq('branch_id', branchId)
        .eq('status', 'pending')
        .order('created_at')
        .order('id')
        .range(d, h));
    } catch (e: any) {
      setError(e?.message || 'Revisa la conexión.');
      setLoading(false);
      return;
    }
    setError(null);
    setSolicitudes(data.map(rowToRestaurantQrRequest));
    setCargadaPara(branchId);
    setLoading(false);
  }, [branchId]);

  useEffect(() => { setLoading(true); void reload(); }, [reload]);
  useRealtimeReload('restaurant_qr_requests', reload);

  return { solicitudes, loading, error, reload, cargadaPara };
}

export type TicketDeCocina = KitchenTicket & { order: RestaurantOrder; item: RestaurantOrderItem };

/** Tickets de la cocina (en cocina y listos aún sin entregar). `stationId` null = todas las estaciones. */
export function useCocina(branchId: string, stationId: string | null) {
  const [tickets, setTickets] = useState<TicketDeCocina[]>([]);
  /** id del pedido → número de habitación (la cocina no ve el nombre del huésped). */
  const [habitaciones, setHabitaciones] = useState<Map<string, string>>(new Map());
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const reload = useCallback(async () => {
    if (!branchId) { setTickets([]); setError(null); setLoading(false); return; }
    // El filtro va en el servidor: la tabla crece con cada plato y PostgREST
    // corta en 1000 filas sin avisar. Solo lo vivo: en cocina, o listo hace
    // menos de 10 minutos (lo que la pantalla muestra en «Listos»), de platos
    // que siguen en cocina o listos, y enviados en los últimos dos días como tope.
    const ahora = Date.now();
    const listosDesde = new Date(ahora - VENTANA_LISTOS_MS).toISOString();
    const enviadosDesde = new Date(ahora - 2 * AYER_MS).toISOString();
    let data: any[];
    try {
      data = await fetchAllRows((d, h) => {
        let q = supabase
          .from('restaurant_kitchen_tickets')
          .select('*, restaurant_order_items!inner(*), restaurant_orders!inner(*, sales(id, created_at, cancelled_at))')
          .eq('branch_id', branchId)
          .gte('sent_at', enviadosDesde)
          .or(`status.eq.in_kitchen,and(status.eq.ready,ready_at.gte."${listosDesde}")`)
          .in('restaurant_order_items.status', ['in_kitchen', 'ready'])
          .in('restaurant_orders.status', ['open', 'room_charged', 'paid']);
        if (stationId) q = q.eq('station_id', stationId);
        return q.order('sent_at').order('id').range(d, h);
      });
    } catch (e: any) {
      setError(e?.message ? `No se pudo cargar la cocina: ${e.message}` : 'No se pudo cargar la cocina.');
      setLoading(false);
      return;
    }
    setError(null);
    const lista: TicketDeCocina[] = [];
    for (const r of data) {
      const item = rowToRestaurantOrderItem(r.restaurant_order_items);
      const order = rowToRestaurantOrder(r.restaurant_orders);
      // La cocina solo ve lo vivo: un plato entregado o anulado, o un pedido cancelado, ya no.
      if (item.status === 'delivered' || item.status === 'void' || order.status === 'cancelled') continue;
      lista.push({ ...rowToKitchenTicket(r), order, item });
    }
    const cuartos = await habitacionesDe(lista.map((t) => t.order));
    if (cuartos) setHabitaciones(cuartos);
    setTickets(lista);
    setLoading(false);
  }, [branchId, stationId]);

  useEffect(() => { setLoading(true); void reload(); }, [reload]);
  // El estado del plato vive en restaurant_order_items y el del pedido en
  // restaurant_orders: entregar o cobrar no toca el ticket.
  useRealtimeReload('restaurant_kitchen_tickets', reload);
  useRealtimeReload('restaurant_order_items', reload);
  useRealtimeReload('restaurant_orders', reload);

  return { tickets, habitaciones, loading, error, reload };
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

/** Qué ingrediente falta en cada plato y en cada opción (id → nombre del ingrediente). Solo avisa: no bloquea. */
export function useFaltantes(branchId: string) {
  const [platos, setPlatos] = useState<Map<string, string>>(new Map());
  const [opciones, setOpciones] = useState<Map<string, string>>(new Map());

  const reload = useCallback(async () => {
    if (!branchId) { setPlatos(new Map()); setOpciones(new Map()); return; }
    const r = await faltantes(branchId);
    // Si falla se deja lo último que se supo: es un aviso, no una condición para vender.
    if (r.ok) { setPlatos(r.data.platos); setOpciones(r.data.opciones); }
  }, [branchId]);

  useEffect(() => { void reload(); }, [reload]);
  // Lo que baja existencias: vender (pedidos), el menú y las existencias mismas.
  useRealtimeReload('restaurant_menu_items', reload);
  useRealtimeReload('restaurant_orders', reload);
  useRealtimeReload('restaurant_order_items', reload);
  useRealtimeReload('products', reload);

  return { platos, opciones, reload };
}
