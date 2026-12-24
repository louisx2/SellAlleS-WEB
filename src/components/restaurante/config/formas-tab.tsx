'use client';

import { useEffect, useState } from 'react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { useToast } from '@/hooks/use-toast';
import { supabase } from '@/lib/supabase/client';
import { useBranches } from '@/context/branch-provider';
import { useModules } from '@/context/modules-provider';
import { AjustesPendientes } from '@/components/restaurante/ajustes-pendientes';
import { ORDER_TYPE_LABEL, propinaAGuardar, tiposQueSeConfiguran } from '@/lib/restaurante';
import type { useRestauranteConfig } from '@/hooks/use-restaurante';
import type { RestaurantChargeMode, RestaurantOrderType } from '@/lib/types';

type Config = ReturnType<typeof useRestauranteConfig>;

const TIPOS = Object.keys(ORDER_TYPE_LABEL) as RestaurantOrderType[];

/** Casillas para elegir tipos de pedido. */
function CasillasDeTipos({ id, titulo, tipos, elegidos, onChange, disabled }: {
  id: string;
  titulo: string;
  tipos: RestaurantOrderType[];
  elegidos: RestaurantOrderType[];
  onChange: (elegidos: RestaurantOrderType[]) => void;
  disabled: boolean;
}) {
  return (
    <div role="group" aria-labelledby={id} className="space-y-2">
      <span id={id} className="text-sm font-medium leading-none">{titulo}</span>
      <div className="flex flex-wrap gap-4">
        {tipos.map((t) => (
          <label key={t} className="flex items-center gap-2 text-sm">
            <input
              type="checkbox" className="h-4 w-4" disabled={disabled} checked={elegidos.includes(t)}
              onChange={(e) => onChange(e.target.checked ? [...elegidos, t] : elegidos.filter((x) => x !== t))}
            />
            {ORDER_TYPE_LABEL[t]}
          </label>
        ))}
      </div>
    </div>
  );
}

