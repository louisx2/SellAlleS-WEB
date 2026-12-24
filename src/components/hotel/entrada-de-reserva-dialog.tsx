'use client';

import { useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Button } from '@/components/ui/button';
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from '@/components/ui/dialog';
import { cabeCarritoDeHotel } from '@/context/cart-provider';
import { useToast } from '@/hooks/use-toast';
import { editarReserva, entradaDeReserva } from '@/lib/hotel-api';
import {
  cobraAlEntrar, cuando, enHoras, enNoches, faltaDelHuesped, huespedObligatorio, rutaDeEstadia, salidaPrevista,
  masImpuestos, propinaDeHotel, type FaltaDelHuesped,
} from '@/lib/hotel';
import {
  alDarEntrada, comprobanteDelDeposito, masDelDeposito, nochesQueQuedan, partesDelDeposito, precioUnico, preciosQueQuedan, sumaDePrecios,
} from '@/lib/hotel-reservas';
import { formatCurrency } from '@/lib/utils';
import type { Customer, HotelGuest, HotelRate, HotelReservation, HotelSettings } from '@/lib/types';
import { CARRITOS_LLENOS, abrirCobroDeEstadia } from './cobrar';
import { CLASE_ERROR } from './campos';
import { useDeposito } from './deposito';
import { DetalleDeNoches } from './detalle-de-noches';
import { FacturarA } from './facturar-a';
import { HuespedCampos, enfocarHuesped } from './huesped-campos';
import { useAhora } from './use-ahora';

/** Las noches que se cobran (las que quedan hasta la salida reservada) o las horas, desde ahora. */
function Resumen({ r, tarifa, ajustes, mas, deposito }: {
  r: HotelReservation; tarifa: HotelRate | undefined; ajustes: HotelSettings; mas: string;
  deposito: ReturnType<typeof useDeposito>;
}) {
  const ahora = useAhora(15_000);
  const porNoche = r.kind === 'night';
  const noches = porNoche ? nochesQueQuedan({ ahora, sale: r.departsAt, corte: ajustes.nightCutoff }) : 1;
  const salida = salidaPrevista({
    kind: r.kind, entrada: ahora, cantidad: porNoche ? noches : r.hours ?? 0,
    horaSalida: tarifa?.checkoutTime ?? ajustes.checkoutTime, corte: ajustes.nightCutoff,
  });
  const { desde, precios } = preciosQueQuedan(r, noches);
  const datos = r.depositAmount != null ? deposito.datos : null;
  const porPagar = datos ? alDarEntrada({ total: sumaDePrecios(precios), cobrado: datos.billed }) : 0;
  return (
    <div className="space-y-1 rounded-md bg-muted p-3 text-sm">
      <p>Sale <span className="font-semibold">{cuando(salida, ahora)}</span></p>
      <p>
        Total <span className="font-semibold">{formatCurrency(sumaDePrecios(precios))}</span>{mas}
        <span className="text-muted-foreground">
          {' '}· {porNoche ? <DetalleDeNoches precios={precios} desde={desde} /> : enHoras(r.hours ?? 0)}
          , {precioUnico(precios) != null ? 'el precio' : 'los precios'} de la reserva
        </span>
      </p>
      {porNoche && r.nights != null && noches < r.nights && (
        <p>Se cobran las noches que quedan hasta la salida reservada: {enNoches(noches)} de {r.nights}.</p>
      )}
      {datos && datos.billed > 0 && (
        <p>
          {partesDelDeposito({ ...datos, due: 0 }).map((p, i) => (
            <span key={p.estado}>
              Depósito {p.estado} <span className="font-semibold">{formatCurrency(p.monto)}</span>{masDelDeposito(p.estado, datos.sale, mas)}
              {i === 0 && datos.sale && ` (${comprobanteDelDeposito(datos.sale)})`}.{' '}
            </span>
          ))}
          {porPagar > 0
            ? <>Queda por pagar <span className="font-semibold">{formatCurrency(porPagar)}</span>{mas}.</>
            : 'Cubre lo que cuesta la habitación: al entrar no hay nada que cobrar.'}
        </p>
      )}
      {datos && datos.billed <= 0 && (
        <p>El depósito no se cobró: al dar entrada se quita y toda la habitación se cobra en la cuenta.</p>
      )}
      {r.depositAmount != null && !deposito.datos && (
        <p role="status">{deposito.error ?? 'Revisando el depósito…'}</p>
      )}
    </div>
  );
}

