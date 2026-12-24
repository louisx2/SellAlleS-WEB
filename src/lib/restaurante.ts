// Reglas puras del Restaurante: plato armado, estaciones, tiempos y estado de la
// mesa. Sin React ni Supabase, y solo `import type` (Node la carga en las pruebas).
// Los mensajes de validarEleccion se repiten igual en SQL: no los cambies sueltos.
import type {
  ChosenOption, OptionGroup, RestaurantItemStatus, RestaurantOrder, RestaurantOrderItem,
  RestaurantOrderStatus, RestaurantOrderType, RestaurantPlace, RestaurantSettings,
} from './types';
import type { AjustesDelCarrito } from './totales-venta';

export const ORDER_TYPE_LABEL: Record<RestaurantOrderType, string> = {
  table: 'Mesa',
  counter: 'Mostrador',
  takeout: 'Para llevar',
  delivery: 'Delivery',
  room: 'Habitación',
};

export const ITEM_STATUS_LABEL: Record<RestaurantItemStatus, string> = {
  pending: 'Por enviar',
  in_kitchen: 'En cocina',
  ready: 'Listo',
  delivered: 'Entregado',
  void: 'Anulado',
};

/** Día del negocio ('AAAA-MM-DD') en hora de RD: UTC−4 fijo, sin horario de verano. */
export function fechaDeNegocio(d: Date): string {
  return new Date(d.getTime() - 4 * 3_600_000).toISOString().slice(0, 10);
}

/** Precio del plato armado: base más lo que suma cada opción, a centavos. */
export function precioDelPlato(base: number, elegidas: Pick<ChosenOption, 'priceDelta'>[]): number {
  const total = elegidas.reduce((s, o) => s + o.priceDelta, base);
  return Math.round(total * 100) / 100;
}

/** «Plato del día (Moro, Habichuela, Chivo)»; sin opciones, solo el nombre. */
export function nombreDelPlato(producto: string, elegidas: Pick<ChosenOption, 'name'>[]): string {
  return elegidas.length ? `${producto} (${elegidas.map((o) => o.name).join(', ')})` : producto;
}

/** El nombre del plato sin el « (A, B)» que le pone `nombreDelPlato`. */
export function nombreBaseDelPlato(nombre: string, opciones: { name: string }[]): string {
  if (!opciones.length) return nombre;
  const sufijo = ` (${opciones.map((o) => o.name).join(', ')})`;
  return nombre.endsWith(sufijo) ? nombre.slice(0, nombre.length - sufijo.length) : nombre;
}

/**
 * Las líneas de la tarjeta de cocina; `de` dice de qué plato es un ticket que solo trae opciones.
 * En el ticket principal (`de` null), `aparte` son las opciones del plato que se preparan en otra
 * estación, para que quien arma el plato sepa que llegan por separado.
 */
export function lineasDelTicket(
  parts: string[],
  item: { name: string; options: { name: string }[] },
): { lineas: string[]; de: string | null; aparte: string[] } {
  const base = nombreBaseDelPlato(item.name, item.options);
  const de = parts[0] === base ? null : base;
  const propias = parts.slice(1);
  const aparte = de === null ? item.options.map((o) => o.name).filter((n) => !propias.includes(n)) : [];
  return { lineas: parts, de, aparte };
}

/** null si la elección vale; si no, el mensaje para el mesero. */
export function validarEleccion(grupos: OptionGroup[], ids: string[], hoy: string): string | null {
  const ordenados = [...grupos].sort((a, b) => a.position - b.position);
  const todas = ordenados.flatMap((g) => g.options);
  for (const id of ids) {
    if (!todas.some((o) => o.id === id)) return 'Esa opción no es de este plato.';
  }
  for (const id of ids) {
    const o = todas.find((x) => x.id === id)!;
    if (!o.isAvailable || o.soldOutOn === hoy) return `«${o.name}» no hay hoy.`;
  }
  for (const g of ordenados) {
    const n = g.options.filter((o) => ids.includes(o.id)).length;
    if (n < g.minSelect) {
      return g.minSelect === 1 ? `Elige ${g.name}.` : `Elige al menos ${g.minSelect} en ${g.name}.`;
    }
  }
  for (const g of ordenados) {
    const n = g.options.filter((o) => ids.includes(o.id)).length;
    if (n > g.maxSelect) return `En ${g.name} van como máximo ${g.maxSelect}.`;
  }
  return null;
}

