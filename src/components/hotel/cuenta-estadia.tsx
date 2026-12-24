'use client';

import { useState } from 'react';
import Link from 'next/link';
import { X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
import { hayCarritoDeHotel } from '@/context/cart-provider';
import type { DatosDeLaCuenta, VentaDeEstadia } from '@/hooks/use-hotel';
import { avisoDePedidosAbiertos, idDeCobro, quedaPorCobrar, restoDeCargo, seCobra, sinQue } from '@/lib/hotel';
import { formatQty } from '@/lib/units';
import { cn, formatCurrency } from '@/lib/utils';
import type { CargoDeEstadia } from '@/lib/types';
import { CLASE_ERROR } from './campos';
import { YA_HAY_COBRO, textoDePagadoDeMas, totalesDePendientes, type Cobro } from './cobrar';
import { EnlaceAlPedido, PedidoEnLaCuenta } from './pedidos-de-la-cuenta';

/** Un cargo: lo que vale y en qué va. Los montos, en el precio de la tarifa. */
function Cargo({ cargo, estadia, marcado, apagado, conEquis, onMarcar, onQuitar }: {
  cargo: CargoDeEstadia;
  estadia: DatosDeLaCuenta;
  marcado: boolean;
  apagado: boolean;
  /** Algún cargo se puede quitar: los demás dejan el hueco, para que los montos queden en fila. */
  conEquis: boolean;
  /** Se puede cobrar aparte. */
  onMarcar?: (si: boolean) => void;
  onQuitar?: () => void;
}) {
  const { falta, devuelto, cubierto } = restoDeCargo(cargo, estadia.cuenta.pending);
  const activo = cargo.status === 'active';
  // Lo que ya pagó al reservar: vale cero en la cuenta y baja lo demás.
  const deposito = cargo.kind === 'deposit';
  const id = `cargo-${cargo.id}`;
  const estado = [
    !activo && (cargo.status === 'waived' ? 'Perdonado' : 'Quitado'),
    cargo.billed > 0 && `Cobrado ${formatCurrency(cargo.billed)}`,
    (!activo || deposito) && cargo.billed > 0 && 'se descuenta de lo demás',
    devuelto > 0 && `Devuelto ${formatCurrency(devuelto)}`,
    cubierto > 0 && `Cubierto con lo ya pagado ${formatCurrency(cubierto)}`,
    activo && !deposito && cargo.value === 0 && devuelto === 0 && 'Sin costo',
  ].filter(Boolean).join(' · ');
  return (
    <li className="flex items-start gap-3 px-4 py-3">
      {onMarcar && <Checkbox id={id} className="mt-0.5 h-5 w-5" checked={marcado} disabled={apagado} onCheckedChange={(v) => onMarcar(v === true)} />}
      <div className="min-w-0 flex-1 text-sm">
        <label htmlFor={onMarcar && id} className={cn('block break-words font-medium', !activo && 'text-muted-foreground line-through')}>{cargo.name}</label>
        {!deposito && <span className="block text-muted-foreground">{formatQty(cargo.quantity)} × {formatCurrency(cargo.unitPrice)}</span>}
        {estado && <span className="block text-muted-foreground">{estado}</span>}
        {/* Con parte cobrada, el importe de la derecha no es lo que falta. */}
        {falta > 0 && <span className="block font-medium text-amber-700 dark:text-amber-400">{quedaPorCobrar(estadia.stay, estadia.cuenta) ? 'Por cobrar' : 'Sin pagar'}{falta !== cargo.value && ` ${formatCurrency(falta)}`}</span>}
        {activo && falta === 0 && cargo.value > 0 && <span className="block font-medium text-emerald-700 dark:text-emerald-400">Pagado</span>}
      </div>
      <span className={cn('shrink-0 text-sm font-semibold tabular-nums', !activo && 'font-normal text-muted-foreground')}>{formatCurrency(cargo.value)}</span>
      {conEquis && !onQuitar && <span className="-mr-2 w-10 shrink-0" />}
      {onQuitar && (
        <Button type="button" variant="ghost" size="icon" className="-my-2 -mr-2 shrink-0" disabled={apagado} aria-label={`Quitar ${cargo.name}`} onClick={onQuitar}><X /></Button>
      )}
    </li>
  );
}

function Renglon({ nombre, monto }: { nombre: string; monto: string }) {
  return <div className="flex justify-between gap-3 text-muted-foreground"><dt>{nombre}</dt><dd className="tabular-nums">{monto}</dd></div>;
}

/** La cuenta: los cargos, los pedidos del Restaurante, lo que falta con impuestos como lo cobrará
 *  el POS, y cobrar todo o lo marcado. */
export function CuentaEstadia({ estadia, itbisIncluido, mas, puede, cobro, apagado, onQuitar, verVentas, verPedidos }: {
  estadia: DatosDeLaCuenta;
  /** undefined hasta saber cómo son los precios de la sucursal: entonces no se dice un total. */
  itbisIncluido: boolean | undefined;
  /** Lo que se les suma a los precios de la lista (`masImpuestos`). */
  mas: string;
  puede: { cobrar: boolean; quitar: boolean };
  cobro: Cobro;
  /** Algo cambió y la cuenta se está leyendo otra vez, o se está abriendo un cobro. */
  apagado: boolean;
  onQuitar: (chargeId: string) => void;
  verVentas: boolean;
  /** Puede entrar al Restaurante: cada pedido lleva su enlace. */
  verPedidos: boolean;
}) {
  const { stay, cuenta, productos, cliente } = estadia;
  const { charges, pending, orders, openOrders } = cuenta;
  const [marcas, setMarcas] = useState<ReadonlySet<string>>(new Set());
  const debe = quedaPorCobrar(stay, cuenta);
  // Una cerrada sin pagar no «debe», pero se cobra si el huésped vuelve a pagar.
  const cobrable = puede.cobrar && seCobra(stay, cuenta);
  const totales =(lineas: typeof pending) => (itbisIncluido === undefined ? null : totalesDePendientes(lineas, productos, cliente, itbisIncluido));

  // Lo quitado sin cobrar ya lo cuenta el historial. En una anulada es lo único que hay. Un depósito
  // con su venta anulada ya no es nada.
  const visibles = charges.filter((c) => c.billed > 0 || (c.kind !== 'deposit' && (stay.status === 'void' || c.status !== 'void')));
  const seQuita = (c: CargoDeEstadia) => puede.quitar && c.kind === 'product' && c.status === 'active' && c.billed === 0;
  const sueltos = pending.filter((l) => l.quantity * l.unitPrice > 0); // lo que vale RD$0 no hace factura solo
  // Lo que se puede marcar: cada cargo y cada pedido entero.
  const marcables = new Set(sueltos.map(idDeCobro));
  const seEscoge = cobrable && marcables.size > 1;
  const escogidos = seEscoge ? pending.filter((l) => marcas.has(idDeCobro(l))) : [];
  const todo = pending.length > 0 ? totales(pending) : null;
  const parte = escogidos.length > 0 ? totales(escogidos) : null;
  const conMonto = (t: typeof todo) => (t ? ` ${formatCurrency(t.total)}` : '');
  const alMarcar = (id: string) => (seEscoge && marcables.has(id) ? (si: boolean) => setMarcas((m) => {
    const nuevas = new Set(m);
    if (si) nuevas.add(id); else nuevas.delete(id);
    return nuevas;
  }) : undefined);
  const conEquis = visibles.some(seQuita);
  const abiertos = avisoDePedidosAbiertos(openOrders);

  return (
    <Card>
      <CardContent className="p-0">
        <div className="flex flex-wrap items-baseline justify-between gap-x-3 border-b px-4 py-3">
          <h2 className="text-lg font-semibold">Cuenta</h2>
          {mas && <p className="text-xs text-muted-foreground">Los precios de la lista van sin {sinQue(mas)}.</p>}
        </div>
        {abiertos && (
          <div className="border-b px-4 py-3 text-sm">
            <p>{abiertos}</p>
            {verPedidos && (
              <p className="flex flex-wrap gap-x-4">
                {openOrders.map((o) => <EnlaceAlPedido key={o.id} id={o.id}>Ver pedido #{o.number}</EnlaceAlPedido>)}
              </p>
            )}
          </div>
        )}
        {visibles.length + orders.length === 0 ? <p className="p-4 text-sm text-muted-foreground">La cuenta está vacía.</p> : (
          <ul className="divide-y">
            {visibles.map((c) => (
              <Cargo
                key={c.id} cargo={c} estadia={estadia} marcado={marcas.has(c.id)} apagado={apagado}
                onMarcar={alMarcar(c.id)} conEquis={conEquis} onQuitar={seQuita(c) ? () => onQuitar(c.id) : undefined}
              />
            ))}
            {orders.map((o) => (
              <PedidoEnLaCuenta
                key={o.id} pedido={o} pendientes={pending} debe={debe} marcado={marcas.has(o.id)} apagado={apagado}
                onMarcar={alMarcar(o.id)} conHueco={conEquis} verPedido={verPedidos}
              />
            ))}
          </ul>
        )}

        <div className="space-y-3 rounded-b-lg border-t bg-muted/40 p-4">
          {cuenta.overpaid > 0 && itbisIncluido !== undefined && (
            <PagadoDeMas texto={textoDePagadoDeMas(estadia, itbisIncluido)} ventas={verVentas ? estadia.ventas : []} />
          )}
          {pending.length === 0 ? <p className="font-medium text-emerald-700 dark:text-emerald-400">{stay.status === 'void' ? 'Estadía anulada: no se cobra nada.' : 'No falta nada por cobrar.'}</p> : (
            <>
              {todo ? (
                <dl className="space-y-0.5 text-sm">
                  {todo.descuento > 0 && <Renglon nombre="Descuento en productos" monto={`−${formatCurrency(todo.descuento)}`} />}
                  <Renglon nombre="Subtotal" monto={formatCurrency(todo.subtotal)} />
                  <Renglon nombre="ITBIS" monto={formatCurrency(todo.itbisAmount)} />
                  {todo.propinaLegal > 0 && <Renglon nombre="10 % de ley" monto={formatCurrency(todo.propinaLegal)} />}
                  <div className="flex items-baseline justify-between gap-3">
                    <dt className="font-medium">{debe ? 'Por cobrar' : 'Por cobrar (se cerró sin pagar)'}</dt>
                    <dd className="text-xl font-bold tabular-nums">{formatCurrency(todo.total)}</dd>
                  </div>
                </dl>
              ) : (
                <p className="text-sm text-muted-foreground">
                  {itbisIncluido === undefined ? 'Calculando el total…' : 'No se pudo calcular el total: falta el artículo de un cargo.'}
                </p>
              )}
              {cobrable && (
                <div className="grid gap-2">
                  {escogidos.length > 0 && (
                    <Button disabled={apagado} onClick={() => void cobro.cobrar([...new Set(escogidos.map(idDeCobro))])}>
                      {cobro.abriendo ? 'Abriendo el cobro…' : `Cobrar lo marcado${conMonto(parte)}`}
                    </Button>
                  )}
                  <Button variant={escogidos.length > 0 ? 'outline' : 'default'} disabled={apagado} onClick={() => void cobro.cobrar()}>
                    {cobro.abriendo && escogidos.length === 0 ? 'Abriendo el cobro…' : `Cobrar${seEscoge ? ' todo' : ''}${conMonto(todo)}`}
                  </Button>
                  {seEscoge && escogidos.length === 0 && <p className="text-xs text-muted-foreground">Para cobrar solo una parte, marca los cargos{orders.length > 0 && ' o los pedidos'}.</p>}
                  {hayCarritoDeHotel(stay.id) && (
                    <p className="text-xs text-muted-foreground">{YA_HAY_COBRO}</p>
                  )}
                </div>
              )}
            </>
          )}
          {cobro.error && <p role="alert" className={CLASE_ERROR}>No se pudo abrir el cobro: {cobro.error}</p>}
        </div>
      </CardContent>
    </Card>
  );
}

function PagadoDeMas({ texto, ventas }: { texto: string; ventas: VentaDeEstadia[] }) {
  return (
    <div className="rounded-md border border-amber-500 bg-amber-50 p-3 text-sm text-amber-950 dark:bg-amber-950 dark:text-amber-50">
      <p><span className="font-semibold">Pagado de más {texto}.</span> Lo devuelve un administrador desde Movimientos.</p>
      {ventas.length > 0 && (
        <p className="mt-1 flex flex-wrap gap-x-3">
          {ventas.map((v) => (
            <Link key={v.id} href={`/sales/detail?id=${v.id}`} prefetch={false} className="font-medium underline">
              Ver la venta {v.ncf ?? `del ${v.fecha.toLocaleDateString('es-DO', { timeZone: 'America/Santo_Domingo' })}`}
            </Link>
          ))}
        </p>
      )}
    </div>
  );
}
