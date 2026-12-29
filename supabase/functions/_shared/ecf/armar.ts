// Armado del JSON del e-CF para MSeller (módulo puro: sin red ni base de datos).
//
// El JSON lleva los mismos nombres y la misma estructura que el XML de la DGII;
// MSeller lo convierte a XML y lo firma. Este archivo lo comparten la Edge
// Function (Deno) y las pruebas de `npm test` (Node), que lo cargan quitando
// los tipos: por eso solo usa sintaxis borrable (nada de enum, namespace ni
// parameter properties), sin APIs de Node ni de Deno y con imports `.ts`.

export type TipoEcf = 31 | 32 | 34 | 44 | 45;

/** El 10 % de ley de una línea: no lo lleva, se suma al precio o ya va dentro de él
 *  (`PropinaDeLinea` de src/lib/types.ts). */
export type PropinaDeLinea = 'no' | 'aparte' | 'incluida';

export interface LineaEcf {
  nombre: string;
  cantidad: number;
  precio: number; // lo que se cobra por unidad (el descuento ya está dentro)
  itbis: boolean; // true: gravado al 18%; false: exento
  servicio: boolean;
  /** sale_items.propina. Si alguna línea lo trae, el 10 % se calcula línea por línea (sin
   *  él = `no`) y no se miran `propinaIncluida` ni la deducción por el total. */
  propina?: PropinaDeLinea;
}

export interface DatosEcf {
  tipo: TipoEcf;
  encf: string;
  fechaEmision: string; // 'YYYY-MM-DD', fecha local de la empresa
  vencimientoSecuencia?: string; // 'YYYY-MM-DD'; no aplica a 32 ni 34
  emisor: { rnc: string; razonSocial: string; nombreComercial?: string | null; direccion: string };
  comprador: { rnc: string; nombre: string } | null;
  itbisIncluido: boolean;
  aCredito: boolean;
  fechaLimitePago?: string; // 'YYYY-MM-DD'
  lineas: LineaEcf[];
  totalGuardado: number; // sales.total o credit_notes.total
  itbisGuardado: number; // sales.itbis_amount o credit_notes.itbis_amount
  // codigoModificacion: 1 anula el comprobante (por defecto); 3 corrige montos (la nota
  // de una venta recuperada, con sus propias líneas).
  referencia?: { encf: string; fechaEmision: string; masDe30Dias: boolean; codigoModificacion?: 1 | 3 };
  // Propina legal (10 % de ley) de un pedido del restaurante: sales.propina_legal. Sin
  // ella, o en 0, el JSON sale igual que siempre. `propinaIncluida`: el 10 % ya venía
  // dentro del precio de las líneas (ver propinaIncluidaEnLineas).
  propinaLegal?: number;
  propinaIncluida?: boolean;
}

export type ResultadoArmado = { ok: true; json: Record<string, unknown> } | { ok: false; error: string };

export const ITBIS_TASA = 0.18;

// Mismo redondeo que el carrito (`round2` de src/lib/utils.ts).
const round2 = (n: number) => Math.round(n * 100) / 100;
const aCentavos = (n: number) => Math.round(n * 100);

const YMD = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
const soloDigitos = (s: string) => s.replace(/\D/g, '');

// La DGII limita el nombre del renglón a 80 caracteres.
export const MAX_NOMBRE_ITEM = 80;

/** 'YYYY-MM-DD' -> 'DD-MM-YYYY', el formato de fecha de la DGII. */
export function aFechaDgii(ymd: string): string {
  if (!YMD.test(ymd)) throw new Error(`Fecha inválida (se esperaba AAAA-MM-DD): ${ymd}`);
  const [a, m, d] = ymd.split('-');
  return `${d}-${m}-${a}`;
}

/** El bloque `Emisor`. `emision` va ya en el formato de la DGII. */
export function bloqueEmisor(e: DatosEcf['emisor'], emision: string): Record<string, string> {
  const emisor: Record<string, string> = {
    RNCEmisor: soloDigitos(e.rnc),
    RazonSocialEmisor: e.razonSocial,
  };
  const nombreComercial = e.nombreComercial?.trim();
  if (nombreComercial) emisor.NombreComercial = nombreComercial;
  emisor.DireccionEmisor = e.direccion;
  emisor.FechaEmision = emision;
  return emisor;
}

