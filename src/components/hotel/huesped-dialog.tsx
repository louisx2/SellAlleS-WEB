'use client';

import { useState } from 'react';
import { useToast } from '@/hooks/use-toast';
import { guardarHuesped } from '@/lib/hotel-api';
import { faltaDelHuesped, huespedObligatorio, type FaltaDelHuesped } from '@/lib/hotel';
import type { Customer, HotelSettings } from '@/lib/types';
import { CambioDialog, useCambio, type PropsDeCambio } from './cambio';
import { FacturarA } from './facturar-a';
import { HuespedCampos, enfocarHuesped, useHuespedEditado } from './huesped-campos';

/** Los datos del huésped, a nombre de quién se factura y las notas. La cuenta no cambia. */
export function HuespedDialog({ ajustes, ...props }: PropsDeCambio & { ajustes: HotelSettings }) {
  const { stay, cliente: suCliente } = props.estadia;
  const { toast } = useToast();
  const cambio = useCambio(props, JSON.stringify([stay.guest, stay.customerId, stay.notes ?? '']));
  const { guest, notas, onGuest, onNotas } = useHuespedEditado(stay);
  // undefined: no lo ha tocado, y se queda el que tenga la estadía al guardar, aunque este rol no
  // lo pueda leer.
  const [escogido, setEscogido] = useState<Customer | null>();
  const [falta, setFalta] = useState<FaltaDelHuesped | null>(null);
  const obligatorio = huespedObligatorio(stay.kind, ajustes);

  const guardar = async () => {
    cambio.setError('');
    const suFalta = faltaDelHuesped(guest, obligatorio);
    setFalta(suFalta);
    if (suFalta) { enfocarHuesped(suFalta.campo); return; }
    const r = await cambio.enviar(() => guardarHuesped(stay.id, {
      guest, notes: notas, customerId: escogido === undefined ? stay.customerId : escogido?.id ?? null,
    }));
    if (!r) return;
    props.onClose();
    void props.releer();
    toast({ title: 'Datos guardados' });
  };

  return (
    <CambioDialog
      open={props.open} onClose={props.onClose} cambio={cambio} titulo="Editar huésped" boton="Guardar"
      descripcion="Lo que se cambie aquí queda en el historial de la estadía." onGuardar={() => void guardar()}
    >
      <HuespedCampos
        guest={guest} onGuest={(g) => { onGuest(g); setFalta(null); }} notas={notas} onNotas={onNotas}
        obligatorio={obligatorio} falta={falta}
      />
      <FacturarA cliente={escogido === undefined ? suCliente : escogido} onCliente={setEscogido} />
    </CambioDialog>
  );
}
