'use client';

import React, { createContext, useContext, ReactNode, useState, useEffect, useCallback, useMemo, useRef } from 'react';
import type { Expense } from '@/lib/types';
import { supabase } from '@/lib/supabase/client';
import { rowToExpense, expenseToRow } from '@/lib/supabase/mappers';
import { COMPRA_SELECT, resolveBranchId } from '@/context/sales-provider';
import { useAuth } from '@/context/auth-provider';
import { exigir } from '@/hooks/use-lectura';
import type { Concepto, Pago } from '@/lib/comprobante-compra';
import { emitirEcf } from '@/lib/ecf-client';

/** Un gasto que se le paga a una persona sin RNC. `pago` es lo que mostró la pantalla: la base
 *  hace la misma cuenta y no guarda si no da igual. */
export type GastoAPersona = {
  /** Presente = completar un gasto que se guardó sin comprobante. */
  expenseId?: string;
  fecha: string; // AAAA-MM-DD
  descripcion: string;
  categoria: string;
  tipoGasto: string;
  formaPago: string;
  documento: string;
  nombre: string;
  concepto: Concepto;
  acordado: number;
  exento: boolean;
  asumido: boolean;
  pago: Pago;
};

interface ExpenseContextType {
  /** Los vigentes: lo que cuenta en gastos y ganancias. */
  expenses: Expense[];
  anulados: Expense[];
  /** Guarda el gasto con su comprobante de compra y lo manda a la DGII. Devuelve el id del comprobante. */
  addExpenseAPersona: (gasto: GastoAPersona) => Promise<string>;
  addExpense: (expense: Omit<Expense, 'id'>) => Promise<void>;
  updateExpense: (id: string, expense: Omit<Expense, 'id'>) => Promise<void>;
  deleteExpense: (id: string) => Promise<void>;
  reload: () => Promise<void>;
  loading: boolean;
}

const ExpenseContext = createContext<ExpenseContextType | undefined>(undefined);

export function ExpenseProvider({ children }: { children: ReactNode }) {
  const { appUser } = useAuth();
  const [todos, setTodos] = useState<Expense[]>([]);
  const [loading, setLoading] = useState(true);

  const activeBranchId = appUser?.activeBranchId;

  const load = useCallback(async () => {
    if (!activeBranchId) return;
    const { data, error } = await supabase
      .from('expenses')
      .select(`*, branches(name), purchase_receipts!purchase_receipts_expense_id_fkey(${COMPRA_SELECT})`)
      .eq('branch_id', activeBranchId)
      .order('date', { ascending: false });
    if (!error && data) setTodos(data.map(rowToExpense));
    setLoading(false);
  }, [activeBranchId]);

  useEffect(() => { load(); }, [load]);
  // La DGII contesta después de guardar: si se cambió de sucursal, se relee la de ahora.
  const releer = useRef(load);
  releer.current = load;

  const expenses = useMemo(() => todos.filter((e) => !e.anulado), [todos]);
  const anulados = useMemo(() => todos.filter((e) => e.anulado), [todos]);

  const addExpenseAPersona = async (g: GastoAPersona) => {
    const id: string = exigir(await supabase.rpc('compra_registrar_gasto', {
      p_branch_id: activeBranchId,
      p_fecha: g.fecha,
      p_descripcion: g.descripcion,
      p_categoria: g.categoria,
      p_tipo_gasto: g.tipoGasto,
      p_forma_pago: g.formaPago,
      p_documento: g.documento,
      p_nombre: g.nombre,
      p_concepto: g.concepto,
      p_acordado: g.acordado,
      p_exento: g.exento,
      p_asumido: g.asumido,
      p_total: g.pago.total,
      p_isr: g.pago.isr,
      p_expense_id: g.expenseId ?? null,
    }));
    await load();
    void emitirEcf({ purchaseReceiptId: id }).then((doc) => { if (doc) void releer.current(); });
    return id;
  };

  const addExpense = async (expense: Omit<Expense, 'id'>) => {
    const branchUuid = await resolveBranchId(expense.branchId);
    const { error } = await supabase.from('expenses').insert(expenseToRow(expense, branchUuid));
    if (error) throw error;
    await load();
  };

  const updateExpense = async (id: string, expense: Omit<Expense, 'id'>) => {
    const branchUuid = await resolveBranchId(expense.branchId);
    const { error } = await supabase.from('expenses').update(expenseToRow(expense, branchUuid)).eq('id', id);
    if (error) throw error;
    await load();
  };

  const deleteExpense = async (id: string) => {
    const { error } = await supabase.from('expenses').delete().eq('id', id);
    if (error) throw error;
    await load();
  };

  return (
    <ExpenseContext.Provider value={{ expenses, anulados, addExpenseAPersona, addExpense, updateExpense, deleteExpense, reload: load, loading }}>
      {children}
    </ExpenseContext.Provider>
  );
}

export const useExpenses = (): ExpenseContextType => {
  const context = useContext(ExpenseContext);
  if (context === undefined) throw new Error('useExpenses must be used within a ExpenseProvider');
  return context;
};
