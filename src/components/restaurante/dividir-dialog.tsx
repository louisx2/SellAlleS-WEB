'use client';

import { useEffect, useState } from 'react';
import { Minus, Plus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle,
} from '@/components/ui/dialog';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { formatCurrency } from '@/lib/utils';
import { MAX_PARTES, parteIgual, validarParte, type LineaDeParte } from '@/lib/restaurante-dividir';
import type { AjustesDelCarrito } from '@/lib/totales-venta';
import type { RestaurantOrderItem } from '@/lib/types';
import { totalesDelPedido } from '@/components/restaurante/cobrar';

type Props = {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  orderId: string;
  items: RestaurantOrderItem[];
  /** Lo que falta por cobrar de cada plato (`faltaPorPlato`). */
  falta: Map<string, number>;
  ajustes: AjustesDelCarrito;
  busy: boolean;
  /** Abre el cobro de esta parte (las cantidades van en múltiplos de 0.01). */
  onCobrar: (parte: LineaDeParte[]) => void;
};

const MIN_PARTES = 2;
// El número de partes se recuerda en este aparato, no en la base.
const claveDePartes = (orderId: string) => `restaurante:partes:${orderId}`;
const acotarPartes = (n: number) => Math.min(MAX_PARTES, Math.max(MIN_PARTES, Math.trunc(n)));

function partesGuardadas(orderId: string): number {
  try {
    const n = Number(window.localStorage.getItem(claveDePartes(orderId)));
    return Number.isFinite(n) && n >= MIN_PARTES ? acotarPartes(n) : MIN_PARTES;
  } catch {
    return MIN_PARTES;
  }
}

function guardarPartes(orderId: string, n: number) {
  try {
    if (n < MIN_PARTES) window.localStorage.removeItem(claveDePartes(orderId));
    else window.localStorage.setItem(claveDePartes(orderId), String(n));
  } catch {
    // Sin almacenamiento (modo privado): la próxima vez se escribe el número.
  }
}

// La DGII acepta 2 decimales en la cantidad: el campo no deja escribir más.
const CANTIDAD_VALIDA = /^\d*([.,]\d{0,2})?$/;
const leerCantidad = (t: string) => {
  const n = Number(t.replace(',', '.'));
  return Number.isFinite(n) ? n : 0;
};
const centesimas = (n: number) => Math.round(n * 100);
/** Una cantidad como la escribe la gente: 2, 0.5, 1.33. */
const cantidad = (n: number) => n.toLocaleString('es-DO', { maximumFractionDigits: 3 });
const aMapa = (parte: LineaDeParte[]) => new Map(parte.filter((l) => l.quantity > 0).map((l) => [l.itemId, l.quantity]));

