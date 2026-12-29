// Comprobante de Compras (E41): lo que la empresa emite cuando recibe un artículo de
// una persona que no es contribuyente. Aquí está lo puro: cuánto ITBIS lleva, a quién
// le toca y cuándo se avisa de los pendientes.
//
// La base repite las cuentas (`compra_calcular`, `compra_situacion`) y rechaza la venta
// si no coinciden: si cambias algo aquí, cámbialo allá. Node carga este archivo quitando
// los tipos: solo puede tener `import type`.

import type { TradeInDraft } from './parte-de-pago';
import type { RespuestaRnc } from './rnc';

/** Qué hace la empresa con el ITBIS que tiene que retener:
 *  - `empresa`: lo asume ella, aparte de lo acordado (de fábrica);
 *  - `descuento`: sale de lo acordado, y al cliente se le reconoce el resto;
 *  - `sin_itbis`: no lo aplica. */
export type ReglaItbis = 'empresa' | 'descuento' | 'sin_itbis';

/** Qué se sabe de quien entrega. `no_aplica`: la empresa no emite comprobantes. */
export type SituacionDgii = 'no_aplica' | 'consultando' | 'contribuyente' | 'no_registrado' | 'sin_respuesta';

export type CompraCalculada = { base: number; itbis: number; total: number; reconocido: number };

const ITBIS = 0.18;
const centavos = (n: number) => Math.round(n * 100);

export function calcularCompra(acordado: number, regla: ReglaItbis, exento: boolean): CompraCalculada {
  const a = centavos(acordado);
  let base = a;
  let itbis = 0;
  if (!exento && regla === 'empresa') itbis = Math.round((a * 18) / 100);
  if (!exento && regla === 'descuento') {
    // El ITBIS es lo que sobra: así la base y el ITBIS suman siempre lo acordado.
    base = Math.round(a / (1 + ITBIS));
    itbis = a - base;
  }
  return { base: base / 100, itbis: itbis / 100, total: (base + itbis) / 100, reconocido: base / 100 };
}

/** La regla para esta persona; null = no lleva comprobante, y no se le descuenta nada.
 *  Sin respuesta de la DGII no se descuenta: podría resultar que no correspondía. */
export function reglaQueAplica(regla: ReglaItbis, situacion: SituacionDgii): ReglaItbis | null {
  if (situacion === 'no_registrado') return regla;
  if (situacion === 'sin_respuesta') return regla === 'descuento' ? 'empresa' : regla;
  return null;
}

/** Los artículos como se cobran: `value` es lo reconocido y `agreedValue`, lo que se escribió. */
export function aplicarRegla(
  items: TradeInDraft[],
  o: { regla: ReglaItbis; situacion: SituacionDgii; tiposExentos: Set<string> },
): TradeInDraft[] {
  const regla = reglaQueAplica(o.regla, o.situacion);
  return items.map((i) => ({
    ...i,
    agreedValue: i.value,
    value: regla ? calcularCompra(i.value, regla, !!i.typeId && o.tiposExentos.has(i.typeId)).reconocido : i.value,
  }));
}

/** Lo que se espera a la DGII en el cobro antes de seguir sin ella. */
export const ESPERA_DGII_MS = 8000;

/** Qué dice la DGII de una cédula. Sin respuesta a tiempo, o con un dato vencido
 *  (`desactualizado`), es `sin_respuesta`, igual que en la base. */
export async function situacionDeDgii(consulta: Promise<RespuestaRnc>, ms = ESPERA_DGII_MS): Promise<SituacionDgii> {
  let reloj: ReturnType<typeof setTimeout> | undefined;
  try {
    const r = await Promise.race([
      consulta,
      new Promise<null>((listo) => { reloj = setTimeout(() => listo(null), ms); }),
    ]);
    if (!r || !r.ok) return 'sin_respuesta';
    if (!r.encontrado) return 'no_registrado';
    return r.desactualizado ? 'sin_respuesta' : 'contribuyente';
  } catch {
    return 'sin_respuesta';
  } finally {
    clearTimeout(reloj);
  }
}

/** Lo que se le dice al cajero de quien entrega el artículo. `hayNumeros` null: todavía no se sabe. */
export function avisoDeEntrega(
  situacion: SituacionDgii,
  o: { ecfActiva: boolean; hayNumeros: boolean | null },
): { tono: 'ok' | 'aviso'; texto: string } | null {
  switch (situacion) {
    case 'contribuyente':
      return { tono: 'aviso', texto: 'Esta persona está registrada en la DGII: le toca a ella darte su factura. Pídesela.' };
    case 'sin_respuesta':
      return { tono: 'aviso', texto: 'La DGII no respondió. Puedes cobrar: el comprobante queda pendiente en Recibidos.' };
    case 'no_registrado':
      if (!o.ecfActiva) {
        return { tono: 'aviso', texto: 'Tu empresa no tiene activa la facturación electrónica. Puedes cobrar: el comprobante queda pendiente en Recibidos.' };
      }
      return o.hayNumeros === false
        ? { tono: 'aviso', texto: 'No quedan números de comprobante de compra. Puedes cobrar: queda pendiente en Recibidos.' }
        : { tono: 'ok', texto: 'No es contribuyente: el comprobante de compra lo emitimos nosotros.' };
    default:
      return null;
  }
}

/** Cómo empieza el error de la base cuando la regla o la DGII cambiaron con el cobro abierto. */
export const CAMBIO_DE_CALCULO = 'El cálculo del ITBIS cambió';

/** El aviso de los pendientes: los de otro mes, siempre; los de este, desde el día 25.
 *  `operados` son las fechas de las operaciones y `hoy` la de la empresa (AAAA-MM-DD). */
export function avisoDePendientes(operados: string[], hoy: string): string | null {
  const mes = hoy.slice(0, 7);
  const viejos = operados.filter((d) => d.slice(0, 7) < mes).length;
  const n = viejos || (Number(hoy.slice(8, 10)) >= 25 ? operados.length : 0);
  if (n === 0) return null;
  const uno = n === 1;
  const cuantos = `Tienes ${n} ${uno ? 'comprobante de compra pendiente' : 'comprobantes de compra pendientes'}`;
  const resuelve = uno ? 'Resuélvelo' : 'Resuélvelos';
  return viejos
    ? `${cuantos} de un mes anterior. ${resuelve} y ${uno ? 'consúltalo' : 'consúltalos'} con tu contador.`
    : `${cuantos}. ${resuelve} antes de fin de mes.`;
}
