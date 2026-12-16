'use client';

import { useEffect, useState } from 'react';
import type { DatosDeLaCuenta } from '@/hooks/use-hotel';
import { horaDeLaEstadia } from '@/lib/hotel';

/** La hora, que avanza cada `cadaMs` y al volver a la pantalla (en segundo plano el teléfono
 *  para los relojes). También se pone al día cuando cambia `conDatos`: una estadía que acaba de
 *  entrar no se mira con la hora de hace medio minuto. Se usa en el componente más pequeño que
 *  la necesite: lo repinta cada vez. */
export function useAhora(cadaMs: number, conDatos?: unknown): Date {
  const [ahora, setAhora] = useState(() => new Date());
  useEffect(() => {
    const poner = () => setAhora(new Date());
    poner();
    const t = setInterval(poner, cadaMs);
    const alVolver = () => { if (document.visibilityState === 'visible') poner(); };
    document.addEventListener('visibilitychange', alVolver);
    return () => {
      clearInterval(t);
      document.removeEventListener('visibilitychange', alVolver);
    };
  }, [cadaMs, conDatos]);
  return ahora;
}

/** La hora con que se mira una estadía en casa, según la última lectura de la base. */
export function useHoraDeLaEstadia(e: DatosDeLaCuenta): Date {
  const ahora = useAhora(15_000, e);
  return horaDeLaEstadia(e.stay.expectedOutAt, e.cuenta.overdueMinutes, ahora, performance.now() - e.pedidaEn);
}
