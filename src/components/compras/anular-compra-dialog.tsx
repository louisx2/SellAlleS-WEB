'use client';

import { useState } from 'react';
import { Ban, Loader2 } from 'lucide-react';
import { avisarCambioDeEcf } from '@/components/ecf/ecf-problemas-banner';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { anularCompra } from '@/hooks/use-comprobantes-compra';
import { useToast } from '@/hooks/use-toast';
import { avisoAlAnularCompra, type ComprobanteCompra } from '@/lib/comprobante-compra';
import { formatCurrency } from '@/lib/utils';

/** Anula un gasto o una factura junto con su comprobante de compra. Queda a la vista, con el motivo. */
export function AnularCompraDialog({ compra, onCerrar, onAnulado }: {
  compra: ComprobanteCompra;
  onCerrar: () => void;
  onAnulado: () => Promise<void>;
}) {
  const { toast } = useToast();
  const [motivo, setMotivo] = useState('');
  const [anulando, setAnulando] = useState(false);
  const factura = compra.origen === 'factura';

  const anular = async () => {
    setAnulando(true);
    try {
      await anularCompra(compra.id, motivo.trim());
      toast({ title: factura ? 'Factura anulada' : 'Gasto anulado' });
      onCerrar();
      avisarCambioDeEcf();
      await onAnulado();
    } catch (e: any) {
      toast({ title: 'No se pudo anular', description: e?.message || 'Inténtalo de nuevo.', variant: 'destructive' });
    } finally {
      setAnulando(false);
    }
  };

  return (
    <Dialog open onOpenChange={(v) => { if (!v && !anulando) onCerrar(); }}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{factura ? 'Anular factura' : 'Anular gasto'}</DialogTitle>
          <DialogDescription>{compra.nombre}, {formatCurrency(compra.total)}</DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          <div className="space-y-2 rounded-lg border border-amber-500/50 bg-amber-500/10 p-3 text-sm">
            <p>{factura
              ? 'La factura queda a la vista como anulada y deja de contar en tus cuentas por pagar.'
              : 'El gasto queda a la vista como anulado y deja de contar en tus gastos.'}</p>
            <p>{avisoAlAnularCompra(compra)}</p>
            {factura && <p>El inventario no cambia: si devolviste la mercancía, ajústalo aparte.</p>}
          </div>
          <div className="space-y-2">
            <Label htmlFor="anular-compra-motivo">Motivo</Label>
            <Textarea
              id="anular-compra-motivo" value={motivo} onChange={(e) => setMotivo(e.target.value)} disabled={anulando}
              placeholder="Ej: el monto estaba mal"
            />
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onCerrar} disabled={anulando}>Cancelar</Button>
          <Button variant="destructive" onClick={anular} disabled={anulando || !motivo.trim()}>
            {anulando ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Ban className="mr-2 h-4 w-4" />}
            {factura ? 'Anular factura' : 'Anular gasto'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
