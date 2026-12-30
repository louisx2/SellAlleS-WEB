'use client';

import { createContext, useEffect, ReactNode, useContext } from 'react';
import type { CartItem, LineaACobrar, Product, ProductPresentation, LinePresentation, Sale, Customer, FinancingDetails, Cart, Coupon, NcfType } from '@/lib/types';
import { GENERIC_CUSTOMER, round2 } from '@/lib/utils';
import { roundQty, normalizeQty, formatQuantity, unitAllowsDecimals, getUnit } from '@/lib/units';
import {
  baseQtyInCart, isSoldLoose, lineBaseQty, lineProduct, maxAddable, presentationLabel, toLinePresentation,
} from '@/lib/presentations';
import { buildQuickCartItem, quickUnitPrice, type QuickItemInput } from '@/lib/quick-sales';
import { cuponAlCambiarCliente } from '@/lib/checkout-reinicio';
import {
  ventaExentaDeItbis, totalesDelCarrito, totalesDeCobro, propinaSinDesglosar, type LineaDelCarrito,
} from '@/lib/totales-venta';
import { pagadoDeLaVenta, totalRecibido, type TradeInDraft } from '@/lib/parte-de-pago';
import { dondeSeCorrigeElDiez } from '@/lib/hotel';
import { useAuth } from '@/context/auth-provider';
import { useBranches } from '@/context/branch-provider';
import { create, useStore } from 'zustand';
import { vehicleLineName } from '@/lib/motos';
import type { Vehicle } from '@/lib/types';
import { persist, createJSONStorage } from 'zustand/middleware';

const MAX_CARTS = 3;

// Las presentaciones se cuentan de a una (2 sacos, nunca 2.5), aunque la unidad
// base del producto sea medible: su cantidad se normaliza con una unidad contable.
const COUNTABLE_UNIT = 'und';

// ¿Dos líneas del mismo producto venden lo mismo? Ambas sueltas, o ambas con la
// misma presentación (por id: una copia sin id, de una presentación ya borrada,
// no se junta con nada).
const sameLinePresentation = (a?: LinePresentation, b?: LinePresentation): boolean =>
  a === undefined || b === undefined ? a === b : a.id !== undefined && a.id === b.id;

interface CartState {
  carts: Cart[];
  activeCartId: string;
  saleCompletionCount: number;
  toast: string | null;
  // Artículo-vehículo que se quiso agregar: el POS abre el selector de chasis.
  vehiclePickFor: Product | null;
  // Plato o ingrediente al que le falta un ingrediente: el POS pregunta «¿Vender igual?».
  venderIgualPara: VenderIgualPara | null;
}

/** Lo que no alcanza, con el texto de la pregunta: un artículo que se quiso agregar,
 *  o el aumento de cantidad de una línea (se suma a lo que tenga al contestar). */
export type VenderIgualPara =
  | { product: Product; quantity: number; presentation?: ProductPresentation; mensaje: string }
  | { cartItemId: string; aumento: number; mensaje: string };

/** Ya comparado con las recetas (ver useAgregarAlCarrito / useCambiarCantidad):
 *  `comparada` = alcanza o baja, sin tope de existencias; `sinTope` = el cajero dijo
 *  «Vender igual»: sin tope y la línea queda marcada. */
export type OpcionesDeTope = { sinTope?: boolean; comparada?: boolean };

interface CartActions {
  // `quantity` es para quien agrega varias unidades de una vez (alta desde Venta
  // rápida); sin él se suma 1, como siempre. Con `presentation` la línea se vende
  // por paquete/caja: `quantity` cuenta presentaciones, no unidades base. Un producto
  // que no se vende suelto (`soldLoose === false`) se rechaza si llega sin presentación
  // (código escaneado o botón viejo): si no, el cobro fallaría recién al final.
  // `opciones` (plato con receta o ingrediente ya comparado): ver OpcionesDeTope.
  addItem: (
    product: Product, quantity?: number, presentation?: ProductPresentation, opciones?: OpcionesDeTope,
  ) => void;
  addQuickItem: (input: QuickItemInput) => void;
  // Una moto con su chasis: línea propia, cantidad 1, precio de la unidad si tiene.
  addVehicleItem: (product: Product, vehicle: Vehicle) => void;
  closeVehiclePick: () => void;
  pedirVenderIgual: (x: VenderIgualPara) => void;
  cerrarVenderIgual: () => void;
  removeItem: (cartItemId: string) => void;
  updateQuantity: (cartItemId: string, quantity: number, opciones?: OpcionesDeTope) => void;
  setCustomPrice: (cartItemId: string, price: number | undefined) => void;
  clearCart: () => void;
  completeSale: () => void;

  addCart: () => void;
  removeCart: (cartId: string) => void;
  setActiveCart: (cartId: string) => void;
  setSelectedCustomer: (customer: Customer) => void;
  setCoupon: (coupon: Coupon | undefined) => void;
  /** Casilla «Entregar al cobrar» del carrito de una orden de Servicios. */
  setEntregaActiva: (activa: boolean) => void;

