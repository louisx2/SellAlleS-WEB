// Lo que hace `ecf-anular` una vez que la base dijo que se puede
// (`ecf_preparar_anulacion_nota`): pedir al proveedor de firmas que la DGII anule
// el número de una nota de crédito que nunca va a salir, y guardar lo que contestó
// (`ecf_registrar_anulacion_nota`).
//
// La anulación NO se puede repetir a ciegas: cada pedido es una anulación nueva
// ante la DGII. Por eso, si hubo un pedido antes cuyo resultado no se supo, primero
// se busca en el historial del proveedor; solo si no aparece (o quedó en «Error»)
// se pide otra vez.
//
// Módulo puro: el cliente de Supabase (con la service role), `fetch` y la hora
// entran como parámetros y solo importa tipos, así las pruebas de `npm test` (Node,
// que carga los .ts quitando los tipos) lo ejercitan con un cliente y un `fetch`
// falsos. Por eso solo usa sintaxis borrable.
//
// Ningún mensaje que sale de aquí lleva la contraseña, la API key ni los tokens, ni
// el nombre del proveedor: los lee el cliente.

import { anularSecuencia, buscarAnulacion, MsellerError, sesionVigente } from './mseller.ts';
import type { Ambiente, ResultadoAnulacion } from './mseller.ts';
import { guardarSesion, leerCredenciales, sumarUso } from './rpc.ts';
import type { ClienteRpc } from './rpc.ts';

/** Lo que devuelve `ecf_preparar_anulacion_nota`. */
export interface PedidoAnulacion {
  documento_id: string;
  company_id: string;
  ambiente: Ambiente;
  encf: string;
  creado_at: string;
  /** Hubo un pedido antes cuyo resultado no se supo. */
  pedida_antes: string | null;
  anulacion_id: string | null;
}

export type ResultadoNota = 'aceptada' | 'rechazada' | 'no_enviada' | 'incierta';

/** La respuesta de `ecf-anular` al navegador. */
export interface RespuestaAnular {
  ok: boolean;
  resultado: ResultadoNota;
  /** Estado con que quedó el documento (`anulado` si salió bien). */
  estado: string | null;
  encf: string;
  mensaje: string;
}

export interface DepsAnular {
  fetch: typeof fetch;
  ahora(): Date;
  /** Una línea para el registro de la función. Ya viene sin secretos. */
  registrar(texto: string): void;
}

const MIN_SECRETO = 4;
// Al buscar en el historial, se empieza un poco antes del pedido sin resultado
// (por si los relojes no coinciden).
const MARGEN_HISTORIAL_MS = 10 * 60 * 1000;

const mensajeDe = (e: unknown) => (e instanceof Error ? e.message : String(e));

function ocultar(t: string, secretos: Array<string | null | undefined>): string {
  let r = t;
  for (const s of secretos) {
    if (s && s.length >= MIN_SECRETO) r = r.split(s).join('***');
  }
  return r;
}

/** El cliente nunca ve el nombre de quien firma y envía los e-CF. */
export function sinProveedor(t: string): string {
  return t
    .replace(/\b(de|a) mseller\b/gi, '$1l proveedor de firmas')
    .replace(/^mseller\b/i, 'El proveedor de firmas')
    .replace(/mseller/gi, 'el proveedor de firmas');
}

/**
 * Por qué no se pudo ni pedir la anulación (nada llegó a la DGII). Un 400 del
 * proveedor trae `{ message, code }`: se usa su `message`.
 */
export function motivoNoEnviada(e: unknown): string {
  if (e instanceof MsellerError) {
    if (e.tipo === 'auth') {
      return 'El proveedor de firmas no aceptó la sesión de la empresa. Revisa las credenciales de facturación electrónica.';
    }
    if (e.tipo === 'cupo') return 'Se agotó el cupo del plan de facturación electrónica de este mes.';
    if (e.tipo === 'red' || e.tipo === 'servidor') {
      return 'El proveedor de firmas no respondió. Intenta de nuevo en unos minutos.';
    }
    try {
      const o = JSON.parse(e.message) as { message?: unknown };
      if (typeof o?.message === 'string' && o.message.trim()) return sinProveedor(o.message.trim());
    } catch {
      // no es JSON: se usa tal cual
    }
    return sinProveedor(e.message);
  }
  return sinProveedor(mensajeDe(e));
}

/** El texto para quien pulsó el botón. */
export function mensajeParaCliente(resultado: ResultadoNota, encf: string, detalle: string): string {
  switch (resultado) {
    case 'aceptada':
      return `La DGII anuló el número ${encf}. La nota de crédito queda cerrada.`;
    case 'rechazada':
      return `La DGII no aceptó anular el número ${encf}${detalle ? `: ${detalle}` : '.'}`;
    case 'no_enviada':
      return `No se pudo pedir la anulación del número ${encf}${detalle ? `: ${detalle}` : '.'}`;
    default:
      return (
        `No se pudo confirmar si la DGII anuló el número ${encf}. ` +
        'Vuelve a intentarlo en unos minutos: antes de pedirlo otra vez se revisa si ya quedó anulado.'
      );
  }
}