/** Día calendario de un instante en la zona horaria de la empresa ('YYYY-MM-DD'). */
export function fechaLocal(iso: string, zona: string): string {
  const partes = new Intl.DateTimeFormat('en-US', {
    timeZone: zona,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date(iso));
  const valor = (tipo: string) => partes.find((p) => p.type === tipo)?.value ?? '';
  return `${valor('year')}-${valor('month')}-${valor('day')}`;
}

/** Líneas del comprobante a partir de las filas de `sale_items`. */
export function lineasDesdeItems(
  items: Array<{
    product_name: string;
    quantity: number;
    price: number;
    custom_price: number | null;
    itbis: boolean;
    es_servicio?: boolean | null;
    propina?: PropinaDeLinea | null;
  }>,
): LineaEcf[] {
  return items.map((it) => ({
    nombre: it.product_name,
    cantidad: it.quantity,
    // El precio cobrado manda: custom_price si existe, y si no el del producto.
    precio: it.custom_price ?? it.price,
    itbis: it.itbis,
    servicio: it.es_servicio === true,
    // Sin dato (null) la clave no va: la venta se calcula como antes.
    ...(it.propina ? { propina: it.propina } : {}),
  }));
}

// ---------------------------------------------------------------------------
// Propina legal (Ley 16-92): 10 % del consumo, sin ITBIS.
//
// MISMA REGLA que `totalesConPropina` y `totalesPorLinea` de src/lib/totales-venta.ts, que
// son las que cobran y guardan la venta. Deno no puede importar `src/`, por eso se repite
// aquí. La tercera copia es la de las devoluciones, la función SQL `_totales_nota`
// (supabase/migrations/20261226100000_propina_por_linea.sql): si cambias una, cambia las
// otras dos. La prueba `scripts/tests/ecf-armar.test.mjs` les pasa los mismos casos a las
// de TypeScript; `supabase/tests/propina_por_linea.sql`, a la de SQL.
// ---------------------------------------------------------------------------

export const PROPINA_TASA = 0.10;

// El redondeo de totales-venta.ts (con EPSILON), distinto del `round2` de arriba,
// que sigue siendo el del carrito para las ventas sin propina.
const centavosPropina = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

/** Propina en centavos enteros: 10 % de la base (en centavos), medio centavo hacia arriba. */
const propinaDeLaBase = (base: number) => Math.floor((Math.round(centavosPropina(base) * 100) + 5) / 10) / 100;

export interface TotalesConPropina {
  subtotal: number;
  itbisAmount: number;
  propinaLegal: number;
  total: number;
}

/**
 * Copia de `totalesConPropina` (src/lib/totales-venta.ts). `bruto` = precio cobrado
 * por la cantidad de cada línea. Propina = 10 % de su base en centavos enteros.
 * 1. ITBIS aparte: ITBIS = centavos(gravado × 0.18); subtotal = centavos(bruto);
 *    total = centavos(bruto + ITBIS) + propina.
 * 2. ITBIS incluido, propina encima: ITBIS = centavos(gravado × 0.18 / 1.18);
 *    subtotal = centavos(bruto − ITBIS); total = centavos(bruto) + propina.
 * 3. Propina incluida (exige ITBIS incluido): base gravada = gravado / 1.28, base
 *    exenta = exento / 1.10; ITBIS = centavos(base gravada × 0.18); total =
 *    centavos(bruto); subtotal = total − ITBIS − propina.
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
    const itbisAmount = centavosPropina(baseGravada * ITBIS_TASA);
    const propinaLegal = propinaDeLaBase(baseGravada + baseExenta);
    const total = centavosPropina(brutoTotal);
    const subtotal = (Math.round(total * 100) - Math.round(itbisAmount * 100) - Math.round(propinaLegal * 100)) / 100;
    return { subtotal, itbisAmount, propinaLegal, total };
  }

  const itbisAmount = centavosPropina(o.itbisIncluido
    ? (brutoGravado * ITBIS_TASA) / (1 + ITBIS_TASA)
    : brutoGravado * ITBIS_TASA);
  const subtotal = centavosPropina(o.itbisIncluido ? brutoTotal - itbisAmount : brutoTotal);
  const propinaLegal = propinaDeLaBase(subtotal);
  const antesDePropina = o.itbisIncluido ? centavosPropina(brutoTotal) : centavosPropina(brutoTotal + itbisAmount);
  const total = (Math.round(antesDePropina * 100) + Math.round(propinaLegal * 100)) / 100;
  return { subtotal, itbisAmount, propinaLegal, total };
}

/**
 * Copia de `totalesPorLinea` (src/lib/totales-venta.ts): el 10 % decidido línea por línea
 * (sin `propina` = `no`). Con todas en el mismo modo es la cuenta de siempre. En la mezcla
 * (N = no, A = aparte, I = incluida; `g` gravado, `e` exento). Aquí no se redondea por línea:
 * `armarEcf` ya trae cada bruto en centavos si alguna lleva el 10 %.
 *   ITBIS incluido: itbis = centavos((gN + gA) × 0.18 / 1.18 + gI / 1.28 × 0.18); baseA = gA / 1.18 + eA
 *   ITBIS aparte:   itbis = centavos((gN + gA) × 0.18);  baseA = gA + eA;  `I` no se admite
 *   baseI = gI / 1.28 + eI / 1.10
 *   propina = 10 % de baseA + 10 % de baseI (cada uno en centavos enteros)
 *   total = centavos(bruto) [incluido] o centavos(bruto + itbis) [aparte], + 10 % de baseA
 *   subtotal = total − itbis − propina
 */
export function totalesPorLinea(
  lineas: { bruto: number; itbis: boolean; propina?: PropinaDeLinea }[],
  o: { itbisIncluido: boolean },
): TotalesConPropina {
  const modos = new Set<PropinaDeLinea>(lineas.map((l) => l.propina ?? 'no'));
  if (modos.has('incluida') && !o.itbisIncluido) {
    throw new Error('El 10 % incluido exige precios con ITBIS incluido.');
  }
  if (modos.size <= 1 && (modos.has('aparte') || modos.has('incluida'))) {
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
  // Sin ningún 10 %, el redondeo de la venta sin propina (`round2`, el del carrito).
  const redondear = modos.has('aparte') || modos.has('incluida') ? centavosPropina : round2;
  const itbisAmount = redondear(o.itbisIncluido
    ? (gravadoSinIncluida * ITBIS_TASA) / (1 + ITBIS_TASA) + (gravado.incluida / (1 + ITBIS_TASA + PROPINA_TASA)) * ITBIS_TASA
    : gravadoSinIncluida * ITBIS_TASA);
  const baseAparte = (o.itbisIncluido ? gravado.aparte / (1 + ITBIS_TASA) : gravado.aparte) + exento.aparte;
  const baseIncluida = gravado.incluida / (1 + ITBIS_TASA + PROPINA_TASA) + exento.incluida / (1 + PROPINA_TASA);
  const propinaAparte = propinaDeLaBase(baseAparte);
  const antesDePropina = o.itbisIncluido ? redondear(bruto) : redondear(bruto + itbisAmount);
  const propina = aCentavos(propinaAparte) + aCentavos(propinaDeLaBase(baseIncluida));
  const total = aCentavos(antesDePropina) + aCentavos(propinaAparte);
  return {
    subtotal: (total - aCentavos(itbisAmount) - propina) / 100,
    itbisAmount,
    propinaLegal: propina / 100,
    total: total / 100,
  };
}

/**
 * ¿El 10 % ya venía dentro del precio de las líneas? La venta no guarda el modo
 * (sales solo tiene `itbis_included` y `propina_legal`), así que se deduce:
 * REGLA: la propina va incluida cuando la venta tiene ITBIS incluido, propina > 0
 * y la suma bruta de sus líneas (precio × cantidad) es su total (±1 centavo): las
 * líneas ya traen ITBIS y propina. Si no, la propina va encima de las líneas
 * (total = líneas + propina, o líneas + ITBIS + propina).
 * El recibo repite la regla en src/lib/totales-venta.ts (propinaDentroDelPrecio): si
 * cambias una, cambia la otra.
 */
export function propinaIncluidaEnLineas(
  lineas: Array<{ precio: number; cantidad: number }>,
  venta: { itbisIncluido: boolean; propinaLegal: number; total: number },
): boolean {
  if (!venta.itbisIncluido || !(venta.propinaLegal > 0)) return false;
  const bruto = lineas.reduce((s, l) => s + l.precio * l.cantidad, 0);
  return Math.abs(aCentavos(bruto) - aCentavos(venta.total)) <= 1;
}

// ---------------------------------------------------------------------------
// La propina en el JSON: impuesto adicional código 001, tasa 10. El formato salió
// de fuentes de terceros, no de la especificación oficial de la DGII (la Task 4
// lo prueba en TesteCF): si MSeller pide otros nombres u otro orden, se cambia
// solo aquí. Quien llama decide dónde van (antes de MontoItem y de MontoTotal).
// ---------------------------------------------------------------------------

const PROPINA_TIPO_IMPUESTO = '001';

/** Lo que suma cada línea de un comprobante con propina, entre PrecioUnitarioItem y MontoItem. */
const propinaEnLinea = () => ({
  TablaImpuestoAdicional: { ImpuestoAdicional: [{ TipoImpuesto: PROPINA_TIPO_IMPUESTO }] },
});

/** Lo que suman los Totales, entre TotalITBIS1 y MontoTotal. */
const propinaEnTotales = (propina: number) => ({
  MontoImpuestoAdicional: propina,
  ImpuestosAdicionales: {
    ImpuestoAdicional: [
      {
        TipoImpuesto: PROPINA_TIPO_IMPUESTO,
        TasaImpuestoAdicional: Math.round(PROPINA_TASA * 100),
        OtrosImpuestosAdicionales: propina,
      },
    ],
  },
});

/** Con el 10 % incluido, la parte del precio que no es propina: gravado × 1.18/1.28
 *  (queda con su ITBIS, como cualquier precio con ITBIS incluido), exento ÷ 1.10. */
const sinPropina = (monto: number, gravado: boolean) =>
  gravado ? (monto * (1 + ITBIS_TASA)) / (1 + ITBIS_TASA + PROPINA_TASA) : monto / (1 + PROPINA_TASA);

// PrecioUnitarioItem admite 4 decimales: 500 con ITBIS y 10 % dentro da 460.9375,
// y así precio × cantidad da el MontoItem. TesteCF aceptó
// 322.6563 (E320000000013) y la propina encima del precio (E320000000012 y 14).
const round4 = (n: number) => Math.round(n * 10000) / 10000;

/**
 * Arma el JSON que se manda a MSeller. Devuelve `ok: false` con el motivo si
 * faltan datos o si los totales armados no cuadran con lo guardado en la venta.
 */
export function armarEcf(d: DatosEcf): ResultadoArmado {
  const falla = (error: string): ResultadoArmado => ({ ok: false, error });

  const fechas: Array<[string, string | undefined]> = [
    ['de emisión', d.fechaEmision],
    ['de vencimiento de la secuencia', d.vencimientoSecuencia],
    ['límite de pago', d.fechaLimitePago],
    ['del comprobante modificado', d.referencia?.fechaEmision],
  ];
  for (const [nombre, valor] of fechas) {
    if (valor !== undefined && !YMD.test(valor)) {
      return falla(`La fecha ${nombre} no tiene el formato AAAA-MM-DD: ${valor}`);
    }
  }

  // El E32 y el E34 no llevan vencimiento de la secuencia; los demás sí.
  const llevaVencimiento = d.tipo !== 32 && d.tipo !== 34;
  const vencimiento = d.vencimientoSecuencia;
  if (llevaVencimiento && !vencimiento) {
    return falla('Falta la fecha de vencimiento de la secuencia del e-NCF.');
  }

  const referencia = d.referencia;
  if (d.tipo === 34 && !referencia) {
    return falla('La nota de crédito necesita la referencia al comprobante que modifica.');
  }

  // Toda factura a crédito lleva la fecha límite de pago, sea del tipo que sea (formato e-CF
  // v1.0 de la DGII, campo 10). Sin ella rechazó un E44 (código 1100, E440000000006 de la demo).
  const limitePago = d.fechaLimitePago;
  if (d.aCredito && !limitePago) {
    return falla('Falta la fecha límite de pago de la factura a crédito.');
  }

  // Comprador: sin identificar solo se admite en el E32 y en el E34 (anula una
  // venta de consumo); el E31, E44 y E45 exigen RNC o cédula.
  const cliente = d.comprador;
  const rncCliente = cliente ? soloDigitos(cliente.rnc) : '';
  let comprador: Record<string, string>;
  if (cliente && rncCliente) {
    const nombre = cliente.nombre.trim();
    if (!nombre) return falla('Falta el nombre del cliente.');
    comprador = { RNCComprador: rncCliente, RazonSocialComprador: nombre };
  } else if (d.tipo === 32 || d.tipo === 34) {
    comprador = { RNCComprador: '00000000000', RazonSocialComprador: 'Consumidor Final' };
  } else {
    return falla(`El e-CF tipo ${d.tipo} necesita el RNC del cliente.`);
  }

  if (d.lineas.length === 0) return falla('El comprobante no tiene líneas.');
  for (const l of d.lineas) {
    const valido =
      Number.isFinite(l.cantidad) && l.cantidad > 0 && Number.isFinite(l.precio) && l.precio >= 0;
    if (!valido) return falla(`La línea "${l.nombre}" tiene una cantidad o un precio inválido.`);
    // La DGII acepta 2 decimales en CantidadItem; MSeller rechaza más
    // (CANTIDAD_ITEM_DECIMAL_OVERFLOW). Se corta aquí, con un mensaje claro.
    const escalada = l.cantidad * 100;
    if (Math.abs(escalada - Math.round(escalada)) > 1e-6) {
      return falla(
        `La cantidad de "${l.nombre}" (${l.cantidad}) tiene más de 2 decimales; la DGII acepta 2 como máximo.`,
      );
    }
  }

  // El E44 (régimen especial: zonas francas y demás) va exento de ITBIS: la DGII
  // solo admite líneas exentas o no facturables (INDICADOR_FACTURACION_NOT_ALLOWED_FOR_TYPE).
  if (d.tipo === 44 && d.lineas.some((l) => l.itbis)) {
    return falla('El comprobante de régimen especial (E44) va exento de ITBIS, y la venta tiene líneas con ITBIS.');
  }

  // Propina legal (10 % de ley). Sin ella, o en 0, el JSON sale igual que siempre:
  // todo lo que cambia abajo depende de `conPropina`.
  const propinaGuardada = d.propinaLegal ?? 0;
  if (!Number.isFinite(propinaGuardada) || propinaGuardada < 0) {
    return falla(`La propina legal de la venta no es válida: ${d.propinaLegal}.`);
  }
  // Si alguna línea dice su modo, mandan las líneas; si no, el de la venta entera.
  const porLinea = d.lineas.some((l) => l.propina != null);
  const propinaIncluida = !porLinea && propinaGuardada > 0 && d.propinaIncluida === true;
  const hayIncluida = porLinea ? d.lineas.some((l) => l.propina === 'incluida') : propinaIncluida;
  if (hayIncluida && !d.itbisIncluido) {
    return falla('El 10 % incluido en el precio exige precios con ITBIS incluido.');
  }
  // Con propina, la regla con la que se cobró la venta (arriba), sobre los mismos brutos.
  // Si alguna línea lleva el 10 %, cada bruto va a centavos antes de sumar (`brutoEnCentavos` de la
  // app, el `round` de la base); si ninguna lo lleva, sin redondear.
  const redondear = d.lineas.some((l) => l.propina != null && l.propina !== 'no');
  const brutoDe = (l: LineaEcf) => (redondear
    ? Math.round(Math.round(l.precio * l.cantidad * 1e5) / 1e3) / 100
    : l.precio * l.cantidad);
  const brutos = d.lineas.map((l) => ({ bruto: brutoDe(l), itbis: l.itbis, propina: l.propina }));
  const t = porLinea
    ? totalesPorLinea(brutos, { itbisIncluido: d.itbisIncluido })
    : propinaGuardada > 0
      ? totalesConPropina(brutos, { itbisIncluido: d.itbisIncluido, propinaIncluida })
      : null;
  // En el camino de la venta entera manda lo guardado, como siempre.
  const conPropina = porLinea ? t!.propinaLegal > 0 : propinaGuardada > 0;
  const modoDeLinea = (l: LineaEcf): PropinaDeLinea => {
    if (!conPropina) return 'no';
    if (porLinea) return l.propina ?? 'no';
    return propinaIncluida ? 'incluida' : 'aparte';
  };

  // Sumas brutas como las hace la app, en el mismo orden que el carrito
  // (cart-provider.tsx), para que los totales salgan igual que los que guardó la
  // venta: sin redondear por línea, salvo que alguna lleve el 10 % (`brutoDe`).
  // Con cantidades decimales, hacerlo distinto da centavos de más o de menos.
  let brutoTotal = 0;
  let brutoGravado = 0;
  let brutoExento = 0;
  // El exento aparte según lleve el 10 % dentro o no, para quitárselo solo al que lo lleva.
  let exentoConPropinaDentro = 0;
  let exentoSinNadaDentro = 0;
  const items = d.lineas.map((l, i) => {
    const bruto = brutoDe(l);
    brutoTotal += bruto;
    if (l.itbis) brutoGravado += bruto;
    else brutoExento += bruto;
    const modo = modoDeLinea(l);
    const incluida = modo === 'incluida';
    if (!l.itbis && incluida) exentoConPropinaDentro += bruto;
    else if (!l.itbis) exentoSinNadaDentro += bruto;
    // Cada renglón sí va redondeado a 2 decimales (MontoItem). Por eso la suma
    // de los MontoItem puede diferir unos centavos de Totales; la DGII lo
    // tolera, pero se confirma en TesteCF.
    const monto = round2(incluida ? sinPropina(bruto, l.itbis) : bruto);
    const item: Record<string, unknown> = {
      NumeroLinea: i + 1,
      IndicadorFacturacion: l.itbis ? 1 : 4,
      NombreItem: (l.nombre.trim() || 'Artículo').slice(0, MAX_NOMBRE_ITEM),
      IndicadorBienoServicio: l.servicio ? 2 : 1,
      CantidadItem: l.cantidad,
      // Con ITBIS incluido el precio y el monto de la línea ya traen el impuesto.
      // Con el 10 % incluido se les quita la propina: va aparte, como impuesto adicional.
      PrecioUnitarioItem: incluida ? round4(sinPropina(l.precio, l.itbis)) : l.precio,
    };
    if (modo !== 'no') Object.assign(item, propinaEnLinea());
    item.MontoItem = monto;
    return item;
  });

  const hayGravado = d.lineas.some((l) => l.itbis);
  const hayExento = d.lineas.some((l) => !l.itbis);

  let itbis: number;
  let baseGravada: number;
  let montoExento: number;
  let montoTotal: number;
  let propina = 0;
  if (!t || !conPropina) {
    // Misma regla que el carrito (cart-provider.tsx): el ITBIS se calcula sobre
    // el total gravado sin redondear, no línea por línea; el subtotal y el total
    // se derivan igual que allá y solo entonces se redondean para el JSON.
    itbis = d.itbisIncluido
      ? round2((brutoGravado * ITBIS_TASA) / (1 + ITBIS_TASA))
      : round2(brutoGravado * ITBIS_TASA);
    baseGravada = round2(d.itbisIncluido ? brutoGravado - itbis : brutoGravado);
    montoExento = round2(brutoExento);
    montoTotal = round2(d.itbisIncluido ? brutoTotal : brutoTotal + itbis);
  } else {
    itbis = t.itbisAmount;
    montoTotal = t.total;
    propina = t.propinaLegal;
    // La base sin ITBIS ni propina sale del total (total − ITBIS − propina) y se
    // reparte entre exento y gravado: así gravado + exento + ITBIS + propina =
    // MontoTotal al centavo. Con ITBIS incluido puede quedar 1 centavo por debajo o
    // por encima de t.subtotal (centavos(bruto − ITBIS) ≠ centavos(bruto) − ITBIS).
    // El exento se redondea solo y el gravado se queda con el resto, salvo que el
    // gravado sea 0 (una cortesía a precio 0): entonces todo es exento. El exento
    // nunca pasa de la base, para que el gravado no salga negativo.
    const baseCentavos = aCentavos(t.total) - aCentavos(t.itbisAmount) - aCentavos(t.propinaLegal);
    const exentoSinPropina = exentoSinNadaDentro + sinPropina(exentoConPropinaDentro, false);
    const exentoCentavos = brutoGravado > 0
      ? Math.min(aCentavos(centavosPropina(exentoSinPropina)), baseCentavos)
      : baseCentavos;
    montoExento = exentoCentavos / 100;
    baseGravada = (baseCentavos - exentoCentavos) / 100;
  }

  // Cuadre en centavos (restar decimales deja ruido: 168.01 - 168 > 0.01). Lo
  // guardado también se lleva a centavos: la venta puede traer fracciones.
  const cuadra = (armado: number, guardado: number) => Math.abs(aCentavos(armado) - aCentavos(guardado)) <= 1;
  if (!cuadra(montoTotal, d.totalGuardado)) {
    return falla(`El total del e-CF (${montoTotal}) no cuadra con el total guardado (${d.totalGuardado}).`);
  }
  if (!cuadra(itbis, d.itbisGuardado)) {
    return falla(`El ITBIS del e-CF (${itbis}) no cuadra con el ITBIS guardado (${d.itbisGuardado}).`);
  }
  // Con el modo en las líneas se compara siempre: que las líneas y la venta digan lo mismo.
  if ((conPropina || porLinea) && !cuadra(propina, propinaGuardada)) {
    return falla(`La propina legal del e-CF (${propina}) no cuadra con la guardada (${propinaGuardada}).`);
  }

  // Las claves de monto gravado e ITBIS solo van si hay líneas gravadas, y
  // MontoExento solo si hay exentas. La propina, antes de MontoTotal.
  const totales: Record<string, unknown> = {};
  if (hayGravado) {
    totales.MontoGravadoTotal = baseGravada;
    totales.MontoGravadoI1 = baseGravada;
  }
  if (hayExento) totales.MontoExento = montoExento;
  if (hayGravado) {
    totales.ITBIS1 = Math.round(ITBIS_TASA * 100);
    totales.TotalITBIS = itbis;
    totales.TotalITBIS1 = itbis;
  }
  if (conPropina) Object.assign(totales, propinaEnTotales(propina));
  totales.MontoTotal = montoTotal;

  // Las claves van en el orden del esquema de la DGII.
  const idDoc: Record<string, unknown> = { TipoeCF: d.tipo, eNCF: d.encf };
  if (llevaVencimiento && vencimiento) idDoc.FechaVencimientoSecuencia = aFechaDgii(vencimiento);
  if (d.tipo === 34 && referencia) idDoc.IndicadorNotaCredito = referencia.masDe30Dias ? 1 : 0;
  // Sin líneas gravadas no hay precio al que "incluirle" el ITBIS. El E44 no
  // lleva el campo: su esquema no lo admite y la DGII lo rechaza (código 3,
  // "invalid child element 'IndicadorMontoGravado'", E440000000002 de la demo).
  if (d.tipo !== 44) idDoc.IndicadorMontoGravado = d.itbisIncluido && hayGravado ? 1 : 0;
  idDoc.TipoIngresos = '01';
  idDoc.TipoPago = d.aCredito ? 2 : 1;
  if (d.aCredito && limitePago) idDoc.FechaLimitePago = aFechaDgii(limitePago);

  const ecf: Record<string, unknown> = {
    Encabezado: {
      Version: '1.0',
      IdDoc: idDoc,
      Emisor: bloqueEmisor(d.emisor, aFechaDgii(d.fechaEmision)),
      Comprador: comprador,
      Totales: totales,
    },
    DetallesItems: { Item: items },
  };
  if (d.tipo === 34 && referencia) {
    ecf.InformacionReferencia = {
      NCFModificado: referencia.encf,
      FechaNCFModificado: aFechaDgii(referencia.fechaEmision),
      CodigoModificacion: referencia.codigoModificacion ?? 1, // 1 anula; 3 corrige montos
    };
  }
  ecf.FechaHoraFirma = ''; // la pone MSeller al firmar

  return { ok: true, json: { ECF: ecf } };
}