  _init: () => void;
}

export const getGenericCustomer = (): Customer => GENERIC_CUSTOMER;

// Precio unitario efectivo: el override manual del cajero siempre gana; si no
// hay override, se aplica el % de descuento del cliente seleccionado.
export const getEffectiveUnitPrice = (item: LineaACobrar, customer?: Customer): number => {
  // Artículo rápido: el precio tecleado es el final, sin precio por mayor ni
  // descuento del cliente (no hay producto del catálogo del que partir).
  if (item.isQuick) return quickUnitPrice(item);
  if (item.customPrice !== undefined) return item.customPrice;
  
  // 1. Determinar precio base (por mayor si cumple la cantidad mínima, si no, al detalle)
  let basePrice = item.product.price;
  if (
    // El precio por mayor es por unidad base: una línea con presentación nunca lo
    // usa (`lineProduct` ya le quita esos campos; esto es una segunda barrera).
    !item.presentation &&
    item.product.wholesalePrice !== undefined &&
    item.product.wholesalePrice !== null &&
    item.product.wholesaleMinQuantity !== undefined &&
    item.product.wholesaleMinQuantity !== null &&
    // roundQty: un carrito guardado antes del catálogo de unidades puede traer
    // residuo flotante y 24.999999999 no debe perder el precio por mayor.
    roundQty(item.quantity) >= item.product.wholesaleMinQuantity
  ) {
    basePrice = item.product.wholesalePrice;
  }

  // 2. Aplicar descuento de cliente si aplica
  const discount = customer?.discountPercentage ?? 0;
  if (discount > 0) return round2(basePrice * (1 - discount / 100));
  return basePrice;
};

/** La línea como entra en los totales (totales-venta.ts): de aquí salen los del carrito
 *  y los de la cuenta de un pedido del restaurante. */
export const lineaDeTotales = (item: LineaACobrar, customer?: Customer): LineaDelCarrito => ({
  bruto: getEffectiveUnitPrice(item, customer) * item.quantity,
  itbis: item.product.itbis,
  ...(item.propina ? { propina: item.propina } : {}),
});

const createNewCart = (): Cart => {
  return {
    id: `cart-${Date.now()}-${Math.random()}`,
    items: [],
    selectedCustomer: getGenericCustomer(),
    quoteId: undefined,
  };
};

type CartStore = CartState & CartActions;

