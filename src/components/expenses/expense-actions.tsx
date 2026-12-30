'use client';

import { useState } from 'react';
import { Ban, MoreHorizontal, Pencil, ReceiptText, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { useToast } from '@/hooks/use-toast';
import { useExpenses } from '@/context/expense-provider';
import { usePermission } from '@/hooks/use-permission';
import { estaVivo } from '@/lib/comprobante-compra';
import { formatCurrency } from '@/lib/utils';
import type { Expense } from '@/lib/types';
import { ExpenseDialog } from './expense-dialog';

export function ExpenseActions({ expense, onVer, onAnular }: {
  expense: Expense;
  onVer: (e: Expense) => void;
  onAnular: (e: Expense) => void;
}) {
  // Con un comprobante de compra vigente no se edita ni se elimina: se anula. La base lo exige igual.
  const conComprobante = estaVivo(expense.compra);
  const fijo = conComprobante || !!expense.anulado;
  const canEdit = usePermission('expenses', 'edit') && !fijo;
  const puedeEliminar = usePermission('expenses', 'delete');
  const canDelete = puedeEliminar && !fijo;
  const canVoid = puedeEliminar && conComprobante && !expense.anulado;
  const { deleteExpense } = useExpenses();
  const { toast } = useToast();
  const [editOpen, setEditOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);

  // Con la factura del suplidor ya anotada, el comprobante que no correspondía no dice nada.
  const canVer = !!expense.compra && !expense.ncf;
  if (!canEdit && !canDelete && !canVoid && !canVer) return null;

  const handleDelete = async () => {
    try {
      await deleteExpense(expense.id);
      toast({ title: 'Gasto eliminado' });
    } catch (error: any) {
      toast({ title: 'No se pudo eliminar', description: error?.message, variant: 'destructive' });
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
          {canVer && (
            <DropdownMenuItem onSelect={() => onVer(expense)}>
              <ReceiptText className="mr-2 h-4 w-4" />
              <span>Ver comprobante</span>
            </DropdownMenuItem>
          )}
          {canVoid && (
            <DropdownMenuItem className="text-red-700 focus:text-red-700 dark:text-red-400 dark:focus:text-red-400" onSelect={() => onAnular(expense)}>
              <Ban className="mr-2 h-4 w-4" />
              <span>Anular</span>
            </DropdownMenuItem>
          )}
          {canEdit && (
            <DropdownMenuItem onSelect={() => setEditOpen(true)}>
              <Pencil className="mr-2 h-4 w-4" />
              <span>Editar</span>
            </DropdownMenuItem>
          )}
          {canDelete && (
            <DropdownMenuItem
              className="text-destructive focus:text-destructive"
              onSelect={() => setDeleteOpen(true)}
            >
              <Trash2 className="mr-2 h-4 w-4" />
              <span>Eliminar</span>
            </DropdownMenuItem>
          )}
        </DropdownMenuContent>
      </DropdownMenu>

      {canEdit && <ExpenseDialog open={editOpen} onOpenChange={setEditOpen} expense={expense} />}

      <AlertDialog open={deleteOpen} onOpenChange={setDeleteOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>¿Eliminar este gasto?</AlertDialogTitle>
            <AlertDialogDescription>
              {expense.description} · {formatCurrency(expense.amount)}
              {expense.ncf ? ` · NCF ${expense.ncf} (dejará de reportarse en el 606)` : ''}. Esta acción no se puede deshacer.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancelar</AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              onClick={handleDelete}
            >
              Eliminar
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