/**
 * A qué estación va cada parte del plato. Las opciones con estación propia (distinta de
 * la del producto) van a la suya; el resto se queda con la del producto. Sin ninguna
 * estación en juego, una sola fila con `stationId: null` (la pantalla «Todas»).
 */
export function estacionesDelPlato(
  estacionDelProducto: string | null,
  elegidas: Pick<ChosenOption, 'name' | 'stationId'>[],
  nombre: string,
): { stationId: string | null; parts: string[] }[] {
  const propias = new Map<string, string[]>();
  const sueltas: string[] = [];
  for (const o of elegidas) {
    if (o.stationId && o.stationId !== estacionDelProducto) {
      propias.set(o.stationId, [...(propias.get(o.stationId) ?? []), o.name]);
    } else {
      sueltas.push(o.name);
    }
  }
  const filas: { stationId: string | null; parts: string[] }[] = [];
  if (estacionDelProducto || sueltas.length > 0 || propias.size === 0) {
    filas.push({ stationId: estacionDelProducto, parts: [nombre, ...sueltas] });
  }
  for (const [stationId, parts] of propias) filas.push({ stationId, parts });
  return filas;
}

/** Color del contador de una comanda según los minutos que lleva. */
export function colorDelTiempo(
  minutos: number,
  s: Pick<RestaurantSettings, 'warnMinutes' | 'lateMinutes'>,
): 'normal' | 'warn' | 'late' {
  if (minutos >= s.lateMinutes) return 'late';
  if (minutos >= s.warnMinutes) return 'warn';
  return 'normal';
}

/** La pantalla de un pedido. */
export const rutaDelPedido = (id: string) => `/restaurante/pedido?id=${id}`;

type Mesa = Pick<RestaurantPlace, 'id' | 'name'>;

/** El nombre de una mesa de la sucursal; «Mesa» si ya no está. */
export const nombreDeMesa = (places: Mesa[], id: string): string =>
  places.find((p) => p.id === id)?.name ?? 'Mesa';

/** Las mesas de la cuenta, la principal y después las unidas: «Mesa 3 + Mesa 4». Sin
 *  principal, solo las unidas; sin ninguna, null. */
export function mesasDelPedido(o: Pick<RestaurantOrder, 'placeId' | 'joinedPlaceIds'>, places: Mesa[]): string | null {
  return [...(o.placeId ? [o.placeId] : []), ...o.joinedPlaceIds].map((id) => nombreDeMesa(places, id)).join(' + ') || null;
}

/** Los tipos que se pueden abrir: los de la sucursal; Mesa solo si usa mesas y Habitación solo
 *  con Hotel encendido. */
export function tiposDisponibles(
  s: Pick<RestaurantSettings, 'orderTypes' | 'usesTables'>, conHotel: boolean,
): RestaurantOrderType[] {
  return s.orderTypes.filter((t) => (t !== 'table' || s.usesTables) && (t !== 'room' || conHotel));
}

/** Los tipos que se marcan en Configuración. */
export const tiposQueSeConfiguran = (conHotel: boolean): RestaurantOrderType[] =>
  (Object.keys(ORDER_TYPE_LABEL) as RestaurantOrderType[]).filter((t) => t !== 'room' || conHotel);

// ── Habitaciones ─────────────────────────────────────────────────────────────

/** «Cargado a la habitación 102»; si el número no se pudo leer, sin número (nunca vacío). */
export const conHabitacion = (texto: string, habitacion: string | undefined): string =>
  habitacion ? `${texto} ${habitacion}` : texto;

/** «Hab. 102» en uno de servicio al cuarto o cargado a una habitación; en los demás, null. */
export function habitacionDelPedido(
  o: Pick<RestaurantOrder, 'orderType' | 'status' | 'hotelStayId'>, habitacion: string | undefined,
): string | null {
  // `hotelStayId` queda en uno pagado con la habitación; la base lo borra al regresar o reabrir.
  if (o.orderType !== 'room' && o.status !== 'room_charged' && !o.hotelStayId) return null;
  return habitacion ? `Hab. ${habitacion}` : 'Habitación';
}

/** Dónde va el pedido: sus mesas y, sin ninguna, su habitación. */
export function lugarDelPedido(
  o: Pick<RestaurantOrder, 'placeId' | 'joinedPlaceIds' | 'orderType' | 'status' | 'hotelStayId'>,
  places: Mesa[],
  habitacion?: string,
): string | null {
  return mesasDelPedido(o, places) ?? habitacionDelPedido(o, habitacion);
}

