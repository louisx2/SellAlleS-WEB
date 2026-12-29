// Lógica pura de la factura electrónica (e-CF) en la app. Sin dependencias de
// React ni de Supabase, y solo `import type`: las pruebas
// (`scripts/tests/ecf.test.mjs`) cargan este archivo directamente con Node,
// que quita los tipos pero no resuelve imports de valores.
import type { EcfDocumento, EcfEstado, NcfType } from './types';

// Nombre del tipo de comprobante tal como sale en el ticket.
export const ECF_NOMBRE: Record<number, string> = {
  31: 'Factura de Crédito Fiscal Electrónica',
  32: 'Factura de Consumo Electrónica',
  33: 'Nota de Débito Electrónica',
  34: 'Nota de Crédito Electrónica',
  41: 'Comprobante de Compras Electrónico',
  44: 'Comprobante Electrónico para Regímenes Especiales',
  45: 'Comprobante Electrónico Gubernamental',
};

/** ¿Es un e-NCF? E + tipo (2 dígitos) + secuencia (10): 13 caracteres. La serie B no lo es. */
export function esEcf(ncf?: string | null): boolean {
  return /^E\d{12}$/.test(ncf ?? '');
}

/** Tipo (31, 32, 34…) que lleva un e-NCF en los dos dígitos que siguen a la E; undefined si no es e-NCF. */
export function tipoDeEncf(ncf?: string | null): number | undefined {
  return esEcf(ncf) ? Number((ncf as string).slice(1, 3)) : undefined;
}

// Cuando el tipo no está en ECF_NOMBRE (un documento sin tipo, que el mapper
// deja en 0): el ticket nunca debe imprimir "undefined".
const ECF_NOMBRE_GENERICO = 'Comprobante Fiscal Electrónico';

/** Nombre con que el ticket titula el comprobante de este e-NCF. */
export function nombreDeEncf(ncf?: string | null): string {
  const tipo = tipoDeEncf(ncf);
  return (tipo === undefined ? undefined : ECF_NOMBRE[tipo]) ?? ECF_NOMBRE_GENERICO;
}

/**
 * ¿Hay que impedir el cobro porque el comprobante electrónico no se podría
 * armar? El E31, E44 y E45 identifican al comprador y exigen su RNC (9 dígitos)
 * o cédula (11); sin ellos `assign_ncf` gastaría el número y el documento
 * terminaría en error_datos. Solo aplica con e-CF: la serie B sigue como hoy
 * (advertencia, sin bloquear).
 */
export function ecfFaltaRncCliente(ecfActiva: boolean, ncfType: NcfType, customerIdIsValid: boolean): boolean {
  const exigeComprador = ncfType === 'fiscal' || ncfType === 'gubernamental' || ncfType === 'regimen_especial';
  return ecfActiva && exigeComprador && !customerIdIsValid;
}

/**
 * El documento que vale hoy: el más reciente que nadie ha reemplazado. Un
 * documento rechazado que se vuelve a emitir queda con `reemplazadoPor`; el
 * nuevo ocupa su lugar. No altera la lista que recibe.
 */
export function documentoVigente(docs: EcfDocumento[]): EcfDocumento | undefined {
  let vigente: EcfDocumento | undefined;
  for (const d of docs) {
    if (d.reemplazadoPor) continue;
    if (!vigente || d.createdAt.getTime() > vigente.createdAt.getTime()) vigente = d;
  }
  return vigente;
}

/** Color del estado: verde, ámbar, rojo, o gris para lo que quedó cerrado sin usarse. */
export type TonoEcf = 'ok' | 'espera' | 'error' | 'neutro';

const ETIQUETAS: Record<EcfEstado, { texto: string; tono: TonoEcf }> = {
  por_enviar:           { texto: 'Por enviar',                 tono: 'espera' },
  enviando:             { texto: 'Por enviar',                 tono: 'espera' },
  recibido:             { texto: 'En la DGII',                 tono: 'espera' },
  aceptado:             { texto: 'Aceptado',                   tono: 'ok' },
  aceptado_condicional: { texto: 'Aceptado con observaciones', tono: 'ok' },
  rechazado:            { texto: 'Rechazado',                  tono: 'error' },
  error_datos:          { texto: 'Con error',                  tono: 'error' },
  sin_cupo:             { texto: 'Sin cupo',                   tono: 'error' },
  anulado:              { texto: 'Número anulado',             tono: 'neutro' },
};

