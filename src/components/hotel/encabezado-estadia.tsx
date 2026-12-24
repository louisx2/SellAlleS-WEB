'use client';

import type { ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import type { DatosDeLaCuenta } from '@/hooks/use-hotel';
import { DOCUMENTO, avisoDePasada, cuando, preciosDeLaCuenta, quedaPorCobrar, tiempoDeEstadia, tiempoPasado } from '@/lib/hotel';
import { diaDe, precioUnico, sumarDias } from '@/lib/hotel-reservas';
import { cn, formatCurrency } from '@/lib/utils';
import type { HotelSettings } from '@/lib/types';
import { DetalleDeNoches } from './detalle-de-noches';
import { useHoraDeLaEstadia } from './use-ahora';

const ESTILO = {
  ocupada: 'border-blue-600 bg-blue-50 text-blue-950 dark:border-blue-400 dark:bg-blue-950 dark:text-blue-50',
  'por-vencer': 'border-amber-500 bg-amber-50 text-amber-950 dark:border-amber-400 dark:bg-amber-950 dark:text-amber-50',
  pasada: 'border-red-600 bg-red-100 text-red-950 dark:border-red-400 dark:bg-red-950 dark:text-red-50',
  fin: 'border-muted-foreground/60 bg-muted text-foreground',
};

function Dato({ nombre, ancho, children }: { nombre: string; ancho?: boolean; children: ReactNode }) {
  return (
    <div className={cn('min-w-0', ancho && 'col-span-2')}>
      <dt className="text-xs text-muted-foreground">{nombre}</dt>
      <dd className="text-pretty break-words text-sm font-medium">{children}</dd>
    </div>
  );
}

/** Quién está, con qué tarifa, hasta cuándo y cómo va de tiempo. Si se pasó y nadie lo está
 *  sumando, arriba va el aviso con lo que se puede hacer. */
export function EncabezadoEstadia({
  estadia, ajustes, tipo, piso, mas, apagado, noAceptaCargos, onAgregar, onCambiarTarifa, onSalida,
}: {
  estadia: DatosDeLaCuenta;
  ajustes: HotelSettings;
  tipo: string | undefined;
  piso: string | undefined;
  /** Lo que se les suma a los precios (`masImpuestos`). */
  mas: string;
  apagado: boolean;
  noAceptaCargos: boolean;
  /** Las tres van undefined si el rol no puede. */
  onAgregar?: (cuantas: number) => void;
  onCambiarTarifa?: () => void;
  onSalida?: () => void;
}) {
  const { stay, cuenta, cliente } = estadia;
  const { guest } = stay;
  const ahora = useHoraDeLaEstadia(estadia);
  const enCasa = stay.status === 'in_house';
  const tiempo = enCasa ? tiempoDeEstadia(stay, ahora, ajustes) : null;
  const minutos = Math.floor((ahora.getTime() - stay.expectedOutAt.getTime()) / 60_000);
  const pasada = avisoDePasada(stay, minutos, ajustes);
  // Las noches de la cuenta se cuentan desde la salida prevista hacia atrás.
  const noches = stay.kind === 'night' ? preciosDeLaCuenta(cuenta) : [];
  const variosPrecios = noches.length > 0 && precioUnico(noches) == null;
  const estado = stay.status === 'void' ? 'Anulada'
    : tiempo ? `En casa · ${tiempo.detalle}`
      : quedaPorCobrar(stay, cuenta) ? 'Salió · por cobrar'
        : stay.unpaidAmount != null ? 'Cerrada sin pagar' : 'Salió';

  return (
    <div className="space-y-4">
      {pasada && (
        // No es una alerta: cada minuto cambia, y el lector de pantalla la leería otra vez.
        <div role="group" aria-label="Se pasó de la hora" className={cn('space-y-3 rounded-lg border-2 p-4', ESTILO.pasada)}>
          <div className="text-sm">
            <p className="text-base font-semibold">Se pasó de la hora: {tiempoPasado(minutos)}</p>
            <p>
              Ese tiempo no se suma solo, porque {stay.chargesOvertime
                ? `esta tarifa no tiene precio de ${stay.kind === 'night' ? 'salida tarde' : 'hora extra'}`
                : 'esta estadía se abrió, o cambió de tarifa, con el tiempo extra apagado'}.
              {!pasada.seAgrega && ' Para cobrarlo, cambia la tarifa.'}
            </p>
          </div>
          {(onAgregar || onSalida) && (
            <div className="flex flex-wrap gap-2">
              {pasada.seAgrega
                ? onAgregar && <Button size="sm" disabled={apagado} onClick={() => onAgregar(pasada.cubre)}>{stay.kind === 'night' ? 'Agregar noche' : 'Agregar horas'}</Button>
                : onCambiarTarifa && <Button size="sm" disabled={apagado} onClick={onCambiarTarifa}>Cambiar tarifa</Button>}
              {onSalida && <Button size="sm" variant="outline" className="text-foreground" disabled={apagado} onClick={onSalida}>Dar salida sin cobrar</Button>}
            </div>
          )}
        </div>
      )}

      <Card>
        <CardContent className="space-y-4 p-4">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div className="min-w-0">
              <p className="break-words text-lg font-semibold">
                {guest.name ?? 'Huésped sin nombre'}
                {noAceptaCargos && (
                  <span className="ml-2 inline-block rounded-full border border-amber-500 px-2 py-0.5 align-middle text-xs font-semibold">No acepta cargos</span>
                )}
              </p>
              <p className="break-words text-sm text-muted-foreground">{[`Estadía #${stay.number}`, tipo, piso].filter(Boolean).join(' · ')}</p>
            </div>
            <span className={cn('rounded-full border px-3 py-1 text-sm font-semibold', ESTILO[tiempo?.clave ?? 'fin'])}>{estado}</span>
          </div>
          <dl className="grid grid-cols-2 gap-x-4 gap-y-3 sm:grid-cols-4">
            <Dato nombre="Tarifa" ancho={variosPrecios}>
              {stay.rateName}<br />
              {variosPrecios
                ? <><DetalleDeNoches precios={noches} desde={sumarDias(diaDe(stay.expectedOutAt), -noches.length)} />{mas}</>
                : <>{formatCurrency(precioUnico(noches) ?? stay.unitPrice)}{stay.kind === 'night' && ' por noche'}{mas}</>}
            </Dato>
            <Dato nombre="Entrada">{cuando(stay.checkedInAt, ahora)}</Dato>
            <Dato nombre="Salida prevista">{cuando(stay.expectedOutAt, ahora)}</Dato>
            {stay.checkedOutAt && <Dato nombre="Salió">{cuando(stay.checkedOutAt, ahora)}</Dato>}
            <Dato nombre="Facturar a">{cliente?.name ?? 'Consumidor final'}</Dato>
            {guest.doc && <Dato nombre={DOCUMENTO[guest.docType ?? 'other']}>{guest.doc}</Dato>}
            {guest.phone && <Dato nombre="Teléfono">{guest.phone}</Dato>}
            {guest.nationality && <Dato nombre="Nacionalidad">{guest.nationality}</Dato>}
            {guest.plate && <Dato nombre="Placa">{guest.plate}</Dato>}
            {guest.companions.length > 0 && (
              <Dato nombre="Acompañantes">{guest.companions.map((c) => (c.doc ? `${c.name} (${c.doc})` : c.name)).join(', ')}</Dato>
            )}
          </dl>
          {stay.notes && <p className="whitespace-pre-line break-words text-sm"><span className="text-muted-foreground">Notas:</span> {stay.notes}</p>}
          {stay.closedReason && <p className="break-words text-sm"><span className="text-muted-foreground">Motivo del cierre sin pagar:</span> {stay.closedReason}</p>}
        </CardContent>
      </Card>
    </div>
  );
}
