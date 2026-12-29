// purge_users: borra de auth.users las cuentas que quedaron sin perfil al eliminar una
// empresa (delete_company_cascade), para que su correo se pueda volver a registrar. Es
// irreversible: si no se puede comprobar que la cuenta no tiene perfil, no se borra.
//
// Quien está en otra empresa conserva el perfil porque lo cuida delete_company_cascade
// (20261231100000): aquí ya no queda rastro de a qué empresas pertenecía.

import type { Llamante } from './permisos.ts';

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export interface ResultadoPurga {
  borradas: string[];
  /** Tienen perfil: son de alguien vivo y no se tocan. */
  conservadas: string[];
  fallidas: { id: string; error: string }[];
}

export interface BaseDeCuentas {
  /** Lanza si no lo puede comprobar. */
  tienePerfil(id: string): Promise<boolean>;
  /** Lanza si no la puede borrar. */
  borrar(id: string): Promise<void>;
}

export function porQueNoPurgar(quien: Llamante): string | null {
  return quien.esSuper ? null : 'Solo un super administrador puede borrar las cuentas de una empresa eliminada.';
}

/** Los ids sin repetir, o null si la lista viene vacía o trae algo que no es un id. */
export function idsDeCuentas(userIds: unknown): string[] | null {
  if (!Array.isArray(userIds) || userIds.length === 0) return null;
  if (!userIds.every((id) => typeof id === 'string' && UUID.test(id))) return null;
  return [...new Set<string>(userIds)];
}

export async function purgarCuentas(ids: string[], bd: BaseDeCuentas): Promise<ResultadoPurga> {
  const r: ResultadoPurga = { borradas: [], conservadas: [], fallidas: [] };
  for (const id of ids) {
    try {
      if (await bd.tienePerfil(id)) {
        r.conservadas.push(id);
      } else {
        await bd.borrar(id);
        r.borradas.push(id);
      }
    } catch (e) {
      r.fallidas.push({ id, error: e instanceof Error ? e.message : String(e) });
    }
  }
  return r;
}