/** El estado de un pedido activo, en la lista de una mesa con varios. */
export function estadoDelPedidoEnTexto(status: RestaurantOrderStatus, habitacion?: string): string {
  if (status === 'open') return 'Por cobrar';
  return status === 'room_charged' ? conHabitacion('Cargado a la habitación', habitacion) : 'Cobrado';
}

/** Una habitación a la que se puede cargar. El Restaurante no ve nada más del huésped. */
export type HabitacionParaCargar = { stayId: string; habitacion: string; huesped: string | null };

/** «102 · Nombre»; por horas puede no haber huésped. */
export const textoDeHabitacion = (h: HabitacionParaCargar): string => `${h.habitacion} · ${h.huesped || 'Sin nombre'}`;

/** En orden natural («2» antes que «10»): la base las da por texto. */
export const ordenarHabitaciones = (lista: HabitacionParaCargar[]): HabitacionParaCargar[] =>
  [...lista].sort((a, b) => a.habitacion.localeCompare(b.habitacion, 'es', { numeric: true }));

const sinTildes = (t: string) => t.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase().trim();

/** Por número o por nombre, sin mirar tildes ni mayúsculas. */
export function buscarHabitaciones(lista: HabitacionParaCargar[], busqueda: string): HabitacionParaCargar[] {
  const q = sinTildes(busqueda);
  return q ? lista.filter((h) => sinTildes(`${h.habitacion} ${h.huesped ?? ''}`).includes(q)) : lista;
}

/** Un pedido pagado o cargado sigue activo mientras quede algún plato por entregar. */
export function pedidoActivo(
  o: Pick<RestaurantOrder, 'status'>,
  items: Pick<RestaurantOrderItem, 'status'>[],
): boolean {
  if (o.status === 'open') return true;
  if (o.status === 'cancelled') return false;
  return items.some((i) => i.status !== 'delivered' && i.status !== 'void');
}

/** Dónde sale el pedido en Pedidos: arriba (`activo`), en «Cargados a habitaciones» (cargado y sin
 *  nada por entregar: sigue a mano para regresarlo) o en ningún lado. `ventaAnulada` = a un cobrado
 *  le falta algo por cobrar. */
export function grupoDelPedido(
  o: Pick<RestaurantOrder, 'status'>,
  items: Pick<RestaurantOrderItem, 'status'>[],
  ventaAnulada: boolean,
): 'activo' | 'cargado' | null {
  if (pedidoActivo(o, items) || (o.status === 'paid' && ventaAnulada)) return 'activo';
  return o.status === 'room_charged' ? 'cargado' : null;
}

/** Cuántos días hacia atrás se consultan los cargados: los de estadías cerradas sin pagar no se
 *  acumulan. Los más viejos se alcanzan desde la cuenta de la habitación. */
const DIAS_DE_CARGADOS = 30;

/** El `or` de la consulta de Pedidos: los abiertos, los cargados recientes y los cobrados de hoy y ayer. */
export function filtroDePedidos(ahora: Date): string {
  const haceDias = (n: number) => new Date(ahora.getTime() - n * 86_400_000);
  return 'status.eq.open,'
    + `and(status.eq.room_charged,room_charged_at.gte."${haceDias(DIAS_DE_CARGADOS).toISOString()}"),`
    + `and(status.eq.paid,business_date.gte.${fechaDeNegocio(haceDias(1))})`;
}

/** La hora en que se cargó, en hora de RD; de otro día, con la fecha delante («22/12 3:05 p. m.»). */
export function momentoDeCarga(cuando: Date, ahora: Date): string {
  const hora = new Intl.DateTimeFormat('es-DO', {
    timeZone: 'America/Santo_Domingo', hour: 'numeric', minute: '2-digit', hour12: true,
  }).format(cuando);
  const dia = fechaDeNegocio(cuando);
  return dia === fechaDeNegocio(ahora) ? hora : `${dia.slice(8)}/${dia.slice(5, 7)} ${hora}`;
}

export function estadoDeLaMesa(
  o: { activo: boolean; items: Pick<RestaurantOrderItem, 'status'>[] } | null,
): 'free' | 'busy' | 'ready' {
  if (!o || !o.activo) return 'free';
  return o.items.some((i) => i.status === 'ready') ? 'ready' : 'busy';
}

