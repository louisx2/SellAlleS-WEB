'use client';

import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { useSearchParams } from 'next/navigation';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { CLASE_ERROR, enfocar } from '@/components/hotel/campos';
import { dispositivoDeEsteTelefono } from '@/lib/dispositivo';
import { cuando } from '@/lib/hotel';
import {
  avisoEnDuda, esLaEnviada, faltaDelCliente, faltaEnBusqueda, hayQueReleer, laQueLlego, quedaLaOpcion, yaRespondida,
  type Busqueda, type DatosDelCliente, type HotelDelEnlace, type PeticionDelEnlace, type PeticionEnviada, type TipoDelEnlace,
} from '@/lib/hotel-enlace';
import { diaDe, fechas, sumarDias } from '@/lib/hotel-reservas';
import { ERROR_DEL_NEGOCIO, mensajeParaCliente } from '@/lib/restaurante-qr';
import { supabase } from '@/lib/supabase/client';
import { MisPeticiones } from './mis-peticiones';
import { Detalle, textoDelDeposito, TipoLibre } from './tipo-libre';

const CLAVE_DISPOSITIVO = 'sellalles-reservar-dispositivo';
const LIMITE_MS = 20_000;
const CADA_MS = 30_000;
const INACTIVO = 'Este enlace no está activo.';
const SIN_SABER = 'No sabemos si llegó. Míralo abajo en «Tus peticiones» antes de repetir.';
const SIN_REVISAR = 'Todavía no hay conexión para revisar si llegó, así que no la enviamos otra vez. Inténtalo de nuevo en un momento.';
const SOLTADA = 'Ya buscamos otra vez: la tarifa que habías escogido no está libre, así que la quitamos.';
const FORMAS = [['night', 'Por noche'], ['hours', 'Por horas']] as const;
const TARJETA = 'rounded-xl border border-slate-200 bg-white p-4 shadow-sm';

type Fallo = { code?: string; message?: string };
type Falta = NonNullable<ReturnType<typeof faltaEnBusqueda> | ReturnType<typeof faltaDelCliente>>;
/** `foco`: es la respuesta de un envío, y se lleva el foco (el botón que lo tenía se apagó al enviar).
 *  `espera`: el número de la recién pedida; el aviso dice que falta la respuesta, y con ella se quita. */
type Aviso = { tipo: 'ok' | 'error'; texto: string; foco?: boolean; espera?: number };
/** Se envió una petición y no se sabe si llegó. `antes`: las peticiones que se conocían al enviarla;
 *  null si no estaban al día. */
type Duda = { enviada: PeticionEnviada; antes: PeticionDelEnlace[] | null };

/** Llama a una de las RPC públicas con un tope de 20 segundos. Nunca lanza: lo que no llegó a la
 *  base, o no contestó, es un error sin código. */
async function llamar<T>(fn: string, args: Record<string, unknown>): Promise<{ data: T | null; error: Fallo | null }> {
  const control = new AbortController();
  let reloj: ReturnType<typeof setTimeout> | undefined;
  // Con la carrera y no solo con la señal: con la sesión abierta, renovarla también puede colgarse.
  const limite = new Promise<{ data: null; error: Fallo }>((resolver) => {
    reloj = setTimeout(() => { resolver({ data: null, error: {} }); control.abort(); }, LIMITE_MS);
  });
  try {
    return await Promise.race([supabase.rpc(fn, args).abortSignal(control.signal), limite]);
  } catch {
    return { data: null, error: {} };
  } finally {
    clearTimeout(reloj);
  }
}

/** Lleva la vista a un sitio de la página, cuando ya se pintó, y el foco a `foco` si se dice. */
const irA = (id: string, block: 'start' | 'nearest' = 'start', foco?: string) =>
  requestAnimationFrame(() => {
    if (foco) document.getElementById(foco)?.focus({ preventScroll: true });
    document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block });
  });

type AtributosDeCampo = { id: string; className: string; 'aria-invalid'?: true; 'aria-describedby'?: string };

