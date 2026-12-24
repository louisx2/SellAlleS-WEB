'use client';

import { useEffect, useRef, useState } from 'react';
import { Plus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useToast } from '@/hooks/use-toast';
import { guardarPrecioPorFecha, quitarPrecioPorFecha } from '@/lib/hotel-api';
import { diaDe, estadoDelPrecioNuevo, reglaPasada, reglasEnOrden, textoDeRegla, type PrecioNuevo } from '@/lib/hotel-reservas';
import { cn, formatCurrency } from '@/lib/utils';
import type { HotelRatePrice } from '@/lib/types';
import { CLASE_ERROR, dineroDe, enfocar, soloDinero, textoDeFallo } from '../campos';

type Campo = 'dias' | 'desde' | 'hasta' | 'precio';

// Como se lee la semana; el número es el de la base (0 es domingo).
const DIAS: [number, string][] = [
  [1, 'Lunes'], [2, 'Martes'], [3, 'Miércoles'], [4, 'Jueves'], [5, 'Viernes'], [6, 'Sábado'], [0, 'Domingo'],
];

/** Los precios por fecha de una tarifa. Se guardan y se quitan al momento, aparte de la tarifa. Sin
 *  `onCambio` solo se ven. Si dos se pisan, lo dice la base. */
export function PreciosPorFecha({ tarifaId, reglas, onCambio, onEstado }: {
  tarifaId: string;
  /** Las de esta tarifa. */
  reglas: HotelRatePrice[];
  /** Vuelve a leer las reglas, y termina al acabar. */
  onCambio?: () => Promise<void> | void;
  /** Avisa si hay un precio a medias o guardándose. Tiene que ser siempre la misma función. */
  onEstado?: (e: PrecioNuevo) => void;
}) {
  const { toast } = useToast();
  const hoy = diaDe(new Date());
  const [agregando, setAgregando] = useState(false);
  const [porFechas, setPorFechas] = useState(false);
  const [dias, setDias] = useState<number[]>([]);
  const [desde, setDesde] = useState('');
  const [hasta, setHasta] = useState('');
  const [precio, setPrecio] = useState('');
  const [nombre, setNombre] = useState('');
  const [falta, setFalta] = useState<{ campo: Campo; texto: string } | null>(null);
  const [error, setError] = useState('');
  /** El id de la que se quita, o «nuevo» mientras se agrega. */
  const [guardando, setGuardando] = useState<string | null>(null);
  const enCurso = useRef(false);

  const estado = estadoDelPrecioNuevo({ guardando: !!guardando, agregando, dias, desde, hasta, precio, nombre });
  useEffect(() => { onEstado?.(estado); }, [estado, onEstado]);
  useEffect(() => () => onEstado?.('nada'), [onEstado]);

  const limpiar = () => { setFalta(null); setError(''); };
  const cerrar = () => {
    setAgregando(false); setPorFechas(false); setDias([]); setDesde(''); setHasta(''); setPrecio(''); setNombre(''); limpiar();
  };

  const faltaAlgo = (): { campo: Campo; texto: string } | null => {
    if (!porFechas && dias.length === 0) return { campo: 'dias', texto: 'Escoge los días de la semana.' };
    if (porFechas && !desde) return { campo: 'desde', texto: 'Escoge la fecha inicial y la final.' };
    if (porFechas && !hasta) return { campo: 'hasta', texto: 'Escoge la fecha inicial y la final.' };
    if (porFechas && hasta < desde) return { campo: 'hasta', texto: 'La fecha final no puede ser antes de la inicial.' };
    if (dineroDe(precio) == null) return { campo: 'precio', texto: 'Escribe el precio.' };
    return null;
  };

  const agregar = async () => {
    if (enCurso.current) return;
    setError('');
    const suFalta = faltaAlgo();
    setFalta(suFalta);
    if (suFalta) { enfocar(`hp-${suFalta.campo}`); return; }
    enCurso.current = true;
    setGuardando('nuevo');
    const r = await guardarPrecioPorFecha({
      rateId: tarifaId,
      weekdays: porFechas ? null : dias,
      startsOn: porFechas ? desde : null,
      endsOn: porFechas ? hasta : null,
      price: dineroDe(precio)!,
      label: nombre.trim() || null,
    });
    if (r.ok) {
      cerrar();
      toast({ title: 'Precio por fecha agregado' });
    } else {
      // Sin respuesta pudo quedar guardado: la lista lo dirá al volver a leer.
      setError(textoDeFallo(r));
    }
    await onCambio?.();
    enCurso.current = false;
    setGuardando(null);
  };

  const quitar = async (id: string) => {
    if (enCurso.current) return;
    enCurso.current = true;
    setGuardando(id);
    setError('');
    const r = await quitarPrecioPorFecha(id);
    if (r.ok) toast({ title: 'Precio por fecha quitado' });
    else setError(r.sinRespuesta ? 'No llegó la respuesta. Pudo quedar quitado: revisa la lista antes de repetirlo.' : r.error);
    await onCambio?.();
    enCurso.current = false;
    setGuardando(null);
  };

  const marcado = (campo: Campo) =>
    (falta?.campo === campo ? { 'aria-invalid': true, 'aria-describedby': `hp-falta-${campo}` } : {});
  const aviso = (campo: Campo) =>
    falta?.campo === campo && <p id={`hp-falta-${campo}`} role="alert" className={CLASE_ERROR}>{falta.texto}</p>;

  return (
    <div className="space-y-2">
      {reglas.length === 0 ? (
        <p className="text-sm text-muted-foreground">Sin precios por fecha: todos los días vale lo mismo.</p>
      ) : (
        <ul className="divide-y">
          {reglasEnOrden(reglas, hoy).map((r) => {
            const texto = textoDeRegla(r, formatCurrency, hoy);
            const pasada = reglaPasada(r, hoy);
            return (
              <li key={r.id} className="flex items-center justify-between gap-2 py-1">
                <span className={cn('min-w-0 break-words text-sm', pasada && 'text-muted-foreground')}>
                  {texto}{pasada && ' · ya pasó'}
                </span>
                {onCambio && (
                  <Button type="button" variant="ghost" size="sm" disabled={!!guardando} onClick={() => void quitar(r.id)} aria-label={`Quitar ${texto}`}>
                    {guardando === r.id ? 'Quitando…' : 'Quitar'}
                  </Button>
                )}
              </li>
            );
          })}
        </ul>
      )}

      {onCambio && (agregando ? (
        <fieldset disabled={!!guardando} className="min-w-0 space-y-3 rounded-md border p-3">
          <legend className="sr-only">Precio por fecha nuevo</legend>
          <div role="radiogroup" aria-label="Cuándo vale" className="flex flex-wrap gap-x-4 gap-y-2 text-sm">
            {([[false, 'Días de la semana'], [true, 'Entre fechas']] as const).map(([valor, texto]) => (
              <label key={texto} className="flex items-center gap-2">
                <input type="radio" name="hp-clase" className="h-4 w-4 accent-primary" checked={porFechas === valor} onChange={() => { setPorFechas(valor); limpiar(); }} />
                {texto}
              </label>
            ))}
          </div>

          {porFechas ? (
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="hp-desde">Desde</Label>
                <Input
                  id="hp-desde" type="date" value={desde} {...marcado('desde')}
                  // Correr el comienzo más allá del final arrastra el final.
                  onChange={(e) => { setDesde(e.target.value); if (e.target.value && (!hasta || hasta < e.target.value)) setHasta(e.target.value); limpiar(); }}
                />
                {aviso('desde')}
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="hp-hasta">Hasta (incluido)</Label>
                <Input
                  id="hp-hasta" type="date" min={desde || undefined} value={hasta} {...marcado('hasta')}
                  onChange={(e) => { setHasta(e.target.value); limpiar(); }}
                />
                {aviso('hasta')}
              </div>
            </div>
          ) : (
            <div className="space-y-1.5">
              <div id="hp-dias" tabIndex={-1} role="group" aria-label="Días" {...marcado('dias')} className="grid grid-cols-2 gap-2 text-sm sm:grid-cols-4">
                {DIAS.map(([d, texto]) => (
                  <label key={d} className="flex items-center gap-2">
                    <input
                      type="checkbox" className="h-4 w-4 accent-primary" checked={dias.includes(d)}
                      onChange={(e) => { setDias((antes) => (e.target.checked ? [...antes, d] : antes.filter((x) => x !== d))); limpiar(); }}
                    />
                    {texto}
                  </label>
                ))}
              </div>
              {aviso('dias')}
            </div>
          )}

          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="hp-precio">Precio (RD$)</Label>
              <Input id="hp-precio" inputMode="decimal" autoComplete="off" maxLength={13} value={precio} {...marcado('precio')} onChange={(e) => { setPrecio(soloDinero(e.target.value)); limpiar(); }} />
              {aviso('precio')}
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="hp-nombre">Nombre (opcional)</Label>
              <Input id="hp-nombre" autoComplete="off" placeholder="Ej.: Navidad" value={nombre} onChange={(e) => setNombre(e.target.value)} />
            </div>
          </div>
          <div className="flex flex-wrap justify-end gap-2">
            <Button type="button" variant="ghost" size="sm" onClick={cerrar}>No agregar</Button>
            <Button id="hp-agregar" type="button" size="sm" onClick={() => void agregar()}>{guardando === 'nuevo' ? 'Agregando…' : 'Agregar precio'}</Button>
          </div>
        </fieldset>
      ) : (
        <Button type="button" variant="outline" size="sm" disabled={!!guardando} onClick={() => setAgregando(true)}>
          <Plus className="mr-1 h-4 w-4" /> Agregar precio por fecha
        </Button>
      ))}
      {error && <p role="alert" className={CLASE_ERROR}>{error}</p>}
    </div>
  );
}