async function registrarResultado(
  db: ClienteRpc,
  p: PedidoAnulacion,
  resultado: ResultadoNota,
  voidId: string | null,
  detalle: string,
): Promise<string | null> {
  const { data, error } = await db.rpc('ecf_registrar_anulacion_nota', {
    p_documento: p.documento_id,
    p_resultado: resultado,
    p_anulacion_id: voidId,
    p_mensaje: detalle || null,
  });
  if (error) throw new Error(`No se pudo guardar el resultado de la anulación: ${error.message}`);
  return typeof data === 'string' ? data : null;
}

/**
 * Pide la anulación del número y guarda el resultado. Nunca lanza por algo del
 * proveedor: vuelve con el resultado y un mensaje para el cliente. Solo lanza si
 * falla la base al guardar (la marca de la petición se queda puesta, así que el
 * próximo intento revisa el historial antes de pedirla otra vez).
 */
export async function anularNumeroNota(
  db: ClienteRpc,
  p: PedidoAnulacion,
  deps: DepsAnular,
): Promise<RespuestaAnular> {
  const secretos: Array<string | null> = [];
  let llamadas = 0;
  let resultado: ResultadoNota;
  // El id guardado solo sirve si es el del pedido anterior sin resultado (la base
  // lo pisa en cada pedido incierto); uno de un pedido ya rechazado no cuenta.
  let voidId: string | null = p.pedida_antes ? p.anulacion_id : null;
  let detalle = '';

  try {
    const cred = await leerCredenciales(db, p.company_id, p.ambiente);
    secretos.push(cred.password, cred.apiKey, cred.refreshToken, cred.idToken);
    const { sesion, nueva } = await sesionVigente(cred, p.ambiente, deps.fetch, deps.ahora());
    secretos.push(sesion.idToken, sesion.refreshToken);
    if (nueva) await guardarSesion(db, p.company_id, p.ambiente, sesion);

    // 1. ¿Quedó un pedido anterior sin resultado? Primero el historial, desde un
    //    poco antes de ese pedido (los anteriores ya se revisaron o se rechazaron).
    let previa: ResultadoAnulacion | null = null;
    if (p.pedida_antes) {
      const desde = new Date(new Date(p.pedida_antes).getTime() - MARGEN_HISTORIAL_MS);
      llamadas += 1;
      try {
        previa = await buscarAnulacion(p.ambiente, sesion, p.encf, voidId, desde, deps.fetch);
      } catch (e) {
        // Sin revisar el historial no se puede pedir otra vez: el pedido anterior
        // sigue sin resultado conocido.
        throw new IncertidumbreDeEnvio(e);
      }
    }

    let r: ResultadoAnulacion;
    if (previa && previa.resultado !== 'incierta') {
      // Ya hay respuesta de la DGII: no se pide otra vez.
      r = previa;
    } else {
      // Nunca llegó, o quedó en «Error»: el proveedor dice que se puede pedir otra vez.
      llamadas += 1;
      voidId = null;
      try {
        r = await anularSecuencia(p.ambiente, sesion, p.encf, deps.fetch);
      } catch (e) {
        // Sin respuesta o un 5xx: pudo haber llegado. Lo demás (400, 401, 412,
        // 429) es que no se mandó nada.
        const pudoLlegar = e instanceof MsellerError ? e.tipo === 'red' || e.tipo === 'servidor' : true;
        if (pudoLlegar) throw new IncertidumbreDeEnvio(e);
        throw e;
      }
    }
    resultado = r.resultado;
    voidId = r.voidId ?? voidId;
    detalle = r.mensajes.join(' · ');
  } catch (e) {
    if (e instanceof IncertidumbreDeEnvio) {
      resultado = 'incierta';
      deps.registrar(`ecf-anular: ${p.encf}: sin respuesta clara: ${ocultar(mensajeDe(e.causa), secretos)}`);
    } else {
      // Nada salió hacia la DGII: credenciales, sesión, historial o datos.
      resultado = 'no_enviada';
      detalle = ocultar(motivoNoEnviada(e), secretos);
      if (!(e instanceof MsellerError)) deps.registrar(`ecf-anular: ${p.encf}: ${ocultar(mensajeDe(e), secretos)}`);
    }
  }

  detalle = sinProveedor(ocultar(detalle, secretos));
  if (llamadas > 0) {
    try {
      await sumarUso(db, p.company_id, llamadas, 0);
    } catch {
      // Contabilidad: si falla, la anulación vale igual.
    }
  }
  // Si quedaba un pedido anterior sin resultado y esta vez no se llegó ni a
  // revisarlo (credenciales, sesión), sigue sin resultado: la base no debe borrar
  // la marca, o el próximo intento pediría la anulación sin revisar el historial.
  const paraLaBase: ResultadoNota = resultado === 'no_enviada' && p.pedida_antes ? 'incierta' : resultado;
  const estado = await registrarResultado(db, p, paraLaBase, voidId, detalle);
  return {
    ok: resultado === 'aceptada',
    resultado,
    estado,
    encf: p.encf,
    mensaje: mensajeParaCliente(resultado, p.encf, detalle),
  };
}

/** El pedido de anulación salió y no hubo respuesta clara. */
class IncertidumbreDeEnvio extends Error {
  causa: unknown;
  constructor(causa: unknown) {
    super('Sin respuesta clara a la anulación');
    this.name = 'IncertidumbreDeEnvio';
    this.causa = causa;
  }
}
