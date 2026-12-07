'use client';

import { useState } from 'react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Trash } from 'lucide-react';
import { useToast } from '@/hooks/use-toast';
import { supabase } from '@/lib/supabase/client';
import { ImprimirTodosQr, QrMesaDialog } from './qr-mesas';
import type { useRestauranteConfig } from '@/hooks/use-restaurante';

type Config = ReturnType<typeof useRestauranteConfig>;

const siguiente = (xs: { position: number }[]) => xs.reduce((m, x) => Math.max(m, x.position), -1) + 1;

export function MesasTab({ branchId, config, canEdit }: { branchId: string; config: Config; canEdit: boolean }) {
  const { toast } = useToast();
  const [zonaNueva, setZonaNueva] = useState('');
  const [mesaNueva, setMesaNueva] = useState<Record<string, string>>({});
  const [cuantas, setCuantas] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [qrDe, setQrDe] = useState<string | null>(null);
  // El QR solo sirve para mesas activas (la función pública rechaza salones y mesas apagadas).
  const qrOn = config.settings.branchId === branchId && config.settings.qrEnabled;
  const mesasConQr = config.places.filter((p) => p.kind === 'table' && p.isActive);

  const fail = (title: string, message = '') => toast({ title, description: message, variant: 'destructive' });

  const addZona = async () => {
    const name = zonaNueva.trim();
    if (!name) { fail('Escribe el nombre de la zona'); return; }
    setBusy(true);
    const { error } = await supabase.from('restaurant_zones').insert({ branch_id: branchId, name, position: siguiente(config.zones) });
    setBusy(false);
    if (error) { fail('No se pudo guardar', error.message); return; }
    setZonaNueva('');
    config.reload();
  };

  const renameZona = async (id: string, name: string, actual: string) => {
    const n = name.trim();
    if (!n) { fail('El nombre no puede quedar vacío'); config.reload(); return; }
    if (n === actual) return;
    const { error } = await supabase.from('restaurant_zones').update({ name: n }).eq('id', id);
    if (error) fail('No se pudo guardar', error.message);
    config.reload();
  };

  const delZona = async (id: string, name: string) => {
    if (!window.confirm(`¿Borrar la zona «${name}»? Sus mesas quedan sin zona.`)) return;
    const { error } = await supabase.from('restaurant_zones').delete().eq('id', id);
    if (error) { fail('No se pudo borrar', error.message); return; }
    config.reload();
  };

  const addMesa = async (zoneId: string | null, key: string) => {
    const name = (mesaNueva[key] ?? '').trim();
    if (!name) { fail('Escribe el nombre de la mesa'); return; }
    setBusy(true);
    const { error } = await supabase.from('restaurant_places').insert({
      branch_id: branchId, zone_id: zoneId, name, kind: 'table', position: siguiente(config.places),
    });
    setBusy(false);
    if (error) { fail('No se pudo guardar', error.message); return; }
    setMesaNueva((p) => ({ ...p, [key]: '' }));
    config.reload();
  };

  // «Mesa 1» … «Mesa N», siguiendo la numeración de las «Mesa k» que ya hay en esa zona.
  const addVarias = async (zoneId: string | null, key: string) => {
    const n = Number(cuantas[key]);
    if (!Number.isInteger(n) || n < 1 || n > 100) { fail('Escribe cuántas mesas (de 1 a 100)'); return; }
    const usados = config.places
      .filter((p) => p.zoneId === zoneId)
      .map((p) => /^Mesa (\d+)$/.exec(p.name))
      .filter((m): m is RegExpExecArray => !!m)
      .map((m) => Number(m[1]));
    const desde = usados.reduce((m, x) => Math.max(m, x), 0) + 1;
    const base = siguiente(config.places);
    const rows = Array.from({ length: n }, (_, i) => ({
      branch_id: branchId, zone_id: zoneId, name: `Mesa ${desde + i}`, kind: 'table', position: base + i,
    }));
    setBusy(true);
    const { error } = await supabase.from('restaurant_places').insert(rows);
    setBusy(false);
    if (error) { fail('No se pudo guardar', error.message); return; }
    setCuantas((p) => ({ ...p, [key]: '' }));
    toast({ title: `${n} mesa${n === 1 ? '' : 's'} agregada${n === 1 ? '' : 's'}` });
    config.reload();
  };

  const renameMesa = async (id: string, name: string, actual: string) => {
    const n = name.trim();
    if (!n) { fail('El nombre no puede quedar vacío'); config.reload(); return; }
    if (n === actual) return;
    const { error } = await supabase.from('restaurant_places').update({ name: n }).eq('id', id);
    if (error) fail('No se pudo guardar', error.message);
    config.reload();
  };

  const toggleMesa = async (id: string, isActive: boolean) => {
    const { error } = await supabase.from('restaurant_places').update({ is_active: isActive }).eq('id', id);
    if (error) fail('No se pudo guardar', error.message);
    config.reload();
  };

  const delMesa = async (id: string, name: string) => {
    if (!window.confirm(`¿Borrar «${name}»?`)) return;
    const { error } = await supabase.from('restaurant_places').delete().eq('id', id);
    if (error) { fail('No se pudo borrar', error.message); return; }
    config.reload();
  };

  const bloque = (zoneId: string | null, key: string) => (
    <div className="space-y-2">
      {config.places.filter((p) => p.zoneId === zoneId).map((p) => (
        <div key={`${p.id}-${p.name}`} className="flex items-center gap-2">
          <Input
            defaultValue={p.name} disabled={!canEdit} className="max-w-[220px]"
            aria-label={`Nombre de ${p.name}`}
            onBlur={(e) => renameMesa(p.id, e.target.value, p.name)}
          />
          {qrOn && p.kind === 'table' && p.isActive && (
            <Button variant="outline" size="sm" onClick={() => setQrDe(p.id)} aria-label={`QR de ${p.name}`}>QR</Button>
          )}
          {canEdit && (
            <>
              <Switch checked={p.isActive} onCheckedChange={(v) => toggleMesa(p.id, v)} aria-label={`${p.name} activa`} />
              <Button variant="ghost" size="icon" aria-label={`Borrar ${p.name}`} className="text-destructive" onClick={() => delMesa(p.id, p.name)}>
                <Trash className="h-4 w-4" />
              </Button>
            </>
          )}
        </div>
      ))}
      {canEdit && (
        <div className="flex flex-wrap items-center gap-2 pt-1">
          <Input
            placeholder="Nueva mesa" className="max-w-[180px]" value={mesaNueva[key] ?? ''}
            onChange={(e) => setMesaNueva((p) => ({ ...p, [key]: e.target.value }))}
          />
          <Button variant="secondary" disabled={busy} onClick={() => addMesa(zoneId, key)}>Agregar</Button>
          <Input
            placeholder="Cuántas" inputMode="numeric" className="w-24" value={cuantas[key] ?? ''}
            onChange={(e) => setCuantas((p) => ({ ...p, [key]: e.target.value.replace(/\D/g, '') }))}
          />
          <Button variant="secondary" disabled={busy} onClick={() => addVarias(zoneId, key)}>Agregar varias</Button>
        </div>
      )}
    </div>
  );

  return (
    <Card>
      <CardHeader>
        <CardTitle>Mesas</CardTitle>
        <CardDescription>Zonas del salón y las mesas de cada una. «Agregar varias» crea Mesa 1, Mesa 2… seguidas.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-6">
        {qrOn && mesasConQr.length > 0 && (
          <div className="flex justify-end"><ImprimirTodosQr mesas={mesasConQr} branchId={branchId} /></div>
        )}
        <QrMesaDialog
          place={config.places.find((p) => p.id === qrDe) ?? null} branchId={branchId} canEdit={canEdit}
          onClose={() => setQrDe(null)} onChanged={() => config.reload()}
        />
        {config.zones.map((z) => (
          <div key={z.id} className="space-y-3 rounded-md border p-3">
            <div className="flex items-center gap-2">
              <Input
                key={`${z.id}-${z.name}`} defaultValue={z.name} disabled={!canEdit} className="max-w-[260px] font-medium"
                aria-label="Nombre de la zona" onBlur={(e) => renameZona(z.id, e.target.value, z.name)}
              />
              {canEdit && (
                <Button variant="ghost" size="icon" aria-label={`Borrar zona ${z.name}`} className="text-destructive" onClick={() => delZona(z.id, z.name)}>
                  <Trash className="h-4 w-4" />
                </Button>
              )}
            </div>
            {bloque(z.id, z.id)}
          </div>
        ))}

        <div className="space-y-3 rounded-md border border-dashed p-3">
          <Label>Sin zona</Label>
          {bloque(null, 'sin-zona')}
        </div>

        {canEdit && (
          <div className="flex items-center gap-2">
            <Input placeholder="Nueva zona (Terraza, Salón…)" className="max-w-[260px]" value={zonaNueva} onChange={(e) => setZonaNueva(e.target.value)} />
            <Button disabled={busy} onClick={addZona}>Agregar zona</Button>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