const cartStore = create<CartStore>()(
  persist(
    (set, get) => ({
      carts: [],
      activeCartId: '',
      saleCompletionCount: 0,
      toast: null,
      vehiclePickFor: null,
      venderIgualPara: null,

      // Initializer
      _init: () => {
        // This function is called once to set up the initial state.
        if (get().carts.length === 0) {
          const newCart = createNewCart();
          set({ carts: [newCart], activeCartId: newCart.id });
        }
      },

      // Actions
      addItem: (product, quantity = 1, presentation, opciones) => set(state => {
        // Un vehículo no entra suelto: cualquier vía (tarjeta, búsqueda, código)
        // termina en el selector de chasis.
        if (product.isVehicle) return { vehiclePickFor: product };
        const sinTope = opciones?.sinTope === true;
        const sinLimite = sinTope || opciones?.comparada === true;
        const newCarts = state.carts.map(cart => {
          if (cart.id === state.activeCartId) {
            if (!presentation && !isSoldLoose(product)) {
              set({ toast: `«${product.name}» no se vende suelto.` });
              setTimeout(() => set({ toast: null }), 3000);
              return cart;
            }
            // Unidades base que trae lo que se agrega: 1 si es suelto. El stock se
            // compara siempre contra la suma de todas las líneas del producto en
            // unidades base (2 paquetes + 7 sueltas), no contra cada línea sola.
            const units = presentation?.units ?? 1;
            // Los productos sin inventario (platos preparados, servicios) se venden
            // siempre (Infinity). Suelto: lo que queda exacto, fracciones incluidas.
            // Con presentación: presentaciones enteras que todavía caben. Un plato con
            // receta o un ingrediente ya se comparó con las recetas antes de llegar aquí.
            const room = sinLimite ? Infinity : maxAddable(product, cart.items, units);
            if (room <= 0) {
              if (presentation) {
                const restante = roundQty(product.stock - baseQtyInCart(product.id, cart.items));
                const etiqueta = presentationLabel(presentation, getUnit(product.unit).short);
                set({ toast: `No alcanza para 1 ${etiqueta} de ${product.name} (quedan ${formatQuantity(restante, product.unit)}).` });
              } else {
                set({ toast: product.stock <= 0
                  ? `${product.name} no tiene existencias disponibles.`
                  : `Solo hay ${formatQuantity(product.stock, product.unit)} de ${product.name}.` });
              }
              setTimeout(() => set({ toast: null }), 3000);
              return cart;
            }
            // Con `quantity` por defecto (1) y unidades contables el stock es
            // entero, así que esto sigue siendo 1; nunca pasa de lo que queda. Una
            // presentación se cuenta de a una, así que va entera aunque la unidad
            // base sea medible (3 sacos de 125 lb, nunca 2.5).
            const toAdd = normalizeQty(Math.min(quantity, room), presentation ? COUNTABLE_UNIT : product.unit);
            // Find an item with the same product ID, the same presentation (or both
            // loose) and no custom price
            // Las líneas de un caso del taller (o de un pedido del restaurante, o de una
            // estadía) no se fusionan: su cantidad es la del caso (o la del plato, o la cuenta).
            const existingItem = cart.items.find(item =>
              item.product.id === product.id
              && item.customPrice === undefined
              && !item.serviceItemId
              && !item.restaurantItemId
              && !item.hotelChargeId
              && sameLinePresentation(item.presentation, presentation));
            if (existingItem) {
              // If found, just increase its quantity
              return {
                ...cart,
                items: cart.items.map(item =>
                  item.cartItemId === existingItem.cartItemId
                    ? { ...item, quantity: roundQty(item.quantity + toAdd), ...(sinTope ? { sinTope: true } : {}) }
                    : item
                ),
              };
            }
            // If not found, add a new line item. Con presentación, la línea lleva el
            // precio de la presentación como precio de lista y una copia de ella.
            const newCartItem: CartItem = {
                cartItemId: `item-${Date.now()}-${Math.random()}`,
                product: lineProduct(product, presentation),
                quantity: toAdd,
                ...(presentation ? { presentation: toLinePresentation(presentation) } : {}),
                ...(sinTope ? { sinTope: true } : {}),
            };
            return { ...cart, items: [...cart.items, newCartItem] };
          }
          return cart;
        });
        return { carts: newCarts };
      }),

      addVehicleItem: (product, vehicle) => set(state => ({
        vehiclePickFor: null,
        carts: state.carts.map(cart =>
          cart.id === state.activeCartId
            ? {
                ...cart,
                items: [...cart.items, {
                  cartItemId: `item-${Date.now()}-${Math.random()}`,
                  product: { ...product, name: vehicleLineName(vehicle), price: vehicle.price ?? product.price },
                  quantity: 1,
                  vehicleId: vehicle.id,
                }],
              }
            : cart
        ),
      })),

      closeVehiclePick: () => set({ vehiclePickFor: null }),

      pedirVenderIgual: (x) => set({ venderIgualPara: x }),
      cerrarVenderIgual: () => set({ venderIgualPara: null }),

      // Siempre línea nueva: `addItem` fusiona por `product.id`, y los artículos
      // rápidos comparten el id vacío, así que dos distintos se juntarían.
      addQuickItem: (input) => set(state => ({
        carts: state.carts.map(cart =>
          cart.id === state.activeCartId
            ? { ...cart, items: [...cart.items, buildQuickCartItem(input, `item-${Date.now()}-${Math.random()}`)] }
            : cart
        ),
      })),

      removeItem: (cartItemId) => set(state => {
        const active = state.carts.find(c => c.id === state.activeCartId);
        // El caso se cobra con todas sus líneas: la base rechaza el cobro si falta
        // alguna. Para no cobrar una, se le pone precio 0 o se quita en el caso.
        if (active?.items.find(i => i.cartItemId === cartItemId)?.serviceItemId) {
          setTimeout(() => set({ toast: null }), 3000);
          return { toast: 'Esta línea viene de una orden de servicio: quítala allí o vacía el carrito.' };
        }
        // Igual con el pedido del restaurante: la base exige todos sus platos.
        if (active?.items.find(i => i.cartItemId === cartItemId)?.restaurantItemId) {
          setTimeout(() => set({ toast: null }), 3000);
          return { toast: 'Este plato viene de un pedido: anúlalo en Pedidos o vacía el carrito.' };
        }
        // Y con la cuenta de una estadía: la base exige las líneas que se abrieron.
        if (active?.items.find(i => i.cartItemId === cartItemId)?.hotelChargeId) {
          setTimeout(() => set({ toast: null }), 3000);
          return { toast: active.hotelReservationId
            ? 'Es el depósito de una reserva: cámbialo en Hotel o vacía el carrito.'
            : 'Viene de una estadía: quítala en Hotel o vacía el carrito.' };
        }
        return {
          carts: state.carts.map(cart =>
            cart.id === state.activeCartId
              ? { ...cart, items: cart.items.filter(item => item.cartItemId !== cartItemId) }
              : cart
          ),
        };
      }),

      // Normaliza aquí, no en la UI: así cualquier origen de la cantidad (input
      // del carrito, botones ±, editor de precio) queda cubierto por igual.
      updateQuantity: (cartItemId, quantity, opciones) => set(state => {
        const carts = state.carts.map(cart => {
          if (cart.id === state.activeCartId) {
            const itemToUpdate = cart.items.find(item => item.cartItemId === cartItemId);
            if (!itemToUpdate) return cart;
            if (itemToUpdate.vehicleId) {
              set({ toast: 'Cada moto va en su propia línea: agrega otra unidad desde el inventario.' });
              setTimeout(() => set({ toast: null }), 3000);
              return cart;
            }
            if (itemToUpdate.serviceItemId) {
              set({ toast: 'La cantidad viene de la orden de servicio: cámbiala allí.' });
              setTimeout(() => set({ toast: null }), 3000);
              return cart;
            }
            if (itemToUpdate.restaurantItemId) {
              // El editor de precio manda siempre la cantidad: si es la misma, nada que avisar.
              if (quantity !== itemToUpdate.quantity) {
                set({ toast: 'La cantidad viene del pedido: cámbiala en Pedidos.' });
                setTimeout(() => set({ toast: null }), 3000);
              }
              return cart;
            }
            if (itemToUpdate.hotelChargeId) {
              // Igual que con un plato.
              if (quantity !== itemToUpdate.quantity) {
                set({ toast: cart.hotelReservationId
                  ? 'El depósito de una reserva va una sola vez.'
                  : 'La cantidad viene de la estadía: cámbiala en Hotel.' });
                setTimeout(() => set({ toast: null }), 3000);
              }
              return cart;
            }
            // La unidad manda: contables se redondean a entero, medibles a 3
            // decimales (la escala real de products.stock en la base). Una línea con
            // presentación cuenta presentaciones, que son enteras siempre.
            const qty = normalizeQty(quantity, itemToUpdate.presentation ? COUNTABLE_UNIT : itemToUpdate.product.unit);
            if (!Number.isFinite(qty) || qty <= 0) {
              // Remove item if quantity is zero or less
              return { ...cart, items: cart.items.filter(item => item.cartItemId !== cartItemId) };
            }
            // Unidades base de las demás líneas del producto + las de esta línea con
            // la cantidad nueva (qty × unidades de su presentación).
            const baseQtyAfter = baseQtyInCart(itemToUpdate.product.id, cart.items, cartItemId)
              + lineBaseQty({ quantity: qty, presentation: itemToUpdate.presentation });
            // roundQty sobre la SUMA: sin él, 1.7 + 0.3 da 2.0000000000000004 y
            // dispararía un falso "stock insuficiente" contra un stock de 2.
            // Ya comparada con las recetas, o aceptada con «Vender igual»: no se frena.
            const sinLimite = opciones?.sinTope || opciones?.comparada || itemToUpdate.sinTope;
            if (!sinLimite && itemToUpdate.product.tracksStock
                && roundQty(baseQtyAfter) > itemToUpdate.product.stock) {
              set({ toast: `Solo hay ${formatQuantity(itemToUpdate.product.stock, itemToUpdate.product.unit)} de ${itemToUpdate.product.name}.` });
              setTimeout(() => set({ toast: null }), 3000);
              return cart;
            }
            return {
              ...cart,
              items: cart.items.map(item =>
                item.cartItemId === cartItemId
                  ? { ...item, quantity: qty, ...(opciones?.sinTope ? { sinTope: true } : {}) }
                  : item
              ),
            };
          }
          return cart;
        });
        return { carts };
      }),

      setCustomPrice: (cartItemId, price) => set(state => {
        const newCarts = state.carts.map(cart => {
            if (cart.id === state.activeCartId) {
                const itemToChange = cart.items.find(item => item.cartItemId === cartItemId);
                if (!itemToChange || itemToChange.precioFijo) return cart;

                // Partir la línea (1 al precio nuevo + el resto al viejo) solo
                // tiene sentido con unidades contables y cantidad entera > 1.
                // En medibles (1.7 lb) el precio se aplica a toda la línea: si
                // no, quedaría una línea de 1 y otra de 0.7000000000000002, y
                // con 0.5 lb se partía en 1 y -0.5.
                // Una línea del taller no se parte: el caso la cobra entera, una vez.
                // Un plato del restaurante tampoco (la base lo exige en una sola línea), ni
                // un producto de la cuenta de una habitación.
                const canSplit = !itemToChange.serviceItemId
                  && !itemToChange.restaurantItemId
                  && !itemToChange.hotelChargeId
                  && !unitAllowsDecimals(itemToChange.product.unit)
                  && Number.isInteger(itemToChange.quantity)
                  && itemToChange.quantity > 1;

                if (!canSplit || price === undefined) {
                    return {
                        ...cart,
                        items: cart.items.map(item =>
                            item.cartItemId === cartItemId ? { ...item, customPrice: price } : item
                        )
                    };
                }

                // If quantity > 1 and a new custom price is set, split the item
                const newItems = cart.items.filter(item => item.cartItemId !== cartItemId);
                
                // The item with the new price (quantity 1)
                const discountedItem: CartItem = {
                    ...itemToChange,
                    cartItemId: `item-${Date.now()}-${Math.random()}`, // New unique ID for the split item
                    quantity: 1,
                    customPrice: price
                };
                
                // The remaining items with original price and adjusted quantity
                const remainingItem: CartItem = {
                    ...itemToChange,
                    quantity: roundQty(itemToChange.quantity - 1),
                };
                
                newItems.push(remainingItem, discountedItem);

                return { ...cart, items: newItems };
            }
            return cart;
        });
        return { carts: newCarts };
      }),

      clearCart: () => set(state => ({
        carts: state.carts.map(cart =>
          cart.id === state.activeCartId
            ? { ...cart, items: [], selectedCustomer: getGenericCustomer(), coupon: undefined, serviceId: undefined, serviceNumber: undefined, entrega: undefined, restaurantOrderId: undefined, propinaLegal: undefined, hotelStayId: undefined, hotelDarSalida: undefined, hotelReservationId: undefined }
            : cart
        ),
      })),
      
      completeSale: () => set(state => {
        const activeCart = state.carts.find(c => c.id === state.activeCartId);
        if (!activeCart || activeCart.items.length === 0) return {};
        
        let remainingCarts = state.carts.filter(cart => cart.id !== state.activeCartId);
        if (remainingCarts.length === 0) {
          remainingCarts = [createNewCart()];
        }
        
        const newActiveCartId = remainingCarts[0].id;
        
        return {
          carts: remainingCarts,
          activeCartId: newActiveCartId,
          saleCompletionCount: state.saleCompletionCount + 1,
        };
      }),

      addCart: () => set(state => {
        if (state.carts.length >= MAX_CARTS) {
          set({ toast: `No se pueden crear más de ${MAX_CARTS} carritos.` });
          setTimeout(() => set({ toast: null }), 3000);
          return {};
        }
        const newCart = createNewCart();
        return {
          carts: [...state.carts, newCart],
          activeCartId: newCart.id,
          toast: null,
        };
      }),

      removeCart: (cartId) => set(state => {
        if (state.carts.length <= 1) return {}; 

        const newCarts = state.carts.filter(cart => cart.id !== cartId);
        let newActiveId = state.activeCartId;

        if (state.activeCartId === cartId) {
          newActiveId = newCarts[0]?.id || '';
        }

        return { carts: newCarts, activeCartId: newActiveId };
      }),

      setActiveCart: (cartId) => set({ activeCartId: cartId }),
      
      setSelectedCustomer: (customer) => set(state => ({
        carts: state.carts.map(cart =>
          // Un cupón pertenece a un cliente específico: si cambia el cliente, se
          // descarta; si es el mismo (se le acaba de guardar el RNC), se queda.
          cart.id === state.activeCartId
            ? { ...cart, selectedCustomer: customer, coupon: cuponAlCambiarCliente(cart.selectedCustomer?.id, customer.id, cart.coupon) }
            : cart
        ),
      })),

      setCoupon: (coupon) => set(state => ({
        carts: state.carts.map(cart =>
          cart.id === state.activeCartId ? { ...cart, coupon } : cart
        ),
      })),

      setEntregaActiva: (activa) => set(state => ({
        carts: state.carts.map(cart =>
          cart.id === state.activeCartId && cart.entrega ? { ...cart, entrega: { ...cart.entrega, activa } } : cart
        ),
      })),
    }),
    {
      name: 'sellalles-cart-storage', // name of the item in the storage (must be unique)
      // El selector de chasis y la pregunta «¿Vender igual?» no sobreviven a una recarga.
      partialize: (s) => ({ ...s, vehiclePickFor: null, venderIgualPara: null }),
      storage: createJSONStorage(() => localStorage), // (optional) by default, 'localStorage' is used
      onRehydrateStorage: (state) => {
        // This is called when the storage is rehydrated
        return (state, error) => {
          if (error) {
            console.error('An error happened during storage rehydration', error);
          } else {
             if (state && state.carts.length === 0) {
               state._init();
            }
          }
        }
      },
    }
  )
);

