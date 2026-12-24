'use client';

import { Card, CardContent } from '@/components/ui/card';
import { cuando, renglonDeBitacora, sinQue } from '@/lib/hotel';
import { formatCurrency } from '@/lib/utils';
import type { HotelLogEntry } from '@/lib/types';

/** Lo que se le hizo a la estadía: quién, cuándo, qué, cuánto valía la cuenta y el motivo. */
export function HistorialEstadia({ bitacora, conHuesped, mas }: {
  bitacora: HotelLogEntry[];
  /** Quien lo mira puede ver los datos del huésped. */
  conHuesped: boolean;
  /** Lo que se les suma a los precios al cobrar (`masImpuestos`): los montos de aquí no lo llevan. */
  mas: string;
}) {
  const ahora = new Date();
  return (
    <Card>
      <CardContent className="p-0">
        <div className="flex flex-wrap items-baseline justify-between gap-x-3 border-b px-4 py-3">
          <h2 className="text-lg font-semibold">Historial</h2>
          {mas && bitacora.length > 0 && <p className="text-xs text-muted-foreground">Los montos van sin {sinQue(mas)}.</p>}
        </div>
        {bitacora.length === 0 ? <p className="p-4 text-sm text-muted-foreground">Todavía no se ha cambiado nada.</p> : (
          <ul className="divide-y">
            {bitacora.map((e) => {
              const { titulo, detalles } = renglonDeBitacora(e, formatCurrency, conHuesped);
              return (
                <li key={e.id} className="space-y-0.5 px-4 py-3 text-sm">
                  <p className="break-words font-medium">{titulo}</p>
                  <p className="text-xs text-muted-foreground">{cuando(e.createdAt, ahora)}{e.userName && ` · ${e.userName}`}</p>
                  {detalles.map((d) => <p key={d} className="break-words">{d}</p>)}
                  {e.amountBefore !== e.amountAfter && (
                    <p className={e.isReduction ? 'font-medium text-amber-700 dark:text-amber-400' : undefined}>
                      {e.isReduction ? 'La cuenta bajó' : 'La cuenta subió'}: {formatCurrency(e.amountBefore)} → {formatCurrency(e.amountAfter)}
                    </p>
                  )}
                  {e.reason && <p className="break-words"><span className="text-muted-foreground">Motivo:</span> {e.reason}</p>}
                </li>
              );
            })}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}
