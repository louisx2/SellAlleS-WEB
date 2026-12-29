'use client';

import { useState } from 'react';
import { Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { usePermission } from '@/hooks/use-permission';
import { useToast } from '@/hooks/use-toast';
import { anotarFacturaDeCompra } from '@/hooks/use-comprobantes-compra';
import { formatCurrency } from '@/lib/utils';
import type { SupplierInvoice } from '@/lib/types';

/**
 * El suplidor resultó contribuyente y ya dio su factura: se anota en la misma, sin tocar los
 * productos ni los pagos. Las facturas no se editan, y con pagos tampoco se eliminan.
 */
export function AnotarFactura({ invoice, onCambio }: { invoice: SupplierInvoice; onCambio: () => Promise<void> }) {
  const { toast } = useToast();
  const puedeEditar = usePermission('payables', 'edit');
  const [ncf, setNcf] = useState(invoice.ncf ?? '');
  const [total, setTotal] = useState(String(invoice.total));
  const [itbis, setItbis] = useState(invoice.itbisFacturado ? String(invoice.itbisFacturado) : '');
  const [guardando, setGuardando] = useState(false);

  if (!puedeEditar) {
    return <p className="text-xs text-muted-foreground">La anota quien puede editar Cuentas por Pagar.</p>;
  }

  const guardar = async () => {
    setGuardando(true);
    try {
      await anotarFacturaDeCompra(invoice.compra!.id, { ncf: ncf.trim(), total: Number(total), itbis: Number(itbis || 0) });
      toast({ title: 'Factura anotada', description: 'Ya entra al Formato 606 con ese NCF.' });
      await onCambio();
    } catch (e: any) {
      toast({ title: 'No se pudo anotar', description: e?.message || 'Inténtalo de nuevo.', variant: 'destructive' });
    } finally {
      setGuardando(false);
    }
  };

  const queda = Number(total) - invoice.amountPaid;
  return (
    <div className="space-y-3 rounded-md border p-3">
      <p className="text-sm font-semibold">{invoice.ncf ? 'Corregir la factura que te dio' : 'Anotar la factura que te dio'}</p>
      <div className="grid gap-3 sm:grid-cols-3">
        <div className="space-y-1">
          <Label htmlFor="anotar-ncf" className="text-xs">NCF</Label>
          <Input
            id="anotar-ncf" className="font-mono" autoComplete="off" maxLength={13} placeholder="B0100000001" value={ncf}
            onChange={(e) => setNcf(e.target.value.toUpperCase().trim())} disabled={guardando}
          />
        </div>
        <div className="space-y-1">
          <Label htmlFor="anotar-total" className="text-xs">Total, con ITBIS (RD$)</Label>
          <Input id="anotar-total" type="number" step="0.01" min="0" value={total} onChange={(e) => setTotal(e.target.value)} disabled={guardando} />
        </div>
        <div className="space-y-1">
          <Label htmlFor="anotar-itbis" className="text-xs">De eso, ITBIS (RD$)</Label>
          <Input id="anotar-itbis" type="number" step="0.01" min="0" value={itbis} onChange={(e) => setItbis(e.target.value)} disabled={guardando} />
        </div>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs text-muted-foreground" aria-live="polite">
          Pagado {formatCurrency(invoice.amountPaid)}. {queda >= 0 ? `Queda pendiente ${formatCurrency(queda)}.` : 'El total no puede ser menor.'}
        </p>
        <Button type="button" size="sm" onClick={guardar} disabled={guardando || !ncf.trim() || !(Number(total) > 0) || queda < 0}>
          {guardando && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />}
          Guardar
        </Button>
      </div>
    </div>
  );
}
