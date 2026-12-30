'use client';

import { useEffect, useMemo, useState } from 'react';
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { useCategories } from '@/context/category-provider';
import { useProducts } from '@/context/product-provider';
import { useBranches } from '@/context/branch-provider';
import type { Recibido } from '@/hooks/use-recibidos';
import { costoDelRecibido } from '@/lib/comprobante-compra';
import { datoParecido } from '@/lib/parte-de-pago';
import { parseMonto } from '@/lib/motos';
import { formatCurrency } from '@/lib/utils';

const SIN_CATEGORIA = 'ninguna';

type Textos = Record<'name' | 'code' | 'price' | 'chassis' | 'brand' | 'model' | 'year' | 'color' | 'engine_number' | 'plate' | 'registration_number', string>;

/** Crea la unidad que se va a vender. `comoVehiculo`: entra a Vehículos (Motopréstamos). */
export function PonerEnVentaDialog({ item, comoVehiculo, open, onOpenChange, onGuardar }: {
  item: Recibido;
  comoVehiculo: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onGuardar: (datos: Record<string, unknown>) => Promise<unknown>;
}) {
  const { categories } = useCategories();
  const { products } = useProducts();
  const { branches } = useBranches();
  const itbisIncluded = !!branches.find((b) => b.id === item.branchId)?.itbisIncluded;
  const modelos = useMemo(() => products.filter((p) => p.isVehicle && (!p.branchId || p.branchId === item.branchId)), [products, item.branchId]);
  const costo = costoDelRecibido(item);
  const [t, setT] = useState<Textos>({} as Textos);
  const [itbis, setItbis] = useState(false);
  const [categoria, setCategoria] = useState(SIN_CATEGORIA);
  const [modelo, setModelo] = useState('');
  const [matricula, setMatricula] = useState(false);
  const [error, setError] = useState<{ texto: string; enCodigo: boolean } | null>(null);
  const [guardando, setGuardando] = useState(false);

  // Solo al abrir: una recarga de la lista no borra lo que se está escribiendo.
  useEffect(() => {
    if (!open) return;
    const d = (...n: string[]) => datoParecido(item.data, n);
    setT({
      name: item.name, code: item.identifier ?? '', price: '', chassis: item.identifier ?? '',
      brand: d('marca'), model: d('modelo'), year: d('año', 'ano'), color: d('color'),
      engine_number: d('motor'), plate: d('placa'), registration_number: d('matricula'),
    });
    setItbis(false); setCategoria(SIN_CATEGORIA); setModelo(''); setMatricula(false); setError(null);
  }, [open, item.id]);

  const guardar = async () => {
    const price = parseMonto(t.price ?? '');
    if (price === undefined || !(price > 0)) { setError({ texto: 'Escribe el precio de venta.', enCodigo: false }); return; }
    if (comoVehiculo && t.year.trim() && !/^\d{4}$/.test(t.year.trim())) { setError({ texto: 'El año lleva cuatro números.', enCodigo: false }); return; }
    setGuardando(true);
    setError(null);
    try {
      await onGuardar(comoVehiculo
        ? { ...t, price, product_id: modelo || null, registration_received: matricula }
        : { name: t.name, code: t.code, price, itbis, category_id: categoria === SIN_CATEGORIA ? null : categoria });
      onOpenChange(false);
    } catch (e: any) {
      const hint = typeof e?.hint === 'string' ? e.hint : '';
      setError({ texto: e?.message ?? 'Inténtalo de nuevo.', enCodigo: hint.startsWith('codigo_duplicado') });
    } finally { setGuardando(false); }
  };

  const campo = (k: keyof Textos, label: string, props: React.ComponentProps<typeof Input> = {}) => (
    <div className="grid gap-1.5">
      <Label htmlFor={`venta-${k}`}>{label}</Label>
      <Input id={`venta-${k}`} value={t[k] ?? ''} onChange={(e) => { setT((x) => ({ ...x, [k]: e.target.value })); setError(null); }} {...props} />
      {k === 'code' && error?.enCodigo && <p className="text-xs text-destructive" role="alert">{error.texto}</p>}
    </div>
  );

  return (
    <Dialog open={open} onOpenChange={(v) => !guardando && onOpenChange(v)}>
      <DialogContent className="sm:max-w-xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Poner en venta</DialogTitle>
          <DialogDescription>
            {comoVehiculo ? 'Entra a Vehículos como unidad usada.' : 'Entra al inventario con una existencia.'} Costo: {formatCurrency(costo)}{costo > item.value ? ', con el ISR que se le paga a la DGII' : ''}.
          </DialogDescription>
        </DialogHeader>
        <div className="grid gap-4 sm:grid-cols-2">
          {comoVehiculo ? (
            <>
              <div className="grid gap-1.5 sm:col-span-2">
                <Label htmlFor="venta-modelo">Artículo</Label>
                <Select value={modelo} onValueChange={setModelo}>
                  <SelectTrigger id="venta-modelo"><SelectValue placeholder="Elige el modelo (artículo marcado como vehículo)" /></SelectTrigger>
                  <SelectContent>{modelos.map((p) => <SelectItem key={p.id} value={p.id}>{p.name}</SelectItem>)}</SelectContent>
                </Select>
                {modelos.length === 0 && <p className="text-xs text-muted-foreground">Marca primero un artículo como vehículo en Inventario.</p>}
              </div>
              {campo('chassis', 'Chasis')}
              {campo('price', 'Precio de venta (RD$)', { inputMode: 'decimal' })}
              {campo('brand', 'Marca')}
              {campo('model', 'Modelo')}
              {campo('year', 'Año', { inputMode: 'numeric' })}
              {campo('color', 'Color')}
              {campo('engine_number', 'Número de motor')}
              {campo('plate', 'Placa')}
              {campo('registration_number', 'Número de matrícula')}
              <div className="flex items-center justify-between rounded-lg border p-3 sm:col-span-2">
                <Label htmlFor="venta-matricula">El cliente entregó la matrícula</Label>
                <Switch id="venta-matricula" checked={matricula} onCheckedChange={setMatricula} />
              </div>
            </>
          ) : (
            <>
              <div className="sm:col-span-2">{campo('name', 'Nombre')}</div>
              {campo('code', 'Código')}
              {campo('price', itbis && !itbisIncluded ? 'Precio de venta sin ITBIS (RD$)' : 'Precio de venta (RD$)', { inputMode: 'decimal' })}
              <div className="grid gap-1.5 sm:col-span-2">
                <Label htmlFor="venta-categoria">Categoría</Label>
                <Select value={categoria} onValueChange={setCategoria}>
                  <SelectTrigger id="venta-categoria"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value={SIN_CATEGORIA}>Sin categoría</SelectItem>
                    {categories.map((c) => <SelectItem key={c.id} value={c.id}>{c.name}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
              <div className="flex items-center justify-between rounded-lg border p-3 sm:col-span-2">
                <Label htmlFor="venta-itbis">Lleva ITBIS</Label>
                <Switch id="venta-itbis" checked={itbis} onCheckedChange={setItbis} />
              </div>
            </>
          )}
        </div>
        {error && !error.enCodigo && <p className="text-sm text-destructive" role="alert">{error.texto}</p>}
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={guardando}>Cancelar</Button>
          <Button onClick={guardar} disabled={guardando || (comoVehiculo && !modelo)}>{guardando ? 'Guardando…' : 'Poner en venta'}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
