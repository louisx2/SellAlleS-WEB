'use client';

import { useCallback, useEffect, useState } from 'react';
import { useAuth } from '@/context/auth-provider';
import { useCompanyProfile } from '@/context/company-profile-provider';
import { useModules } from '@/context/modules-provider';
import { exigir, useLectura } from '@/hooks/use-lectura';
import { situacionDeDgii, type ReglaItbis, type SituacionDgii } from '@/lib/comprobante-compra';
import { consultarRncDgii } from '@/lib/dgii-client';
import { supabase } from '@/lib/supabase/client';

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
