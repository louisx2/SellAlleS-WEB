'use client';

import { useState } from 'react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Badge } from '@/components/ui/badge';
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from '@/components/ui/dialog';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { ArrowDown, ArrowUp, Pencil, Plus, Trash } from 'lucide-react';
import { useToast } from '@/hooks/use-toast';
import { useAuth } from '@/context/auth-provider';
import { useCompanyProfile } from '@/context/company-profile-provider';
import { useReglaDeCompra } from '@/hooks/use-comprobantes-compra';
import { useTiposDeRecibido } from '@/hooks/use-recibidos';
import { supabase } from '@/lib/supabase/client';
import { fieldKey } from '@/lib/taller';
import type { TradeInType } from '@/lib/parte-de-pago';
import type { VehicleExtraField } from '@/lib/types';

type Draft = { id?: string; name: string; identifierLabel: string; extraFields: VehicleExtraField[]; isVehicle: boolean; itbisExempt: boolean; isActive: boolean };

const textos = (...labels: string[]): VehicleExtraField[] => labels.map((label) => ({ key: fieldKey(label), label, type: 'text' }));
const NUEVO: Draft = { name: '', identifierLabel: 'Serie', extraFields: [], isVehicle: false, itbisExempt: false, isActive: true };
const EJEMPLOS: Draft[] = [
  { ...NUEVO, name: 'Teléfono', identifierLabel: 'IMEI', extraFields: textos('Capacidad', 'Color') },
  { ...NUEVO, name: 'Electrodoméstico', extraFields: textos('Marca', 'Modelo') },
  { ...NUEVO, name: 'Vehículo', identifierLabel: 'Chasis', extraFields: textos('Marca', 'Modelo', 'Año', 'Color', 'Motor', 'Placa', 'Matrícula'), isVehicle: true },
];