// Vacía todos los carritos y arranca uno nuevo en blanco. Se llama al
// cambiar de empresa activa (login, logout, cambio de impersonación) para
// que el carrito de una empresa nunca se filtre a otra en el mismo navegador.
export function resetCartStore(): void {
  const newCart = createNewCart();
  cartStore.setState({ carts: [newCart], activeCartId: newCart.id, saleCompletionCount: 0, toast: null, venderIgualPara: null });
}

// Carga una cotización como carrito activo. Función a nivel de módulo para
// poder llamarla desde páginas fuera del CartProvider (p. ej. /quotes): actúa
// sobre el store persistido, y el POS lo lee al navegar.
// Devuelve false si ya hay MAX_CARTS carritos con artículos.
export function openQuoteCart(items: CartItem[], customer: Customer | undefined, quoteId: string): boolean {
  const state = cartStore.getState();
  const active = state.carts.find(c => c.id === state.activeCartId);
  const newCart: Cart = {
    id: `cart-${Date.now()}-${Math.random()}`,
    items,
    selectedCustomer: customer ?? getGenericCustomer(),
    quoteId,
  };
  if (active && active.items.length === 0) {
    cartStore.setState({
      carts: state.carts.map(c => (c.id === active.id ? newCart : c)),
      activeCartId: newCart.id,
    });
    return true;
  }
  if (state.carts.length < MAX_CARTS) {
    cartStore.setState({ carts: [...state.carts, newCart], activeCartId: newCart.id });
    return true;
  }
  return false;
}

