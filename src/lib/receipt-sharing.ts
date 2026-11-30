import type { Sale } from '@/lib/types';
import { supabase } from '@/lib/supabase/client';
import { esperarQrEcf } from '@/lib/ecf';
import {
  mensajeWhatsApp,
  rutaCorrespondeAlDocumento,
  type DocumentoVenta,
  type ValidezEnlace,
} from '@/lib/documentos-venta';


/** Normaliza el teléfono del cliente al formato que espera WhatsApp. */
function telefonoParaWhatsApp(sale: Sale): string {
  let phone = sale.customer?.phone ? sale.customer.phone.replace(/\D/g, '') : '';
  if (phone.length === 10 && (phone.startsWith('809') || phone.startsWith('829') || phone.startsWith('849'))) {
    phone = '1' + phone;
  }
  return phone;
}

function urlDeWhatsApp(text: string, phone: string) {
  return phone
    ? `https://api.whatsapp.com/send?phone=${phone}&text=${encodeURIComponent(text)}`
    : `https://api.whatsapp.com/send?text=${encodeURIComponent(text)}`;
}

/**
 * Abre WhatsApp. Si se le pasa una pestaña ya abierta, la reutiliza en vez de
 * abrir otra: ver `abrirPestanaParaWhatsApp`. Devuelve si logró abrirse.
 */
function abrirWhatsApp(text: string, phone: string, ventana?: Window | null): boolean {
  const url = urlDeWhatsApp(text, phone);
  if (ventana && !ventana.closed) {
    ventana.location.href = url;
    return true;
  }
  return window.open(url, '_blank') !== null;
}

/**
 * Deja un texto en la forma que admite el enlace del comprobante:
 * `sellalles.com/<esto>/c/7Kq2Wp`.
 *
 * Tiene que dar el mismo resultado que la función `slug` de la Edge Function
 * receipt-link, que es la que arma el enlace de verdad. Aquí se usa para dos
 * cosas: limpiar lo que el usuario escribe en la pantalla de la empresa, y
 * enseñarle cómo va a quedar antes de guardar.
 */
export function slugParaEnlace(texto: string | null | undefined): string {
  return (texto ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32)
    .replace(/-+$/, '');
}

/** Teléfono o tableta: sin ratón, la pantalla es táctil. */
function esTactil(): boolean {
  if (typeof window === 'undefined') return false;
  return navigator.maxTouchPoints > 0 || window.matchMedia?.('(pointer: coarse)').matches === true;
}

/**
 * Abre una pestaña en blanco para llenarla después con el enlace de WhatsApp.
 *
 * En el escritorio hace falta: el navegador solo deja abrir ventanas mientras
 * dura el clic del usuario (en Chrome, unos 5 segundos), y generar el PDF y
 * subirlo tarda más que eso, así que un `window.open` al final se bloquea.
 *
 * En el teléfono NO se abre nada por adelantado, y esto es importante: Chrome
 * para Android salta a la pestaña nueva al instante, deja el POS en segundo
 * plano y congela lo que quedó a medias. En el log del servidor se veía llegar
 * el preflight y el POST no salía nunca — el cajero solo veía "Failed to send a
 * request to the Edge Function". Ahí el enlace se abre con el botón del final,
 * que es un toque del usuario y no necesita permiso de ventanas emergentes.
 *
 * Llamar SIN await, como primera línea del manejador del clic.
 */
export function abrirPestanaParaWhatsApp(): Window | null {
  if (esTactil()) return null;
  return window.open('', '_blank');
}

/** base64 -> Blob PDF, para poder subirlo como archivo en vez de como texto. */
function base64APdf(base64: string): Blob {
  const binario = atob(base64);
  const bytes = new Uint8Array(binario.length);
  for (let i = 0; i < binario.length; i++) bytes[i] = binario.charCodeAt(i);
  return new Blob([bytes], { type: 'application/pdf' });
}

