'use client';

import { createContext, useCallback, useContext, useMemo, type ReactNode } from 'react';
import { useCart } from '@/context/cart-provider';
import { useProducts } from '@/context/product-provider';
import { useRecetasDeSucursal } from '@/hooks/use-recetas';
import { VenderIgualDialog } from '@/components/restaurante/vender-igual-dialog';
import {
  decidirAlAgregar, decidirAlCambiar, type DecisionDelCarrito, type Existencia, type LineaEnUso, type RecetasDelCarrito,
} from '@/lib/recetas';
import { isSoldLoose, lineBaseQty } from '@/lib/presentations';
import { normalizeQty, roundQty } from '@/lib/units';
import type { CartItem, Product, ProductPresentation } from '@/lib/types';

export type Agregar = (product: Product, quantity?: number, presentation?: ProductPresentation) => string | null;

const SIN_RECETAS: RecetasDelCarrito = { recetas: new Map(), ingredientes: new Set(), existencia: () => undefined };
const NORMAL: DecisionDelCarrito = { accion: 'normal' };

const RecetasDelPosContext = createContext<RecetasDelCarrito | null>(null);

/** Carga las recetas una vez para todo el POS (grilla, búsqueda, carrito) y las junta
 *  con las existencias cargadas. Sin recetas en la empresa no arma nada. */
export function RecetasDelPos({ children }: { children: ReactNode }) {
  const { recetas, ingredientes } = useRecetasDeSucursal();
  const { products } = useProducts();
  const valor = useMemo<RecetasDelCarrito>(() => {
    if (recetas.size === 0 && ingredientes.size === 0) return SIN_RECETAS;
    const existencias = new Map<string, Existencia>();
    for (const p of products) {
      if (p.tracksStock) existencias.set(p.id, { nombre: p.name, unidad: p.unit, stock: p.stock });
    }
    return { recetas, ingredientes, existencia: (id) => existencias.get(id) };
  }, [recetas, ingredientes, products]);
  return <RecetasDelPosContext.Provider value={valor}>{children}</RecetasDelPosContext.Provider>;
}

/** Las recetas del POS; fuera de `RecetasDelPos`, ninguna (todo como siempre). */
export function useRecetasDelPos(): RecetasDelCarrito {
  return useContext(RecetasDelPosContext) ?? SIN_RECETAS;
}

/** Lo que ya usa el carrito, en unidades base. Las piezas de un caso del taller ya
 *  salieron del inventario y una moto la controla la base (como en baseQtyInCart). */
const enUso = (items: CartItem[]): LineaEnUso[] => items
  .filter((i) => !i.serviceItemId && !i.vehicleId)
  .map((i) => ({ productId: i.product.id, cantidadBase: lineBaseQty(i) }));

/** Pone un artículo en el carrito del POS. Un plato con receta o un ingrediente se
 *  compara con lo que queda menos lo que ya usa el carrito (decidirAlAgregar): si no
 *  alcanza, el store pide «¿Vender igual?»; si alcanza, entra sin tope de existencias.
 *  Los demás artículos van por `addItem` como siempre. Devuelve el texto de la
 *  pregunta, o null si fue al carrito. */
export function useAgregarAlCarrito(): Agregar {
  const { addItem, pedirVenderIgual, activeCart } = useCart();
  const r = useRecetasDelPos();

  return useCallback((product, quantity = 1, presentation) => {
    // Lo que `addItem` rechaza igual (no se vende suelto) va directo, con su aviso.
    const decision = !presentation && !isSoldLoose(product)
      ? NORMAL
      : decidirAlAgregar(product.id, quantity * (presentation?.units ?? 1), enUso(activeCart?.items ?? []), r);
    if (decision.accion === 'preguntar') {
      pedirVenderIgual({ product, quantity, presentation, mensaje: decision.mensaje });
      return decision.mensaje;
    }
    addItem(product, quantity, presentation, decision.accion === 'libre' ? { comparada: true } : undefined);
    return null;
  }, [addItem, pedirVenderIgual, activeCart, r]);
}

/** Cambia la cantidad de una línea (±, la cantidad tecleada, la hoja de precio). En un
 *  plato con receta o un ingrediente, subirla compara el aumento (decidirAlCambiar) y
 *  pregunta si no alcanza; bajarla nunca pregunta. Las demás líneas, como siempre. */
export function useCambiarCantidad(): (cartItemId: string, quantity: number) => void {
  const { updateQuantity, pedirVenderIgual, activeCart } = useCart();
  const r = useRecetasDelPos();

  return useCallback((cartItemId, quantity) => {
    const items = activeCart?.items ?? [];
    const linea = items.find((i) => i.cartItemId === cartItemId);
    // Lo que el store resuelve solo: una línea de un caso, de un pedido, de una estadía o una
    // moto (no cambian aquí), y una cantidad de 0 o inválida (quita la línea).
    const nueva = linea ? normalizeQty(quantity, linea.presentation ? 'und' : linea.product.unit) : NaN;
    if (!linea || linea.serviceItemId || linea.restaurantItemId || linea.hotelChargeId || linea.vehicleId || !(nueva > 0)) {
      updateQuantity(cartItemId, quantity);
      return;
    }
    const decision = decidirAlCambiar(
      { productId: linea.product.id, cantidadBase: lineBaseQty(linea), sinTope: linea.sinTope },
      lineBaseQty({ quantity: nueva, presentation: linea.presentation }),
      enUso(items), r,
    );
    if (decision.accion === 'preguntar') {
      pedirVenderIgual({ cartItemId, aumento: roundQty(nueva - linea.quantity), mensaje: decision.mensaje });
      return;
    }
    updateQuantity(cartItemId, quantity, decision.accion === 'libre' ? { comparada: true } : undefined);
  }, [updateQuantity, pedirVenderIgual, activeCart, r]);
}

/** La pregunta del carrito. El POS la monta una vez, junto al selector de chasis.
 *  «Vender igual» agrega (o sube la cantidad) y marca la línea: no se vuelve a
 *  preguntar. «No» la cierra y deja todo como estaba. */
export function VenderIgualCarrito() {
  const { venderIgualPara: pendiente, cerrarVenderIgual, addItem, updateQuantity, activeCart } = useCart();

  const vender = () => {
    if (!pendiente) return;
    cerrarVenderIgual();
    if ('cartItemId' in pendiente) {
      // El aumento se suma a lo que tenga ahora la línea (la hoja de precio pudo partirla).
      const linea = activeCart?.items.find((i) => i.cartItemId === pendiente.cartItemId);
      if (linea) updateQuantity(linea.cartItemId, roundQty(linea.quantity + pendiente.aumento), { sinTope: true });
    } else {
      addItem(pendiente.product, pendiente.quantity, pendiente.presentation, { sinTope: true });
    }
  };

  return <VenderIgualDialog mensaje={pendiente?.mensaje ?? null} onVender={vender} onCancel={cerrarVenderIgual} />;
}
