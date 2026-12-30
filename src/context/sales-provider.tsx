'use client';

import React, { createContext, useContext, ReactNode, useState, useEffect, useCallback } from 'react';
import type { Sale, PaymentMethod, PaymentResult, RefundMethod, FinancingDetails, RefinanceBaseMode, RefinanceLateFeeAction, EcfDocumento } from '@/lib/types';
import type { InterestMode, PaymentFrequency } from '@/lib/frequency';
import { supabase } from '@/lib/supabase/client';
import { useRealtimeReload } from '@/lib/use-realtime-reload';
import { rowToSale, saleToRow, rowToPaymentResult } from '@/lib/supabase/mappers';
import { useAuth } from '@/context/auth-provider';
import { useSharing } from '@/context/sharing-provider';
import { fetchAllRows } from '@/lib/supabase/paginate';
import { emitirCompraDeVenta, emitirEcf } from '@/lib/ecf-client';
import { esEcf, tipoDeEncf } from '@/lib/ecf';

interface SalesContextType {
  sales: Sale[];
  /**
   * Ventas a crédito y financiadas del ámbito 'financiamiento'. Son `sales`
   * más las de las otras sucursales del pool, para que se puedan cobrar desde
   * cualquiera de ellas sin que el resto de la app vea ventas ajenas.
   */
  financingSales: Sale[];
  addSale: (sale: Omit<Sale, 'id'>) => Promise<Sale>;
  /** Abono a una venta a crédito o financiada (RPC atómica en la base). */
  paySale: (saleId: string, amount: number, method: PaymentMethod, branchName: string, notes?: string, reference?: string) => Promise<PaymentResult>;
  /**
   * Abono a la deuda general del cliente. La base lo reparte entre TODAS sus
   * ventas abiertas — crédito y financiamiento — de la más vencida a la más
   * nueva, cobrando mora antes que capital.
   */
  payCustomerDebt: (customerId: string, amount: number, method: PaymentMethod, branchName: string, notes?: string, reference?: string) => Promise<PaymentResult>;
  /** Anula un abono mal registrado: lo revierte cuota por cuota (no lo borra). Solo admin. */
  voidPayment: (paymentId: string, reason: string) => Promise<VoidPaymentResult>;
  /** Anula una venta pagada: emite nota de crédito B04 (si llevó NCF), repone
   *  inventario y registra la salida de caja si se devuelve efectivo. */
  annulSale: (saleId: string, reason?: string, refundMethod?: RefundMethod) => Promise<AnnulSaleResult>;
  /**
   * Corrige el plan de un financiamiento mal digitado: la base recalcula los
   * montos y regenera las cuotas. Solo admin, y solo mientras nadie haya
   * pagado una cuota. Deja el antes/después en la bitácora.
   */
  amendFinancing: (input: AmendFinancingInput) => Promise<AmendFinancingResult>;
  /**
   * Mueve la fecha de una cuota sin pagar y, con `shiftFollowing`, cuenta las
   * siguientes desde ahí. Solo admin. Devuelve cuántas cuotas cambiaron.
   */
  rescheduleInstallments: (saleId: string, installmentNumber: number, newDate: string, shiftFollowing: boolean, reason?: string) => Promise<number>;
  /**
   * Pasa lo que se debe a un plan nuevo dentro de la misma venta: lo pagado se
   * queda, lo pendiente se rehace. Solo admin. Deja el rastro en `refinancings`.
   */
  refinanceFinancing: (input: RefinanceFinancingInput) => Promise<RefinanceFinancingResult>;
  /**
   * Devuelve parte de lo vendido en una venta de contado: nota de crédito
   * parcial (E34 si la venta lleva e-CF), inventario y caja. Solo admin.
   */
  devolverArticulos: (saleId: string, lineas: LineaDevolucion[], refundMethod: RefundMethod, motivo: string) => Promise<DevolverArticulosResult>;
  /** Lo que daría la devolución, sin guardar nada. */
  vistaPreviaDevolucion: (saleId: string, lineas: LineaDevolucion[]) => Promise<VistaPreviaDevolucion>;
  reload: () => Promise<void>;
  loading: boolean;
}

export type LineaDevolucion = { saleItemId: string; quantity: number };

export type DevolverArticulosResult = {
  creditNoteId: string;
  ncf?: string;
  total: number;
  ecf?: EcfDocumento;
};

