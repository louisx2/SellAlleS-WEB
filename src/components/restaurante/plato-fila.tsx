'use client';

import { Button } from '@/components/ui/button';
import { formatCurrency } from '@/lib/utils';
import { ITEM_STATUS_LABEL } from '@/lib/restaurante';
import type { RestaurantItemStatus, RestaurantOrderItem } from '@/lib/types';

const ESTILO_ESTADO: Record<RestaurantItemStatus, string> = {
  pending: 'bg-muted text-muted-foreground',
  in_kitchen: 'bg-amber-100 text-amber-800',
  ready: 'bg-green-600 text-white',
  delivered: 'bg-blue-100 text-blue-800',
  void: 'bg-red-100 text-red-700',
};

/** El nombre guardado ya lleva las opciones entre paréntesis: se quitan para listarlas aparte. */
function nombreBase(item: RestaurantOrderItem): string {
  if (item.options.length === 0) return item.name;
  const sufijo = ` (${item.options.map((o) => o.name).join(', ')})`;
  return item.name.endsWith(sufijo) ? item.name.slice(0, -sufijo.length) : item.name;
}

type Props = {
  item: RestaurantOrderItem;
  /** Se puede entregar (permiso restaurant edit). */
  canDeliver: boolean;
  /** Se puede quitar o anular: pedido abierto y permiso restaurant edit
   *  (y restaurant-void si ya se envió). */
  canVoid: boolean;
  busy: boolean;
  /** Lo ya cobrado de este plato en las partes vivas de la cuenta (0 o nada: sin cobrar). */
  pagado?: number;
  onEntregar: (item: RestaurantOrderItem) => void;
  onAnular: (item: RestaurantOrderItem) => void;
  /** Devolver un plato ya cobrado (solo quien puede devolver). El pedido solo lo pasa
   *  si el plato tiene algo pagado; con esto puesto el botón es «Devolver» en vez de «Anular plato». */
  onDevolver?: (item: RestaurantOrderItem) => void;
};

/** Una cantidad como la escribe la gente: 2, 0.5, 1.33. */
const cantidad = (n: number) => n.toLocaleString('es-DO', { maximumFractionDigits: 3 });

export function PlatoFila({ item, canDeliver, canVoid, busy, pagado = 0, onEntregar, onAnular, onDevolver }: Props) {
  const anulado = item.status === 'void';
  const total = Math.round(item.quantity * item.unitPrice * 100) / 100;
  const porEnviar = item.status === 'pending';
  const pagadoTexto = anulado || !(pagado > 0) || !(item.quantity > 0)
    ? null
    : pagado >= item.quantity
      ? 'Pagado'
      : `${cantidad(pagado)} de ${cantidad(item.quantity)} pagado`;

  return (
    <div className={`flex gap-3 p-3 ${anulado ? 'opacity-60' : ''}`}>
      <div className="w-7 shrink-0 pt-0.5 text-right font-semibold tabular-nums">{item.quantity}×</div>
      <div className="min-w-0 flex-1 space-y-1">
        <div className="flex items-start justify-between gap-2">
          <span className={`font-medium leading-tight ${anulado ? 'line-through' : ''}`}>{nombreBase(item)}</span>
          <span className={`shrink-0 text-sm tabular-nums ${anulado ? 'line-through' : ''}`}>{formatCurrency(total)}</span>
        </div>
        {item.options.length > 0 && (
          <div className="text-xs text-muted-foreground">
            {item.options.map((o) => o.name + (o.priceDelta > 0 ? ` (+${formatCurrency(o.priceDelta)})` : '')).join(' · ')}
          </div>
        )}
        {item.note && <div className="text-xs italic text-muted-foreground">Nota: {item.note}</div>}
        {anulado && item.cancelReason && <div className="text-xs text-red-700">Motivo: {item.cancelReason}</div>}
        <div className="flex flex-wrap items-center gap-2 pt-0.5">
          <span className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${ESTILO_ESTADO[item.status]}`}>
            {ITEM_STATUS_LABEL[item.status]}
          </span>
          {porEnviar && item.hold && (
            <span className="rounded-full border border-amber-500 px-2 py-0.5 text-[11px] font-semibold text-amber-700">Retenido</span>
          )}
          {pagadoTexto && <span className="text-xs text-muted-foreground">{pagadoTexto}</span>}
          <span className="flex-1" />
          {canDeliver && item.status === 'ready' && (
            <Button size="sm" className="h-8" disabled={busy} onClick={() => onEntregar(item)}>Entregar</Button>
          )}
          {onDevolver && !anulado && (
            <Button size="sm" variant="ghost" className="h-8 text-destructive hover:text-destructive" disabled={busy} onClick={() => onDevolver(item)}>
              Devolver
            </Button>
          )}
          {canVoid && !anulado && !onDevolver && (
            <Button size="sm" variant="ghost" className="h-8 text-destructive hover:text-destructive" disabled={busy} onClick={() => onAnular(item)}>
              {porEnviar ? 'Quitar' : 'Anular plato'}
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}
