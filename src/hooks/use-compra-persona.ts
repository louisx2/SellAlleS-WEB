'use client';

import { useCallback } from 'react';
import { useCompanyProfile } from '@/context/company-profile-provider';
import { useAuth } from '@/context/auth-provider';
import { useReglaDeCompra, useSituacionDgii } from '@/hooks/use-comprobantes-compra';
import { exigir, useLectura } from '@/hooks/use-lectura';
import { useNcfAvailability } from '@/hooks/use-ncf-availability';
import {
  avisoDeOtroMes, avisoDePersona, calcularPago, conceptoDe, loQueFalta, reglaQueAplica,
  type Concepto,
} from '@/lib/comprobante-compra';
import { documentoDeEntrega } from '@/lib/rnc';
import { hoyLocal } from '@/lib/subscription-status';
import { supabase } from '@/lib/supabase/client';

/**
 * Todo lo que un formulario necesita para registrar lo que se le paga a una persona sin RNC: qué
 * dice la DGII de su cédula, cuánto se le retiene y si se puede guardar. `montos`: uno por línea
 * del comprobante. Con `activo: false` no lee ni consulta nada.
 */
export function useCompraAPersona({ activo, documento, fecha, montos, concepto, exento, asumido }: {
  activo: boolean;
  /** AAAA-MM-DD, la del pago. */
  fecha: string;
  documento: string;
  montos: number[];
  /** undefined: todavía no lo eligió. */
  concepto: Concepto | undefined;
  exento: boolean;
  asumido: boolean;
}) {
  const { profile } = useCompanyProfile();
  const { appUser } = useAuth();
  const companyId = appUser?.impersonatedCompanyId || appUser?.companyId;
  const cedula = documentoDeEntrega(documento);
  const { regla: reglaDeLaEmpresa, retieneIsr, loading, sinLeer, reload } = useReglaDeCompra(activo);
  const { situacion, consultar } = useSituacionDgii(cedula, activo);
  const { hayCompras } = useNcfAvailability(activo && profile.ecfActiva, profile.ecfActiva);

  const regla = reglaQueAplica(reglaDeLaEmpresa, situacion);
  const tasa = retieneIsr && concepto ? conceptoDe(concepto).tasa : 0;
  // Sin saber los ajustes o qué dice la DGII, cualquier cuenta sería una suposición.
  const hayMonto = montos.length > 0 && montos.every((m) => m > 0);
  const pago = activo && concepto && regla && !loading && !sinLeer && hayMonto
    ? calcularPago(montos, { regla, exento, tasa, asumido })
    : null;

  // A quien ya se le hizo un comprobante no hay que escribirle el nombre otra vez.
  const { datos: nombreConocido } = useLectura<string | null>(activo && cedula && companyId ? `${companyId}|${cedula}` : '', async () =>
    (exigir(await supabase.from('purchase_receipts').select('customer_name')
      .eq('company_id', companyId!).eq('document', cedula!).order('created_at', { ascending: false }).limit(1)) ?? [])[0]?.customer_name ?? null);

  /** Al fallar el guardado porque algo cambió con el formulario abierto. */
  const refrescar = useCallback(() => { void reload(); consultar(); }, [reload, consultar]);

  return {
    cedula, situacion, consultar, refrescar, pago, tasa, retieneIsr,
    aviso: avisoDePersona(situacion, { ecfActiva: profile.ecfActiva, hayNumeros: hayCompras }),
    /** Se le quita algo de lo acordado: tiene sentido preguntar si ya se le pagó completo. */
    seLeDescuenta: tasa > 0 || (regla === 'descuento' && !exento),
    cargando: loading,
    /** No se pudieron leer los ajustes: no se puede guardar. */
    sinLeer,
    nombreConocido: nombreConocido ?? undefined,
    listo: !!pago && !!cedula && !!fecha,
    /** Por qué no está listo. Se dice junto al botón. */
    falta: activo ? loQueFalta({ cedula, concepto, fecha, hayMonto, situacion }) : null,
    otroMes: activo && fecha ? avisoDeOtroMes(fecha, hoyLocal()) : null,
  };
}

export type CompraAPersona = ReturnType<typeof useCompraAPersona>;
