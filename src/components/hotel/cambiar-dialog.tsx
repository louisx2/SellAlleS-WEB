'use client';

import { useState } from 'react';
import { Label } from '@/components/ui/label';
import { useToast } from '@/hooks/use-toast';
import { cambiarHabitacion, cambiarTarifa, guardarHuesped } from '@/lib/hotel-api';
import {
  MAX_NOCHES, cuando, cuentaConTarifa, faltaDelHuesped, grupoDeHabitacion, huespedObligatorio, noSePuedeEntrar, nochesDe,
  nochesDeLaCuenta, nombreDePiso, preciosDeLaCuenta, salidaPrevista, tarifasParaEntrar, loQueSeSuma, masImpuestos, propinaDeHotel, type FaltaDelHuesped,
} from '@/lib/hotel';
import { diaDe, precioDeTarifa, precioUnico, preciosDeNoches, sumarDias } from '@/lib/hotel-reservas';
import { cn, formatCurrency, round2 } from '@/lib/utils';
import type { HotelRate, HotelRatePrice, HotelRoom, HotelRoomType, HotelSettings } from '@/lib/types';
import { CampoCuantas } from './campo-cuantas';
import { CLASE_ERROR, CLASE_SELECT, enfocar } from './campos';
import { CambioDialog, useCambio, type PropsDeCambio } from './cambio';
import { DetalleDeNoches } from './detalle-de-noches';
import { HuespedCampos, enfocarHuesped, useHuespedEditado } from './huesped-campos';
import { CampoMotivo, enfocarMotivo } from './motivo-dialog';
import { TarifaOpciones } from './tarifa-opciones';
import { useHoraDeLaEstadia } from './use-ahora';

/** Cambiar la tarifa o la habitación. Con la habitación, la cuenta se va igual; si la nueva es de
 *  otro tipo se puede escoger además su tarifa, y entonces es también un cambio de tarifa. */
