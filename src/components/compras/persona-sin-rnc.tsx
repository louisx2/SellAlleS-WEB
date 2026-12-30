'use client';

import { useEffect, useRef, type ReactNode } from 'react';
import { CheckCircle2, Loader2 } from 'lucide-react';
import { GuiaCompraDialog } from '@/components/compras/guia-compra-dialog';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import type { CompraAPersona } from '@/hooks/use-compra-persona';
import { CONCEPTOS, conceptoDe, rotuloIsr, type Concepto, type Pago } from '@/lib/comprobante-compra';
import { formatCedulaOrRnc } from '@/lib/format';
import { digitosDeDocumento } from '@/lib/rnc';
import { formatCurrency } from '@/lib/utils';

export type DatosDePersona = { documento: string; nombre: string; concepto?: Concepto; exento: boolean; asumido: boolean };
export const PERSONA_VACIA: DatosDePersona = { documento: '', nombre: '', concepto: undefined, exento: false, asumido: false };

/**
 * A quién se le paga, qué fue y cuánto se le retiene. En Gastos y en Cuentas por Pagar.
 * `suplidor`: la persona ya tiene ficha; su nombre sale de ahí, y la cédula también si la tiene.
 * `children`: los campos de cada formulario que van después de decir qué se paga.
 */
export function PersonaSinRnc({ valor, onCambio, compra, queda, suplidor, disabled, children }: {
  valor: DatosDePersona;
  onCambio: (cambio: Partial<DatosDePersona>) => void;
  compra: CompraAPersona;
  /** «El gasto queda en» o «La factura queda en». */
  queda: string;
  suplidor?: { nombre: string; tieneCedula: boolean };
  disabled?: boolean;
  children?: ReactNode;
}) {
  const { cedula, situacion, consultar, pago, tasa, aviso, seLeDescuenta, sinLeer, retieneIsr, refrescar, nombreConocido } = compra;
  const completo = [9, 11].includes(digitosDeDocumento(valor.documento).length);
  const concepto = valor.concepto && conceptoDe(valor.concepto);

  // El nombre se llena solo si está vacío, o si lo puso aquí una cédula anterior.
  const puesto = useRef('');
  const cambiar = useRef(onCambio);
  cambiar.current = onCambio;
  const nombre = useRef(valor.nombre);
  nombre.current = valor.nombre;
  useEffect(() => {
    if (suplidor || !nombreConocido) return;
    if (nombre.current.trim() && nombre.current !== puesto.current) return;
    puesto.current = nombreConocido;
    cambiar.current({ nombre: nombreConocido });
  }, [nombreConocido, suplidor]);

  return (
    <div className="space-y-4">
      {suplidor?.tieneCedula ? (
        <p className="text-sm">
          {suplidor.nombre}, {cedula?.length === 9 ? 'RNC' : 'cédula'} {formatCedulaOrRnc(valor.documento)}
        </p>
      ) : (
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="space-y-1">
            <Label htmlFor="persona-cedula" className="text-xs">Cédula{suplidor ? ` de ${suplidor.nombre}` : ''}</Label>
            <Input
              id="persona-cedula" inputMode="numeric" autoComplete="off" placeholder="000-0000000-0"
              value={valor.documento} onChange={(e) => onCambio({ documento: formatCedulaOrRnc(e.target.value) })} disabled={disabled}
            />
          </div>
          {!suplidor && (
            <div className="space-y-1">
              <Label htmlFor="persona-nombre" className="text-xs">Nombre como sale en la cédula</Label>
              <Input
                id="persona-nombre" autoComplete="off" value={valor.nombre}
                onChange={(e) => onCambio({ nombre: e.target.value })} disabled={disabled}
              />
            </div>
          )}
        </div>
      )}

      <div className="space-y-1 text-xs" aria-live="polite">
        {completo && !cedula && <p className="text-red-700 dark:text-red-400">El número no es válido. Revísalo.</p>}
        {suplidor && !suplidor.tieneCedula && cedula && <p className="text-muted-foreground">Se guarda en la ficha de {suplidor.nombre}.</p>}
        {situacion === 'consultando' && (
          <p className="flex items-center gap-1.5 text-muted-foreground"><Loader2 className="h-3.5 w-3.5 animate-spin" /> Consultando la DGII…</p>
        )}
        {aviso && (
          <p className={aviso.tono === 'ok' ? 'flex items-start gap-1.5 text-emerald-700 dark:text-emerald-400' : 'text-amber-700 dark:text-amber-400'}>
            {aviso.tono === 'ok' && <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />}
            <span>
              {aviso.texto}
              {situacion === 'sin_respuesta' && (
                <> <button type="button" className="underline underline-offset-2" onClick={consultar} disabled={disabled}>Consultar otra vez</button></>
              )}
            </span>
          </p>
        )}
        {!cedula && !completo && (
          <p className="text-muted-foreground">Sin la cédula no hay comprobante. Si no la tienes ahora, elige «Sin comprobante».</p>
        )}
        <GuiaCompraDialog de="pago" />
      </div>

      <div className="space-y-1">
        <Label htmlFor="persona-concepto" className="text-xs">¿Qué le pagas?</Label>
        <Select value={valor.concepto ?? ''} onValueChange={(v) => onCambio({ concepto: v as Concepto })} disabled={disabled}>
          <SelectTrigger id="persona-concepto"><SelectValue placeholder="Elige una opción" /></SelectTrigger>
          <SelectContent>
            {CONCEPTOS.map((c) => <SelectItem key={c.valor} value={c.valor}>{c.nombre}</SelectItem>)}
          </SelectContent>
        </Select>
        {concepto && (
          <p className="text-xs text-muted-foreground">
            {concepto.ayuda}{concepto.tasa > 0 && !retieneIsr ? ' Tu empresa no retiene ISR: un administrador lo cambia en Ajustes.' : ''}
          </p>
        )}
      </div>

      {children}

      <Casilla
        id="persona-exento" marcada={valor.exento} onCambio={(exento) => onCambio({ exento })} disabled={disabled}
        titulo="Está exento de ITBIS" texto="Por ejemplo: frutas y vegetales frescos, transporte o alquiler de una vivienda."
      />
      {seLeDescuenta && (
        <Casilla
          id="persona-asumido" marcada={valor.asumido} onCambio={(asumido) => onCambio({ asumido })} disabled={disabled}
          titulo="Ya le pagué completo: la retención la asumo yo"
          texto="El monto que escribes es lo que la persona recibió. Lo que va a la DGII lo pone la empresa."
        />
      )}

      {sinLeer && (
        <p className="text-sm text-red-700 dark:text-red-400" role="alert">
          No se pudieron leer los ajustes de tu empresa.{' '}
          <button type="button" className="underline underline-offset-2" onClick={refrescar}>Reintentar</button>
        </p>
      )}
      {pago && compra.otroMes && <p className="text-xs text-amber-700 dark:text-amber-400" role="alert">{compra.otroMes}</p>}
      {pago && <Cuadro pago={pago} tasa={tasa} asumido={valor.asumido && seLeDescuenta} queda={queda} />}
    </div>
  );
}

