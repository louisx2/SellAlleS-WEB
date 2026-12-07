// Los totales que se cobran y se guardan en una venta, a partir de los que
// calcula el carrito. Lógica pura con solo `import type`: las pruebas
// (`scripts/tests/totales-venta.test.mjs`) cargan este archivo con Node.
import type { CartItem, NcfType, Sale } from './types';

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

/** Propina en centavos enteros: 10 % de la base (en centavos), medio centavo hacia arriba.
 *  Entero puro: floor((c + 5) / 10), sin multiplicar decimales (0.1 no es exacto). */
const propinaDeLaBase = (base: number) => Math.floor((Math.round(centavos(base) * 100) + 5) / 10) / 100;

/**
 * Totales de un pedido de restaurante con la propina legal. `bruto` es el precio
 * cobrado por la cantidad de cada línea, tal como lo suma el carrito.
 *
 * REGLA, copiada tal cual para el e-CF en supabase/functions/_shared/ecf/armar.ts (Deno no
 * importa `src/`): si cambias una, cambia la otra. `centavos` = redondeo a 2 decimales.
 * brutoTotal = suma de todos los `bruto`; brutoGravado = suma de los de líneas con ITBIS.
 * La propina = 10 % de su base, calculada en centavos enteros: base a centavos,
 * propinaCentavos = floor((baseCentavos + 5) / 10) (medio centavo hacia arriba).
 *
 * 1. Propina aparte, ITBIS aparte (`itbisIncluido` false): lo mismo que el carrito y
 *    totalesDeLaVenta hoy. itbisAmount = centavos(brutoGravado × 0.18);
 *    subtotal = centavos(brutoTotal); base de la propina = subtotal;
 *    total = centavos(brutoTotal + itbisAmount) + propina.
 * 2. Propina aparte, ITBIS incluido: itbisAmount = centavos(brutoGravado × 0.18 / 1.18);
 *    subtotal = centavos(brutoTotal − itbisAmount); base de la propina = subtotal;
 *    total = centavos(brutoTotal) + propina.
 * 3. Propina incluida (exige ITBIS incluido; si no, lanza Error): baseGravada =
 *    brutoGravado / 1.28; baseExenta = (brutoTotal − brutoGravado) / 1.10;
 *    itbisAmount = centavos(baseGravada × 0.18); base de la propina = baseGravada +
 *    baseExenta (a centavos); total = centavos(brutoTotal);
 *    subtotal = total − itbisAmount − propina (en centavos enteros).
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
    const propinaLegal = propinaDeLaBase(baseGravada + baseExenta);
    const total = centavos(brutoTotal);
    const subtotal = (Math.round(total * 100) - Math.round(itbisAmount * 100) - Math.round(propinaLegal * 100)) / 100;
    return { subtotal, itbisAmount, propinaLegal, total };
  }

  const itbisAmount = centavos(o.itbisIncluido
    ? (brutoGravado * ITBIS_TASA) / (1 + ITBIS_TASA)
    : brutoGravado * ITBIS_TASA);
  const subtotal = centavos(o.itbisIncluido ? brutoTotal - itbisAmount : brutoTotal);
  const propinaLegal = propinaDeLaBase(subtotal);
  const antesDePropina = o.itbisIncluido ? centavos(brutoTotal) : centavos(brutoTotal + itbisAmount);
  const total = (Math.round(antesDePropina * 100) + Math.round(propinaLegal * 100)) / 100;
  return { subtotal, itbisAmount, propinaLegal, total };
}

/** ITBIS que lleva dentro un precio: con ITBIS incluido, y también con el 10 % de ley. */
export const itbisDentroDelPrecio = (monto: number, conPropina: boolean) =>
  (monto * ITBIS_TASA) / (1 + ITBIS_TASA + (conPropina ? PROPINA_TASA : 0));

/**
 * En una venta ya hecha, ¿el 10 % venía dentro del precio de las líneas? La venta no lo
 * guarda: con ITBIS incluido, lo estaba si las líneas ya suman el total. Misma regla que
 * `propinaIncluidaEnLineas` del e-CF (supabase/functions/_shared/ecf/armar.ts).
 */
