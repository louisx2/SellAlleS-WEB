'use client';

import { useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { supabase } from '@/lib/supabase/client';
import { rowToCustomer, rowToProduct } from '@/lib/supabase/mappers';
import { conLimite, prepararCobro, prepararDeposito, textoDeError, type RpcResult } from '@/lib/hotel-api';
import { ESTADIA_NO_ENCONTRADA, impuestosDeLoPagadoDeMas, lineasDelCobro } from '@/lib/hotel';
import { cabeCarritoDeHotel, lineaDeTotales, openHotelCart } from '@/context/cart-provider';
import { useModules } from '@/context/modules-provider';
import type { DatosDeLaCuenta } from '@/hooks/use-hotel';
import { usePermission } from '@/hooks/use-permission';
import { totalesDeCobro } from '@/lib/totales-venta';
import { formatCurrency } from '@/lib/utils';
import type { Customer, LineaPendiente, Product } from '@/lib/types';
import { useAqui } from './use-aqui';

export type CobroResult = { ok: true } | { ok: false; error: string };

export const CARRITOS_LLENOS = 'Los carritos del POS están llenos. Cobra o cierra alguno e inténtalo de nuevo.';
const TARDO = 'El cobro tardó demasiado en abrir.';

/** Si esta persona puede cobrar una estadía: abrir el cobro la cambia (`hotel` editar, como lo
 *  pide `hotel_preparar_cobro`), y la venta se hace en el POS. */
export function usePuedeCobrarEstadias(): boolean {
  const { isModuleEnabled } = useModules();
  const editar = usePermission('hotel', 'edit');
  const pos = usePermission('pos', 'view');
  return editar && pos && isModuleEnabled('pos');
}

/** Abre en el POS un carrito con lo que falta por cobrar de la estadía (o solo esos cargos).
 *  Las líneas las da la base en este momento, y la venta solo entra con esas mismas
 *  (hotel_vincular_venta): si la cuenta cambia, hay que volver a abrir el cobro. */
export const abrirCobroDeEstadia = (stayId: string, chargeIds?: string[], darSalida = false): Promise<CobroResult> =>
  abrir({
    id: stayId, tabla: 'hotel_stays', noEsta: ESTADIA_NO_ENCONTRADA,
    preparar: () => prepararCobro(stayId, chargeIds),
    carrito: { hotelStayId: stayId, ...(darSalida ? { hotelDarSalida: true } : {}) },
  });

/** Abre en el POS un carrito con el depósito por cobrar de la reserva, a nombre de su cliente. La
 *  venta no lleva estadía; con el depósito cambiado, la reserva cancelada o ya en casa, no entra. */
export const abrirCobroDeDeposito = (reservationId: string): Promise<CobroResult> =>
  abrir({
    id: reservationId, tabla: 'hotel_reservations', noEsta: 'Reserva no encontrada.',
    preparar: () => prepararDeposito(reservationId),
    carrito: { hotelReservationId: reservationId },
  });

type PorAbrir = {
  id: string;
  /** De dónde sale el cliente a quien se factura. */
  tabla: 'hotel_stays' | 'hotel_reservations';
  noEsta: string;
  preparar: () => Promise<RpcResult<LineaPendiente[]>>;
  carrito: Parameters<typeof openHotelCart>[1];
};

async function abrir(cobro: PorAbrir): Promise<CobroResult> {
  // Quien llama ya dejó botones apagados: un fallo inesperado, o una red que no contesta, también
  // tiene que volver como error.
  try {
    return await conLimite((corte) => prepararYAbrir(cobro, corte));
  } catch (e) {
    return { ok: false, error: textoDeError({ message: e instanceof Error ? e.message : String(e) }) };
  }
}

async function prepararYAbrir({ id, tabla, noEsta, preparar, carrito }: PorAbrir, corte: AbortSignal): Promise<CobroResult> {
  // Antes que nada: preparar el cobro aguanta el reloj y deja viejo el carrito que otra caja
  // tenga abierto con esta estadía o reserva.
  if (!cabeCarritoDeHotel(id)) return { ok: false, error: CARRITOS_LLENOS };

  const { data: fila, error } = await supabase.from(tabla).select('customers(*)').eq('id', id).maybeSingle();
  if (error) return { ok: false, error: textoDeError(error) };
  if (!fila) return { ok: false, error: noEsta };

  // Ya se dijo que no se pudo: ni se prepara en la base ni se abre un carrito que nadie espera.
  if (corte.aborted) return { ok: false, error: TARDO };
  const pendientes = await preparar();
  if (!pendientes.ok) return pendientes;

  // Sin filtrar los activos: el artículo de una tarifa apagada queda archivado, y se cobra igual.
  const ids = [...new Set(pendientes.data.map((l) => l.productId))];
  const { data: filas, error: errorDeProductos } = await supabase.from('products').select('*').in('id', ids);
  if (errorDeProductos) return { ok: false, error: textoDeError(errorDeProductos) };
  const productos = new Map((filas ?? []).map((f) => [f.id as string, rowToProduct(f)]));
  const falta = pendientes.data.find((l) => !productos.has(l.productId));
  if (falta) return { ok: false, error: `No se encontró el artículo de «${falta.name}».` };

  if (corte.aborted) return { ok: false, error: TARDO };
  const cliente = (fila as any).customers;
  const ok = openHotelCart(lineasDelCobro(pendientes.data, productos), carrito, cliente ? rowToCustomer(cliente) : undefined);
  return ok ? { ok: true } : { ok: false, error: CARRITOS_LLENOS };
}

/** Lo que cobraría el POS por esas líneas, con impuestos: las mismas líneas y las mismas cuentas de
 *  su carrito, con el descuento del cliente en los productos. null si falta el artículo de alguna.
 *  Como el carrito, sin la exención de un régimen especial, que se decide al escoger el comprobante. */
export function totalesDePendientes(
  pendientes: LineaPendiente[], productos: Map<string, Product>, cliente: Customer | null, itbisIncluido: boolean,
) {
  if (pendientes.some((l) => !productos.has(l.productId))) return null;
  const lineas = lineasDelCobro(pendientes, productos).map((i) => lineaDeTotales(i, cliente ?? undefined));
  const bruto = lineas.reduce((s, l) => s + l.bruto, 0);
  const lista = pendientes.reduce((s, l) => s + l.quantity * l.unitPrice, 0);
  return { ...totalesDeCobro(lineas, { itbisIncluido }, false), descuento: Math.max(0, Math.round((lista - bruto) * 100) / 100) };
}

/** Abrir un cobro y pasar al POS. Si no se pudo, queda el motivo y se llama a `alFallar`, para
 *  volver a leer. `ir` dice si se va al POS. */
function useIrAlPos(alFallar: () => void) {
  const router = useRouter();
  const [abriendo, setAbriendo] = useState(false);
  const [error, setError] = useState('');
  const enCurso = useRef(false);
  const aqui = useAqui();

  const ir = async (abrirCobro: () => Promise<CobroResult>): Promise<boolean> => {
    if (enCurso.current) return false;
    enCurso.current = true;
    setAbriendo(true);
    setError('');
    const r = await abrirCobro();
    // Quien ya se fue a otra pantalla no se lleva al POS: el cobro lo espera allí.
    if (!aqui.current) return false;
    if (r.ok) { router.push('/pos'); return true; }
    enCurso.current = false;
    setAbriendo(false);
    setError(r.error);
    alFallar();
    return false;
  };
  return { ir, abriendo, error, olvidar: () => setError('') };
}

/** El cobro de una estadía; con `darSalida`, el recibo del POS lleva de vuelta a terminar la
 *  salida. */
export function useCobrar(stayId: string, alFallar: () => void) {
  const { ir, ...resto } = useIrAlPos(alFallar);
  const cobrar = (chargeIds?: string[], darSalida = false) => ir(() => abrirCobroDeEstadia(stayId, chargeIds, darSalida));
  return { cobrar, ...resto };
}

/** El cobro del depósito de una reserva. */
export function useCobrarDeposito(reservationId: string, alFallar: () => void) {
  const { ir, ...resto } = useIrAlPos(alFallar);
  return { cobrar: () => ir(() => abrirCobroDeDeposito(reservationId)), ...resto };
}

export type Cobro = ReturnType<typeof useCobrar>;

/** Lo que se dice si el POS ya tiene un carrito de la estadía (`hayCarritoDeHotel`). */
export const YA_HAY_COBRO =
  'Ya hay un cobro de esta estadía abierto en el POS. Al cobrar desde aquí se cambia por la cuenta de ahora.';

export const YA_HAY_COBRO_DEL_DEPOSITO =
  'Ya hay un cobro de este depósito abierto en el POS. Al cobrar desde aquí se cambia por el depósito de ahora.';

/** Lo «pagado de más», con los impuestos con que se cobró: es lo que se devolvería. Si a unas
 *  líneas se les cobró ITBIS (o el 10 %) y a otras no, no se sabe de cuál sale, y se dice sin
 *  inventarlo. */
export function textoDePagadoDeMas({ cuenta, ventas }: DatosDeLaCuenta, itbisIncluido: boolean): string {
  const { itbis, propina, falta } = impuestosDeLoPagadoDeMas(ventas, itbisIncluido);
  const linea = { bruto: cuenta.overpaid, itbis, ...(propina ? { propina: 'aparte' as const } : {}) };
  return `${formatCurrency(totalesDeCobro([linea], { itbisIncluido }, false).total)}${falta}`;
}