// Carga una orden de Servicios como carrito activo para cobrarla. Si ya hay un
// carrito con esa orden, lo reemplaza (las líneas pudieron cambiar en la orden).
// Con `entrega`, al grabar la venta la orden se entrega sola («Cobrar y entregar»).
// Devuelve false si ya hay MAX_CARTS carritos con artículos.
export function openServiceCart(
  items: CartItem[], customer: Customer | undefined, serviceId: string,
  entrega?: { recoge?: string; terminar?: boolean },
): boolean {
  const state = cartStore.getState();
  const newCart: Cart = {
    id: `cart-${Date.now()}-${Math.random()}`,
    items,
    selectedCustomer: customer ?? getGenericCustomer(),
    serviceId,
    ...(entrega ? { entrega: { activa: true, ...entrega } } : {}),
  };
  const existing = state.carts.find(c => c.serviceId === serviceId);
  const active = state.carts.find(c => c.id === state.activeCartId);
  const target = existing ?? (active && active.items.length === 0 ? active : undefined);
  if (target) {
    cartStore.setState({
      carts: state.carts.map(c => (c.id === target.id ? newCart : c)),
      activeCartId: newCart.id,
    });
    return true;
  }
  if (state.carts.length < MAX_CARTS) {
    cartStore.setState({ carts: [...state.carts, newCart], activeCartId: newCart.id });
    return true;
  }
  return false;
}

