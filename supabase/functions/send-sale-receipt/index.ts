import { createClient } from 'jsr:@supabase/supabase-js@2';
import { adjuntoDelCorreo, asuntoDelCorreo, documentoValido, NOMBRE_RECEPCION, servicioValido, tituloDelCorreo } from '../_shared/documentos.ts';

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

function json(status: number, obj: unknown) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { ...cors, 'Content-Type': 'application/json' },
  });
}

async function sendEmailWithAttachment(to: string, subject: string, html: string, pdfBase64: string, filename: string) {
  const apiKey = Deno.env.get('RESEND_API_KEY');
  if (!apiKey) throw new Error('Falta la variable de entorno RESEND_API_KEY.');
  // Antes caía a onboarding@resend.dev, un dominio que no es nuestro: Resend lo
  // rechaza siempre. Mejor decir qué falta que fingir que se puede enviar.
  const from = Deno.env.get('RESEND_FROM_EMAIL');
  if (!from) throw new Error('Falta la variable de entorno RESEND_FROM_EMAIL.');

  const resp = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      from,
      to,
      subject,
      html,
      attachments: [
        {
          content: pdfBase64,
          filename: filename,
        },
      ],
    }),
  });

  if (!resp.ok) {
    const errText = (await resp.text().catch(() => '')).slice(0, 300);
    // El tamaño importa: el PDF viaja en base64 dentro del JSON, y un recibo
    // largo puede pasarse del límite de la petición. Sin este dato, un fallo
    // por tamaño se ve igual que uno de credenciales.
    const pesoMb = (pdfBase64.length / 1024 / 1024).toFixed(2);
    throw new Error(`Resend respondió ${resp.status}: ${errText} (adjunto ${pesoMb} MB en base64)`);
  }
}

/** Escapa lo que escribió el usuario (nombres) antes de meterlo en el HTML. */
function esc(texto: string): string {
  return texto.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
}

/** Número de orden como lo ve el cliente: #4B9AEECA, como el de los tickets
 *  (el correlativo le diría cuántas órdenes lleva el negocio). */
const numeroDeOrden = (id: string) => `#${id.slice(0, 8).toUpperCase()}`;

