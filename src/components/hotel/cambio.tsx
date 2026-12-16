'use client';

import { useRef, useState, type ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from '@/components/ui/dialog';
import type { DatosDeLaCuenta } from '@/hooks/use-hotel';
import type { RpcResult } from '@/lib/hotel-api';
import { huellaDeEstadia } from '@/lib/hotel';
import { cn } from '@/lib/utils';
import { CLASE_ERROR } from './campos';

/** Lo que contesta la base (`_hotel_registrar`) cuando la cuenta baja y no vino el motivo. */
export const FALTA_MOTIVO = 'Escribe el motivo.';

/** Lo que recibe todo diálogo de la estadía. Se montan de nuevo en cada apertura (`key`): lo que
 *  llega en vivo no borra lo que se está escribiendo. */
export type PropsDeCambio = {
  open: boolean;
  onClose: () => void;
  estadia: DatosDeLaCuenta;
  /** La cuenta ya se volvió a leer después del último `releer`. */
  alDia: boolean;
  /** Vuelve a leer la cuenta y las habitaciones, y termina al acabar. */
  releer: () => Promise<void>;
  /** Todavía se puede: otro pudo dar la salida, o cobrar, con el diálogo abierto. */
  disponible: boolean;
};

/** El envío de un cambio de la estadía: uno a la vez y, si no llegó la respuesta, no se repite hasta
 *  volver a leer la cuenta y ver si ya quedó hecho. `huella` es lo que ese cambio mueve. */
export function useCambio(
  { estadia, alDia, releer, disponible }: PropsDeCambio, huella = huellaDeEstadia(estadia.stay, estadia.cuenta),
) {
  // Se queda en true cuando sale bien: un segundo toque mientras el diálogo se cierra no hace nada.
  const enCurso = useRef(false);
  const [guardando, setGuardando] = useState(false);
  const [error, setError] = useState('');
  const [revisando, setRevisando] = useState(false);
  // Cómo estaba la cuenta al enviar algo que no tuvo respuesta. Sigue puesta hasta cerrar.
  const [enDuda, setEnDuda] = useState<string | null>(null);
  // La base vio que la cuenta baja, aunque aquí la resta diera otra cosa.
  const [pideMotivo, setPideMotivo] = useState(false);

  const revisar = async () => { setRevisando(true); await releer(); setRevisando(false); };
  const porRevisar = enDuda != null && !guardando && !alDia;
  const pudoQuedar = enDuda != null && !guardando && alDia && huella !== enDuda;

  /** El resultado, o null si no quedó guardado. El motivo se queda en el diálogo. */
  const enviar = async <T,>(hacer: () => Promise<RpcResult<T>>): Promise<{ data: T } | null> => {
    if (enCurso.current) return null;
    enCurso.current = true;
    setGuardando(true);
    setError('');
    const r = await hacer();
    if (r.ok) return { data: r.data };
    enCurso.current = false;
    setGuardando(false);
    if (r.sinRespuesta) setEnDuda((antes) => antes ?? huella);
    else setError(r.error);
    if (r.error === FALTA_MOTIVO) setPideMotivo(true);
    // Con un rechazo también: si la base dijo que no, lo que se ve aquí está viejo.
    void revisar();
    return null;
  };

  return {
    enviar, revisar, guardando, error, setError, revisando, porRevisar, pudoQuedar, pideMotivo, enDuda: enDuda != null,
    ya: !disponible && !guardando,
    apagado: guardando || porRevisar || pudoQuedar || !disponible,
  };
}

export type Cambio = ReturnType<typeof useCambio>;

/** La caja de un cambio: su formulario, lo que pasó al enviarlo y los botones. */
export function CambioDialog({ open, onClose, cambio, titulo, descripcion, boton, onGuardar, peligro, children, pie, sinBoton }: {
  open: boolean;
  onClose: () => void;
  cambio: Cambio;
  titulo: string;
  descripcion: ReactNode;
  boton: string;
  onGuardar: () => void;
  peligro?: boolean;
  children?: ReactNode;
  /** Un botón más, antes del que guarda. */
  pie?: ReactNode;
  /** No hay nada que guardar (falta otra cosa primero). */
  sinBoton?: boolean;
}) {
  const { guardando, error, revisando, porRevisar, pudoQuedar, enDuda, ya, apagado } = cambio;
  const nada = sinBoton || ya;
  return (
    <Dialog open={open} onOpenChange={(o) => !o && !guardando && onClose()}>
      {/* Un toque afuera no bota lo que ya se escribió: se cierra con el botón, la X o Esc. */}
      <DialogContent className="max-h-[90vh] gap-3 overflow-y-auto p-4 sm:max-w-lg sm:gap-4 sm:p-6" onInteractOutside={(e) => e.preventDefault()}>
        <DialogHeader>
          <DialogTitle className="break-words pr-4 leading-tight">{titulo}</DialogTitle>
          <DialogDescription className="break-words">{descripcion}</DialogDescription>
        </DialogHeader>
        {!ya && children && <fieldset disabled={guardando} className="min-w-0 space-y-4">{children}</fieldset>}

        {porRevisar ? (
          <div role="alert" className={cn('flex flex-wrap items-center gap-x-3 gap-y-1', CLASE_ERROR)}>
            <p>No llegó la respuesta: el cambio pudo quedar hecho.{!revisando && ' No se pudo ver cómo quedó la cuenta.'}</p>
            <Button type="button" variant="outline" size="sm" disabled={revisando} onClick={() => void cambio.revisar()}>
              {revisando ? 'Revisando…' : 'Revisar otra vez'}
            </Button>
          </div>
        ) : pudoQuedar ? (
          <p role="alert" className={CLASE_ERROR}>
            No llegó la respuesta, pero la estadía ya cambió: parece que sí quedó hecho. Cierra y mírala antes de repetirlo.
          </p>
        ) : ya ? (
          <p role="alert" className={CLASE_ERROR}>La estadía cambió mientras tanto y esto ya no se puede hacer.</p>
        ) : error ? (
          <p role="alert" className={CLASE_ERROR}>{error}</p>
        ) : enDuda && !guardando && (
          <p role="status" className="text-sm">No llegó la respuesta, y la estadía sigue igual. Parece que no quedó hecho. Puedes intentarlo otra vez.</p>
        )}

        <DialogFooter className="gap-2 sm:space-x-0">
          <Button variant="outline" onClick={onClose} disabled={guardando}>{nada || enDuda ? 'Cerrar' : 'Cancelar'}</Button>
          {!ya && pie}
          {!nada && (
            <Button variant={peligro ? 'destructive' : 'default'} disabled={apagado} onClick={onGuardar}>
              {guardando ? 'Guardando…' : boton}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
