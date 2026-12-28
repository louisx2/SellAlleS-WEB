'use client';

// Las peticiones del enlace de reservas que esperan respuesta, en vivo. Aquí solo se lee; responderlas
// va por hotel-api.ts. Con el módulo apagado o sin permiso de recepción no se consulta ni se escucha
// nada.
import { useModules } from '@/context/modules-provider';
import { useLectura } from '@/hooks/use-lectura';
import { usePermission } from '@/hooks/use-permission';
import { conLimite, textoDeError } from '@/lib/hotel-api';
import { supabase } from '@/lib/supabase/client';
import { rowToHotelReservation } from '@/lib/supabase/mappers';
import { fetchAllRows } from '@/lib/supabase/paginate';
import { useRealtimeReload } from '@/lib/use-realtime-reload';
import type { HotelReservation } from '@/lib/types';

const NINGUNA: HotelReservation[] = [];

/** Las `requested` de la sucursal, la más vieja primero. Vienen también las vencidas. */
export function usePeticiones(branchId: string): {
  peticiones: HotelReservation[];
  /** La sucursal de la que son `peticiones` ('' mientras no se hayan leído). */
  cargadaPara: string;
  error: string | null;
  reload: () => Promise<void>;
} {
  const { isModuleEnabled } = useModules();
  const recepcion = usePermission('hotel', 'view');
  const clave = recepcion && isModuleEnabled('hotel') ? branchId : '';

  const { datos, error, reload } = useLectura<HotelReservation[]>(clave, async () => {
    const filas = await conLimite(() => fetchAllRows((d, h) => supabase.from('hotel_reservations').select('*')
      .eq('branch_id', branchId).eq('status', 'requested').order('created_at').order('id').range(d, h)));
    return filas.map(rowToHotelReservation);
  });
  useRealtimeReload(clave ? ['hotel_reservations'] : [], reload);

  return {
    peticiones: datos ?? NINGUNA,
    cargadaPara: datos ? clave : '',
    error: error && `No se pudieron cargar las peticiones del enlace: ${textoDeError({ message: error })}`,
    reload,
  };
}
