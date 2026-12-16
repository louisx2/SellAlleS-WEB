'use client';

import { useCallback, useEffect, useRef, useState } from 'react';

/** Lo que devolvió la base, o el error lanzado. */
export function exigir<T>(r: { data: T; error: { message: string } | null }): T {
  if (r.error) throw r.error;
  return r.data;
}

/**
 * Carga algo para una clave (la sucursal, la estadía) y lo vuelve a cargar con `reload`.
 * - Con la clave vacía no lee nada.
 * - Lo de una clave nunca se ve con otra, y una respuesta más vieja nunca pisa a una más nueva: se
 *   acepta cualquier acierto más nuevo que lo ya escrito, aunque haya otra carga en camino.
 * - Un fallo se avisa solo si es de la última carga pedida.
 * - `loading` es true solo hasta la primera respuesta de la clave: una recarga no parpadea.
 * - Si una carga falla, queda lo último que se leyó bien y el mensaje en `error`.
 */
export function useLectura<T>(clave: string, leer: () => Promise<T>) {
  const [estado, setEstado] = useState<{ clave: string; datos: T | null; error: string | null }>(
    { clave: '', datos: null, error: null },
  );
  const turno = useRef(0);
  // El turno más alto que ya se escribió.
  const escrito = useRef(0);
  const actual = useRef({ clave, leer });
  actual.current = { clave, leer };

  const reload = useCallback(async () => {
    // Un `reload` de la clave anterior, guardado por una pantalla, no pisa la carga de la nueva.
    if (!clave || clave !== actual.current.clave) return;
    const este = ++turno.current;
    try {
      const datos = await actual.current.leer();
      if (este <= escrito.current) return;
      escrito.current = este;
      setEstado({ clave, datos, error: null });
    } catch (e: any) {
      // Un fallo viejo no tapa lo que llegó bien, y uno que ya no es el último no avisa.
      if (este !== turno.current || este < escrito.current) return;
      const error = e?.message || 'Revisa la conexión.';
      setEstado((antes) => ({ clave, datos: antes.clave === clave ? antes.datos : null, error }));
    }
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
