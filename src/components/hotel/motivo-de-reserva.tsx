'use client';

import { useRef, useState, type ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from '@/components/ui/dialog';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { useToast } from '@/hooks/use-toast';
import type { RpcResult } from '@/lib/hotel-api';
import { CLASE_ERROR, enfocar } from './campos';

const MOTIVO = 'hr-motivo';

/** Cancelar una reserva, marcar «No llegó» o rechazar una petición: dice qué pasa y pide el motivo (o lo
 *  admite). No va al reporte de anulaciones: no baja ninguna cuenta. */
export function MotivoDeReserva({ open, onClose, titulo, descripcion, boton, obligatorio, hacer, hecho, onCambio }: {
  open: boolean;
  onClose: () => void;
  titulo: string;
  descripcion: ReactNode;
  boton: string;
  obligatorio: boolean;
  hacer: (motivo: string | null) => Promise<RpcResult<void>>;
  /** El aviso al terminar. */
  hecho: string;
  onCambio: () => Promise<void>;
}) {
  const { toast } = useToast();
  const [motivo, setMotivo] = useState('');
  const [falta, setFalta] = useState(false);
  const [error, setError] = useState('');
  const [guardando, setGuardando] = useState(false);
  const enCurso = useRef(false);

  const guardar = async () => {
    if (enCurso.current) return;
    setError('');
    const sin = obligatorio && !motivo.trim();
    setFalta(sin);
    if (sin) { enfocar(MOTIVO); return; }
    enCurso.current = true;
    setGuardando(true);
    const r = await hacer(motivo.trim() || null);
    if (!r.ok) {
      enCurso.current = false;
      setGuardando(false);
      setError(r.sinRespuesta ? 'No llegó la respuesta: el cambio pudo quedar hecho. Cierra y mira la reserva antes de repetirlo.' : r.error);
      void onCambio();
      return;
    }
    onClose();
    void onCambio();
    toast({ title: hecho });
  };

  return (
    <Dialog open={open} onOpenChange={(o) => !o && !guardando && onClose()}>
      <DialogContent className="max-h-[90vh] gap-3 overflow-y-auto p-4 sm:max-w-md sm:gap-4 sm:p-6" onInteractOutside={(e) => e.preventDefault()}>
        <DialogHeader>
          <DialogTitle className="break-words pr-4 leading-tight">{titulo}</DialogTitle>
          <DialogDescription className="break-words">{descripcion}</DialogDescription>
        </DialogHeader>
        <fieldset disabled={guardando} className="min-w-0 space-y-1.5">
          <Label htmlFor={MOTIVO}>{obligatorio ? 'Motivo' : 'Motivo (opcional)'}</Label>
          <Textarea
            id={MOTIVO} rows={2} required={obligatorio} value={motivo}
            onChange={(e) => { setMotivo(e.target.value); setFalta(false); }}
            {...(falta && { 'aria-invalid': true, 'aria-describedby': `${MOTIVO}-falta` })}
          />
          {falta && <p id={`${MOTIVO}-falta`} role="alert" className={CLASE_ERROR}>Escribe el motivo.</p>}
        </fieldset>
        {error && <p role="alert" className={CLASE_ERROR}>{error}</p>}
        <DialogFooter className="gap-2 sm:space-x-0">
          <Button variant="outline" onClick={onClose} disabled={guardando}>Volver</Button>
          <Button variant="destructive" disabled={guardando} onClick={() => void guardar()}>{guardando ? 'Guardando…' : boton}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