/** Los tipos de artículo que la empresa recibe, con lo que se pide de cada uno. */
export function TiposTab({ canEdit }: { canEdit: boolean }) {
  const { toast } = useToast();
  const { appUser } = useAuth();
  const companyId = appUser?.impersonatedCompanyId || appUser?.companyId;
  const { profile } = useCompanyProfile();
  const { tipos, error, loading, reload } = useTiposDeRecibido();
  const { aplica, retieneIsr, isrRecibido } = useReglaDeCompra();
  const [draft, setDraft] = useState<Draft | null>(null);
  const [saving, setSaving] = useState(false);

  const avisar = (mensaje: string) => toast({ title: 'No se pudo guardar', description: mensaje, variant: 'destructive' });

  const guardar = async () => {
    if (!draft?.name.trim()) return;
    const extra_fields = draft.extraFields.filter((f) => f.label.trim())
      .map((f) => ({ ...f, label: f.label.trim(), key: f.key || fieldKey(f.label) }));
    if (new Set(extra_fields.map((f) => f.key)).size !== extra_fields.length) { avisar('Hay dos datos con el mismo nombre.'); return; }
    const fila = {
      name: draft.name.trim(), identifier_label: draft.identifierLabel.trim() || 'Serie', extra_fields,
      is_vehicle: draft.isVehicle, itbis_exempt: draft.itbisExempt, is_active: draft.isActive,
    };
    setSaving(true);
    const { error: e } = draft.id
      ? await supabase.from('trade_in_types').update(fila).eq('id', draft.id)
      : await supabase.from('trade_in_types').insert({ ...fila, company_id: companyId, position: Math.max(-1, ...tipos.map((t) => t.position)) + 1 });
    setSaving(false);
    if (e) { avisar(e.message); return; }
    setDraft(null);
    await reload();
  };

  const mover = async (i: number, a: number) => {
    const orden = [...tipos];
    [orden[i], orden[a]] = [orden[a], orden[i]];
    setSaving(true);
    for (const [position, t] of orden.entries()) {
      if (t.position === position) continue;
      const { error: e } = await supabase.from('trade_in_types').update({ position }).eq('id', t.id);
      if (e) { avisar(e.message); break; }
    }
    setSaving(false);
    await reload();
  };

  const abrir = (t: TradeInType) => setDraft({
    id: t.id, name: t.name, identifierLabel: t.identifierLabel, extraFields: t.extraFields, isVehicle: t.isVehicle, itbisExempt: t.itbisExempt,
    isActive: t.isActive,
  });
  const cambiarDato = (i: number, cambio: Partial<VehicleExtraField>) => setDraft((d) => d && ({
    ...d, extraFields: d.extraFields.map((f, j) => (j === i ? { ...f, ...cambio } : f)),
  }));

  return (
    <Card>
      <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-2 space-y-0">
        <div>
          <CardTitle>Tipos de artículo</CardTitle>
          <CardDescription>Qué se pide al recibir cada uno. Sin tipos se recibe como «General».</CardDescription>
        </div>
        {canEdit && <Button size="sm" onClick={() => setDraft(NUEVO)}><Plus className="mr-2 h-4 w-4" /> Nuevo tipo</Button>}
      </CardHeader>
      <CardContent className="space-y-2">
        {error && <p className="text-sm text-destructive">No se pudieron cargar los tipos: {error}</p>}
        {!error && tipos.length === 0 && (
          <div className="space-y-2">
            <p className="text-sm text-muted-foreground">{loading ? 'Cargando…' : 'Todavía no hay tipos.'}</p>
            {!loading && canEdit && (
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-sm text-muted-foreground">Empieza con un ejemplo:</span>
                {EJEMPLOS.map((e) => <Button key={e.name} size="sm" variant="outline" onClick={() => setDraft(e)}>{e.name}</Button>)}
              </div>
            )}
          </div>
        )}
        {tipos.map((t, i) => (
          <div key={t.id} className="flex items-center justify-between gap-2 rounded-lg border p-3">
            <div className="min-w-0">
              <p className="flex flex-wrap items-center gap-1 font-medium">
                {t.name}
                {t.isVehicle && <Badge variant="outline">Es vehículo</Badge>}
                {t.itbisExempt && profile.isFormalized && <Badge variant="outline">Exento de ITBIS</Badge>}
                {!t.isActive && <Badge variant="secondary">Inactivo</Badge>}
              </p>
              <p className="text-xs text-muted-foreground">{[t.identifierLabel, ...t.extraFields.map((f) => f.label)].join(', ')}</p>
            </div>
            {canEdit && (
              <div className="flex shrink-0">
                <Button variant="ghost" size="icon" disabled={saving || i === 0} onClick={() => mover(i, i - 1)} aria-label={`Subir ${t.name}`}><ArrowUp className="h-4 w-4" /></Button>
                <Button variant="ghost" size="icon" disabled={saving || i === tipos.length - 1} onClick={() => mover(i, i + 1)} aria-label={`Bajar ${t.name}`}><ArrowDown className="h-4 w-4" /></Button>
                <Button variant="ghost" size="icon" onClick={() => abrir(t)} aria-label={`Editar ${t.name}`}><Pencil className="h-4 w-4" /></Button>
              </div>
            )}
          </div>
        ))}
      </CardContent>

      <Dialog open={!!draft} onOpenChange={(o) => !o && !saving && setDraft(null)}>
        <DialogContent className="max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{draft?.id ? 'Editar tipo' : 'Nuevo tipo de artículo'}</DialogTitle>
            <DialogDescription>La descripción, el estado y el valor se piden siempre.</DialogDescription>
          </DialogHeader>
          {draft && (
            <div className="grid gap-4">
              <div className="grid gap-1.5">
                <Label htmlFor="ti-nombre">Nombre</Label>
                <Input id="ti-nombre" value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} placeholder="Teléfono" />
              </div>
              <div className="grid gap-1.5">
                <Label htmlFor="ti-ident">Cómo se llama su identificador</Label>
                <Input id="ti-ident" value={draft.identifierLabel} onChange={(e) => setDraft({ ...draft, identifierLabel: e.target.value })} placeholder="IMEI, Serie, Chasis…" />
              </div>
              <div className="grid gap-2">
                <Label>Datos extra</Label>
                {draft.extraFields.map((f, i) => (
                  <div key={i} className="flex gap-2">
                    <Input aria-label={`Dato ${i + 1}`} value={f.label} onChange={(e) => cambiarDato(i, { label: e.target.value })} />
                    <Select value={f.type} onValueChange={(v) => cambiarDato(i, { type: v as VehicleExtraField['type'] })}>
                      <SelectTrigger className="w-32" aria-label={`Clase del dato ${i + 1}`}><SelectValue /></SelectTrigger>
                      <SelectContent>
                        <SelectItem value="text">Texto</SelectItem>
                        <SelectItem value="number">Número</SelectItem>
                      </SelectContent>
                    </Select>
                    <Button variant="ghost" size="icon" aria-label="Quitar" onClick={() => setDraft({ ...draft, extraFields: draft.extraFields.filter((_, j) => j !== i) })}>
                      <Trash className="h-4 w-4" />
                    </Button>
                  </div>
                ))}
                <Button variant="outline" size="sm" onClick={() => setDraft({ ...draft, extraFields: [...draft.extraFields, { key: '', label: '', type: 'text' }] })}>
                  <Plus className="mr-2 h-4 w-4" /> Agregar dato
                </Button>
              </div>
              <div className="flex items-center justify-between gap-3 rounded-lg border p-3">
                <div>
                  <Label htmlFor="ti-vehiculo">Es vehículo</Label>
                  <p className="text-xs text-muted-foreground">
                    Con Motopréstamos encendido, entra a Vehículos con su chasis.
                    {aplica && retieneIsr && isrRecibido !== 'no_retener' && ' Si quien lo entrega no tiene RNC, su comprobante lleva 3 % de ISR. De dónde sale se elige en Ajustes.'}
                  </p>
                </div>
                <Switch id="ti-vehiculo" checked={draft.isVehicle} onCheckedChange={(v) => setDraft({ ...draft, isVehicle: v })} />
              </div>
              {profile.isFormalized && (
                <div className="flex items-center justify-between gap-3 rounded-lg border p-3">
                  <div>
                    <Label htmlFor="ti-exento">Exento de ITBIS</Label>
                    <p className="text-xs text-muted-foreground">Su comprobante de compra sale sin ITBIS. Si dudas, pregúntale a tu contador.</p>
                  </div>
                  <Switch id="ti-exento" checked={draft.itbisExempt} onCheckedChange={(v) => setDraft({ ...draft, itbisExempt: v })} />
                </div>
              )}
              <div className="flex items-center justify-between rounded-lg border p-3">
                <Label htmlFor="ti-activo">Activo</Label>
                <Switch id="ti-activo" checked={draft.isActive} onCheckedChange={(v) => setDraft({ ...draft, isActive: v })} />
              </div>
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setDraft(null)} disabled={saving}>Cancelar</Button>
            <Button onClick={guardar} disabled={saving || !draft?.name.trim()}>{saving ? 'Guardando…' : 'Guardar'}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Card>
  );
}
