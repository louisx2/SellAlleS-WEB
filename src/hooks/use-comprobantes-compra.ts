'use client';

import { useAuth } from '@/context/auth-provider';
import { useCompanyProfile } from '@/context/company-profile-provider';
import { useModules } from '@/context/modules-provider';
import { exigir, useLectura } from '@/hooks/use-lectura';
import type { ReglaItbis } from '@/lib/comprobante-compra';
import { supabase } from '@/lib/supabase/client';

export type CambioDeRegla = { regla: ReglaItbis; quien?: string; cuando: Date };

/**
 * Qué hace la empresa con el ITBIS de los artículos que recibe, y quién lo cambió. Solo se
 * lee donde aplica: empresa formalizada y con el módulo encendido. Sin cambios guardados es
 * `empresa`, igual que en la base (`compra_regla`).
 */
export function useReglaDeCompra() {
  const { appUser } = useAuth();
  const { profile } = useCompanyProfile();
  const { isModuleEnabled } = useModules();
  const companyId = appUser?.impersonatedCompanyId || appUser?.companyId;
  const aplica = profile.isFormalized && isModuleEnabled('trade-in');

  const { datos, error, loading, reload } = useLectura<CambioDeRegla[]>(aplica && companyId ? companyId : '', async () =>
    (exigir(await supabase.from('purchase_tax_rules').select('rule, created_by_name, created_at')
      .eq('company_id', companyId!).order('created_at', { ascending: false }).limit(20)) ?? [])
      .map((r) => ({ regla: r.rule as ReglaItbis, quien: r.created_by_name ?? undefined, cuando: new Date(r.created_at) })));

  const guardar = async (regla: ReglaItbis, confirmado: boolean) => {
    exigir(await supabase.rpc('compra_guardar_regla', { p_regla: regla, p_confirmado: confirmado }));
    await reload();
  };

  return { aplica, regla: datos?.[0]?.regla ?? 'empresa', historial: datos ?? [], error, loading, reload, guardar };
}