/** Dar entrada desde la reserva: la habitación, la tarifa y el precio son los suyos; aquí van los
 *  datos del huésped (con el nombre y el teléfono de quien reservó) y a nombre de quién se factura.
 *  Se monta de nuevo en cada apertura (`key`). */
export function EntradaDeReservaDialog({ open, onClose, reserva: r, roomName, tarifa, ajustes, cliente, itbisIncluido, puedeCobrar, disponible, onCambio }: {
  open: boolean;
  onClose: () => void;
  reserva: HotelReservation;
  roomName: string;
  /** La de la reserva: su hora de salida y su ITBIS. */
  tarifa: HotelRate | undefined;
  ajustes: HotelSettings;
  /** A nombre de quién se factura la reserva, si este rol lo puede leer. */
  cliente: Customer | null;
  itbisIncluido: boolean | undefined;
  puedeCobrar: boolean;
  /** Sigue confirmada: otra caja pudo darle entrada o cancelarla con esto abierto. */
  disponible: boolean;
  /** Vuelve a leer la reserva, y termina al acabar. */
  onCambio: () => Promise<void>;
}) {
  const router = useRouter();
  const { toast } = useToast();
  const [huesped, setHuesped] = useState<HotelGuest>({ name: r.guestName, phone: r.guestPhone, companions: [] });
  const [notas, setNotas] = useState(r.notes ?? '');
  const [escogido, setEscogido] = useState<Customer | null>(cliente);
  const [falta, setFalta] = useState<FaltaDelHuesped | null>(null);
  const [error, setError] = useState('');
  const [paso, setPaso] = useState<null | 'entrada' | 'entrada-y-cobro' | 'cobro'>(null);
  const enCurso = useRef(false);

  const obligatorio = huespedObligatorio(r.kind, ajustes);
  const ahora = useAhora(15_000);
  const quedan = preciosQueQuedan(r, nochesQueQuedan({ ahora, sale: r.departsAt, corte: ajustes.nightCutoff })).precios;
  // Con lo cobrado del depósito ya restado: si cubre todo, no se ofrece cobrar.
  const deposito = useDeposito(r);
  const revisando = r.depositAmount != null && !deposito.datos && !deposito.error;
  const porPagar = alDarEntrada({
    total: sumaDePrecios(quedan), cobrado: r.depositAmount != null ? deposito.datos?.billed ?? 0 : 0,
  });
  const alEntrar = porPagar > 0 && cobraAlEntrar(r.kind, ajustes);
  const conCobro = alEntrar && puedeCobrar;
  const mas = masImpuestos(itbisIncluido, tarifa?.itbis, propinaDeHotel(ajustes));
  // Mientras se da la entrada, la reserva deja de estar confirmada: es esta misma.
  const sigue = disponible || !!paso;
  const apagado = !!paso || !disponible;

  const fallar = (texto: string) => { enCurso.current = false; setPaso(null); setError(texto); void onCambio(); };

  const entrar = async (cobrar: boolean) => {
    if (enCurso.current) return;
    const suFalta = faltaDelHuesped(huesped, obligatorio);
    const falla = cobrar && !cabeCarritoDeHotel('') ? `${CARRITOS_LLENOS} O usa «Dar entrada» y cobra después.` : '';
    setFalta(suFalta);
    setError(falla);
    if (suFalta) { enfocarHuesped(suFalta.campo); return; }
    if (falla) return;

    enCurso.current = true;
    setPaso(cobrar ? 'entrada-y-cobro' : 'entrada');
    // Sin cliente, la base toma el de la reserva: si se lo quitaron aquí, primero se le quita a ella.
    if (cliente && !escogido) {
      const q = await editarReserva(r.id, { customerId: null });
      if (!q.ok) {
        fallar(q.sinRespuesta ? 'No llegó la respuesta. Inténtalo otra vez.' : q.error);
        return;
      }
    }
    const res = await entradaDeReserva(r.id, { guest: huesped, customerId: escogido?.id ?? null, notes: notas });
    if (!res.ok) {
      // Dos entradas no puede haber: la base no deja dar otra a una reserva que ya la tiene.
      fallar(res.sinRespuesta ? 'No llegó la respuesta: la entrada pudo quedar hecha. Mira la reserva antes de repetirla.' : res.error);
      return;
    }

    const stay = res.data;
    if (!cobrar) {
      onClose();
      toast({ title: `Entrada hecha: habitación ${roomName}`, description: `Sale ${cuando(stay.expectedOutAt, new Date())}` });
      router.push(rutaDeEstadia(stay.id));
      return;
    }
    setPaso('cobro');
    const cobro = await abrirCobroDeEstadia(stay.id);
    onClose();
    if (!cobro.ok) {
      toast({ title: 'La entrada quedó hecha', description: `No se pudo abrir el cobro: ${cobro.error}`, variant: 'destructive' });
      router.push(rutaDeEstadia(stay.id));
      return;
    }
    router.push('/pos');
  };

  return (
    <Dialog open={open} onOpenChange={(o) => !o && !paso && onClose()}>
      {/* Un toque afuera no bota lo que ya se escribió: se cierra con Cancelar, la X o Esc. */}
      <DialogContent className="max-h-[90vh] gap-3 overflow-y-auto p-4 sm:max-w-lg sm:gap-4 sm:p-6" onInteractOutside={(e) => e.preventDefault()}>
        <DialogHeader>
          <DialogTitle className="break-words pr-4 leading-tight">Dar entrada: habitación {roomName}</DialogTitle>
          <DialogDescription className="break-words">Reserva R-{r.number} · {r.rateName}</DialogDescription>
        </DialogHeader>

        {sigue ? (
          <fieldset disabled={!!paso} className="min-w-0 space-y-4">
            <Resumen r={r} tarifa={tarifa} ajustes={ajustes} mas={mas} deposito={deposito} />
            <HuespedCampos
              guest={huesped} onGuest={(g) => { setHuesped(g); setFalta(null); }} notas={notas} onNotas={setNotas}
              obligatorio={obligatorio} falta={falta}
            />
            <FacturarA cliente={escogido} onCliente={setEscogido} />
            {alEntrar && !puedeCobrar && (
              <p className="text-sm text-muted-foreground">Se cobra al entrar, pero tu rol no puede cobrar: la habitación queda «Por cobrar».</p>
            )}
          </fieldset>
        ) : <p role="status" className="text-sm">Esta reserva cambió mientras tanto y ya no está confirmada.</p>}
        {error && <p role="alert" className={CLASE_ERROR}>{error}</p>}

        <DialogFooter className="gap-2 sm:space-x-0">
          <Button variant="outline" onClick={onClose} disabled={!!paso}>{sigue ? 'Cancelar' : 'Cerrar'}</Button>
          {sigue && (
            <Button variant={conCobro ? 'secondary' : 'default'} disabled={apagado} onClick={() => void entrar(false)}>
              {paso === 'entrada' ? 'Dando entrada…' : 'Dar entrada'}
            </Button>
          )}
          {sigue && conCobro && (
            <Button disabled={apagado || revisando} onClick={() => void entrar(true)}>
              {paso === 'entrada-y-cobro' ? 'Dando entrada…' : paso === 'cobro' ? 'Abriendo el cobro…' : 'Dar entrada y cobrar'}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