/**
 * Sube el PDF y abre WhatsApp con un enlace de descarga temporal.
 *
 * WhatsApp no deja adjuntar un archivo desde un enlace `wa.me`, así que la
 * alternativa anterior obligaba al cajero a descargar el PDF y adjuntarlo a
 * mano. Con el enlace el mensaje sale de una vez.
 *
 * El enlace es firmado y vence: una factura lleva datos del cliente y no debe
 * quedar accesible para siempre a quien la reenvíe.
 */
export async function shareSalePdfLinkViaWhatsApp(
  saleId: string,
  pdfBase64: string,
  sale: Sale,
  companyName?: string,
  ventana?: Window | null,
  documento: DocumentoVenta = 'factura',
  /** El número que escribió el cajero (puede ser otro que el del cliente). Sin
   *  esto se usa el del cliente; vacío, WhatsApp abre para elegir el chat. */
  telefono?: string,
): Promise<{ url: string; validez: ValidezEnlace; abrioWhatsApp: boolean }> {
  // El PDF NO viaja dentro del JSON de la función: por ahí no cabía y la
  // petición ni siquiera llegaba ("Failed to send a request to the Edge
  // Function"). La función entrega URLs firmadas y el archivo va directo a
  // Storage.
  //
  // La caja se queda abierta horas sin recargar y el token vence: la función
  // respondía 401 "Sesión inválida" y el cajero no entendía por qué. getSession
  // renueva el token si hace falta, y si ya no hay sesión lo dice claro.
  const { data: { session } } = await supabase.auth.getSession();
  if (!session) throw new Error('Tu sesión expiró. Vuelve a entrar y repite el envío.');

  // Son dos llamadas y el orden no es negociable: Storage no firma la descarga
  // de un objeto que todavía no existe (responde "Object not found"), así que
  // primero se pide el permiso de subida, se sube, y recién ahí se pide el
  // enlace.
  // Cada documento (factura, plan, estado) tiene su archivo y su enlace.
  const subida = await llamarReceiptLink({ saleId, documento });
  const { ruta, uploadToken } = subida as { ruta: string; uploadToken: string };
  // Un servidor viejo devuelve la ruta de la factura también para el plan:
  // subir ahí pisaría la factura que el cliente ya tiene. Mejor fallar claro.
  if (!rutaCorrespondeAlDocumento(ruta, documento)) {
    throw new Error('El servidor todavía no sabe compartir este documento. Avísale al administrador del sistema.');
  }

  const { error: upErr } = await supabase.storage
    .from('comprobantes')
    .uploadToSignedUrl(ruta, uploadToken, base64APdf(pdfBase64), {
      contentType: 'application/pdf',
      upsert: true,
    });
  if (upErr) throw new Error(`No se pudo guardar el PDF: ${upErr.message}`);

  const enlace = await llamarReceiptLink({ saleId, paso: 'enlace', documento });
  // venceEl: la fecha exacta, que va en el mensaje. Un servidor viejo no la
  // manda y el mensaje cae a "por N días".
  const { url, diasValidez, venceEl } = enlace as { url: string; diasValidez: number; venceEl?: string };
  const validez: ValidezEnlace = { dias: diasValidez, venceEl };

  const abrioWhatsApp = abrirWhatsApp(
    mensajeWhatsApp(documento, url, validez, companyName),
    telefono !== undefined ? telefonoNormalizado(telefono) : telefonoParaWhatsApp(sale),
    ventana,
  );
  return { url, validez, abrioWhatsApp };
}

/**
 * El recibo de un abono por WhatsApp (cobranza en la calle): mismo camino que la
 * factura —permiso de subida, el PDF directo a Storage, enlace corto— pero con
 * `abono` en vez de `saleId`. `mensaje` arma el texto con el enlace y su fecha de
 * vencimiento. Sin teléfono, WhatsApp abre para elegir el chat.
 */
