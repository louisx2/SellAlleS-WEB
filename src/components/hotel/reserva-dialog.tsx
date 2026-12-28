'use client';

import { useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Button } from '@/components/ui/button';
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { useReservas } from '@/hooks/use-reservas';
import { useToast } from '@/hooks/use-toast';
import { MAX_NOCHES, cuando, enteroHasta, nochesDe, nombreDePiso, tarifasParaEntrar, alCobrarSeSuma, masImpuestos, propinaDeHotel } from '@/lib/hotel';
import { confirmarPeticion, editarReserva, reservar, type DatosDeReserva } from '@/lib/hotel-api';
import { totalConImpuestos } from '@/lib/hotel-enlace';
import {
  avisoDeDepositoDeMas, avisoDePrecioNuevo, cambiaAlgunPrecio, cambioDeReserva, campoDeDeposito, conQueChoca, diaDe, fechas,
  hayLibreDelTipo, hhmmDe, llegadaYSalida, mismosPrecios, precioDeTarifa, precioUnico, preciosDeEstadia, preciosDeReserva,
  rutaDeReserva, seCruzan, sumaDePrecios,
} from '@/lib/hotel-reservas';
import { totalesPorLinea } from '@/lib/totales-venta';
import { formatCurrency } from '@/lib/utils';
import type { Customer, HotelRate, HotelRatePrice, HotelReservation, HotelRoom, HotelRoomType, HotelSettings } from '@/lib/types';
import { CampoCuantas } from './campo-cuantas';
import { CLASE_ERROR, CLASE_SELECT, enfocar, soloDinero } from './campos';
import { useDeposito } from './deposito';
import { DetalleDeNoches } from './detalle-de-noches';
import { FacturarA } from './facturar-a';
import { TarifaOpciones } from './tarifa-opciones';

/** «nueva»: crea. «editar» y «mover» cambian todo; «habitacion», solo la habitación (y la tarifa,
 *  si es de otro tipo). «confirmar» parte de una petición del enlace, sin habitación, y es siempre un
 *  trato de hoy. */
export type ModoDeReserva = 'nueva' | 'editar' | 'mover' | 'habitacion' | 'confirmar';

const MAX_PERSONAS = 99;

type Campo = 'tipo' | 'habitacion' | 'tarifa' | 'dia' | 'hora' | 'nombre' | 'personas';

const TITULO: Record<ModoDeReserva, (n: number) => string> = {
  nueva: () => 'Nueva reserva',
  editar: (n) => `Editar reserva R-${n}`,
  mover: (n) => `Mover reserva R-${n}`,
  habitacion: (n) => `Cambiar habitación: R-${n}`,
  confirmar: (n) => `Confirmar reserva R-${n}`,
};

const DESCRIPCION: Record<ModoDeReserva, string> = {
  nueva: 'La habitación queda apartada para esas fechas.',
  editar: 'Si cambias las fechas o la tarifa, toma los precios de hoy.',
  mover: 'Quien está en la habitación no ha salido: escoge otra habitación o cambia las fechas.',
  habitacion: 'Las fechas no cambian. Si escoges otra tarifa, toma los precios de hoy.',
  confirmar: 'Escoge la habitación: queda apartada para esas fechas.',
};

/** Crear o cambiar una reserva. Se monta de nuevo en cada apertura (`key`): lo que llega en vivo no
 *  borra lo que se está escribiendo. Las habitaciones que se cruzan con esas fechas salen
 *  apagadas, con el porqué; la base tiene la última palabra. */
