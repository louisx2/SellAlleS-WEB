'use client';

import { useEffect, useState } from 'react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { useToast } from '@/hooks/use-toast';
import { useAuth } from '@/context/auth-provider';
import { supabase } from '@/lib/supabase/client';
import { ORDER_TYPE_LABEL } from '@/lib/restaurante';
import type { useRestauranteConfig } from '@/hooks/use-restaurante';
import type { RestaurantChargeMode, RestaurantOrderType } from '@/lib/types';

type Config = ReturnType<typeof useRestauranteConfig>;

const TIPOS = Object.keys(ORDER_TYPE_LABEL) as RestaurantOrderType[];

// Roles base del restaurante (permisos exactos).
const ROLES_BASE = [
  { name: 'Cocina', description: 'Pantalla de cocina del restaurante', permissions: { 'restaurant-kitchen': ['view', 'edit'] } },
  { name: 'Camarero', description: 'Pedidos del restaurante', permissions: { restaurant: ['view', 'create', 'edit'] } },
];

export function FormasTab({ branchId, config, canEdit }: { branchId: string; config: Config; canEdit: boolean }) {
  const { toast } = useToast();
  const { appUser } = useAuth();
  const s = config.settings;
  const [chargeMode, setChargeMode] = useState<RestaurantChargeMode>(s.chargeMode);
  const [usesTables, setUsesTables] = useState(s.usesTables);
  const [orderTypes, setOrderTypes] = useState<RestaurantOrderType[]>(s.orderTypes);
  const [commission, setCommission] = useState(s.waiterCommission);
  const [warn, setWarn] = useState(String(s.warnMinutes));
  const [late, setLate] = useState(String(s.lateMinutes));
  const [saving, setSaving] = useState(false);
  const [creatingRoles, setCreatingRoles] = useState(false);

  useEffect(() => {
    setChargeMode(s.chargeMode); setUsesTables(s.usesTables); setOrderTypes(s.orderTypes);
    setCommission(s.waiterCommission); setWarn(String(s.warnMinutes)); setLate(String(s.lateMinutes));
  }, [s]);

  const toggleTipo = (t: RestaurantOrderType, on: boolean) =>
    setOrderTypes((prev) => (on ? [...prev.filter((x) => x !== t), t] : prev.filter((x) => x !== t)));

  const save = async () => {
    const w = Number(warn); const l = Number(late);
    if (orderTypes.length === 0) { toast({ title: 'Elige al menos un tipo de pedido', variant: 'destructive' }); return; }
    if (!Number.isInteger(w) || w <= 0) { toast({ title: 'Los minutos de amarillo deben ser un entero mayor que 0', variant: 'destructive' }); return; }
    if (!Number.isInteger(l) || l <= w) { toast({ title: 'Los minutos de rojo deben ser mayores que los de amarillo', variant: 'destructive' }); return; }
    setSaving(true);
    const { error } = await supabase.from('restaurant_settings').upsert({
      branch_id: branchId,
      charge_mode: chargeMode,
      uses_tables: usesTables,
      order_types: TIPOS.filter((t) => orderTypes.includes(t)),
      waiter_commission: commission,
      warn_minutes: w,
      late_minutes: l,
    }, { onConflict: 'branch_id' });
    setSaving(false);
    if (error) { toast({ title: 'No se pudo guardar', description: error.message, variant: 'destructive' }); return; }
    toast({ title: 'Forma de trabajo guardada' });
    config.reload();
  };

  const crearRoles = async () => {
    const companyId = appUser?.impersonatedCompanyId || appUser?.companyId;
    if (!companyId) { toast({ title: 'No hay una empresa activa', variant: 'destructive' }); return; }
    setCreatingRoles(true);
    const { data: existentes, error: e1 } = await supabase.from('roles').select('name').eq('company_id', companyId);
    if (e1) { setCreatingRoles(false); toast({ title: 'No se pudo revisar los roles', description: e1.message, variant: 'destructive' }); return; }
    const tiene = new Set((existentes ?? []).map((r: any) => String(r.name).trim().toLowerCase()));
    const nuevos = ROLES_BASE.filter((r) => !tiene.has(r.name.toLowerCase()));
    if (nuevos.length === 0) {
      setCreatingRoles(false);
      toast({ title: 'Los roles Cocina y Camarero ya existen' });
      return;
    }
    const { error } = await supabase.from('roles').insert(nuevos.map((r) => ({ ...r, company_id: companyId })));
    setCreatingRoles(false);
    if (error) { toast({ title: 'No se pudieron crear los roles', description: error.message, variant: 'destructive' }); return; }
    toast({ title: 'Roles creados', description: nuevos.map((r) => r.name).join(' y ') });
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle>Forma de trabajo</CardTitle>
        <CardDescription>Cómo atiende esta sucursal: cuándo se cobra, qué tipos de pedido hay y cuánto tarda la cocina.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-5">
        <div className="space-y-1.5 max-w-sm">
          <Label htmlFor="rs-charge">Cuándo se cobra</Label>
          <select
            id="rs-charge" disabled={!canEdit} value={chargeMode}
            onChange={(e) => setChargeMode(e.target.value as RestaurantChargeMode)}
            className="flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm ring-offset-background focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <option value="upfront">Al pedir</option>
            <option value="at_end">Al final</option>
          </select>
        </div>

        <div className="flex items-center justify-between rounded-md border p-3 max-w-sm">
          <Label htmlFor="rs-tables">Usa mesas</Label>
          <Switch id="rs-tables" disabled={!canEdit} checked={usesTables} onCheckedChange={setUsesTables} />
        </div>

        <div className="space-y-2">
          <Label>Tipos de pedido permitidos</Label>
          <div className="flex flex-wrap gap-4">
            {TIPOS.map((t) => (
              <label key={t} className="flex items-center gap-2 text-sm">
                <input
                  type="checkbox" className="h-4 w-4" disabled={!canEdit}
                  checked={orderTypes.includes(t)} onChange={(e) => toggleTipo(t, e.target.checked)}
                />
                {ORDER_TYPE_LABEL[t]}
              </label>
            ))}
          </div>
        </div>

        <div className="flex items-center justify-between rounded-md border p-3 max-w-sm">
          <Label htmlFor="rs-comm">Comisión del camarero</Label>
          <Switch id="rs-comm" disabled={!canEdit} checked={commission} onCheckedChange={setCommission} />
        </div>

        <div className="grid gap-4 sm:grid-cols-2 max-w-sm">
          <div className="space-y-1.5">
            <Label htmlFor="rs-warn">Minutos para amarillo</Label>
            <Input id="rs-warn" inputMode="numeric" disabled={!canEdit} value={warn} onChange={(e) => setWarn(e.target.value.replace(/\D/g, ''))} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="rs-late">Minutos para rojo</Label>
            <Input id="rs-late" inputMode="numeric" disabled={!canEdit} value={late} onChange={(e) => setLate(e.target.value.replace(/\D/g, ''))} />
          </div>
        </div>

        {canEdit && (
          <div className="flex flex-wrap gap-2">
            <Button onClick={save} disabled={saving}>{saving ? 'Guardando…' : 'Guardar'}</Button>
            {appUser?.isCompanyAdmin && (
              <Button variant="outline" onClick={crearRoles} disabled={creatingRoles}>
                {creatingRoles ? 'Creando…' : 'Crear roles Cocina y Camarero'}
              </Button>
            )}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
