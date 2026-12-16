'use client';

import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { useToast } from '@/hooks/use-toast';
import { agregarHoras, agregarNoches } from '@/lib/hotel-api';
import { MAX_NOCHES, cuando, enHoras, enNoches, nochesDe, salidaAlAgregar } from '@/lib/hotel';
import { formatCurrency, round2 } from '@/lib/utils';
import type { HotelSettings } from '@/lib/types';
import { CampoCuantas } from './campo-cuantas';
import { enfocar } from './campos';
import { CambioDialog, useCambio, type PropsDeCambio } from './cambio';
import { useHoraDeLaEstadia } from './use-ahora';

/** Agregar noches, u horas: lo que lleve la estadía. */
export function TiempoDialog({ inicial, ajustes, mas, onCambiarTarifa, ...props }: PropsDeCambio & {
  /** Cuántas se proponen: las que cubren lo que se pasó. */
  inicial: number;
  ajustes: HotelSettings;
  /** « + ITBIS», si a los precios se les suma. */
  mas: string;
  /** null si no se puede. */
  onCambiarTarifa: (() => void) | null;
}) {
  const { stay, cuenta } = props.estadia;
  const { toast } = useToast();
  const cambio = useCambio(props);
  const ahora = useHoraDeLaEstadia(props.estadia);
  const [cuantas, setCuantas] = useState(String(inicial));
  const porNoche = stay.kind === 'night';
  const precio = porNoche ? stay.unitPrice : stay.extraHourPrice;
  const n = nochesDe(cuantas);
  // La noche nueva cubre las horas de salida tarde que ya estaban en la cuenta.
  const cubre = porNoche ? round2(cuenta.charges.reduce((s, c) => (c.kind === 'extra' ? s + c.value : s), 0)) : 0;

  const guardar = async () => {
    if (n == null) { enfocar('ht-cuantas'); return; }
    if (!await cambio.enviar(() => (porNoche ? agregarNoches : agregarHoras)(stay.id, n))) return;
    props.onClose();
    void props.releer();
    toast({ title: `${porNoche ? enNoches(n) : enHoras(n)} más en la cuenta` });
  };

  return (
    <CambioDialog
      open={props.open} onClose={props.onClose} cambio={cambio} sinBoton={precio == null}
      titulo={porNoche ? 'Agregar noches' : 'Agregar horas'}
      descripcion={precio == null ? 'Esta tarifa no tiene precio de hora extra, así que no se le pueden agregar horas.'
        : `A ${formatCurrency(precio)}${mas} ${porNoche ? 'la noche' : 'la hora'}. Ahora sale ${cuando(stay.expectedOutAt, ahora)}`}
      boton={n == null ? 'Agregar' : `Agregar ${porNoche ? enNoches(n) : enHoras(n)}`}
      onGuardar={() => void guardar()}
      pie={precio == null && onCambiarTarifa && <Button onClick={onCambiarTarifa}>Cambiar tarifa</Button>}
    >
      {precio != null && (
        <>
          <CampoCuantas
            id="ht-cuantas" etiqueta={porNoche ? 'Noches' : 'Horas'} forma={porNoche ? 'noche' : 'hora'}
            max={MAX_NOCHES} valor={cuantas} onValor={setCuantas}
          />
          {n != null && (
            <div className="space-y-1 rounded-md bg-muted p-3 text-sm">
              <p>Sale <span className="font-semibold">{cuando(salidaAlAgregar(stay, n, ahora, ajustes), ahora)}</span></p>
              <p>Suma <span className="font-semibold">{formatCurrency(round2(precio * n))}</span>{mas}</p>
              {cubre > 0 && <p>La salida tarde ({formatCurrency(cubre)}{mas}) se quita: la noche nueva la cubre.</p>}
            </div>
          )}
        </>
      )}
    </CambioDialog>
  );
}
