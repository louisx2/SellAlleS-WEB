'use client';

import { useCallback, useEffect, useState } from 'react';
import { useAuth } from '@/context/auth-provider';
import { useCompanyProfile } from '@/context/company-profile-provider';
import { exigir, useLectura } from '@/hooks/use-lectura';
import {
  juntarNotas, retieneIsrDeFabrica, situacionDeDgii,
  type AccionCompra, type ComprobanteCompra, type OrigenCompra, type ReglaIsr, type ReglaItbis, type SituacionDgii,
} from '@/lib/comprobante-compra';
import { COMPRA_SELECT } from '@/context/sales-provider';
import { ECF_ESTADOS_CON_PROBLEMA } from '@/lib/ecf';
import { emitirEcf } from '@/lib/ecf-client';
import { origenDeCompra, rowToComprobanteCompra } from '@/lib/supabase/mappers';
import { consultarRncDgii } from '@/lib/dgii-client';
import { supabase } from '@/lib/supabase/client';
import { fetchAllByIds, fetchAllRows } from '@/lib/supabase/paginate';

/** Un cambio de uno de los dos ajustes. */
/** Un cambio de uno de los tres ajustes. */
export type CambioDeRegla = { regla?: ReglaItbis; retieneIsr?: boolean; isrRecibido?: ReglaIsr; quien?: string; cuando: Date };

/**
 * Qué hace la empresa con el ITBIS de lo que le compra a una persona sin RNC, si retiene ISR, de
 * dónde sale el de los vehículos que recibe, y quién lo cambió. Solo se lee donde aplica: empresa
 * formalizada. Sin cambios guardados todo lo pone la empresa, y retener ISR depende del RNC, igual
 * que en la base (`compra_regla`, `compra_retiene_isr`, `compra_isr_recibido`).
 * `activo: false` no lee nada; al volver a activarse lee de nuevo.
 */
export function useReglaDeCompra(activo = true) {
  const { appUser } = useAuth();
  const { profile } = useCompanyProfile();
  const companyId = appUser?.impersonatedCompanyId || appUser?.companyId;
  const aplica = profile.isFormalized;

  const { datos, error, loading, reload } = useLectura<CambioDeRegla[]>(activo && aplica && companyId ? companyId : '', async () => {
    // Cada ajuste por su lado: muchos cambios de uno no pueden tapar el último del otro.
    const cambiosDe = async (columna: 'rule' | 'retiene_isr' | 'isr_recibido') =>
      exigir(await supabase.from('purchase_tax_rules').select('rule, retiene_isr, isr_recibido, created_by_name, created_at')
        .eq('company_id', companyId!).not(columna, 'is', null).order('created_at', { ascending: false }).limit(10)) ?? [];
    return (await Promise.all([cambiosDe('rule'), cambiosDe('retiene_isr'), cambiosDe('isr_recibido')])).flat()
      .map((r) => ({
        regla: (r.rule as ReglaItbis | null) ?? undefined, retieneIsr: r.retiene_isr ?? undefined,
        isrRecibido: (r.isr_recibido as ReglaIsr | null) ?? undefined,
        quien: r.created_by_name ?? undefined, cuando: new Date(r.created_at),
      }))
      .sort((a, b) => b.cuando.getTime() - a.cuando.getTime());
  });

  const guardar = async (regla: ReglaItbis, confirmado: boolean) => {
    exigir(await supabase.rpc('compra_guardar_regla', { p_regla: regla, p_confirmado: confirmado }));
    await reload();
  };
  const guardarIsr = async (retiene: boolean) => {
    exigir(await supabase.rpc('compra_guardar_isr', { p_retiene: retiene }));
    await reload();
  };

  const guardarIsrRecibido = async (quien: ReglaIsr, confirmado: boolean) => {
    exigir(await supabase.rpc('compra_guardar_isr_recibido', { p_quien: quien, p_confirmado: confirmado }));
    await reload();
  };

  return {
    aplica,
    regla: datos?.find((d) => d.regla)?.regla ?? 'empresa',
    retieneIsr: datos?.find((d) => d.retieneIsr !== undefined)?.retieneIsr ?? retieneIsrDeFabrica(profile.rnc),
    isrRecibido: datos?.find((d) => d.isrRecibido)?.isrRecibido ?? 'empresa',
    historial: datos ?? [], error, loading, reload, guardar, guardarIsr, guardarIsrRecibido,
    /** Falló y no hay nada leído: los ajustes son una suposición y no se puede cobrar ni guardar con ellos. */
    sinLeer: !!error && !datos,
  };
}

