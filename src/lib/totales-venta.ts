// Los totales que se cobran y se guardan en una venta, a partir de los que
// calcula el carrito. Lógica pura con solo `import type`: las pruebas
// (`scripts/tests/totales-venta.test.mjs`) cargan este archivo con Node.
import type { NcfType } from './types';

const centavos = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

/**
 * Una venta con comprobante de régimen especial (E44 o B14: zonas francas y
 * demás regímenes) va exenta de ITBIS. La DGII no acepta un E44 con líneas
 * gravadas (MSeller lo rechaza con INDICADOR_FACTURACION_NOT_ALLOWED_FOR_TYPE).
 * Sin comprobante el tipo del cliente no cuenta: la venta lleva ITBIS como siempre.
 */
export function ventaExentaDeItbis(conComprobante: boolean, ncfType?: NcfType | null): boolean {
  return conComprobante && ncfType === 'regimen_especial';
}

export interface TotalesVenta {
  subtotal: number;
  itbisAmount: number;
  total: number;
}

/**
 * Lo que se cobra: los totales del carrito redondeados a centavos (con
 * cantidades decimales el carrito da 133.1225 y se guarda 133.12), o, si la
 * venta va exenta, la suma bruta de las líneas sin ITBIS. Con ITBIS incluido el
 * precio de la góndola no cambia: la venta exenta se cobra igual, sin desglosar.
 */
export function totalesDeLaVenta(
  carrito: TotalesVenta & { itbisIncluded: boolean },
  exenta: boolean,
): TotalesVenta {
  if (exenta) {
    const bruto = centavos(carrito.itbisIncluded ? carrito.total : carrito.subtotal);
    return { subtotal: bruto, itbisAmount: 0, total: bruto };
  }
  return {
    subtotal: centavos(carrito.subtotal),
    itbisAmount: centavos(carrito.itbisAmount),
    total: centavos(carrito.total),
  };
}

/** Propina legal (Ley 16-92): 10 % sobre el consumo, sin ITBIS. */
export const PROPINA_TASA = 0.10;
const ITBIS_TASA = 0.18;

export interface TotalesConPropina extends TotalesVenta {
  propinaLegal: number;
}

/**
 * Totales de un pedido de restaurante con la propina legal. `bruto` es el precio
 * cobrado por la cantidad de cada línea, tal como lo suma el carrito.
 * - Propina aparte: igual que el carrito (ITBIS sobre la suma gravada sin
 *   redondear, incluido o no según `itbisIncluido`) más el 10 % del subtotal.
 * - Propina incluida (exige ITBIS incluido): la línea gravada trae ITBIS y 10 %
 *   (base = bruto / 1.28); la exenta solo el 10 % (base = bruto / 1.10).
 */
export function totalesConPropina(
  lineas: { bruto: number; itbis: boolean }[],
  o: { itbisIncluido: boolean; propinaIncluida: boolean },
): TotalesConPropina {
  if (o.propinaIncluida && !o.itbisIncluido) {
    throw new Error('El 10 % incluido exige precios con ITBIS incluido.');
  }
  const brutoTotal = lineas.reduce((s, l) => s + l.bruto, 0);
  const brutoGravado = lineas.reduce((s, l) => (l.itbis ? s + l.bruto : s), 0);

  if (o.propinaIncluida) {
    const baseGravada = brutoGravado / (1 + ITBIS_TASA + PROPINA_TASA);
    const baseExenta = (brutoTotal - brutoGravado) / (1 + PROPINA_TASA);
    const itbisAmount = centavos(baseGravada * ITBIS_TASA);
    const propinaLegal = centavos((baseGravada + baseExenta) * PROPINA_TASA);
    const total = centavos(brutoTotal);
    return { subtotal: centavos(total - itbisAmount - propinaLegal), itbisAmount, propinaLegal, total };
  }

  const itbisAmount = centavos(o.itbisIncluido
    ? (brutoGravado * ITBIS_TASA) / (1 + ITBIS_TASA)
    : brutoGravado * ITBIS_TASA);
  const subtotal = centavos(o.itbisIncluido ? brutoTotal - itbisAmount : brutoTotal);
  const propinaLegal = centavos(subtotal * PROPINA_TASA);
  const total = centavos(o.itbisIncluido ? brutoTotal + propinaLegal : subtotal + itbisAmount + propinaLegal);
  return { subtotal, itbisAmount, propinaLegal, total };
}
