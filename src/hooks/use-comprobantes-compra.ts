'use client';

import { useCallback, useEffect, useState } from 'react';
import { useAuth } from '@/context/auth-provider';
import { useCompanyProfile } from '@/context/company-profile-provider';
import { useModules } from '@/context/modules-provider';
import { exigir, useLectura } from '@/hooks/use-lectura';
import {
  juntarNotas, situacionDeDgii,
  type AccionCompra, type ComprobanteCompra, type ReglaItbis, type SituacionDgii,
} from '@/lib/comprobante-compra';
import { ECF_EMBED } from '@/context/sales-provider';
import { ECF_ESTADOS_CON_PROBLEMA } from '@/lib/ecf';
import { emitirEcf } from '@/lib/ecf-client';
import { rowToComprobanteCompra } from '@/lib/supabase/mappers';
import { consultarRncDgii } from '@/lib/dgii-client';
import { supabase } from '@/lib/supabase/client';
import { fetchAllByIds, fetchAllRows } from '@/lib/supabase/paginate';

export type CambioDeRegla = { regla: ReglaItbis; quien?: string; cuando: Date };

/**
 * Qué hace la empresa con el ITBIS de los artículos que recibe, y quién lo cambió. Solo se
 * lee donde aplica: empresa formalizada y con el módulo encendido. Sin cambios guardados es
 * `empresa`, igual que en la base (`compra_regla`). `activo: false` no lee nada; al volver a
 * activarse lee de nuevo.
 */
export function useReglaDeCompra(activo = true) {
  const { appUser } = useAuth();
  const { profile } = useCompanyProfile();
  const { isModuleEnabled } = useModules();
  const companyId = appUser?.impersonatedCompanyId || appUser?.companyId;
  const aplica = profile.isFormalized && isModuleEnabled('trade-in');

  const { datos, error, loading, reload } = useLectura<CambioDeRegla[]>(activo && aplica && companyId ? companyId : '', async () =>
    (exigir(await supabase.from('purchase_tax_rules').select('rule, created_by_name, created_at')
      .eq('company_id', companyId!).order('created_at', { ascending: false }).limit(20)) ?? [])
      .map((r) => ({ regla: r.rule as ReglaItbis, quien: r.created_by_name ?? undefined, cuando: new Date(r.created_at) })));

  const guardar = async (regla: ReglaItbis, confirmado: boolean) => {
    exigir(await supabase.rpc('compra_guardar_regla', { p_regla: regla, p_confirmado: confirmado }));
    await reload();
  };

  return {
    aplica, regla: datos?.[0]?.regla ?? 'empresa', historial: datos ?? [], error, loading, reload, guardar,
    /** Falló y no hay nada leído: `regla` es una suposición y no se puede cobrar con ella. */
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
  supabase.from('purchase_receipts').select(`*, ecf_documentos!ecf_documentos_purchase_receipt_id_fkey(${ECF_EMBED}, ultimo_error)`);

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

export type CompraPorResolver = { id: string; sucursalId: string; operadoEl: string; pendiente: boolean };

/** Lo que alguien tiene que resolver en la empresa: pendientes, y emitidos que la DGII devolvió o que
 *  no salieron. `id` es siempre el del comprobante, aunque lo que falte sea su nota. */
export async function comprasPorResolver(companyId: string): Promise<CompraPorResolver[]> {
  const COLUMNAS = 'id, modifies_id, branch_id, operated_on';
  const [pendientes, problemas] = await Promise.all([
    supabase.from('purchase_receipts').select(COLUMNAS)
      .eq('company_id', companyId).eq('status', 'pendiente').neq('motivo', 'espera_original'),
    supabase.from('ecf_documentos').select(`purchase_receipts!ecf_documentos_purchase_receipt_id_fkey!inner(${COLUMNAS})`)
      .eq('company_id', companyId).is('reemplazado_por', null).in('estado', ECF_ESTADOS_CON_PROBLEMA)
      .eq('purchase_receipts.status', 'emitido'),
  ]);
  const una = (pendiente: boolean) => (r: any): CompraPorResolver =>
    ({ id: r.modifies_id ?? r.id, sucursalId: r.branch_id, operadoEl: r.operated_on, pendiente });
  return [
    ...(exigir(pendientes) ?? []).map(una(true)),
    ...(exigir(problemas) ?? []).map((d: any) => d.purchase_receipts).map(una(false)),
  ];
}