/** Texto y tono (color) con que se muestra un estado. Uno desconocido sale tal cual, en gris. */
export function ecfEstadoEtiqueta(e: EcfEstado): { texto: string; tono: TonoEcf } {
  return ETIQUETAS[e] ?? { texto: String(e), tono: 'neutro' };
}

/** El cliente no ve el nombre de quien firma y envía los e-CF (los mensajes guardados pueden traerlo). */
export function sinNombreDelProveedor(texto: string): string {
  return texto
    .replace(/\b(de|a) mseller\b/gi, '$1l proveedor de firmas')
    .replace(/^mseller\b/i, 'El proveedor de firmas')
    .replace(/mseller/gi, 'el proveedor de firmas');
}

/** Estados que el servidor no reintenta solo: los resuelve una persona (el aviso, el filtro de Movimientos y el ticket los comparten). */
export const ECF_ESTADOS_CON_PROBLEMA: EcfEstado[] = ['rechazado', 'error_datos', 'sin_cupo'];

/** ¿Está el comprobante en un estado que pide a una persona corregir algo? Sin estado (venta sin e-CF) no. */
export function ecfConProblema(estado?: EcfEstado | null): boolean {
  return !!estado && ECF_ESTADOS_CON_PROBLEMA.includes(estado);
}

/**
 * ¿Es un problema que alguien tiene que resolver? Un comprobante con problemas
 * cuya venta se anuló ya no: annul_sale anula un rechazado sin nota de crédito y
 * deja el documento como estaba, y no queda nada que corregir. El aviso, el
 * filtro de Movimientos y el detalle comparten este criterio.
 */
export function cuentaComoProblemaEcf(estado: EcfEstado | null | undefined, ventaAnulada: boolean): boolean {
  return ecfConProblema(estado) && !ventaAnulada;
}

/**
 * ¿Hay algo que resolver en esta venta? Su e-CF (si no está anulada) o el de su
 * nota de crédito (E34), que vive justo en las ventas anuladas: el aviso cuenta
 * los dos, y Movimientos tiene que poder mostrar los dos.
 */
export function ventaConProblemaEcf(
  estadoVenta: EcfEstado | null | undefined,
  ventaAnulada: boolean,
  estadoNota: EcfEstado | null | undefined,
): boolean {
  return cuentaComoProblemaEcf(estadoVenta, ventaAnulada) || ecfConProblema(estadoNota);
}

// La factura que la DGII ya aceptó: la nota de crédito que la anula ya puede salir.
const FACTURA_LISTA_PARA_NOTA: EcfEstado[] = ['aceptado', 'aceptado_condicional'];

/**
 * ¿La nota de crédito (E34) espera a la factura que anula? Si sale antes de que
 * la DGII acepte la factura, la DGII la rechaza (código 614, «El eNCF modificado
 * no ha sido emitido»), así que el servidor no la manda hasta entonces (espeja
 * `ecf_nota_puede_salir`). Sin e-CF en la venta no hay nada que esperar, y una
 * factura rechazada nunca se aceptará: esa nota no sale (`pistaNotaCredito`).
 */
export function notaEsperaFactura(estadoFactura: EcfEstado | null | undefined): boolean {
  return !!estadoFactura && estadoFactura !== 'rechazado' && !FACTURA_LISTA_PARA_NOTA.includes(estadoFactura);
}

/** La nota rechazada se reemite con un E34 nuevo, salvo que la DGII haya rechazado también la factura (`reemitir_nota_credito`). */
export function puedeReemitirNota(nota: EcfDocumento, estadoFactura: EcfEstado | null | undefined): boolean {
  return puedeReemitir(nota) && estadoFactura !== 'rechazado';
}

/** Igual que `puedeReintentar`, menos la nota de una factura rechazada: no se puede enviar (`ecf_reintentar`). */
export function puedeReintentarNota(nota: EcfDocumento, estadoFactura: EcfEstado | null | undefined): boolean {
  return puedeReintentar(nota) && estadoFactura !== 'rechazado';
}

/** De qué es la nota de crédito: la anulación de la venta, la recuperación (4B) o una devolución (4C). */
export type TipoNotaCredito = 'anulacion' | 'recuperacion' | 'devolucion';

