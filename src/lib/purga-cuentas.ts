// Qué decirle al super admin cuando, al eliminar una empresa, purge_users
// (admin-user-actions) no borra todas las cuentas de acceso. Sin imports de valor: la
// prueba scripts/tests/usuarios-purgar.test.mjs con `node --test`.

/** Texto del aviso, o null si se borraron las `pedidas`. Recibe lo que devuelve functions.invoke. */
export async function avisoDePurga(pedidas: number, data: unknown, error: unknown): Promise<string | null> {
  const r = (data ?? {}) as { borradas?: unknown[]; fallidas?: { error?: string }[] };
  const quedan = pedidas - (r.borradas?.length ?? 0);
  if (!error && quedan <= 0) return null;

  const motivos = new Set((r.fallidas ?? []).map((f) => f.error).filter(Boolean));
  if (error) motivos.add(await motivoDelError(error));
  return `No se borraron ${quedan} de ${pedidas} cuentas de acceso; esos correos no se pueden volver a registrar. ${[...motivos].join(' ')}`.trim();
}

// Con un status de error (400, 403, 500…) supabase-js entrega el cuerpo en `error.context`.
async function motivoDelError(error: unknown): Promise<string> {
  const { context, message } = error as { context?: unknown; message?: string };
  const cuerpo = context instanceof Response ? await context.json().catch(() => null) : null;
  return typeof cuerpo?.error === 'string' ? cuerpo.error : message ?? '';
}
