// Quién puede qué en admin-user-actions. Puro, para poder probarlo: la función escribe
// con la service role, que se salta el RLS, así que esto es lo único que la limita.
//
// El rol sale de profile_companies, la fuente de verdad, y no de profiles.role: una
// cuenta recién registrada sin empresa nace con profiles.role = 'admin'.

export interface Perfil {
  company_id: string | null;
  is_super_admin: boolean | null;
  profile_companies?: { company_id: string; role: string }[] | null;
  profile_roles?: { roles: { company_id: string; key: string | null; name: string | null } | null }[] | null;
}

export interface Llamante {
  esSuper: boolean;
  esAdmin: boolean;
  /** Administrador, Gerente o super admin: los demás no usan esta función. */
  puedeEntrar: boolean;
  companyId: string | null;
  /** Empresas donde es administrador, no solo la activa. */
  administra: string[];
}

export const CAMPOS_PERFIL =
  'company_id, is_super_admin, profile_companies(company_id, role), profile_roles(roles(company_id, key, name))';

function empresasQueAdministra(perfil: Perfil): string[] {
  return (perfil.profile_companies ?? []).filter((m) => m.role === 'admin').map((m) => m.company_id);
}

export function llamanteDesde(perfil: Perfil): Llamante {
  const companyId = perfil.company_id;
  const administra = empresasQueAdministra(perfil);
  const esSuper = !!perfil.is_super_admin;
  const esAdmin = !!companyId && administra.includes(companyId);
  const esGerente = !!companyId && (perfil.profile_roles ?? []).some(({ roles: r }) => {
    const nombre = r?.name?.toLowerCase() ?? '';
    return r?.company_id === companyId
      && (r.key === 'manager' || nombre.includes('gerente') || nombre.includes('manager'));
  });
  return { esSuper, esAdmin, puedeEntrar: esSuper || esAdmin || esGerente, companyId, administra };
}

/** Motivo por el que no puede cambiarle la clave ni eliminar a `objetivo`; null si puede. */
export function porQueNoTocar(quien: Llamante, objetivo: Perfil | null): string | null {
  if (quien.esSuper) return null;
  if (!objetivo || !quien.companyId || objetivo.company_id !== quien.companyId) {
    return 'No tienes permiso para gestionar usuarios de otras empresas.';
  }
  if (objetivo.is_super_admin) return 'Ese usuario es de la plataforma y no se gestiona desde aquí.';

  const administra = empresasQueAdministra(objetivo);
  if (administra.includes(quien.companyId) && !quien.esAdmin) {
    return 'Solo un administrador de la empresa puede gestionar a otro administrador.';
  }
  // La cuenta es una sola: cambiarle la clave aquí daría entrada a la otra empresa.
  if (administra.some((empresa) => !quien.administra.includes(empresa))) {
    return 'Ese usuario administra también otra empresa y no se puede gestionar desde aquí.';
  }
  return null;
}

/** Motivo por el que no puede crear a esa persona; null si puede. `roles`: los que se le darían. */
export function porQueNoCrear(
  quien: Llamante,
  nuevo: { companyId: string; role: string; roles: { key: string | null }[] },
): string | null {
  if (quien.esSuper) return null;
  if (!quien.companyId || nuevo.companyId !== quien.companyId) {
    return 'No tienes permiso para crear usuarios en otra empresa.';
  }
  if (!quien.esAdmin && (!['cashier', 'manager'].includes(nuevo.role) || nuevo.roles.some((r) => r.key === 'admin'))) {
    return 'Solo un administrador de la empresa puede dar el rol Administrador.';
  }
  return null;
}
