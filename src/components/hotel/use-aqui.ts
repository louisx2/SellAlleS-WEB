'use client';

import { useEffect, useRef, type RefObject } from 'react';

/** Si la pantalla sigue puesta: quien ya se fue a otra no se lleva de vuelta cuando por fin llega
 *  una respuesta. */
export function useAqui(): RefObject<boolean> {
  const aqui = useRef(false);
  useEffect(() => { aqui.current = true; return () => { aqui.current = false; }; }, []);
  return aqui;
}