export type PedidoCobrado = {
  staffId: string | null;
  commissionRate: number | null;
  sale: { total: number; itbisAmount: number; propinaLegal?: number; cancelled: boolean };
};

const redondear = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

/** Vendido y comisión por camarero. Base = total − ITBIS − propina legal (igual que `baseComisionable` en
 *  comisiones.ts; se repite aquí para que Node cargue este archivo sin dependencias).
 *  Las ventas anuladas no cuentan; sin % congelado la venta suma pero no comisiona;
 *  staffId null = «Sin camarero». De mayor a menor vendido. */
export function porCamarero(pedidos: PedidoCobrado[]): { staffId: string | null; pedidos: number; vendido: number; comision: number }[] {
  const mapa = new Map<string | null, { staffId: string | null; pedidos: number; vendido: number; comision: number }>();
  for (const p of pedidos) {
    if (p.sale.cancelled) continue;
    const base = redondear(p.sale.total - p.sale.itbisAmount - (p.sale.propinaLegal ?? 0));
    const acc = mapa.get(p.staffId) ?? { staffId: p.staffId, pedidos: 0, vendido: 0, comision: 0 };
    acc.pedidos += 1;
    acc.vendido = redondear(acc.vendido + base);
    if (p.commissionRate != null) acc.comision = redondear(acc.comision + (base * p.commissionRate) / 100);
    mapa.set(p.staffId, acc);
  }
  return Array.from(mapa.values()).sort((a, b) => b.vendido - a.vendido);
}

/** La propina legal que dejaron los pedidos de cada camarero, para repartirla. Las ventas
 *  anuladas y las que no la llevan no cuentan; staffId null = «Sin camarero». */
export function repartoDePropina(
  pedidos: { staffId: string | null; propina: number; cancelled: boolean }[],
): { staffId: string | null; pedidos: number; propina: number }[] {
  const mapa = new Map<string | null, { staffId: string | null; pedidos: number; propina: number }>();
  for (const p of pedidos) {
    if (p.cancelled || !(p.propina > 0)) continue;
    const acc = mapa.get(p.staffId) ?? { staffId: p.staffId, pedidos: 0, propina: 0 };
    acc.pedidos += 1;
    acc.propina = redondear(acc.propina + p.propina);
    mapa.set(p.staffId, acc);
  }
  return Array.from(mapa.values()).sort((a, b) => b.propina - a.propina);
}

/** El 10 % de las facturas de Hotel que no es de ningún pedido (noches y depósitos), sin lo
 *  devuelto: a cada venta se le resta lo de sus pedidos, que ya sale por camarero. Recibe las
 *  ventas vivas con su `restaurant_room_sales`. */
export function propinaDeHabitaciones(ventas: any[]): number {
  const neto = (x: any) => Math.round(Number(x.propina_legal ?? 0) * 100) - Math.round(Number(x.returned_propina ?? 0) * 100);
  return ventas.reduce((suma, v) => {
    const dePedidos = ((v.restaurant_room_sales ?? []) as any[]).reduce((s, r) => s + neto(r), 0);
    return suma + Math.max(0, neto(v) - dePedidos);
  }, 0) / 100;
}

/** ¿Este pedido lleva la propina legal? Activada en la sucursal, para su tipo de
 *  pedido y sin que el gerente la haya quitado. */
export function propinaAplica(
  s: Pick<RestaurantSettings, 'tipEnabled' | 'tipOrderTypes'>,
  o: Pick<RestaurantOrder, 'orderType' | 'tipWaived'>,
): boolean {
  return s.tipEnabled && !o.tipWaived && s.tipOrderTypes.includes(o.orderType);
}

/** Cómo se calcula la cuenta del pedido: para `totalesDeCobro` y `propinaSinDesglosar`,
 *  los mismos ajustes con los que el carrito del POS lo va a cobrar. */
export function ajustesDeLaCuenta(
  s: Pick<RestaurantSettings, 'tipEnabled' | 'tipOrderTypes' | 'tipIncluded'>,
  o: Pick<RestaurantOrder, 'orderType' | 'tipWaived'>,
  itbisIncluido: boolean,
): AjustesDelCarrito {
  return { itbisIncluido, ...(propinaAplica(s, o) ? { propina: { incluida: s.tipIncluded } } : {}) };
}

