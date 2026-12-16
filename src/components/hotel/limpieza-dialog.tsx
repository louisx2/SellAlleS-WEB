'use client';

import { useRef, useState } from 'react';
import Link from 'next/link';
import { Button } from '@/components/ui/button';
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from '@/components/ui/dialog';
import { useToast } from '@/hooks/use-toast';
import { marcarHabitacion } from '@/lib/hotel-api';
import { cuando, grupoDeHabitacion, type GrupoDeHabitacion } from '@/lib/hotel';
import type { HotelRoom } from '@/lib/types';
import { CLASE_ERROR } from './campos';

const COMO_ESTA: Record<GrupoDeHabitacion, string> = {
  libre: 'Está lista.', ocupada: 'Está ocupada.', limpiar: 'Está por limpiar.', fuera: 'Está fuera de servicio.',
};

/** Una habitación vacía: marcarla lista o por limpiar, o ver por qué está fuera de servicio. Se
 *  monta de nuevo en cada apertura (`key`). */
export function LimpiezaDialog({ open, room, puede, onClose, onCambio }: {
  open: boolean;
  room: HotelRoom;
  puede: { marcar: boolean; configurar: boolean };
  onClose: () => void;
  /** Esta habitación cambió, o pudo cambiar: hay que volver a leer el mapa. */
  onCambio: () => void;
}) {
  const { toast } = useToast();
  const grupo = grupoDeHabitacion(room);
  // Si otra persona la cambia con el diálogo abierto, el botón se quita. Sin esto, «Marcar lista»
  // se volvería «Marcar por limpiar» debajo del dedo.
  const [alAbrir] = useState(grupo);
  const [guardando, setGuardando] = useState(false);
  const enCurso = useRef(false);
  const [error, setError] = useState('');
  const sePuede = puede.marcar && (grupo === 'limpiar' || grupo === 'libre') && (guardando || grupo === alAbrir);
  const lista = alAbrir === 'limpiar'; // lo que haría el botón

  const marcar = async () => {
    if (enCurso.current) return;
    enCurso.current = true;
    setGuardando(true);
    setError('');
    const r = await marcarHabitacion(room.id, lista);
    if (!r.ok) { enCurso.current = false; setGuardando(false); setError(r.error); onCambio(); return; }
    // `enCurso` se queda en true: un segundo toque mientras se cierra no hace nada.
    onClose();
    onCambio();
    toast({ title: `La habitación ${room.name} quedó ${lista ? 'lista' : 'por limpiar'}` });
  };

  return (
    <Dialog open={open} onOpenChange={(o) => !o && !guardando && onClose()}>
      <DialogContent className="sm:max-w-sm max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="break-words pr-4 leading-tight">Habitación {room.name}</DialogTitle>
          <DialogDescription>{COMO_ESTA[grupo]}</DialogDescription>
        </DialogHeader>
        <div className="space-y-2 text-sm">
          {grupo === 'fuera' && <p className="break-words"><span className="font-medium">Motivo:</span> {room.outOfServiceReason}</p>}
          {grupo === 'fuera' && puede.configurar && (
            <p>Se cambia en <Link href="/hotel/config" className="font-medium text-primary underline">Configuración de Hotel</Link>.</p>
          )}
          {grupo !== 'fuera' && room.cleanedAt && (
            <p className="text-muted-foreground">
              {/* Sin punto: la hora ya termina en «p. m.». */}
              La última vez quedó lista {cuando(room.cleanedAt, new Date())}{room.cleanedBy && ` (${room.cleanedBy})`}
            </p>
          )}
          {error && sePuede && <p role="alert" className={CLASE_ERROR}>{error}</p>}
        </div>
        <DialogFooter className="gap-2 sm:space-x-0">
          <Button variant="outline" onClick={onClose} disabled={guardando}>Cerrar</Button>
          {sePuede && (
            <Button onClick={() => void marcar()} disabled={guardando}>
              {guardando ? 'Guardando…' : lista ? 'Marcar lista' : 'Marcar por limpiar'}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