// Los roles «Cocina» y «Camarero» los crea la base al encender el módulo
// (migración 20261202100000_restaurante_roles_con_el_modulo): aquí no hay botón.
export function FormasTab({ branchId, config, canEdit }: { branchId: string; config: Config; canEdit: boolean }) {
  const { toast } = useToast();
  const s = config.settings;
  // «Habitación» solo se ofrece con Hotel; lo que ya estaba marcado se guarda igual (ver `save`).
  const visibles = tiposQueSeConfiguran(useModules().isModuleEnabled('hotel'));
  const usados = (tipos: RestaurantOrderType[]) => visibles.filter((t) => tipos.includes(t));
  const [chargeMode, setChargeMode] = useState<RestaurantChargeMode>(s.chargeMode);
  const [usesTables, setUsesTables] = useState(s.usesTables);
  const [orderTypes, setOrderTypes] = useState<RestaurantOrderType[]>(s.orderTypes);
  const [commission, setCommission] = useState(s.waiterCommission);
  const [warn, setWarn] = useState(String(s.warnMinutes));
  const [late, setLate] = useState(String(s.lateMinutes));
  const [tipEnabled, setTipEnabled] = useState(s.tipEnabled);
  const [tipOrderTypes, setTipOrderTypes] = useState<RestaurantOrderType[]>(s.tipOrderTypes);
  const [tipIncluded, setTipIncluded] = useState(s.tipIncluded);
  const [qrEnabled, setQrEnabled] = useState(s.qrEnabled);
  const qrPosible = usesTables && orderTypes.includes('table');
  const [saving, setSaving] = useState(false);
  // El 10 % incluido en el precio exige que el precio ya traiga el ITBIS. undefined = cargando.
  const { branches } = useBranches();
  const itbisIncluido = branches.find((b) => b.id === branchId)?.itbisIncluded;

  useEffect(() => {
    setChargeMode(s.chargeMode); setUsesTables(s.usesTables); setOrderTypes(s.orderTypes);
    setCommission(s.waiterCommission); setWarn(String(s.warnMinutes)); setLate(String(s.lateMinutes));
    setTipEnabled(s.tipEnabled); setTipOrderTypes(s.tipOrderTypes); setTipIncluded(s.tipIncluded);
    setQrEnabled(s.qrEnabled);
  }, [s]);

  const save = async () => {
    const w = Number(warn); const l = Number(late);
    if (usados(orderTypes).length === 0) { toast({ title: 'Elige al menos un tipo de pedido', variant: 'destructive' }); return; }
    const propina = propinaAGuardar({ tipEnabled, tipOrderTypes, tipIncluded }, usados(orderTypes), itbisIncluido);
    if (!propina.ok) { toast({ title: propina.error, variant: 'destructive' }); return; }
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
      tip_enabled: propina.data.tipEnabled,
      tip_order_types: TIPOS.filter((t) => propina.data.tipOrderTypes.includes(t)),
      tip_included: propina.data.tipIncluded,
      qr_enabled: qrEnabled,
    }, { onConflict: 'branch_id' });
    setSaving(false);
    if (error) { toast({ title: 'No se pudo guardar', description: error.message, variant: 'destructive' }); return; }
    toast({ title: 'Forma de trabajo guardada' });
    config.reload();
  };

  // Guardar sin haber leído los ajustes pondría los de fábrica encima.
  if (s.branchId !== branchId) {
    return <Card><CardContent className="p-6"><AjustesPendientes config={config} /></CardContent></Card>;
  }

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

        <CasillasDeTipos
          id="rs-tipos" titulo="Tipos de pedido permitidos" tipos={visibles}
          elegidos={orderTypes} onChange={setOrderTypes} disabled={!canEdit}
        />

        <div className="flex items-center justify-between rounded-md border p-3 max-w-sm">
          <Label htmlFor="rs-comm">Comisión del camarero</Label>
          <Switch id="rs-comm" disabled={!canEdit} checked={commission} onCheckedChange={setCommission} />
        </div>

        <div className="space-y-4 rounded-md border p-3 max-w-sm">
          <div className="flex items-center justify-between gap-3">
            <Label htmlFor="rs-tip">Cobrar el 10 % de ley</Label>
            <Switch id="rs-tip" disabled={!canEdit} checked={tipEnabled} onCheckedChange={setTipEnabled} />
          </div>
          {tipEnabled && !s.tipEnabled && (
            <p className="text-xs text-muted-foreground">
              Al guardar, actualiza la app en las demás tabletas y cajas: con la versión vieja no se pueden cobrar
              los pedidos que llevan el 10 %.
            </p>
          )}
          {tipEnabled && (
            <>
              <CasillasDeTipos
                id="rs-tip-tipos" titulo="En qué pedidos se cobra" tipos={usados(orderTypes)}
                elegidos={tipOrderTypes} onChange={setTipOrderTypes} disabled={!canEdit}
              />
              <div className="space-y-1.5">
                <label className="flex items-center gap-2 text-sm font-medium">
                  <input
                    type="checkbox" className="h-4 w-4" aria-describedby="rs-tip-incluido"
                    disabled={!canEdit || !itbisIncluido} checked={tipIncluded && itbisIncluido !== false}
                    onChange={(e) => setTipIncluded(e.target.checked)}
                  />
                  10 % incluido en el precio
                </label>
                <p id="rs-tip-incluido" className="text-xs text-muted-foreground">
                  {itbisIncluido === false
                    ? 'Para usarlo, los precios de esta sucursal tienen que traer el ITBIS incluido. Se activa en Ajustes, en «Impuestos de la sucursal actual».'
                    : tipIncluded
                      ? 'El cliente paga el precio del menú: ahí ya van el ITBIS y el 10 %.'
                      : 'El 10 % se suma aparte, sobre el precio sin ITBIS.'}
                </p>
                {s.tipEnabled && s.tipIncluded && itbisIncluido === false && (
                  <p role="alert" className="text-xs text-destructive">
                    Estaba marcado, pero los precios ya no traen el ITBIS y los pedidos con 10 % no se pueden cobrar.
                    Vuelve a activar el ITBIS incluido, o guarda para que el 10 % se sume aparte.
                  </p>
                )}
              </div>
            </>
          )}
        </div>

        <div className="space-y-2 rounded-md border p-3 max-w-sm">
          <div className="flex items-center justify-between gap-3">
            <Label htmlFor="rs-qr">Pedidos por QR en las mesas</Label>
            <Switch
              id="rs-qr" aria-describedby="rs-qr-nota" checked={qrEnabled && qrPosible}
              disabled={!canEdit || !qrPosible} onCheckedChange={setQrEnabled}
            />
          </div>
          <p id="rs-qr-nota" className="text-xs text-muted-foreground">
            {!qrPosible
              ? 'Para usarlo, enciende «Usa mesas» y el tipo de pedido «Mesa».'
              : 'Cada mesa tiene su QR: el cliente ve el menú, pide y llama al camarero desde su celular.'}
          </p>
          {qrEnabled && !s.qrEnabled && qrPosible && (
            <p className="text-xs text-muted-foreground">
              Al guardar, los QR de las mesas empiezan a funcionar. Los imprimes en la pestaña Mesas.
            </p>
          )}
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
          </div>
        )}
      </CardContent>
    </Card>
  );
}