/** Lo que se sigue esperando a la DGII cuando ya se le dijo al cajero que no respondió. */
const ESPERA_LARGA_MS = 60_000;

/**
 * Qué dice la DGII de quien entrega el artículo (`documento` ya validado, en dígitos). Un RNC
 * no se consulta: es de un contribuyente. Si la respuesta llega tarde, también cuenta: la
 * base ya la tiene y va a calcular con ella.
 */
export function useSituacionDgii(documento: string | null, activo: boolean): { situacion: SituacionDgii; consultar: () => void } {
  const [respuesta, setRespuesta] = useState<{ documento: string; situacion: SituacionDgii } | null>(null);
  const [intento, setIntento] = useState(0);
  const cedula = activo && documento?.length === 11 ? documento : null;

  useEffect(() => {
    if (!cedula) return;
    let vigente = true;
    setRespuesta(null);
    const consulta = consultarRncDgii(cedula);
    const poner = (situacion: SituacionDgii) => { if (vigente) setRespuesta({ documento: cedula, situacion }); };
    void situacionDeDgii(consulta).then(async (pronto) => {
      poner(pronto);
      if (pronto !== 'sin_respuesta') return;
      const tarde = await situacionDeDgii(consulta, ESPERA_LARGA_MS);
      if (tarde !== 'sin_respuesta') poner(tarde);
    });
    return () => { vigente = false; };
  }, [cedula, intento]);

  const consultar = useCallback(() => setIntento((n) => n + 1), []);
  const situacion: SituacionDgii = !activo || !documento ? 'no_aplica'
    : !cedula ? 'contribuyente'
    : respuesta?.documento === cedula ? respuesta.situacion : 'consultando';
  return { situacion, consultar };
}

/** Los comprobantes de una venta, o los de estos ids, cada uno con su nota. */
export async function leerCompras(de: { saleId: string } | { ids: string[] }): Promise<ComprobanteCompra[]> {
  const filas = 'saleId' in de
    ? exigir(await consultaDeCompras().eq('sale_id', de.saleId).order('created_at')) ?? []
    : (await Promise.all(['id', 'modifies_id'].map((columna) => fetchAllByIds(de.ids, (lote, desde, hasta) =>
      consultaDeCompras().in(columna, lote).order('created_at').order('id').range(desde, hasta))))).flat();
  return juntarNotas(filas.map(rowToComprobanteCompra));
}

const consultaDeCompras = () =>
  supabase.from('purchase_receipts').select(COMPRA_SELECT);

/** Los comprobantes de compra emitidos en un mes (AAAA-MM) en la sucursal activa, para el 606 y el IT-1.
 *  Una nota de ese mes trae el comprobante que modifica, aunque sea de otro. */
export function useComprasDelMes(periodo: string) {
  const { appUser } = useAuth();
  const { profile } = useCompanyProfile();
  const branchId = appUser?.activeBranchId;
  const { datos, error, loading } = useLectura<ComprobanteCompra[]>(profile.isFormalized && branchId && periodo ? `${branchId}|${periodo}` : '', async () => {
    const [anio, mes] = periodo.split('-').map(Number);
    const siguiente = `${mes === 12 ? anio + 1 : anio}-${String(mes === 12 ? 1 : mes + 1).padStart(2, '0')}-01`;
    const delMes = (await fetchAllRows((desde, hasta) => consultaDeCompras()
      .eq('branch_id', branchId!).in('status', ['emitido', 'externo']).gte('issued_on', `${periodo}-01`).lt('issued_on', siguiente)
      .order('issued_on').order('id').range(desde, hasta))).map(rowToComprobanteCompra);
    const tengo = new Set(delMes.map((c) => c.id));
    const faltan = [...new Set(delMes.flatMap((c) => (c.modificaA && !tengo.has(c.modificaA) ? [c.modificaA] : [])))];
    const originales = (await fetchAllByIds(faltan, (lote, desde, hasta) =>
      consultaDeCompras().in('id', lote).order('id').range(desde, hasta))).map(rowToComprobanteCompra);
    return juntarNotas([...delMes, ...originales]);
  });
  return { compras: datos ?? SIN_COMPRAS, error, loading };
}
const SIN_COMPRAS: ComprobanteCompra[] = [];

