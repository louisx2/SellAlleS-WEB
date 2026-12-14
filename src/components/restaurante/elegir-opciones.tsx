'use client';

import { useMemo, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Minus, Plus } from 'lucide-react';
import { formatCurrency } from '@/lib/utils';
import { precioDelPlato, validarEleccion } from '@/lib/restaurante';
import type { OptionGroup } from '@/lib/types';

type Props = {
  groups: OptionGroup[];
  /** Día del negocio (AAAA-MM-DD): lo agotado hoy sale desactivado. */
  hoy: string;
  /** Precio base del plato, para mostrar el total en vivo. */
  basePrice: number;
  onConfirm: (ids: string[], note: string, quantity: number, hold: boolean) => void;
  /** Con false no sale «Retener» (la pantalla del cliente por QR) y `hold` va siempre en false. */
  permitirRetener?: boolean;
  /** Tope de la cantidad (undefined = sin tope: las pantallas del personal). */
  cantidadMaxima?: number;
  /** Tope de caracteres de la nota (undefined = sin tope: las pantallas del personal). */
  notaMaxima?: number;
  /** Opción → ingrediente que falta: sale «falta X» en ámbar, pero se puede elegir. */
  faltantes?: Map<string, string>;
};

export function ElegirOpciones({ groups, hoy, basePrice, onConfirm, permitirRetener = true, cantidadMaxima, notaMaxima, faltantes }: Props) {
  const [ids, setIds] = useState<string[]>([]);
  const [note, setNote] = useState('');
  const [quantity, setQuantity] = useState(1);
  const [hold, setHold] = useState(false);

  const ordenados = useMemo(() => [...groups].sort((a, b) => a.position - b.position), [groups]);
  const elegidas = ordenados.flatMap((g) => g.options).filter((o) => ids.includes(o.id));
  const unitario = precioDelPlato(basePrice, elegidas);
  const total = Math.round(unitario * quantity * 100) / 100;
  const error = validarEleccion(groups, ids, hoy);

  const alternar = (g: OptionGroup, optionId: string) => {
    setIds((prev) => {
      if (prev.includes(optionId)) return prev.filter((x) => x !== optionId);
      if (g.maxSelect === 1) {
        // Elección única: reemplaza la que hubiera en el grupo.
        const delGrupo = g.options.map((o) => o.id);
        return [...prev.filter((x) => !delGrupo.includes(x)), optionId];
      }
      const enGrupo = g.options.filter((o) => prev.includes(o.id)).length;
      if (enGrupo >= g.maxSelect) return prev;
      return [...prev, optionId];
    });
  };

  return (
    <div className="space-y-4">
      {ordenados.map((g) => {
        const unica = g.maxSelect === 1;
        const enGrupo = g.options.filter((o) => ids.includes(o.id)).length;
        const rango = g.minSelect > 0 ? (unica ? 'obligatorio' : `de ${g.minSelect} a ${g.maxSelect}`) : `hasta ${g.maxSelect}`;
        return (
          <fieldset key={g.id} className="space-y-2">
            <legend className="text-sm font-semibold">
              {g.name} <span className="font-normal text-muted-foreground">({rango})</span>
            </legend>
            <div className="grid gap-1.5">
              {[...g.options].sort((a, b) => a.position - b.position).map((o) => {
                const agotada = !o.isAvailable || o.soldOutOn === hoy;
                const marcada = ids.includes(o.id);
                const lleno = !unica && !marcada && enGrupo >= g.maxSelect;
                return (
                  <label
                    key={o.id}
                    className={`flex min-h-11 cursor-pointer items-center gap-3 rounded-md border px-3 py-2 text-sm ${marcada ? 'border-primary bg-primary/5' : ''} ${agotada || lleno ? 'cursor-not-allowed opacity-50' : ''}`}
                  >
                    <input
                      type={unica && g.minSelect > 0 ? 'radio' : 'checkbox'}
                      name={`grupo-${g.id}`}
                      className="h-4 w-4"
                      checked={marcada}
                      disabled={agotada || lleno}
                      onChange={() => alternar(g, o.id)}
                    />
                    <span className={`flex-1 ${agotada ? 'line-through' : ''}`}>{o.name}</span>
                    {agotada && <span className="text-xs text-muted-foreground">No hay hoy</span>}
                    {!agotada && faltantes?.has(o.id) && <span className="text-xs font-medium text-amber-700">falta {faltantes.get(o.id)}</span>}
                    {o.priceDelta > 0 && <span className="text-xs text-muted-foreground">+{formatCurrency(o.priceDelta)}</span>}
                  </label>
                );
              })}
            </div>
          </fieldset>
        );
      })}

      <Input value={note} maxLength={notaMaxima} onChange={(e) => setNote(e.target.value)} placeholder="Nota para cocina (sin cebolla, bien cocido…)" aria-label="Nota" />

      {permitirRetener && (
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" className="h-4 w-4" checked={hold} onChange={(e) => setHold(e.target.checked)} />
          Retener (no enviar a cocina todavía)
        </label>
      )}

      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <Button type="button" variant="outline" size="icon" aria-label="Menos" disabled={quantity <= 1} onClick={() => setQuantity((q) => Math.max(1, q - 1))}>
            <Minus className="h-4 w-4" />
          </Button>
          <span className="w-8 text-center font-medium">{quantity}</span>
          <Button type="button" variant="outline" size="icon" aria-label="Más" disabled={cantidadMaxima !== undefined && quantity >= cantidadMaxima} onClick={() => setQuantity((q) => q + 1)}>
            <Plus className="h-4 w-4" />
          </Button>
        </div>
        <div className="text-right">
          <div className="text-xs text-muted-foreground">{formatCurrency(unitario)} c/u</div>
          <div className="text-lg font-bold">{formatCurrency(total)}</div>
        </div>
      </div>

      {error && <p className="text-sm text-destructive" role="alert">{error}</p>}
      <Button type="button" className="w-full" disabled={!!error} onClick={() => onConfirm(ids, note.trim(), quantity, permitirRetener && hold)}>
        Agregar
      </Button>
    </div>
  );
}