// Carga un pedido del restaurante como carrito activo para cobrarlo (como
// openServiceCart). Si ya hay un carrito con ese pedido, lo reemplaza (los platos
// pudieron cambiar). Con `propina`, el pedido lleva el 10 % de ley.
// Devuelve false si ya hay MAX_CARTS carritos con artículos.
export function openRestaurantCart(
  items: CartItem[], orderId: string, customer?: Customer, propina?: Cart['propinaLegal'],
): boolean {
  const state = cartStore.getState();
  const newCart: Cart = {
    id: `cart-${Date.now()}-${Math.random()}`,
    items,
    selectedCustomer: customer ?? getGenericCustomer(),
    restaurantOrderId: orderId,
    ...(propina ? { propinaLegal: propina } : {}),
  };
  const existing = state.carts.find(c => c.restaurantOrderId === orderId);
  const active = state.carts.find(c => c.id === state.activeCartId);
  const target = existing ?? (active && active.items.length === 0 ? active : undefined);
  if (target) {
    cartStore.setState({
      carts: state.carts.map(c => (c.id === target.id ? newCart : c)),
      activeCartId: newCart.id,
    });
    return true;
  }
  if (state.carts.length < MAX_CARTS) {
    cartStore.setState({ carts: [...state.carts, newCart], activeCartId: newCart.id });
    return true;
  }
  return false;
}

// De qué es un cobro del hotel: la cuenta de una estadía, o el depósito de una reserva.
type CobroDeHotel = { hotelStayId: string; hotelDarSalida?: true } | { hotelReservationId: string };

// Si el carrito es el de esa estadía o esa reserva (los id no se repiten entre las dos).
const esDeHotel = (cart: Cart, id: string) => cart.hotelStayId === id || cart.hotelReservationId === id;

// Si hay dónde abrir el cobro de esa estadía o reserva: su carrito, el activo si está vacío, o
// uno nuevo. Se mira antes de pedirle el cobro a la base (ver abrirCobroDeEstadia).
export function cabeCarritoDeHotel(id: string): boolean {
  const { carts, activeCartId } = cartStore.getState();
  return carts.length < MAX_CARTS
    || carts.some(c => esDeHotel(c, id) || (c.id === activeCartId && c.items.length === 0));
}

// Si el POS de este equipo ya tiene abierto el cobro de esa estadía, o del depósito de esa
// reserva: volver a abrirlo lo reemplaza.
export const hayCarritoDeHotel = (id: string): boolean =>
  cartStore.getState().carts.some(c => esDeHotel(c, id) && c.items.length > 0);

