'use client';

import { useRouter } from 'next/navigation';
import { Button } from '@/components/ui/button';
import { hayCarritoDeHotel } from '@/context/cart-provider';
import { useToast } from '@/hooks/use-toast';
import { darSalida } from '@/lib/hotel-api';
import { avisoDePasada, avisoDePedidosAbiertos, quedaPorCobrar, tiempoPasado } from '@/lib/hotel';
import type { HotelSettings } from '@/lib/types';
import { CambioDialog, useCambio, type PropsDeCambio } from './cambio';
import { CLASE_ERROR } from './campos';
import { YA_HAY_COBRO, textoDePagadoDeMas, type Cobro } from './cobrar';
import { useHoraDeLaEstadia } from './use-ahora';
import { useAqui } from './use-aqui';

/** Dar salida. El reloj corre hasta que se toca el botón: si la cuenta subió mientras tanto, la base
 *  dice que no, se vuelve a leer y aquí mismo queda el monto nuevo para cobrarlo. */
export function SalidaDialog({ roomName, ajustes, falta, itbisIncluido, puede, cobro, ...props }: PropsDeCambio & {
  roomName: string;
  ajustes: HotelSettings;
  /** Lo que falta por cobrar, como lo cobraría el POS; null si no se pudo calcular. */
  falta: string | null;
  itbisIncluido: boolean;
  puede: { cobrar: boolean; bajar: boolean };
  cobro: Cobro;
}) {
  const { stay, cuenta } = props.estadia;
  const router = useRouter();
  const { toast } = useToast();
  const aqui = useAqui();
  // Solo si salió o no: que el reloj sume una hora no quiere decir que la salida quedó hecha.
  const cambio = useCambio(props, stay.status);
  const debe = quedaPorCobrar(stay, cuenta);
  const minutos = Math.floor((useHoraDeLaEstadia(props.estadia).getTime() - stay.expectedOutAt.getTime()) / 60_000);
  const tarde = avisoDePasada(stay, minutos, ajustes) != null;
  // No frena la salida: se dice, para que no se vaya sin que nadie lo sepa.
  const abiertos = avisoDePedidosAbiertos(cuenta.openOrders);
  const queda = `La habitación ${roomName} queda ${ajustes.housekeeping ? 'por limpiar' : 'lista para otro huésped'}.`;

  // Con algo por cobrar, un rechazo o un envío que no llegó no se dicen aparte: la salida no se hizo
  // porque la cuenta subió, y eso ya lo dice la descripción, con el monto.
  const subio = debe && (cambio.aviso === 'error' || cambio.aviso === 'sigue-igual');

  const salir = async () => {
    if (!await cambio.enviar(() => darSalida(stay.id))) return;
    toast({ title: `Salida hecha: habitación ${roomName}`, description: ajustes.housekeeping ? 'Quedó por limpiar.' : undefined });
    if (!aqui.current) return;
    props.onClose();
    void props.releer();
    router.push('/hotel');
  };

  return (
    <CambioDialog
      open={props.open} onClose={() => !cobro.abriendo && props.onClose()} sinBoton={debe}
      cambio={subio ? { ...cambio, aviso: null } : cambio}
      titulo={debe ? 'Falta por cobrar' : 'Dar salida'}
      descripcion={debe
        ? `${subio ? `La cuenta subió: la habitación ${roomName} ahora` : `La habitación ${roomName}`} debe${falta ? ` ${falta}` : ''}. Para dar la salida hay que cobrarlo primero.`
        : queda}
      boton={tarde ? 'Dar salida sin cobrar' : 'Dar salida'}
      onGuardar={() => void salir()}
      pie={debe && puede.cobrar && (
        // Después de un envío sin respuesta también espera a que la cuenta se vuelva a leer.
        <Button disabled={cobro.abriendo || !props.alDia} onClick={async () => { if (await cobro.cobrar(undefined, true)) props.onClose(); }}>
          {cobro.abriendo ? 'Abriendo el cobro…' : `Cobrar${falta ? ` ${falta}` : ''}`}
        </Button>
      )}
    >
      {debe ? (
        <div className="space-y-2 text-sm">
          {abiertos && <p>{abiertos}</p>}
          {!puede.cobrar && <p>Tu rol no puede cobrar: pídeselo a quien lleva la caja.</p>}
          {puede.bajar && <p>Si se fue sin pagar, usa «Cerrar sin pagar», en «Más».</p>}
          {puede.cobrar && hayCarritoDeHotel(stay.id) && <p>{YA_HAY_COBRO}</p>}
          {cobro.error && <p role="alert" className={CLASE_ERROR}>{cobro.error}</p>}
        </div>
      ) : (tarde || cuenta.overpaid > 0 || abiertos) && (
        <div className="space-y-2 text-sm">
          {abiertos && <p>{abiertos}</p>}
          {tarde && <p>Se pasó {tiempoPasado(minutos)} y ese tiempo no se cobra. Queda en el reporte de anulaciones.</p>}
          {cuenta.overpaid > 0 && <p>Tiene {textoDePagadoDeMas(props.estadia, itbisIncluido)} pagado de más. Lo devuelve un administrador desde Movimientos.</p>}
        </div>
      )}
    </CambioDialog>
  );
}
