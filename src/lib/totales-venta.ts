// Los totales que se cobran y se guardan en una venta, a partir de los que
// calcula el carrito. Lógica pura con solo `import type`: las pruebas
// (`scripts/tests/totales-venta.test.mjs`) cargan este archivo con Node.
import type { CartItem, NcfType, PropinaDeLinea, Sale } from './types';

const centavos = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

/** El bruto de una línea (cantidad con 3 decimales × precio con 2) a centavos, medio centavo hacia
 *  arriba como el `round` de la base: 4.915 × 443 en coma flotante queda un pelo por debajo de
 *  2177.345 y tiene que dar 2177.35. */
const brutoEnCentavos = (n: number) => Math.round(Math.round(n * 1e5) / 1e3) / 100;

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
 * REGLA, copiada en tres sitios que no pueden importarse entre sí: esta (src/lib/totales-venta.ts),
 * la del e-CF (supabase/functions/_shared/ecf/armar.ts, Deno no importa `src/`) y la de las
 * devoluciones (la función SQL `_totales_nota`, supabase/migrations/20261226100000_propina_por_linea.sql):
 * si cambias una, cambia las otras dos. `centavos` = redondeo a 2 decimales.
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

/**
 * Totales con el 10 % de ley decidido línea por línea (`propina`; sin ella = `no`), como en una
 * habitación de hotel con consumo del restaurante. Con todas las líneas en el mismo modo es la
 * cuenta de siempre. Si alguna línea lo lleva, el bruto de cada una se redondea a centavos antes de
 * sumar, como lo comprueba la base al vender (`_hotel_revisar_venta`) y al devolver
 * (`_devolucion_calcular`). El e-CF suma sin redondear y tolera un centavo.
 * REGLA de la mezcla (misma nota de los tres sitios que en `totalesConPropina`):
 * N = no, A = aparte, I = incluida; `g` gravado, `e` exento.
 *
 *   ITBIS incluido: itbis = centavos((gN + gA) × 0.18 / 1.18 + gI / 1.28 × 0.18); baseA = gA / 1.18 + eA
 *   ITBIS aparte:   itbis = centavos((gN + gA) × 0.18);  baseA = gA + eA;  `I` no se admite
 *   baseI = gI / 1.28 + eI / 1.10
 *   propina = 10 % de baseA + 10 % de baseI (cada uno como en `totalesConPropina`)
 *   total = centavos(bruto) [incluido] o centavos(bruto + itbis) [aparte], + 10 % de baseA
 *   subtotal = total − itbis − propina
 */
export function totalesPorLinea(delCarrito: LineaDelCarrito[], o: { itbisIncluido: boolean }): TotalesConPropina {
  const modos = new Set<PropinaDeLinea>(delCarrito.map((l) => l.propina ?? 'no'));
  if (modos.has('incluida') && !o.itbisIncluido) {
    throw new Error('El 10 % incluido exige precios con ITBIS incluido.');
  }
  if (!modos.has('aparte') && !modos.has('incluida')) return totalesSinPropina(delCarrito, o.itbisIncluido);

  const lineas = delCarrito.map((l) => ({ ...l, bruto: brutoEnCentavos(l.bruto) }));
  if (modos.size === 1) {
    return totalesConPropina(lineas, { itbisIncluido: o.itbisIncluido, propinaIncluida: modos.has('incluida') });
  }

  let bruto = 0;
  const gravado: Record<PropinaDeLinea, number> = { no: 0, aparte: 0, incluida: 0 };
  const exento: Record<PropinaDeLinea, number> = { no: 0, aparte: 0, incluida: 0 };
  for (const l of lineas) {
    bruto += l.bruto;
    (l.itbis ? gravado : exento)[l.propina ?? 'no'] += l.bruto;
  }

  const gravadoSinIncluida = gravado.no + gravado.aparte;
  const itbisAmount = centavos(o.itbisIncluido
    ? (gravadoSinIncluida * ITBIS_TASA) / (1 + ITBIS_TASA) + (gravado.incluida / (1 + ITBIS_TASA + PROPINA_TASA)) * ITBIS_TASA
    : gravadoSinIncluida * ITBIS_TASA);
  const baseAparte = (o.itbisIncluido ? gravado.aparte / (1 + ITBIS_TASA) : gravado.aparte) + exento.aparte;
  const baseIncluida = gravado.incluida / (1 + ITBIS_TASA + PROPINA_TASA) + exento.incluida / (1 + PROPINA_TASA);
  const propinaAparte = propinaDeLaBase(baseAparte);
  const antesDePropina = o.itbisIncluido ? centavos(bruto) : centavos(bruto + itbisAmount);
  const enteros = (n: number) => Math.round(n * 100);
  const propina = enteros(propinaAparte) + enteros(propinaDeLaBase(baseIncluida));
  const total = enteros(antesDePropina) + enteros(propinaAparte);
  return {
    subtotal: (total - enteros(itbisAmount) - propina) / 100,
    itbisAmount,
    propinaLegal: propina / 100,
    total: total / 100,
  };
}

