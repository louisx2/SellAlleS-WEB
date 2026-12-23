'use client';

import { useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { useToast } from '@/hooks/use-toast';
import { nombreDePiso } from '@/lib/hotel';
import { bloquear } from '@/lib/hotel-api';
import { diaDe, fechas } from '@/lib/hotel-reservas';
import type { HotelRoom, HotelRoomType } from '@/lib/types';
import { CLASE_ERROR, CLASE_SELECT, enfocar } from './campos';

type Campo = 'habitacion' | 'desde' | 'hasta' | 'motivo';

const esDia = (d: string) => /^\d{4}-\d{2}-\d{2}$/.test(d);

/** Fechas en que una habitación no se reserva (pintura, una reparación), con su motivo. Se monta de
 *  nuevo en cada apertura (`key`). Si choca con algo, lo dice la base. */
export function BloqueoDialog({ open, onClose, branchId, rooms, types, onHecho }: {
  open: boolean;
  onClose: () => void;
  branchId: string;
  /** Todas las de la sucursal. */
  rooms: HotelRoom[];
  types: HotelRoomType[];
  /** Vuelve a leer el calendario. */
  onHecho: () => void;
}) {
  const { toast } = useToast();
  const hoy = diaDe(new Date());
  const [roomId, setRoomId] = useState('');
  const [desde, setDesde] = useState(hoy);
  const [hasta, setHasta] = useState(hoy);
  const [motivo, setMotivo] = useState('');
  const [falta, setFalta] = useState<{ campo: Campo; texto: string } | null>(null);
  const [error, setError] = useState('');
  const [guardando, setGuardando] = useState(false);
  const enCurso = useRef(false);

  const activas = rooms.filter((h) => h.isActive);
  const nombreDelTipo = (id: string) => types.find((t) => t.id === id)?.name ?? '';
  const limpiar = () => { setFalta(null); setError(''); };

  const faltaAlgo = (): { campo: Campo; texto: string } | null => {
    if (!roomId) return { campo: 'habitacion', texto: 'Escoge la habitación.' };
    if (!esDia(desde)) return { campo: 'desde', texto: 'Escoge las fechas del bloqueo.' };
    if (!esDia(hasta)) return { campo: 'hasta', texto: 'Escoge las fechas del bloqueo.' };
    if (hasta < desde) return { campo: 'hasta', texto: 'La fecha final no puede ser antes de la inicial.' };
    if (!motivo.trim()) return { campo: 'motivo', texto: 'Escribe el motivo.' };
    return null;
  };

  const guardar = async () => {
    if (enCurso.current) return;
    setError('');
    const suFalta = faltaAlgo();
    setFalta(suFalta);
    if (suFalta) { enfocar(`hb-${suFalta.campo}`); return; }
    enCurso.current = true;
    setGuardando(true);
    const r = await bloquear({ branchId, roomId, desde, hasta, reason: motivo.trim() });
    if (!r.ok) {
      enCurso.current = false;
      setGuardando(false);
      setError(r.sinRespuesta ? 'No llegó la respuesta: el bloqueo pudo quedar hecho. Mira el calendario antes de repetirlo.' : r.error);
      onHecho();
      return;
    }
    onClose();
    onHecho();
    const room = rooms.find((h) => h.id === roomId);
    toast({ title: `Habitación ${room?.name ?? ''} bloqueada ${fechas(r.data.startsOn, r.data.endsOn)}` });
  };

  const marcado = (campo: Campo) =>
    (falta?.campo === campo ? { 'aria-invalid': true, 'aria-describedby': `hb-falta-${campo}` } : {});
  const aviso = (campo: Campo) =>
    falta?.campo === campo && <p id={`hb-falta-${campo}`} role="alert" className={CLASE_ERROR}>{falta.texto}</p>;

  return (
    <Dialog open={open} onOpenChange={(o) => !o && !guardando && onClose()}>
      {/* Un toque afuera no bota lo que ya se escribió: se cierra con Cancelar, la X o Esc. */}
      <DialogContent className="max-h-[90vh] gap-3 overflow-y-auto p-4 sm:max-w-md sm:gap-4 sm:p-6" onInteractOutside={(e) => e.preventDefault()}>
        <DialogHeader>
          <DialogTitle className="leading-tight">Bloquear fechas</DialogTitle>
          <DialogDescription>Esos días la habitación no se puede reservar. Cuentan los dos: del 18 al 20 son tres días.</DialogDescription>
        </DialogHeader>

        <fieldset disabled={guardando} className="min-w-0 space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="hb-habitacion">Habitación</Label>
            <select
              id="hb-habitacion" className={CLASE_SELECT} value={roomId} {...marcado('habitacion')}
              onChange={(e) => { setRoomId(e.target.value); limpiar(); }}
            >
              <option value="">Escoge una…</option>
              {activas.map((h) => (
                <option key={h.id} value={h.id}>{[h.name, nombreDelTipo(h.typeId), h.floor && nombreDePiso(h.floor)].filter(Boolean).join(' · ')}</option>
              ))}
            </select>
            {aviso('habitacion')}
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="hb-desde">Desde</Label>
              <Input
                id="hb-desde" type="date" min={hoy} value={desde} {...marcado('desde')}
                // Correr el comienzo más allá del final arrastra el final.
                onChange={(e) => { setDesde(e.target.value); if (esDia(e.target.value) && hasta < e.target.value) setHasta(e.target.value); limpiar(); }}
              />
              {aviso('desde')}
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="hb-hasta">Hasta</Label>
              <Input
                id="hb-hasta" type="date" min={esDia(desde) ? desde : hoy} value={hasta} {...marcado('hasta')}
                onChange={(e) => { setHasta(e.target.value); limpiar(); }}
              />
              {aviso('hasta')}
            </div>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="hb-motivo">Motivo</Label>
            <Textarea
              id="hb-motivo" rows={2} required value={motivo} placeholder="Pintura, reparación…" {...marcado('motivo')}
              onChange={(e) => { setMotivo(e.target.value); limpiar(); }}
            />
            {aviso('motivo')}
          </div>
        </fieldset>

        {error && <p role="alert" className={CLASE_ERROR}>{error}</p>}
        <DialogFooter className="gap-2 sm:space-x-0">
          <Button variant="outline" onClick={onClose} disabled={guardando}>Cancelar</Button>
          <Button disabled={guardando} onClick={() => void guardar()}>{guardando ? 'Guardando…' : 'Bloquear'}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
