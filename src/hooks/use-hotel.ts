'use client';

// Datos del Hotel en vivo. Aquí solo se lee; lo que escribe va por hotel-api.ts. Con el módulo
// apagado no se consulta ni se escucha nada.
import { useEffect } from 'react';
import { useModules } from '@/context/modules-provider';
import { exigir, useLectura } from '@/hooks/use-lectura';
import { usePermission } from '@/hooks/use-permission';
import { ESTADIA_NO_ENCONTRADA, type HorasPerdonadas, impuestosDeLasLineas } from '@/lib/hotel';
import { conLimite, leerCuenta, leerSaldos, textoDeError } from '@/lib/hotel-api';
import { supabase } from '@/lib/supabase/client';
import { fetchAllRows } from '@/lib/supabase/paginate';
import {
  HOTEL_CON_QUIEN, TARIFA_CON_ITBIS, defaultHotelSettings, rowToCustomer, rowToHotelLog, rowToHotelRate, rowToHotelRatePrice,
  rowToHotelRoom, rowToHotelRoomType, rowToHotelSettings, rowToHotelStay, rowToProduct,
} from '@/lib/supabase/mappers';
import { useRealtimeReload } from '@/lib/use-realtime-reload';
import type {
  CuentaDeEstadia, Customer, HotelLogEntry, HotelRate, HotelRatePrice, HotelRoom, HotelRoomType, HotelSettings, HotelStay, Product,
  SaldoDeEstadia,
} from '@/lib/types';

type DatosDelHotel = {
  /** Los de fábrica si la sucursal no los ha guardado. `settings.branchId` es la sucursal solo
   *  cuando ya se leyeron: antes de eso no se usan para cobrar ni se guardan encima. */
  settings: HotelSettings;
  types: HotelRoomType[];
  rooms: HotelRoom[];
  rates: HotelRate[];
  /** Los precios por fecha de esas tarifas, también los de fechas que ya pasaron. */
  reglas: HotelRatePrice[];
  /** La estadía en casa de cada habitación, por `roomId`. */
  stays: Map<string, HotelStay>;
  /** Por `stayId`. */
  saldos: Map<string, SaldoDeEstadia>;
  /** Las que ya salieron y les falta algo por cobrar. */
  porCobrar: SaldoDeEstadia[];
  /** Cuándo se pidió esta lectura (`performance.now()`): trae todo lo que se guardó antes. */
  pedidaEn: number;
};

const SIN_DATOS: DatosDelHotel = {
  settings: defaultHotelSettings(''), types: [], rooms: [], rates: [], reglas: [], stays: new Map(), saldos: new Map(), porCobrar: [],
  pedidaEn: 0,
};

/** La sucursal entera: ajustes, habitaciones y, con permiso de recepción, quién está y cuánto
 *  debe. Los tipos, habitaciones y tarifas traen también los apagados. */
