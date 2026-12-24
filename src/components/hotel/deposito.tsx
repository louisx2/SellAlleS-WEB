'use client';

// El depósito de una reserva: en qué va, cobrarlo y cambiarlo. La base tiene la última palabra
// (hotel_deposito, hotel_fijar_deposito, hotel_preparar_deposito).
import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { hayCarritoDeHotel } from '@/context/cart-provider';
import { useModules } from '@/context/modules-provider';
import { useLectura } from '@/hooks/use-lectura';
import { usePermission } from '@/hooks/use-permission';
import { useToast } from '@/hooks/use-toast';
import { alCobrarSeSuma } from '@/lib/hotel';
import { fijarDeposito, leerDeposito } from '@/lib/hotel-api';
import {
  avisoDeDepositoDeMas, campoDeDeposito, comprobanteDelDeposito, masDelDeposito, partesDelDeposito, preciosDeReserva,
} from '@/lib/hotel-reservas';
import { useRealtimeReload } from '@/lib/use-realtime-reload';
import { cn, formatCurrency } from '@/lib/utils';
import type { DepositoDeReserva, HotelReservation } from '@/lib/types';
import { AvisoDeCarga } from './aviso-de-carga';
import { CLASE_ERROR, enfocar, soloDinero } from './campos';
import { YA_HAY_COBRO_DEL_DEPOSITO, useCobrarDeposito } from './cobrar';

/** En qué va el depósito, en vivo. Una reserva sin depósito pedido no consulta nada. */
export function useDeposito(r: Pick<HotelReservation, 'id' | 'depositAmount'> | undefined) {
  const { isModuleEnabled } = useModules();
  const recepcion = usePermission('hotel', 'view');
  const clave = r?.depositAmount != null && recepcion && isModuleEnabled('hotel') ? r.id : '';
  const lectura = useLectura<DepositoDeReserva>(clave, async () => {
    const res = await leerDeposito(clave);
    if (!res.ok) throw new Error(res.error);
    return res.data;
  });
  // Cobrarlo cambia la reserva; anular o devolver su venta, solo la venta.
  useRealtimeReload(clave ? ['hotel_reservations', 'sales'] : [], lectura.reload);
  return { ...lectura, error: lectura.error && `No se pudo ver el depósito: ${lectura.error}` };
}

/** La tarjeta del depósito en la página de la reserva: cuánto va pagado o a crédito y cuánto falta,
 *  «Cobrar depósito» y «Cambiar depósito». Sin depósito no hay tarjeta. */
