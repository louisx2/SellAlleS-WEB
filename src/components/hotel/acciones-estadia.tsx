'use client';

import { ChevronDown } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import type { AccionDeEstadia } from '@/lib/hotel';
import type { HotelRateKind } from '@/lib/types';

const MAS: [AccionDeEstadia, string][] = [
  ['quitar-noches', 'Quitar noches'], ['precio', 'Cambiar precio'], ['perdonar', 'Perdonar tiempo extra'],
  ['sin-pagar', 'Cerrar sin pagar'], ['anular', 'Anular estadía'],
];

/** Lo que este rol le puede hacer ahora a la estadía. Sin nada, no pinta nada. */
export function AccionesEstadia({ acciones, kind, apagado, noAceptaCargos, onAccion }: {
  acciones: ReadonlySet<AccionDeEstadia>;
  kind: HotelRateKind;
  apagado: boolean;
  noAceptaCargos: boolean;
  onAccion: (a: AccionDeEstadia) => void;
}) {
  const botones = ([
    ['producto', 'Agregar producto'], ['tiempo', kind === 'night' ? 'Agregar noches' : 'Agregar horas'],
    ['tarifa', 'Cambiar tarifa'], ['habitacion', 'Cambiar habitación'], ['huesped', 'Editar huésped'],
  ] as [AccionDeEstadia, string][]).filter(([a]) => acciones.has(a));
  const mas = MAS.filter(([a]) => acciones.has(a));
  const hayMas = mas.length > 0 || acciones.has('cargos');
  if (botones.length === 0 && !hayMas && !acciones.has('salida')) return null;

  return (
    <div role="group" aria-label="Acciones de la estadía" className="grid grid-cols-2 gap-2 sm:flex sm:flex-wrap">
      {acciones.has('salida') && (
        <Button className="col-span-2 border-primary font-semibold" variant="outline" disabled={apagado} onClick={() => onAccion('salida')}>Dar salida</Button>
      )}
      {botones.map(([a, texto]) => (
        <Button key={a} variant="outline" className="h-auto min-h-10 whitespace-normal" disabled={apagado} onClick={() => onAccion(a)}>{texto}</Button>
      ))}
      {hayMas && (
        // Sin `modal`: un menú modal que abre un diálogo deja la página congelada.
        <DropdownMenu modal={false}>
          <DropdownMenuTrigger asChild>
            <Button variant="outline" disabled={apagado}>Más <ChevronDown /></Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            {acciones.has('cargos') && (
              <DropdownMenuCheckboxItem className="min-h-10" checked={noAceptaCargos} onCheckedChange={() => onAccion('cargos')}>
                No acepta cargos
              </DropdownMenuCheckboxItem>
            )}
            {mas.map(([a, texto]) => (
              <DropdownMenuItem key={a} className="min-h-10" onSelect={() => onAccion(a)}>{texto}</DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    </div>
  );
}
