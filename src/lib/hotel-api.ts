// Lo que el Hotel escribe en la base, con tipos: las RPC, y los ajustes, tipos y habitaciones,
// que van por tabla. Devuelven `{ ok: true, data } | { ok: false, error }` con el mensaje que
// escribió la base, que ya viene en español y listo para mostrar.
// Las `_hotel_*` y `hotel_vincular_venta` no se llaman desde la app.
import { SUFIJO_THUMB } from '@/components/products/product-image';
import { chocoConOtro, repetirSiChoca, sinRespuesta } from '@/lib/hotel';
import { optimizarImagen } from '@/lib/image-optim';
import { supabase } from '@/lib/supabase/client';
import {
  enlaceToRow, hotelGuestToRow, hotelSettingsToRow, rowToHotelBlock, rowToHotelReservation, rowToHotelStay, rowToSaldoDeEstadia,
} from '@/lib/supabase/mappers';
import type {
  CuentaDeEstadia, DepositoDeReserva, HotelBlock, HotelGuest, HotelRateKind, HotelReservation, HotelSettings, HotelStay, LineaPendiente,
  SaldoDeEstadia,
} from '@/lib/types';

/** `sinRespuesta`: no se sabe si el cambio quedó hecho. Antes de repetir algo que suma (una
 *  entrada, unas noches) hay que volver a leer. */
export type RpcResult<T> = { ok: true; data: T } | { ok: false; error: string; sinRespuesta?: boolean };

const NO_LLEGO = 'No llegó la respuesta. Revisa el internet.';

/** Corta a los 20 segundos lo que no contesta: sin esto, lo que se apaga «mientras guarda» puede
 *  quedarse apagado para siempre. Lo que ya se envió puede seguir su curso en la base. */
export function conLimite<T>(hacer: (corte: AbortSignal) => PromiseLike<T>): Promise<T> {
  const control = new AbortController();
  let reloj: ReturnType<typeof setTimeout>;
  const limite = new Promise<never>((_, rechazar) => {
    reloj = setTimeout(() => { rechazar(new Error(NO_LLEGO)); control.abort(); }, 20_000);
  });
  // Con la carrera y no solo con la señal: antes de enviar, renovar la sesión también puede colgarse.
  return Promise.race([(async () => hacer(control.signal))(), limite]).finally(() => clearTimeout(reloj));
}

type Respuesta = { data: any; error: { code?: string; message: string } | null; status: number };
type Peticion = PromiseLike<Respuesta> & { abortSignal?: (corte: AbortSignal) => PromiseLike<Respuesta> };

/** Envía un cambio y lee lo que contestó la base. Nunca lanza: quien llama ya apagó sus botones y
 *  espera un resultado. */
