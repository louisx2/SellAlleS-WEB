'use client';

import { useCallback } from 'react';
import { useCart } from '@/context/cart-provider';
import { useProducts } from '@/context/product-provider';
import type { RecetasDeSucursal } from '@/hooks/use-recetas';
import { VenderIgualDialog } from '@/components/restaurante/vender-igual-dialog';
import { faltante, mensajeFaltante, usoDelCarrito, type Existencia } from '@/lib/recetas';
import { isSoldLoose, lineBaseQty } from '@/lib/presentations';
import type { Product, ProductPresentation } from '@/lib/types';

export type Agregar = (product: Product, quantity?: number, presentation?: ProductPresentation) => string | null;

/** Pone un artículo en el carrito del POS. Un plato con receta, o un artículo que es
 *  ingrediente, se compara con lo que queda menos lo que ya usa el carrito: si no
 *  alcanza, el store pide «¿Vender igual?»; si alcanza, entra sin tope de existencias.
 *  Los demás artículos van por `addItem` como siempre (sin recetas, nada cambia).
 *  Devuelve el texto de la pregunta, o null si fue directo al carrito. Las recetas
 *  llegan de `useRecetasDeSucursal()` de quien lo usa: así el POS las carga una vez y
 *  también sabe qué artículos son ingredientes (no se esconden ni se frenan). */
export function useAgregarAlCarrito({ recetas, ingredientes }: RecetasDeSucursal): Agregar {
  const { addItem, pedirVenderIgual, activeCart } = useCart();
  const { products } = useProducts();

  return useCallback((product, quantity = 1, presentation) => {
    // Sin receta y sin ser ingrediente, o lo que `addItem` rechaza igual (no se vende
    // suelto): el camino de siempre, con su tope y sus avisos.
    const conReceta = recetas.has(product.id) || ingredientes.has(product.id);
    if (!conReceta || (!presentation && !isSoldLoose(product))) {
      addItem(product, quantity, presentation);
      return null;
    }

    const necesita = usoDelCarrito(
      [{ productId: product.id, cantidadBase: quantity * (presentation?.units ?? 1) }], recetas, ingredientes,
    );
    // Lo que ya usa el carrito, en unidades base. Las piezas de un caso del taller ya
    // salieron del inventario y una moto la controla la base (como en baseQtyInCart).
    const yaUsado = usoDelCarrito(
      (activeCart?.items ?? [])
        .filter((i) => !i.serviceItemId && !i.vehicleId)
        .map((i) => ({ productId: i.product.id, cantidadBase: lineBaseQty(i) })),
      recetas, ingredientes,
    );
    const existencias = new Map<string, Existencia>();
    for (const p of products) {
      if (p.tracksStock && necesita.has(p.id)) existencias.set(p.id, { nombre: p.name, unidad: p.unit, stock: p.stock });
    }

    const falta = faltante(necesita, existencias, yaUsado);
    if (falta) {
      const mensaje = mensajeFaltante(falta);
      pedirVenderIgual({ product, quantity, presentation, mensaje });
      return mensaje;
    }
    addItem(product, quantity, presentation, { sinTope: true });
    return null;
  }, [addItem, pedirVenderIgual, activeCart, products, recetas, ingredientes]);
}

/** La pregunta del carrito. El POS la monta una vez, junto al selector de chasis:
 *  «Vender igual» agrega sin tope; «No» la cierra sin agregar. */
export function VenderIgualCarrito() {
  const { venderIgualPara, cerrarVenderIgual, addItem } = useCart();

  const vender = () => {
    if (!venderIgualPara) return;
    const { product, quantity, presentation } = venderIgualPara;
    cerrarVenderIgual();
    addItem(product, quantity, presentation, { sinTope: true });
  };

  return <VenderIgualDialog mensaje={venderIgualPara?.mensaje ?? null} onVender={vender} onCancel={cerrarVenderIgual} />;
}
