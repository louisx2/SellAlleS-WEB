'use client';

import { Check } from 'lucide-react';
import { aLas, enHoras, masImpuestos } from '@/lib/hotel';
import { cn, formatCurrency } from '@/lib/utils';
import type { HotelRate, PropinaDeLinea } from '@/lib/types';

/** Debajo del nombre de la tarifa; una que se llama «4 horas» no lo dice dos veces. */
const incluye = (t: HotelRate) =>
  t.kind === 'night' ? `por noche${t.checkoutTime ? `, sale ${aLas(t.checkoutTime)}` : ''}`
    : t.name.trim().toLowerCase() === enHoras(t.hours ?? 0) ? 'por horas' : enHoras(t.hours ?? 0);

/** Las tarifas para escoger una. Va dentro de un grupo con su nombre. */
export function TarifaOpciones({ tarifas, escogidaId, actualId, actual = 'la que tiene', itbisIncluido, propina, noCabe, precioDe, onEscoger }: {
  tarifas: HotelRate[];
  escogidaId: string | undefined;
  /** La que tiene la estadía o la reserva, y cómo se dice. */
  actualId?: string;
  actual?: string;
  itbisIncluido: boolean | undefined;
  /** El 10 % de la habitación (`propinaDeHotel`). */
  propina: PropinaDeLinea;
  /** Las que saldrían después de que empiece lo que la habitación tiene apartado. */
  noCabe?: (t: HotelRate) => boolean;
  /** Lo que vale esa tarifa el día que se escogió (o el de la llegada): puede no ser su precio base. */
  precioDe: (t: HotelRate) => number;
  onEscoger: (t: HotelRate) => void;
}) {
  return (
    <>
      {tarifas.map((t) => {
        const suya = t.id === escogidaId;
        const mas = masImpuestos(itbisIncluido, t.itbis, propina);
        const apagada = noCabe?.(t) ?? false;
        return (
          <button
            key={t.id}
            type="button"
            aria-pressed={suya}
            disabled={apagada}
            onClick={() => onEscoger(t)}
            className={cn(
              'flex min-h-14 items-center gap-2 rounded-md border-2 p-3 text-left text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50',
              suya ? 'border-primary bg-primary/10' : 'border-input hover:bg-accent hover:text-accent-foreground',
            )}
          >
            {suya && <Check aria-hidden className="h-4 w-4 shrink-0 text-primary" />}
            <span className="min-w-0 flex-1">
              <span className="block break-words font-medium">{t.name}</span>
              <span className="block text-xs opacity-80">{incluye(t)}{t.id === actualId && ` · ${actual}`}{apagada && ' · no cabe'}</span>
            </span>
            <span className="shrink-0 text-right">
              <span className="block font-semibold">{formatCurrency(precioDe(t))}</span>
              {mas && <span className="block text-xs opacity-80">{mas.trim()}</span>}
            </span>
          </button>
        );
      })}
    </>
  );
}