/** ITBIS que lleva dentro un precio: con ITBIS incluido, y también con el 10 % de ley. */
export const itbisDentroDelPrecio = (monto: number, conPropina: boolean) =>
  (monto * ITBIS_TASA) / (1 + ITBIS_TASA + (conPropina ? PROPINA_TASA : 0));

type LineaVendida = { quantity: number; customPrice?: number; propina?: PropinaDeLinea; product: { price: number } };
type VentaHecha = Pick<Sale, 'itbisIncluded' | 'propinaLegal' | 'total'> & { items: LineaVendida[] };

/**
 * En una venta ya hecha, ¿el 10 % venía dentro del precio? De una línea (`item`) o de la venta.
 * Si la venta trae el dato en alguna línea (sale_items.propina), mandan las líneas: la línea
 * sin él cuenta como `no`, y la venta entera lo tiene dentro si ninguna lo lleva `aparte`.
 * Sin dato se deduce: con ITBIS incluido, lo estaba si las líneas ya suman el total. Misma
 * regla que `propinaIncluidaEnLineas` del e-CF (supabase/functions/_shared/ecf/armar.ts).
 */
export function propinaDentroDelPrecio(venta: VentaHecha, item?: LineaVendida): boolean {
  if (item?.propina != null) return item.propina === 'incluida';
  if (venta.items.some((i) => i.propina != null)) {
    return !item && !!venta.propinaLegal && !venta.items.some((i) => i.propina === 'aparte');
  }
  if (!venta.itbisIncluded || !venta.propinaLegal) return false;
  const bruto = venta.items.reduce((s, i) => s + (i.customPrice ?? i.product.price) * i.quantity, 0);
  return Math.abs(Math.round(bruto * 100) - Math.round(venta.total * 100)) <= 1;
}

/**
 * El 10 % de la venta que no está dentro de los precios de sus líneas (0 si no hay), para
 * sumarlo debajo de ellas. Con dato por línea es el de las `aparte`: la propina entera si no hay
 * ninguna `incluida`; si las hay (precios con ITBIS dentro), el total menos la suma de las líneas,
 * cada una a centavos como en `totalesPorLinea`.
 */
export function propinaFueraDelPrecio(venta: VentaHecha): number {
  const propina = venta.propinaLegal ?? 0;
  if (!propina || propinaDentroDelPrecio(venta)) return 0;
  if (!venta.items.some((i) => i.propina === 'incluida')) return propina; // también las ventas sin dato
  const bruto = venta.items.reduce((s, i) => s + brutoEnCentavos((i.customPrice ?? i.product.price) * i.quantity), 0);
  return (Math.round(centavos(venta.total) * 100) - Math.round(centavos(bruto) * 100)) / 100;
}

/** El ITBIS que se imprime en la línea de una venta: sobre lo cobrado, hacia dentro del
 *  precio si la venta lo trae incluido. */
export function itbisDeLaLinea(venta: VentaHecha, item: LineaVendida & { product: { itbis: boolean } }): number {
  if (!item.product.itbis) return 0;
  const cobrado = (item.customPrice ?? item.product.price) * item.quantity;
  return venta.itbisIncluded
    ? itbisDentroDelPrecio(cobrado, propinaDentroDelPrecio(venta, item))
    : cobrado * ITBIS_TASA;
}

/** Las líneas de una venta para calcular la ganancia: a la que lleva el 10 % de ley dentro
 *  del precio, con el precio sin él (la propina no es del negocio). Las demás, tal cual. */