export function Deposito({ r, deposito, mas, verVentas, puede, onCambio }: {
  r: HotelReservation;
  deposito: ReturnType<typeof useDeposito>;
  /** Lo que se le suma al precio (`masImpuestos`). */
  mas: string;
  verVentas: boolean;
  puede: { cobrar: boolean; cambiar: boolean };
  /** Vuelve a leer la reserva y su depósito. */
  onCambio: () => Promise<void>;
}) {
  const cobro = useCobrarDeposito(r.id, () => void onCambio());
  // Puesto o cambiado el depósito, el motivo de antes ya no vale. Al quitarlo otra caja, sí.
  useEffect(() => {
    if (r.depositAmount != null) cobro.olvidar();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [r.depositAmount]);
  // Se queda puesto al cerrar para que el diálogo se despida; `vez` lo monta de nuevo al abrir.
  const [dialogo, setDialogo] = useState<{ vez: number; abierto: boolean } | null>(null);

  const datos = r.depositAmount != null ? deposito.datos : null;
  const partes = datos ? partesDelDeposito(datos) : [];
  const confirmada = r.status === 'confirmed';
  const cobrar = puede.cobrar && confirmada && !!datos && datos.due > 0;
  const cambiar = puede.cambiar && confirmada && !!datos && datos.billed <= 0;
  const venta = datos?.sale;

  return (
    <>
      <AvisoDeCarga error={deposito.error} onReintentar={deposito.reload} />
      {partes.length > 0 && (
        <Card>
          <CardContent className="space-y-3 p-4 sm:p-6">
            <div className="space-y-1">
              {partes.map((p, i) => (
                <p
                  key={p.estado}
                  className={cn('break-words font-medium', p.estado === 'pagado' ? 'text-emerald-700 dark:text-emerald-400' : 'text-amber-700 dark:text-amber-400')}
                >
                  Depósito {p.estado} <span className="tabular-nums">{formatCurrency(p.monto)}</span>{masDelDeposito(p.estado, venta ?? null, mas)}
                  {i === 0 && p.estado !== 'pendiente' && venta && (
                    <> ({verVentas
                      ? <Link href={`/sales/detail?id=${venta.id}`} prefetch={false} className="underline">{comprobanteDelDeposito(venta)}</Link>
                      : comprobanteDelDeposito(venta)})</>
                  )}
                </p>
              ))}
            </div>
            {(cobrar || cambiar) && (
              <div className="flex flex-wrap gap-2">
                {cobrar && (
                  <Button disabled={cobro.abriendo} onClick={() => void cobro.cobrar()}>
                    {cobro.abriendo ? 'Abriendo el cobro…' : 'Cobrar depósito'}
                  </Button>
                )}
                {cambiar && (
                  <Button
                    variant="outline" disabled={cobro.abriendo}
                    onClick={() => { cobro.olvidar(); setDialogo((d) => ({ vez: (d?.vez ?? 0) + 1, abierto: true })); void onCambio(); }}
                  >
                    Cambiar depósito
                  </Button>
                )}
              </div>
            )}
            {cobrar && hayCarritoDeHotel(r.id) && <p className="text-xs text-muted-foreground">{YA_HAY_COBRO_DEL_DEPOSITO}</p>}
          </CardContent>
        </Card>
      )}
      {/* Fuera de la tarjeta: si otra caja quitó el depósito, al releer ella se va y el motivo se queda. */}
      {cobro.error && <p role="alert" className={CLASE_ERROR}>No se pudo abrir el cobro: {cobro.error}</p>}
      {dialogo && (
        <CambiarDeposito
          key={dialogo.vez} open={dialogo.abierto} onClose={() => setDialogo((d) => d && { ...d, abierto: false })}
          r={r} mas={mas} onCambio={onCambio}
        />
      )}
    </>
  );
}

const CAMPO = 'hr-nuevo-deposito';

function CambiarDeposito({ open, onClose, r, mas, onCambio }: {
  open: boolean;
  onClose: () => void;
  r: HotelReservation;
  mas: string;
  onCambio: () => Promise<void>;
}) {
  const { toast } = useToast();
  const [escrito, setEscrito] = useState(r.depositAmount != null ? String(r.depositAmount) : '');
  const [error, setError] = useState('');
  const [guardando, setGuardando] = useState(false);
  const enCurso = useRef(false);
  const { monto, maximo } = campoDeDeposito({
    escrito, reserva: r, modo: 'none', porciento: null, precios: preciosDeReserva(r).precios, cobrado: false,
  });

  const guardar = async () => {
    if (enCurso.current) return;
    setError('');
    if (maximo != null) { enfocar(CAMPO); return; } // el campo ya dice por qué
    enCurso.current = true;
    setGuardando(true);
    const res = await fijarDeposito(r.id, monto);
    if (!res.ok) {
      enCurso.current = false;
      setGuardando(false);
      setError(res.sinRespuesta ? 'No llegó la respuesta: el cambio pudo quedar hecho. Cierra y mira la reserva antes de repetirlo.' : res.error);
      void onCambio();
      return;
    }
    onClose();
    void onCambio();
    toast({ title: monto == null ? 'Depósito quitado' : 'Depósito guardado' });
  };

  return (
    <Dialog open={open} onOpenChange={(o) => !o && !guardando && onClose()}>
      <DialogContent className="max-h-[90vh] gap-3 overflow-y-auto p-4 sm:max-w-md sm:gap-4 sm:p-6" onInteractOutside={(e) => e.preventDefault()}>
        <DialogHeader>
          <DialogTitle className="break-words pr-4 leading-tight">Cambiar depósito: reserva R-{r.number}</DialogTitle>
          <DialogDescription>Vacío o 0: sin depósito.{mas && ` ${alCobrarSeSuma(mas)}`}</DialogDescription>
        </DialogHeader>
        <fieldset disabled={guardando} className="min-w-0 space-y-1.5">
          <Label htmlFor={CAMPO}>Depósito</Label>
          <Input
            id={CAMPO} inputMode="decimal" autoComplete="off" maxLength={13} value={escrito}
            onChange={(e) => { setEscrito(soloDinero(e.target.value)); setError(''); }}
            {...(maximo != null && { 'aria-invalid': true, 'aria-describedby': `${CAMPO}-falta` })}
          />
          {maximo != null && <p id={`${CAMPO}-falta`} role="alert" className={CLASE_ERROR}>{avisoDeDepositoDeMas(maximo, formatCurrency)}</p>}
        </fieldset>
        {error && <p role="alert" className={CLASE_ERROR}>{error}</p>}
        <DialogFooter className="gap-2 sm:space-x-0">
          <Button variant="outline" onClick={onClose} disabled={guardando}>Cancelar</Button>
          <Button disabled={guardando} onClick={() => void guardar()}>{guardando ? 'Guardando…' : 'Guardar'}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