export async function compartirReciboDeAbono(
  abono: { tipo: 'prestamo' | 'venta'; paymentId: string },
  pdfBase64: string,
  mensaje: (url: string, venceEl: string) => string,
  telefono?: string,
  ventana?: Window | null,
): Promise<{ url: string; venceEl: string; texto: string; abrioWhatsApp: boolean }> {
  const { data: { session } } = await supabase.auth.getSession();
  if (!session) throw new Error('Tu sesión expiró. Vuelve a entrar y repite el envío.');

  const subida = await llamarReceiptLinkConCuerpo({ abono });
  const { ruta, uploadToken } = subida as { ruta: string; uploadToken: string };
  if (!ruta?.includes('/abonos/')) {
    throw new Error('El servidor todavía no sabe compartir recibos de abono. Avísale al administrador del sistema.');
  }
  const { error: upErr } = await supabase.storage
    .from('comprobantes')
    .uploadToSignedUrl(ruta, uploadToken, base64APdf(pdfBase64), { contentType: 'application/pdf', upsert: true });
  if (upErr) throw new Error(`No se pudo guardar el PDF: ${upErr.message}`);

  const enlace = await llamarReceiptLinkConCuerpo({ abono, paso: 'enlace' });
  const { url, venceEl } = enlace as { url: string; venceEl: string };
  const texto = mensaje(url, venceEl);
  const abrioWhatsApp = abrirWhatsApp(texto, telefonoNormalizado(telefono), ventana);
  return { url, venceEl, texto, abrioWhatsApp };
}

/**
 * El recibo de recepción de una orden de Servicios por WhatsApp: mismo camino que
 * el recibo de abono, con `servicio` (el id de la orden). El enlace vive 30 días.
 */
export async function compartirReciboDeRecepcion(
  serviceId: string,
  pdfBase64: string,
  mensaje: (url: string, venceEl: string) => string,
  telefono?: string,
  ventana?: Window | null,
): Promise<{ url: string; venceEl: string; texto: string; abrioWhatsApp: boolean }> {
  const { data: { session } } = await supabase.auth.getSession();
  if (!session) throw new Error('Tu sesión expiró. Vuelve a entrar y repite el envío.');

  const subida = await llamarReceiptLinkConCuerpo({ servicio: serviceId });
  const { ruta, uploadToken } = subida as { ruta: string; uploadToken: string };
  // Un servidor viejo no conoce `servicio` y responde «Se requiere saleId».
  if (!ruta?.includes('/servicios/')) {
    throw new Error('El servidor todavía no sabe compartir recibos de recepción. Avísale al administrador del sistema.');
  }
  const { error: upErr } = await supabase.storage
    .from('comprobantes')
    .uploadToSignedUrl(ruta, uploadToken, base64APdf(pdfBase64), { contentType: 'application/pdf', upsert: true });
  if (upErr) throw new Error(`No se pudo guardar el PDF: ${upErr.message}`);

  const enlace = await llamarReceiptLinkConCuerpo({ servicio: serviceId, paso: 'enlace' });
  const { url, venceEl } = enlace as { url: string; venceEl: string };
  const texto = mensaje(url, venceEl);
  const abrioWhatsApp = abrirWhatsApp(texto, telefonoNormalizado(telefono), ventana);
  return { url, venceEl, texto, abrioWhatsApp };
}

/** El recibo de recepción de una orden de Servicios por correo, con el PDF adjunto. */
export async function enviarReciboDeRecepcionPorCorreo(serviceId: string, email: string, pdfBase64: string): Promise<void> {
  const { data, error } = await supabase.functions.invoke('send-sale-receipt', {
    body: { serviceId, email, pdfBase64 },
  });
  const msg = (data as { error?: string } | null)?.error ?? error?.message;
  if (msg) throw new Error(msg);
}

/** Abre WhatsApp con un texto ya armado (el reintento del recibo de abono). */
export function abrirWhatsAppConTexto(texto: string, telefono?: string) {
  abrirWhatsApp(texto, telefonoNormalizado(telefono));
}