export type VistaPreviaDevolucion = {
  total: number;
  itbisAmount: number;
  propinaLegal: number;
  /** true si con esto la venta queda sin nada. */
  ventaEnCero: boolean;
};

const lineasARpc = (lineas: LineaDevolucion[]) =>
  lineas.map((l) => ({ sale_item_id: l.saleItemId, quantity: l.quantity }));

export type RefinanceFinancingInput = {
  saleId: string;
  baseMode: RefinanceBaseMode;
  /** null cuando no hay mora pendiente. */
  lateFeeAction: RefinanceLateFeeAction | null;
  interestRate: number;
  installments: number;
  frequency: PaymentFrequency;
  interestMode: InterestMode;
  /** yyyy-mm-dd; ausente = un período después de hoy. */
  firstDueDate?: string;
  reason: string;
  /** Lo que mostró la cotización: si la deuda cambió desde entonces, la base rechaza. */
  expectedBalance: number;
  expectedLateFee: number;
};

export type RefinanceFinancingResult = {
  saleId: string;
  refinancingId: string;
  newPrincipal: number;
  interest: number;
  totalWithInterest: number;
  installmentAmount: number;
  /** Número de la primera cuota del plan nuevo (las anteriores son del viejo). */
  firstInstallment: number;
  customerBalance: number | null;
};

export type AnnulSaleResult = {
  creditNoteId: string;
  ncf?: string;
  ncfModified?: string;
  total: number;
  refundMethod: RefundMethod;
  // Abono inicial anulado junto con una venta a crédito o financiada.
  paymentsVoided: number;
  // Con artículos recibidos: lo devuelto entregándolos y lo devuelto en dinero.
  tradeInReturned: number;
  moneyReturned: number;
  // E34 de la nota de crédito, si la empresa emite e-CF y alcanzó a emitirse.
  ecf?: EcfDocumento;
};

export type AmendFinancingInput = {
  saleId: string;
  interestRate: number;
  installments: number;
  frequency: PaymentFrequency;
  interestMode: InterestMode;
  reason: string;
};

export type AmendFinancingResult = {
  saleId: string;
  before: FinancingDetails;
  after: FinancingDetails;
  /** Interés que cobraba el plan viejo y el que cobra el corregido. */
  interestBefore: number;
  interestAfter: number;
  customerBalance: number | null;
};

export type VoidPaymentResult = {
  paymentId: string;
  amount: number;
  /** true = el abono venía de una sesión de caja ya cerrada y el efectivo salió de la caja de hoy. */
  cashReturned: boolean;
  customerBalance: number | null;
};

const SalesContext = createContext<SalesContextType | undefined>(undefined);

// La app identifica sucursales por nombre; la base usa uuid.
export const resolveBranchId = async (branchName?: string): Promise<string | null> => {
  if (!branchName) return null;
  const { data } = await supabase.from('branches').select('id').eq('name', branchName).maybeSingle();
  return data?.id ?? null;
};

// Los embeds de e-CF van por el nombre de la FK: sin él, el día que
// ecf_documentos gane otra relación con sales PostgREST lo tomaría por ambiguo
// (300) y nadie vería sus ventas. La nota de crédito (una por venta) trae su E34:
// sin ella, una nota rechazada por la DGII contaba en el aviso pero no salía en
// Movimientos, porque la venta ya está anulada.
export const ECF_EMBED = 'id, tipo_ecf, encf, estado, security_code, qr_url, signed_at, mensajes_dgii, reemplazado_por, created_at';
/** Un comprobante de compra (o su nota) con su e-CF, para `rowToComprobanteCompra`. */
export const COMPRA_SELECT = `*, ecf_documentos!ecf_documentos_purchase_receipt_id_fkey(${ECF_EMBED}, ultimo_error)`;
export const SALE_SELECT =
  '*, sale_items(*), customers(*), branches(name), financing_installments(*), trade_ins(name, identifier, value, agreed_value, isr_descontado, position), ' +
  `ecf_documentos!ecf_documentos_sale_id_fkey(${ECF_EMBED}), ` +
  `credit_notes!credit_notes_sale_id_fkey(id, ncf, total, kind, created_at, reason, refund_method, items, ecf_documentos!ecf_documentos_credit_note_id_fkey(${ECF_EMBED}))`;

/**
 * Una venta por su id, con lo mismo que trae el provider. Para abrir una que ya
 * no está en `sales` (que solo trae las 1,000 más recientes). null si no existe
 * o la RLS no la deja ver.
 */
