'use client';

import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { PageHeader } from '@/components/page-header';
import { Card, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { Skeleton } from '@/components/ui/skeleton';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Trash } from 'lucide-react';
import { useAuth } from '@/context/auth-provider';
import { useProducts } from '@/context/product-provider';
import { usePermission } from '@/hooks/use-permission';
import { useToast } from '@/hooks/use-toast';
import { useFaltantes, useMenuDeHoy, useRestauranteConfig, type PlatoDelMenu } from '@/hooks/use-restaurante';
import { useRecetasDeSucursal } from '@/hooks/use-recetas';
import { supabase } from '@/lib/supabase/client';
import { marcarAgotado } from '@/lib/restaurante-api';
import { fechaDeNegocio } from '@/lib/restaurante';
import { formatCurrency } from '@/lib/utils';
import { useTarifasOcultasEnPos } from '@/components/hotel/use-tarifas-ocultas';
import { OpcionesDialog } from '@/components/restaurante/opciones-dialog';
import { RecetaDialog } from '@/components/restaurante/receta-dialog';

export default function RestauranteMenuPage() {
  const { appUser } = useAuth();
  const branchId = appUser?.activeBranchId ?? '';
  const { toast } = useToast();
  const canView = usePermission('restaurant', 'view');
  const canOperate = usePermission('restaurant', 'edit');
  const canConfig = usePermission('restaurant-config', 'edit');
  const { items, loading, reload } = useMenuDeHoy(branchId);
  const config = useRestauranteConfig(branchId);
  const falta = useFaltantes(branchId);
  // Los ingredientes de las recetas de la empresa (sin recetas, ninguno: todo como antes).
  const { ingredientes } = useRecetasDeSucursal();
  const { products } = useProducts();
  // Una tarifa del hotel no es un plato: la base rechaza cobrarla en un pedido.
  const tarifasOcultas = useTarifasOcultasEnPos();
  const [categorias, setCategorias] = useState<Map<string, string>>(new Map());
  const [editando, setEditando] = useState<string | null>(null);
  const [conReceta, setConReceta] = useState<string | null>(null);
  const [agregando, setAgregando] = useState(false);
  const [busqueda, setBusqueda] = useState('');
  const [busy, setBusy] = useState(false);
  const [cargada, setCargada] = useState(false);
  useEffect(() => { if (!loading) setCargada(true); }, [loading]);
  const hoy = fechaDeNegocio(new Date());

  useEffect(() => {
    if (!branchId) return;
    void supabase.from('product_categories').select('id, name').eq('branch_id', branchId).then(({ data }) => {
      setCategorias(new Map((data ?? []).map((r: any) => [r.id as string, r.name as string])));
    });
  }, [branchId]);

  const fail = (title: string, description = '') => toast({ title, description, variant: 'destructive' });

  const porCategoria = useMemo(() => {
    const m = new Map<string, PlatoDelMenu[]>();
    for (const it of items) {
      const nombre = (it.product.categoryId && categorias.get(it.product.categoryId)) || 'Sin categoría';
      const l = m.get(nombre);
      if (l) l.push(it); else m.set(nombre, [it]);
    }
    return [...m.entries()].sort((a, b) => a[0].localeCompare(b[0]));
  }, [items, categorias]);

  const candidatos = useMemo(() => {
    const enMenu = new Set(items.map((i) => i.product.id));
    const q = busqueda.trim().toLowerCase();
    return products
      .filter((p) => !enMenu.has(p.id) && !tarifasOcultas.has(p.id) && (!q || p.name.toLowerCase().includes(q) || p.code.toLowerCase().includes(q)))
      .slice(0, 50);
  }, [products, items, busqueda, tarifasOcultas]);

  const ponerEnMenu = async (productId: string) => {
    const pos = items.reduce((m, i) => Math.max(m, i.menu.position), -1) + 1;
    setBusy(true);
    const { error } = await supabase.from('restaurant_menu_items').insert({ branch_id: branchId, product_id: productId, position: pos });
    setBusy(false);
    if (error) { fail('No se pudo agregar', error.message); return; }
    reload();
  };

  const quitar = async (p: PlatoDelMenu) => {
    if (!window.confirm(`¿Quitar «${p.product.name}» del menú?`)) return;
    const { error } = await supabase.from('restaurant_menu_items').delete().eq('branch_id', branchId).eq('product_id', p.product.id);
    if (error) { fail('No se pudo quitar', error.message); return; }
    reload();
  };

  const hayHoy = async (p: PlatoDelMenu, v: boolean) => {
    const { error } = await supabase.from('restaurant_menu_items').update({ is_available: v }).eq('branch_id', branchId).eq('product_id', p.product.id);
    if (error) fail('No se pudo guardar', error.message);
    reload();
  };

  const agotar = async (p: PlatoDelMenu, agotado: boolean) => {
    setBusy(true);
    const r = await marcarAgotado(branchId, p.product.id, null, agotado);
    setBusy(false);
    if (!r.ok) fail('No se pudo marcar', r.error);
    reload();
  };

  const plato = items.find((i) => i.product.id === editando) ?? null;
  const platoReceta = items.find((i) => i.product.id === conReceta) ?? null;

  if (!canView) {
    return (
      <div>
        <PageHeader title="Menú de hoy" />
        <p className="text-sm text-muted-foreground">No tienes permiso para ver el menú.</p>
      </div>
    );
  }

  return (
    <div>
      <PageHeader title="Menú de hoy">
        {canConfig && branchId && <Button onClick={() => setAgregando(true)}>Agregar al menú</Button>}
      </PageHeader>
      {!branchId ? (
        <p className="text-sm text-muted-foreground">Elige una sucursal para ver el menú.</p>
      ) : !cargada ? (
        <Skeleton className="h-64 w-full" />
      ) : items.length === 0 ? (
        <p className="text-sm text-muted-foreground">El menú está vacío.{canConfig ? ' Usa «Agregar al menú» para poner platos.' : ''}</p>
      ) : (
        <div className="space-y-6">
          {porCategoria.map(([nombre, platos]) => (
            <section key={nombre} className="space-y-2">
              <h2 className="text-sm font-semibold text-muted-foreground">{nombre}</h2>
              <Card>
                <CardContent className="divide-y p-0">
                  {platos.map((p) => {
                    const agotado = p.menu.soldOutOn === hoy;
                    return (
                      <div key={p.product.id} className="flex flex-wrap items-center gap-3 p-3">
                        <div className="min-w-[160px] flex-1">
                          <div className={`font-medium ${agotado || !p.menu.isAvailable ? 'text-muted-foreground line-through' : ''}`}>{p.product.name}</div>
                          <div className="text-xs text-muted-foreground">
                            {formatCurrency(p.product.price)}
                            {agotado && ' · Agotado hasta mañana'}
                            {p.groups.length > 0 && ` · ${p.groups.length} ${p.groups.length === 1 ? 'grupo' : 'grupos'} de opciones`}
                          </div>
                          {falta.platos.has(p.product.id) && (
                            <div className="mt-0.5 text-xs font-medium text-amber-700">Falta {falta.platos.get(p.product.id)}</div>
                          )}
                          {p.product.tracksStock && (ingredientes.has(p.product.id) || falta.platos.has(p.product.id)) ? (
                            // Un ingrediente de alguna receta no se agota: si no alcanza, al
                            // pedirlo se pregunta (y al lado sale «Falta …»). Tampoco puede
                            // dejar de manejar existencias mientras sea ingrediente.
                            <div className="mt-1 text-xs text-amber-700">
                              Lleva inventario: {p.product.stock} en existencia. Es ingrediente de una receta: si no alcanza, al pedirlo se pregunta si vender igual.
                            </div>
                          ) : p.product.tracksStock && (
                            <div className={`mt-1 text-xs ${p.product.stock > 0 ? 'text-amber-700' : 'font-medium text-red-700'}`}>
                              Lleva inventario: {p.product.stock} en existencia.
                              {p.product.stock > 0 ? ' Al acabarse no se podrá pedir.' : ' No se puede pedir.'}
                              {' '}Si es un plato preparado, apaga «Maneja existencias» en{' '}
                              <Link href="/inventory" className="underline">Inventario</Link>.
                            </div>
                          )}
                        </div>
                        {canConfig && (
                          <label className="flex items-center gap-2 text-sm">
                            <Switch checked={p.menu.isAvailable} onCheckedChange={(v) => hayHoy(p, v)} aria-label={`${p.product.name} hay hoy`} /> Hay hoy
                          </label>
                        )}
                        {canOperate && (
                          <Button variant={agotado ? 'secondary' : 'outline'} size="sm" disabled={busy} onClick={() => agotar(p, !agotado)}>
                            {agotado ? 'Volver a poner' : 'Agotado'}
                          </Button>
                        )}
                        <Button variant="outline" size="sm" onClick={() => setEditando(p.product.id)}>Opciones…</Button>
                        {canConfig && <Button variant="outline" size="sm" onClick={() => setConReceta(p.product.id)}>Receta</Button>}
                        {canConfig && (
                          <Button variant="ghost" size="icon" className="text-destructive" aria-label={`Quitar ${p.product.name}`} onClick={() => quitar(p)}>
                            <Trash className="h-4 w-4" />
                          </Button>
                        )}
                      </div>
                    );
                  })}
                </CardContent>
              </Card>
            </section>
          ))}
        </div>
      )}

      <OpcionesDialog
        open={!!plato}
        onOpenChange={(o) => !o && setEditando(null)}
        branchId={branchId}
        plato={plato}
        stations={config.stations}
        canEdit={canConfig}
        canOperate={canOperate}
        onChanged={reload}
      />

      <RecetaDialog
        open={!!platoReceta}
        onOpenChange={(o) => !o && setConReceta(null)}
        branchId={branchId}
        destino={platoReceta ? { productId: platoReceta.product.id } : null}
        titulo={platoReceta?.product.name ?? ''}
        onSaved={reload}
      />

      <Dialog open={agregando} onOpenChange={setAgregando}>
        <DialogContent className="max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Agregar al menú</DialogTitle>
            <DialogDescription>Productos de esta sucursal que aún no están en el menú.</DialogDescription>
          </DialogHeader>
          <Input placeholder="Buscar por nombre o código" value={busqueda} onChange={(e) => setBusqueda(e.target.value)} />
          <div className="space-y-1">
            {candidatos.length === 0 && <p className="text-sm text-muted-foreground">No hay productos para agregar.</p>}
            {candidatos.map((p) => (
              <div key={p.id} className="flex items-center justify-between gap-2 rounded border p-2 text-sm">
                <span className="flex-1">{p.name} <span className="text-xs text-muted-foreground">{formatCurrency(p.price)}</span></span>
                <Button size="sm" variant="outline" disabled={busy} onClick={() => ponerEnMenu(p.id)}>Agregar</Button>
              </div>
            ))}
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
