'use client';

import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { CLASE_ERROR } from './campos';

/** La lectura falló: lo dice y deja reintentar, sin tapar lo último que se leyó bien. */
export function AvisoDeCarga({ error, onReintentar }: { error: string | null; onReintentar: () => Promise<void> }) {
  const [reintentando, setReintentando] = useState(false);
  if (!error) return null;
  const reintentar = async () => {
    setReintentando(true);
    await onReintentar();
    setReintentando(false);
  };
  return (
    <div role="alert" className={cn('mb-3 flex flex-wrap items-center gap-3 rounded-md border border-destructive/40 p-3', CLASE_ERROR)}>
      <span className="min-w-0 break-words">{error}</span>
      <Button size="sm" variant="outline" disabled={reintentando} onClick={() => void reintentar()}>
        {reintentando ? 'Cargando…' : 'Reintentar'}
      </Button>
    </div>
  );
}