export async function fetchSale(id: string): Promise<Sale | null> {
  const { data, error } = await supabase.from('sales').select(SALE_SELECT).eq('id', id).maybeSingle();
  if (error) throw error;
  return data ? rowToSale(data) : null;
}

export function SalesProvider({ children }: { children: ReactNode }) {
  const { appUser } = useAuth();
  const { branchesFor, loading: sharingLoading } = useSharing();
  const [sales, setSales] = useState<Sale[]>([]);
  // Las abiertas (crédito y financiamiento) de la sucursal activa, todas.
  const [ownFinancing, setOwnFinancing] = useState<Sale[]>([]);
  const [sharedFinancing, setSharedFinancing] = useState<Sale[]>([]);
  const [loading, setLoading] = useState(true);

  const activeBranchId = appUser?.activeBranchId;
  // Solo las OTRAS sucursales del pool: las propias van en `ownFinancing`.
  const otrasKey = branchesFor('financiamiento').filter((b) => b !== activeBranchId).join(',');

  // `sales` llega cortada en las 1,000 más recientes (el tope de PostgREST), y
  // así se queda: traer miles de ventas con sus líneas en cada recarga no
  // compensa. Pero una deuda vieja no puede desaparecer de lo que se cobra, así
  // que las abiertas se piden aparte y completas, por páginas. Van en la misma
  // carga para que tras un abono las dos listas se refresquen juntas.
  const load = useCallback(async () => {
    if (!activeBranchId) return;
    const [recientes, abiertas] = await Promise.all([
      supabase
        .from('sales')
        .select(SALE_SELECT)
        .eq('branch_id', activeBranchId)
        .order('created_at', { ascending: false }),
      fetchAllRows((desde, hasta) => supabase
        .from('sales')
        .select(SALE_SELECT)
        .eq('branch_id', activeBranchId)
        .in('payment_status', ['credit', 'in_financing'])
        .is('cancelled_at', null)
        .order('created_at', { ascending: false })
        .order('id')
        .range(desde, hasta))
        .catch((e) => { console.error('No se pudieron cargar las ventas abiertas:', e); return null; }),
    ]);
    if (!recientes.error && recientes.data) setSales(recientes.data.map(rowToSale));
    if (abiertas) setOwnFinancing(abiertas.map(rowToSale));
    setLoading(false);
  }, [activeBranchId]);

  // Segunda consulta solo si la empresa comparte financiamiento de verdad; una
  // sucursal aislada no paga ningún viaje extra.
  const loadSharedFinancing = useCallback(async () => {
    if (sharingLoading) return;
    const otras = otrasKey.split(',').filter(Boolean);
    if (otras.length === 0) { setSharedFinancing([]); return; }
    const { data, error } = await supabase
      .from('sales')
      .select(SALE_SELECT)
      .in('branch_id', otras)
      .in('payment_status', ['credit', 'in_financing'])
      .is('cancelled_at', null)
      .order('created_at', { ascending: false });
    if (!error && data) setSharedFinancing(data.map(rowToSale));
  }, [sharingLoading, otrasKey]);

  const reloadAll = useCallback(async () => {
    await Promise.all([load(), loadSharedFinancing()]);
  }, [load, loadSharedFinancing]);

  useEffect(() => { reloadAll(); }, [reloadAll]);

  // Una venta hecha en otra caja aparece aquí sola: en Movimientos, en el
  // dashboard y en todo lo que lea de este provider.
  useRealtimeReload('sales', reloadAll);

  // Una venta a crédito anulada ya no se cobra: fuera de Financiamientos y del
  // estado de cuenta (sigue en Movimientos, tachada). El filtro lo hace la base.
  const financingSales = [...ownFinancing, ...sharedFinancing]
    .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());

  const addSale = async (saleData: Omit<Sale, 'id'>): Promise<Sale> => {
    let branchUuid: string | null = null;
    if (appUser && saleData.branchId === appUser.branch && appUser.activeBranchId) {
      branchUuid = appUser.activeBranchId;
    } else {
      branchUuid = await resolveBranchId(saleData.branchId);
    }
    // Una línea con presentación sin id (de las que se borraron) viajaría como
    // suelta: 2 paquetes se descontarían como 2 unidades. El POS no deja armar
    // una así; esto es el último candado antes de la base.
    const sinId = saleData.items.find((item) => item.presentation && !item.presentation.id);
    if (sinId) {
      throw new Error(
        `La presentación «${sinId.presentation!.name}» de ${sinId.product.name} ya no existe. Quita la línea y vuelve a agregarla.`,
      );
    }
    // El NCF lo asigna el trigger set_sale_ncf en la base (atómico, desde
    // ncf_sequences y solo si la empresa tiene ncf_enabled).
    const { data: sale, error } = await supabase.rpc('create_sale_with_items', {
      p_sale: saleToRow(saleData, branchUuid),
      p_items: saleData.items.map((item) => ({
        product_id: item.product.id || null,
        product_name: item.product.name,
        quantity: item.quantity,
        price: item.product.price,
        custom_price: item.customPrice ?? null,
        itbis: item.product.itbis,
        unit: item.product.unit,
        // Línea rápida: la base la valida (sin producto, descripción, precio) y
        // toma el costo de aquí, porque no hay producto del cual leerlo.
        is_quick: !!item.isQuick,
        cost: item.isQuick ? item.cost ?? null : null,
        // El nombre y las unidades los toma el servidor de la fila de la presentación.
        // Es uuid, así que nunca "": sin presentación va null.
        presentation_id: item.presentation?.id ?? null,
        // Las unidades que tenía la presentación al agregarla al carrito: el servidor
        // rechaza la línea si ya no son las de hoy (carrito guardado u otra tableta),
        // porque el precio de la línea es el de la presentación vieja. No mueve stock.
        units_per: item.presentation?.units ?? null,
        // Línea de un caso del taller: la base comprueba que sea del caso y no
        // vuelve a descontar la pieza (salió del inventario al agregarla al caso).
        service_item_id: item.serviceItemId ?? null,
        // Línea de un vehículo: la base vende ESA unidad (motos_vincular_venta).
        vehicle_id: item.vehicleId ?? null,
        // Plato de un pedido del restaurante: la base comprueba que sea del pedido
        // (restaurante_vincular_venta). El pedido viaja en p_sale.restaurant_order_id.
        restaurant_item_id: item.restaurantItemId ?? null,
        // Cargo de una estadía del hotel: la base comprueba que sean las líneas que se
        // abrieron para cobrar (hotel_vincular_venta). La estadía viaja en p_sale.hotel_stay_id.
        hotel_charge_id: item.hotelChargeId ?? null,
      })),
    });
    if (error) throw error;
    // Venta originada en una cotización: marcarla como convertida.
    if (saleData.quoteId) {
      await supabase.from('quotes').update({ status: 'converted' }).eq('id', saleData.quoteId);
    }
    // Canjea el cupón (valida en el servidor que siga activo y no vencido).
    // La venta ya quedó registrada; si el canje falla (p. ej. carrera rara con
    // otra venta) no se revierte la venta, solo queda sin marcar el cupón.
    if (saleData.couponId && sale) {
      const { error: couponError } = await supabase.rpc('redeem_coupon', {
        p_coupon_id: saleData.couponId,
        p_sale_id: sale.id,
      });
      if (couponError) console.error('No se pudo canjear el cupón:', couponError.message);
    }
    // Con e-CF el trigger ya dejó el documento en la bandeja; aquí se le pide al
    // servidor que lo firme y lo mande para que el ticket salga con el QR.
    // emitirEcf no lanza y se rinde a los 10 s: si devuelve null la venta sigue
    // y el ticket dice "en proceso" (el servidor lo reintenta solo).
    let ecf: EcfDocumento | undefined;
    // El comprobante de compras de lo recibido va aparte y sin esperarlo: no sale en este ticket.
    if (saleData.tradeInDrafts?.length) void emitirCompraDeVenta(sale.id);
    if (esEcf(sale.ncf)) ecf = (await emitirEcf({ saleId: sale.id })) ?? undefined;
    await load();
    // Venta tal como quedó en la base (id y NCF reales) para el recibo.
    return {
      ...saleData,
      id: sale.id,
      ncf: sale.ncf ?? undefined,
      createdAt: new Date(sale.created_at),
      ecf,
    };
  };

  // Toda la contabilidad del abono (cuotas, mora, amount_paid, credit_balance)
  // ocurre en una sola transacción dentro de la base.
  const paySale = async (saleId: string, amount: number, method: PaymentMethod, branchName: string, notes?: string, reference?: string): Promise<PaymentResult> => {
    const branchUuid = await resolveBranchId(branchName);
    // Una deuda vieja puede no estar en `sales` (solo trae las 1,000 más recientes).
    const customerId = (financingSales.find((s) => s.id === saleId) ?? sales.find((s) => s.id === saleId))?.customerId;
    const { data, error } = await supabase.rpc('register_sale_payment', {
      p_sale_id: saleId,
      p_amount: amount,
      p_method: method,
      p_branch_id: branchUuid,
      p_notes: notes ?? null,
      p_reference: reference ?? null,
    });
    if (error) throw error;
    await load();
    const result = rowToPaymentResult(data);
    // Recibo por correo, best-effort (no bloquea ni revierte el abono si falla).
    if (customerId) {
      supabase.functions.invoke('send-payment-receipt', {
        body: {
          customerId, amount, lateFeePaid: result.lateFeePaid,
          remainingBalance: result.remainingBalance, kind: 'credit',
        },
      }).catch(() => {});
    }
    return result;
  };

  const payCustomerDebt = async (customerId: string, amount: number, method: PaymentMethod, branchName: string, notes?: string, reference?: string): Promise<PaymentResult> => {
    const branchUuid = await resolveBranchId(branchName);
    const { data, error } = await supabase.rpc('register_customer_payment', {
      p_customer_id: customerId,
      p_amount: amount,
      p_method: method,
      p_branch_id: branchUuid,
      p_notes: notes ?? null,
      p_reference: reference ?? null,
    });
    if (error) throw error;
    await load();
    const result = rowToPaymentResult(data);
    supabase.functions.invoke('send-payment-receipt', {
      body: {
        customerId, amount, lateFeePaid: result.lateFeePaid,
        remainingBalance: result.remainingBalance, kind: 'credit',
      },
    }).catch(() => {});
    return result;
  };

  // El abono no se borra: la RPC lo marca anulado y devuelve capital y mora a
  // las cuotas exactas que los recibieron (guardadas en credit_payments.allocation).
  const voidPayment = async (paymentId: string, reason: string): Promise<VoidPaymentResult> => {
    const { data, error } = await supabase.rpc('void_credit_payment', {
      p_payment_id: paymentId,
      p_reason: reason,
    });
    if (error) throw error;
    await load();
    return {
      paymentId: data.payment_id,
      amount: Number(data.amount),
      cashReturned: !!data.cash_returned,
      customerBalance: data.customer_balance != null ? Number(data.customer_balance) : null,
    };
  };

  // La anulación completa (NCF B04, inventario, caja, cancelled_at) ocurre en
  // una sola transacción dentro de la base; aquí solo se refresca el estado.
  const annulSale = async (saleId: string, reason?: string, refundMethod?: RefundMethod): Promise<AnnulSaleResult> => {
    const { data, error } = await supabase.rpc('annul_sale', {
      p_sale_id: saleId,
      p_reason: reason ?? null,
      p_refund_method: refundMethod ?? null,
    });
    if (error) throw error;
    // La nota de crédito de una venta e-CF es un E34 y se firma y se envía igual
    // que la venta. Si no alcanza a emitirse, la anulación ya está hecha: el
    // servidor reintenta el documento.
    let ecf: EcfDocumento | undefined;
    if (tipoDeEncf(data.ncf) === 34) ecf = (await emitirEcf({ creditNoteId: data.credit_note_id })) ?? undefined;
    await load();
    return {
      creditNoteId: data.credit_note_id,
      ncf: data.ncf ?? undefined,
      ncfModified: data.ncf_modified ?? undefined,
      total: Number(data.total ?? 0),
      refundMethod: data.refund_method,
      paymentsVoided: Number(data.payments_voided ?? 0),
      tradeInReturned: Number(data.trade_in_returned ?? 0),
      moneyReturned: Number(data.money_returned ?? 0),
      ecf,
    };
  };

  // La devolución (nota parcial, inventario, caja) ocurre en una transacción de
  // la base. Si la venta lleva e-CF, la nota es un E34 y se firma igual que en
  // la anulación; si no alcanza a salir, la devolución ya está hecha.
  const devolverArticulos = async (saleId: string, lineas: LineaDevolucion[], refundMethod: RefundMethod, motivo: string): Promise<DevolverArticulosResult> => {
    const { data, error } = await supabase.rpc('devolver_articulos', {
      p_sale_id: saleId,
      p_lineas: lineasARpc(lineas),
      p_refund_method: refundMethod,
      p_motivo: motivo,
    });
    if (error) throw error;
    let ecf: EcfDocumento | undefined;
    if (tipoDeEncf(data.ncf) === 34) ecf = (await emitirEcf({ creditNoteId: data.credit_note_id })) ?? undefined;
    await load();
    return {
      creditNoteId: data.credit_note_id,
      ncf: data.ncf ?? undefined,
      total: Number(data.total ?? 0),
      ecf,
    };
  };

  // Para mostrar cuánto se devuelve antes de confirmar: no escribe nada.
  const vistaPreviaDevolucion = async (saleId: string, lineas: LineaDevolucion[]): Promise<VistaPreviaDevolucion> => {
    const { data, error } = await supabase.rpc('devolucion_vista_previa', {
      p_sale_id: saleId,
      p_lineas: lineasARpc(lineas),
    });
    if (error) throw error;
    return {
      total: Number(data.total ?? 0),
      itbisAmount: Number(data.itbis_amount ?? 0),
      propinaLegal: Number(data.propina_legal ?? 0),
      ventaEnCero: !!data.venta_en_cero,
    };
  };

  // Repreciar un plan toca la venta, sus cuotas, la bitácora y el balance del
  // cliente: todo en la misma transacción de la base. Aquí solo se recarga, y
  // todo, porque el financiamiento puede ser de otra sucursal del pool.
  const amendFinancing = async (input: AmendFinancingInput): Promise<AmendFinancingResult> => {
    const { data, error } = await supabase.rpc('amend_sale_financing', {
      p_sale_id: input.saleId,
      p_interest_rate: input.interestRate,
      p_installments: input.installments,
      p_frequency: input.frequency,
      p_interest_mode: input.interestMode,
      p_reason: input.reason,
    });
    if (error) throw error;
    await reloadAll();
    return {
      saleId: data.sale_id,
      before: data.before,
      after: data.after,
      interestBefore: Number(data.interest_before ?? 0),
      interestAfter: Number(data.interest_after ?? 0),
      customerBalance: data.customer_balance != null ? Number(data.customer_balance) : null,
    };
  };

  // La base valida (pagadas, orden, no antes de la venta) y deja el rastro en
  // financing_schedule_changes. Se recarga todo porque el financiamiento puede
  // ser de otra sucursal del pool.
  const rescheduleInstallments = async (
    saleId: string, installmentNumber: number, newDate: string, shiftFollowing: boolean, reason?: string,
  ): Promise<number> => {
    const { data, error } = await supabase.rpc('reschedule_financing_installments', {
      p_sale_id: saleId,
      p_installment_number: installmentNumber,
      p_new_date: newDate,
      p_shift_following: shiftFollowing,
      p_reason: reason?.trim() || null,
    });
    if (error) throw error;
    await reloadAll();
    return Array.isArray(data?.changes) ? data.changes.length : 0;
  };

  // La base cierra el plan viejo, arma el nuevo, recalcula el balance y deja
  // el rastro, todo en una transacción. Aquí solo se recarga.
  const refinanceFinancing = async (input: RefinanceFinancingInput): Promise<RefinanceFinancingResult> => {
    const { data, error } = await supabase.rpc('refinance_financing', {
      p_sale_id: input.saleId,
      p_base_mode: input.baseMode,
      p_late_fee_action: input.lateFeeAction,
      p_interest_rate: input.interestRate,
      p_installments: input.installments,
      p_frequency: input.frequency,
      p_interest_mode: input.interestMode,
      p_first_due: input.firstDueDate || null,
      p_reason: input.reason,
      p_expected_balance: input.expectedBalance,
      p_expected_late_fee: input.expectedLateFee,
    });
    if (error) throw error;
    await reloadAll();
    return {
      saleId: data.sale_id,
      refinancingId: data.refinancing_id,
      newPrincipal: Number(data.new_principal),
      interest: Number(data.interest),
      totalWithInterest: Number(data.total_with_interest),
      installmentAmount: Number(data.installment_amount),
      firstInstallment: Number(data.first_installment),
      customerBalance: data.customer_balance != null ? Number(data.customer_balance) : null,
    };
  };

  return (
    <SalesContext.Provider value={{ sales, financingSales, addSale, paySale, payCustomerDebt, voidPayment, annulSale, devolverArticulos, vistaPreviaDevolucion, amendFinancing, rescheduleInstallments, refinanceFinancing, reload: reloadAll, loading }}>
      {children}
    </SalesContext.Provider>
  );
}

export const useSales = (): SalesContextType => {
  const context = useContext(SalesContext);
  if (context === undefined) throw new Error('useSales must be used within a SalesProvider');
  return context;
};