/** Un campo con su etiqueta y, si es lo primero que falta, su aviso debajo. */
function Campo({ campo, etiqueta, falta, children }: {
  campo: Falta['campo']; etiqueta: string; falta: Falta | null; children: (atributos: AtributosDeCampo) => ReactNode;
}) {
  const id = `r-${campo}`;
  const mal = falta?.campo === campo;
  return (
    <div className="min-w-0 space-y-1.5">
      <Label htmlFor={id}>{etiqueta}</Label>
      {/* `appearance-none`: en el iPhone, la fecha y la hora se salen de su columna sin él. */}
      {children({ id, className: 'h-12 min-w-0 appearance-none bg-white', ...(mal && { 'aria-invalid': true, 'aria-describedby': `${id}-falta` }) })}
      {mal && <p id={`${id}-falta`} role="alert" className={CLASE_ERROR}>{falta.texto}</p>}
    </div>
  );
}

export default function ReservarClient() {
  const code = (useSearchParams().get('c') ?? '').trim();

  /** null mientras no se ha mirado; '' si este teléfono no puede tener uno. */
  const [dispositivo, setDispositivo] = useState<string | null>(null);
  const [hotel, setHotel] = useState<HotelDelEnlace | null>(null);
  const [fallo, setFallo] = useState<string | null>(null);
  /** Sube con «Reintentar»: vuelve a leer el hotel sin recargar la página. */
  const [intento, setIntento] = useState(0);

  const [busqueda, setBusqueda] = useState<Busqueda>({ forma: 'night', dia: '', noches: '1', hora: '' });
  const [buscando, setBuscando] = useState(false);
  const [falloAlBuscar, setFalloAlBuscar] = useState('');
  /** Lo que salió libre, con la búsqueda que lo produjo: esa es la que se pide. */
  const [resultado, setResultado] = useState<{ busqueda: Busqueda; tipos: TipoDelEnlace[] } | null>(null);
  const [rateId, setRateId] = useState('');

  const [datos, setDatos] = useState<DatosDelCliente>({ nombre: '', telefono: '', personas: '', nota: '' });
  const [falta, setFalta] = useState<Falta | null>(null);
  const [enviando, setEnviando] = useState(false);
  const [aviso, setAviso] = useState<Aviso | null>(null);
  /** La cierran encontrar la petición en la lista, o enviar otra vez con respuesta. */
  const [duda, setDuda] = useState<Duda | null>(null);

  const [peticiones, setPeticiones] = useState<PeticionDelEnlace[]>([]);
  /** Si la última lectura de las peticiones llegó. */
  const [alDia, setAlDia] = useState(false);

  // Cada búsqueda y cada lectura toman un número: la respuesta de una vieja se ignora.
  const turnoDeBusqueda = useRef(0);
  const turnoDeLectura = useRef(0);
  /** El candado de «Pedir reserva»: dos toques seguidos no mandan dos. */
  const enCurso = useRef(false);

  useEffect(() => { setDispositivo(dispositivoDeEsteTelefono(CLAVE_DISPOSITIVO)); }, []);

  useEffect(() => {
    if (!code) { setFallo(INACTIVO); return; }
    let vivo = true;
    void llamar<HotelDelEnlace>('hotel_enlace_ver', { p_codigo: code }).then(({ data, error }) => {
      if (!vivo) return;
      if (!data) { setFallo(mensajeParaCliente(error)); return; }
      setHotel(data);
      setBusqueda((b) => ({ ...b, dia: data.hoy, forma: data.porNoche ? 'night' : 'hours' }));
    });
    return () => { vivo = false; };
  }, [code, intento]);

  /** El hotel apagó el enlace o cambió el código con la página abierta. */
  const apagar = useCallback(() => { setHotel(null); setFallo(INACTIVO); }, []);

  /** Lee «Tus peticiones» y devuelve la lista; null si no se pudo. */
  const leerPeticiones = useCallback(async () => {
    if (!dispositivo) return null;
    const turno = ++turnoDeLectura.current;
    const { data, error } = await llamar<PeticionDelEnlace[]>('hotel_enlace_estado', { p_codigo: code, p_dispositivo: dispositivo });
    if (turno !== turnoDeLectura.current) return data;
    if (error?.message === INACTIVO) { apagar(); return null; }
    if (data) { // si falló, se queda lo que estaba
      setPeticiones(data);
      setAviso((a) => (a?.texto === SIN_REVISAR ? null : a));
    }
    setAlDia(!!data);
    return data;
  }, [code, dispositivo, apagar]);

  // Sin tiempo real para anon: se pregunta al abrir, al volver a la página y, mientras haya algo que
  // esperar, cada 30 s con la página a la vista.
  const abierto = !!hotel;
  const releer = hayQueReleer({ peticiones, alDia, enDuda: !!duda });
  useEffect(() => { if (abierto) void leerPeticiones(); }, [abierto, leerPeticiones]);
  useEffect(() => {
    if (!abierto) return;
    const siSeVe = () => { if (document.visibilityState === 'visible') void leerPeticiones(); };
    const id = releer ? setInterval(siSeVe, CADA_MS) : undefined;
    document.addEventListener('visibilitychange', siSeVe);
    return () => { clearInterval(id); document.removeEventListener('visibilitychange', siSeVe); };
  }, [abierto, releer, leerPeticiones]);

  // Al volver a la página, el hotel también puede haber cambiado: los impuestos, el nombre, el logo o las formas.
  // Solo eso: lo buscado y lo escogido se quedan, y si no se pudo leer sigue lo que estaba.
  useEffect(() => {
    if (!abierto) return;
    let turno = 0;
    const alVolver = async () => {
      if (document.visibilityState !== 'visible') return;
      const este = ++turno;
      const { data, error } = await llamar<HotelDelEnlace>('hotel_enlace_ver', { p_codigo: code });
      if (este !== turno) return;
      if (data) setHotel(data);
      else if (error?.message === INACTIVO) apagar();
    };
    document.addEventListener('visibilitychange', alVolver);
    return () => { turno = -1; document.removeEventListener('visibilitychange', alVolver); };
  }, [abierto, code, apagar]);

  // Un aviso nuevo se trae a la vista; el de una petición que llegó, con la lista debajo.
  useEffect(() => {
    if (!aviso) return;
    const foco = aviso.foco ? 'r-aviso' : undefined;
    if (aviso.tipo === 'ok') irA('r-peticiones', 'start', foco);
    else irA('r-aviso', 'nearest', foco);
  }, [aviso]);
  useEffect(() => { if (duda) irA('r-duda', 'nearest', 'r-duda'); }, [duda]);

  const opcion = resultado && quedaLaOpcion(resultado.tipos, rateId);
  const escogidaEnDuda = !!duda && !!opcion && esLaEnviada(opcion, duda.enviada);

  /** La respuesta se perdió, pero la petición ya sale en la lista. */
  const cerrarDuda = useCallback((numero: number, foco = false) => {
    setDuda(null);
    if (escogidaEnDuda) setRateId('');
    setAviso({ tipo: 'ok', texto: `Sí llegó: es tu reserva n.º ${numero}.`, foco });
  }, [escogidaEnDuda]);
  // Mientras se envía, la cierra `pedir` con lo que lea.
  const llego = duda && alDia && !enviando ? laQueLlego({ peticiones, ...duda }) : null;
  useEffect(() => { if (llego !== null) cerrarDuda(llego); }, [llego, cerrarDuda]);

  const quitarError = () => setAviso((a) => (a?.tipo === 'error' ? null : a));
  const senalar = (f: Falta) => { setFalta(f); enfocar(`r-${f.campo}`); };

  /** Lo que salió era de otra búsqueda: se quita, y la que esté en camino ya no vale. */
  const cambiar = (parte: Partial<Busqueda>) => {
    turnoDeBusqueda.current += 1;
    setBuscando(false);
    setBusqueda((b) => ({ ...b, ...parte }));
    setResultado(null);
    setRateId('');
    setFalloAlBuscar('');
    setFalta(null);
    quitarError();
  };

  const escribir = (parte: Partial<DatosDelCliente>) => { setDatos((d) => ({ ...d, ...parte })); setFalta(null); };

  /** Busca `b` y pone lo que salió; la tarifa escogida sigue si todavía está. null si ya no importa:
   *  cambió la búsqueda o el enlace se apagó. */
  const buscar = async (b: Busqueda): Promise<{ error: Fallo | null; soltada: boolean } | null> => {
    const turno = ++turnoDeBusqueda.current;
    setBuscando(true);
    const { data, error } = await llamar<TipoDelEnlace[]>('hotel_enlace_disponibles', { p_codigo: code, p: b });
    if (turno !== turnoDeBusqueda.current) return null;
    setBuscando(false);
    if (error?.message === INACTIVO) { apagar(); return null; }
    if (!data) return { error: error ?? {}, soltada: false };
    const soltada = !!rateId && !quedaLaOpcion(data, rateId);
    if (soltada) setRateId('');
    setResultado({ busqueda: b, tipos: data });
    return { error: null, soltada };
  };

  const alBuscar = async (e: FormEvent) => {
    e.preventDefault();
    if (buscando || enviando) return;
    const f = faltaEnBusqueda(busqueda, new Date());
    if (f) { senalar(f); return; }
    setFalloAlBuscar('');
    quitarError();
    const r = await buscar(busqueda);
    if (r?.error) { setResultado(null); setFalloAlBuscar(mensajeParaCliente(r.error)); }
    if (r?.soltada) setAviso({ tipo: 'error', texto: SOLTADA });
  };

  const tipoEscogido = resultado?.tipos.find((t) => t.opciones.some((o) => o === opcion))?.nombre ?? '';

  const pedir = async (e: FormEvent) => {
    e.preventDefault();
    if (enCurso.current || buscando || !dispositivo || !resultado || !opcion) return;
    const f = faltaDelCliente(datos);
    if (f) { senalar(f); return; }
    enCurso.current = true;
    setEnviando(true);
    setAviso(null);
    const soltar = () => { enCurso.current = false; setEnviando(false); };
    let antes = alDia ? peticiones : null;
    if (duda && escogidaEnDuda) {
      // La misma otra vez: primero se mira si la de antes llegó. La base solo reconoce la repetida
      // mientras sigue por confirmar; si ya la confirmaron, saldría una segunda.
      antes = await leerPeticiones();
      if (!antes) { soltar(); setAviso({ tipo: 'error', texto: SIN_REVISAR, foco: true }); return; }
      const numero = laQueLlego({ peticiones: antes, ...duda });
      if (numero !== null) {
        soltar();
        // Aquí mismo y con lo leído: si otra lectura se adelantó y falló, esta lista no se había puesto.
        setPeticiones(antes);
        setAlDia(true);
        cerrarDuda(numero, true);
        return;
      }
    }
    const { data, error } = await llamar<{ numero: number }>('hotel_enlace_pedir', {
      p_codigo: code, p_dispositivo: dispositivo, p: { ...resultado.busqueda, ...datos, rate_id: opcion.rateId },
    });
    soltar();
    if (data) {
      setDuda(null);
      setRateId('');
      setAviso({ tipo: 'ok', texto: `Pedimos tu reserva n.º ${data.numero}. El hotel la confirma o te escribe.`, foco: true, espera: data.numero });
      void leerPeticiones();
    } else if (error?.message === INACTIVO) {
      apagar();
    } else if (error?.code === ERROR_DEL_NEGOCIO) {
      const texto = mensajeParaCliente(error);
      setDuda(null);
      setAviso({ tipo: 'error', texto, foco: true });
      const r = await buscar(resultado.busqueda);
      if (r?.soltada) setAviso({ tipo: 'error', texto: `${texto} ${SOLTADA}`, foco: true });
    } else {
      const { rateId, tarifa, llega, sale } = opcion;
      setDuda({ enviada: { rateId, tarifa, llega, sale, tipo: tipoEscogido }, antes });
      setAlDia(false); // lo leído antes de enviar no dice si llegó
      void leerPeticiones();
    }
  };

  if (!hotel) {
    return (
      <main className="flex min-h-screen items-center justify-center bg-slate-50 p-6 text-slate-900">
        <div role={fallo ? 'alert' : 'status'} className="max-w-sm text-center">
          <h1 className="text-xl font-semibold">{!fallo ? 'Cargando…' : fallo === INACTIVO ? INACTIVO : 'No se pudo cargar'}</h1>
          {fallo && <p className="mt-2 text-slate-600">{fallo === INACTIVO ? 'Comunícate con el hotel para hacer tu reserva.' : fallo}</p>}
          {fallo && fallo !== INACTIVO && (
            <Button type="button" className="mt-4 h-12 px-6" onClick={() => { setFallo(null); setIntento((n) => n + 1); }}>Reintentar</Button>
          )}
        </div>
      </main>
    );
  }

  const porNoche = busqueda.forma === 'night';
  const formas = FORMAS.filter(([forma]) => (forma === 'night' ? hotel.porNoche : hotel.porHoras));
  const primera = resultado?.tipos[0]?.opciones[0];
  const deposito = opcion ? textoDelDeposito(opcion, hotel) : '';
  const textoDelAviso = aviso && (
    <p id="r-aviso" tabIndex={-1} role={aviso.tipo === 'ok' ? 'status' : 'alert'}
      className={`rounded-md px-3 py-2 text-sm outline-none ${aviso.tipo === 'ok' ? 'bg-emerald-50 text-emerald-800' : 'bg-red-50 text-red-800'}`}>
      {aviso.texto}
    </p>
  );

  return (
    <main className="min-h-screen bg-slate-50 px-4 py-6 text-slate-900">
      <div className="mx-auto max-w-2xl space-y-5">
        <header className="break-words text-center">
          {hotel.logo && <img src={hotel.logo} alt="" className="mx-auto mb-2 max-h-16 max-w-[60%] object-contain" />}
          <h1 className="text-lg font-semibold">{hotel.negocio}</h1>
          <p className="text-sm text-slate-500">{hotel.sucursal}</p>
        </header>

        {!hotel.porNoche && !hotel.porHoras ? (
          <p className={TARJETA}>Ahora mismo no hay tarifas para pedir por aquí. Comunícate con el hotel.</p>
        ) : (
          <form noValidate onSubmit={alBuscar} className={TARJETA}>
            <fieldset disabled={enviando} className="min-w-0 space-y-4">
              {/* Con una sola no hay que escoger, salvo que el hotel haya quitado la que estaba puesta. */}
              {(formas.length > 1 || formas[0][0] !== busqueda.forma) && (
                <div role="group" aria-label="Cómo quieres reservar" className="grid grid-cols-2 gap-2">
                  {formas.map(([forma, texto]) => (
                    <Button key={forma} type="button" variant={busqueda.forma === forma ? 'default' : 'outline'} className={`h-12 ${busqueda.forma === forma ? '' : 'bg-white'}`}
                      aria-pressed={busqueda.forma === forma} onClick={() => { if (busqueda.forma !== forma) cambiar({ forma }); }}>
                      {texto}
                    </Button>
                  ))}
                </div>
              )}
              <div className="grid grid-cols-2 gap-3">
                <Campo campo="dia" etiqueta="Día de llegada" falta={falta}>{(a) => (
                  <Input {...a} type="date" min={hotel.hoy} max={sumarDias(hotel.hoy, 365)} value={busqueda.dia}
                    onChange={(e) => cambiar({ dia: e.target.value })} />
                )}</Campo>
                {porNoche ? (
                  <Campo campo="noches" etiqueta="Noches" falta={falta}>{(a) => (
                    <Input {...a} inputMode="numeric" autoComplete="off" maxLength={2} value={busqueda.noches}
                      onChange={(e) => cambiar({ noches: e.target.value })} />
                  )}</Campo>
                ) : (
                  <Campo campo="hora" etiqueta="Hora de llegada" falta={falta}>{(a) => (
                    <Input {...a} type="time" step={60} value={busqueda.hora} onChange={(e) => cambiar({ hora: e.target.value })} />
                  )}</Campo>
                )}
              </div>
              {falloAlBuscar && <p role="alert" className={CLASE_ERROR}>{falloAlBuscar}</p>}
              <Button type="submit" className="h-12 w-full" disabled={buscando}>{buscando ? 'Buscando…' : 'Buscar'}</Button>
            </fieldset>
          </form>
        )}

        {resultado && !primera && (
          <p role="status" className={TARJETA}>
            No hay habitaciones libres {resultado.busqueda.forma === 'night' ? 'en esas fechas. Prueba con otras.' : 'a esa hora. Prueba con otra.'}
          </p>
        )}
        {resultado && primera && (
          <section aria-busy={buscando} className="space-y-3">
            <h2 className="text-lg font-semibold">
              Libres {resultado.busqueda.forma === 'night'
                ? fechas(diaDe(new Date(primera.llega)), diaDe(new Date(primera.sale)))
                : cuando(new Date(primera.llega), new Date())}
            </h2>
            <ul className="space-y-4">
              {resultado.tipos.map((t) => (
                <TipoLibre key={t.tipoId} tipo={t} hotel={hotel} escogida={rateId} quieto={buscando || enviando}
                  onEscoger={(id) => { setRateId(id); quitarError(); irA('r-datos'); }} />
              ))}
            </ul>
          </section>
        )}

        {opcion ? (
          <form id="r-datos" noValidate onSubmit={pedir} className={`${TARJETA} scroll-mt-4`}>
            <fieldset disabled={enviando} className="min-w-0 space-y-4">
              <div className="break-words">
                <h2 className="text-lg font-semibold">Tus datos</h2>
                <p className="mt-1 font-medium">
                  {tipoEscogido} · {opcion.tarifa}
                </p>
                <Detalle de={opcion} hotel={hotel} />
                {deposito && <p className="text-sm text-slate-600">Depósito: {deposito}. El hotel te contactará para coordinarlo.</p>}
              </div>
              <Campo campo="nombre" etiqueta="Nombre" falta={falta}>{(a) => (
                <Input {...a} autoComplete="name" maxLength={80} value={datos.nombre} onChange={(e) => escribir({ nombre: e.target.value })} />
              )}</Campo>
              <Campo campo="telefono" etiqueta="Teléfono" falta={falta}>{(a) => (
                <Input {...a} type="tel" autoComplete="tel" maxLength={40} value={datos.telefono} onChange={(e) => escribir({ telefono: e.target.value })} />
              )}</Campo>
              <Campo campo="personas" etiqueta="¿Cuántas personas?" falta={falta}>{(a) => (
                <Input {...a} inputMode="numeric" autoComplete="off" maxLength={2} value={datos.personas} onChange={(e) => escribir({ personas: e.target.value })} />
              )}</Campo>
              <Campo campo="nota" etiqueta="Nota para el hotel (opcional)" falta={falta}>{(a) => (
                <Textarea {...a} rows={3} className="bg-white text-base" maxLength={300} value={datos.nota} onChange={(e) => escribir({ nota: e.target.value })} />
              )}</Campo>
              {escogidaEnDuda && <p id="r-duda" tabIndex={-1} role="alert" className="rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-900 outline-none">{SIN_SABER}</p>}
              {aviso?.tipo === 'error' && textoDelAviso}
              {dispositivo === '' && (
                <p role="alert" className={CLASE_ERROR}>Este teléfono no deja pedir por aquí. Comunícate con el hotel.</p>
              )}
              <Button type="submit" className="h-12 w-full" disabled={enviando || buscando || !dispositivo}>
                {enviando ? 'Enviando…' : 'Pedir reserva'}
              </Button>
              <p role="status" className="text-center text-sm text-slate-600">
                {enviando ? 'Puede tardar unos segundos. No cierres esta página.' : 'Pedir no cuesta nada. Pagas en el hotel.'}
              </p>
            </fieldset>
          </form>
        ) : aviso?.tipo === 'error' && textoDelAviso}

        <div id="r-peticiones" className="scroll-mt-4 space-y-3">
          {aviso?.tipo === 'ok' && !yaRespondida(peticiones, aviso.espera) && textoDelAviso}
          <MisPeticiones peticiones={peticiones} hotel={hotel} aviso={duda ? avisoEnDuda({ peticiones, alDia }) : ''} />
        </div>
      </div>
    </main>
  );
}
