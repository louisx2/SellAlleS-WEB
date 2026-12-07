// Reglas puras de la página del QR de la mesa (/mesa). Sin React ni Supabase y
// sin imports en tiempo de ejecución (Node la carga en las pruebas).
import type { OptionGroup, RestaurantItemStatus } from './types';

/** Igual que ENLACE_BASE de taller.ts; se repite para que Node cargue este archivo sin dependencias. */
const ENLACE_BASE = 'https://sellalles.com';

/** Forma del JSON de `restaurante_qr_menu`. */
export type MenuQr = {
  negocio: string;
  logo: string | null;
  sucursal: string;
  mesa: string;
  /** Día del negocio (AAAA-MM-DD). */
  hoy: string;
  itbisIncluido: boolean;
  propina: { aplica: boolean; incluida: boolean };
  platos: {
    productId: string;
    nombre: string;
    precio: number;
    imagen: string | null;
    categoria: string | null;
    posicion: number;
    grupos: {
      id: string; nombre: string; min: number; max: number; posicion: number;
      opciones: { id: string; nombre: string; delta: number; posicion: number }[];
    }[];
  }[];
};

export type SolicitudQr = {
  id: string;
  tipo: 'order' | 'waiter' | 'bill';
  estado: 'pending' | 'accepted' | 'rejected' | 'done';
  motivo: string | null;
  creada: string;
};

/** Forma del JSON de `restaurante_qr_estado`. */
export type EstadoQr = {
  solicitudes: SolicitudQr[];
  pedido: null | { numero: number | string; platos: { nombre: string; cantidad: number; estado: RestaurantItemStatus }[] };
};

export type LineaCarritoQr = {
  productId: string;
  cantidad: number;
  opciones: string[];
  nota: string | null;
  /** Solo para mostrar: el servidor arma el nombre y el precio. */
  nombre: string;
  precio: number;
};

export const MAX_CANTIDAD_QR = 20;
export const MAX_LINEAS_QR = 30;

export const ESTADO_SOLICITUD_CLIENTE: Record<'pending' | 'accepted' | 'rejected' | 'done', string> = {
  pending: 'Esperando que lo confirmen',
  accepted: 'Confirmado',
  rejected: 'No se aceptó',
  done: 'Atendido',
};

/** Texto del estado para el cliente: la llamada y la cuenta no se confirman, solo se atienden. */
export function estadoDeSolicitud(
  tipo: 'order' | 'waiter' | 'bill',
  estado: keyof typeof ESTADO_SOLICITUD_CLIENTE,
): string {
  if (estado === 'pending' && tipo !== 'order') return 'Ya le avisamos';
  return ESTADO_SOLICITUD_CLIENTE[estado];
}

export const ESTADO_PLATO_CLIENTE: Record<RestaurantItemStatus, string> = {
  pending: 'Confirmado',
  in_kitchen: 'En cocina',
  ready: 'Listo',
  delivered: 'Entregado',
  void: 'Anulado',
};

/** Los grupos de un plato del menú del QR, en la forma que usa `ElegirOpciones`.
 *  El servidor solo manda lo que hay hoy, así que todo viene disponible. */
export function gruposDelPlato(p: MenuQr['platos'][number]): OptionGroup[] {
  return p.grupos.map((g) => ({
    id: g.id,
    productId: p.productId,
    name: g.nombre,
    minSelect: g.min,
    maxSelect: g.max,
    position: g.posicion,
    options: g.opciones.map((o) => ({
      id: o.id,
      groupId: g.id,
      name: o.nombre,
      priceDelta: o.delta,
      isAvailable: true,
      soldOutOn: null,
      stationId: null,
      position: o.posicion,
    })),
  }));
}

const claveOpciones = (ids: string[]) => [...ids].sort().join('|');

/** Suma la línea nueva al carrito: mismo plato, mismas opciones y misma nota se juntan (tope 20). */
export function agregarAlCarrito(lineas: LineaCarritoQr[], nueva: LineaCarritoQr): LineaCarritoQr[] {
  const i = lineas.findIndex((l) =>
    l.productId === nueva.productId && claveOpciones(l.opciones) === claveOpciones(nueva.opciones) && (l.nota ?? null) === (nueva.nota ?? null));
  if (i < 0) return [...lineas, { ...nueva, cantidad: Math.min(nueva.cantidad, MAX_CANTIDAD_QR) }];
  return lineas.map((l, j) => (j === i ? { ...l, cantidad: Math.min(l.cantidad + nueva.cantidad, MAX_CANTIDAD_QR) } : l));
}

/** ¿Sumar esta línea pasaría de 20 en una línea ya existente (o en la nueva)? */
export function excedeElMaximo(lineas: LineaCarritoQr[], nueva: LineaCarritoQr): boolean {
  const i = lineas.findIndex((l) =>
    l.productId === nueva.productId && claveOpciones(l.opciones) === claveOpciones(nueva.opciones) && (l.nota ?? null) === (nueva.nota ?? null));
  return (i < 0 ? 0 : lineas[i].cantidad) + nueva.cantidad > MAX_CANTIDAD_QR;
}

export function subtotalDelCarrito(lineas: Pick<LineaCarritoQr, 'precio' | 'cantidad'>[]): number {
  return Math.round(lineas.reduce((s, l) => s + l.precio * l.cantidad, 0) * 100) / 100;
}

export function errorDelCarrito(lineas: LineaCarritoQr[]): string | null {
  if (lineas.length === 0) return 'Agrega al menos un plato.';
  if (lineas.length > MAX_LINEAS_QR) return 'Son demasiados platos en un solo pedido.';
  return null;
}

/** Lo que recibe `restaurante_qr_enviar` en `p_platos`. */
export function paraEnviar(lineas: LineaCarritoQr[]): { productId: string; cantidad: number; opciones: string[]; nota: string | null }[] {
  return lineas.map((l) => ({ productId: l.productId, cantidad: l.cantidad, opciones: l.opciones, nota: l.nota }));
}

/** El enlace corto que va dentro del QR de la mesa. */
export function enlaceDeMesa(code: string, empresaSlug: string): string {
  return `${ENLACE_BASE}/${empresaSlug || 'menu'}/c/${code}`;
}

export type AvisosMesa = { pedidos: number; camarero: boolean; cuenta: boolean };

/** Lo que espera cada mesa del personal: solo cuentan las solicitudes pendientes. */
export function avisosPorMesa(
  solicitudes: { placeId: string; kind: 'order' | 'waiter' | 'bill'; status: string }[],
): Map<string, AvisosMesa> {
  const m = new Map<string, AvisosMesa>();
  for (const s of solicitudes) {
    if (s.status !== 'pending') continue;
    let a = m.get(s.placeId);
    if (!a) { a = { pedidos: 0, camarero: false, cuenta: false }; m.set(s.placeId, a); }
    if (s.kind === 'order') a.pedidos += 1;
    else if (s.kind === 'waiter') a.camarero = true;
    else a.cuenta = true;
  }
  return m;
}
