'use client';

import { useState } from 'react';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { usePermission } from '@/hooks/use-permission';
import {
  anularEstadia, cambiarPrecio, cerrarSinPagar, perdonarExtra, quitarCargo, quitarNoches,
} from '@/lib/hotel-api';
import {
  avisoDePedidosAbiertos, cuando, enHoras, enNoches, enteroHasta, extraSinCobrar, habitacionConPrecio, nochesDeLaCuenta,
  preciosDeLaCuenta, valorDeNochesQuitadas, antesDe, type AccionDeEstadia,
} from '@/lib/hotel';
import { diaDe, precioUnico, sumarDias } from '@/lib/hotel-reservas';
import { formatCurrency, round2 } from '@/lib/utils';
import type { CargoDeEstadia } from '@/lib/types';
import { CampoCuantas } from './campo-cuantas';
import { CLASE_ERROR, dineroDe, enfocar, soloDinero } from './campos';
import { DetalleDeNoches } from './detalle-de-noches';
import type { PropsDeCambio } from './cambio';
import { MotivoDialog } from './motivo-dialog';
import { useHoraDeLaEstadia } from './use-ahora';

export type AccionDeRebaja = Extract<AccionDeEstadia, 'quitar-producto' | 'quitar-noches' | 'precio' | 'perdonar' | 'sin-pagar' | 'anular'>;

type Props = PropsDeCambio & {
  accion: AccionDeRebaja;
  roomName: string;
  /** El producto que se quita. */
  cargo: CargoDeEstadia | undefined;
  /** Lo que falta por cobrar, como lo cobraría el POS. */
  falta: string;
  /** Al salir, la habitación queda por limpiar. */
  limpieza: boolean;
  /** Lo que se les suma a los precios (`masImpuestos`). */
  mas: string;
};

/** Lo que baja la cuenta o la cierra. Aquí se dice qué pasa con cada cosa; el motivo, el envío y
 *  los avisos son de `MotivoDialog`. */
export function RebajaDialog(props: Props) {
  switch (props.accion) {
    case 'quitar-noches': return <QuitarNoches {...props} />;
    case 'precio': return <CambiarPrecio {...props} />;
    default: return <Directo {...props} />;
  }
}

function Directo({ accion, roomName, cargo, falta, limpieza, mas, ...props }: Props) {
  const { stay, cuenta } = props.estadia;
  const enCasa = stay.status === 'in_house';
  const queda = enCasa ? ` La habitación ${roomName} queda ${limpieza ? 'por limpiar' : 'lista'}.` : '';
  // Como al dar salida: no tranca, se dice.
  const pedidos = avisoDePedidosAbiertos(cuenta.openOrders);
  const abiertos = pedidos && <p className="text-sm">{pedidos}</p>;
  if (accion === 'quitar-producto') {
    return (
      <MotivoDialog
        {...props} titulo="Quitar producto" boton="Quitar" hecho="Producto quitado"
        descripcion={cargo && `${cargo.quantity} × ${cargo.name}: ${formatCurrency(cargo.value)}${mas}`}
        hacer={(motivo) => quitarCargo(cargo!.id, motivo!)}
      />
    );
  }
  if (accion === 'perdonar') {
    const extra = extraSinCobrar(cuenta);
    const horas = extra.reduce((s, c) => s + c.quantity, 0);
    return (
      <MotivoDialog
        {...props} titulo="Perdonar tiempo extra" boton="Perdonar" hecho="Tiempo extra perdonado"
        descripcion={`Se ${horas === 1 ? 'perdona' : 'perdonan'} ${enHoras(horas)}: ${formatCurrency(round2(extra.reduce((s, c) => s + c.value, 0)))}${mas}. Es todo el tiempo extra sin cobrar.`}
        hacer={(motivo) => perdonarExtra(stay.id, motivo!)}
      />
    );
  }
  if (accion === 'sin-pagar') {
    return (
      <MotivoDialog
        {...props} peligro titulo="Cerrar sin pagar" boton="Cerrar sin pagar" hecho={`Estadía #${stay.number} cerrada sin pagar`}
        descripcion={`${enCasa ? 'El huésped se fue y quedan' : 'El huésped ya salió y quedan'} ${falta} sin cobrar.${queda}`}
        hacer={(motivo) => cerrarSinPagar(stay.id, motivo!)}
      >
        {abiertos}
      </MotivoDialog>
    );
  }
  return (
    <MotivoDialog
      {...props} peligro titulo="Anular estadía" boton="Anular estadía" hecho={`Estadía #${stay.number} anulada`}
      descripcion={`La cuenta queda en cero y no se puede deshacer.${queda}${cuenta.charges.some((c) => c.billed > 0)
        ? ' Como ya se cobró algo, primero un administrador anula o devuelve esas ventas desde Movimientos.' : ''}`}
      hacer={(motivo) => anularEstadia(stay.id, motivo!)}
    >
      {abiertos}
    </MotivoDialog>
  );
}

