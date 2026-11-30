'use client';

import { useEffect, useId, useMemo, useState } from 'react';
import Link from 'next/link';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Plus, StickyNote } from 'lucide-react';
import { cn } from '@/lib/utils';
import { supabase } from '@/lib/supabase/client';
import { rowToCustomerSubject } from '@/lib/supabase/mappers';
import { fichaFields } from '@/lib/taller';
import type { CustomerSubject, EquipmentType } from '@/lib/types';

/** Clases de `Input` para un `<select>` nativo (en Servicios no se usa el Select de Radix). */
export const SELECT_CLASS =
  'flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm ring-offset-background focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring';

export type FichaNueva = {
  mode: 'new';
  equipmentTypeId: string;
  brand: string;
  model: string;
  serial: string;
  details: Record<string, string>;
  notes: string;
};

/** Qué se atiende: sin ficha (el servicio es a la persona o al lugar), una ficha
 *  guardada del cliente o una ficha nueva. Una ficha guardada puede traer cambios
 *  para esta orden (la guardada no cambia). `lugar` solo distingue los dos botones
 *  sin ficha: en la orden no se guarda (lo que cuenta es «A domicilio»). */
export type FichaValue =
  | { mode: 'none'; lugar?: boolean }
  | { mode: 'saved'; subject: CustomerSubject }
  | FichaNueva;

export const fichaNueva = (equipmentTypeId = ''): FichaNueva =>
  ({ mode: 'new', equipmentTypeId, brand: '', model: '', serial: '', details: {}, notes: '' });

export const tipoIdDeFicha = (v: FichaValue): string | undefined =>
  v.mode === 'saved' ? v.subject.equipmentTypeId : v.mode === 'new' ? v.equipmentTypeId || undefined : undefined;

type Campos = Pick<CustomerSubject, 'brand' | 'model' | 'serial' | 'details'>;

/** Valor del <select> de tipo que abre «Agregar otro tipo». */
const OTRO_TIPO = '__otro';

const camposDe = (v: FichaValue): Campos | null => (v.mode === 'saved' ? v.subject : v.mode === 'new' ? v : null);

const detallesLimpios = (d: Record<string, string>) =>
  Object.fromEntries(
    Object.entries(d).map(([k, x]) => [k, String(x ?? '').trim()] as const).filter(([, x]) => x !== ''),
  );

/** Una ficha nueva sin ningún dato: no vale la pena guardarla en el cliente. */
export function fichaVacia(v: FichaNueva): boolean {
  return ![v.brand, v.model, v.serial, v.notes].some((x) => x.trim() !== '')
    && Object.keys(detallesLimpios(v.details)).length === 0;
}

/** La copia de la ficha que guarda la orden (`equipment_*`): cambiar la ficha
 *  después no cambia órdenes viejas. */
export function copiaDeFicha(v: FichaValue) {
  const c = camposDe(v);
  return {
    equipment_type_id: tipoIdDeFicha(v) ?? null,
    equipment_brand: c?.brand?.trim() || null,
    equipment_model: c?.model?.trim() || null,
    equipment_serial: c?.serial?.trim() || null,
    equipment_details: c ? detallesLimpios(c.details) : {},
  };
}

/** «Max · Poodle», «Honda · CG 150 · K123456»; sin datos, el nombre del tipo. */
export function etiquetaDeFicha(s: Campos, tipo?: Pick<EquipmentType, 'name'>): string {
  return [s.brand, s.model, s.serial].map((x) => x?.trim()).filter(Boolean).join(' · ') || tipo?.name || 'Ficha sin datos';
}

/** Una opción de «Qué se atiende» como botón redondo; el radio queda oculto pero
 *  sigue ahí, para el teclado y el lector de pantalla. */
function Opcion({ name, checked, onSelect, children, notas, ayudaRaton, soloIcono }: {
  name: string; checked: boolean; onSelect: () => void; children: React.ReactNode;
  /** La ficha guardada tiene notas. */
  notas?: boolean;
  /** Texto al pasar el ratón (para el botón que es solo un ícono). */
  ayudaRaton?: string;
  soloIcono?: boolean;
}) {
  return (
    <label title={ayudaRaton} className={cn(
      'inline-flex max-w-full cursor-pointer items-center gap-1.5 rounded-full border py-1.5 text-sm transition-colors',
      soloIcono ? 'px-2.5' : 'px-3',
      // Anillo solo con el teclado (no tras un clic), sobre el color del fondo.
      'ring-offset-background has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring has-[:focus-visible]:ring-offset-2',
      checked ? 'border-primary bg-primary text-primary-foreground' : 'hover:bg-muted',
    )}>
      <input type="radio" name={name} checked={checked} onChange={onSelect} className="sr-only" />
      <span className="inline-flex min-w-0 items-center break-words font-medium">{children}</span>
      {notas && (
        <>
          <StickyNote className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span className="sr-only">(tiene notas)</span>
        </>
      )}
    </label>
  );
}