export function useHotel(branchId: string) {
  const { isModuleEnabled, loading: cargandoModulos } = useModules();
  // Limpieza ve las habitaciones, sin huéspedes ni dinero: lo demás ni se pide ni se escucha.
  const recepcion = usePermission('hotel', 'view');
  const verTarifas = usePermission('hotel-config', 'view') || recepcion;
  const clave = branchId && isModuleEnabled('hotel') ? `${branchId}:${recepcion}:${verTarifas}` : '';

  const { datos, error, loading, reload } = useLectura<DatosDelHotel>(clave, async () => {
    const pedidaEn = performance.now();
    const lista = (tabla: string, columnas: string) =>
      supabase.from(tabla).select(columnas).eq('branch_id', branchId).order('position').order('id');
    const [ajustes, tipos, habitaciones, tarifas, reglas, estadias, saldos] = await conLimite(() => Promise.all([
      supabase.from('hotel_settings').select('*').eq('branch_id', branchId).maybeSingle(),
      lista('hotel_room_types', '*'),
      lista('hotel_rooms', HOTEL_CON_QUIEN),
      verTarifas ? lista('hotel_rates', TARIFA_CON_ITBIS) : null,
      // Por páginas: las de fechas pasadas se acumulan y PostgREST corta en 1000. No se filtran: una
      // noche de un día que ya pasó (cambiar la tarifa a quien lleva semanas) vale lo de su fecha.
      verTarifas ? fetchAllRows((d, h) => supabase.from('hotel_rate_prices').select('*').eq('branch_id', branchId)
        .order('id').range(d, h)) : null,
      recepcion ? supabase.from('hotel_stays').select('*').eq('branch_id', branchId).eq('status', 'in_house') : null,
      recepcion ? leerSaldos(branchId) : null,
    ]));
    if (saldos && !saldos.ok) throw new Error(saldos.error);

    const fila = exigir(ajustes);
    const enCasa = estadias ? (exigir(estadias) ?? []).map(rowToHotelStay) : [];
    const cuentas = saldos?.data ?? [];
    return {
      settings: fila ? rowToHotelSettings(fila) : defaultHotelSettings(branchId),
      types: (exigir(tipos) ?? []).map(rowToHotelRoomType),
      rooms: (exigir(habitaciones) ?? []).map(rowToHotelRoom),
      rates: tarifas ? (exigir(tarifas) ?? []).map(rowToHotelRate) : [],
      reglas: (reglas ?? []).map(rowToHotelRatePrice),
      stays: new Map(enCasa.map((e) => [e.roomId, e])),
      saldos: new Map(cuentas.map((s) => [s.stayId, s])),
      porCobrar: cuentas.filter((s) => s.status === 'checked_out'),
      pedidaEn,
    };
  });

  // Anular una venta no toca la estadía, solo `sales`. Los ajustes, tipos y tarifas no van en
  // vivo: se leen otra vez con cualquiera de estas.
  useRealtimeReload(
    !clave ? [] : recepcion ? ['hotel_rooms', 'hotel_stays', 'hotel_charges', 'sales'] : ['hotel_rooms'],
    reload,
  );

  return {
    ...(datos ?? SIN_DATOS),
    loading: cargandoModulos || loading,
    error: error && `No se pudieron cargar las habitaciones: ${textoDeError({ message: error })}`,
    reload,
  };
}

/** Una venta viva que cobró la habitación, el tiempo extra o el depósito de la reserva. `conItbis`, si se lo
 *  cobró a esas líneas, y `propinaAparte`, si les sumó el 10 %; null si a unas sí y a otras no. */
export type VentaDeEstadia = { id: string; ncf?: string; fecha: Date; conItbis: boolean | null; propinaAparte: boolean | null };

export type DatosDeLaCuenta = {
  stay: HotelStay;
  cuenta: CuentaDeEstadia;
  /** A nombre de quién se factura: su descuento cuenta en el total. */
  cliente: Customer | null;
  /** Los artículos de lo que falta por cobrar, por id. */
  productos: Map<string, Product>;
  /** Lo más reciente primero. */
  bitacora: HotelLogEntry[];
  /** De dónde puede salir lo «pagado de más»; sin eso, vacío. */
  ventas: VentaDeEstadia[];
  perdonadas: HorasPerdonadas[];
  /** Cuándo se pidió esta lectura (`performance.now()`): trae todo lo que se guardó antes. */
  pedidaEn: number;
};

const ventasDeHabitacion = (filas: any[]): VentaDeEstadia[] => filas.flatMap((v) => {
  const lineas = v.sale_items.filter((i: any) => Number(i.quantity) > Number(i.returned_quantity));
  if (lineas.length === 0) return [];
  return [{
    id: v.id, ncf: v.ncf ?? undefined, fecha: new Date(v.created_at),
    ...impuestosDeLasLineas(lineas, Number(v.itbis_amount)),
  }];
});

const CADA_MINUTO = 60_000;

/** Una estadía con su cuenta al día. Leerla corre el reloj del tiempo extra en la base, así que
 *  se pide otra vez cada minuto aunque nadie toque nada. Leer también avisa en vivo, pero solo
 *  cuando el reloj sumó algo: la lectura que ese aviso provoca ya no encuentra nada que sumar. */
