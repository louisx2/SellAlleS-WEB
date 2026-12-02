'use client';

import { useEffect, useState } from 'react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Badge } from '@/components/ui/badge';
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from '@/components/ui/dialog';
import { Pencil, Plus, Trash } from 'lucide-react';
import { useToast } from '@/hooks/use-toast';
import { supabase } from '@/lib/supabase/client';
import type { RestaurantStaff } from '@/lib/types';
import type { useRestauranteConfig } from '@/hooks/use-restaurante';

type Config = ReturnType<typeof useRestauranteConfig>;
type BranchUser = { id: string; name: string; roleName?: string };
type Draft = { id?: string; name: string; phone: string; commission: string; profileId: string; isActive: boolean };

const SIN_USUARIO = 'none';
// Diálogos: <select> nativo, nunca el Select de Radix (congela la página).
const SELECT_CLASS =
  'flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm ring-offset-background focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring';

export function PersonalTab({ branchId, config, canEdit }: { branchId: string; config: Config; canEdit: boolean }) {
  const { toast } = useToast();
  const [users, setUsers] = useState<BranchUser[]>([]);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    supabase
      .from('profile_branches')
      .select('profile_id, profiles!inner(id, name, is_active), roles(name)')
      .eq('branch_id', branchId)
      .then(({ data }) => {
        setUsers(
          (data ?? [])
            .filter((r: any) => r.profiles?.is_active !== false)
            .map((r: any) => ({ id: r.profiles.id, name: r.profiles.name ?? 'Sin nombre', roleName: r.roles?.name }))
            .sort((a, b) => a.name.localeCompare(b.name)),
        );
      });
  }, [branchId]);

  const userName = (id: string | null) => (id ? users.find((u) => u.id === id)?.name : undefined);

  const open = (p?: RestaurantStaff) => setDraft({
    id: p?.id,
    name: p?.name ?? '',
    phone: p?.phone ?? '',
    commission: p?.commissionRate != null ? String(p.commissionRate) : '',
    profileId: p?.profileId ?? SIN_USUARIO,
    isActive: p?.isActive ?? true,
  });

  const save = async () => {
    if (!draft) return;
    if (!draft.name.trim()) { toast({ title: 'Escribe el nombre', variant: 'destructive' }); return; }
    const vacia = draft.commission.trim() === '';
    const rate = vacia ? null : Number(draft.commission);
    if (rate !== null && (!Number.isFinite(rate) || rate < 0 || rate > 100)) {
      toast({ title: 'La comisión va de 0 a 100 %', variant: 'destructive' }); return;
    }
    // El usuario enlazado tiene que pertenecer a esta sucursal.
    if (draft.profileId !== SIN_USUARIO && !users.some((u) => u.id === draft.profileId)) {
      toast({ title: 'Ese usuario no pertenece a esta sucursal', variant: 'destructive' }); return;
    }
    const row = {
      name: draft.name.trim(),
      phone: draft.phone.trim() || null,
      commission_rate: rate,
      profile_id: draft.profileId === SIN_USUARIO ? null : draft.profileId,
      is_active: draft.isActive,
    };
    const pos = config.staff.reduce((m, s) => Math.max(m, s.position), -1) + 1;
    setSaving(true);
    const { error } = draft.id
      ? await supabase.from('restaurant_staff').update(row).eq('id', draft.id)
      : await supabase.from('restaurant_staff').insert({ ...row, branch_id: branchId, position: pos });
    setSaving(false);
    if (error) {
      const dup = error.message.includes('restaurant_staff_branch_profile_uq');
      toast({
        title: 'No se pudo guardar',
        description: dup ? 'Ese usuario ya está ligado a otro camarero de esta sucursal.' : error.message,
        variant: 'destructive',
      });
      return;
    }
    toast({ title: draft.id ? 'Camarero actualizado' : 'Camarero agregado' });
    setDraft(null);
    config.reload();
  };

  const toggleActive = async (p: RestaurantStaff) => {
    const { error } = await supabase.from('restaurant_staff').update({ is_active: !p.isActive }).eq('id', p.id);
    if (error) { toast({ title: 'No se pudo guardar', description: error.message, variant: 'destructive' }); return; }
    config.reload();
  };

  const remove = async (p: RestaurantStaff) => {
    if (!window.confirm(`¿Borrar a ${p.name}? Si tiene pedidos, desactívalo en vez de borrarlo.`)) return;
    const { error } = await supabase.from('restaurant_staff').delete().eq('id', p.id);
    if (error) {
      toast({ title: 'No se pudo borrar', description: 'Tiene pedidos: desactívalo en vez de borrarlo.', variant: 'destructive' });
      return;
    }
    config.reload();
  };

  return (
    <Card>
      <CardHeader className="flex-row items-start justify-between gap-2 space-y-0">
        <div>
          <CardTitle>Personal</CardTitle>
          <CardDescription>Camareros de la sucursal. El usuario es opcional.</CardDescription>
        </div>
        {canEdit && <Button onClick={() => open()}><Plus className="mr-1 h-4 w-4" />Agregar</Button>}
      </CardHeader>
      <CardContent className="space-y-2">
        {config.staff.length === 0 && <p className="text-sm text-muted-foreground">Aún no hay camareros.</p>}
        {config.staff.map((p) => (
          <div key={p.id} className="flex items-center justify-between gap-2 rounded-md border p-3">
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <span className="font-medium">{p.name}</span>
                {!p.isActive && <Badge variant="secondary">Inactivo</Badge>}
              </div>
              <p className="text-sm text-muted-foreground">
                {p.phone ? `${p.phone} · ` : ''}
                {p.commissionRate != null ? `comisión ${p.commissionRate}%` : 'sin comisión propia'}
                {p.profileId ? ` · usuario: ${userName(p.profileId) ?? 'de otra sucursal'}` : ''}
              </p>
            </div>
            {canEdit && (
              <div className="flex items-center gap-1">
                <Switch checked={p.isActive} onCheckedChange={() => toggleActive(p)} aria-label={`${p.name} activo`} />
                <Button variant="ghost" size="icon" aria-label={`Editar ${p.name}`} onClick={() => open(p)}><Pencil className="h-4 w-4" /></Button>
                <Button variant="ghost" size="icon" aria-label={`Borrar ${p.name}`} className="text-destructive" onClick={() => remove(p)}><Trash className="h-4 w-4" /></Button>
              </div>
            )}
          </div>
        ))}
      </CardContent>

      <Dialog open={!!draft} onOpenChange={(o) => !o && setDraft(null)}>
        <DialogContent className="sm:max-w-lg max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{draft?.id ? 'Editar camarero' : 'Agregar camarero'}</DialogTitle>
            <DialogDescription>Quien toma los pedidos. Si dejas la comisión vacía, vale la general.</DialogDescription>
          </DialogHeader>
          {draft && (
            <div className="space-y-4">
              <div className="space-y-1.5">
                <Label htmlFor="rp-name">Nombre</Label>
                <Input id="rp-name" value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} />
              </div>
              <div className="grid gap-4 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label htmlFor="rp-phone">Teléfono</Label>
                  <Input id="rp-phone" inputMode="tel" value={draft.phone} onChange={(e) => setDraft({ ...draft, phone: e.target.value })} />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="rp-comm">Comisión (%)</Label>
                  <Input id="rp-comm" inputMode="decimal" value={draft.commission} onChange={(e) => setDraft({ ...draft, commission: e.target.value.replace(/[^\d.]/g, '') })} />
                </div>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="rp-user">Usuario (opcional)</Label>
                <select id="rp-user" className={SELECT_CLASS} value={draft.profileId} onChange={(e) => setDraft({ ...draft, profileId: e.target.value })}>
                  <option value={SIN_USUARIO}>Sin usuario</option>
                  {users.map((u) => (
                    <option key={u.id} value={u.id}>{u.name}{u.roleName ? ` · ${u.roleName}` : ''}</option>
                  ))}
                </select>
              </div>
              <div className="flex items-center justify-between rounded-md border p-3">
                <Label htmlFor="rp-active">Activo</Label>
                <Switch id="rp-active" checked={draft.isActive} onCheckedChange={(v) => setDraft({ ...draft, isActive: v })} />
              </div>
            </div>
          )}
          <DialogFooter>
            <Button variant="secondary" onClick={() => setDraft(null)}>Cancelar</Button>
            <Button onClick={save} disabled={saving}>{saving ? 'Guardando…' : 'Guardar'}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Card>
  );
}
