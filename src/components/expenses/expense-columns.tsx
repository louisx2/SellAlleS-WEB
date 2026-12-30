'use client';

import type { ColumnDef } from '@tanstack/react-table';
import type { Expense } from '@/lib/types';
import { cn, formatCurrency } from '@/lib/utils';
import { ComprobanteEnLista } from '@/components/compras/comprobante-en-lista';
import { Badge } from '@/components/ui/badge';
import { ExpenseActions } from './expense-actions';

export const buildExpenseColumns = (o: {
  ecfActiva: boolean;
  onVer: (e: Expense) => void;
  onAnular: (e: Expense) => void;
}): ColumnDef<Expense>[] => [
  {
    accessorKey: 'date',
    header: 'Fecha',
    cell: ({ row }) => {
      const date = new Date(row.getValue('date'));
      return date.toLocaleDateString('es-DO');
    },
  },
  {
    accessorKey: 'description',
    header: 'Descripción',
    cell: ({ row: { original: e } }) => (
      <div>
        {e.description}
        {e.compra && <p className="text-xs text-muted-foreground">{e.compra.nombre}</p>}
        {e.anulado && (
          <p className="text-xs text-red-700 dark:text-red-400">Anulado{e.anulado.quien ? ` por ${e.anulado.quien}` : ''}: {e.anulado.motivo}</p>
        )}
      </div>
    ),
  },
  {
    accessorKey: 'category',
    header: 'Categoría',
    cell: ({ row }) => {
      const category = row.getValue('category') as string;
      return category ? <Badge variant="outline">{category}</Badge> : '—';
    }
  },
  {
    accessorKey: 'ncf',
    header: 'NCF',
    // Con comprobante, el gasto entra al Formato 606 del período.
    cell: ({ row: { original: e } }) => <ComprobanteEnLista ncf={e.ncf} compra={e.compra} ecfActiva={o.ecfActiva} />,
  },
  {
    accessorKey: 'amount',
    header: 'Monto',
    cell: ({ row: { original: e } }) => (
      <span className={cn(e.anulado && 'text-muted-foreground line-through')}>{formatCurrency(e.amount)}</span>
    ),
  },
  {
    accessorKey: 'branchId',
    header: 'Sucursal',
    cell: ({ getValue }) => getValue<string>() || '—',
  },
  {
    id: 'actions',
    cell: ({ row }) => <ExpenseActions expense={row.original} onVer={o.onVer} onAnular={o.onAnular} />,
  },
];
