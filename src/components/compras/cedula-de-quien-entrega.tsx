'use client';

import { useState } from 'react';
import { CheckCircle2, Loader2 } from 'lucide-react';
import { GuiaCompraDialog } from '@/components/compras/guia-compra-dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useCustomers } from '@/context/customer-provider';
import { useToast } from '@/hooks/use-toast';
import { avisoDeEntrega, type SituacionDgii } from '@/lib/comprobante-compra';
import { formatCedulaOrRnc } from '@/lib/format';
import { FALTA_CEDULA } from '@/lib/parte-de-pago';
import { buscarClientePorDocumento, digitosDeDocumento, documentoDeEntrega } from '@/lib/rnc';
import type { Customer } from '@/lib/types';

/**
 * En el cobro, de quién es el artículo que se recibe. Con la cédula en la ficha se muestra;
 * sin ella se escribe aquí y se guarda en la ficha, o pasa al carrito el cliente que ya la
 * tiene. Debajo, qué toca hacer según la DGII (solo empresas formalizadas).
 */
export function CedulaDeQuienEntrega({ cliente, formalizada, situacion, ecfActiva, hayNumeros, disabled, onReintentar, onCliente }: {
  cliente: Customer;
  formalizada: boolean;
  situacion: SituacionDgii;
  ecfActiva: boolean;
  hayNumeros: boolean | null;
  disabled?: boolean;
  onReintentar: () => void;
  /** El mismo cliente con la cédula ya guardada, u otro que ya la tenía. */
  onCliente: (c: Customer) => void;
}) {
  const { customers, setCustomerRnc } = useCustomers();
  const { toast } = useToast();
  const [texto, setTexto] = useState('');
  const [guardando, setGuardando] = useState(false);

  const enFicha = documentoDeEntrega(cliente.rnc);
  const escrito = documentoDeEntrega(texto);
  const existente = escrito ? buscarClientePorDocumento(customers, escrito) : undefined;
  const completo = [9, 11].includes(digitosDeDocumento(texto).length);

  const guardar = async () => {
    if (!escrito) return;
    if (existente) { setTexto(''); onCliente(existente); return; }
    setGuardando(true);
    try {
      const guardado = await setCustomerRnc(cliente.id, formatCedulaOrRnc(escrito));
      setTexto('');
      onCliente(guardado);
    } catch (e: any) {
      toast({ title: 'No se pudo guardar la cédula', description: e?.message || 'Inténtalo de nuevo.', variant: 'destructive' });
    } finally {
      setGuardando(false);
    }
  };

  if (enFicha) {
    const aviso = avisoDeEntrega(situacion, { ecfActiva, hayNumeros });
    return (
      <div className="space-y-1 text-xs" aria-live="polite">
        <p className="text-muted-foreground">Lo entrega {cliente.name}, {enFicha.length === 9 ? 'RNC' : 'cédula'} {formatCedulaOrRnc(enFicha)}</p>
        {formalizada && situacion === 'consultando' && (
          <p className="flex items-center gap-1.5 text-muted-foreground"><Loader2 className="h-3.5 w-3.5 animate-spin" /> Consultando la DGII…</p>
        )}
        {aviso && (
          <p className={aviso.tono === 'ok' ? 'flex items-start gap-1.5 text-emerald-700 dark:text-emerald-400' : 'text-amber-700 dark:text-amber-400'}>
            {aviso.tono === 'ok' && <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />}
            <span>
              {aviso.texto}
              {situacion === 'sin_respuesta' && (
                <> <button type="button" className="underline underline-offset-2" onClick={onReintentar} disabled={disabled}>Consultar otra vez</button></>
              )}
            </span>
          </p>
        )}
        {formalizada && <GuiaCompraDialog />}
      </div>
    );
  }

  return (
    <div className="space-y-1.5">
      <Label htmlFor="cedula-entrega" className="text-xs">Cédula de quien lo entrega</Label>
      <div className="flex gap-2">
        <Input
          id="cedula-entrega" inputMode="numeric" autoComplete="off" placeholder="000-0000000-0"
          value={texto} onChange={(e) => setTexto(formatCedulaOrRnc(e.target.value))}
          onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void guardar(); } }}
          disabled={disabled || guardando}
        />
        <Button type="button" variant="outline" onClick={guardar} disabled={disabled || guardando || !escrito}>
          {guardando && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
          {existente ? 'Usar ese cliente' : 'Guardar'}
        </Button>
      </div>
      {existente && <p className="text-xs text-muted-foreground">Es de {existente.name}.</p>}
      {completo && !escrito && <p className="text-xs text-red-700 dark:text-red-400" role="alert">El número no es válido. Revísalo.</p>}
      <p className="text-xs text-red-700 dark:text-red-400">{FALTA_CEDULA}</p>
      {escrito && !existente && <p className="text-xs text-muted-foreground">Se guarda en la ficha de {cliente.name}.</p>}
      {formalizada && <GuiaCompraDialog />}
    </div>
  );
}