export function DividirDialog({ open, onOpenChange, orderId, items, falta, ajustes, busy, onCobrar }: Props) {
  const [pestana, setPestana] = useState<'plato' | 'iguales'>('plato');
  const [textos, setTextos] = useState<Record<string, string>>({});
  const [partesTexto, setPartesTexto] = useState(String(MIN_PARTES));

  // Cada vez que se abre, arranca limpio y con el número de partes de la última vez.
  useEffect(() => {
    if (!open) return;
    setPestana('plato');
    setTextos({});
    setPartesTexto(String(partesGuardadas(orderId)));
  }, [open, orderId]);

  const conFalta = items.filter((it) => it.status !== 'void' && (falta.get(it.id) ?? 0) > 0);
  const montoDe = (cantidades: Map<string, number>) => totalesDelPedido(items, ajustes, cantidades)?.total;
  const monto = (n: number | undefined) => (n === undefined ? '—' : formatCurrency(n));

  // ── Por plato ──────────────────────────────────────────────────────────────
  const porPlato: LineaDeParte[] = conFalta.map((it) => ({ itemId: it.id, quantity: leerCantidad(textos[it.id] ?? '') }));
  const errorPlato = validarParte(porPlato, falta);
  const nadaElegido = !porPlato.some((l) => l.quantity > 0);

  const tope = (id: string) => Math.floor((falta.get(id) ?? 0) * 100 + 1e-6);
  const mover = (id: string, paso: 1 | -1) => {
    setTextos((t) => {
      const actual = centesimas(leerCantidad(t[id] ?? ''));
      const nuevo = Math.min(tope(id), Math.max(0, actual + paso * 100));
      return { ...t, [id]: nuevo === 0 ? '' : String(nuevo / 100) };
    });
  };

  // ── Partes iguales ─────────────────────────────────────────────────────────
  const leidas = Number.parseInt(partesTexto, 10);
  const partes = Number.isFinite(leidas) ? acotarPartes(leidas) : MIN_PARTES;
  const totalFalta = montoDe(falta);
  const parte = parteIgual(
    conFalta.map((it) => ({ itemId: it.id, falta: falta.get(it.id) ?? 0, precio: it.unitPrice })),
    partes,
  );
  const vacia = parte.length === 0;
  const errorIgual = vacia ? null : validarParte(parte, falta);

  const cobrarIgual = () => {
    guardarPartes(orderId, partes - 1);
    onCobrar(parte);
  };

  return (
    <Dialog open={open} onOpenChange={(v) => !busy && onOpenChange(v)}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Dividir la cuenta</DialogTitle>
          <DialogDescription>Cada parte se cobra aparte, con su factura y su forma de pago.</DialogDescription>
        </DialogHeader>

        <Tabs value={pestana} onValueChange={(v) => setPestana(v as 'plato' | 'iguales')}>
          <TabsList className="grid w-full grid-cols-2">
            <TabsTrigger value="plato">Por plato</TabsTrigger>
            <TabsTrigger value="iguales">Partes iguales</TabsTrigger>
          </TabsList>

          <TabsContent value="plato" className="space-y-3">
            <div className="divide-y rounded-md border">
              {conFalta.map((it) => {
                const actual = centesimas(leerCantidad(textos[it.id] ?? ''));
                return (
                  <div key={it.id} className="flex items-center gap-2 p-2">
                    <div className="min-w-0 flex-1">
                      <div className="text-sm font-medium leading-tight">{it.name}</div>
                      <div className="text-xs text-muted-foreground">falta {cantidad(falta.get(it.id) ?? 0)}</div>
                    </div>
                    <Button
                      type="button" variant="outline" size="icon" className="h-9 w-9 shrink-0"
                      aria-label={`Uno menos de ${it.name}`} disabled={busy || actual <= 0}
                      onClick={() => mover(it.id, -1)}
                    >
                      <Minus className="h-4 w-4" />
                    </Button>
                    <Input
                      className="h-9 w-16 shrink-0 text-center tabular-nums"
                      inputMode="decimal"
                      placeholder="0"
                      aria-label={`Cuántos de ${it.name}`}
                      value={textos[it.id] ?? ''}
                      disabled={busy}
                      onChange={(e) => {
                        const v = e.target.value.trim();
                        if (CANTIDAD_VALIDA.test(v)) setTextos((t) => ({ ...t, [it.id]: v }));
                      }}
                    />
                    <Button
                      type="button" variant="outline" size="icon" className="h-9 w-9 shrink-0"
                      aria-label={`Uno más de ${it.name}`} disabled={busy || actual >= tope(it.id)}
                      onClick={() => mover(it.id, 1)}
                    >
                      <Plus className="h-4 w-4" />
                    </Button>
                  </div>
                );
              })}
            </div>
            <div className="flex items-baseline justify-between">
              <span className="text-sm text-muted-foreground">Esta parte:</span>
              <span className="text-lg font-bold tabular-nums">{monto(montoDe(aMapa(porPlato)))}</span>
            </div>
            <Button type="button" className="w-full" disabled={busy || !!errorPlato} onClick={() => onCobrar(porPlato.filter((l) => l.quantity > 0))}>
              Cobrar esta parte
            </Button>
            {errorPlato && (nadaElegido
              ? <p className="text-sm text-muted-foreground">{errorPlato}</p>
              : <p className="text-sm text-destructive" role="alert">{errorPlato}</p>)}
          </TabsContent>

          <TabsContent value="iguales" className="space-y-3">
            <Label htmlFor="dividir-partes" className="block text-sm font-normal">
              Falta {monto(totalFalta)}. ¿Entre cuántos?
            </Label>
            <div className="flex items-center gap-2">
              <Button
                type="button" variant="outline" size="icon" className="h-9 w-9 shrink-0" aria-label="Una parte menos"
                disabled={busy || partes <= MIN_PARTES} onClick={() => setPartesTexto(String(acotarPartes(partes - 1)))}
              >
                <Minus className="h-4 w-4" />
              </Button>
              <Input
                id="dividir-partes"
                className="h-9 w-16 text-center tabular-nums"
                type="number"
                inputMode="numeric"
                min={MIN_PARTES}
                max={MAX_PARTES}
                step={1}
                value={partesTexto}
                disabled={busy}
                onChange={(e) => { if (/^\d{0,2}$/.test(e.target.value)) setPartesTexto(e.target.value); }}
                onBlur={() => setPartesTexto(String(partes))}
              />
              <Button
                type="button" variant="outline" size="icon" className="h-9 w-9 shrink-0" aria-label="Una parte más"
                disabled={busy || partes >= MAX_PARTES} onClick={() => setPartesTexto(String(acotarPartes(partes + 1)))}
              >
                <Plus className="h-4 w-4" />
              </Button>
            </div>
            <div className="space-y-0.5">
              <div className="flex items-baseline justify-between text-sm text-muted-foreground">
                <span>Cada uno:</span>
                <span className="tabular-nums">~{monto(totalFalta === undefined ? undefined : totalFalta / partes)}</span>
              </div>
              <div className="flex items-baseline justify-between">
                <span className="text-sm text-muted-foreground">Esta parte:</span>
                <span className="text-lg font-bold tabular-nums">{vacia ? '—' : monto(montoDe(aMapa(parte)))}</span>
              </div>
            </div>
            <Button type="button" className="w-full" disabled={busy || vacia || !!errorIgual} onClick={cobrarIgual}>
              Cobrar una parte
            </Button>
            {vacia ? (
              <p className="text-sm text-destructive" role="alert">Lo que falta no alcanza para dividirlo entre {partes}.</p>
            ) : errorIgual && (
              <p className="text-sm text-destructive" role="alert">{errorIgual}</p>
            )}
          </TabsContent>
        </Tabs>
      </DialogContent>
    </Dialog>
  );
}
