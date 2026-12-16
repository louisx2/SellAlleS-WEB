'use client';

// Datos del Hotel en vivo. Aquí solo se lee; lo que escribe va por hotel-api.ts. Con el módulo
// apagado no se consulta ni se escucha nada.
import { useEffect } from 'react';
import { useModules } from '@/context/modules-provider';
import { exigir, useLectura } from '@/hooks/use-lectura';
import { usePermission } from '@/hooks/use-permission';
import { conLimite, leerCuenta, leerSaldos, textoDeError } from '@/lib/hotel-api';
import { supabase } from '@/lib/supabase/client';
import {
  HOTEL_CON_QUIEN, TARIFA_CON_ITBIS, defaultHotelSettings, rowToHotelRate, rowToHotelRoom, rowToHotelRoomType,
  rowToHotelSettings, rowToHotelStay,
} from '@/lib/supabase/mappers';
import { useRealtimeReload } from '@/lib/use-realtime-reload';
import type {
  CuentaDeEstadia, HotelRate, HotelRoom, HotelRoomType, HotelSettings, HotelStay, SaldoDeEstadia,
} from '@/lib/types';

type DatosDelHotel = {
  /** Los de fábrica si la sucursal no los ha guardado. `settings.branchId` es la sucursal solo
   *  cuando ya se leyeron: antes de eso no se usan para cobrar ni se guardan encima. */
  settings: HotelSettings;
  types: HotelRoomType[];
  rooms: HotelRoom[];
  rates: HotelRate[];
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
  settings: defaultHotelSettings(''), types: [], rooms: [], rates: [], stays: new Map(), saldos: new Map(), porCobrar: [],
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
    const [ajustes, tipos, habitaciones, tarifas, estadias, saldos] = await conLimite(() => Promise.all([
      supabase.from('hotel_settings').select('*').eq('branch_id', branchId).maybeSingle(),
      lista('hotel_room_types', '*'),
      lista('hotel_rooms', HOTEL_CON_QUIEN),
      verTarifas ? lista('hotel_rates', TARIFA_CON_ITBIS) : null,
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

const CADA_MINUTO = 60_000;

/** Una estadía con su cuenta al día. Leerla corre el reloj del tiempo extra en la base, así que
 *  se pide otra vez cada minuto aunque nadie toque nada. */
export function useCuenta(stayId: string) {
  const { isModuleEnabled, loading: cargandoModulos } = useModules();
  const recepcion = usePermission('hotel', 'view');
  const clave = recepcion && isModuleEnabled('hotel') ? stayId : '';

  const { datos, error, loading, reload } = useLectura<{ stay: HotelStay; cuenta: CuentaDeEstadia }>(clave, async () => {
    // Primero la cuenta: el reloj puede sumar una noche, y con eso mover la salida.
    const cuenta = await leerCuenta(stayId);
    if (!cuenta.ok) throw new Error(cuenta.error);
    const fila = exigir(await conLimite(() => supabase.from('hotel_stays').select('*').eq('id', stayId).single()));
    return { stay: rowToHotelStay(fila), cuenta: cuenta.data };
  });

  useRealtimeReload(clave ? ['hotel_stays', 'hotel_charges', 'sales'] : [], reload);
  useEffect(() => {
    if (!clave) return;
    const t = setInterval(() => void reload(), CADA_MINUTO);
    return () => clearInterval(t);
  }, [clave, reload]);

  return {
    stay: datos?.stay ?? null,
    cuenta: datos?.cuenta ?? null,
    loading: cargandoModulos || loading,
    error: !recepcion ? 'Tu rol no permite ver las estadías.'
      : !stayId ? 'Estadía no encontrada.'
        : error && `No se pudo cargar la cuenta: ${textoDeError({ message: error })}`,
    reload,
  };
}