// Carga la cuenta de una estadía del hotel, o el depósito de una reserva, como carrito activo
// para cobrarla (como openServiceCart). Si ya hay un carrito de lo mismo, lo reemplaza: la base
// solo acepta las líneas de la última vez que se abrió el cobro.
// Devuelve false si ya hay MAX_CARTS carritos con artículos.
export function openHotelCart(items: CartItem[], cobro: CobroDeHotel, customer?: Customer): boolean {
  const id = 'hotelStayId' in cobro ? cobro.hotelStayId : cobro.hotelReservationId;
  if (!cabeCarritoDeHotel(id)) return false;
  const state = cartStore.getState();
  const newCart: Cart = {
    id: `cart-${Date.now()}-${Math.random()}`,
    items,
    selectedCustomer: customer ?? getGenericCustomer(),
    ...cobro,
  };
  const existing = state.carts.find(c => esDeHotel(c, id));
  const active = state.carts.find(c => c.id === state.activeCartId);
  const target = existing ?? (active && active.items.length === 0 ? active : undefined);
  cartStore.setState({
    carts: target ? state.carts.map(c => (c.id === target.id ? newCart : c)) : [...state.carts, newCart],
    activeCartId: newCart.id,
  });
  return true;
}

// This context will provide the store to the components.
const CartContext = createContext<typeof cartStore | undefined>(undefined);

export function CartProvider({ children }: { children: ReactNode }) {
  // Initialize the store only on the client-side and only once.
  useEffect(() => {
    // Check if carts are empty after potential rehydration
    if (cartStore.getState().carts.length === 0) {
      cartStore.getState()._init();
    }
  }, []);

  return <CartContext.Provider value={cartStore}>{children}</CartContext.Provider>;
}