function telefonoNormalizado(telefono?: string): string {
  let phone = (telefono ?? '').replace(/\D/g, '');
  if (phone.length === 10 && /^(809|829|849)/.test(phone)) phone = '1' + phone;
  return phone;
}

async function llamarReceiptLinkConCuerpo(body: Record<string, unknown>) {
  const { data, error } = await supabase.functions.invoke('receipt-link', { body });
  const msg = (data as { error?: string } | null)?.error ?? error?.message;
  if (msg) throw new Error(msg);
  if (!data) throw new Error('La función no devolvió respuesta.');
  return data as Record<string, unknown>;
}

/** Reintento manual: el enlace ya está generado y solo falta abrir el chat.
 *  Sirve cuando el navegador bloqueó la pestaña la primera vez. */
export function abrirWhatsAppConEnlace(
  sale: Sale,
  url: string,
  validez: ValidezEnlace,
  companyName?: string,
  documento: DocumentoVenta = 'factura',
  telefono?: string,
) {
  abrirWhatsApp(
    mensajeWhatsApp(documento, url, validez, companyName),
    telefono !== undefined ? telefonoNormalizado(telefono) : telefonoParaWhatsApp(sale),
  );
}

/** Llama a la Edge Function y desenreda los dos sitios donde puede venir el
 *  error: el transporte (`error`) y el cuerpo de la respuesta (`data.error`). */
async function llamarReceiptLink(body: { saleId: string; paso?: 'enlace'; documento: DocumentoVenta }) {
  const { data, error } = await supabase.functions.invoke('receipt-link', { body });
  const msg = (data as { error?: string } | null)?.error ?? error?.message;
  if (msg) throw new Error(msg);
  if (!data) throw new Error('La función no devolvió respuesta.');
  return data as Record<string, unknown>;
}

/** Tamaño real del recibo en milímetros, tomado de lo que se ve en pantalla.
 *
 *  Los formatos varían por empresa (ticket de 58 mm, de 80 mm, o una factura
 *  ancha), así que en vez de asumir uno se mide el elemento y se convierte a mm
 *  con los 96 dpi que usa CSS. Así el PDF sale a la medida sin que nadie tenga
 *  que configurar nada, y si mañana aparece otro formato, funciona igual. */
function medidasDelRecibo(element: HTMLElement, canvas: HTMLCanvasElement) {
  const PX_A_MM = 25.4 / 96;
  const anchoPx = element.offsetWidth || canvas.width;
  // Si por lo que sea el ancho medido es absurdo, se cae a 80 mm (el estándar
  // de las térmicas) antes que generar un PDF de tamaño inválido.
  const anchoMm = anchoPx > 0 ? anchoPx * PX_A_MM : 80;
  const anchoFinal = Math.min(Math.max(anchoMm, 40), 300);
  return {
    anchoMm: anchoFinal,
    // El alto respeta la proporción del render: sin deformar y sin recortar.
    altoMm: (canvas.height * anchoFinal) / canvas.width,
  };
}

/** Deja el clon que usa html2canvas en un sitio donde medirlo y pintarlo dé lo
 *  mismo.
 *
 *  html2canvas no fotografía la pantalla: copia el documento a un iframe, ahí
 *  mide el recibo y ahí lo pinta. Si entre medir y pintar el recibo cambia de
 *  tamaño o de sitio, el recorte no cae donde debe y el PDF sale cortado.
 *
 *  Eso es justo lo que pasaba: el recibo del que se saca el PDF vive dentro del
 *  diálogo, que entra con una animación de escala (`zoom-in-95`), y en el clon
 *  esa animación vuelve a empezar. Encima el recibo está aparcado a -9999px del
 *  origen, así que la diferencia de escala se multiplica por esa distancia:
 *  milésimas se convierten en decenas de píxeles. Al cliente le llegaba la
 *  factura sin el principio de cada línea ("ECIBO DE VENTA", "TAL:").
 *
 *  Aquí se le quitan al clon las transformaciones y animaciones de los
 *  ancestros, y se trae el recibo al origen para que ya no haya distancia que
 *  multiplicar. El clon se tira a la basura al terminar: nada de esto toca lo
 *  que se ve en pantalla. */
