'use client';

import { Undo2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { lineasDelTicket } from '@/lib/restaurante';
import type { TicketDeCocina } from '@/hooks/use-restaurante';

/** Columna con lo que se marcó listo en los últimos minutos, con «Deshacer». */
export function ListosRecientes({
  tickets, lugarDe, puedeDeshacer, onDeshacer, ahora,
}: {
  tickets: TicketDeCocina[];
  lugarDe: (t: TicketDeCocina) => string;
  puedeDeshacer: boolean;
  onDeshacer: (id: string) => void;
  ahora: number;
}) {
  return (
    <aside className="flex w-full flex-col rounded-xl border bg-card lg:w-72 lg:shrink-0">
      <h2 className="border-b px-3 py-2 text-lg font-bold">Listos recientes</h2>
      <div className="max-h-64 space-y-2 overflow-y-auto p-2 lg:max-h-none lg:flex-1">
        {tickets.length === 0 && (
          <p className="px-1 py-4 text-center text-sm text-muted-foreground">Nada marcado listo todavía.</p>
        )}
        {tickets.map((t) => {
          const min = t.readyAt ? Math.max(0, Math.floor((ahora - t.readyAt.getTime()) / 60000)) : 0;
          // Una parte suelta dice de qué plato es: «Chivo — Plato del día».
          const { lineas, de } = lineasDelTicket(t.parts, t.item);
          const plato = lineas[0] ? (de ? `${lineas[0]} — ${de}` : lineas[0]) : t.item.name;
          return (
            <div key={t.id} className="flex items-center justify-between gap-2 rounded-lg border bg-muted/40 px-2 py-2">
              <div className="min-w-0">
                <div className="truncate font-semibold">#{t.order.number} · {lugarDe(t)}</div>
                <div className="truncate text-sm text-muted-foreground">{plato}</div>
                <div className="text-xs text-muted-foreground">hace {min} min</div>
              </div>
              {puedeDeshacer && (
                <Button size="sm" variant="outline" onClick={() => onDeshacer(t.id)}>
                  <Undo2 className="mr-1 h-3.5 w-3.5" /> Deshacer
                </Button>
              )}
            </div>
          );
        })}
      </div>
    </aside>
  );
}
