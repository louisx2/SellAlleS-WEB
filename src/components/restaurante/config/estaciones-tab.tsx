'use client';

import { useEffect, useState } from 'react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { Trash } from 'lucide-react';
import { useToast } from '@/hooks/use-toast';
import { supabase } from '@/lib/supabase/client';
import type { useRestauranteConfig } from '@/hooks/use-restaurante';

type Config = ReturnType<typeof useRestauranteConfig>;
type Categoria = { id: string; name: string };
type Enlace = { stationId: string; categoryId: string };

export function EstacionesTab({ branchId, config, canEdit }: { branchId: string; config: Config; canEdit: boolean }) {
  const { toast } = useToast();
  const [categorias, setCategorias] = useState<Categoria[]>([]);
  const [enlaces, setEnlaces] = useState<Enlace[]>([]);
  const [nueva, setNueva] = useState('');
  const [busy, setBusy] = useState(false);

  const fail = (title: string, description = '') => toast({ title, description, variant: 'destructive' });

  const cargar = async () => {
    // Categorías de ESTA sucursal (la RLS exige que la categoría sea de la sucursal de la
    // estación), pero solo las que tienen algún plato en el Menú de hoy: una sucursal que
    // también vende otras cosas (o la demo, que es una tienda) no debe ver «Motores» aquí.
    // Las que ya van a una estación se muestran igual, para poder quitarlas.
    const [c, l, m] = await Promise.all([
      supabase.from('product_categories').select('id, name').eq('branch_id', branchId).order('name'),
      supabase.from('restaurant_station_categories').select('station_id, category_id').eq('branch_id', branchId),
      supabase.from('restaurant_menu_items').select('products(category_id)').eq('branch_id', branchId),
    ]);
    const err = c.error ?? l.error ?? m.error;
    if (err) fail('No se pudieron cargar las categorías', err.message);
    const enlacesLeidos: Enlace[] = (l.data ?? []).map((r: any) => ({ stationId: r.station_id, categoryId: r.category_id }));
    const delMenu = new Set<string>((m.data ?? []).map((r: any) => r.products?.category_id).filter(Boolean));
    for (const e of enlacesLeidos) delMenu.add(e.categoryId);
    setCategorias((c.data ?? []).filter((r: any) => delMenu.has(r.id)).map((r: any) => ({ id: r.id, name: r.name })));
    setEnlaces(enlacesLeidos);
  };
  useEffect(() => { void cargar(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [branchId]);

  const add = async () => {
    const name = nueva.trim();
    if (!name) { fail('Escribe el nombre de la estación'); return; }
    const pos = config.stations.reduce((m, s) => Math.max(m, s.position), -1) + 1;
    setBusy(true);
    const { error } = await supabase.from('restaurant_stations').insert({ branch_id: branchId, name, position: pos });
    setBusy(false);
    if (error) { fail('No se pudo guardar', error.message); return; }
    setNueva('');
    config.reload();
  };

  const rename = async (id: string, name: string, actual: string) => {
    const n = name.trim();
    if (!n) { fail('El nombre no puede quedar vacío'); config.reload(); return; }
    if (n === actual) return;
    const { error } = await supabase.from('restaurant_stations').update({ name: n }).eq('id', id);
    if (error) fail('No se pudo guardar', error.message);
    config.reload();
  };

  const toggle = async (id: string, isActive: boolean) => {
    const { error } = await supabase.from('restaurant_stations').update({ is_active: isActive }).eq('id', id);
    if (error) fail('No se pudo guardar', error.message);
    config.reload();
  };

  // Orden: se reescribe la posición de todas con su índice (así quedan distintas).
  const mover = async (index: number, delta: number) => {
    const lista = config.stations.map((s) => s.id);
    if (index + delta < 0 || index + delta >= lista.length) return;
    [lista[index], lista[index + delta]] = [lista[index + delta], lista[index]];
    setBusy(true);
    const res = await Promise.all(lista.map((id, i) => supabase.from('restaurant_stations').update({ position: i }).eq('id', id)));
    setBusy(false);
    const err = res.find((r) => r.error)?.error;
    if (err) fail('No se pudo guardar', err.message);
    config.reload();
  };

  const del = async (id: string, name: string) => {
    if (!window.confirm(`¿Borrar la estación «${name}»?`)) return;
    const { error } = await supabase.from('restaurant_stations').delete().eq('id', id);
    if (error) { fail('No se pudo borrar', error.message); return; }
    config.reload();
    void cargar();
  };

  const marcar = async (stationId: string, categoryId: string, on: boolean) => {
    setBusy(true);
    const { error } = on
      ? await supabase.from('restaurant_station_categories').insert({ branch_id: branchId, station_id: stationId, category_id: categoryId })
      : await supabase.from('restaurant_station_categories').delete().eq('station_id', stationId).eq('category_id', categoryId);
    setBusy(false);
    if (error) fail('No se pudo guardar', error.message);
    void cargar();
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle>Estaciones de cocina</CardTitle>
        <CardDescription>
          Cocina, Parrilla, Bar… Aquí salen las categorías de los platos del Menú de hoy; cada una va a
          una sola estación. Los platos sin categoría, o cuya categoría no está en ninguna estación, van a
          la primera estación activa de la lista.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {config.stations.length === 0 && <p className="text-sm text-muted-foreground">Aún no hay estaciones.</p>}
        {config.stations.map((s, i) => (
          <div key={s.id} className="space-y-3 rounded-md border p-3">
            <div className="flex flex-wrap items-center gap-2">
              <Input
                key={`${s.id}-${s.name}`} defaultValue={s.name} disabled={!canEdit} className="max-w-[240px] font-medium"
                aria-label="Nombre de la estación" onBlur={(e) => rename(s.id, e.target.value, s.name)}
              />
              {canEdit && (
                <>
                  <Switch checked={s.isActive} onCheckedChange={(v) => toggle(s.id, v)} aria-label={`${s.name} activa`} />
                  <Button variant="outline" size="sm" disabled={busy || i === 0} onClick={() => mover(i, -1)} aria-label="Subir">↑</Button>
                  <Button variant="outline" size="sm" disabled={busy || i === config.stations.length - 1} onClick={() => mover(i, 1)} aria-label="Bajar">↓</Button>
                  <Button variant="ghost" size="icon" aria-label={`Borrar ${s.name}`} className="text-destructive" onClick={() => del(s.id, s.name)}>
                    <Trash className="h-4 w-4" />
                  </Button>
                </>
              )}
            </div>
            <div className="flex flex-wrap gap-x-4 gap-y-2">
              {categorias.length === 0 && (
                <span className="text-sm text-muted-foreground">
                  Ningún plato del Menú de hoy tiene categoría. Ponle categoría a tus platos en Inventario y salen aquí.
                </span>
              )}
              {categorias.map((c) => {
                const aqui = enlaces.some((e) => e.stationId === s.id && e.categoryId === c.id);
                const enOtra = enlaces.find((e) => e.categoryId === c.id && e.stationId !== s.id);
                const otraNombre = enOtra ? config.stations.find((x) => x.id === enOtra.stationId)?.name : undefined;
                return (
                  <label key={c.id} className="flex items-center gap-2 text-sm" title={otraNombre ? `Ya va a ${otraNombre}` : undefined}>
                    <input
                      type="checkbox" className="h-4 w-4" checked={aqui} disabled={!canEdit || busy || !!enOtra}
                      onChange={(e) => marcar(s.id, c.id, e.target.checked)}
                    />
                    <span className={enOtra ? 'text-muted-foreground' : ''}>{c.name}{otraNombre ? ` (en ${otraNombre})` : ''}</span>
                  </label>
                );
              })}
            </div>
          </div>
        ))}
        {canEdit && (
          <div className="flex items-center gap-2">
            <Input placeholder="Nueva estación" className="max-w-[240px]" value={nueva} onChange={(e) => setNueva(e.target.value)} />
            <Button disabled={busy} onClick={add}>Agregar estación</Button>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
