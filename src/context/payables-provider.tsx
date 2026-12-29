'use client';

import React, { createContext, useContext, ReactNode, useState, useEffect, useCallback, useMemo, useRef } from 'react';
import type { PaymentMethod, SupplierInvoice, SupplierPaymentResult, VoidSupplierPaymentResult } from '@/lib/types';
import { supabase } from '@/lib/supabase/client';
import { rowToSupplierInvoice, rowToSupplierPaymentResult } from '@/lib/supabase/mappers';
import { COMPRA_SELECT, resolveBranchId } from '@/context/sales-provider';
import { useAuth } from '@/context/auth-provider';
import { exigir } from '@/hooks/use-lectura';
import type { Concepto, Pago } from '@/lib/comprobante-compra';
import { emitirEcf } from '@/lib/ecf-client';

// Línea de una factura nueva. productId presente + módulo 'purchases' activo
// = la cantidad entra al inventario (lo hace la RPC en la misma transacción).
export type NewSupplierInvoiceItem = {
  productId?: string;
  // Presentación comprada (caja, paquete…); ausente = unidades sueltas. Con
  // presentación, `quantity` y `unitCost` son por presentación y la RPC suma
  // `quantity × unidades` al stock.
  presentationId?: string;
  description: string;
  quantity: number;
  unitCost: number;
  itbisAmount: number;
};

// Payload de la RPC create_supplier_invoice. El total lo calcula el servidor;
// los campos fiscales quedan en 0/null para empresas informales.
export type NewSupplierInvoice = {
  supplierId: string;
  branchName?: string;   // nombre de sucursal; se resuelve a uuid al guardar
  invoiceNumber?: string;
  issueDate: string;     // yyyy-mm-dd
  dueDate?: string;
  subtotalGoods: number;
  subtotalServices: number;
  ncf?: string;
  ncfModified?: string;
  expenseType?: string;
  itbisFacturado?: number;
  itbisRetenido?: number;
  itbisProporcionalidad?: number;
  itbisLlevadoCosto?: number;
  isrRetentionType?: string;
  isrRetentionAmount?: number;
  impuestoSelectivo?: number;
  otrosImpuestos?: number;
  propinaLegal?: number;
  paymentForm?: string;
  notes?: string;
  initialPayment?: number;      // 0/ausente = todo a crédito
  initialMethod?: PaymentMethod;
  initialReference?: string;
  items?: NewSupplierInvoiceItem[];
};

/** Una factura de un suplidor que es una persona sin RNC. `pago` es lo que mostró la pantalla: la
 *  base hace la misma cuenta y no guarda si no da igual. Con `items`, los montos salen de ellos;
 *  sin ellos, de `descripcion` y `acordado`. */
export type FacturaAPersona = {
  supplierId: string;
  invoiceNumber?: string;
  issueDate: string;     // yyyy-mm-dd
  dueDate?: string;
  expenseType: string;
  paymentForm: string;
  notes?: string;
  documento: string;
  concepto: Concepto;
  descripcion: string;
  acordado: number;
  items: NewSupplierInvoiceItem[];
  exento: boolean;
  asumido: boolean;
  pago: Pago;
  contado: boolean;
  metodo: PaymentMethod;
  referencia?: string;
};

interface PayablesContextType {
  /** Las vigentes: lo que cuenta en balances y reportes. */
  invoices: SupplierInvoice[];
  anuladas: SupplierInvoice[];
  /** Guarda la factura con su comprobante de compra y lo manda a la DGII. Devuelve el id del comprobante. */
  addInvoiceAPersona: (factura: FacturaAPersona) => Promise<string>;
  addInvoice: (invoice: NewSupplierInvoice) => Promise<void>;
  /** Abono a una factura de suplidor (RPC atómica en la base). */
  payInvoice: (invoiceId: string, amount: number, method: PaymentMethod, branchName: string, notes?: string, reference?: string) => Promise<SupplierPaymentResult>;
  /** Anula un abono por reverso (RPC void_supplier_payment). Solo administradores. */
  voidPayment: (paymentId: string, reason: string) => Promise<VoidSupplierPaymentResult>;
  /** Solo facturas sin abonos (la RLS también lo bloquea en la base). */
  deleteInvoice: (id: string) => Promise<void>;
  reload: () => Promise<void>;
  loading: boolean;
}

const itemToRow = (it: NewSupplierInvoiceItem) => ({
  product_id: it.productId ?? null,
  presentation_id: it.presentationId ?? null,
  description: it.description,
  quantity: it.quantity,
  unit_cost: it.unitCost,
  itbis_amount: it.itbisAmount,
});

const PayablesContext = createContext<PayablesContextType | undefined>(undefined);