export function lineasSinPropina(venta: Sale): CartItem[] {
  const items = venta.items ?? [];
  const dentro = items.map((i) => propinaDentroDelPrecio({ ...venta, items }, i));
  if (!dentro.includes(true)) return items;
  const conItbis = (1 + ITBIS_TASA) / (1 + ITBIS_TASA + PROPINA_TASA);
  const exenta = 1 / (1 + PROPINA_TASA);
  return items.map((i, n) => (dentro[n]
    ? { ...i, customPrice: (i.customPrice ?? i.product.price) * (i.product.itbis ? conItbis : exenta) }
    : i));
}

/** Una línea del carrito: el precio cobrado por la cantidad, y si lleva ITBIS. */
export interface LineaDelCarrito {
  bruto: number;
  itbis: boolean;
  /** El 10 % de esta línea (`CartItem.propina`). Si alguna lo trae, manda sobre `AjustesDelCarrito.propina`. */
  propina?: PropinaDeLinea;
}

export interface AjustesDelCarrito {
  itbisIncluido: boolean;
  /** Propina legal del pedido que se cobra (`Cart.propinaLegal`); sin ella, una venta normal. */
  propina?: { incluida: boolean };
}

/** El 10 % incluido no se puede desglosar sin ITBIS incluido. Pasa con un carrito
 *  guardado mientras carga la sucursal, o si se abre en otra: se calcula sin propina
 *  en vez de romper la pantalla. Ese total no es el del pedido, así que no se cobra. */
export const propinaSinDesglosar = (a: AjustesDelCarrito, lineas: LineaDelCarrito[] = []) =>
  !a.itbisIncluido && (!!a.propina?.incluida || lineas.some((l) => l.propina === 'incluida'));

const porLinea = (lineas: LineaDelCarrito[]) => lineas.some((l) => l.propina != null);

/** ¿Alguna línea de este carrito paga el 10 %? */
const llevaPropina = (lineas: LineaDelCarrito[], a: AjustesDelCarrito) =>
  !propinaSinDesglosar(a, lineas)
  && (porLinea(lineas) ? lineas.some((l) => (l.propina ?? 'no') !== 'no') : !!a.propina);

/** Los totales que muestra el carrito del POS. Sin propina van sin redondear a
 *  centavos (los redondea `totalesDeCobro`), como siempre. */
export function totalesDelCarrito(lineas: LineaDelCarrito[], a: AjustesDelCarrito): TotalesConPropina {
  if (!propinaSinDesglosar(a, lineas)) {
    if (porLinea(lineas)) return totalesPorLinea(lineas, a);
    if (a.propina) {
      return totalesConPropina(lineas, { itbisIncluido: a.itbisIncluido, propinaIncluida: a.propina.incluida });
    }
  }
  return totalesSinPropina(lineas, a.itbisIncluido);
}

function totalesSinPropina(lineas: LineaDelCarrito[], itbisIncluido: boolean): TotalesConPropina {
  // Mismo redondeo que `round2` de utils.ts: es el de las ventas ya guardadas y el
  // que repite el e-CF (armar.ts).
  const round2 = (n: number) => Math.round(n * 100) / 100;
  const brutoTotal = lineas.reduce((s, l) => s + l.bruto, 0) || 0;
  const brutoGravado = lineas.reduce((s, l) => (l.itbis ? s + l.bruto : s), 0) || 0;
  // ITBIS incluido: el impuesto vive dentro del precio (base = precio / 1.18) y el
  // total no cambia. Excluido: el impuesto se suma encima del precio.
  const itbisAmount = itbisIncluido
    ? round2((brutoGravado * ITBIS_TASA) / (1 + ITBIS_TASA))
    : round2(brutoGravado * ITBIS_TASA);
  return {
    subtotal: itbisIncluido ? round2(brutoTotal - itbisAmount) : brutoTotal,
    itbisAmount,
    propinaLegal: 0,
    total: itbisIncluido ? brutoTotal : brutoTotal + itbisAmount,
  };
}

/** Lo que se cobra y se guarda en la venta, a centavos. Exenta de ITBIS (E44/B14), la
 *  propina se calcula igual sobre la base: el 10 % es del consumo, no del impuesto. */
export function totalesDeCobro(lineas: LineaDelCarrito[], a: AjustesDelCarrito, exenta: boolean): TotalesConPropina {
  if (llevaPropina(lineas, a)) {
    return totalesDelCarrito(exenta ? lineas.map((l) => ({ ...l, itbis: false })) : lineas, a);
  }
  const carrito = totalesDelCarrito(lineas, a);
  return { ...totalesDeLaVenta({ ...carrito, itbisIncluded: a.itbisIncluido }, exenta), propinaLegal: 0 };
}