/** Qué se puede hacer con el 10 % de este pedido (aparte del permiso): quitarlo, volver
 *  a ponerlo, o nada si el pedido no lo lleva o ya está cerrado. */
export function accionDePropina(
  s: Pick<RestaurantSettings, 'tipEnabled' | 'tipOrderTypes'>,
  o: Pick<RestaurantOrder, 'status' | 'orderType' | 'tipWaived'>,
): 'quitar' | 'poner' | null {
  if (o.status !== 'open' || !propinaAplica(s, { orderType: o.orderType, tipWaived: false })) return null;
  return o.tipWaived ? 'poner' : 'quitar';
}

type AjustesDePropina = Pick<RestaurantSettings, 'tipEnabled' | 'tipOrderTypes' | 'tipIncluded'>;

/** Los ajustes del 10 % tal como se guardan, o lo que falta para guardarlos.
 *  `itbisIncluido` undefined = todavía no se sabe cómo trabaja la sucursal. */
export function propinaAGuardar(
  p: AjustesDePropina,
  tiposPermitidos: RestaurantOrderType[],
  itbisIncluido: boolean | undefined,
): { ok: true; data: AjustesDePropina } | { ok: false; error: string } {
  if (p.tipEnabled && !p.tipOrderTypes.some((t) => tiposPermitidos.includes(t))) {
    return { ok: false, error: 'Elige en qué tipos de pedido se cobra el 10 % de ley.' };
  }
  return {
    ok: true,
    data: {
      tipEnabled: p.tipEnabled,
      // La base no acepta la lista vacía, tampoco con el 10 % apagado.
      tipOrderTypes: p.tipOrderTypes.length > 0 ? p.tipOrderTypes : ['table'],
      tipIncluded: p.tipIncluded && itbisIncluido !== false,
    },
  };
}

export type Turno = { orderId: string; numero: number; nombre: string | null; desde: Date };

/** Un pedido de un día de negocio anterior sigue en la pantalla de turnos si su hora fue hace menos de esto. */
const TURNO_DE_AYER_MS = 3 * 3_600_000;

/**
 * Pantalla de turnos: pedidos de mostrador y para llevar (también los ya cobrados)
 * que están en cocina o listos para recoger. Los anulados no cuentan. Salen los del
 * día de negocio `hoy` (AAAA-MM-DD, como fechaDeNegocio) y, de un día anterior, solo los
 * que se enviaron (en cocina) o se pusieron listos hace menos de 3 horas de `ahora`: lo
 * que se mandó a las 11:55 p. m. no se borra a la medianoche, pero un #2 de ayer que
 * nadie entregó no sale toda la noche junto al #2 de hoy.
 */
export function turnosDePedidos(
  orders: RestaurantOrder[],
  itemsByOrder: Map<string, RestaurantOrderItem[]>,
  hoy: string,
  ahora: Date,
): { preparando: Turno[]; listos: Turno[] } {
  const preparando: Turno[] = [];
  const listos: Turno[] = [];
  const reciente = (t: Turno) => ahora.getTime() - t.desde.getTime() < TURNO_DE_AYER_MS;
  for (const o of orders) {
    if (o.status === 'cancelled') continue;
    if (o.orderType !== 'counter' && o.orderType !== 'takeout') continue;
    const deHoy = o.businessDate === hoy;
    const items = itemsByOrder.get(o.id) ?? [];
    const enCocina = items.filter((i) => i.status === 'in_kitchen');
    const hechos = items.filter((i) => i.status === 'ready');
    const base = { orderId: o.id, numero: o.number, nombre: o.customerName || null };
    if (enCocina.length > 0) {
      const t = Math.min(...enCocina.map((i) => i.sentAt?.getTime() ?? Infinity));
      const turno = { ...base, desde: new Date(Number.isFinite(t) ? t : o.createdAt?.getTime() ?? 0) };
      if (deHoy || reciente(turno)) preparando.push(turno);
    } else if (hechos.length > 0) {
      const t = Math.max(...hechos.map((i) => i.readyAt?.getTime() ?? 0));
      const turno = { ...base, desde: new Date(t) };
      if (deHoy || reciente(turno)) listos.push(turno);
    }
  }
  preparando.sort((a, b) => a.numero - b.numero);
  listos.sort((a, b) => b.desde.getTime() - a.desde.getTime());
  return { preparando, listos };
}