function Casilla({ id, marcada, onCambio, titulo, texto, disabled }: {
  id: string; marcada: boolean; onCambio: (v: boolean) => void; titulo: string; texto: string; disabled?: boolean;
}) {
  return (
    <div className="flex items-start gap-2">
      <Checkbox id={id} checked={marcada} onCheckedChange={(v) => onCambio(v === true)} disabled={disabled} className="mt-0.5" />
      <Label htmlFor={id} className="font-normal leading-snug">
        <span className="block text-sm">{titulo}</span>
        <span className="block text-xs text-muted-foreground">{texto}</span>
      </Label>
    </div>
  );
}

/** Cuánto recibe la persona, cuánto va a la DGII y en cuánto queda, antes de guardar. */
function Cuadro({ pago, tasa, asumido, queda }: { pago: Pago; tasa: number; asumido: boolean; queda: string }) {
  return (
    <dl className="space-y-1 rounded-md bg-muted/50 p-3 text-sm" aria-live="polite">
      <Fila label={asumido ? 'La persona ya recibió' : 'Le pagas a la persona'} valor={pago.neto} fuerte />
      {pago.dgii > 0 && <Fila label="Le pagas a la DGII" valor={pago.dgii} fuerte />}
      {pago.itbis > 0 && <Fila label="ITBIS" valor={pago.itbis} dentro />}
      {pago.isr > 0 && <Fila label={rotuloIsr(tasa)} valor={pago.isr} dentro />}
      <div className="border-t pt-1"><Fila label={queda} valor={pago.total} /></div>
    </dl>
  );
}

function Fila({ label, valor, fuerte, dentro }: { label: string; valor: number; fuerte?: boolean; dentro?: boolean }) {
  return (
    <div className={dentro ? 'flex justify-between gap-3 pl-3 text-xs text-muted-foreground' : 'flex justify-between gap-3'}>
      <dt>{label}</dt>
      <dd className={fuerte ? 'font-semibold tabular-nums' : 'tabular-nums'}>{formatCurrency(valor)}</dd>
    </div>
  );
}
