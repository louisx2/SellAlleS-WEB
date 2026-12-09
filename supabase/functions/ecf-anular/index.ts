// ecf-anular: anula ante la DGII el número de una nota de crédito (E34) que nunca
// va a salir, porque la DGII rechazó la factura que anulaba. Lo pide el
// administrador desde el detalle de la venta.
//
// Cuerpo: { creditNoteId }. Solo con la sesión de un usuario (no la service role).
//
// Qué hace:
//   1. Con la sesión del usuario llama a `ecf_preparar_anulacion_nota`: la base
//      comprueba que es administrador de la empresa de la nota, que la DGII
//      rechazó la factura, que la nota nunca se envió y que no hay otra anulación
//      en curso, y marca la petición.
//   2. `anularNumeroNota` (módulo puro, con pruebas) pide la anulación al
//      proveedor de firmas, revisando antes su historial si un pedido anterior
//      quedó sin resultado, y guarda lo que contestó la DGII.
// Responde { ok, resultado, estado, encf, mensaje }; si la base no deja, { ok:
// false, error } con el motivo.
//
// Las credenciales del proveedor nunca salen de aquí: se leen con la service role
// (ecf_leer_credenciales), se usan en memoria y no se devuelven ni se registran.

import { createClient } from 'jsr:@supabase/supabase-js@2';
import { anularNumeroNota } from '../_shared/ecf/anular.ts';
import type { PedidoAnulacion } from '../_shared/ecf/anular.ts';

// x-impersonate-company: el cliente la manda mientras el super admin está dentro
// de una empresa (lib/supabase/client.ts). Sin ella en la lista, el navegador
// bloquea el POST en el preflight; y hay que pasarla a la base para que
// current_company_id() sea la empresa en la que está.
const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-impersonate-company',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

function json(status: number, obj: unknown) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { ...cors, 'Content-Type': 'application/json' },
  });
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ERROR_INTERNO = 'No se pudo completar la anulación. Intenta de nuevo en unos minutos.';
const mensajeDe = (e: unknown) => (e instanceof Error ? e.message : String(e));

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  if (req.method !== 'POST') return json(405, { ok: false, error: 'Método no permitido.' });

  try {
    const token = (req.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, '');
    if (!token) return json(401, { ok: false, error: 'No autorizado.' });

    const url = Deno.env.get('SUPABASE_URL')!;
    const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
    const anonKey = Deno.env.get('SUPABASE_ANON_KEY')!;
    if (token === serviceKey) return json(403, { ok: false, error: 'La anulación la pide una persona, no el sistema.' });

    const admin = createClient(url, serviceKey, { auth: { persistSession: false } });
    const { data: quien, error: quienErr } = await admin.auth.getUser(token);
    if (quienErr || !quien?.user) return json(401, { ok: false, error: 'Sesión inválida.' });

    const body = await req.json().catch(() => null);
    const creditNoteId = typeof body?.creditNoteId === 'string' ? body.creditNoteId : '';
    if (!UUID.test(creditNoteId)) return json(400, { ok: false, error: 'Nota de crédito inválida.' });

    // La base decide con la sesión del usuario (y la empresa en la que está).
    const encabezados: Record<string, string> = { Authorization: `Bearer ${token}` };
    const impersonada = req.headers.get('x-impersonate-company');
    if (impersonada) encabezados['x-impersonate-company'] = impersonada;
    const usuario = createClient(url, anonKey, {
      global: { headers: encabezados },
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const { data: pedido, error: pedidoErr } = await usuario.rpc('ecf_preparar_anulacion_nota', {
      p_credit_note_id: creditNoteId,
    });
    if (pedidoErr) {
      // Los motivos de la base (no es administrador, la factura no está
      // rechazada, ya se envió, ya está anulado…) están escritos para el cliente.
      return json(400, { ok: false, error: pedidoErr.message });
    }

    const r = await anularNumeroNota(admin, pedido as PedidoAnulacion, {
      fetch,
      ahora: () => new Date(),
      registrar: (texto) => console.error(texto),
    });
    return json(200, r);
  } catch (e) {
    // Lo único que llega aquí es un fallo de la base (los del proveedor ya
    // vienen como resultado). No lleva secretos: anular.ts los quita.
    console.error('ecf-anular:', mensajeDe(e));
    return json(500, { ok: false, error: ERROR_INTERNO });
  }
});