/** Elige qué se atiende. Con cliente salen sus fichas activas (de los tipos que se
 *  ofrecen); sin cliente, solo «nada» o una ficha nueva que queda solo en la orden.
 *  Guardar la ficha nueva en el cliente lo hace quien crea la orden. */
export function FichaPicker({ customerId, types, value, onChange, allowNone = true, onTipoCreado }: {
  customerId?: string;
  /** Tipos de ficha que se ofrecen (activos). */
  types: EquipmentType[];
  value: FichaValue;
  onChange: (v: FichaValue) => void;
  /** En una garantía hace falta la ficha. */
  allowNone?: boolean;
  /** Quien puede configurar Servicios agrega un tipo de ficha que falta sin salir
   *  de la orden. Recarga los tipos; sin esto no sale «Agregar otro tipo». */
  onTipoCreado?: () => Promise<void>;
}) {
  const name = useId();
  const [saved, setSaved] = useState<CustomerSubject[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Tipo de ficha nuevo, escrito aquí mismo.
  const [otroTipo, setOtroTipo] = useState<{ nombre: string; seQueda: boolean; reparacion: boolean } | null>(null);
  const [guardandoTipo, setGuardandoTipo] = useState(false);
  const [errorTipo, setErrorTipo] = useState<string | null>(null);

  useEffect(() => {
    setSaved([]);
    setError(null);
    if (!customerId) { setLoading(false); return; }
    let vivo = true;
    setLoading(true);
    supabase.from('customer_subjects').select('*')
      .eq('customer_id', customerId).eq('is_active', true).order('created_at')
      .then(({ data, error: e }) => {
        if (!vivo) return;
        setLoading(false);
        if (e) { setError(e.message); return; }
        setSaved((data ?? []).map(rowToCustomerSubject));
      });
    return () => { vivo = false; };
  }, [customerId]);

  const typeById = useMemo(() => new Map(types.map((t) => [t.id, t])), [types]);

  // La elegida sale aunque no esté en la lista (recién guardada, o la de una garantía).
  const fichas = useMemo(() => {
    const list = saved.filter((s) => !!s.equipmentTypeId && typeById.has(s.equipmentTypeId));
    if (value.mode === 'saved' && !list.some((s) => s.id === value.subject.id)) list.push(value.subject);
    return list;
  }, [saved, typeById, value]);

  const tipo = typeById.get(tipoIdDeFicha(value) ?? '');
  const campos = camposDe(value);

  const setCampo = (k: 'brand' | 'model' | 'serial', x: string) => {
    if (value.mode === 'saved') onChange({ mode: 'saved', subject: { ...value.subject, [k]: x } });
    else if (value.mode === 'new') onChange({ ...value, [k]: x });
  };
  const setDetalle = (k: string, x: string) => {
    if (value.mode === 'saved') onChange({ mode: 'saved', subject: { ...value.subject, details: { ...value.subject.details, [k]: x } } });
    else if (value.mode === 'new') onChange({ ...value, details: { ...value.details, [k]: x } });
  };

  const guardarTipo = async () => {
    if (!otroTipo || value.mode !== 'new' || !onTipoCreado) return;
    const nombre = otroTipo.nombre.trim();
    if (!nombre) { setErrorTipo('Escribe el nombre del tipo.'); return; }
    if (types.some((t) => t.name.trim().toLowerCase() === nombre.toLowerCase())) {
      setErrorTipo(`«${nombre}» ya existe: elígelo en la lista.`);
      return;
    }
    setGuardandoTipo(true);
    setErrorTipo(null);
    const { data, error: e } = await supabase.from('service_equipment_types')
      .insert({ name: nombre, stays_in_shop: otroTipo.seQueda, is_repair: otroTipo.reparacion, position: types.length })
      .select('id').single();
    if (e || !data) {
      setGuardandoTipo(false);
      setErrorTipo(e?.message ?? 'No se pudo guardar el tipo.');
      return;
    }
    // Primero que el tipo llegue a la lista; si no, la orden lo daría por inválido.
    await onTipoCreado();
    setGuardandoTipo(false);
    setOtroTipo(null);
    onChange({ ...value, equipmentTypeId: data.id, details: {} });
  };

  if (types.length === 0 && value.mode !== 'saved') {
    return (
      <p className="text-sm text-muted-foreground">
        No hay tipos de ficha.{' '}
        <Link href="/service-types" className="underline">Configúralos</Link> si atiendes algo que el cliente
        trae o deja (una mascota, un vehículo).
      </p>
    );
  }

  const conFicha = value.mode === 'saved' || value.mode === 'new';
  const nueva = () => fichaNueva(types.length === 1 ? types[0].id : '');
  // «Usar ficha»: la más reciente del cliente (se cambia en la fila de abajo) o,
  // si no tiene, una nueva.
  const usarFicha = () => {
    if (conFicha) return;
    const reciente = fichas[fichas.length - 1];
    onChange(reciente ? { mode: 'saved', subject: reciente } : nueva());
  };

  // La ayuda de la opción elegida, en una sola línea debajo de su fila.
  const ayuda = value.mode === 'none'
    ? (!allowNone ? undefined
      : value.lugar ? 'El servicio se hace en un lugar: se marca «A domicilio» para anotar la dirección.'
      : 'El servicio se le hace a la persona: no trae nada que dejar ni registrar.')
    : value.mode === 'saved' ? typeById.get(value.subject.equipmentTypeId ?? '')?.name
    : customerId
      ? (fichas.length === 0
        ? 'El cliente no tiene fichas guardadas: llena esta y queda guardada para la próxima vez.'
        : 'Ficha nueva: queda guardada en el cliente para la próxima vez.')
      : 'Ficha nueva: sin cliente, queda solo en esta orden.';

  return (
    <div className="space-y-3">
      {allowNone && (
        <div className="space-y-1.5">
          <div role="radiogroup" aria-label="Qué se atiende" className="flex flex-wrap gap-2">
            <Opcion name={name} checked={value.mode === 'none' && !value.lugar} onSelect={() => onChange({ mode: 'none' })}>
              A la persona
            </Opcion>
            <Opcion name={name} checked={value.mode === 'none' && !!value.lugar} onSelect={() => onChange({ mode: 'none', lugar: true })}>
              Al lugar
            </Opcion>
            <Opcion name={name} checked={conFicha} onSelect={usarFicha}>
              Usar ficha{fichas.length > 0 && !conFicha ? ` (${fichas.length})` : ''}
            </Opcion>
          </div>
          {!conFicha && ayuda && <p className="text-xs text-muted-foreground">{ayuda}</p>}
        </div>
      )}

      {/* Las fichas del cliente y el + para una nueva (en garantía, siempre). */}
      {(conFicha || !allowNone) && (
        <div className="space-y-1.5">
          <div role="radiogroup" aria-label="Ficha" className="flex flex-wrap gap-2">
            {fichas.map((s) => (
              <Opcion
                key={s.id} name={`${name}-ficha`}
                checked={value.mode === 'saved' && value.subject.id === s.id}
                onSelect={() => onChange({ mode: 'saved', subject: s })}
                notas={!!s.notes?.trim()}
              >
                {etiquetaDeFicha(s, typeById.get(s.equipmentTypeId ?? ''))}
              </Opcion>
            ))}
            {types.length > 0 && (fichas.length > 0 || !allowNone) && (
              <Opcion
                name={`${name}-ficha`} checked={value.mode === 'new'}
                onSelect={() => { if (value.mode !== 'new') onChange(nueva()); }}
              >
                <Plus className="mr-1 h-4 w-4" aria-hidden="true" />
                Nueva ficha
              </Opcion>
            )}
          </div>
          {conFicha && ayuda && <p className="text-xs text-muted-foreground">{ayuda}</p>}
          {loading && <p className="text-sm text-muted-foreground">Buscando las fichas del cliente…</p>}
          {error && <p className="text-sm text-destructive">No se pudieron leer las fichas del cliente: {error}</p>}
        </div>
      )}

      {value.mode === 'saved' && value.subject.notes && (
        <div className="flex items-start gap-2 rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-100">
          <StickyNote className="mt-0.5 h-4 w-4 shrink-0" />
          <p className="whitespace-pre-line">{value.subject.notes}</p>
        </div>
      )}

      {value.mode === 'new' && (types.length > 1 || !!onTipoCreado) && (
        <div className="space-y-1.5">
          <Label htmlFor={`${name}-tipo`}>Tipo de ficha</Label>
          <select
            id={`${name}-tipo`} className={SELECT_CLASS} value={otroTipo ? OTRO_TIPO : value.equipmentTypeId}
            onChange={(e) => {
              if (e.target.value === OTRO_TIPO) {
                setErrorTipo(null);
                setOtroTipo({ nombre: '', seQueda: true, reparacion: !allowNone });
                return;
              }
              setOtroTipo(null);
              onChange({ ...value, equipmentTypeId: e.target.value, details: {} });
            }}
          >
            <option value="">Elige el tipo</option>
            {types.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
            {onTipoCreado && <option value={OTRO_TIPO}>+ Agregar otro tipo…</option>}
          </select>
          {otroTipo && (
            <div className="space-y-2 rounded-md border p-3">
              <Label htmlFor={`${name}-otro`}>Nombre del tipo nuevo</Label>
              <Input
                id={`${name}-otro`} autoFocus value={otroTipo.nombre} placeholder="Laptop, Moto, Perro…"
                onChange={(e) => setOtroTipo({ ...otroTipo, nombre: e.target.value })}
                onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); guardarTipo(); } }}
              />
              <label className="flex items-center gap-2 text-sm">
                <input type="checkbox" checked={otroTipo.seQueda} onChange={(e) => setOtroTipo({ ...otroTipo, seQueda: e.target.checked })} />
                Se deja en el negocio (lleva recibo de recepción)
              </label>
              <label className="flex items-center gap-2 text-sm">
                <input type="checkbox" checked={otroTipo.reparacion} onChange={(e) => setOtroTipo({ ...otroTipo, reparacion: e.target.checked })} />
                Es de reparación (pide la falla, presupuesto y garantía)
              </label>
              <p className="text-xs text-muted-foreground">Sus campos y chequeos se ajustan después en Configuración de Servicios.</p>
              {errorTipo && <p className="text-sm text-destructive">{errorTipo}</p>}
              <div className="flex gap-2">
                <Button type="button" size="sm" onClick={guardarTipo} disabled={guardandoTipo}>
                  {guardandoTipo ? 'Guardando…' : 'Agregar tipo'}
                </Button>
                <Button type="button" size="sm" variant="ghost" onClick={() => setOtroTipo(null)} disabled={guardandoTipo}>Cancelar</Button>
              </div>
            </div>
          )}
        </div>
      )}

      {campos && tipo && (fichaFields(tipo).length > 0 || tipo.extraFields.length > 0) && (
        <div className="grid gap-3 sm:grid-cols-2">
          {fichaFields(tipo).map((f) => (
            <div key={f.key} className="space-y-1.5">
              <Label htmlFor={`${name}-${f.key}`}>{f.label}</Label>
              <Input id={`${name}-${f.key}`} value={campos[f.key] ?? ''} onChange={(e) => setCampo(f.key, e.target.value)} />
            </div>
          ))}
          {tipo.extraFields.map((f) => (
            <div key={f.key} className="space-y-1.5">
              <Label htmlFor={`${name}-x-${f.key}`}>{f.label}</Label>
              <Input
                id={`${name}-x-${f.key}`}
                inputMode={f.type === 'number' ? 'decimal' : undefined}
                value={campos.details[f.key] ?? ''}
                onChange={(e) => setDetalle(f.key, e.target.value)}
              />
            </div>
          ))}
        </div>
      )}
      {value.mode === 'saved' && tipo && (
        <p className="text-xs text-muted-foreground">Lo que cambies aquí queda en esta orden; la ficha guardada no cambia.</p>
      )}

      {value.mode === 'new' && customerId && (
        <div className="space-y-1.5">
          <Label htmlFor={`${name}-notas`}>Notas de la ficha (opcional)</Label>
          <Input
            id={`${name}-notas`} value={value.notes} onChange={(e) => onChange({ ...value, notes: e.target.value })}
            placeholder="Algo que haya que tener en cuenta cada vez que se atienda"
          />
          <p className="text-xs text-muted-foreground">Quedan guardadas con la ficha y salen en cada orden nueva de esta ficha.</p>
        </div>
      )}
    </div>
  );
}
