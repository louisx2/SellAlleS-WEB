'use client';

import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Trash } from 'lucide-react';
import { useToast } from '@/hooks/use-toast';
import { supabase } from '@/lib/supabase/client';
import { marcarAgotado } from '@/lib/restaurante-api';
import { RecetaDialog } from '@/components/restaurante/receta-dialog';
import { fechaDeNegocio } from '@/lib/restaurante';
import type { PlatoDelMenu } from '@/hooks/use-restaurante';
import type { OptionGroup, RestaurantStation } from '@/lib/types';

const selectClass = 'flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm ring-offset-background focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50';

type Props = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  branchId: string;
  plato: PlatoDelMenu | null;
  stations: RestaurantStation[];
  canEdit: boolean;
  /** Puede marcar agotado (permiso restaurant edit). */
  canOperate: boolean;
  onChanged: () => void;
};

export function OpcionesDialog({ open, onOpenChange, branchId, plato, stations, canEdit, canOperate, onChanged }: Props) {
  const { toast } = useToast();
  const [busy, setBusy] = useState(false);
  const [nuevoGrupo, setNuevoGrupo] = useState('');
  const [conReceta, setConReceta] = useState<{ id: string; name: string } | null>(null);
  const [nuevaOpcion, setNuevaOpcion] = useState<Record<string, string>>({});
  const hoy = fechaDeNegocio(new Date());

  const fail = (title: string, description = '') => toast({ title, description, variant: 'destructive' });
  const done = (error: { message: string } | null | undefined, title = 'No se pudo guardar') => {
    if (error) { fail(title, error.message); return false; }
    onChanged();
    return true;
  };

  if (!plato) return null;
  const grupos = plato.groups;

  const addGrupo = async () => {
    const name = nuevoGrupo.trim();
    if (!name) { fail('Escribe el nombre del grupo'); return; }
    const pos = grupos.reduce((m, g) => Math.max(m, g.position), -1) + 1;
    setBusy(true);
    const { error } = await supabase.from('product_option_groups').insert({ product_id: plato.product.id, name, min_select: 0, max_select: 1, position: pos });
    setBusy(false);
    if (done(error)) setNuevoGrupo('');
  };

  const updGrupo = async (g: OptionGroup, cambio: { name?: string; min_select?: number; max_select?: number }): Promise<boolean> => {
    const min = cambio.min_select ?? g.minSelect;
    const max = cambio.max_select ?? g.maxSelect;
    if (cambio.name !== undefined && !cambio.name.trim()) { fail('El nombre no puede quedar vacío'); return false; }
    if (!(max >= 1) || !(min >= 0) || min > max) { fail('Revisa mínimo y máximo', 'El máximo es al menos 1 y el mínimo no pasa del máximo.'); return false; }
    setBusy(true);
    const { error } = await supabase.from('product_option_groups').update({ ...cambio, ...(cambio.name !== undefined ? { name: cambio.name.trim() } : {}) }).eq('id', g.id);
    setBusy(false);
    return done(error);
  };

  const delGrupo = async (g: OptionGroup) => {
    if (!window.confirm(`¿Borrar el grupo «${g.name}» y sus opciones?`)) return;
    const { error } = await supabase.from('product_option_groups').delete().eq('id', g.id);
    done(error, 'No se pudo borrar');
  };

  const moverGrupo = async (i: number, delta: number) => {
    const lista = grupos.map((g) => g.id);
    if (i + delta < 0 || i + delta >= lista.length) return;
    [lista[i], lista[i + delta]] = [lista[i + delta], lista[i]];
    setBusy(true);
    const res = await Promise.all(lista.map((id, n) => supabase.from('product_option_groups').update({ position: n }).eq('id', id)));
    setBusy(false);
    done(res.find((r) => r.error)?.error);
  };

  const addOpcion = async (g: OptionGroup) => {
    const name = (nuevaOpcion[g.id] ?? '').trim();
    if (!name) { fail('Escribe el nombre de la opción'); return; }
    const pos = g.options.reduce((m, o) => Math.max(m, o.position), -1) + 1;
    setBusy(true);
    const { error } = await supabase.from('product_options').insert({ group_id: g.id, name, price_delta: 0, position: pos });
    setBusy(false);
    if (done(error)) setNuevaOpcion((p) => ({ ...p, [g.id]: '' }));
  };

  const updOpcion = async (id: string, cambio: Record<string, unknown>): Promise<boolean> => {
    setBusy(true);
    const { error } = await supabase.from('product_options').update(cambio).eq('id', id);
    setBusy(false);
    return done(error);
  };

  const delOpcion = async (id: string, name: string) => {
    if (!window.confirm(`¿Borrar la opción «${name}»?`)) return;
    const { error } = await supabase.from('product_options').delete().eq('id', id);
    done(error, 'No se pudo borrar');
  };

  const moverOpcion = async (g: OptionGroup, i: number, delta: number) => {
    const lista = g.options.map((o) => o.id);
    if (i + delta < 0 || i + delta >= lista.length) return;
    [lista[i], lista[i + delta]] = [lista[i + delta], lista[i]];
    setBusy(true);
    const res = await Promise.all(lista.map((id, n) => supabase.from('product_options').update({ position: n }).eq('id', id)));
    setBusy(false);
    done(res.find((r) => r.error)?.error);
  };

  const agotar = async (optionId: string, agotado: boolean) => {
    setBusy(true);
    const r = await marcarAgotado(branchId, plato.product.id, optionId, agotado);
    setBusy(false);
    if (!r.ok) { fail('No se pudo marcar', r.error); return; }
    onChanged();
  };

  return (
    <>
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] max-w-2xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Opciones de {plato.product.name}</DialogTitle>
          <DialogDescription>Grupos como «Arroz» o «Término»: cuántas opciones se eligen y cuánto suma cada una al precio.</DialogDescription>
        </DialogHeader>

        {grupos.length === 0 && <p className="text-sm text-muted-foreground">Este plato no tiene opciones.</p>}
        {grupos.map((g, gi) => (
          <div key={g.id} className="space-y-3 rounded-md border p-3">
            <div className="flex flex-wrap items-end gap-2">
              <div className="min-w-[160px] flex-1">
                <label className="text-xs text-muted-foreground">Grupo</label>
                <Input key={`${g.id}-${g.name}`} defaultValue={g.name} disabled={!canEdit} className="font-medium" onBlur={async (e) => { const el = e.target; if (el.value.trim() !== g.name && !(await updGrupo(g, { name: el.value }))) el.value = g.name; }} />
              </div>
              <div className="w-20">
                <label className="text-xs text-muted-foreground">Mínimo</label>
                <Input key={`${g.id}-min-${g.minSelect}`} type="number" min={0} defaultValue={g.minSelect} disabled={!canEdit} onBlur={async (e) => { const el = e.target; if (Number(el.value) !== g.minSelect && !(await updGrupo(g, { min_select: Math.trunc(Number(el.value)) }))) el.value = String(g.minSelect); }} />
              </div>
              <div className="w-20">
                <label className="text-xs text-muted-foreground">Máximo</label>
                <Input key={`${g.id}-max-${g.maxSelect}`} type="number" min={1} defaultValue={g.maxSelect} disabled={!canEdit} onBlur={async (e) => { const el = e.target; if (Number(el.value) !== g.maxSelect && !(await updGrupo(g, { max_select: Math.trunc(Number(el.value)) }))) el.value = String(g.maxSelect); }} />
              </div>
              {canEdit && (
                <>
                  <Button variant="outline" size="sm" disabled={busy || gi === 0} onClick={() => moverGrupo(gi, -1)} aria-label="Subir grupo">↑</Button>
                  <Button variant="outline" size="sm" disabled={busy || gi === grupos.length - 1} onClick={() => moverGrupo(gi, 1)} aria-label="Bajar grupo">↓</Button>
                  <Button variant="ghost" size="icon" className="text-destructive" aria-label={`Borrar ${g.name}`} onClick={() => delGrupo(g)}><Trash className="h-4 w-4" /></Button>
                </>
              )}
            </div>

            <div className="space-y-2">
              {g.options.length === 0 && <p className="text-xs text-muted-foreground">Sin opciones todavía.</p>}
              {g.options.map((o, oi) => {
                const agotada = o.soldOutOn === hoy;
                return (
                  <div key={o.id} className="flex flex-wrap items-center gap-2 rounded border p-2">
                    <Input key={`${o.id}-${o.name}`} defaultValue={o.name} disabled={!canEdit} aria-label="Nombre de la opción" className={`min-w-[140px] flex-1 ${agotada ? 'line-through' : ''}`} onBlur={async (e) => { const el = e.target; const n = el.value.trim(); if (!n) { fail('El nombre no puede quedar vacío'); el.value = o.name; } else if (n !== o.name && !(await updOpcion(o.id, { name: n }))) el.value = o.name; }} />
                    <Input key={`${o.id}-p-${o.priceDelta}`} type="number" min={0} step="0.01" defaultValue={o.priceDelta} disabled={!canEdit} aria-label="Suma al precio" className="w-24" onBlur={async (e) => { const el = e.target; const v = Number(el.value); if (!(v >= 0) || el.value.trim() === '') { fail('La suma no puede ser negativa'); el.value = String(o.priceDelta); } else if (v !== o.priceDelta && !(await updOpcion(o.id, { price_delta: v }))) el.value = String(o.priceDelta); }} />
                    <select aria-label="Estación" className={`${selectClass} w-36`} disabled={!canEdit} value={o.stationId ?? ''} onChange={(e) => updOpcion(o.id, { station_id: e.target.value || null })}>
                      <option value="">Estación del plato</option>
                      {stations.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                    </select>
                    <label className="flex items-center gap-1 text-xs">
                      <Switch checked={o.isAvailable} disabled={!canEdit} onCheckedChange={(v) => updOpcion(o.id, { is_available: v })} aria-label={`${o.name} hay`} /> Hay
                    </label>
                    {canOperate && (
                      <Button variant={agotada ? 'secondary' : 'outline'} size="sm" disabled={busy} onClick={() => agotar(o.id, !agotada)}>
                        {agotada ? 'Volver a poner' : 'Agotado hoy'}
                      </Button>
                    )}
                    {canEdit && (
                      <>
                        <Button variant="outline" size="sm" onClick={() => setConReceta({ id: o.id, name: o.name })}>Receta</Button>
                        <Button variant="outline" size="sm" disabled={busy || oi === 0} onClick={() => moverOpcion(g, oi, -1)} aria-label="Subir">↑</Button>
                        <Button variant="outline" size="sm" disabled={busy || oi === g.options.length - 1} onClick={() => moverOpcion(g, oi, 1)} aria-label="Bajar">↓</Button>
                        <Button variant="ghost" size="icon" className="text-destructive" aria-label={`Borrar ${o.name}`} onClick={() => delOpcion(o.id, o.name)}><Trash className="h-4 w-4" /></Button>
                      </>
                    )}
                  </div>
                );
              })}
              {canEdit && (
                <div className="flex gap-2">
                  <Input placeholder="Nueva opción (Moro, Término medio…)" value={nuevaOpcion[g.id] ?? ''} onChange={(e) => setNuevaOpcion((p) => ({ ...p, [g.id]: e.target.value }))} onKeyDown={(e) => e.key === 'Enter' && addOpcion(g)} />
                  <Button variant="outline" disabled={busy} onClick={() => addOpcion(g)}>Agregar</Button>
                </div>
              )}
            </div>
          </div>
        ))}

        {canEdit && (
          <div className="flex gap-2">
            <Input placeholder="Nuevo grupo (Arroz, Término…)" value={nuevoGrupo} onChange={(e) => setNuevoGrupo(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && addGrupo()} />
            <Button disabled={busy} onClick={addGrupo}>Agregar grupo</Button>
          </div>
        )}
      </DialogContent>
    </Dialog>
    <RecetaDialog
      open={!!conReceta}
      onOpenChange={(o) => !o && setConReceta(null)}
      branchId={branchId}
      destino={conReceta ? { optionId: conReceta.id } : null}
      titulo={conReceta?.name ?? ''}
      platoId={plato.product.id}
      onSaved={onChanged}
    />
    </>
  );
}
