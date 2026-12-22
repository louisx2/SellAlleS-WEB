'use client';

import { useState, type ReactNode } from 'react';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { useToast } from '@/hooks/use-toast';
import { FALTA_MOTIVO } from '@/lib/hotel';
import type { RpcResult } from '@/lib/hotel-api';
import { CambioDialog, useCambio, type PropsDeCambio } from './cambio';
import { CLASE_ERROR, enfocar } from './campos';

const ID = 'hm-motivo';
/** Pone el cursor en el motivo. */
export const enfocarMotivo = () => enfocar(ID);

export function CampoMotivo({ valor, onValor, falta }: { valor: string; onValor: (v: string) => void; falta: boolean }) {
  return (
    <div className="space-y-1.5">
      <Label htmlFor={ID}>Motivo</Label>
      <Textarea
        id={ID} rows={2} required value={valor} onChange={(e) => onValor(e.target.value)}
        {...(falta && { 'aria-invalid': true, 'aria-describedby': `${ID}-falta` })}
      />
      {falta && <p id={`${ID}-falta`} role="alert" className={CLASE_ERROR}>{FALTA_MOTIVO}</p>}
      <p className="text-xs text-muted-foreground">Sale en el reporte de anulaciones, con tu nombre.</p>
    </div>
  );
}

/** Un cambio que baja la cuenta, o la cierra: dice qué va a pasar y pide el motivo. */
export function MotivoDialog({ titulo, descripcion, boton, hecho, peligro, sinMotivo, revisar, hacer, children, ...props }: PropsDeCambio & {
  titulo: string;
  descripcion: ReactNode;
  boton: string;
  /** El aviso al terminar. */
  hecho: string;
  peligro?: boolean;
  /** Este cambio, como está escrito ahora, no baja la cuenta. */
  sinMotivo?: boolean;
  /** Si lo demás del formulario está bien. */
  revisar?: () => boolean;
  hacer: (motivo: string | null) => Promise<RpcResult<void>>;
  children?: ReactNode;
}) {
  const { toast } = useToast();
  const cambio = useCambio(props);
  const [motivo, setMotivo] = useState('');
  const [falta, setFalta] = useState(false);
  const pide = !sinMotivo || cambio.pideMotivo;

  const guardar = async () => {
    cambio.setError('');
    if (revisar && !revisar()) return;
    const sin = pide && !motivo.trim();
    setFalta(sin);
    if (sin) { enfocarMotivo(); return; }
    if (!await cambio.enviar(() => hacer(pide ? motivo.trim() : null))) return;
    props.onClose();
    void props.releer();
    toast({ title: hecho });
  };

  return (
    <CambioDialog
      open={props.open} onClose={props.onClose} cambio={cambio} titulo={titulo} descripcion={descripcion}
      boton={boton} peligro={peligro} onGuardar={() => void guardar()}
    >
      {children}
      {pide && <CampoMotivo valor={motivo} onValor={(v) => { setMotivo(v); setFalta(false); }} falta={falta} />}
    </CambioDialog>
  );
}