export function PayablesProvider({ children }: { children: ReactNode }) {
  const { appUser } = useAuth();
  const [todas, setTodas] = useState<SupplierInvoice[]>([]);
  const [loading, setLoading] = useState(true);

  const activeBranchId = appUser?.activeBranchId;

  const load = useCallback(async () => {
    if (!activeBranchId) return;
    const { data, error } = await supabase
      .from('supplier_invoices')
      .select('*, supplier_invoice_items(*), supplier_payments(*, branches(name)), suppliers(*), branches(name), ' +
        `purchase_receipts!purchase_receipts_supplier_invoice_id_fkey(${COMPRA_SELECT})`)
      .eq('branch_id', activeBranchId)
      .order('issue_date', { ascending: false })
      .order('created_at', { ascending: false });
    if (!error && data) setTodas(data.map(rowToSupplierInvoice));
    setLoading(false);
  }, [activeBranchId]);

  useEffect(() => { load(); }, [load]);
  // La DGII contesta después de guardar: si se cambió de sucursal, se relee la de ahora.
  const releer = useRef(load);
  releer.current = load;

  const invoices = useMemo(() => todas.filter((i) => !i.anulado), [todas]);
  const anuladas = useMemo(() => todas.filter((i) => i.anulado), [todas]);

  const addInvoiceAPersona = async (f: FacturaAPersona) => {
    const id: string = exigir(await supabase.rpc('compra_registrar_factura', {
      p_branch_id: activeBranchId,
      p_supplier_id: f.supplierId,
      p_fecha: f.issueDate,
      p_numero: f.invoiceNumber ?? null,
      p_vence: f.dueDate ?? null,
      p_tipo_gasto: f.expenseType,
      p_forma_pago: f.paymentForm,
      p_notas: f.notes ?? null,
      p_documento: f.documento,
      p_concepto: f.concepto,
      p_descripcion: f.descripcion,
      p_acordado: f.acordado,
      p_items: f.items.map(itemToRow),
      p_exento: f.exento,
      p_asumido: f.asumido,
      p_total: f.pago.total,
      p_isr: f.pago.isr,
      p_contado: f.contado,
      p_metodo: f.metodo,
      p_referencia: f.referencia ?? null,
    }));
    await load();
    void emitirEcf({ purchaseReceiptId: id }).then((doc) => { if (doc) void releer.current(); });
    return id;
  };

  const addInvoice = async (inv: NewSupplierInvoice) => {
    let branchUuid: string | null = null;
    if (appUser && inv.branchName === appUser.branch && appUser.activeBranchId) {
      branchUuid = appUser.activeBranchId;
    } else {
      branchUuid = await resolveBranchId(inv.branchName);
    }
    const { error } = await supabase.rpc('create_supplier_invoice', {
      p_supplier_id: inv.supplierId,
      p_issue_date: inv.issueDate,
      p_branch_id: branchUuid,
      p_invoice_number: inv.invoiceNumber ?? null,
      p_due_date: inv.dueDate ?? null,
      p_subtotal_goods: inv.subtotalGoods,
      p_subtotal_services: inv.subtotalServices,
      p_ncf: inv.ncf ?? null,
      p_ncf_modified: inv.ncfModified ?? null,
      p_expense_type: inv.expenseType ?? null,
      p_itbis_facturado: inv.itbisFacturado ?? 0,
      p_itbis_retenido: inv.itbisRetenido ?? 0,
      p_itbis_proporcionalidad: inv.itbisProporcionalidad ?? 0,
      p_itbis_llevado_costo: inv.itbisLlevadoCosto ?? 0,
      p_isr_retention_type: inv.isrRetentionType ?? null,
      p_isr_retention_amount: inv.isrRetentionAmount ?? 0,
      p_impuesto_selectivo: inv.impuestoSelectivo ?? 0,
      p_otros_impuestos: inv.otrosImpuestos ?? 0,
      p_propina_legal: inv.propinaLegal ?? 0,
      p_payment_form: inv.paymentForm ?? null,
      p_notes: inv.notes ?? null,
      p_initial_payment: inv.initialPayment ?? 0,
      p_initial_method: inv.initialMethod ?? 'cash',
      p_initial_reference: inv.initialReference ?? null,
      p_items: (inv.items ?? []).map(itemToRow),
    });
    if (error) throw error;
    await load();
  };

  const payInvoice = async (invoiceId: string, amount: number, method: PaymentMethod, branchName: string, notes?: string, reference?: string): Promise<SupplierPaymentResult> => {
    const branchUuid = await resolveBranchId(branchName);
    const { data, error } = await supabase.rpc('register_supplier_payment', {
      p_invoice_id: invoiceId,
      p_amount: amount,
      p_method: method,
      p_branch_id: branchUuid,
      p_notes: notes ?? null,
      p_reference: reference ?? null,
    });
    if (error) throw error;
    await load();
    return rowToSupplierPaymentResult(data);
  };

  // El pago no se borra: la RPC lo marca anulado, devuelve el monto al balance
  // de la factura y, si fue en efectivo, lo regresa a la caja abierta.
  const voidPayment = async (paymentId: string, reason: string): Promise<VoidSupplierPaymentResult> => {
    const { data, error } = await supabase.rpc('void_supplier_payment', {
      p_payment_id: paymentId,
      p_reason: reason,
    });
    if (error) throw error;
    await load();
    return { ...rowToSupplierPaymentResult(data), cashReturned: !!data.cash_returned };
  };

  const deleteInvoice = async (id: string) => {
    // La RLS filtra facturas con abonos: el delete "funciona" pero borra 0
    // filas. Se pide el id de vuelta para poder avisar al usuario.
    const { data, error } = await supabase.from('supplier_invoices').delete().eq('id', id).select('id');
    if (error) throw error;
    if (!data?.length) throw new Error('No se pudo eliminar: la factura tiene abonos registrados.');
    setTodas((prev) => prev.filter((i) => i.id !== id));
  };

  return (
    <PayablesContext.Provider value={{ invoices, anuladas, addInvoiceAPersona, addInvoice, payInvoice, voidPayment, deleteInvoice, reload: load, loading }}>
      {children}
    </PayablesContext.Provider>
  );
}

export const usePayables = (): PayablesContextType => {
  const context = useContext(PayablesContext);
  if (context === undefined) throw new Error('usePayables must be used within a PayablesProvider');
  return context;
};