/** Correo con el recibo de recepción de una orden de Servicios. */
async function correoDeRecepcion(
  admin: ReturnType<typeof createClient>,
  perfil: { is_super_admin: boolean | null; company_id: string | null },
  serviceId: string,
  email: string,
  pdfBase64: string,
): Promise<Response> {
  const { data: orden } = await admin
    .from('services')
    .select('id, company_id, branch_id, created_at, status')
    .eq('id', serviceId)
    .maybeSingle();
  if (!orden) return json(404, { error: 'Orden no encontrada.' });
  if (perfil.is_super_admin !== true && perfil.company_id !== orden.company_id) {
    return json(403, { error: 'No tienes permiso para acceder a esta orden.' });
  }
  if (orden.status === 'cancelled') return json(409, { error: 'Esta orden fue cancelada.' });

  const { data: company } = await admin.from('companies').select('name').eq('id', orden.company_id).single();
  const { data: branch } = orden.branch_id
    ? await admin.from('branches').select('name, display_name, receipt_email_show_branch').eq('id', orden.branch_id).maybeSingle()
    : { data: null };

  const companyName = company?.name ?? 'SellAlleS';
  const branchName = branch?.display_name || branch?.name || null;
  const mostrarSucursal = (branch?.receipt_email_show_branch ?? true) && !!branchName;
  const lugar = esc(mostrarSucursal ? `${companyName} — ${branchName}` : companyName);
  const fecha = new Date(orden.created_at).toLocaleDateString('es-DO', { day: '2-digit', month: 'long', year: 'numeric' });
  const numero = numeroDeOrden(orden.id);

  const html = `
      <div style="font-family: sans-serif; color: #333; max-width: 600px; margin: 0 auto; padding: 20px; border: 1px solid #eee; border-radius: 5px;">
        <h2 style="color: #4F46E5; border-bottom: 2px solid #F3F4F6; padding-bottom: 10px;">Recibo de Recepción</h2>
        <p>Estimado(a) cliente,</p>
        <p>Le hacemos llegar el recibo de recepción de su orden en <strong>${lugar}</strong>, del ${fecha}.</p>
        <p>En el archivo adjunto encontrará el recibo en formato PDF. Preséntelo al retirar; con el código QR puede ver cómo va su orden.</p>
        <div style="background-color: #F9FAFB; padding: 15px; border-radius: 5px; margin: 20px 0;">
          <table style="width: 100%; border-collapse: collapse;">
            <tr><td style="padding: 5px 0; font-weight: bold;">Orden:</td><td style="padding: 5px 0;">${numero}</td></tr>
            ${mostrarSucursal ? `<tr><td style="padding: 5px 0; font-weight: bold;">Sucursal:</td><td style="padding: 5px 0;">${esc(branchName!)}</td></tr>` : ''}
            <tr><td style="padding: 5px 0; font-weight: bold;">Fecha:</td><td style="padding: 5px 0;">${fecha}</td></tr>
          </table>
        </div>
        <p style="font-size: 12px; color: #9CA3AF; text-align: center; margin-top: 30px;">
          Este correo fue enviado de forma automática por la plataforma SellAlleS. Por favor no responda directamente a este mensaje.
        </p>
      </div>
    `;
  await sendEmailWithAttachment(email, `Recibo de Recepción ${numero} - ${companyName}`, html, pdfBase64, NOMBRE_RECEPCION);
  return json(200, { ok: true });
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  if (req.method !== 'POST') return json(405, { error: 'Método no permitido.' });

  try {
    const token = (req.headers.get('Authorization') ?? '').replace('Bearer ', '');
    if (!token) return json(401, { error: 'No autorizado.' });

    const url = Deno.env.get('SUPABASE_URL')!;
    const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
    const admin = createClient(url, serviceKey, { auth: { persistSession: false } });

    // Validate user token
    const { data: callerData, error: callerErr } = await admin.auth.getUser(token);
    if (callerErr || !callerData?.user) return json(401, { error: 'Sesión inválida.' });

    // Fetch user profile and company
    const { data: callerProfile } = await admin
      .from('profiles')
      .select('is_super_admin, company_id')
      .eq('id', callerData.user.id)
      .single();
    if (!callerProfile) return json(403, { error: 'Perfil no encontrado.' });

    // Parse request body
    const body = await req.json().catch(() => null);

    // Recibo de recepción de una orden de Servicios: otro camino, la venta no se toca.
    if (body?.serviceId !== undefined) {
      const serviceId = servicioValido(body.serviceId);
      if (!serviceId || !body?.email || !body?.pdfBase64) {
        return json(400, { error: 'Solicitud inválida. Se requiere serviceId, email y pdfBase64.' });
      }
      return await correoDeRecepcion(admin, callerProfile, serviceId, body.email, body.pdfBase64);
    }

    const saleId = body?.saleId;
    const email = body?.email;
    const pdfBase64 = body?.pdfBase64;
    const filename = body?.filename || `recibo_venta_${saleId}.pdf`;
    // factura (por defecto, como siempre), plan de pagos o estado del financiamiento.
    const documento = documentoValido(body?.documento);

    if (!saleId || !email || !pdfBase64) {
      return json(400, { error: 'Solicitud inválida. Se requiere saleId, email y pdfBase64.' });
    }

    // Fetch sale info to verify permission
    const { data: sale, error: saleErr } = await admin
      .from('sales')
      .select('id, company_id, branch_id, total, ncf, created_at')
      .eq('id', saleId)
      .single();

    if (saleErr || !sale) {
      return json(404, { error: 'Venta no encontrada.' });
    }

    const isSuper = callerProfile.is_super_admin === true;
    if (!isSuper && callerProfile.company_id !== sale.company_id) {
      return json(403, { error: 'No tienes permiso para acceder a esta venta.' });
    }

    const { data: company } = await admin
      .from('companies')
      .select('name')
      .eq('id', sale.company_id)
      .single();

    // Ajustes propios de la sucursal: cada una decide como se ve el correo que
    // manda a SUS clientes (igual que ya pasa con el pie del ticket).
    const { data: branch } = sale.branch_id
      ? await admin
          .from('branches')
          .select('name, display_name, receipt_email_show_amount, receipt_email_show_branch, receipt_email_message')
          .eq('id', sale.branch_id)
          .maybeSingle()
      : { data: null };

    const companyName = company?.name ?? 'SellAlleS';
    const branchName = branch?.display_name || branch?.name || null;
    const mostrarMonto = branch?.receipt_email_show_amount ?? true;
    const mostrarSucursal = (branch?.receipt_email_show_branch ?? true) && !!branchName;

    const fechaVenta = new Date(sale.created_at).toLocaleDateString('es-DO', {
      day: '2-digit', month: 'long', year: 'numeric',
    });

    // Donde se emitio: el nombre de la sucursal si esta activado, y si no el de
    // la empresa. Nunca queda un "en ." suelto.
    const lugar = mostrarSucursal ? `${companyName} — ${branchName}` : companyName;
    const textoPorDefecto =
      `Le hacemos entrega del comprobante electrónico correspondiente a su compra en <strong>${lugar}</strong>, en fecha ${fechaVenta}.`;
    // El mensaje que configura la sucursal es el de la factura. El plan y el
    // estado del financiamiento llevan el suyo: "le hacemos entrega del
    // comprobante" no describe un plan de pagos.
    const mensaje = documento === 'plan'
      ? `Le hacemos llegar el plan de pagos de su compra en <strong>${lugar}</strong>, del ${fechaVenta}.`
      : documento === 'estado'
        ? `Le hacemos llegar el estado de su financiamiento con <strong>${lugar}</strong>, por su compra del ${fechaVenta}: las cuotas, los pagos realizados y el balance pendiente.`
        : documento === 'compra'
          ? `Le hacemos llegar el comprobante del artículo que entregó en <strong>${lugar}</strong> como parte de pago, en fecha ${fechaVenta}.`
          : (branch?.receipt_email_message ?? '').trim() || textoPorDefecto;
    // El NCF y el total de esta tabla son los de la venta, no los de lo que entregó.
    const conDatosDeLaVenta = documento !== 'compra';
    const emailSubject = asuntoDelCorreo(documento, companyName, sale.ncf);
    const emailHtml = `
      <div style="font-family: sans-serif; color: #333; max-width: 600px; margin: 0 auto; padding: 20px; border: 1px solid #eee; border-radius: 5px;">
        <h2 style="color: #4F46E5; border-bottom: 2px solid #F3F4F6; padding-bottom: 10px;">${tituloDelCorreo(documento)}</h2>
        <p>Estimado(a) cliente,</p>
        <p>${mensaje}</p>
        <p>En el archivo adjunto de este correo encontrará ${adjuntoDelCorreo(documento)}.</p>
        <div style="background-color: #F9FAFB; padding: 15px; border-radius: 5px; margin: 20px 0;">
          <table style="width: 100%; border-collapse: collapse;">
            ${mostrarSucursal ? `<tr><td style="padding: 5px 0; font-weight: bold;">Sucursal:</td><td style="padding: 5px 0;">${branchName}</td></tr>` : ''}
            <tr><td style="padding: 5px 0; font-weight: bold;">Fecha:</td><td style="padding: 5px 0;">${fechaVenta}</td></tr>
            ${conDatosDeLaVenta && sale.ncf ? `<tr><td style="padding: 5px 0; font-weight: bold;">NCF:</td><td style="padding: 5px 0;">${sale.ncf}</td></tr>` : ''}
            ${conDatosDeLaVenta && mostrarMonto ? `<tr><td style="padding: 5px 0; font-weight: bold;">Total facturado:</td><td style="padding: 5px 0; color: #10B981; font-weight: bold;">RD$ ${Number(sale.total).toLocaleString('es-DO', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</td></tr>` : ''}
          </table>
        </div>
        <p style="font-size: 12px; color: #9CA3AF; text-align: center; margin-top: 30px;">
          Este correo fue enviado de forma automática por la plataforma SellAlleS. Por favor no responda directamente a este mensaje.
        </p>
      </div>
    `;

    // Send email via Resend with attachment
    await sendEmailWithAttachment(email, emailSubject, emailHtml, pdfBase64, filename);

    return json(200, { ok: true });
  } catch (e: any) {
    const msg = e?.message || String(e);
    console.error('send-sale-receipt:', msg);
    return json(500, { error: msg });
  }
});