/**
 * ¿Se puede anular ante la DGII el número de esta nota? Solo el de una nota que
 * nunca va a salir porque la DGII rechazó la factura que anula. La base pone las
 * demás condiciones (que nunca se haya enviado, que no haya otra en curso):
 * `ecf_preparar_anulacion_nota`.
 *
 * Nunca el de una devolución: la venta sigue viva, así que su factura se reemite y
 * la nota sale contra la nueva. Anular su número dejaría la devolución sin E34 para
 * siempre (Reintentar y Reemitir no aceptan una nota anulada), con el dinero y la
 * mercancía ya movidos.
 */
export function puedeAnularNumeroNota(
  nota: EcfDocumento,
  estadoFactura: EcfEstado | null | undefined,
  tipo?: TipoNotaCredito,
): boolean {
  return tipo !== 'devolucion' && nota.estado === 'error_datos' && estadoFactura === 'rechazado';
}

/**
 * Qué pasa con la nota de crédito electrónica, para quien la ve en el detalle de
 * la venta. Vacío cuando no hay nada que explicar (ya está en la DGII o aceptada).
 *
 * La de una devolución (`tipo` 'devolucion') no se cierra anulando su número: la
 * venta sigue viva, así que con la factura rechazada se reemite la factura y la
 * nota se reintenta (o se reemite, si la DGII la rechazó). `ecf-emitir` la arma
 * contra el e-CF vigente de la venta, que tras reemitir es la factura nueva, y el
 * cron la manda sola cuando la DGII acepte esa factura (`ecf_nota_puede_salir`).
 */
export function pistaNotaCredito(
  nota: EcfDocumento,
  factura: { encf?: string | null; estado?: EcfEstado | null } | null | undefined,
  tipo?: TipoNotaCredito,
): string {
  const laFactura = factura?.encf ? `la factura ${factura.encf}` : 'la factura';
  const facturaRechazada = factura?.estado === 'rechazado';
  const devolucion = tipo === 'devolucion';
  switch (nota.estado) {
    case 'por_enviar':
    case 'enviando':
      return notaEsperaFactura(factura?.estado)
        ? `Espera a que la DGII acepte ${laFactura}: si sale antes, la DGII la rechaza. Se envía sola en cuanto la acepte.`
        : '';
    case 'rechazado':
      if (facturaRechazada) {
        return devolucion
          ? `La DGII rechazó esta nota y también ${laFactura}. Reemite la factura y después esta nota: ` +
            'la nueva se envía sola cuando la DGII acepte la factura nueva.'
          : `La DGII rechazó esta nota y también ${laFactura}: no hace falta otra nota de crédito.`;
      }
      return notaEsperaFactura(factura?.estado)
        ? `La DGII rechazó esta nota. Al reemitirla sale con un E34 nuevo, cuando la DGII acepte ${laFactura}.`
        : 'La DGII rechazó esta nota. Al reemitirla sale con un E34 nuevo.';
    case 'error_datos':
      if (devolucion) {
        if (facturaRechazada) {
          return `La DGII rechazó ${laFactura}, que es la que esta nota modifica: la nota no se envía todavía. ` +
            'Reemite la factura y luego pulsa Reintentar en esta nota: se envía sola cuando la DGII acepte la factura nueva.';
        }
        // Lo normal: la factura ya se reemitió y la nota quedó parada desde el rechazo.
        return notaEsperaFactura(factura?.estado)
          ? `Esta nota no se envió. Pulsa Reintentar: se envía sola cuando la DGII acepte ${laFactura}.`
          : 'Esta nota no se envió. Pulsa Reintentar para enviarla.';
      }
      return facturaRechazada
        ? `La DGII rechazó ${laFactura}, que es la que esta nota anula: la nota no se envía. ` +
          `Anula su número ante la DGII para cerrar el caso.`
        : 'No se pudo armar la nota de crédito. Cuando se corrija, se reintenta el envío.';
    case 'sin_cupo':
      return 'No había cupo para enviarla. Se puede reintentar cuando el plan lo permita.';
    case 'anulado':
      return facturaRechazada
        ? `La DGII rechazó ${laFactura}, así que esta nota no se envió: su número quedó anulado ante la DGII.`
        : 'Esta nota no se envió: su número quedó anulado ante la DGII.';
    default:
      return '';
  }
}

