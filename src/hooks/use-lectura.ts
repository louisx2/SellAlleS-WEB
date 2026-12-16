'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ESTADO_INICIAL, SIN_TURNOS, iniciarTurno, recibirAcierto, recibirFallo, type EstadoLectura, type Turnos,
} from '@/lib/lectura-turnos';

/** Lo que devolvió la base, o el error lanzado. */
export function exigir<T>(r: { data: T; error: { message: string } | null }): T {
  if (r.error) throw r.error;
  return r.data;
}

/**
 * Carga algo para una clave (la sucursal, la estadía) y lo vuelve a cargar con `reload`.
 * - Con la clave vacía no lee nada.
 * - Lo de una clave nunca se ve con otra, y quién gana entre lecturas que se cruzan lo decide
 *   `lectura-turnos.ts` (con sus pruebas).
 * - `loading` es true solo hasta la primera respuesta de la clave: una recarga no parpadea.
 * - Si una carga falla, queda lo último que se leyó bien y el mensaje en `error`.
 */
export function useLectura<T>(clave: string, leer: () => Promise<T>) {
  const [estado, setEstado] = useState<EstadoLectura<T>>(ESTADO_INICIAL);
  // Lo que decide `lectura-turnos`: va en una referencia para que dos respuestas seguidas lo vean al día.
  const interno = useRef<{ turnos: Turnos; estado: EstadoLectura<T> }>({ turnos: SIN_TURNOS, estado: ESTADO_INICIAL });
  const actual = useRef({ clave, leer });
  actual.current = { clave, leer };

  const reload = useCallback(async () => {
    // Un `reload` de la clave anterior, guardado por una pantalla, no pisa la carga de la nueva.
    if (!clave || clave !== actual.current.clave) return;
    const { turnos, turno } = iniciarTurno(interno.current.turnos);
    interno.current.turnos = turnos;
    let resultado;
    try {
      const datos = await actual.current.leer();
      resultado = recibirAcierto(interno.current.turnos, interno.current.estado, turno, clave, actual.current.clave, datos);
    } catch (e: any) {
      const error = e?.message || 'Revisa la conexión.';
      resultado = recibirFallo(interno.current.turnos, interno.current.estado, turno, clave, actual.current.clave, error);
    }
    interno.current = resultado;
    setEstado(resultado.estado);
  }, [clave]);

  useEffect(() => { void reload(); }, [reload]);

  const vigente = estado.clave === clave;
  return {
    datos: vigente ? estado.datos : null,
    error: vigente ? estado.error : null,
    loading: !!clave && !vigente,
    reload,
  };
}
