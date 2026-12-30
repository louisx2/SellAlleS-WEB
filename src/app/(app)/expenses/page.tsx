'use client';

import { Suspense, useMemo, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { Plus } from 'lucide-react';
import { AnularCompraDialog } from '@/components/compras/anular-compra-dialog';
import { VerCompraDialog } from '@/components/compras/ver-compra-dialog';
import { PageHeader } from '@/components/page-header';
import { Button } from '@/components/ui/button';
import { useCompanyProfile } from '@/context/company-profile-provider';
import { useExpenses } from '@/context/expense-provider';
import { usePermission } from '@/hooks/use-permission';
import { porResolver } from '@/lib/comprobante-compra';
import { ExpenseDataTable } from '@/components/expenses/expense-data-table';
import { buildExpenseColumns } from '@/components/expenses/expense-columns';
import { ExpenseDialog } from '@/components/expenses/expense-dialog';

// La página se exporta estática y useSearchParams necesita su Suspense.
export default function ExpensesPage() {
  return <Suspense><Gastos /></Suspense>;
}

function Gastos() {
  const { expenses, anulados, reload } = useExpenses();
  const { profile } = useCompanyProfile();
  const canCreate = usePermission('expenses', 'create');
  const [createOpen, setCreateOpen] = useState(false);
  // El aviso de arriba llega aquí con ?comprobante=pendiente, también si la página ya estaba abierta.
  const router = useRouter();
  const soloPendientes = useSearchParams().get('comprobante') === 'pendiente';

  // Los anulados quedan a la vista, en su lugar por fecha.
  const todos = useMemo(
    () => [...expenses, ...anulados].sort((a, b) => b.date.getTime() - a.date.getTime()),
    [expenses, anulados]
  );
  const pendientes = useMemo(() => todos.filter((e) => porResolver(e.compra)), [todos]);

  // Por id: al resolverlo sale de la lista de pendientes, y el diálogo sigue mostrando cómo quedó.
  const [abierto, setAbierto] = useState<{ id: string; para: 'ver' | 'anular' } | null>(null);
  const gasto = abierto ? todos.find((e) => e.id === abierto.id) : undefined;
  const cerrar = () => setAbierto(null);

  const columns = useMemo(() => buildExpenseColumns({
    ecfActiva: profile.ecfActiva,
    onVer: (e) => setAbierto({ id: e.id, para: 'ver' }),
    onAnular: (e) => setAbierto({ id: e.id, para: 'anular' }),
  }), [profile.ecfActiva]);

  return (
    <div>
      <PageHeader title="Gestión de Gastos">
        {canCreate && (
          <Button onClick={() => setCreateOpen(true)}>
            <Plus className="mr-2 h-4 w-4" />
            Nuevo Gasto
          </Button>
        )}
      </PageHeader>
      {(profile.isFormalized || soloPendientes) && (
        <div className="mb-4 flex flex-wrap gap-1" role="group" aria-label="Mostrar">
          <Button size="sm" variant={soloPendientes ? 'outline' : 'default'} aria-pressed={!soloPendientes} onClick={() => router.replace('/expenses')}>
            Todos
          </Button>
          <Button size="sm" variant={soloPendientes ? 'default' : 'outline'} aria-pressed={soloPendientes} onClick={() => router.replace('/expenses?comprobante=pendiente')}>
            Comprobante pendiente{pendientes.length > 0 ? ` (${pendientes.length})` : ''}
          </Button>
        </div>
      )}
      <ExpenseDataTable columns={columns} data={soloPendientes ? pendientes : todos} />
      <ExpenseDialog open={createOpen} onOpenChange={setCreateOpen} />
      {gasto?.compra && abierto?.para === 'ver' && (
        <VerCompraDialog compra={gasto.compra} titulo={gasto.description} onCerrar={cerrar} onCambio={reload} />
      )}
      {gasto?.compra && abierto?.para === 'anular' && (
        <AnularCompraDialog compra={gasto.compra} onCerrar={cerrar} onAnulado={reload} />
      )}
    </div>
  );
}