type VentaEmbebida = { cancelled_at?: string | null };

/**
 * Fila de ecf_documentos con su venta embebida: null en una nota de crédito (no
 * tiene sale_id). El cliente de Supabase tipa un embed sin esquema como lista
 * aunque sea muchos-a-uno, así que se acepta de las dos formas.
 */
export type FilaProblemaEcf = { estado: EcfEstado; sales?: VentaEmbebida | VentaEmbebida[] | null };

/** Cuántas de estas filas son un problema por resolver (ver `cuentaComoProblemaEcf`). */
export function contarProblemasEcf(filas: FilaProblemaEcf[]): number {
  return filas.filter((f) => {
    const venta = Array.isArray(f.sales) ? f.sales[0] : f.sales;
    return cuentaComoProblemaEcf(f.estado, !!venta?.cancelled_at);
  }).length;
}

export type ResultadoEcf = 'listo' | 'en_proceso' | 'con_problemas' | 'desconocido';

/**
 * Cómo quedó un comprobante después de reintentar, reemitir o reimprimir, para
 * decirle a quien pulsó el botón lo que de verdad pasó: "se sigue enviando" solo
 * vale mientras el servidor lo reintenta solo (por_enviar, enviando, recibido);
 * un rechazado, con error o sin cupo no avanza hasta que alguien lo resuelva.
 */
export function resultadoDeEcf(doc?: EcfDocumento | null): ResultadoEcf {
  if (!doc) return 'desconocido';
  if (ecfConProblema(doc.estado)) return 'con_problemas';
  if (doc.qrUrl) return 'listo';
  return doc.estado === 'por_enviar' || doc.estado === 'enviando' || doc.estado === 'recibido'
    ? 'en_proceso'
    : 'desconocido';
}

/** Se vuelve a enviar tal cual: faltaba un dato que ya se corrigió, o faltaba cupo. */
export function puedeReintentar(d: EcfDocumento): boolean {
  return d.estado === 'error_datos' || d.estado === 'sin_cupo';
}

/** La DGII lo rechazó: no se corrige, se emite uno nuevo que lo reemplaza. */
export function puedeReemitir(d: EcfDocumento): boolean {
  return d.estado === 'rechazado';
}

// ---------------------------------------------------------------------------
// Perfil → Facturación fiscal: secuencias E, certificado y corte de la serie B
// ---------------------------------------------------------------------------

/** Los siete tipos de comprobante que acepta `ncf_sequences_tipo_check`. */
export type TipoSecuencia = NcfType | 'nota_credito' | 'nota_debito' | 'compras';

/**
 * Prefijo de cada tipo en la serie E. Espeja `ncf_sequences_prefijo_e_check`:
 * una secuencia electrónica con otro prefijo la rechaza la base.
 */
export const TIPO_PREFIX_E: Record<TipoSecuencia, string> = {
  consumer: 'E32',
  fiscal: 'E31',
  nota_credito: 'E34',
  nota_debito: 'E33',
  regimen_especial: 'E44',
  gubernamental: 'E45',
  compras: 'E41',
};

/** Prefijo y número como los arma `assign_ncf`: 10 dígitos en la serie E, 8 en la B. */
export function formatearNcf(prefijo: string | null | undefined, numero: number, electronica: boolean): string {
  return `${prefijo ?? ''}${String(numero).padStart(electronica ? 10 : 8, '0')}`;
}

/** AAAA-MM-DD -> DD/MM/AAAA sin pasar por Date: así la zona horaria no corre el día. */
export function fechaDMA(fecha: string): string {
  const [y, m, d] = fecha.split('-');
  return `${d}/${m}/${y}`;
}

/** Con cuántos días de margen se avisa que el certificado digital está por vencer. */
export const CERTIFICADO_AVISO_DIAS = 30;

const MS_POR_DIA = 24 * 60 * 60 * 1000;

/**
 * Días que faltan desde `hoy` hasta `vence` (ambas AAAA-MM-DD); negativo si ya
 * venció, null si no hay fecha. Se calcula en UTC sobre las dos fechas, así que
 * no depende de la zona horaria ni del horario de verano.
 */
