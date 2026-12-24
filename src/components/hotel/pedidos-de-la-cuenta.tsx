'use client';

// Los pedidos del Restaurante dentro de la cuenta: cada uno con sus platos, y una sola casilla
// para cobrarlo aparte. Lo que falta es lo que dice la base (`cuenta.pending`), no una cuenta de
// la pantalla.
import Link from 'next/link';
import { Checkbox } from '@/components/ui/checkbox';
import { momentoDelPedido, resumenDePedido, type EstadoDePedido } from '@/lib/hotel';
import { rutaDelPedido } from '@/lib/restaurante';
import { formatQty } from '@/lib/units';
import { cn, formatCurrency } from '@/lib/utils';
import type { LineaPendiente, PedidoDeLaCuenta } from '@/lib/types';

const ESTADO: Record<Exclude<EstadoDePedido, 'por-cobrar'>, string> = {
  pagado: 'Pagado', anulado: 'Anulado', devuelto: 'Devuelto', 'sin-costo': 'Sin costo',
};

/** El enlace a la página del pedido en el Restaurante, con alto para el dedo. */
export function EnlaceAlPedido({ id, children }: { id: string; children: React.ReactNode }) {
  return (
    <Link href={rutaDelPedido(id)} prefetch={false} className="inline-flex min-h-10 items-center font-medium underline">
      {children}
    </Link>
  );
}

export function PedidoEnLaCuenta({ pedido, pendientes, debe, marcado, apagado, conHueco, verPedido, onMarcar }: {
  pedido: PedidoDeLaCuenta;
  pendientes: LineaPendiente[];
  /** Falta por cobrar de verdad; si no, la estadía se cerró sin pagar. */
  debe: boolean;
  marcado: boolean;
  apagado: boolean;
  /** Algún cargo se puede quitar: se deja el hueco, para que los montos queden en fila. */
  conHueco: boolean;
  /** Puede entrar al Restaurante. */
  verPedido: boolean;
  /** Se puede cobrar aparte. */
  onMarcar?: (si: boolean) => void;
}) {
  const { valor, falta, estado } = resumenDePedido(pedido, pendientes);
  const fuera = estado === 'anulado' || estado === 'devuelto';
  const id = `pedido-${pedido.id}`;
  const cuando = momentoDelPedido(pedido.at);

  return (
    <li className="flex items-start gap-3 px-4 py-3">
      {onMarcar && <Checkbox id={id} className="mt-0.5 h-5 w-5" checked={marcado} disabled={apagado} onCheckedChange={(v) => onMarcar(v === true)} />}
      <div className="min-w-0 flex-1 text-sm">
        <label htmlFor={onMarcar && id} className={cn('block break-words font-medium', fuera && 'text-muted-foreground line-through')}>
          Pedido #{pedido.number}{cuando && ` · ${cuando}`}
        </label>
        <ul className="mt-1 space-y-0.5 text-muted-foreground">
          {pedido.items.map((i, n) => (
            <li key={n} className="flex justify-between gap-3">
              <span className="min-w-0 break-words">
                <span className={cn(i.void && 'line-through')}>{formatQty(i.quantity)} × {i.name}</span>
                {i.void ? (pedido.status === 'paid' ? ' · Anulado o devuelto' : ' · Anulado')
                  : estado === 'por-cobrar' && i.paid > 0 && ` · Ya pagado: ${formatQty(i.paid)}`}
              </span>
              <span className={cn('shrink-0 tabular-nums', i.void && 'line-through')}>{formatCurrency(i.quantity * i.unitPrice)}</span>
            </li>
          ))}
        </ul>
        {estado === 'por-cobrar'
          // Con parte pagada, el importe de la derecha no es lo que falta.
          ? <span className="mt-1 block font-medium text-amber-700 dark:text-amber-400">{debe ? 'Por cobrar' : 'Sin pagar'}{falta !== valor && ` ${formatCurrency(falta)}`}</span>
          : <span className={cn('mt-1 block font-medium', estado === 'pagado' ? 'text-emerald-700 dark:text-emerald-400' : 'text-muted-foreground')}>{ESTADO[estado]}</span>}
        {verPedido && <EnlaceAlPedido id={pedido.id}>Ver en el Restaurante<span className="sr-only">: pedido #{pedido.number}</span></EnlaceAlPedido>}
      </div>
      <span className={cn('shrink-0 text-sm font-semibold tabular-nums', fuera && 'font-normal text-muted-foreground')}>{formatCurrency(valor)}</span>
      {conHueco && <span className="-mr-2 w-10 shrink-0" />}
    </li>
  );
}
