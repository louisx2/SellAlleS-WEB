'use client';

import { useState } from 'react';
import { useToast } from '@/hooks/use-toast';
import { guardarHuesped } from '@/lib/hotel-api';
import { faltaDelHuesped, huespedObligatorio, type FaltaDelHuesped } from '@/lib/hotel';
import type { Customer, HotelSettings } from '@/lib/types';
import { CambioDialog, useCambio, type PropsDeCambio } from './cambio';
import { FacturarA } from './facturar-a';
import { HuespedCampos, enfocarHuesped } from './huesped-campos';

/** Los datos del huésped, a nombre de quién se factura y las notas. La cuenta no cambia. */
export function HuespedDialog({ ajustes, ...props }: PropsDeCambio & { ajustes: HotelSettings }) {
  const { stay, cliente: suCliente } = props.estadia;
  const { toast } = useToast();
  const cambio = useCambio(props, JSON.stringify([stay.guest, stay.customerId, stay.notes ?? '']));
  const [guest, setGuest] = useState(stay.guest);
  const [notas, setNotas] = useState(stay.notes ?? '');
  const [cliente, setCliente] = useState<Customer | null>(suCliente);
  // Su cliente existe y este rol no lo puede leer: guardar sin tocarlo no lo quita.
  const [tocado, setTocado] = useState(false);
  const [falta, setFalta] = useState<FaltaDelHuesped | null>(null);
  const obligatorio = huespedObligatorio(stay.kind, ajustes);

  const guardar = async () => {
    cambio.setError('');
    const suFalta = faltaDelHuesped(guest, obligatorio);
    setFalta(suFalta);
    if (suFalta) { enfocarHuesped(suFalta.campo); return; }
    const r = await cambio.enviar(() => guardarHuesped(stay.id, {
      guest, notes: notas, customerId: tocado ? cliente?.id ?? null : stay.customerId,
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
        guest={guest} onGuest={(g) => { setGuest(g); setFalta(null); }} notas={notas} onNotas={setNotas}
        obligatorio={obligatorio} falta={falta}
      />
      <FacturarA cliente={cliente} onCliente={(c) => { setCliente(c); setTocado(true); }} />
    </CambioDialog>
  );
}