export function diasParaVencer(vence: string | null | undefined, hoy: string): number | null {
  if (!vence) return null;
  const dias = (Date.parse(`${vence}T00:00:00Z`) - Date.parse(`${hoy}T00:00:00Z`)) / MS_POR_DIA;
  return Number.isFinite(dias) ? Math.round(dias) : null;
}

/** ¿Faltan 30 días o menos (o ya venció)? Sin fecha no hay nada que avisar. */
export function certificadoPorVencer(vence: string | null | undefined, hoy: string): boolean {
  const dias = diasParaVencer(vence, hoy);
  return dias !== null && dias <= CERTIFICADO_AVISO_DIAS;
}

/**
 * Por qué ya no se puede cargar una secuencia B. Sin e-CF es el mismo texto del
 * error que lanza `assign_ncf` desde la fecha de corte (con la fecha en
 * DD/MM/AAAA). Con e-CF activo no hay nada que activar: solo se dice que las
 * secuencias nuevas son E. Si no se pudo leer la fecha, se dice sin ella.
 */
export function avisoSerieB(corte: string | null | undefined, ecfActiva = false): string {
  if (ecfActiva) {
    return corte
      ? `La serie B dejó de ser válida el ${fechaDMA(corte)}. Las secuencias nuevas son E.`
      : 'La serie B ya no es válida. Las secuencias nuevas son E.';
  }
  const cuando = corte ? ` el ${fechaDMA(corte)}` : '';
  return `La serie B dejó de ser válida${cuando}. Para emitir comprobantes hay que activar la facturación electrónica.`;
}

/**
 * ¿Hay que pedir la fecha de vencimiento al cargar la secuencia? En la serie E,
 * todos menos el E32 (consumo) y el E34 (nota de crédito) la llevan en el
 * comprobante. Espeja `ncf_sequences_vencimiento_e_check`.
 */
export function secuenciaExigeVencimiento(electronica: boolean, tipo: TipoSecuencia): boolean {
  return electronica && tipo !== 'consumer' && tipo !== 'nota_credito';
}

/** El mayor número de secuencia que cabe en un e-NCF (10 dígitos). Espeja `ncf_sequences_rango_e_check`. */
export const SECUENCIA_E_MAXIMA = 9_999_999_999;

/**
 * En Pruebas (TesteCF) la DGII no autoriza secuencias: según la documentación de
 * MSeller sirve cualquier número sin usar hasta el 20,000 de cada tipo, con este
 * vencimiento. Con otra fecha la DGII rechaza el E31 (código 145).
 */
export const TESTECF_VENCIMIENTO = '2028-12-31';
export const TESTECF_SECUENCIA_MAXIMA = 20_000;

// ---------------------------------------------------------------------------
// Panel de SellAlleS: configuración por empresa y resumen de la plataforma
// ---------------------------------------------------------------------------

/** Los tres entornos de MSeller: `https://ecf.api.mseller.app/{TesteCF|CerteCF|eCF}`. */
export type AmbienteEcf = 'TesteCF' | 'CerteCF' | 'eCF';

export const ECF_AMBIENTES: AmbienteEcf[] = ['TesteCF', 'CerteCF', 'eCF'];

export const ECF_AMBIENTE_NOMBRE: Record<AmbienteEcf, string> = {
  TesteCF: 'Pruebas',
  CerteCF: 'Certificación',
  eCF: 'Producción',
};

/** Estado de `ecf_config.estado`: solo cambia con `ecf_cambiar_estado`. */
export type EstadoEcfConfig = 'preparacion' | 'activa' | 'suspendida';

export const ECF_ESTADO_CONFIG_NOMBRE: Record<EstadoEcfConfig, string> = {
  preparacion: 'En preparación',
  activa: 'Activa',
  suspendida: 'Suspendida',
};

/** Desde qué % del cupo mensual el resumen lo pone en rojo. */
export const CUPO_AVISO_PCT = 80;

/**
 * % del cupo que lleva usado (sin redondear: 79,6 % no es 80 %). Un cupo en 0
 * no deja usar nada: con uso está agotado, sin uso no hay nada que avisar.
 */
export function porcentajeDeUso(usado: number, cupo: number): number {
  if (!(cupo > 0)) return usado > 0 ? 100 : 0;
  return (usado / cupo) * 100;
}

