'use client';

import { useState } from 'react';
import { Ban, MoreHorizontal, Eye, HandCoins, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import type { SupplierInvoice } from '@/lib/types';
import { useToast } from '@/hooks/use-toast';
import { usePayables } from '@/context/payables-provider';
import { usePermission } from '@/hooks/use-permission';
import { estaVivo } from '@/lib/comprobante-compra';
import { PayablePaymentDialog } from './payable-payment-dialog';

interface PayableActionsProps {
  invoice: SupplierInvoice;
  onVer: (i: SupplierInvoice) => void;
  onAnular: (i: SupplierInvoice) => void;
}

export function PayableActions({ invoice, onVer, onAnular }: PayableActionsProps) {
  const { toast } = useToast();
  const { deleteInvoice } = usePayables();
  const [payOpen, setPayOpen] = useState(false);
  const puedeEliminar = usePermission('payables', 'delete');

  // Con un comprobante de compra vigente no se elimina: se anula, y antes sus pagos. La base lo exige igual.
  const conComprobante = estaVivo(invoice.compra);
  const canVoid = conComprobante && !invoice.anulado && puedeEliminar;
  // Un pago anulado sigue en el historial y lo referencia: la factura ya no se borra.
  const canDelete = !conComprobante && !invoice.anulado && invoice.amountPaid === 0 && invoice.payments.length === 0;
  const supplierName = invoice.supplier?.name ?? 'el suplidor';

  const handleDelete = async () => {
    if (!confirm(`¿Eliminar la factura de "${supplierName}"? Esta acción no se puede deshacer.`)) {
      return;
    }
    try {
      await deleteInvoice(invoice.id);
      toast({
        title: 'Factura eliminada',
        description: `La factura de "${supplierName}" fue eliminada.`,
      });
    } catch (error: any) {
      console.error(error);
      toast({
        title: 'Error al eliminar',
        description: error?.message || 'No se pudo eliminar la factura.',
        variant: 'destructive',
      });
    }
  };

  return (
    <>
      <DropdownMenu modal={false}>
        <DropdownMenuTrigger asChild>
          <Button variant="ghost" className="h-8 w-8 p-0">
            <span className="sr-only">Abrir menú</span>
            <MoreHorizontal className="h-4 w-4" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuLabel>Acciones</DropdownMenuLabel>
          <DropdownMenuSeparator />
          <DropdownMenuItem onClick={() => onVer(invoice)}>
            <Eye className="mr-2 h-4 w-4" />
            <span>Ver detalle</span>
          </DropdownMenuItem>
          <DropdownMenuItem onClick={() => setPayOpen(true)} disabled={invoice.status === 'paid' || !!invoice.anulado}>
            <HandCoins className="mr-2 h-4 w-4" />
            <span>Registrar abono</span>
          </DropdownMenuItem>
          {canVoid && (
            <DropdownMenuItem onClick={() => onAnular(invoice)} disabled={invoice.amountPaid > 0} className="text-red-700 focus:text-red-700 dark:text-red-400 dark:focus:text-red-400">
              <Ban className="mr-2 h-4 w-4 shrink-0" />
              <span>
                Anular
                {invoice.amountPaid > 0 && <span className="block text-xs">Anula primero sus pagos, en «Ver detalle».</span>}
              </span>
            </DropdownMenuItem>
          )}
          {!conComprobante && (
            <DropdownMenuItem onClick={handleDelete} disabled={!canDelete} className="text-destructive">
              <Trash2 className="mr-2 h-4 w-4" />
              <span>Eliminar</span>
            </DropdownMenuItem>
          )}
        </DropdownMenuContent>
      </DropdownMenu>

      <PayablePaymentDialog invoice={invoice} open={payOpen} onOpenChange={setPayOpen} />
    </>
  );
}