export function useCuenta(stayId: string) {
  const { isModuleEnabled, loading: cargandoModulos } = useModules();
  const recepcion = usePermission('hotel', 'view');
  const clave = recepcion && isModuleEnabled('hotel') ? stayId : '';

  const { datos, error, loading, reload } = useLectura<DatosDeLaCuenta>(clave, async () => {
    const pedidaEn = performance.now();
    // Primero la cuenta: el reloj puede sumar una noche, y con eso mover la salida.
    const r = await leerCuenta(stayId);
    if (!r.ok) throw new Error(r.error);
    const cuenta = r.data;
    const articulos = [...new Set(cuenta.pending.map((l) => l.productId))];
    const [estadia, renglones, productos, ventas, perdonadas] = await conLimite(() => Promise.all([
      supabase.from('hotel_stays').select('*, customers(*)').eq('id', stayId).single(),
      supabase.from('hotel_log').select(HOTEL_CON_QUIEN).eq('stay_id', stayId).order('created_at', { ascending: false }),
      // Sin filtrar los activos, como el cobro: el artículo de una tarifa apagada queda archivado.
      articulos.length ? supabase.from('products').select('*').in('id', articulos) : null,
      // Por los cargos y no por la estadía: la venta del depósito no dice de cuál es. `!inner` deja
      // solo las ventas que traen uno de esos cargos, y de ellas, solo esas líneas.
      cuenta.overpaid > 0
        ? supabase.from('sales')
          .select('id, ncf, created_at, itbis_amount, sale_items!inner(itbis, propina, quantity, returned_quantity)')
          .in('sale_items.hotel_charge_id', cuenta.charges.filter((c) => c.kind !== 'product').map((c) => c.id))
          .is('cancelled_at', null).order('created_at', { ascending: false })
        : null,
      // De qué salida eran las horas perdonadas: con otra tarifa que sale a esa hora no se cobran.
      cuenta.charges.some((c) => c.status === 'waived')
        ? supabase.from('hotel_charges').select('quantity, for_out_at').eq('stay_id', stayId).eq('kind', 'extra').eq('status', 'waived')
        : null,
    ]));
    const fila = exigir(estadia);
    return {
      stay: rowToHotelStay(fila),
      cuenta,
      cliente: fila.customers ? rowToCustomer(fila.customers) : null,
      productos: new Map(productos ? (exigir(productos) ?? []).map((p) => [p.id as string, rowToProduct(p)]) : []),
      bitacora: (exigir(renglones) ?? []).map(rowToHotelLog),
      ventas: ventas ? ventasDeHabitacion(exigir(ventas) ?? []) : [],
      perdonadas: (perdonadas ? exigir(perdonadas) ?? [] : [])
        .filter((c) => c.for_out_at) // las que se agregaron a mano no son de ninguna salida
        .map((c) => ({ horas: Number(c.quantity), salida: new Date(c.for_out_at) })),
      pedidaEn,
    };
  });

  // Los pedidos del Restaurante también mueven la cuenta. A quien no los puede ver no le llegan
  // (RLS): le queda el minuto de siempre.
  const pedidos = isModuleEnabled('restaurant') ? ['restaurant_orders', 'restaurant_order_items'] : [];
  useRealtimeReload(clave ? ['hotel_stays', 'hotel_charges', 'sales', ...pedidos] : [], reload);
  useEffect(() => {
    if (!clave) return;
    const t = setInterval(() => void reload(), CADA_MINUTO);
    return () => clearInterval(t);
  }, [clave, reload]);

  return {
    datos,
    loading: cargandoModulos || loading,
    error: !recepcion ? 'Tu rol no permite ver las estadías.'
      : !stayId ? ESTADIA_NO_ENCONTRADA
        : error && `No se pudo cargar la cuenta: ${textoDeError({ message: error })}`,
    reload,
  };
}
