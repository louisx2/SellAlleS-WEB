'use client';

import { Check } from 'lucide-react';
import { cn } from '@/lib/utils';
import { ORDER_TYPE_LABEL, lineasDelTicket } from '@/lib/restaurante';
import type { TicketDeCocina } from '@/hooks/use-restaurante';

const COLOR_TIEMPO = {
  normal: 'bg-emerald-600 text-white',
  warn: 'bg-amber-500 text-black',
  late: 'bg-red-600 text-white',
} as const;

const BORDE_TIEMPO = {
  normal: 'border-border',
  warn: 'border-amber-500',
  late: 'border-red-600',
} as const;

/** Tarjeta de un plato en la pantalla de cocina. Tocarla lo marca listo. */
export function TicketCocina({
  ticket, lugar, minutos, tono, seleccionado, puedeMarcar, onMarcar, onSeleccionar,
}: {
  ticket: TicketDeCocina;
  lugar: string;
  minutos: number;
  tono: 'normal' | 'warn' | 'late';
  seleccionado: boolean;
  puedeMarcar: boolean;
  onMarcar: () => void;
  onSeleccionar: () => void;
}) {
  const { order, item } = ticket;
  const { lineas, de, aparte } = lineasDelTicket(ticket.parts, item);
  return (
    <div
      role="button"
      tabIndex={-1}
      data-ticket-id={ticket.id}
      onClick={() => { onSeleccionar(); if (puedeMarcar) onMarcar(); }}
      className={cn(
        'flex cursor-pointer select-none flex-col overflow-hidden rounded-xl border-4 bg-card text-card-foreground shadow-sm transition',
        BORDE_TIEMPO[tono],
        seleccionado && 'ring-4 ring-primary ring-offset-2 ring-offset-background',
        !puedeMarcar && 'cursor-default',
      )}
    >
      <div className="flex items-center justify-between gap-2 border-b bg-muted/50 px-3 py-2">
        <div className="min-w-0">
          <div className="flex items-baseline gap-2">
            <span className="text-3xl font-black leading-none">#{order.number}</span>
            <span className="truncate text-xl font-bold">{lugar}</span>
          </div>
          <div className="text-sm text-muted-foreground">{ORDER_TYPE_LABEL[order.orderType]}</div>
        </div>
        <div className={cn('shrink-0 rounded-lg px-3 py-1 text-2xl font-black tabular-nums', COLOR_TIEMPO[tono])}>
          {minutos} min
        </div>
      </div>
      <div className="flex-1 space-y-1 px-3 py-3">
        {lineas.map((p, i) => (
          <div key={i} className="text-2xl font-bold leading-tight">
            {i === 0 && item.quantity > 1 && <span className="mr-1 text-primary">{item.quantity}×</span>}
            {p}
          </div>
        ))}
        {de && <div className="text-xl leading-snug text-muted-foreground">— {de}</div>}
        {aparte.length > 0 && <div className="text-xl leading-snug text-muted-foreground">Aparte: {aparte.join(', ')}</div>}
        {item.note && (
          <div className="mt-1 rounded-md bg-amber-100 px-2 py-1 text-xl font-semibold text-amber-950">
            {item.note}
          </div>
        )}
      </div>
      {puedeMarcar && (
        <div className="flex items-center justify-center gap-2 border-t bg-primary/10 py-2 text-sm font-semibold text-primary">
          <Check className="h-4 w-4" /> Tocar para marcar listo
        </div>
      )}
    </div>
  );
}