function prepararClonParaMedir(_documento: Document, clon: HTMLElement) {
  for (let padre = clon.parentElement; padre; padre = padre.parentElement) {
    padre.style.transform = 'none';
    padre.style.animation = 'none';
    padre.style.transition = 'none';
    // Solo el escondite fuera de pantalla, que se posiciona por estilo en
    // línea. Los ancestros colocados por clases se dejan como están.
    if (padre.style.left) padre.style.left = '0px';
    if (padre.style.top) padre.style.top = '0px';
  }
}

/** Rasteriza el recibo y arma el PDF a su medida.
 *
 *  Lo comparten el envío y la descarga: antes cada uno hacía su propia versión
 *  y salían distintas — al cliente le llegaba una y el cajero se descargaba
 *  otra, estirada a A4.
 *
 *  scale 3: el recibo mide unos 100 mm de ancho, así que a menos resolución el
 *  texto sale suave al ampliarlo en el teléfono o al imprimirlo.
 *
 *  Antes de fotografiar espera al QR del e-CF: se dibuja después de montar el
 *  recibo, y un PDF pedido enseguida salía sin él. */
async function renderizarRecibo(element: HTMLElement) {
  await esperarQrEcf(element);
  const jsPDF = (await import('jspdf')).default;
  const html2canvas = (await import('html2canvas')).default;

  const canvas = await html2canvas(element, {
    scale: 3,
    useCORS: true,
    backgroundColor: '#ffffff',
    onclone: prepararClonParaMedir,
  });

  const imgData = canvas.toDataURL('image/jpeg', 0.9);
  const { anchoMm, altoMm } = medidasDelRecibo(element, canvas);

  // Página a la medida exacta del recibo, en vez de A4. Forzar 210 mm estiraba
  // un ticket de 80 mm hasta casi el triple: se veía ampliado y borroso, y
  // partido en varias páginas. Con el formato derivado del propio elemento
  // funciona igual para 58 mm, 80 mm o una factura ancha, sin ajustes.
  const pdf = new jsPDF({
    orientation: altoMm >= anchoMm ? 'portrait' : 'landscape',
    unit: 'mm',
    format: [anchoMm, altoMm],
  });

  pdf.addImage(imgData, 'JPEG', 0, 0, anchoMm, altoMm);
  return pdf;
}

export async function generateReceiptPdf(element: HTMLElement, filename: string): Promise<string> {
  const pdf = await renderizarRecibo(element);
  return pdf.output('datauristring').split(',')[1];
}

export async function downloadReceiptPdfFile(element: HTMLElement, filename: string) {
  // Antes forzaba A4 y paginaba: el recibo quedaba estirado a 210 mm de ancho
  // y con media hoja en blanco debajo. Ahora sale igual que el que recibe el
  // cliente, a la medida del recibo y en una sola página.
  const pdf = await renderizarRecibo(element);
  pdf.save(filename);
}

export async function sendReceiptViaResendEmail(
  saleId: string,
  email: string,
  pdfBase64: string,
  filename: string,
  sale?: Sale,
  companyName?: string,
  documento: DocumentoVenta = 'factura',
): Promise<void> {
  const { data, error } = await supabase.functions.invoke('send-sale-receipt', {
    body: {
      saleId,
      email,
      pdfBase64,
      filename,
      // factura (por defecto), plan de pagos o estado: cambia el asunto y el texto.
      documento,
    },
  });

  if (error) {
    throw new Error(error?.message || 'Error al enviar el correo.');
  }

  if (data?.error) {
    throw new Error(data.error);
  }
}
