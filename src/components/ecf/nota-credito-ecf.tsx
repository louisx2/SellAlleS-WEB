'use client';

// La nota de crédito electrónica (E34) de una venta anulada o recuperada, o de una
// devolución, en el detalle de la venta: su estado en la DGII, por qué espera o qué
// falló, y cómo resolverla (Reemitir si la DGII la rechazó; Reintentar si no se pudo
// armar o no había cupo; Anular número si la DGII rechazó la factura que anula, así
// que la nota nunca va a salir). Antes no se veía en ningún lado: la venta ya estaba
// anulada, así que el aviso de arriba contaba una nota que nadie encontraba.
//
// La nota no sale mientras la DGII no acepte la factura que modifica (si sale antes,
// la rechaza con el código 614): eso lo decide la base (ecf_nota_puede_salir) y
// aquí solo se explica.
//
// La de una devolución nunca ofrece Anular número: la venta sigue viva, así que con
// la factura rechazada se reemite la factura y la nota se reintenta contra la nueva
// (ver pistaNotaCredito).

import { useCallback, useEffect, useState } from 'react';
import { Ban, FilePlus2, Loader2, RefreshCw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { EcfEstadoBadge } from '@/components/ecf/ecf-estado-badge';
import { avisarCambioDeEcf } from '@/components/ecf/ecf-problemas-banner';
import { useToast } from '@/hooks/use-toast';
import { supabase } from '@/lib/supabase/client';
import { rowToEcfDocumento } from '@/lib/supabase/mappers';
import { anularNumeroDeNota, emitirEcf } from '@/lib/ecf-client';
import {
  ecfConProblema, notaEsperaFactura, pistaNotaCredito, puedeAnularNumeroNota, puedeReemitirNota, puedeReintentarNota,
  sinNombreDelProveedor,
} from '@/lib/ecf';
import type { TipoNotaCredito } from '@/lib/ecf';
import { cn, formatCurrency } from '@/lib/utils';
import type { EcfDocumento, NotaCreditoDeVenta } from '@/lib/types';

// Todo el documento menos `request_json` (la copia de lo enviado, solo para soporte).
const COLUMNAS = 'id, tipo_ecf, encf, estado, security_code, qr_url, signed_at, mensajes_dgii, reemplazado_por, created_at';

type Accion = 'reintentar' | 'reemitir' | 'anular';

interface Props {
  nota: NotaCreditoDeVenta;
  /** De qué es la nota: decide los textos y si se ofrece Anular número (nunca en una devolución). */
  tipo: TipoNotaCredito;
  /** El e-CF vigente de la venta: la factura que la nota anula o modifica. */
  factura?: EcfDocumento;
  /** Reintentar, Reemitir y Anular número los resuelve el administrador (la base lo exige). */
  puedeAdministrar: boolean;
  /** Tras una acción: recargar la lista de ventas (Movimientos). */
  onCambio?: () => void | Promise<void>;
}

export function NotaCreditoEcf({ nota, tipo, factura, puedeAdministrar, onCambio }: Props) {
  const { toast } = useToast();
  // El estado se lee fresco al abrir y tras cada acción: el de la lista puede tener minutos.
  const [fresca, setFresca] = useState<EcfDocumento | undefined>(undefined);
  const [accion, setAccion] = useState<Accion | null>(null);
  // Qué se confirma, aparte de si el diálogo está abierto: al cerrarse, el texto
  // sigue siendo el mismo mientras se desvanece.
  const [confirmar, setConfirmar] = useState<'reemitir' | 'anular'>('reemitir');
  const [confirmando, setConfirmando] = useState(false);
  const pedirConfirmacion = (a: 'reemitir' | 'anular') => {
    setConfirmar(a);
    setConfirmando(true);
  };

  const cargar = useCallback(async (): Promise<EcfDocumento | undefined> => {
    const { data, error } = await supabase
      .from('ecf_documentos')
      .select(COLUMNAS)
      .eq('credit_note_id', nota.id)
      .is('reemplazado_por', null)
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();
    // Si la consulta falla se sigue con el de la lista: no se borra el estado.
    return !error && data ? rowToEcfDocumento(data) : undefined;
  }, [nota.id]);

  useEffect(() => {
    setFresca(undefined);
    let cancelado = false;
    cargar().then((d) => { if (!cancelado) setFresca(d); });
    return () => { cancelado = true; };
  }, [cargar]);

  const doc = fresca ?? nota.ecf;
  if (!doc) return null;

  const laFactura = `la factura${factura?.encf ? ` ${factura.encf}` : ''}`;
  const devolucion = tipo === 'devolucion';

  // Anular el número: lo pide la Edge Function ecf-anular, que contesta en el
  // momento lo que dijo la DGII.
  const anular = async () => {
    if (devolucion) return;
    setAccion('anular');
    try {
      const r = await anularNumeroDeNota(nota.id);
      const nueva = await cargar();
      if (nueva) setFresca(nueva);
      avisarCambioDeEcf();
      await onCambio?.();
      toast({
        title: r.ok ? `Número ${doc.encf} anulado` : 'No se anuló el número',
        description: sinNombreDelProveedor(r.mensaje),
        variant: r.ok ? undefined : 'destructive',
      });
    } finally {
      setAccion(null);
    }
  };

  const ejecutar = async (a: Accion) => {
    if (a === 'anular') return anular();
    setAccion(a);
    try {
      if (a === 'reintentar') {
        const { error } = await supabase.rpc('ecf_reintentar', { p_documento: doc.id });
        if (error) throw error;
      } else {
        const { error } = await supabase.rpc('reemitir_nota_credito', { p_credit_note_id: nota.id });
        if (error) throw error;
      }
      // Si la nota espera a la factura, el servidor no la envía y la devuelve como
      // está. null = no respondió a tiempo; el servidor la reintenta solo.
      await emitirEcf({ creditNoteId: nota.id });
      const nueva = await cargar();
      if (nueva) setFresca(nueva);
      avisarCambioDeEcf();
      await onCambio?.();
      if (nueva && ecfConProblema(nueva.estado)) {
        toast({
          title: 'Nota de crédito con problemas',
          description: 'Sigue con problemas: revisa el estado y los mensajes de la DGII.',
          variant: 'destructive',
        });
        return;
      }
      toast({
        title: a === 'reemitir' ? `Nota de crédito reemitida${nueva ? `: ${nueva.encf}` : ''}` : 'Reintento enviado',
        description: notaEsperaFactura(factura?.estado)
          ? `Se enviará a la DGII cuando acepte ${laFactura}.`
          : 'Se está enviando a la DGII; vuelve a revisar en unos minutos.',
      });
    } catch (e: any) {
      toast({
        title: a === 'reemitir' ? 'No se pudo reemitir la nota de crédito' : 'No se pudo reintentar',
        description: e?.message ?? 'Inténtalo de nuevo.',
        variant: 'destructive',
      });
    } finally {
      setAccion(null);
    }
  };

  const conProblema = ecfConProblema(doc.estado);
  const pista = pistaNotaCredito(doc, factura, tipo);
  const verReemitir = puedeAdministrar && puedeReemitirNota(doc, factura?.estado);
  const verReintentar = puedeAdministrar && puedeReintentarNota(doc, factura?.estado);
  const verAnular = puedeAdministrar && puedeAnularNumeroNota(doc, factura?.estado, tipo);

  return (
    <div
      className={cn(
        'mb-4 rounded-md border p-3 text-sm print:hidden',
        conProblema && 'border-destructive/50 bg-destructive/5',
      )}
    >
      <div className="flex items-center justify-between gap-2">
        <p className="font-semibold">
          Nota de crédito <span className="font-mono">{doc.encf}</span>
        </p>
        <EcfEstadoBadge estado={doc.estado} />
      </div>
      <p className="mt-1 text-xs text-muted-foreground">
        Por {formatCurrency(nota.total)}
        {factura?.encf ? <> · {devolucion ? 'modifica' : 'anula'} <span className="font-mono">{factura.encf}</span></> : null}
      </p>
      {pista && <p className="mt-2 text-xs text-muted-foreground">{pista}</p>}
      {doc.mensajesDgii.length > 0 && (
        <div className="mt-2 space-y-1 text-xs">
          <p className="font-medium">Mensajes de la DGII</p>
          <ul className="space-y-0.5 text-muted-foreground">
            {doc.mensajesDgii.map((m, i) => (
              <li key={`${m.codigo}-${i}`}>
                <span className="font-mono">{m.codigo}</span> · {m.valor}
              </li>
            ))}
          </ul>
        </div>
      )}
      {(verReintentar || verReemitir || verAnular) && (
        <div className="mt-3 flex flex-wrap justify-end gap-2">
          {verReintentar && (
            <Button variant="outline" size="sm" disabled={accion !== null} onClick={() => ejecutar('reintentar')}>
              {accion === 'reintentar'
                ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />
                : <RefreshCw className="mr-1.5 h-4 w-4" />}
              Reintentar
            </Button>
          )}
          {verReemitir && (
            <Button variant="outline" size="sm" disabled={accion !== null} onClick={() => pedirConfirmacion('reemitir')}>
              {accion === 'reemitir'
                ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />
                : <FilePlus2 className="mr-1.5 h-4 w-4" />}
              Reemitir nota
            </Button>
          )}
          {verAnular && (
            <Button variant="outline" size="sm" disabled={accion !== null} onClick={() => pedirConfirmacion('anular')}>
              {accion === 'anular'
                ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />
                : <Ban className="mr-1.5 h-4 w-4" />}
              Anular número en la DGII
            </Button>
          )}
        </div>
      )}

      {/* Reemitir gasta un E34 nuevo de la secuencia, y anular el número no se
          deshace ante la DGII: los dos se confirman antes. */}
      <AlertDialog open={confirmando} onOpenChange={setConfirmando}>
        <AlertDialogContent>
          {confirmar === 'anular' ? (
            <AlertDialogHeader>
              <AlertDialogTitle>¿Anular el número {doc.encf} en la DGII?</AlertDialogTitle>
              <AlertDialogDescription>
                La DGII rechazó {laFactura}, así que esta nota de crédito nunca se va a enviar. Se le avisa a la
                DGII que el número {doc.encf} no se usará.
                {tipo === 'anulacion' ? ' La venta sigue anulada como está.' : ''}
                {' '}Esta acción no se puede deshacer.
              </AlertDialogDescription>
            </AlertDialogHeader>
          ) : (
            <AlertDialogHeader>
              <AlertDialogTitle>¿Reemitir la nota de crédito?</AlertDialogTitle>
              <AlertDialogDescription>
                La nota recibirá un E34 nuevo y la {doc.encf}, rechazada por la DGII, quedará reemplazada.
                {notaEsperaFactura(factura?.estado)
                  ? ` La nueva se enviará cuando la DGII acepte ${laFactura}.`
                  : ''}
                {' '}Esta acción no se puede deshacer.
              </AlertDialogDescription>
            </AlertDialogHeader>
          )}
          <AlertDialogFooter>
            <AlertDialogCancel>Cancelar</AlertDialogCancel>
            <AlertDialogAction onClick={() => ejecutar(confirmar)}>
              {confirmar === 'anular' ? 'Anular número' : 'Reemitir'}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
