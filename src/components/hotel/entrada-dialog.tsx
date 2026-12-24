'use client';

import { useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Plus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from '@/components/ui/dialog';
import { ToastAction } from '@/components/ui/toast';
import { cabeCarritoDeHotel } from '@/context/cart-provider';
import { useToast } from '@/hooks/use-toast';
import { darEntrada, leerCuenta, marcarHabitacion } from '@/lib/hotel-api';
import {
  MAX_NOCHES, cobraAlEntrar, cuando, faltaDelHuesped, grupoDeHabitacion, huespedObligatorio, noSePuedeEntrar,
  nochesDe, preciosDeLaCuenta, rutaDeEstadia, salidaPrevista, tarifasParaEntrar, masImpuestos, propinaDeHotel, type FaltaDelHuesped,
} from '@/lib/hotel';
import {
  avisoDeApartado, cabeHasta, conQueChoca, hastaCuandoSePuede, mismosPrecios, precioUnico, preciosDeEstadia, rutaDeReserva,
  sumaDePrecios,
} from '@/lib/hotel-reservas';
import type { useReservas } from '@/hooks/use-reservas';
import { cn, formatCurrency } from '@/lib/utils';
import type { Customer, HotelGuest, HotelRate, HotelRatePrice, HotelRoom, HotelRoomType, HotelSettings } from '@/lib/types';
import { CARRITOS_LLENOS, abrirCobroDeEstadia } from './cobrar';
import { CampoCuantas } from './campo-cuantas';
import { CLASE_ERROR, enfocar } from './campos';
import { DetalleDeNoches } from './detalle-de-noches';
import { FacturarA } from './facturar-a';
import { HuespedCampos, enfocarHuesped } from './huesped-campos';
import { TarifaOpciones } from './tarifa-opciones';
import { useAhora } from './use-ahora';

/** A qué hora sale y cuánto es, con el reloj andando mientras el diálogo está abierto. */
function Resumen({ tarifa, reglas, noches, ajustes, mas }: {
  tarifa: HotelRate; reglas: HotelRatePrice[]; noches: number; ajustes: HotelSettings; mas: string;
}) {
  const ahora = useAhora(15_000);
  const porNoche = tarifa.kind === 'night';
  const salida = saleCon(tarifa, noches, ahora, ajustes);
  const { desde, precios } = preciosDeEntrada(tarifa, reglas, noches, ahora, ajustes);
  return (
    <div className="space-y-1 rounded-md bg-muted p-3 text-sm">
      <p>Sale <span className="font-semibold">{cuando(salida, ahora)}</span></p>
      <p>
        Total <span className="font-semibold">{formatCurrency(sumaDePrecios(precios))}</span>{mas}
        {porNoche && noches > 1 && <span className="text-muted-foreground"> · <DetalleDeNoches precios={precios} desde={desde} /></span>}
      </p>
    </div>
  );
}

/** Cuándo saldría quien entra ahora. */
const saleCon = (tarifa: HotelRate, noches: number, ahora: Date, ajustes: HotelSettings) => salidaPrevista({
  kind: tarifa.kind, entrada: ahora, cantidad: tarifa.kind === 'night' ? noches : tarifa.hours ?? 0,
  horaSalida: tarifa.checkoutTime ?? ajustes.checkoutTime, corte: ajustes.nightCutoff,
});

/** El precio de cada noche (o el de las horas) de quien entra en `ahora`. */
const preciosDeEntrada = (
  tarifa: HotelRate, reglas: HotelRatePrice[], noches: number, ahora: Date, ajustes: HotelSettings,
) => preciosDeEstadia({ tarifa, reglas, llega: ahora, sale: saleCon(tarifa, noches, ahora, ajustes), noches });

/** Dar entrada a una habitación libre. Se monta de nuevo en cada apertura (`key`): lo escrito no
 *  pasa de una habitación a otra, y lo que llega en vivo (la habitación, las tarifas, los
 *  ajustes) no borra lo que se está escribiendo. */
export function EntradaDialog({ open, room, stayId, alDia, tipo, rates, reglas, ajustes, branchId, itbisIncluido, puede, tomadas, onClose, onCambio }: {
  open: boolean;
  room: HotelRoom;
  /** La estadía que hay en la habitación, si se ocupó con el diálogo abierto. */
  stayId: string | undefined;
  /** `room` ya se volvió a leer después del último `onCambio`. */
  alDia: boolean;
  tipo: HotelRoomType | undefined;
  /** Todas las de la sucursal. */
  rates: HotelRate[];
  reglas: HotelRatePrice[];
  ajustes: HotelSettings;
  branchId: string;
  /** undefined mientras no se sepa: entonces no se dice nada del ITBIS ni del 10 %. */
  itbisIncluido: boolean | undefined;
  puede: { cobrar: boolean; marcar: boolean; configurar: boolean };
  /** Las reservas y bloqueos que vienen, para no dar entrada encima de uno. */
  tomadas: ReturnType<typeof useReservas>;
  onClose: () => void;
  /** Esta habitación cambió, o pudo cambiar: vuelve a leer el mapa, y termina al acabar. */
  onCambio: () => Promise<void>;
}) {
  const router = useRouter();
  const { toast } = useToast();
  const tarifas = tarifasParaEntrar(rates, room.typeId, ajustes);
  // Si hay una sola, ya está escogida. Se guardan los precios que se vieron, por si cambian.
  const vista = (t: HotelRate) => ({ id: t.id, precio: t.price, reglas });
  const [escogida, setEscogida] = useState(() => (tarifas.length === 1 ? vista(tarifas[0]) : null));
  const [noches, setNoches] = useState('1');
  const [huesped, setHuesped] = useState<HotelGuest>({ companions: [] });
  const [notas, setNotas] = useState('');
  // Abierto a mano, o porque ya se escribió algo: lo escrito nunca queda escondido.
  const [verHuesped, setVerHuesped] = useState(false);
  const [cliente, setCliente] = useState<Customer | null>(null);
  const [error, setError] = useState('');
  const [falta, setFalta] = useState<FaltaDelHuesped | null>(null);
  const [paso, setPaso] = useState<null | 'entrada' | 'entrada-y-cobro' | 'cobro' | 'limpieza'>(null);
  // Una entrada se envió y no llegó la respuesta: pudo quedar hecha. Sigue en true hasta cerrar,
  // porque aun viéndose libre la habitación, aquella puede terminar de guardarse después.
  const [sinSaber, setSinSaber] = useState(false);
  const [revisando, setRevisando] = useState(false);

  // Dos toques seguidos llegan antes de que el botón se pinte apagado.
  const enCurso = useRef(false);
  const empezar = (p: NonNullable<typeof paso>) => { enCurso.current = true; setPaso(p); };
  const revisar = async () => { setRevisando(true); await onCambio(); setRevisando(false); };
  const fallar = (texto: string) => { enCurso.current = false; setPaso(null); setError(texto); void revisar(); };

  const tarifa = tarifas.find((t) => t.id === escogida?.id);
  const porNoche = tarifa?.kind === 'night';
  const n = nochesDe(noches);
  const obligatorio = !!tarifa && huespedObligatorio(tarifa.kind, ajustes);
  const ahora = useAhora(15_000, tomadas.apartados);
  const cuantasDe = (t: HotelRate) => (t.kind === 'night' ? n ?? 1 : 1);
  const actuales = tarifa && preciosDeEntrada(tarifa, reglas, cuantasDe(tarifa), ahora, ajustes).precios;
  // Las mismas noches con lo que se vio al escoger: un precio de otro día no avisa nada.
  const vistos = tarifa && escogida
    && preciosDeEntrada({ ...tarifa, price: escogida.precio }, escogida.reglas, cuantasDe(tarifa), ahora, ajustes).precios;
  const alEntrar = !!tarifa && !!actuales && sumaDePrecios(actuales) > 0 && cobraAlEntrar(tarifa.kind, ajustes);
  const conCobro = alEntrar && puede.cobrar;
  // Otro se adelantó, o la sacaron de servicio. Mientras se guarda no cuenta: la ocupó esta entrada.
  const yaNo = paso ? null : noSePuedeEntrar(room);
  // Lo que viene en esta habitación. Las estadías no: está libre, y una que se lea todavía en casa
  // acaba de salir.
  const vienen = tomadas.apartados.filter((a) => a.tipo !== 'estadia');
  const hasta = hastaCuandoSePuede(vienen, room.id, ahora);
  const apartado = hasta && vienen.find((a) => a.roomId === room.id && a.hasta > ahora
    && a.desde >= hasta && a.desde.getTime() - hasta.getTime() < 60_000);
  const reserva = apartado?.tipo === 'reserva' ? tomadas.reservas.find((r) => r.id === apartado.id) : undefined;
  // Ya empezó: ahora mismo no se puede entrar.
  const tomada = !paso && !!hasta && hasta <= ahora;
  const noCabe = (t: HotelRate, cuantas = 1) => !cabeHasta(saleCon(t, cuantas, ahora, ajustes), hasta);
  const seCorta = !paso && !!tarifa && noCabe(tarifa, porNoche ? n ?? 1 : 1);
  const quizasEsta = sinSaber && !!yaNo && grupoDeHabitacion(room) === 'ocupada';
  // Repetirla sin haber mirado cómo quedó la habitación podría dejar dos entradas.
  const porRevisar = sinSaber && !paso && !yaNo && !alDia;
  const apagado = !!paso || !!yaNo || porRevisar || tomada || seCorta;

  const entrar = async (cobrar: boolean) => {
    if (enCurso.current || (tarifa && noCabe(tarifa, porNoche ? n ?? 1 : 1))) return;
    const suFalta = tarifa ? faltaDelHuesped(huesped, obligatorio) : null;
    const malLasNoches = porNoche && n == null; // el campo ya dice por qué
    const falla = !tarifa ? 'Escoge una tarifa.'
      // Antes de crear la estadía: si el cobro no va a caber, que lo sepa ahora.
      : cobrar && !cabeCarritoDeHotel('') ? `${CARRITOS_LLENOS} O usa «Dar entrada» y cobra después.`
      : '';
    setError(falla);
    setFalta(suFalta);
    if (malLasNoches) enfocar('he-noches');
    else if (suFalta) enfocarHuesped(suFalta.campo);
    if (falla || malLasNoches || suFalta || !tarifa) return;

    empezar(cobrar ? 'entrada-y-cobro' : 'entrada');
    // Lo que se le dijo al huésped, para compararlo con lo que cargue la base.
    const visto = preciosDeEntrada(tarifa, reglas, cuantasDe(tarifa), new Date(), ajustes).precios;
    const r = await darEntrada({
      branchId, roomId: room.id, rateId: tarifa.id, noches: porNoche ? n : null,
      guest: huesped, customerId: cliente?.id ?? null, notes: notas,
    });
    // El error se queda aquí («La habitación 101 está ocupada.»), y el mapa se pone al día detrás.
    if (!r.ok) {
      if (r.sinRespuesta) setSinSaber(true);
      fallar(r.sinRespuesta ? '' : r.error);
      return;
    }

    // Desde aquí la estadía ya existe: pase lo que pase con el cobro, el diálogo se cierra y no
    // vuelve a ofrecer la entrada.
    let otroPrecio = r.data.unitPrice !== visto[0] ? `Ojo: la tarifa había cambiado a ${formatCurrency(r.data.unitPrice)}.` : '';
    // La estadía solo dice la primera noche: con varias se mira la cuenta. Si no se puede leer, queda
    // lo que dijo la primera.
    if (visto.length > 1) {
      const c = await leerCuenta(r.data.id);
      if (c.ok) {
        const cargados = preciosDeLaCuenta(c.data);
        otroPrecio = mismosPrecios(cargados, visto) ? ''
          : precioUnico(cargados) != null ? `Ojo: la tarifa había cambiado a ${formatCurrency(cargados[0])}.`
            : `Ojo: los precios habían cambiado: el total es ${formatCurrency(sumaDePrecios(cargados))}.`;
      }
    }
    const avisar = (title: string, texto: string, variant?: 'destructive') => {
      toast({
        title, variant, description: [texto, otroPrecio].filter(Boolean).join(' '),
        // Que el precio no es el que se le dijo al huésped no se va solo: hay que leerlo.
        ...(otroPrecio && { duration: Infinity, action: <ToastAction altText="Entendido">Entendido</ToastAction> }),
      });
    };
    if (!cobrar) {
      onClose();
      void onCambio();
      // Sin punto: la hora ya termina en «p. m.».
      avisar(`Entrada hecha: habitación ${room.name}`, `Sale ${cuando(r.data.expectedOutAt, new Date())}`);
      return;
    }
    setPaso('cobro');
    const cobro = await abrirCobroDeEstadia(r.data.id);
    onClose();
    void onCambio();
    if (!cobro.ok) {
      avisar('La entrada quedó hecha', `No se pudo abrir el cobro: ${cobro.error}`, 'destructive');
      return;
    }
    // En el POS el aviso taparía el cobro: solo sale si el precio no es el que se vio aquí.
    if (otroPrecio) avisar(`Entrada hecha: habitación ${room.name}`, '');
    router.push('/pos');
  };

  const porLimpiar = async () => {
    if (enCurso.current) return;
    setError('');
    empezar('limpieza');
    const r = await marcarHabitacion(room.id, false);
    if (!r.ok) { fallar(r.error); return; }
    onClose();
    void onCambio();
    toast({ title: `La habitación ${room.name} quedó por limpiar` });
  };

  return (
    <Dialog open={open} onOpenChange={(o) => !o && !paso && onClose()}>
      {/* Un toque afuera no bota lo que ya se escribió: se cierra con Cancelar, la X o Esc. */}
      <DialogContent className="max-h-[90vh] gap-3 overflow-y-auto p-4 sm:max-w-lg sm:gap-4 sm:p-6" onInteractOutside={(e) => e.preventDefault()}>
        <DialogHeader>
          <DialogTitle className="break-words pr-4 leading-tight">Dar entrada: habitación {room.name}</DialogTitle>
          <DialogDescription>
            {[tipo?.name, tipo?.capacity != null && `caben ${tipo.capacity}`].filter(Boolean).join(' · ') || 'Escoge la tarifa y da la entrada.'}
          </DialogDescription>
        </DialogHeader>

        {apartado && hasta && !paso && !yaNo && (
          <div role="status" className="space-y-1 rounded-md border border-amber-500 bg-amber-50 p-3 text-sm text-amber-950 dark:bg-amber-950 dark:text-amber-50">
            <p className="break-words font-medium">
              {tomada
                ? <>La habitación {room.name} {conQueChoca(apartado, tomadas)}</>
                : avisoDeApartado({ desde: hasta, ahora, cuando: cuando(hasta, ahora), numero: reserva?.number })}
            </p>
            {!tomada && tarifas.every((t) => noCabe(t)) && <p>Ninguna de sus tarifas termina antes.</p>}
            {reserva && <Link href={rutaDeReserva(reserva.id)} prefetch={false} className="font-medium underline">Ver la reserva R-{reserva.number}</Link>}
          </div>
        )}
        {tomadas.loading && <p role="status" className="text-sm text-muted-foreground">Revisando las reservas…</p>}
        {tomadas.error && <p role="status" className="text-sm text-muted-foreground">{tomadas.error}</p>}

        {tarifas.length === 0 ? (
          <p className="text-sm">
            Esta habitación no tiene tarifas que se puedan usar.{' '}
            {puede.configurar
              ? <>Ponle una en <Link href="/hotel/config" className="font-medium text-primary underline">Configuración de Hotel</Link>.</>
              : 'Pídele a un administrador que le ponga una.'}
          </p>
        ) : (
          <fieldset disabled={!!paso} className="min-w-0 space-y-4">
            <div className="space-y-2">
              <p id="he-tarifas" className="text-sm font-medium leading-none">Tarifa</p>
              <div role="group" aria-labelledby="he-tarifas" className="grid gap-2 sm:grid-cols-2">
                <TarifaOpciones
                  tarifas={tarifas} escogidaId={escogida?.id} itbisIncluido={itbisIncluido} propina={propinaDeHotel(ajustes)} noCabe={(t) => noCabe(t)}
                  precioDe={(t) => preciosDeEntrada(t, reglas, cuantasDe(t), ahora, ajustes).precios[0]}
                  onEscoger={(t) => { setEscogida(vista(t)); setError(''); setFalta(null); }}
                />
              </div>
              {seCorta && !tomada && (
                <p role="alert" className={CLASE_ERROR}>
                  {porNoche && !noCabe(tarifa!) ? 'Con esas noches saldría después: pon menos noches.' : 'La tarifa escogida saldría después. Escoge otra.'}
                </p>
              )}
              {escogida && !tarifa && <p role="status" className={CLASE_ERROR}>La tarifa que escogiste ya no se puede usar. Escoge otra.</p>}
              {vistos && actuales && !mismosPrecios(vistos, actuales) && (
                <p role="status" className="text-sm font-medium text-amber-700 dark:text-amber-400">
                  Esta tarifa acaba de cambiar de precio: {precioUnico(actuales) != null
                    ? `ahora es ${formatCurrency(actuales[0])}` : `ahora el total es ${formatCurrency(sumaDePrecios(actuales))}`}.
                </p>
              )}
            </div>

            {tarifa && (
              <>
                {porNoche && (
                  <CampoCuantas id="he-noches" etiqueta="Noches" forma="noche" max={MAX_NOCHES} valor={noches} onValor={setNoches} />
                )}
                {(!porNoche || n != null) && <Resumen tarifa={tarifa} reglas={reglas} noches={n ?? 1} ajustes={ajustes} mas={masImpuestos(itbisIncluido, tarifa.itbis, propinaDeHotel(ajustes))} />}

                {obligatorio || verHuesped ? (
                  <HuespedCampos
                    guest={huesped} onGuest={(g) => { setHuesped(g); setVerHuesped(true); setFalta(null); }}
                    notas={notas} onNotas={(v) => { setNotas(v); setVerHuesped(true); }}
                    obligatorio={obligatorio} falta={falta}
                  />
                ) : (
                  <Button type="button" variant="outline" className="w-full" aria-expanded={false} onClick={() => setVerHuesped(true)}>
                    <Plus /> Datos del huésped (opcional)
                  </Button>
                )}
                <FacturarA cliente={cliente} onCliente={setCliente} />
                {alEntrar && !puede.cobrar && (
                  <p className="text-sm text-muted-foreground">Se cobra al entrar, pero tu rol no puede cobrar: la habitación queda «Por cobrar».</p>
                )}
              </>
            )}
          </fieldset>
        )}

        {puede.marcar && !yaNo && (
          <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 border-t pt-3 text-sm text-muted-foreground">
            <span>¿No está lista?</span>
            <Button type="button" variant="ghost" size="sm" disabled={apagado} onClick={() => void porLimpiar()}>
              {paso === 'limpieza' ? 'Guardando…' : 'Marcar por limpiar'}
            </Button>
          </div>
        )}
        {porRevisar ? (
          <div role="alert" className={cn('flex flex-wrap items-center gap-x-3 gap-y-1', CLASE_ERROR)}>
            <p>No llegó la respuesta: la entrada pudo quedar hecha.{!revisando && ' No se pudo ver cómo quedó la habitación.'}</p>
            <Button type="button" variant="outline" size="sm" disabled={revisando} onClick={() => void revisar()}>
              {revisando ? 'Revisando…' : 'Revisar otra vez'}
            </Button>
          </div>
        ) : quizasEsta ? (
          <p role="alert" className={CLASE_ERROR}>
            {yaNo} Puede ser esta misma entrada: no llegó la respuesta al enviarla.
            {stayId && <>{' '}<Link href={rutaDeEstadia(stayId)} prefetch={false} className="font-medium underline">Ver la estadía</Link></>}
          </p>
        ) : yaNo || error ? (
          <p role="alert" className={CLASE_ERROR}>{yaNo ?? error}</p>
        ) : sinSaber && !paso && (
          <p role="status" className="text-sm">No llegó la respuesta, y la habitación sigue libre. Parece que la entrada no quedó hecha. Puedes intentarlo otra vez.</p>
        )}

        <DialogFooter className="gap-2 sm:space-x-0">
          <Button variant="outline" onClick={onClose} disabled={!!paso}>{tarifas.length === 0 || yaNo || sinSaber || tomada ? 'Cerrar' : 'Cancelar'}</Button>
          {tarifas.length > 0 && (
            <Button variant={conCobro ? 'secondary' : 'default'} disabled={apagado} onClick={() => void entrar(false)}>
              {paso === 'entrada' ? 'Dando entrada…' : 'Dar entrada'}
            </Button>
          )}
          {tarifas.length > 0 && conCobro && (
            <Button disabled={apagado} onClick={() => void entrar(true)}>
              {paso === 'entrada-y-cobro' ? 'Dando entrada…' : paso === 'cobro' ? 'Abriendo el cobro…' : 'Dar entrada y cobrar'}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
