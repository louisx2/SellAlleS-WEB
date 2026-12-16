'use client';

import { useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Check, Minus, Plus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from '@/components/ui/dialog';
import { ToastAction } from '@/components/ui/toast';
import { cabeCarritoDeHotel } from '@/context/cart-provider';
import { useToast } from '@/hooks/use-toast';
import { darEntrada, marcarHabitacion } from '@/lib/hotel-api';
import {
  MAX_NOCHES, aLas, cobraAlEntrar, cuando, faltaDelHuesped, grupoDeHabitacion, huespedObligatorio, noSePuedeEntrar,
  nochesDe, rutaDeEstadia, salidaPrevista, tarifasParaEntrar, type FaltaDelHuesped,
} from '@/lib/hotel';
import { cn, formatCurrency, round2 } from '@/lib/utils';
import type { Customer, HotelGuest, HotelRate, HotelRoom, HotelRoomType, HotelSettings } from '@/lib/types';
import { CARRITOS_LLENOS, abrirCobroDeEstadia } from './cobrar';
import { CLASE_ERROR, enfocar } from './campos';
import { FacturarA } from './facturar-a';
import { HuespedCampos, enfocarHuesped } from './huesped-campos';
import { useAhora } from './use-ahora';

const enNoches = (n: number) => `${n} ${n === 1 ? 'noche' : 'noches'}`;
const enHoras = (n: number) => `${n} ${n === 1 ? 'hora' : 'horas'}`;
/** Debajo del nombre de la tarifa; una que se llama «4 horas» no lo dice dos veces. */
const incluye = (t: HotelRate) =>
  t.kind === 'night' ? `por noche${t.checkoutTime ? `, sale ${aLas(t.checkoutTime)}` : ''}`
    : t.name.trim().toLowerCase() === enHoras(t.hours ?? 0) ? 'por horas' : enHoras(t.hours ?? 0);

/** A qué hora sale y cuánto es, con el reloj andando mientras el diálogo está abierto. */
function Resumen({ tarifa, noches, ajustes, masItbis }: {
  tarifa: HotelRate; noches: number; ajustes: HotelSettings; masItbis: string;
}) {
  const ahora = useAhora(15_000);
  const porNoche = tarifa.kind === 'night';
  const salida = salidaPrevista({
    kind: tarifa.kind, entrada: ahora, cantidad: porNoche ? noches : tarifa.hours ?? 0,
    horaSalida: tarifa.checkoutTime ?? ajustes.checkoutTime, corte: ajustes.nightCutoff,
  });
  return (
    <div className="space-y-1 rounded-md bg-muted p-3 text-sm">
      <p>Sale <span className="font-semibold">{cuando(salida, ahora)}</span></p>
      <p>
        Total <span className="font-semibold">{formatCurrency(round2(tarifa.price * (porNoche ? noches : 1)))}</span>{masItbis}
        {porNoche && noches > 1 && <span className="text-muted-foreground"> · {enNoches(noches)} a {formatCurrency(tarifa.price)}</span>}
      </p>
    </div>
  );
}

/** Dar entrada a una habitación libre. Se monta de nuevo en cada apertura (`key`): lo escrito no
 *  pasa de una habitación a otra, y lo que llega en vivo (la habitación, las tarifas, los
 *  ajustes) no borra lo que se está escribiendo. */
export function EntradaDialog({ open, room, stayId, alDia, tipo, rates, ajustes, branchId, itbisIncluido, puede, onClose, onCambio }: {
  open: boolean;
  room: HotelRoom;
  /** La estadía que hay en la habitación, si se ocupó con el diálogo abierto. */
  stayId: string | undefined;
  /** `room` ya se volvió a leer después del último `onCambio`. */
  alDia: boolean;
  tipo: HotelRoomType | undefined;
  /** Todas las de la sucursal. */
  rates: HotelRate[];
  ajustes: HotelSettings;
  branchId: string;
  /** undefined mientras no se sepa: entonces no se dice nada del ITBIS. */
  itbisIncluido: boolean | undefined;
  puede: { cobrar: boolean; marcar: boolean; configurar: boolean };
  onClose: () => void;
  /** Esta habitación cambió, o pudo cambiar: vuelve a leer el mapa, y termina al acabar. */
  onCambio: () => Promise<void>;
}) {
  const router = useRouter();
  const { toast } = useToast();
  const tarifas = tarifasParaEntrar(rates, room.typeId, ajustes);
  // Si hay una sola, ya está escogida. Se guarda el precio que se vio, por si cambia.
  const [escogida, setEscogida] = useState(() => (tarifas.length === 1 ? { id: tarifas[0].id, precio: tarifas[0].price } : null));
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
  const alEntrar = !!tarifa && tarifa.price > 0 && cobraAlEntrar(tarifa.kind, ajustes);
  const conCobro = alEntrar && puede.cobrar;
  const masItbis = (t: HotelRate) => (itbisIncluido === false && t.itbis ? ' + ITBIS' : '');
  // Otro se adelantó, o la sacaron de servicio. Mientras se guarda no cuenta: la ocupó esta entrada.
  const yaNo = paso ? null : noSePuedeEntrar(room);
  const quizasEsta = sinSaber && !!yaNo && grupoDeHabitacion(room) === 'ocupada';
  // Repetirla sin haber mirado cómo quedó la habitación podría dejar dos entradas.
  const porRevisar = sinSaber && !paso && !yaNo && !alDia;
  const apagado = !!paso || !!yaNo || porRevisar;

  const sumar = (d: number) => setNoches(String(Math.min(MAX_NOCHES, Math.max(1, (Math.trunc(Number(noches)) || 0) + d))));

  const entrar = async (cobrar: boolean) => {
    if (enCurso.current) return;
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
    const avisar = (title: string, texto: string, variant?: 'destructive') => {
      const otroPrecio = r.data.unitPrice !== tarifa.price && `Ojo: la tarifa había cambiado a ${formatCurrency(r.data.unitPrice)}.`;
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
    if (r.data.unitPrice !== tarifa.price) avisar(`Entrada hecha: habitación ${room.name}`, '');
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
                {tarifas.map((t) => {
                  const suya = t.id === escogida?.id;
                  return (
                    <button
                      key={t.id}
                      type="button"
                      aria-pressed={suya}
                      onClick={() => { setEscogida({ id: t.id, precio: t.price }); setError(''); setFalta(null); }}
                      className={cn(
                        'flex min-h-14 items-center gap-2 rounded-md border-2 p-3 text-left text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2',
                        suya ? 'border-primary bg-primary/10' : 'border-input hover:bg-accent hover:text-accent-foreground',
                      )}
                    >
                      {suya && <Check aria-hidden className="h-4 w-4 shrink-0 text-primary" />}
                      <span className="min-w-0 flex-1">
                        <span className="block break-words font-medium">{t.name}</span>
                        <span className="block text-xs opacity-80">{incluye(t)}</span>
                      </span>
                      <span className="shrink-0 text-right">
                        <span className="block font-semibold">{formatCurrency(t.price)}</span>
                        {masItbis(t) && <span className="block text-xs opacity-80">{masItbis(t).trim()}</span>}
                      </span>
                    </button>
                  );
                })}
              </div>
              {escogida && !tarifa && <p role="status" className={CLASE_ERROR}>La tarifa que escogiste ya no se puede usar. Escoge otra.</p>}
              {escogida && tarifa && escogida.precio !== tarifa.price && (
                <p role="status" className="text-sm font-medium text-amber-700 dark:text-amber-400">Esta tarifa acaba de cambiar de precio: ahora es {formatCurrency(tarifa.price)}.</p>
              )}
            </div>

            {tarifa && (
              <>
                {porNoche && (
                  <div className="space-y-1.5">
                    <Label htmlFor="he-noches">Noches</Label>
                    <div className="flex items-center gap-2">
                      <Button type="button" variant="outline" size="icon" aria-label="Una noche menos" disabled={n === 1} onClick={() => sumar(-1)}><Minus /></Button>
                      <Input
                        id="he-noches" inputMode="numeric" autoComplete="off" maxLength={5} className="w-16 text-center" value={noches}
                        onChange={(e) => setNoches(e.target.value)}
                        {...(n == null && { 'aria-invalid': true, 'aria-describedby': 'he-falta-noches' })}
                      />
                      <Button type="button" variant="outline" size="icon" aria-label="Una noche más" disabled={n === MAX_NOCHES} onClick={() => sumar(1)}><Plus /></Button>
                    </div>
                    {n == null && <p id="he-falta-noches" role="status" className={CLASE_ERROR}>Escribe un número entero de 1 a {MAX_NOCHES}.</p>}
                  </div>
                )}
                {(!porNoche || n != null) && <Resumen tarifa={tarifa} noches={n ?? 1} ajustes={ajustes} masItbis={masItbis(tarifa)} />}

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
          <Button variant="outline" onClick={onClose} disabled={!!paso}>{tarifas.length === 0 || yaNo || sinSaber ? 'Cerrar' : 'Cancelar'}</Button>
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