async function enviar<T>(armar: () => Peticion, leer: (r: Respuesta) => RpcResult<T>): Promise<RpcResult<T>> {
  let enviada = false;
  try {
    const r = await repetirSiChoca(() => conLimite((corte) => {
      // Con la empresa en «solo facturación», el cliente no la envía (client.ts): por tabla lanza
      // al armarla, y la RPC vuelve ya rechazada, sin `abortSignal`.
      const peticion = armar();
      if (!peticion.abortSignal) return peticion;
      enviada = true;
      return peticion.abortSignal(corte);
    }));
    if (r.error && sinRespuesta(r.error, r.status)) return { ok: false, error: NO_LLEGO, sinRespuesta: true };
    return leer(r);
  } catch (e) {
    if (enviada) return { ok: false, error: NO_LLEGO, sinRespuesta: true };
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

const llamar = <T>(fn: string, args: Record<string, unknown>, leer: (data: any) => T): Promise<RpcResult<T>> =>
  enviar(() => supabase.rpc(fn, args), ({ data, error }) =>
    error ? { ok: false, error: textoDeError(error) } : { ok: true, data: leer(data) });

const nada = () => undefined;

/** Lo que dice la base. Un número que no cabe (22003), dos cambios que chocaron y la falta de conexión vienen en inglés. */
export function textoDeError(error: { code?: string; message: string }) {
  if (error.code === '22003') return 'Ese número es demasiado grande. Escribe uno más pequeño.';
  if (chocoConOtro(error)) return 'Otra persona guardó algo en el mismo momento. Inténtalo de nuevo.';
  // Chrome, Firefox y Safari, en ese orden.
  if (/failed to fetch|networkerror|load failed/i.test(error.message)) return 'No hay conexión. Revisa el internet e inténtalo de nuevo.';
  return error.message;
}

// ── Configuración (permiso «Hotel: configuración») ───────────────────────────

// Los checks de las tablas salen en inglés; se dicen en español por el nombre de la restricción.
const CHECKS: [string, string][] = [
  ['hotel_settings_rents', 'Deja encendida al menos una forma de alquilar: por noche o por horas.'],
  ['grace_minutes', 'Los minutos de gracia van de 0 a 120.'],
  ['warn_minutes', 'Los minutos de aviso van de 0 a 120.'],
  ['hotel_settings_deposit_percent', 'Escribe el porciento del depósito, de 1 a 100.'],
  ['hotel_room_types_capacity', 'La capacidad tiene que ser mayor que cero.'],
  ['hotel_room_types_name', 'Escribe el nombre del tipo de habitación.'],
  ['hotel_room_types_photos_max', 'Son hasta 6 fotos.'],
  ['hotel_rooms_name', 'Escribe el nombre de la habitación.'],
  ['hotel_rooms_out_of_service_reason', 'Escribe el motivo por el que está fuera de servicio.'],
  ['hotel_rooms_occupied_available', 'Una habitación ocupada no se apaga ni se saca de servicio.'],
];

const textoDeCheck = (mensaje: string) =>
  CHECKS.find(([nombre]) => mensaje.includes(nombre))?.[1] ?? 'Hay un dato que no es válido. Revísalo e inténtalo de nuevo.';

/** Un guardado por tabla. Un cambio que la RLS no deja pasar no da error: vuelve sin filas, y por
 *  eso se piden. */
const guardar = (armar: () => Peticion): Promise<RpcResult<void>> =>
  enviar(armar, ({ data, error }) => {
    if (error?.code === '42501' || (!error && !data?.length)) {
      return { ok: false, error: 'Tu rol no permite configurar el hotel.' };
    }
    // El nombre de la habitación es lo único que no se repite en una sucursal.
    if (error?.code === '23505') return { ok: false, error: 'Ya hay una habitación con ese nombre.' };
    if (error?.code === '23514') return { ok: false, error: textoDeCheck(error.message) };
    return error ? { ok: false, error: textoDeError(error) } : { ok: true, data: undefined };
  });

export const guardarAjustes = (ajustes: HotelSettings): Promise<RpcResult<void>> =>
  guardar(() => supabase.from('hotel_settings').upsert(hotelSettingsToRow(ajustes)).select('branch_id'));

export type DatosDeTipo = {
  name: string;
  description?: string | null;
  capacity?: number | null;
  position?: number;
  isActive?: boolean;
  /** Las URL, con la portada primero. */
  photos: string[];
};

// Lo que viene `undefined` no viaja: al crear vale lo de fábrica, y al cambiar se queda como estaba.
const tipoToRow = (t: Partial<DatosDeTipo>) => ({
  name: t.name, description: t.description, capacity: t.capacity, position: t.position, is_active: t.isActive,
  photos: t.photos,
});

export const agregarTipo = (branchId: string, tipo: DatosDeTipo): Promise<RpcResult<void>> =>
  guardar(() => supabase.from('hotel_room_types').insert({ branch_id: branchId, ...tipoToRow(tipo) }).select('id'));

export const guardarTipo = (id: string, cambios: Partial<DatosDeTipo>): Promise<RpcResult<void>> =>
  guardar(() => supabase.from('hotel_room_types').update(tipoToRow(cambios)).eq('id', id).select('id'));

/** Sube una foto de un tipo y su miniatura, como las de productos, y devuelve la URL pública de la
 *  grande. No toca el tipo: la lista de fotos se guarda con él. `sinRespuesta` si no hubo conexión. */
export async function subirFotoDeTipo(companyId: string, file: File): Promise<RpcResult<string>> {
  if (!file.type.startsWith('image/')) return { ok: false, error: 'Selecciona una imagen.' };
  // El tope es sobre el archivo elegido: lo que se sube sale comprimido.
  if (file.size > 20 * 1024 * 1024) return { ok: false, error: 'La imagen es muy grande: el máximo es 20 MB.' };
  let imagen: Awaited<ReturnType<typeof optimizarImagen>>;
  try {
    imagen = await optimizarImagen(file);
  } catch (e: any) {
    console.warn('No se pudo preparar la foto:', e?.message);
    return { ok: false, error: 'Prueba con otra imagen.' };
  }
  try {
    const { full, thumb, ext, mime } = imagen;
    // La carpeta de la empresa va primero: la policy del bucket lo exige.
    const id = crypto.randomUUID();
    const path = `${companyId}/hotel/${id}.${ext}`;
    const pathThumb = `${companyId}/hotel/${id}${SUFIJO_THUMB}.${ext}`;
    // Un año de caché: el nombre es nuevo y no se sobrescribe.
    const opciones = { cacheControl: '31536000', upsert: false, contentType: mime };
    const bucket = supabase.storage.from('product-images');
    const [grande, chica] = await conLimite(() => Promise.all([
      bucket.upload(path, full, opciones),
      bucket.upload(pathThumb, thumb, opciones),
    ]));
    if (grande.error) throw grande.error;
    // Sin miniatura, `ProductImage` cae a la grande.
    if (chica.error) console.warn('No se pudo subir la miniatura:', chica.error.message);
    return { ok: true, data: bucket.getPublicUrl(path).data.publicUrl };
  } catch (e: any) {
    console.warn('No se pudo subir la foto:', e?.message);
    // Los errores del almacén vienen en inglés.
    const sinRed = /failed to fetch|networkerror|load failed|no llegó/i.test(e?.message ?? '');
    return sinRed ? { ok: false, error: 'No hay conexión.', sinRespuesta: true }
      : { ok: false, error: 'No se pudo guardar: inténtalo de nuevo en un momento.' };
  }
}

// El enlace se enciende con su propia escritura y no con `guardarAjustes`: una «Forma de trabajo»
// abierta desde antes lo apagaría al guardar.
export const encenderEnlace = (branchId: string, encendido: boolean): Promise<RpcResult<void>> =>
  guardar(() => supabase.from('hotel_settings').upsert(enlaceToRow(branchId, encendido)).select('branch_id'));

/** Cambia el código del enlace: el que ya se compartió deja de funcionar. */
export const nuevoCodigoDeEnlace = (branchId: string): Promise<RpcResult<string>> =>
  llamar('hotel_nuevo_codigo_enlace', { p_branch_id: branchId }, (d) => d as string);

export type DatosDeHabitacion = {
  typeId: string;
  name: string;
  floor?: string | null;
  position?: number;
  isActive?: boolean;
  /** El motivo de «Fuera de servicio»; null = volver a servicio. */
  outOfServiceReason?: string | null;
};

const habitacionToRow = (h: Partial<DatosDeHabitacion>) => ({
  type_id: h.typeId, name: h.name, floor: h.floor, position: h.position, is_active: h.isActive,
  out_of_service_reason: h.outOfServiceReason,
});

/** Una o varias: entran todas o ninguna. Nacen listas. */
export const agregarHabitaciones = (branchId: string, habitaciones: DatosDeHabitacion[]): Promise<RpcResult<void>> =>
  guardar(() => supabase.from('hotel_rooms').insert(habitaciones.map((h) => ({
    branch_id: branchId,
    ...habitacionToRow(h),
    // En una lista, lo que falta viaja como null en vez de tomar el valor de fábrica.
    position: h.position ?? 0,
    is_active: h.isActive ?? true,
  }))).select('id'));

/** Los datos de la habitación. Lista o por limpiar, con `marcarHabitacion`. */
export const guardarHabitacion = (id: string, cambios: Partial<DatosDeHabitacion>): Promise<RpcResult<void>> =>
  guardar(() => supabase.from('hotel_rooms').update(habitacionToRow(cambios)).eq('id', id).select('id'));

export type DatosDeTarifa = {
  roomTypeId: string;
  name: string;
  kind: HotelRateKind;
  price: number;
  hours?: number | null;
  /** La hora extra (por horas) o el recargo por hora de salida tarde (por noche); null = no lleva. */
  extraHourPrice?: number | null;
  /** 'HH:MM'; null = la de la sucursal. */
  checkoutTime?: string | null;
  itbis?: boolean;
  isActive?: boolean;
  position?: number;
  /** «Sale en el enlace». */
  onLink?: boolean;
};

/** Crea la tarifa con su artículo o, con `id`, la cambia: lo que no viene se queda como estaba.
 *  Devuelve el id de la tarifa. */
export const guardarTarifa = (
  t: DatosDeTarifa | ({ id: string } & Partial<DatosDeTarifa>),
): Promise<RpcResult<string>> =>
  llamar('hotel_guardar_tarifa', {
    p: {
      id: 'id' in t ? t.id : undefined,
      room_type_id: t.roomTypeId, name: t.name, kind: t.kind, price: t.price, hours: t.hours,
      extra_hour_price: t.extraHourPrice, checkout_time: t.checkoutTime,
      itbis: t.itbis, is_active: t.isActive, position: t.position, on_link: t.onLink,
    },
  }, (d) => d.id as string);

/** Un precio por fecha: por días de la semana (0 es domingo) o entre fechas, las dos incluidas. */
export type DatosDePrecio = {
  rateId: string;
  weekdays: number[] | null;
  startsOn: string | null;
  endsOn: string | null;
  price: number;
  label?: string | null;
};

export const guardarPrecioPorFecha = (r: DatosDePrecio): Promise<RpcResult<void>> =>
  llamar('hotel_guardar_precio_por_fecha', {
    p: {
      rate_id: r.rateId, weekdays: r.weekdays, starts_on: r.startsOn, ends_on: r.endsOn, price: r.price, label: r.label ?? null,
    },
  }, nada);

export const quitarPrecioPorFecha = (id: string): Promise<RpcResult<void>> =>
  llamar('hotel_quitar_precio_por_fecha', { p_id: id }, nada);

// ── Limpieza ─────────────────────────────────────────────────────────────────

/** Lista (`limpia`) o por limpiar. La puede marcar limpieza o recepción. */
export const marcarHabitacion = (roomId: string, limpia: boolean): Promise<RpcResult<void>> =>
  llamar('hotel_marcar_habitacion', { p_room_id: roomId, p_limpia: limpia }, nada);

// ── La estadía ───────────────────────────────────────────────────────────────

/** El formulario completo del huésped: lo que no viene queda vacío. */
export type DatosDeEstadia = {
  guest: HotelGuest;
  /** A nombre de quién se factura; null = consumidor final. */
  customerId?: string | null;
  notes?: string | null;
};

export type DarEntrada = DatosDeEstadia & {
  branchId: string;
  roomId: string;
  rateId: string;
  /** Solo con una tarifa por noche. */
  noches?: number | null;
};

export const darEntrada = (e: DarEntrada): Promise<RpcResult<HotelStay>> =>
  llamar('hotel_dar_entrada', {
    p_branch_id: e.branchId, p_room_id: e.roomId, p_rate_id: e.rateId, p_noches: e.noches ?? null,
    p_guest: hotelGuestToRow(e.guest), p_customer_id: e.customerId ?? null, p_notes: e.notes ?? null,
  }, rowToHotelStay);

export const guardarHuesped = (stayId: string, d: DatosDeEstadia): Promise<RpcResult<void>> =>
  llamar('hotel_guardar_huesped', {
    p_stay_id: stayId, p_guest: hotelGuestToRow(d.guest), p_customer_id: d.customerId ?? null, p_notes: d.notes ?? null,
  }, nada);

export const agregarNoches = (stayId: string, noches: number): Promise<RpcResult<void>> =>
  llamar('hotel_agregar_noches', { p_stay_id: stayId, p_noches: noches }, nada);

export const agregarHoras = (stayId: string, horas: number): Promise<RpcResult<void>> =>
  llamar('hotel_agregar_horas', { p_stay_id: stayId, p_horas: horas }, nada);

export const agregarProducto = (stayId: string, productId: string, quantity: number): Promise<RpcResult<void>> =>
  llamar('hotel_agregar_producto', { p_stay_id: stayId, p_product_id: productId, p_quantity: quantity }, nada);

// Lo que baja la cuenta pide el permiso «Hotel: anular y perdonar» y un motivo. Los cambios de
// tarifa, de habitación y de precio pueden subirla o bajarla: el motivo hace falta si la bajan.

/** `noches`, solo si la tarifa nueva es por noche. */
export const cambiarTarifa = (
  stayId: string, rateId: string, noches?: number | null, reason?: string | null,
): Promise<RpcResult<void>> =>
  llamar('hotel_cambiar_tarifa', {
    p_stay_id: stayId, p_rate_id: rateId, p_noches: noches ?? null, p_reason: reason ?? null,
  }, nada);

/** Sin `rateId`, la cuenta se va tal cual; con ella, es además un cambio de tarifa. */
export const cambiarHabitacion = (
  stayId: string, roomId: string, rateId?: string | null, noches?: number | null, reason?: string | null,
): Promise<RpcResult<void>> =>
  llamar('hotel_cambiar_habitacion', {
    p_stay_id: stayId, p_room_id: roomId, p_rate_id: rateId ?? null, p_noches: noches ?? null, p_reason: reason ?? null,
  }, nada);

/** El precio de la noche, o el de las horas contratadas. */
export const cambiarPrecio = (stayId: string, price: number, reason?: string | null): Promise<RpcResult<void>> =>
  llamar('hotel_cambiar_precio', { p_stay_id: stayId, p_price: price, p_reason: reason ?? null }, nada);

export const quitarNoches = (stayId: string, noches: number, reason: string): Promise<RpcResult<void>> =>
  llamar('hotel_quitar_noches', { p_stay_id: stayId, p_noches: noches, p_reason: reason }, nada);

/** Quita un producto que no se ha cobrado. */
export const quitarCargo = (chargeId: string, reason: string): Promise<RpcResult<void>> =>
  llamar('hotel_quitar_cargo', { p_charge_id: chargeId, p_reason: reason }, nada);

/** Perdona todo el tiempo extra sin cobrar. */
export const perdonarExtra = (stayId: string, reason: string): Promise<RpcResult<void>> =>
  llamar('hotel_perdonar_extra', { p_stay_id: stayId, p_reason: reason }, nada);

export const anularEstadia = (stayId: string, reason: string): Promise<RpcResult<void>> =>
  llamar('hotel_anular_estadia', { p_stay_id: stayId, p_reason: reason }, nada);

// ── La cuenta, el cobro y la salida ──────────────────────────────────────────

/** La cuenta al día: corre el reloj del tiempo extra antes de leerla. */
export const leerCuenta = (stayId: string): Promise<RpcResult<CuentaDeEstadia>> =>
  llamar('hotel_cuenta', { p_stay_id: stayId }, (d) => ({ orders: [], openOrders: [], ...d }) as CuentaDeEstadia);

/** «No acepta cargos»: si el Restaurante puede cargarle pedidos a la habitación. */
export const aceptaCargos = (stayId: string, acepta: boolean): Promise<RpcResult<void>> =>
  llamar('hotel_acepta_cargos', { p_stay_id: stayId, p_acepta: acepta }, nada);

/** Lo que falta en cada estadía en casa, y en las que ya salieron y les anularon una venta. No
 *  corre el reloj: el tiempo extra entra en `pending` cuando algo lo apunta en la cuenta
 *  (`leerCuenta`, el cobro). `extraRunning` dice si ese tiempo que el reloj no ha contado
 *  dejaría más por cobrar: si pasa de lo pagado de más. */
export const leerSaldos = (branchId: string): Promise<RpcResult<SaldoDeEstadia[]>> =>
  llamar('hotel_saldos', { p_branch_id: branchId }, (d) => (d ?? []).map(rowToSaldoDeEstadia));

/** Apunta en la estadía lo que se va a cobrar (sin `chargeIds`, todo lo que falta; caben cargos y
 *  pedidos) y lo devuelve. Para abrirlo en el POS, `abrirCobroDeEstadia`. */
export const prepararCobro = (stayId: string, chargeIds?: string[]): Promise<RpcResult<LineaPendiente[]>> =>
  llamar('hotel_preparar_cobro', { p_stay_id: stayId, p_charge_ids: chargeIds ?? null }, (d) => d as LineaPendiente[]);

/** Solo sin nada por cobrar. */
export const darSalida = (stayId: string): Promise<RpcResult<void>> =>
  llamar('hotel_dar_salida', { p_stay_id: stayId }, nada);

/** Se fue sin pagar. También cierra a quien ya salió y le anularon una venta. */
export const cerrarSinPagar = (stayId: string, reason: string): Promise<RpcResult<void>> =>
  llamar('hotel_cerrar_sin_pagar', { p_stay_id: stayId, p_reason: reason }, nada);

// ── Reservas y bloqueos ──────────────────────────────────────────────────────

export type DatosDeReserva = {
  branchId: string;
  roomId: string;
  rateId: string;
  /** El día de llegada, 'YYYY-MM-DD'. */
  day: string;
  /** La hora de llegada, 'HH:MM'; solo con una tarifa por horas. */
  time?: string | null;
  /** Solo con una tarifa por noche. Las horas las pone la tarifa. */
  nights?: number | null;
  guestName: string;
  guestPhone?: string | null;
  people?: number | null;
  customerId?: string | null;
  notes?: string | null;
  /** El depósito; null, ninguno. Sin decirlo, al reservar es el que pide la sucursal y al editar se
   *  queda el que había. Uno ya cobrado no cambia. */
  deposit?: number | null;
};

// Al editar, lo que viene `undefined` no viaja y se queda como estaba; `null` lo borra.
const reservaToRow = (r: Partial<DatosDeReserva>) => ({
  branch_id: r.branchId, room_id: r.roomId, rate_id: r.rateId, day: r.day, time: r.time, nights: r.nights,
  guest_name: r.guestName, guest_phone: r.guestPhone, people: r.people, customer_id: r.customerId, notes: r.notes,
  deposit: r.deposit,
});

export const reservar = (r: DatosDeReserva): Promise<RpcResult<HotelReservation>> =>
  llamar('hotel_reservar', { p: reservaToRow(r) }, rowToHotelReservation);

/** Solo las confirmadas. Cambiar fecha o tarifa vuelve a tomar el precio de hoy; la habitación sola, no. */
export const editarReserva = (
  id: string, cambios: Partial<Omit<DatosDeReserva, 'branchId'>>,
): Promise<RpcResult<HotelReservation>> =>
  llamar('hotel_editar_reserva', { p_id: id, p: reservaToRow(cambios) }, rowToHotelReservation);

export const cancelarReserva = (id: string, reason: string): Promise<RpcResult<void>> =>
  llamar('hotel_cancelar_reserva', { p_id: id, p_reason: reason }, nada);

export const noLlego = (id: string, reason?: string | null): Promise<RpcResult<void>> =>
  llamar('hotel_no_llego', { p_id: id, p_reason: reason ?? null }, nada);

/** Confirma una petición del enlace con una habitación (`roomId`, obligatoria). Es siempre un trato de
 *  hoy: los precios, las horas y el depósito son los de ahora, no los que traía la petición. */
export const confirmarPeticion = (id: string, r: Partial<DatosDeReserva>): Promise<RpcResult<HotelReservation>> =>
  llamar('hotel_confirmar_peticion', { p_id: id, p: reservaToRow(r) }, rowToHotelReservation);

/** El cliente lee el motivo en su página. */
export const rechazarPeticion = (id: string, reason: string): Promise<RpcResult<void>> =>
  llamar('hotel_rechazar_peticion', { p_id: id, p_reason: reason }, nada);

/** Da entrada con la habitación, la tarifa y el precio de la reserva. Sin `customerId`, el
 *  cliente de la reserva. */
export const entradaDeReserva = (id: string, d: DatosDeEstadia): Promise<RpcResult<HotelStay>> =>
  llamar('hotel_entrada_de_reserva', {
    p_id: id, p_guest: hotelGuestToRow(d.guest), p_customer_id: d.customerId ?? null, p_notes: d.notes ?? null,
  }, rowToHotelStay);

export const leerDeposito = (id: string): Promise<RpcResult<DepositoDeReserva>> =>
  llamar('hotel_deposito', { p_id: id }, (d) => ({ ...d, sale: d.sale && { ...d.sale, fecha: new Date(d.sale.fecha) } }));

/** Mientras no esté cobrado: entre RD$0.01 y lo que vale la habitación. null lo quita. */
export const fijarDeposito = (id: string, amount: number | null): Promise<RpcResult<void>> =>
  llamar('hotel_fijar_deposito', { p_id: id, p_amount: amount }, nada);

/** Apunta en la reserva el depósito que se va a cobrar y lo devuelve. Para abrirlo en el POS,
 *  `abrirCobroDeDeposito`. */
export const prepararDeposito = (id: string): Promise<RpcResult<LineaPendiente[]>> =>
  llamar('hotel_preparar_deposito', { p_id: id }, (d) => d as LineaPendiente[]);

/** `desde` y `hasta` son 'YYYY-MM-DD', los dos incluidos. */
export const bloquear = (
  b: { branchId: string; roomId: string; desde: string; hasta: string; reason: string },
): Promise<RpcResult<HotelBlock>> =>
  llamar('hotel_bloquear', {
    p_branch_id: b.branchId, p_room_id: b.roomId, p_desde: b.desde, p_hasta: b.hasta, p_reason: b.reason,
  }, rowToHotelBlock);

export const quitarBloqueo = (id: string): Promise<RpcResult<void>> =>
  llamar('hotel_quitar_bloqueo', { p_id: id }, nada);
