'use client';

import { ComprobanteDeCompra } from '@/components/compras/comprobante-compra';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import type { ComprobanteCompra } from '@/lib/comprobante-compra';

/** El comprobante de un gasto, con lo que se puede hacer con él. */
export function VerCompraDialog({ compra, titulo, onCerrar, onCambio }: {
  compra: ComprobanteCompra;
  titulo: string;
  onCerrar: () => void;
  onCambio: () => Promise<void>;
}) {
  return (
    <Dialog open onOpenChange={(v) => { if (!v) onCerrar(); }}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{titulo}</DialogTitle>
          <DialogDescription>{compra.nombre}</DialogDescription>
        </DialogHeader>
        <ComprobanteDeCompra compra={compra} onCambio={onCambio} />
      </DialogContent>
    </Dialog>
  );
}