export function ReservaDialog({
  open, onClose, modo, branchId, rooms, types, rates, reglas, ajustes, itbisIncluido, reserva, cliente, roomId: roomInicial,
  dia: diaInicial, onGuardada,
}: {
  open: boolean;
  onClose: () => void;
  modo: ModoDeReserva;
  branchId: string;
  /** Todas las de la sucursal. */
  rooms: HotelRoom[];
  types: HotelRoomType[];
  rates: HotelRate[];
  reglas: HotelRatePrice[];
  ajustes: HotelSettings;
  /** undefined mientras no se sepa: entonces no se dice nada del ITBIS ni del 10 %. */
  itbisIncluido: boolean | undefined;
  /** La que se cambia; sin ella, `modo` es «nueva». */
  reserva?: HotelReservation;
  /** A nombre de quién se factura la que se cambia, si este rol lo puede leer. */
  cliente?: Customer | null;
  /** Al crear desde un hueco del calendario. */
  roomId?: string;
  dia?: string;
  /** Después de cambiarla: vuelve a leer. Al crear se va a la reserva. */
  onGuardada?: () => void;
}) {
  const router = useRouter();
  const { toast } = useToast();
  const hoy = diaDe(new Date());
  const r = modo === 'nueva' ? undefined : reserva;
  const soloHabitacion = modo === 'habitacion';
  const confirmando = modo === 'confirmar';

  const [roomId, setRoomId] = useState(r?.roomId ?? roomInicial ?? '');
  // Al confirmar, null mientras nadie lo toque: sigue a la tarifa de la petición, que puede llegar en la próxima lectura.
  const [tipoPuesto, setTipoId] = useState<string | null>(() => {
    if (confirmando) return null;
    const suya = rooms.find((h) => h.id === (r?.roomId ?? roomInicial));
    const conCuartos = types.filter((t) => t.isActive && rooms.some((h) => h.isActive && h.typeId === t.id));
    return suya?.typeId ?? (conCuartos.length === 1 ? conCuartos[0].id : '');
  });
  const suTarifa = confirmando ? rates.find((t) => t.id === r?.rateId) : undefined;
  const tipoId = tipoPuesto ?? suTarifa?.roomTypeId ?? '';
  const tarifasDelTipo = (typeId: string) => {
    const usables = tarifasParaEntrar(rates, typeId, ajustes)
      // Al cambiar de habitación la forma no cambia: las noches o la hora siguen siendo las suyas.
      .filter((t) => !soloHabitacion || !r || t.kind === r.kind);
    // La suya se queda en la lista aunque ya no se pueda usar: si nada cambia, la base no la mira.
    // Al confirmar una petición sí la mira.
    const suya = r && !confirmando && rates.find((t) => t.id === r.rateId && t.roomTypeId === typeId);
    return suya && !usables.some((t) => t.id === suya.id) ? [suya, ...usables] : usables;
  };
  const [tarifaId, setTarifaId] = useState(() => {
    if (r) return r.rateId;
    const lista = tipoId ? tarifasDelTipo(tipoId) : [];
    return lista.length === 1 ? lista[0].id : '';
  });
  const [dia, setDia] = useState(r ? diaDe(r.arrivesAt) : diaInicial ?? hoy);
  const [hora, setHora] = useState(r?.kind === 'hours' ? hhmmDe(r.arrivesAt) : '');
  const [noches, setNoches] = useState(String(r?.nights ?? 1));
  const [nombre, setNombre] = useState(r?.guestName ?? '');
  const [telefono, setTelefono] = useState(r?.guestPhone ?? '');
  const [personas, setPersonas] = useState(r?.people != null ? String(r.people) : '');
  const [notas, setNotas] = useState(r?.notes ?? '');
  // undefined: no lo ha tocado, y se queda el que tenga la reserva aunque este rol no lo pueda leer.
  const [escogido, setEscogido] = useState<Customer | null>();
  // null: no lo ha tocado, y sigue al que se propone (o al que tiene la reserva).
  const [depositoEscrito, setDepositoEscrito] = useState<string | null>(null);
  // Una petición no tiene nada cobrado: el depósito que trae es el del momento de enviarla.
  const deposito = useDeposito(confirmando ? undefined : r);
  const [falta, setFalta] = useState<{ campo: Campo; texto: string } | null>(null);
  const [error, setError] = useState('');
  const [guardando, setGuardando] = useState(false);
  // Dos toques seguidos llegan antes de que el botón se pinte apagado.
  const enCurso = useRef(false);

  const tipos = types.filter((t) => (t.isActive && rooms.some((h) => h.isActive && h.typeId === t.id)) || t.id === tipoId);
  const habitaciones = rooms.filter((h) => (h.isActive && h.typeId === tipoId) || h.id === r?.roomId);
  const room = rooms.find((h) => h.id === roomId);
  const tarifas = tipoId ? tarifasDelTipo(tipoId) : [];
  const tarifa = tarifas.find((t) => t.id === tarifaId);
  const porNoche = tarifa?.kind === 'night';
  const n = porNoche ? nochesDe(noches) : null;
  const horaValida = /^\d{2}:\d{2}$/.test(hora);
  // Otra tarifa o fechas toman los precios de hoy; otra habitación, el huésped o las notas, no.
  const { mismasFechas, cambia: otroTrato } = cambioDeReserva(r, {
    tarifaId, kind: tarifa?.kind, dia, hora, noches: nochesDe(noches),
  });
  const cambia = confirmando || otroTrato;
  // Sin cambiarlas, la base deja las horas que ya tiene, aunque los ajustes sean otros ahora.
  const horario = r && !cambia ? { llega: r.arrivesAt, sale: r.departsAt }
    : tarifa && /^\d{4}-\d{2}-\d{2}$/.test(dia) && (porNoche ? n != null : horaValida)
      ? llegadaYSalida({
        kind: tarifa.kind, dia, hora, noches: n ?? 0, horas: tarifa.hours ?? 0,
        horaEntrada: ajustes.checkinTime, horaSalida: tarifa.checkoutTime ?? ajustes.checkoutTime,
      })
      : null;

  // Lo que tiene tomadas las habitaciones en esos días; la propia no cuenta.
  const apartado = useReservas(branchId, horario ? diaDe(horario.llega) : '', horario ? diaDe(horario.sale) : '');
  // Por habitación, el primero con que choca.
  const choques = new Map<string, string>();
  if (horario) {
    const rato = { desde: horario.llega, hasta: horario.sale };
    for (const a of [...apartado.apartados].sort((x, y) => x.desde.getTime() - y.desde.getTime())) {
      if (a.tipo === 'reserva' && a.id === r?.id) continue;
      if (!choques.has(a.roomId) && seCruzan(rato, a)) choques.set(a.roomId, conQueChoca(a, apartado));
    }
  }

  const sinLibres = confirmando && !!tipoId && !!horario && !apartado.loading
    && !hayLibreDelTipo({ rooms, typeId: tipoId, ocupadas: choques });

  // Lo que cuesta cada noche: con otra tarifa u otras fechas, lo de hoy; si no, lo que ya tiene.
  const suyos = r && preciosDeReserva(r);
  const deHoy = tarifa && horario
    ? preciosDeEstadia({ tarifa, reglas, llega: horario.llega, sale: horario.sale, noches: n ?? 1 }) : null;
  const aPagar = cambia ? deHoy : suyos;
  const total = aPagar ? sumaDePrecios(aPagar.precios) : null;
  // En cada tarjeta, el del día de llegada; la de la reserva, con sus mismas fechas, el que tiene.
  const precioDe = (t: HotelRate) => (mismasFechas && !confirmando && t.id === r!.rateId ? r!.unitPrice
    : /^\d{4}-\d{2}-\d{2}$/.test(dia) ? precioDeTarifa(t, reglas, dia) : t.price);
  const mas = masImpuestos(itbisIncluido, tarifa?.itbis, propinaDeHotel(ajustes));
  // Con las fechas y la tarifa que pidió, el cliente espera el total que vio; con otras ya sabe que es otra cosa.
  const conImpuestos = (precios: number[]) => totalConImpuestos({
    precios, gravado: tarifa?.itbis, itbisIncluido, propina: propinaDeHotel(ajustes), totales: totalesPorLinea,
  });
  // Lo que va a pagar, al lado del total de siempre, si a ese le falta sumar algo.
  const conTodo = confirmando && mas && aPagar ? conImpuestos(aPagar.precios) : null;
  const pedido = confirmando && !otroTrato && suyos ? conImpuestos(suyos.precios) : null;
  const deAhora = pedido && aPagar && conImpuestos(aPagar.precios);
  const precioNuevo = pedido && deAhora
    && avisoDePrecioNuevo({ pedido: pedido.total, hoy: deAhora.total, dinero: formatCurrency });
  // La que pidió la apagaron, o su forma, y nadie ha escogido otra.
  const yaNoSeOfrece = !tarifa && !!suTarifa && !tarifasDelTipo(suTarifa.roomTypeId).some((t) => t.id === suTarifa.id);
  const choque = room && choques.get(room.id);
  // Hasta saber si ya se cobró no se deja escribir: la base no cambia uno cobrado.
  const sabido = confirmando || r?.depositAmount == null || !!deposito.datos;
  const cobrado = (deposito.datos?.billed ?? 0) > 0;
  const campo = campoDeDeposito({
    escrito: depositoEscrito, reserva: confirmando ? undefined : r, modo: ajustes.depositMode, porciento: ajustes.depositPercent,
    precios: aPagar?.precios ?? null, cobrado: cobrado || !sabido,
  });

  const escogerTipo = (id: string) => {
    setTipoId(id);
    if (room?.typeId !== id) setRoomId('');
    const lista = tarifasDelTipo(id);
    setTarifaId((actual) => (lista.some((t) => t.id === actual) ? actual : lista.length === 1 ? lista[0].id : ''));
    setFalta(null);
  };
  const limpiar = () => { setFalta(null); setError(''); };

  const faltaAlgo = (): { campo: Campo; texto: string } | null => {
    if (!tipoId) return { campo: 'tipo', texto: 'Escoge el tipo de habitación.' };
    if (!roomId) return { campo: 'habitacion', texto: 'Escoge la habitación.' };
    if (!tarifa) return { campo: 'tarifa', texto: 'Escoge una tarifa.' };
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dia)) return { campo: 'dia', texto: 'Escoge el día de llegada.' };
    // Por horas decide la base, que cuenta la gracia.
    if (confirmando && porNoche && dia < hoy) return { campo: 'dia', texto: 'La llegada no puede ser antes de hoy.' };
    if (!porNoche && !horaValida) return { campo: 'hora', texto: 'Escoge la hora de llegada.' };
    if (!soloHabitacion && !nombre.trim()) return { campo: 'nombre', texto: 'Escribe el nombre de quien reserva.' };
    if (!soloHabitacion && personas.trim() && enteroHasta(personas, MAX_PERSONAS) == null) {
      return { campo: 'personas', texto: `Escribe cuántas personas: un número entero de 1 a ${MAX_PERSONAS}.` };
    }
    return null;
  };

  const guardar = async () => {
    if (enCurso.current) return;
    setError('');
    const suFalta = faltaAlgo();
    setFalta(suFalta);
    if (suFalta) { enfocar(`hr-${suFalta.campo}`); return; }
    if (porNoche && n == null) { enfocar('hr-noches'); return; } // el campo ya dice por qué
    if (!tarifa) return;
    if (campo.maximo != null) { enfocar('hr-deposito'); return; } // el campo ya dice por qué

    const fechasYCuarto = {
      roomId, rateId: tarifa.id, day: dia, time: porNoche ? null : hora, nights: porNoche ? n : null,
    };
    const datos: Omit<DatosDeReserva, 'branchId'> = {
      ...fechasYCuarto,
      guestName: nombre.trim(), guestPhone: telefono.trim() || null,
      people: personas.trim() ? enteroHasta(personas, MAX_PERSONAS) : null, notes: notas.trim() || null,
      deposit: campo.monto,
    };
    // Lo que se ve en pantalla, para compararlo con lo que guarde la base.
    const vistos = aPagar?.precios;
    enCurso.current = true;
    setGuardando(true);
    const res = !r
      ? await reservar({ branchId, ...datos, customerId: escogido?.id ?? null })
      : await (confirmando ? confirmarPeticion : editarReserva)(r.id, soloHabitacion ? { roomId, rateId: tarifa.id, deposit: campo.monto }
        : { ...datos, ...(escogido !== undefined && { customerId: escogido?.id ?? null }) });
    if (!res.ok) {
      enCurso.current = false;
      setGuardando(false);
      setError(!res.sinRespuesta ? res.error : r
        ? 'No llegó la respuesta: el cambio pudo quedar hecho. Cierra y mira la reserva antes de repetirlo.'
        : 'No llegó la respuesta: la reserva pudo quedar hecha. Mira el calendario antes de repetirla.');
      onGuardada?.();
      return;
    }
    const hecha = res.data;
    onClose();
    const guardados = preciosDeReserva(hecha).precios;
    const otroPrecio = vistos && !mismosPrecios(guardados, vistos) && (precioUnico(guardados) != null
      ? `Ojo: la tarifa había cambiado a ${formatCurrency(guardados[0])}.`
      : `Ojo: los precios habían cambiado: el total es ${formatCurrency(sumaDePrecios(guardados))}.`);
    if (!r) {
      toast({
        title: `Reserva R-${hecha.number} hecha`,
        // «del 18 al 20 de dic.» ya termina en punto.
        description: [`Habitación ${room?.name ?? ''}, ${fechas(diaDe(hecha.arrivesAt), diaDe(hecha.departsAt))}`, otroPrecio].filter(Boolean).join(' '),
      });
      router.push(rutaDeReserva(hecha.id));
      return;
    }
    onGuardada?.();
    toast({
      title: confirmando ? `Reserva R-${hecha.number} confirmada`
        : hecha.roomId !== r.roomId ? `Ahora es la habitación ${room?.name ?? ''}` : 'Reserva guardada',
      description: [confirmando && `Habitación ${room?.name ?? ''}.`, otroPrecio].filter(Boolean).join(' ') || undefined,
    });
  };

  const marcado = (campo: Campo) =>
    (falta?.campo === campo ? { 'aria-invalid': true, 'aria-describedby': `hr-falta-${campo}` } : {});
  const aviso = (campo: Campo) =>
    falta?.campo === campo && <p id={`hr-falta-${campo}`} role="alert" className={CLASE_ERROR}>{falta.texto}</p>;
  // Al confirmar, la base vuelve a mirar la llegada: una que ya pasó no vale.
  const minimo = r && !confirmando && diaDe(r.arrivesAt) < hoy ? diaDe(r.arrivesAt) : hoy;

  return (
    <Dialog open={open} onOpenChange={(o) => !o && !guardando && onClose()}>
      {/* Un toque afuera no bota lo que ya se escribió: se cierra con Cancelar, la X o Esc. */}
      <DialogContent className="max-h-[90vh] gap-3 overflow-y-auto p-4 sm:max-w-lg sm:gap-4 sm:p-6" onInteractOutside={(e) => e.preventDefault()}>
        <DialogHeader>
          <DialogTitle className="break-words pr-4 leading-tight">{TITULO[r ? modo : 'nueva'](r?.number ?? 0)}</DialogTitle>
          <DialogDescription>{DESCRIPCION[r ? modo : 'nueva']}</DialogDescription>
        </DialogHeader>

        <fieldset disabled={guardando} className="min-w-0 space-y-4">
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="hr-tipo">Tipo</Label>
              <select id="hr-tipo" className={CLASE_SELECT} value={tipoId} {...marcado('tipo')} onChange={(e) => escogerTipo(e.target.value)}>
                <option value="">Escoge uno…</option>
                {tipos.map((t) => <option key={t.id} value={t.id}>{t.capacity != null ? `${t.name} (caben ${t.capacity})` : t.name}</option>)}
              </select>
              {aviso('tipo')}
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="hr-habitacion">Habitación</Label>
              <select
                id="hr-habitacion" className={CLASE_SELECT} value={roomId} disabled={!tipoId} {...marcado('habitacion')}
                onChange={(e) => { setRoomId(e.target.value); limpiar(); }}
              >
                <option value="">{tipoId ? 'Escoge una…' : 'Escoge el tipo primero'}</option>
                {habitaciones.map((h) => {
                  // La escogida se puede quedar escogida aunque no sirva: si no, se vería otra en su lugar.
                  const porque = h.outOfServiceReason ? 'fuera de servicio' : !h.isActive ? 'apagada' : choques.get(h.id);
                  return (
                    <option key={h.id} value={h.id} disabled={!!porque && h.id !== roomId}>
                      {[h.name, h.floor && nombreDePiso(h.floor), porque].filter(Boolean).join(' · ')}
                    </option>
                  );
                })}
              </select>
              {aviso('habitacion')}
            </div>
          </div>
          {room && (room.outOfServiceReason || !room.isActive) && (
            <p role="alert" className={CLASE_ERROR}>
              La habitación {room.name} está {room.outOfServiceReason ? 'fuera de servicio' : 'apagada'}. Escoge otra.
            </p>
          )}
          {choque && <p role="alert" className={CLASE_ERROR}>La habitación {room.name} {choque} Escoge otra{soloHabitacion ? '' : ' u otras fechas'}.</p>}
          {sinLibres && (
            <p role="status" className="text-sm font-medium text-amber-700 dark:text-amber-400">
              No queda ninguna libre de este tipo en esas fechas. Cambia el tipo o las fechas, o recházala.
            </p>
          )}
          {horario && apartado.loading && <p role="status" className="text-sm text-muted-foreground">Revisando qué habitaciones están libres…</p>}
          {horario && apartado.error && <p role="status" className="text-sm text-muted-foreground">{apartado.error}</p>}

          {tipoId && (
            <div className="space-y-2">
              <p id="hr-tarifas" className="text-sm font-medium leading-none">Tarifa</p>
              {yaNoSeOfrece && (
                <p role="status" className="text-sm font-medium text-amber-700 dark:text-amber-400">
                  La tarifa que pidió ({r?.rateName}) ya no se ofrece: escoge otra.
                </p>
              )}
              {tarifas.length === 0 ? (
                <p className="text-sm">Este tipo de habitación no tiene tarifas que se puedan usar{soloHabitacion ? ' con esta reserva' : ''}.</p>
              ) : (
                <div id="hr-tarifa" tabIndex={-1} role="group" aria-labelledby="hr-tarifas" className="grid gap-2 sm:grid-cols-2">
                  <TarifaOpciones
                    tarifas={tarifas} escogidaId={tarifa?.id} actualId={r?.rateId} actual={confirmando ? 'la que pidió' : undefined}
                    itbisIncluido={itbisIncluido} propina={propinaDeHotel(ajustes)}
                    precioDe={precioDe}
                    onEscoger={(t) => { setTarifaId(t.id); limpiar(); }}
                  />
                </div>
              )}
              {aviso('tarifa')}
            </div>
          )}

          {tarifa && !soloHabitacion && (
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="hr-dia">Día de llegada</Label>
                <Input
                  id="hr-dia" type="date" min={minimo} value={dia} {...marcado('dia')}
                  onChange={(e) => { setDia(e.target.value); limpiar(); }}
                />
                {aviso('dia')}
              </div>
              {porNoche ? (
                <CampoCuantas id="hr-noches" etiqueta="Noches" forma="noche" max={MAX_NOCHES} valor={noches} onValor={setNoches} />
              ) : (
                <div className="space-y-1.5">
                  <Label htmlFor="hr-hora">Hora de llegada</Label>
                  <Input
                    id="hr-hora" type="time" step={60} value={hora} {...marcado('hora')}
                    onChange={(e) => { setHora(e.target.value); limpiar(); }}
                  />
                  {aviso('hora')}
                </div>
              )}
            </div>
          )}

          {tarifa && horario && aPagar && total != null && (
            <div className="space-y-1 rounded-md bg-muted p-3 text-sm">
              <p>Llega <span className="font-semibold">{cuando(horario.llega, new Date())}</span></p>
              <p>Sale <span className="font-semibold">{cuando(horario.sale, new Date())}</span></p>
              <p>
                Total <span className="font-semibold">{formatCurrency(total)}</span>{mas}
                {conTodo && ` (${formatCurrency(conTodo.total)} con impuestos)`}
                {porNoche && aPagar.precios.length > 1 && (
                  <span className="text-muted-foreground"> · <DetalleDeNoches precios={aPagar.precios} desde={aPagar.desde} /></span>
                )}
              </p>
              {precioNuevo && <p className="font-medium text-amber-700 dark:text-amber-400">{precioNuevo}</p>}
              {cambia && !confirmando && suyos && cambiaAlgunPrecio(suyos, aPagar) && (
                <p className="font-medium text-amber-700 dark:text-amber-400">
                  Toma los precios de hoy: {total !== sumaDePrecios(suyos.precios)
                    ? <>el total pasa de {formatCurrency(sumaDePrecios(suyos.precios))} a {formatCurrency(total)}{mas}.</>
                    : 'cambia el precio de alguna noche.'}
                </p>
              )}
            </div>
          )}

          {campo.visible && tarifa && aPagar && (
            <div className="space-y-1.5">
              <Label htmlFor="hr-deposito">Depósito</Label>
              <Input
                id="hr-deposito" inputMode="decimal" autoComplete="off" maxLength={13} value={campo.texto}
                disabled={!sabido || cobrado} aria-invalid={campo.maximo != null || undefined}
                aria-describedby={campo.maximo != null ? 'hr-deposito-nota hr-falta-deposito' : 'hr-deposito-nota'}
                onChange={(e) => { setDepositoEscrito(soloDinero(e.target.value)); limpiar(); }}
              />
              <p id="hr-deposito-nota" className="text-xs text-muted-foreground">
                {cobrado ? 'Ya se cobró.'
                  : !sabido ? deposito.error ?? 'Revisando si ya se cobró…'
                  : `Vacío o 0: sin depósito.${mas ? ` ${alCobrarSeSuma(mas)}` : ''}`}
              </p>
              {campo.maximo != null && (
                <p id="hr-falta-deposito" role="alert" className={CLASE_ERROR}>{avisoDeDepositoDeMas(campo.maximo, formatCurrency)}</p>
              )}
            </div>
          )}

          {!soloHabitacion && (
            <>
              <div className="space-y-1.5">
                <Label htmlFor="hr-nombre">Nombre de quien reserva</Label>
                <Input
                  id="hr-nombre" autoComplete="off" required value={nombre} {...marcado('nombre')}
                  onChange={(e) => { setNombre(e.target.value); limpiar(); }}
                />
                {aviso('nombre')}
              </div>
              <div className="grid gap-4 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label htmlFor="hr-telefono">Teléfono (opcional)</Label>
                  <Input id="hr-telefono" type="tel" autoComplete="off" value={telefono} onChange={(e) => setTelefono(e.target.value)} />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="hr-personas">Personas (opcional)</Label>
                  <Input
                    id="hr-personas" inputMode="numeric" autoComplete="off" maxLength={2} value={personas} {...marcado('personas')}
                    onChange={(e) => { setPersonas(e.target.value); limpiar(); }}
                  />
                  {aviso('personas')}
                </div>
              </div>
              <FacturarA cliente={escogido === undefined ? cliente ?? null : escogido} onCliente={setEscogido} />
              <div className="space-y-1.5">
                <Label htmlFor="hr-notas">Notas (opcional)</Label>
                <Textarea id="hr-notas" rows={2} value={notas} onChange={(e) => setNotas(e.target.value)} />
              </div>
            </>
          )}
        </fieldset>

        {error && <p role="alert" className={CLASE_ERROR}>{error}</p>}
        <DialogFooter className="gap-2 sm:space-x-0">
          <Button variant="outline" onClick={onClose} disabled={guardando}>Cancelar</Button>
          <Button disabled={guardando} onClick={() => void guardar()}>
            {guardando ? 'Guardando…' : confirmando ? 'Confirmar' : r ? 'Guardar' : 'Reservar'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