/** El mayor % de uso entre los dos cupos de la empresa (comprobantes y requests); con él se ordena el resumen. */
export function mayorUsoDeCupo(
  comprobantes: number,
  cupoComprobantes: number,
  requests: number,
  cupoRequests: number,
): number {
  return Math.max(porcentajeDeUso(comprobantes, cupoComprobantes), porcentajeDeUso(requests, cupoRequests));
}

/** ¿Ya va por el 80 % del cupo o más? */
export function cupoPorAgotarse(pct: number): boolean {
  return pct >= CUPO_AVISO_PCT;
}

// ── Aviso de cupo para el administrador de la empresa ──────────────────────

/** Lo que devuelve `ecf_cupo_del_mes()`: el uso del mes de la empresa actual. */
export interface CupoEcfMes {
  comprobantes: number;
  cupo_comprobantes: number;
  /** El mayor % entre comprobantes y llamadas a la API (MSeller corta con el que se acabe primero). */
  uso_pct: number;
  /** Documentos vigentes que ya se quedaron sin salir por falta de cupo. */
  sin_cupo: number;
  /** Día 1 del mes en UTC ('YYYY-MM-DD'), cuando reinicia el cupo. */
  periodo: string;
}

export interface AvisoCupoEcf {
  /** 'agotado': ya no salen comprobantes. 'por_agotarse': todavía salen, pero falta poco. */
  nivel: 'por_agotarse' | 'agotado';
  usados: number;
  cupo: number;
  /** Comprobantes que se quedaron sin salir (solo cuenta en 'agotado'). */
  pendientes: number;
  /** Cuándo reinicia el cupo: el día 1 del mes siguiente, 00:00 UTC. */
  renueva: Date;
  /** Al ritmo del mes, cuándo se acabaría; null si ya se acabó o no se acaba antes de renovarse. */
  agotaAprox: Date | null;
}

/** Desde qué % se avisa aunque el ritmo no lo pida. */
export const CUPO_AVISO_ADMIN_PCT = 80;
/** Desde qué % se avisa si, al ritmo del mes, el cupo se acabaría antes de renovarse. */
export const CUPO_AVISO_RITMO_PCT = 50;
/** Días del mes que tienen que haber pasado para que el ritmo sea creíble. */
const DIAS_MIN_PARA_RITMO = 3;

/**
 * Si hay que avisar al administrador y de qué. Se avisa:
 *  - 'agotado' si ya hay comprobantes sin salir o el uso llegó al 100 %;
 *  - 'por_agotarse' desde el 80 %, o desde el 50 % si al ritmo del mes el cupo
 *    se acabaría antes del día 1 (y ya pasaron unos días, para que el ritmo
 *    no sea el de una sola mañana).
 */
export function avisoDeCupoEcf(c: CupoEcfMes | null | undefined, ahora: Date): AvisoCupoEcf | null {
  if (!c) return null;
  const pct = Number(c.uso_pct) || 0;
  const [y, m] = c.periodo.slice(0, 10).split('-').map(Number);
  const inicio = Date.UTC(y, m - 1, 1);
  const renueva = new Date(Date.UTC(y, m, 1));
  const base = { usados: c.comprobantes, cupo: c.cupo_comprobantes, pendientes: c.sin_cupo, renueva };

  if (c.sin_cupo > 0 || pct >= 100) return { nivel: 'agotado', ...base, agotaAprox: null };

  const transcurrido = ahora.getTime() - inicio;
  let agotaAprox: Date | null = null;
  if (pct > 0 && transcurrido >= DIAS_MIN_PARA_RITMO * 86_400_000) {
    const cuando = inicio + transcurrido * (100 / pct);
    if (cuando < renueva.getTime()) agotaAprox = new Date(cuando);
  }

  if (pct >= CUPO_AVISO_ADMIN_PCT || (pct >= CUPO_AVISO_RITMO_PCT && agotaAprox)) {
    return { nivel: 'por_agotarse', ...base, agotaAprox };
  }
  return null;
}

/** Atributo que ReceiptEcf pone en su bloque: "cargando" mientras dibuja el QR,
 *  "listo" cuando ya está, "error" si no se pudo. */
export const ECF_QR_ATRIBUTO = 'data-ecf-qr';

