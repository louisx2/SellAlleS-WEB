'use client';

import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Plus, X } from 'lucide-react';
import { formatCedula } from '@/lib/format';
import { DOCUMENTO, cambiosDelFormulario, type FaltaDelHuesped } from '@/lib/hotel';
import type { HotelGuest, HotelStay } from '@/lib/types';
import { CLASE_ERROR, CLASE_SELECT, enfocar } from './campos';

/** Pone el cursor en lo que falta. */
export const enfocarHuesped = (campo: FaltaDelHuesped['campo']) => enfocar(`hg-${campo}`);

/** Los datos de una estadía que ya existe, para corregirlos. La base guarda el formulario entero, así
 *  que aquí solo se recuerda lo que la persona cambió: lo demás es siempre lo de la última lectura,
 *  y guardar no deshace lo que otra caja corrigió mientras tanto. */
export function useHuespedEditado(stay: Pick<HotelStay, 'guest' | 'notes'>) {
  const [cambios, setCambios] = useState<Partial<HotelGuest>>({});
  const [notas, onNotas] = useState<string>();
  const guest: HotelGuest = { ...stay.guest, ...cambios };
  const onGuest = (g: HotelGuest) => setCambios((c) => ({ ...c, ...cambiosDelFormulario(guest, g) }));
  return { guest, onGuest, notas: notas ?? stay.notes ?? '', onNotas };
}

/** Los datos del huésped y las notas de la estadía. Guarda lo que se escribe en quien lo usa;
 *  `autoComplete` va apagado: en la PC de recepción, el navegador no debe recordar huéspedes. */
export function HuespedCampos({ guest, onGuest, notas, onNotas, obligatorio, falta }: {
  guest: HotelGuest;
  onGuest: (g: HotelGuest) => void;
  notas: string;
  onNotas: (v: string) => void;
  /** El nombre y el documento hacen falta. */
  obligatorio: boolean;
  /** Lo que faltó al guardar (`faltaDelHuesped`): se dice junto a su campo, que en el teléfono es
   *  lo que queda a la vista. */
  falta: FaltaDelHuesped | null;
}) {
  const [mas, setMas] = useState(() => !!(guest.phone || guest.nationality || guest.plate || guest.companions.length || notas));
  const poner = (c: Partial<HotelGuest>) => onGuest({ ...guest, ...c });
  const tipo = guest.docType ?? 'cedula';
  const ponerAcompanante = (i: number, c: Partial<HotelGuest['companions'][number]>) =>
    poner({ companions: guest.companions.map((a, j) => (j === i ? { ...a, ...c } : a)) });
  const marca = obligatorio ? '' : ' (opcional)';
  const aviso = (campo: FaltaDelHuesped['campo']) =>
    falta?.campo === campo && <p id={`hg-falta-${campo}`} role="alert" className={CLASE_ERROR}>{falta.texto}</p>;
  const marcado = (campo: FaltaDelHuesped['campo']) =>
    (falta?.campo === campo ? { 'aria-invalid': true, 'aria-describedby': `hg-falta-${campo}` } : {});

  return (
    <div className="space-y-4">
      <div className="space-y-1.5">
        <Label htmlFor="hg-name">Nombre del huésped{marca}</Label>
        <Input id="hg-name" autoComplete="off" required={obligatorio} {...marcado('name')} value={guest.name ?? ''} onChange={(e) => poner({ name: e.target.value })} />
        {aviso('name')}
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="space-y-1.5">
          <Label htmlFor="hg-tipo">Tipo de documento</Label>
          <select
            id="hg-tipo" className={CLASE_SELECT} value={tipo}
            onChange={(e) => poner({ docType: e.target.value as HotelGuest['docType'] })}
          >
            {Object.entries(DOCUMENTO).map(([k, t]) => <option key={k} value={k}>{t}</option>)}
          </select>
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="hg-doc">Número del documento{marca}</Label>
          <Input
            id="hg-doc" autoComplete="off" required={obligatorio} {...marcado('doc')} inputMode={tipo === 'cedula' ? 'numeric' : 'text'}
            value={guest.doc ?? ''}
            // El tipo viaja desde que hay un número, aunque nadie toque la lista.
            onChange={(e) => poner({ docType: tipo, doc: tipo === 'cedula' ? formatCedula(e.target.value) : e.target.value })}
          />
          {aviso('doc')}
        </div>
      </div>

      {!mas ? (
        <Button type="button" variant="ghost" size="sm" className="h-auto min-h-9 whitespace-normal text-left" onClick={() => setMas(true)}>
          <Plus /> Teléfono, placa, acompañantes y notas
        </Button>
      ) : (
        <>
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="hg-tel">Teléfono (opcional)</Label>
              <Input id="hg-tel" type="tel" autoComplete="off" value={guest.phone ?? ''} onChange={(e) => poner({ phone: e.target.value })} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="hg-nac">Nacionalidad (opcional)</Label>
              <Input id="hg-nac" autoComplete="off" value={guest.nationality ?? ''} onChange={(e) => poner({ nationality: e.target.value })} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="hg-placa">Placa del vehículo (opcional)</Label>
              <Input id="hg-placa" autoComplete="off" value={guest.plate ?? ''} onChange={(e) => poner({ plate: e.target.value })} />
            </div>
          </div>
          <div className="space-y-2">
            <p className="text-sm font-medium leading-none">Acompañantes (opcional)</p>
            {guest.companions.map((a, i) => (
              // Por posición: la fila no tiene otra identidad, y los campos son controlados.
              <div key={i} className="flex items-center gap-2">
                <Input
                  // El foco va al primero sin nombre, que es el que falta.
                  id={i === guest.companions.findIndex((x) => !x.name.trim()) ? 'hg-companions' : undefined}
                  autoComplete="off" aria-label={`Nombre del acompañante ${i + 1}`} placeholder="Nombre"
                  value={a.name} onChange={(e) => ponerAcompanante(i, { name: e.target.value })}
                />
                <Input
                  autoComplete="off" aria-label={`Documento del acompañante ${i + 1}`} placeholder="Documento"
                  value={a.doc ?? ''} onChange={(e) => ponerAcompanante(i, { doc: e.target.value })}
                />
                <Button
                  type="button" variant="ghost" size="icon" className="shrink-0" aria-label={`Quitar al acompañante ${i + 1}`}
                  onClick={() => poner({ companions: guest.companions.filter((_, j) => j !== i) })}
                >
                  <X />
                </Button>
              </div>
            ))}
            {aviso('companions')}
            <Button type="button" variant="outline" size="sm" onClick={() => poner({ companions: [...guest.companions, { name: '' }] })}>
              <Plus /> Agregar acompañante
            </Button>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="hg-notas">Notas (opcional)</Label>
            <Textarea id="hg-notas" rows={2} value={notas} onChange={(e) => onNotas(e.target.value)} />
          </div>
        </>
      )}
    </div>
  );
}