export const useCart = () => {
  const store = useContext(CartContext);
  if (!store) {
    throw new Error('useCart must be used within a CartProvider');
  }
  
  // This allows components to subscribe to changes.
  const state = useStore(store);

  // Config de la sucursal activa: ¿los precios ya traen el ITBIS?
  const { appUser } = useAuth();
  const { branches } = useBranches();
  const activeBranch =
    branches.find((b) => b.id === appUser?.activeBranchId) ??
    branches.find((b) => b.name === appUser?.branch);
  const itbisIncluded = !!activeBranch?.itbisIncluded;

  // Derived state calculations
  const activeCart = state.carts.find(cart => cart.id === state.activeCartId);

  const selectedCustomer = activeCart?.selectedCustomer;

  // Los totales salen de las líneas tal cual se cobran. Con un pedido del restaurante
  // que lleva el 10 % de ley, la propina ya va dentro de `total`.
  const lineas = (activeCart?.items ?? []).map((item) => lineaDeTotales(item, selectedCustomer));
  const ajustes = { itbisIncluido: itbisIncluded, propina: activeCart?.propinaLegal };
  const { subtotal, itbisAmount, propinaLegal, total } = totalesDelCarrito(lineas, ajustes);
  // Lo que se cobra y se guarda. El cobro (checkout-dialog) lo muestra y createSale lo
  // graba con esta misma función.
  const calcularCobro = (exenta: boolean) => totalesDeCobro(lineas, ajustes, exenta);
  // Con esto no se cobra: el total en pantalla no es el del pedido.
  const bloqueoDelCobro = propinaSinDesglosar(ajustes, lineas)
    ? 'El 10 % va incluido en el precio, pero los precios de esta sucursal no traen el ITBIS. '
      + `Corrígelo en ${dondeSeCorrigeElDiez(activeCart?.items ?? [])}, `
      + 'o recarga la página si ya lo cambiaste.'
    : undefined;
  // Una cotización no lleva propina, ni la de las líneas: al cobrarla es una venta normal.
  const totalesSinPropina = totalesDelCarrito(
    lineas.map(({ propina: _propina, ...linea }) => linea), { itbisIncluido: itbisIncluded },
  );

  const totalItems = roundQty(activeCart?.items.reduce((acc, item) => acc + item.quantity, 0) || 0);
  // Cantidad de renglones. Sumar cantidades no sirve para contar artículos
  // cuando el carrito mezcla libras con unidades (y "4.7" no cabe en el badge).
  const totalLines = activeCart?.items.length ?? 0;

  const totalDiscount = activeCart?.items.reduce((acc, item) => {
    const price = getEffectiveUnitPrice(item, selectedCustomer);
    if (price < item.product.price) {
      return acc + (item.product.price - price) * item.quantity;
    }
    return acc;
  }, 0) || 0;

  const createSale = (options: {
    paymentMethod: 'cash' | 'card' | 'transfer' | 'credit' | 'financing';
    branchId: string;
    /** Solo el dinero: aquí se le suma el valor de los artículos recibidos. */
    amountPaid: number;
    tradeIns?: TradeInDraft[];
    paymentReference?: string;
    downPaymentMethod?: 'cash' | 'card' | 'transfer';
    downPaymentReference?: string;
    financingDetails?: FinancingDetails;
    notes?: string;
    userName?: string;
    userEmail?: string;
    // Comprobante fiscal pedido en el cobro. El tipo por defecto sale de la
    // ficha del cliente, pero el cajero puede cambiarlo para esta venta sin
    // tener que editar el cliente (cliente de paso que pide crédito fiscal).
    ncfRequested?: boolean;
    ncfType?: NcfType;
    // Vendedor elegido en el cobro (módulo de comisiones). Sin él, la base pone
    // a quien cobra.
    sellerId?: string;
  }): Omit<Sale, 'id'> & { id: string } => {
    if (!activeCart) throw new Error("No active cart to create sale from");
    if (bloqueoDelCobro) throw new Error(bloqueoDelCobro);

    const { paymentMethod, branchId, paymentReference, downPaymentMethod, downPaymentReference, financingDetails, notes } = options;
    // Lo pagado con la venta incluye los artículos recibidos; el inicial en dinero, no.
    const tradeIns = options.tradeIns ?? [];
    const dinero = options.amountPaid;
    const amountPaid = tradeIns.length ? pagadoDeLaVenta(dinero, tradeIns) : dinero;

    // Régimen especial con comprobante (E44/B14): la venta va exenta de ITBIS.
    // El cobro (checkout-dialog) muestra lo mismo con la misma regla. Los totales
    // van redondeados a centavos, que es lo que guarda la base.
    const exenta = ventaExentaDeItbis(options.ncfRequested ?? false, options.ncfType);
    const totales = calcularCobro(exenta);

    let paymentStatus: Sale['paymentStatus'] = 'paid';
    if (paymentMethod === 'financing' || financingDetails) {
        paymentStatus = 'in_financing';
    } else if (paymentMethod === 'credit') {
        paymentStatus = 'credit';
    } else if (amountPaid < totales.total) {
        paymentStatus = 'credit';
    }

    const userName = options.userName ?? localStorage.getItem('userName') ?? undefined;
    const userEmail = options.userEmail ?? localStorage.getItem('userEmail') ?? undefined;

    // Congela en cada línea el precio realmente cobrado: si el cajero no puso
    // un precio manual pero el cliente tiene descuento, ese precio pasa a ser
    // el customPrice guardado (trazabilidad histórica en sale_items).
    const items = activeCart.items.map((item) => {
      let linea = item;
      if (item.customPrice === undefined) {
        const effectivePrice = getEffectiveUnitPrice(item, activeCart.selectedCustomer);
        if (effectivePrice < item.product.price) linea = { ...item, customPrice: effectivePrice };
      }
      // Exenta: cada línea se guarda sin ITBIS (sale_items.itbis), que es lo que
      // lee el e-CF para marcarla exenta y lo que imprime el recibo.
      return exenta ? { ...linea, product: { ...linea.product, itbis: false } } : linea;
    });

    return {
      id: '', // el id real (uuid) lo genera la base al guardar
      items,
      subtotal: totales.subtotal,
      itbisAmount: totales.itbisAmount,
      total: totales.total,
      propinaLegal: totales.propinaLegal, // 0 si nada del carrito lleva el 10 % de ley
      itbisIncluded, // congelado para que el recibo desglose igual siempre
      paymentMethod,
      paymentStatus: paymentStatus,
      amountPaid,
      ...(tradeIns.length ? {
        tradeInTotal: totalRecibido(tradeIns),
        tradeIns: tradeIns.map(({ name, identifier, value, agreedValue, isrDescontado }) => ({ name, identifier, value, agreedValue, isrDescontado })),
        tradeInDrafts: tradeIns,
      } : {}),
      paymentReference,
      // Solo relevante cuando hay abono inicial en venta a crédito/financiada.
      downPaymentMethod: dinero > 0 && (paymentStatus === 'credit' || paymentStatus === 'in_financing') ? downPaymentMethod : undefined,
      downPaymentReference: dinero > 0 && (paymentStatus === 'credit' || paymentStatus === 'in_financing') ? downPaymentReference : undefined,
      customer: activeCart.selectedCustomer,
      customerId: activeCart.selectedCustomer?.id,
      createdAt: new Date(),
      branchId,
      financingDetails,
      payments: [],
      notes,
      userName,
      userEmail,
      sellerId: options.sellerId,
      ncf: undefined, // lo asigna la base desde ncf_sequences, solo si se pidió
      ncfRequested: options.ncfRequested ?? false,
      ncfType: options.ncfType ?? activeCart.selectedCustomer?.ncfType ?? 'consumer',
      quoteId: activeCart.quoteId, // si vino de una cotización, se marcará convertida
      serviceId: activeCart.serviceId, // si es un caso del taller, la base lo marca cobrado
      restaurantOrderId: activeCart.restaurantOrderId, // si es un pedido del restaurante, la base lo marca cobrado
      hotelStayId: activeCart.hotelStayId, // si es una estadía del hotel, la base comprueba sus líneas
      couponId: activeCart.coupon?.id, // se canjea en el servidor tras crear la venta
      coupon: activeCart.coupon, // solo para mostrarlo en el recibo
    };
  };

  return {
    ...state,
    activeCart,
    subtotal,
    itbisAmount,
    itbisIncluded,
    propinaLegal,
    total,
    calcularCobro,
    bloqueoDelCobro,
    totalesSinPropina,
    totalItems,
    totalLines,
    totalDiscount,
    createSale,
    getGenericCustomer,
  };
};