/** El comprobante de lo recibido en una venta (una venta lleva uno). */
export function useCompraDeVenta(saleId: string, activo: boolean) {
  const { datos, error, reload } = useLectura<ComprobanteCompra[]>(activo ? saleId : '', () => leerCompras({ saleId }));
  return { compra: datos?.[0], error, reload };
}

/** Resuelve lo que le falta a un comprobante. Lanza con el motivo, para mostrarlo tal cual. */
export async function ejecutarAccionDeCompra(accion: AccionCompra, c: ComprobanteCompra, dato: { ncf: string; fecha: string }): Promise<void> {
  if (accion === 'anotar') {
    exigir(await supabase.rpc('compra_anotar', { p_id: c.id, p_ncf: dato.ncf, p_fecha: dato.fecha }));
    return;
  }
  if (accion === 'consultar') {
    // La base decide con la última respuesta guardada: primero hay que tener una.
    const situacion = await situacionDeDgii(consultarRncDgii(c.documento), ESPERA_LARGA_MS);
    if (situacion === 'sin_respuesta') throw new Error('La DGII sigue sin responder. Inténtalo más tarde.');
  }
  if (accion === 'consultar' || accion === 'emitir') exigir(await supabase.rpc('compra_resolver', { p_id: c.id }));
  if (accion === 'reemitir') exigir(await supabase.rpc('compra_reemitir', { p_id: c.id }));
  if (accion === 'reintentar') exigir(await supabase.rpc('compra_reintentar', { p_id: c.id }));
  // Sin documento que mandar (siguió pendiente, o no le toca) responde vacío, y si tarda lo reintenta el servidor.
  await emitirEcf({ purchaseReceiptId: c.id });
}

/** Anula el gasto o la factura junto con su comprobante. Si le toca una nota de crédito, la manda el servidor. */
export async function anularCompra(id: string, motivo: string): Promise<void> {
  exigir(await supabase.rpc('compra_anular', { p_id: id, p_motivo: motivo }));
}

/** Anota en la factura la que dio el suplidor, que resultó contribuyente. */
export async function anotarFacturaDeCompra(id: string, f: { ncf: string; total: number; itbis: number }): Promise<void> {
  exigir(await supabase.rpc('compra_anotar_factura', { p_id: id, p_ncf: f.ncf, p_total: f.total, p_itbis: f.itbis }));
}

export type CompraPorResolver = { id: string; origen: OrigenCompra; sucursalId: string; operadoEl: string; pendiente: boolean };

/** Lo que alguien tiene que resolver en la empresa: pendientes, y emitidos que la DGII devolvió o que
 *  no salieron. `id` es siempre el del comprobante, aunque lo que falte sea su nota. */
export async function comprasPorResolver(companyId: string): Promise<CompraPorResolver[]> {
  const COLUMNAS = 'id, modifies_id, branch_id, operated_on, expense_id, supplier_invoice_id';
  const [pendientes, problemas] = await Promise.all([
    supabase.from('purchase_receipts').select(COLUMNAS)
      .eq('company_id', companyId).eq('status', 'pendiente').neq('motivo', 'espera_original'),
    supabase.from('ecf_documentos').select(`purchase_receipts!ecf_documentos_purchase_receipt_id_fkey!inner(${COLUMNAS})`)
      .eq('company_id', companyId).is('reemplazado_por', null).in('estado', ECF_ESTADOS_CON_PROBLEMA)
      .eq('purchase_receipts.status', 'emitido'),
  ]);
  const una = (pendiente: boolean) => (r: any): CompraPorResolver =>
    ({ id: r.modifies_id ?? r.id, origen: origenDeCompra(r), sucursalId: r.branch_id, operadoEl: r.operated_on, pendiente });
  return [
    ...(exigir(pendientes) ?? []).map(una(true)),
    ...(exigir(problemas) ?? []).map((d: any) => d.purchase_receipts).map(una(false)),
  ];
}
