'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { ComprobanteDeCompra } from '@/components/compras/comprobante-compra';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import type { ComprobanteCompra } from '@/lib/comprobante-compra';
import { datosDelTipo, descuentosDeRecibido, type TextosDeRecibido, type TradeInType } from '@/lib/parte-de-pago';
import { parseMonto } from '@/lib/motos';
import { formatCurrency } from '@/lib/utils';
import type { Recibido } from '@/hooks/use-recibidos';
import { CamposDeRecibido, GENERAL } from './campos-recibido';
import { FotosDeRecibido } from './fotos-recibido';
import { EstadoDeRecibido } from './estado-recibido';

/** Un artículo recibido: sus datos y fotos, y lo que se puede hacer con él. */
export function DetalleRecibidoDialog({ item, tipos, canEdit, canAdd, open, onOpenChange, onEditar, onPonerEnVenta, onDescartar, onCambioDeCompra }: {
  item: Recibido;
  tipos: TradeInType[];
  canEdit: boolean;
  canAdd: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onEditar: (datos: Record<string, unknown>) => Promise<unknown>;
  onPonerEnVenta: () => void;
  onDescartar: () => void;
  onCambioDeCompra: (nueva?: ComprobanteCompra) => unknown;
}) {
  const descuento = descuentosDeRecibido(item);
  const [textos, setTextos] = useState<TextosDeRecibido | null>(null); // null = solo lectura
  const [tipoId, setTipoId] = useState(GENERAL);
  const [guardando, setGuardando] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { setTextos(null); setError(null); }, [open, item.id]);

  const tipo = tipos.find((t) => t.id === item.typeId);
  const etiqueta = (k: string) => tipo?.extraFields.find((f) => f.key === k)?.label ?? k;
  const porRevisar = item.status === 'received';

  const editar = () => {
    setTipoId(tipo?.id ?? GENERAL);
    setTextos({
      name: item.name, identifier: item.identifier ?? '', condition: item.condition ?? '', notes: item.notes ?? '', value: '',
      data: Object.fromEntries(Object.entries(item.data).map(([k, v]) => [k, String(v)])),
    });
  };

  const guardar = async () => {
    if (!textos) return;
    const nuevo = tipos.find((t) => t.id === tipoId);
    const extra = datosDelTipo(nuevo?.extraFields ?? [], textos.data, parseMonto);
    if ('error' in extra) { setError(extra.error); return; }
    setGuardando(true);
    setError(null);
    try {
      await onEditar({
        name: textos.name, identifier: textos.identifier, condition: textos.condition, notes: textos.notes,
        type_id: nuevo?.id ?? null, data: extra.data,
      });
      setTextos(null);
    } catch (e: any) { setError(e?.message ?? 'Inténtalo de nuevo.'); }
    finally { setGuardando(false); }
  };

  const dato = (label: string, valor?: React.ReactNode) => valor ? (
    <div><dt className="text-xs text-muted-foreground">{label}</dt><dd className="break-words">{valor}</dd></div>
  ) : null;

  return (
    <Dialog open={open} onOpenChange={(v) => !guardando && onOpenChange(v)}>
      <DialogContent className="sm:max-w-xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex flex-wrap items-center gap-2 pr-6">{item.name} <EstadoDeRecibido item={item} /></DialogTitle>
          <DialogDescription>
            Valor acordado: {formatCurrency(item.agreedValue)}
            {descuento && descuento.itbis > 0 && <> · ITBIS: −{formatCurrency(descuento.itbis)}</>}
            {descuento && descuento.isr > 0 && <> · ISR: −{formatCurrency(descuento.isr)}</>}
            {descuento && <> · Se le reconoció: {formatCurrency(item.value)}</>}
          </DialogDescription>
        </DialogHeader>

        {textos ? (
          <>
            <CamposDeRecibido textos={textos} onChange={setTextos} tipoId={tipoId} onTipoChange={setTipoId} tipos={tipos} conValor={false} />
            {error && <p className="text-sm text-destructive" role="alert">{error}</p>}
            <div className="flex justify-end gap-2">
              <Button variant="outline" onClick={() => setTextos(null)} disabled={guardando}>Cancelar</Button>
              <Button onClick={guardar} disabled={guardando}>{guardando ? 'Guardando…' : 'Guardar'}</Button>
            </div>
          </>
        ) : (
          <>
            <dl className="grid grid-cols-2 gap-3 text-sm">
              {dato('Tipo', item.typeName)}
              {dato(tipo?.identifierLabel ?? 'Serie', item.identifier)}
              {dato('Estado', item.condition)}
              {Object.entries(item.data).map(([k, v]) => <div key={k}><dt className="text-xs text-muted-foreground">{etiqueta(k)}</dt><dd className="break-words">{String(v)}</dd></div>)}
              {dato('Cliente', item.customerName)}
              {dato('Recibido', `${item.createdAt.toLocaleString('es-DO')}${item.createdByName ? ` · ${item.createdByName}` : ''}`)}
              {item.reviewedAt && dato('Revisado', `${item.reviewedAt.toLocaleString('es-DO')}${item.reviewedByName ? ` · ${item.reviewedByName}` : ''}`)}
              {dato('Motivo del descarte', item.discardReason)}
              {dato('Notas', item.notes)}
              <div>
                <dt className="text-xs text-muted-foreground">Venta</dt>
                <dd><Link className="underline" href={`/sales/detail?id=${item.saleId}`}>Ver la venta</Link></dd>
              </div>
              {item.vehicleId && (
                <div>
                  <dt className="text-xs text-muted-foreground">Vehículo</dt>
                  <dd><Link className="underline" href={`/motos/ficha?id=${item.vehicleId}`}>Ver la ficha</Link></dd>
                </div>
              )}
            </dl>
            {item.compra && <ComprobanteDeCompra compra={item.compra} onCambio={onCambioDeCompra} />}
            <FotosDeRecibido tradeInId={item.id} canAdd={canAdd || canEdit} canDelete={canEdit} />
            {canEdit && porRevisar && (
              <div className="flex flex-wrap justify-end gap-2 border-t pt-4">
                <Button variant="outline" onClick={editar}>Editar</Button>
                <Button variant="outline" onClick={onDescartar}>Descartar</Button>
                <Button onClick={onPonerEnVenta}>Poner en venta</Button>
              </div>
            )}
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