export function propinaDentroDelPrecio(
  venta: Pick<Sale, 'itbisIncluded' | 'propinaLegal' | 'total'>
    & { items: { quantity: number; customPrice?: number; product: { price: number } }[] },
): boolean {
  if (!venta.itbisIncluded || !venta.propinaLegal) return false;
  const bruto = venta.items.reduce((s, i) => s + (i.customPrice ?? i.product.price) * i.quantity, 0);
  return Math.abs(Math.round(bruto * 100) - Math.round(venta.total * 100)) <= 1;
}

/** Las líneas de una venta para calcular la ganancia: si el 10 % de ley venía dentro del
 *  precio, con el precio sin él (la propina no es del negocio). Si no, tal cual. */
export function lineasSinPropina(venta: Sale): CartItem[] {
  const items = venta.items ?? [];
  if (!propinaDentroDelPrecio({ ...venta, items })) return items;
  const conItbis = (1 + ITBIS_TASA) / (1 + ITBIS_TASA + PROPINA_TASA);
  const exenta = 1 / (1 + PROPINA_TASA);
  return items.map((i) => ({
    ...i, customPrice: (i.customPrice ?? i.product.price) * (i.product.itbis ? conItbis : exenta),
  }));
}

/** Una línea del carrito: el precio cobrado por la cantidad, y si lleva ITBIS. */
export interface LineaDelCarrito {
  bruto: number;
  itbis: boolean;
}

export interface AjustesDelCarrito {
  itbisIncluido: boolean;
  /** Propina legal del pedido que se cobra (`Cart.propinaLegal`); sin ella, una venta normal. */
  propina?: { incluida: boolean };
}

/** El 10 % incluido no se puede desglosar sin ITBIS incluido. Pasa con un carrito
 *  guardado mientras carga la sucursal, o si se abre en otra: se calcula sin propina
 *  en vez de romper la pantalla. Ese total no es el del pedido, así que no se cobra. */
export const propinaSinDesglosar = (a: AjustesDelCarrito) => !!a.propina?.incluida && !a.itbisIncluido;

const llevaPropina = (a: AjustesDelCarrito) => !!a.propina && !propinaSinDesglosar(a);

/** Los totales que muestra el carrito del POS. Sin propina van sin redondear a
 *  centavos (los redondea `totalesDeCobro`), como siempre. */
export function totalesDelCarrito(lineas: LineaDelCarrito[], a: AjustesDelCarrito): TotalesConPropina {
  if (llevaPropina(a)) {
    return totalesConPropina(lineas, { itbisIncluido: a.itbisIncluido, propinaIncluida: a.propina!.incluida });
  }
  // Mismo redondeo que `round2` de utils.ts: es el de las ventas ya guardadas y el
  // que repite el e-CF (armar.ts).
  const round2 = (n: number) => Math.round(n * 100) / 100;
  const brutoTotal = lineas.reduce((s, l) => s + l.bruto, 0) || 0;
  const brutoGravado = lineas.reduce((s, l) => (l.itbis ? s + l.bruto : s), 0) || 0;
  // ITBIS incluido: el impuesto vive dentro del precio (base = precio / 1.18) y el
  // total no cambia. Excluido: el impuesto se suma encima del precio.
  const itbisAmount = a.itbisIncluido
    ? round2((brutoGravado * ITBIS_TASA) / (1 + ITBIS_TASA))
    : round2(brutoGravado * ITBIS_TASA);
  return {
    subtotal: a.itbisIncluido ? round2(brutoTotal - itbisAmount) : brutoTotal,
    itbisAmount,
    propinaLegal: 0,
    total: a.itbisIncluido ? brutoTotal : brutoTotal + itbisAmount,
  };
}

/** Lo que se cobra y se guarda en la venta, a centavos. Exenta de ITBIS (E44/B14), la
 *  propina se calcula igual sobre la base: el 10 % es del consumo, no del impuesto. */
export function totalesDeCobro(lineas: LineaDelCarrito[], a: AjustesDelCarrito, exenta: boolean): TotalesConPropina {
  if (llevaPropina(a)) {
    return totalesDelCarrito(exenta ? lineas.map((l) => ({ ...l, itbis: false })) : lineas, a);
  }
  const carrito = totalesDelCarrito(lineas, a);
  return { ...totalesDeLaVenta({ ...carrito, itbisIncluded: a.itbisIncluido }, exenta), propinaLegal: 0 };
}