/** El QR del ticket se dibuja después de montar el recibo (la librería se
 *  importa al vuelo). Si el PDF o la impresión salen antes, salen sin QR. Esto
 *  espera a que ningún QR siga "cargando" dentro de `raiz`, como mucho
 *  `limiteMs`: pasado ese tiempo se sigue igual, porque un ticket sin QR es
 *  mejor que uno que no sale. Devuelve si alcanzó a estar listo. */
export async function esperarQrEcf(
  raiz: Pick<ParentNode, 'querySelector'> | null | undefined,
  limiteMs = 3000,
  cadaMs = 50,
): Promise<boolean> {
  if (!raiz) return true;
  const selector = `[${ECF_QR_ATRIBUTO}="cargando"]`;
  const inicio = Date.now();
  while (raiz.querySelector(selector)) {
    if (Date.now() - inicio >= limiteMs) return false;
    await new Promise((listo) => setTimeout(listo, cadaMs));
  }
  return true;
}

/** Qué nota de crédito sale al anular una venta, para avisarlo antes. Sigue la
 *  misma regla que `annul_sale`: depende del comprobante de la venta, no de
 *  `companies.ncf_enabled` (una empresa con e-CF puede tenerlo apagado, y una
 *  que apagó los NCF sigue anulando sus ventas con B con una B04). Un e-CF
 *  rechazado se anula sin nota: la DGII nunca lo aceptó. */
export function avisoNotaAlAnular(ncf: string | null | undefined, estadoEcf: EcfEstado | null | undefined): string {
  if (!ncf) return '';
  if (!esEcf(ncf)) {
    return ' Se emitirá una nota de crédito (B04) que referencia el NCF original: necesitas una secuencia B04 activa.';
  }
  if (estadoEcf === 'rechazado') return '';
  const nota = ' Se emitirá una nota de crédito electrónica (E34) que referencia el e-NCF original.';
  return notaEsperaFactura(estadoEcf)
    ? `${nota} La DGII todavía no ha aceptado ese e-NCF: la nota se enviará cuando lo acepte.`
    : nota;
}

/**
 * La prueba de conexión salió bien (MSeller aceptó la cuenta y la API key)
 * pero no quedó marcada: dice por qué, para no confundirlo con un fallo.
 * `ambienteEnUso` es null cuando la empresa todavía no tiene datos del emisor.
 */
export function avisoPruebaSinMarca(
  ambiente: AmbienteEcf,
  ambienteEnUso: AmbienteEcf | null,
): { titulo: string; descripcion: string } {
  const nombre = (a: AmbienteEcf) => `${ECF_AMBIENTE_NOMBRE[a]} (${a})`;
  const titulo = 'La cuenta y la API key funcionan';
  if (!ambienteEnUso) {
    return {
      titulo,
      descripcion:
        'Falta guardar los datos del emisor (RNC, razón social y dirección) en esta ventana. ' +
        'Después vuelve a probar la conexión para que quede marcada.',
    };
  }
  if (ambienteEnUso !== ambiente) {
    return {
      titulo,
      descripcion: `Pero ${nombre(ambiente)} no es el ambiente en uso de la empresa, que es ${nombre(ambienteEnUso)}: probarlo no cuenta para activarla.`,
    };
  }
  return { titulo, descripcion: 'La conexión no quedó marcada. Cierra esta ventana, ábrela de nuevo y vuelve a probar.' };
}

// La DGII acepta hasta 2 decimales en la cantidad de cada línea del e-CF
// (CantidadItem). Con 3 (2.375 lb) MSeller rechaza el documento con
// CANTIDAD_ITEM_DECIMAL_OVERFLOW y el e-NCF queda gastado: el cobro lo detecta
// antes y ofrece redondear.
export const ECF_DECIMALES_CANTIDAD = 2;

/** ¿La cantidad tiene más decimales de los que acepta el e-CF? Tolera el ruido de coma flotante (1.1 + 2.2). */
export function cantidadExcedeDecimalesEcf(cantidad: number): boolean {
  const escalada = cantidad * 10 ** ECF_DECIMALES_CANTIDAD;
  return Math.abs(escalada - Math.round(escalada)) > 1e-6;
}

/** La cantidad redondeada a los decimales que acepta el e-CF. */
export function redondearCantidadEcf(cantidad: number): number {
  const factor = 10 ** ECF_DECIMALES_CANTIDAD;
  return Math.round((cantidad + Number.EPSILON) * factor) / factor;
}