export function CambiarDialog({ que, rooms, types, rates, reglas, ajustes, itbisIncluido, puedeBajar, ...props }: PropsDeCambio & {
  que: 'tarifa' | 'habitacion';
  /** Todas las de la sucursal. */
  rooms: HotelRoom[];
  types: HotelRoomType[];
  rates: HotelRate[];
  reglas: HotelRatePrice[];
  ajustes: HotelSettings;
  itbisIncluido: boolean | undefined;
  puedeBajar: boolean;
}) {
  const { stay, cuenta } = props.estadia;
  const { toast } = useToast();
  const cambio = useCambio(props);
  const ahora = useHoraDeLaEstadia(props.estadia);
  const [destinoId, setDestinoId] = useState('');
  const [tarifaId, setTarifaId] = useState('');
  const [noches, setNoches] = useState(() => String(stay.kind === 'night' ? Math.max(1, nochesDeLaCuenta(cuenta)) : 1));
  const { guest, notas, onGuest, onNotas } = useHuespedEditado(stay);
  const [faltaHuesped, setFaltaHuesped] = useState<FaltaDelHuesped | null>(null);
  const [motivo, setMotivo] = useState('');
  const [faltaMotivo, setFaltaMotivo] = useState(false);
  const [aviso, setAviso] = useState('');

  const deHabitacion = que === 'habitacion';
  const suya = rooms.find((h) => h.id === stay.roomId);
  const destino = deHabitacion ? rooms.find((h) => h.id === destinoId) : suya;
  const libres = rooms.filter((h) => h.isActive && h.id !== stay.roomId && grupoDeHabitacion(h) === 'libre');
  // El cambio quedó hecho y no llegó la respuesta: la ocupada es la suya.
  const yaEsta = deHabitacion && destinoId === stay.roomId;
  // Otro la ocupó con el diálogo abierto. Mientras se guarda no cuenta: la ocupó este cambio.
  const yaNo = deHabitacion && destino && !yaEsta && !cambio.guardando ? noSePuedeEntrar(destino) : null;
  const otroTipo = deHabitacion && destino?.typeId !== suya?.typeId;
  const nombreDelTipo = (id: string | undefined) => types.find((t) => t.id === id)?.name ?? '';

  const tarifas = destino && (!deHabitacion || otroTipo) ? tarifasParaEntrar(rates, destino.typeId, ajustes) : [];
  const tarifa = tarifas.find((t) => t.id === tarifaId);
  const porNoche = tarifa?.kind === 'night';
  const n = porNoche ? nochesDe(noches) : null;
  const preciosCon = (t: HotelRate) => (desde: string, cuantas: number) => preciosDeNoches({
    base: t.price, reglas: reglas.filter((x) => x.rateId === t.id), desde, noches: cuantas,
  });
  const queda = tarifa && (!porNoche || n != null) ? cuentaConTarifa({
    stay, cuenta, tarifa, noches: n, ajustes, ahora, perdonadas: props.estadia.perdonadas, preciosDesde: preciosCon(tarifa),
  }) : null;
  // El día en que empieza la primera noche con esa tarifa, contada desde la entrada; por horas, el de
  // la entrada.
  const primerDia = (t: HotelRate) => {
    if (t.kind === 'hours') return diaDe(stay.checkedInAt);
    const cuantas = nochesDe(noches) ?? 1;
    return sumarDias(diaDe(salidaPrevista({
      kind: t.kind, entrada: stay.checkedInAt, cantidad: cuantas,
      horaSalida: t.checkoutTime ?? ajustes.checkoutTime, corte: ajustes.nightCutoff,
    })), -cuantas);
  };
  // Las noches contratadas con la escogida, para decirlas si no cuestan lo mismo.
  const nuevas = tarifa && porNoche && n != null ? preciosCon(tarifa)(primerDia(tarifa), n) : [];
  const tiene = preciosDeLaCuenta(cuenta);
  const variosPrecios = tiene.length > 0 && precioUnico(tiene) == null;
  const propina = propinaDeHotel(ajustes);
  const mas = masImpuestos(itbisIncluido, tarifa?.itbis, propina);
  // Una tarifa puede llevar ITBIS y la otra no: lo de antes se dice con el suyo.
  const masDeAntes = masImpuestos(itbisIncluido, rates.find((t) => t.id === stay.rateId)?.itbis, propina);
  const cobrado = round2(cuenta.charges.reduce((s, c) => (c.kind === 'product' ? s : s + c.billed), 0));
  const bajaSinPermiso = !!queda?.baja && !puedeBajar;
  const pideMotivo = puedeBajar && (!!queda?.baja || cambio.pideMotivo);
  // Entrar por horas sin datos y pasarse a noche: la base los pide, así que van primero.
  const obligatorio = !!tarifa && huespedObligatorio(tarifa.kind, ajustes);
  const pideHuesped = obligatorio && faltaDelHuesped(stay.guest, true) != null;

  const escoger = (id: string) => { setTarifaId(id); setAviso(''); setFaltaHuesped(null); cambio.setError(''); };

  const guardar = async () => {
    cambio.setError('');
    const falla = !destino ? 'Escoge la habitación.' : !tarifa && (!deHabitacion || tarifaId) ? 'Escoge una tarifa.' : '';
    const suFalta = pideHuesped ? faltaDelHuesped(guest, true) : null;
    const sinMotivo = pideMotivo && !motivo.trim();
    setAviso(falla);
    setFaltaHuesped(suFalta);
    setFaltaMotivo(sinMotivo);
    if (falla || !destino) return;
    if (porNoche && n == null) { enfocar('hc-noches'); return; } // el campo ya dice por qué
    if (suFalta) { enfocarHuesped(suFalta.campo); return; }
    if (sinMotivo) { enfocarMotivo(); return; }

    const r = await cambio.enviar(async () => {
      if (pideHuesped) {
        const g = await guardarHuesped(stay.id, { guest, customerId: stay.customerId, notes: notas });
        if (!g.ok) return g;
      }
      const porque = pideMotivo ? motivo.trim() : null;
      return deHabitacion
        ? cambiarHabitacion(stay.id, destino.id, tarifa?.id, n, porque)
        : cambiarTarifa(stay.id, tarifa!.id, n, porque);
    });
    if (!r) return;
    props.onClose();
    void props.releer();
    toast({ title: deHabitacion ? `Ahora está en la habitación ${destino.name}` : `Tarifa cambiada a «${tarifa!.name}»` });
  };

  return (
    <CambioDialog
      open={props.open} onClose={props.onClose}
      cambio={{ ...cambio, apagado: cambio.apagado || !!yaNo || bajaSinPermiso }}
      titulo={deHabitacion ? 'Cambiar habitación' : 'Cambiar tarifa'}
      descripcion={deHabitacion
        ? `Está en la ${suya?.name ?? ''}${nombreDelTipo(suya?.typeId) && `, ${nombreDelTipo(suya?.typeId)}`}. La cuenta se va con el huésped${ajustes.housekeeping ? ' y esa queda por limpiar' : ''}.`
        : 'La tarifa nueva cuenta desde la entrada y reemplaza la habitación y el tiempo extra. Los productos se quedan.'}
      boton={deHabitacion ? 'Cambiar habitación' : 'Cambiar tarifa'}
      sinBoton={deHabitacion ? libres.length === 0 && !destino : tarifas.length === 0}
      onGuardar={() => void guardar()}
    >
      {deHabitacion && (libres.length === 0 && !destino ? (
        <p className="text-sm">No hay otra habitación lista. Si hay una por limpiar, márcala lista en Habitaciones.</p>
      ) : (
        <div className="space-y-1.5">
          <Label htmlFor="hc-habitacion">Habitación nueva</Label>
          <select
            id="hc-habitacion" className={CLASE_SELECT} value={destinoId}
            onChange={(e) => { setDestinoId(e.target.value); escoger(''); }}
          >
            <option value="">Escoge una…</option>
            {/* La escogida sigue en la lista aunque la ocupen: si no, se vería otra en su lugar. */}
            {(destino && !libres.includes(destino) ? [destino, ...libres] : libres).map((h) => (
              <option key={h.id} value={h.id}>{[h.name, nombreDelTipo(h.typeId), h.floor && nombreDePiso(h.floor)].filter(Boolean).join(' · ')}</option>
            ))}
          </select>
          {yaNo && <p role="alert" className={CLASE_ERROR}>{yaNo} Escoge otra.</p>}
        </div>
      ))}
      {!deHabitacion && tarifas.length === 0 && <p className="text-sm">Este tipo de habitación no tiene tarifas que se puedan usar.</p>}

      {deHabitacion && destino && !yaEsta && !tarifaId && tarifas.length === 0 && <p className="text-sm">Sigue con «{stay.rateName}» {variosPrecios ? 'a los mismos precios' : 'al mismo precio'}.</p>}
      {tarifas.length > 0 && (
        <div className="space-y-2">
          <p id="hc-tarifas" className="text-sm font-medium leading-none">
            {deHabitacion ? `Es de otro tipo (${nombreDelTipo(destino?.typeId)}). ¿Con qué tarifa sigue?` : 'Tarifa'}
          </p>
          <div role="group" aria-labelledby="hc-tarifas" className="grid gap-2 sm:grid-cols-2">
            {deHabitacion && (
              <button
                type="button" aria-pressed={!tarifaId} onClick={() => escoger('')}
                className={cn(
                  'min-h-14 rounded-md border-2 p-3 text-left text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2',
                  !tarifaId ? 'border-primary bg-primary/10' : 'border-input hover:bg-accent hover:text-accent-foreground',
                )}
              >
                <span className="block font-medium">{variosPrecios ? 'Dejar los mismos precios' : 'Dejar el mismo precio'}</span>
                <span className="block break-words text-xs opacity-80">
                  {stay.rateName}, {variosPrecios ? 'varios precios' : formatCurrency(precioUnico(tiene) ?? stay.unitPrice)}{masDeAntes}
                </span>
              </button>
            )}
            <TarifaOpciones
              tarifas={tarifas} escogidaId={tarifa?.id} actualId={stay.rateId} itbisIncluido={itbisIncluido} propina={propina}
              precioDe={(t) => precioDeTarifa(t, reglas, primerDia(t))}
              onEscoger={(t) => escoger(t.id)}
            />
          </div>
        </div>
      )}
      {tarifaId && !tarifa && !yaEsta && <p role="status" className={CLASE_ERROR}>La tarifa que escogiste ya no se puede usar. Escoge otra.</p>}

      {porNoche && (
        <CampoCuantas id="hc-noches" etiqueta="Noches desde la entrada" forma="noche" max={MAX_NOCHES} valor={noches} onValor={setNoches} />
      )}
      {queda && (
        <div className="space-y-1 rounded-md bg-muted p-3 text-sm">
          <p>{queda.salida < ahora ? 'La salida era' : 'Sale'} <span className="font-semibold">{cuando(queda.salida, ahora)}</span></p>
          <p>Habitación: de {formatCurrency(queda.antes)}{mas !== masDeAntes && masDeAntes} a <span className="font-semibold">{formatCurrency(queda.despues)}</span>{mas}</p>
          {precioUnico(nuevas) == null && nuevas.length > 0 && (
            <p className="text-muted-foreground"><DetalleDeNoches precios={nuevas} desde={primerDia(tarifa!)} /></p>
          )}
          {queda.extra > 0 && <p>Incluye {formatCurrency(queda.extra)} de tiempo extra, porque ya se pasó de esa salida.</p>}
          {cobrado > 0 && <p>Lo ya cobrado ({formatCurrency(cobrado)}{masDeAntes}) se descuenta.</p>}
          {cobrado > queda.despues && (
            <p>Quedarían {formatCurrency(round2(cobrado - queda.despues))}{masDeAntes} pagados de más. Los devuelve un administrador desde Movimientos.</p>
          )}
        </div>
      )}
      {pideHuesped && (
        <div className="space-y-3 border-t pt-4">
          <p className="text-sm font-medium">Esta tarifa pide los datos del huésped.</p>
          <HuespedCampos
            guest={guest} onGuest={(g) => { onGuest(g); setFaltaHuesped(null); }} notas={notas} onNotas={onNotas}
            obligatorio falta={faltaHuesped}
          />
        </div>
      )}
      {queda?.baja && (
        <p role="status" className="text-sm font-medium text-amber-700 dark:text-amber-400">
          La cuenta baja {formatCurrency(round2(queda.antes - queda.despues))}{mas === masDeAntes ? mas : `, sin contar ${loQueSeSuma(mas + masDeAntes)}`}.
          {bajaSinPermiso && ' Para eso hace falta el permiso de anular y perdonar: pídeselo a quien lo tenga.'}
        </p>
      )}
      {pideMotivo && <CampoMotivo valor={motivo} onValor={(v) => { setMotivo(v); setFaltaMotivo(false); }} falta={faltaMotivo} />}
      {aviso && <p role="alert" className={CLASE_ERROR}>{aviso}</p>}
    </CambioDialog>
  );
}
