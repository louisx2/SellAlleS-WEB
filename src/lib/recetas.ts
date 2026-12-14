// Reglas puras de las recetas (4D): cuánto pide un plato, si alcanzan los
// ingredientes y cómo se cuenta el costo. Sin imports de valor, para que las
// pruebas de Node las carguen tal cual.

export type LineaReceta = { ingredienteId: string; cantidad: number };
export type Existencia = { nombre: string; unidad: string; stock: number };
export type Faltante = { nombre: string; unidad: string; quedan: number; necesita: number };

const r3 = (n: number): number => Math.round((n + Number.EPSILON) * 1000) / 1000;
const r2 = (n: number): number => Math.round((n + Number.EPSILON) * 100) / 100;

/** Cantidad × cada línea de la receta, sumando repetidos, a 3 decimales. */
export function necesidad(lineas: LineaReceta[], cantidad: number): Map<string, number> {
  const out = new Map<string, number>();
  for (const l of lineas) {
    out.set(l.ingredienteId, (out.get(l.ingredienteId) ?? 0) + l.cantidad * cantidad);
  }
  for (const [k, v] of out) out.set(k, r3(v));
  return out;
}

/** Lo que usa el carrito: las recetas de sus líneas más las líneas que son ingredientes. */
export function usoDelCarrito(
  items: { productId: string; cantidadBase: number }[],
  recetas: Map<string, LineaReceta[]>,
  ingredientes: Set<string>,
): Map<string, number> {
  const out = new Map<string, number>();
  const sumar = (id: string, n: number) => out.set(id, (out.get(id) ?? 0) + n);
  for (const it of items) {
    const receta = recetas.get(it.productId);
    if (receta) {
      for (const [id, n] of necesidad(receta, it.cantidadBase)) sumar(id, n);
    }
    if (ingredientes.has(it.productId)) sumar(it.productId, it.cantidadBase);
  }
  for (const [k, v] of out) out.set(k, r3(v));
  return out;
}

/** El primer ingrediente (por nombre) que no alcanza, o null si todo alcanza. */
export function faltante(
  necesita: Map<string, number>,
  existencias: Map<string, Existencia>,
  yaUsado: Map<string, number>,
): Faltante | null {
  let primero: Faltante | null = null;
  for (const [id, n] of necesita) {
    const ex = existencias.get(id);
    if (!ex) continue;
    const usado = yaUsado.get(id) ?? 0;
    if (r3(usado + n) <= r3(ex.stock)) continue;
    const f: Faltante = {
      nombre: ex.nombre,
      unidad: ex.unidad,
      quedan: Math.max(r3(ex.stock - usado), 0),
      necesita: r3(n),
    };
    if (!primero || f.nombre.localeCompare(primero.nombre, 'es') < 0) primero = f;
  }
  return primero;
}

export function mensajeFaltante(f: Faltante): string {
  return `Se acabó «${f.nombre}»: quedan ${r3(f.quedan)} ${f.unidad} y se necesitan ${r3(f.necesita)} ${f.unidad}.`;
}

/** Σ cantidad × costo, a 2 decimales. */
export function costoDeReceta(lineas: { cantidad: number; costo: number }[]): number {
  return r2(lineas.reduce((s, l) => s + l.cantidad * l.costo, 0));
}

/** Separa lo que devuelve restaurante_faltantes: platos (por producto) y opciones. */
export function faltantesDelMenu(
  filas: { product_id: string; option_id: string | null; ingrediente: string }[],
): { platos: Map<string, string>; opciones: Map<string, string> } {
  const platos = new Map<string, string>();
  const opciones = new Map<string, string>();
  for (const f of filas) {
    if (f.option_id) {
      if (!opciones.has(f.option_id)) opciones.set(f.option_id, f.ingrediente);
    } else if (!platos.has(f.product_id)) {
      platos.set(f.product_id, f.ingrediente);
    }
  }
  return { platos, opciones };
}
