'use client';

import { Minus, Plus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { enteroHasta } from '@/lib/hotel';
import { CLASE_ERROR } from './campos';

/** Cuántas noches u horas, con − y +. Lo que se escribe se queda escrito aunque no sirva. */
export function CampoCuantas({ id, etiqueta, forma, max, valor, onValor }: {
  id: string; etiqueta: string; forma: 'noche' | 'hora'; max: number; valor: string; onValor: (v: string) => void;
}) {
  const n = enteroHasta(valor, max);
  const sumar = (d: number) => onValor(String(Math.min(max, Math.max(1, (Math.trunc(Number(valor)) || 0) + d))));
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id}>{etiqueta}</Label>
      <div className="flex items-center gap-2">
        <Button type="button" variant="outline" size="icon" aria-label={`Una ${forma} menos`} disabled={n === 1} onClick={() => sumar(-1)}><Minus /></Button>
        <Input
          id={id} inputMode="numeric" autoComplete="off" maxLength={5} className="w-16 text-center" value={valor}
          onChange={(e) => onValor(e.target.value)}
          {...(n == null && { 'aria-invalid': true, 'aria-describedby': `${id}-falta` })}
        />
        <Button type="button" variant="outline" size="icon" aria-label={`Una ${forma} más`} disabled={n === max} onClick={() => sumar(1)}><Plus /></Button>
      </div>
      {n == null && (
        <p id={`${id}-falta`} role="status" className={CLASE_ERROR}>
          {max === 1 ? `Solo se puede 1 ${forma}.` : `Escribe un número entero de 1 a ${max}.`}
        </p>
      )}
    </div>
  );
}
