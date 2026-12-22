'use client';

// Las reservas, los bloqueos y las estadías de un rango de días, en vivo. Aquí solo se lee; lo
// que escribe va por hotel-api.ts. Con el módulo apagado o sin permiso de recepción no se
// consulta ni se escucha nada.
import { useModules } from '@/context/modules-provider';
import { exigir, useLectura } from '@/hooks/use-lectura';
import { usePermission } from '@/hooks/use-permission';
import { conLimite, textoDeError } from '@/lib/hotel-api';
import { apartadosDe } from '@/lib/hotel-reservas';
import { supabase } from '@/lib/supabase/client';
import { fetchAllRows } from '@/lib/supabase/paginate';
import {
  defaultHotelSettings, rowToHotelBlock, rowToHotelReservation, rowToHotelSettings, rowToHotelStay,
} from '@/lib/supabase/mappers';
import { useRealtimeReload } from '@/lib/use-realtime-reload';
import type { Apartado, HotelBlock, HotelReservation, HotelStay } from '@/lib/types';

type DatosDeReservas = {
  reservas: HotelReservation[];
  bloqueos: HotelBlock[];
  estadias: HotelStay[];
  apartados: Apartado[];
};

const SIN_DATOS: DatosDeReservas = { reservas: [], bloqueos: [], estadias: [], apartados: [] };

const DIA = 86_400_000;
const sumarDias = (dia: string, n: number) => new Date(Date.parse(dia) + n * DIA).toISOString().slice(0, 10);
/** Las 00:00 del día en RD (UTC−4 fijo). */
const comienzo = (dia: string) => `${dia}T00:00:00-04:00`;

/** Lo que se cruza con los días `desde`…`hasta` ('YYYY-MM-DD', los dos incluidos) en la sucursal:
 *  reservas confirmadas o ya en casa, bloqueos sin quitar y estadías no anuladas. Quien sigue en
 *  casa viene aunque su salida prevista ya haya pasado. */
export function useReservas(branchId: string, desde: string, hasta: string) {
  const { isModuleEnabled, loading: cargandoModulos } = useModules();
  const recepcion = usePermission('hotel', 'view');
  const clave = branchId && desde && hasta && recepcion && isModuleEnabled('hotel') ? `${branchId}:${desde}:${hasta}` : '';

  const { datos, error, loading, reload } = useLectura<DatosDeReservas>(clave, async () => {
    const inicio = comienzo(desde);
    const fin = comienzo(sumarDias(hasta, 1));
    // PostgREST corta en 1000 filas sin avisar: un hotel por horas las pasa en dos semanas, y lo que
    // faltara se vería como habitación libre. Por eso las tres listas van por páginas.
    const [ajustes, reservadas, bloqueadas, hospedadas] = await conLimite(() => Promise.all([
      supabase.from('hotel_settings').select('*').eq('branch_id', branchId).maybeSingle(),
      fetchAllRows((d, h) => supabase.from('hotel_reservations').select('*').eq('branch_id', branchId)
        .in('status', ['confirmed', 'checked_in']).lt('arrives_at', fin).gt('departs_at', inicio)
        .order('arrives_at').order('id').range(d, h)),
      // Desde el día anterior: un bloqueo que terminó ayer llega hasta hoy a la hora de salida.
      fetchAllRows((d, h) => supabase.from('hotel_room_blocks').select('*').eq('branch_id', branchId).is('removed_at', null)
        .lte('starts_on', hasta).gte('ends_on', sumarDias(desde, -1)).order('starts_on').order('id').range(d, h)),
      // Una que ya salió se pinta hasta su salida de verdad: la que se pasó de hora ayer también viene.
      fetchAllRows((d, h) => supabase.from('hotel_stays').select('*').eq('branch_id', branchId).neq('status', 'void')
        .lt('checked_in_at', fin)
        .or(`status.eq.in_house,expected_out_at.gt."${inicio}",checked_out_at.gt."${inicio}"`)
        .order('checked_in_at').order('id').range(d, h)),
    ]));

    const fila = exigir(ajustes);
    const { checkoutTime } = fila ? rowToHotelSettings(fila) : defaultHotelSettings(branchId);
    const reservas = reservadas.map(rowToHotelReservation);
    const bloqueos = bloqueadas.map(rowToHotelBlock);
    const estadias = hospedadas.map(rowToHotelStay);
    return {
      reservas, bloqueos, estadias,
      apartados: apartadosDe({ reservas, stays: estadias, bloqueos, horaSalida: checkoutTime }),
    };
  });

  useRealtimeReload(clave ? ['hotel_reservations', 'hotel_room_blocks', 'hotel_stays'] : [], reload);

  return {
    ...(datos ?? SIN_DATOS),
    loading: cargandoModulos || loading,
    error: error && `No se pudieron cargar las reservas: ${textoDeError({ message: error })}`,
    reload,
  };
}