function QuitarNoches(props: Props) {
  const { stay, cuenta } = props.estadia;
  const ahora = useHoraDeLaEstadia(props.estadia);
  const [cuantas, setCuantas] = useState('1');
  const tiene = nochesDeLaCuenta(cuenta);
  const n = enteroHasta(cuantas, Math.max(1, tiene - 1));
  const salida = new Date(stay.expectedOutAt.getTime() - (n ?? 0) * 86_400_000);
  const precios = preciosDeLaCuenta(cuenta);
  const baja = n == null ? 0 : valorDeNochesQuitadas(cuenta, n);
  return (
    <MotivoDialog
      {...props} titulo="Quitar noches" boton={n == null ? 'Quitar noches' : `Quitar ${enNoches(n)}`}
      hecho={n === 1 ? 'Noche quitada' : 'Noches quitadas'}
      descripcion={`Tiene ${enNoches(tiene)}. Se quitan las últimas y queda al menos una.`}
      revisar={() => { if (n == null) enfocar('hr-noches'); return n != null; }}
      hacer={(motivo) => quitarNoches(stay.id, n!, motivo!)}
    >
      <CampoCuantas id="hr-noches" etiqueta="Noches que se quitan" forma="noche" max={Math.max(1, tiene - 1)} valor={cuantas} onValor={setCuantas} />
      {n != null && (
        <div className="space-y-1 rounded-md bg-muted p-3 text-sm">
          <p>{tiene - n === 1 ? 'Queda' : 'Quedan'} <span className="font-semibold">{enNoches(tiene - n)}</span> y sale <span className="font-semibold">{cuando(salida, ahora)}</span></p>
          {baja > 0 && <p>La cuenta baja <span className="font-semibold">{formatCurrency(baja)}</span>{props.mas}</p>}
          {precioUnico(precios) == null && (
            <p className="text-muted-foreground">
              Las últimas: <DetalleDeNoches precios={precios.slice(-n)} desde={sumarDias(diaDe(stay.expectedOutAt), -n)} />
            </p>
          )}
          {cuenta.charges.some((c) => (c.kind === 'lodging' || c.kind === 'deposit') && c.billed > 0) && (
            <p>Si esas noches ya se cobraron, la cuenta queda en «Pagado de más».</p>
          )}
          {stay.chargesOvertime && stay.extraHourPrice != null && salida < ahora && (
            <p>Con esa salida ya estaría pasado, y el tiempo extra se vuelve a sumar solo.</p>
          )}
        </div>
      )}
    </MotivoDialog>
  );
}

function CambiarPrecio(props: Props) {
  const { mas } = props;
  const { stay, cuenta } = props.estadia;
  const [texto, setTexto] = useState('');
  const [aviso, setAviso] = useState('');
  const precio = dineroDe(texto);
  const porNoche = stay.kind === 'night';
  // Si no, las noches que se agreguen valen lo de su fecha (`hotel_cambiar_precio`).
  const quedaFijo = usePermission('hotel-void', 'edit') || stay.priceFixed || !porNoche;
  const noches = nochesDeLaCuenta(cuenta);
  // Con noches a distinto precio, si baja o no lo dice el total.
  const precios = porNoche ? preciosDeLaCuenta(cuenta) : [];
  const variosPrecios = precios.length > 0 && precioUnico(precios) == null;
  const queda = precio == null ? null : habitacionConPrecio(cuenta, precio);
  const baja = !!queda && queda.despues < queda.antes;
  const yaLoTiene = precio === stay.unitPrice && precios.every((p) => p === precio);
  const poner = (a: string) => { setAviso(a); if (a) enfocar('hr-precio'); return !a; };
  return (
    <MotivoDialog
      {...props} titulo="Cambiar precio" boton="Cambiar precio" hecho="Precio cambiado" sinMotivo={!baja}
      descripcion={(
        <>
          {variosPrecios
            ? <>Las noches están a: <DetalleDeNoches precios={precios} desde={sumarDias(diaDe(stay.expectedOutAt), -precios.length)} />{mas}.</>
            : <>{porNoche ? 'La noche' : 'La habitación'} está a {formatCurrency(precioUnico(precios) ?? stay.unitPrice)}{mas}.</>}
          {' '}{quedaFijo ? 'El precio nuevo vale para toda la estadía'
            : 'El precio nuevo vale para las noches que ya están en la cuenta: las que se agreguen valen lo de su fecha'}; el del tiempo extra no cambia.
        </>
      )}
      revisar={() => poner(precio == null ? 'Escribe el precio.' : yaLoTiene ? 'Ese es el precio que ya tiene.' : '')}
      hacer={(motivo) => cambiarPrecio(stay.id, precio!, motivo)}
    >
      <div className="space-y-1.5">
        <Label htmlFor="hr-precio">Precio nuevo{porNoche && ' de la noche'}{mas && `, ${antesDe(mas)}`}</Label>
        <Input
          id="hr-precio" inputMode="decimal" autoComplete="off" maxLength={13} value={texto}
          onChange={(e) => { setTexto(soloDinero(e.target.value)); setAviso(''); }}
          {...(aviso && { 'aria-invalid': true, 'aria-describedby': 'hr-falta-precio' })}
        />
        {aviso && <p id="hr-falta-precio" role="alert" className={CLASE_ERROR}>{aviso}</p>}
      </div>
      {queda && porNoche && (noches > 1 || variosPrecios) && (
        <p className="rounded-md bg-muted p-3 text-sm">
          {enNoches(noches)}: {variosPrecios && <>de {formatCurrency(queda.antes)} a </>}
          <span className="font-semibold">{formatCurrency(queda.despues)}</span>{mas}
        </p>
      )}
    </MotivoDialog>
  );
}
