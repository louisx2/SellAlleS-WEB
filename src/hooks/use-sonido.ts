'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { pitar as pitarEn } from '@/lib/sonido';

/**
 * Sonido de aviso. Los navegadores no dejan sonar antes de la primera
 * interacción: el contexto de audio se crea al primer toque o tecla de la
 * pantalla, y hasta entonces `pitar()` no hace nada.
 */
export function useSonido(): { activo: boolean; pitar: () => void } {
  const audioRef = useRef<AudioContext | null>(null);
  const [activo, setActivo] = useState(false);

  useEffect(() => {
    const activar = () => {
      if (audioRef.current) return;
      try {
        const Ctx = window.AudioContext || (window as any).webkitAudioContext;
        const ctx = new Ctx();
        void ctx.resume();
        audioRef.current = ctx;
        setActivo(true);
      } catch { /* sin audio */ }
    };
    window.addEventListener('pointerdown', activar);
    window.addEventListener('keydown', activar);
    return () => {
      window.removeEventListener('pointerdown', activar);
      window.removeEventListener('keydown', activar);
      // Los navegadores limitan los contextos vivos: se cierra al salir.
      void audioRef.current?.close().catch(() => {});
      audioRef.current = null;
      setActivo(false);
    };
  }, []);

  const pitar = useCallback(() => {
    if (!audioRef.current) return;
    try { pitarEn(audioRef.current); } catch { /* ignorar */ }
  }, []);

  return { activo, pitar };
}
