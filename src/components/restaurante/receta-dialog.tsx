'use client';

import { useEffect, useMemo, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Trash } from 'lucide-react';
import { useProducts } from '@/context/product-provider';
import { useToast } from '@/hooks/use-toast';
import { useReceta, type DestinoReceta } from '@/hooks/use-recetas';
import { guardarReceta } from '@/lib/restaurante-api';
import { costoDeReceta } from '@/lib/recetas';
import { getUnit } from '@/lib/units';
import { formatCurrency } from '@/lib/utils';

type Fila = { ingredienteId: string; nombre: string; unidad: string; costo: number; archivado: boolean; cantidad: string };

type Props = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  branchId: string;
  destino: DestinoReceta | null;
  titulo: string;
  /** El plato dueño de la receta (para no ofrecerlo como su propio ingrediente). */
  platoId?: string;
  onSaved?: () => void;
};

const CANTIDAD_OK = /^\d+(\.\d{1,3})?$/;

export function RecetaDialog({ open, onOpenChange, branchId, destino, titulo, platoId, onSaved }: Props) {
  const { toast } = useToast();
  const { products, reload: recargarProductos } = useProducts();
  const { lineas, loading, error: errorCarga } = useReceta(open ? destino : null);
  const [filas, setFilas] = useState<Fila[]>([]);
  const [busqueda, setBusqueda] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const esPlato = !!destino && 'productId' in destino;
  const duenoId = platoId ?? (destino && 'productId' in destino ? destino.productId : '');

  useEffect(() => {
    if (!open) return;
    setFilas(lineas.map((l) => ({ ...l, cantidad: String(l.cantidad) })));
    setError('');
    setBusqueda('');
  }, [open, lineas]);

  const candidatos = useMemo(() => {
    const q = busqueda.trim().toLowerCase();
    if (!q) return [];
    const usados = new Set(filas.map((f) => f.ingredienteId));
    return products
      .filter((p) =>
        (!p.branchId || p.branchId === branchId) && p.tracksStock !== false && p.id !== duenoId && !usados.has(p.id) &&
        (p.name.toLowerCase().includes(q) || p.code.toLowerCase().includes(q)))
      .slice(0, 8);
  }, [products, busqueda, filas, branchId, duenoId]);

  const costo = costoDeReceta(filas.map((f) => ({ cantidad: Number(f.cantidad) || 0, costo: f.costo })));

  const agregar = (p: (typeof products)[number]) => {
    setFilas((fs) => [...fs, { ingredienteId: p.id, nombre: p.name, unidad: p.unit, costo: p.cost, archivado: false, cantidad: '' }]);
    setBusqueda('');
  };

  const guardar = async (quitar: boolean) => {
    if (!destino) return;
    if (!quitar) {
      const mala = filas.find((f) => !CANTIDAD_OK.test(f.cantidad.trim()) || Number(f.cantidad) <= 0);
      if (mala) { setError(`La cantidad de «${mala.nombre}» debe ser mayor que cero, con hasta 3 decimales.`); return; }
    }
    setBusy(true);
    setError('');
    const r = await guardarReceta(destino, quitar ? [] : filas.map((f) => ({ ingredienteId: f.ingredienteId, cantidad: Number(f.cantidad) })));
    setBusy(false);
    if (!r.ok) { setError(r.error); return; }
    void recargarProductos();
    toast({ title: quitar ? 'Receta quitada' : 'Receta guardada' });
    onSaved?.();
    onOpenChange(false);
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] max-w-xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Receta de {titulo}</DialogTitle>
          <DialogDescription>
            {esPlato
              ? 'Al guardar, el plato deja de manejar existencias propias: bajan sus ingredientes.'
              : 'Lo que baja del inventario cada vez que se elige esta opción.'}
          </DialogDescription>
        </DialogHeader>

        {loading && filas.length === 0 && <p className="text-sm text-muted-foreground">Cargando…</p>}
        <div className="space-y-2">
          {filas.map((f, i) => (
            <div key={f.ingredienteId} className="flex items-center gap-2 rounded border p-2 text-sm">
              <div className="min-w-0 flex-1">
                <span className="font-medium">{f.nombre}</span>
                {f.archivado && <span className="ml-2 rounded bg-muted px-1.5 py-0.5 text-xs text-muted-foreground">archivado</span>}
              </div>
              <Input
                type="number" min="0" step="0.001" inputMode="decimal" className="w-28" aria-label={`Cantidad de ${f.nombre}`}
                value={f.cantidad}
                onChange={(e) => setFilas((fs) => fs.map((x, j) => (j === i ? { ...x, cantidad: e.target.value } : x)))}
              />
              <span className="w-10 text-xs text-muted-foreground">{getUnit(f.unidad).short}</span>
              <Button variant="ghost" size="icon" className="text-destructive" aria-label={`Quitar ${f.nombre}`} onClick={() => setFilas((fs) => fs.filter((_, j) => j !== i))}>
                <Trash className="h-4 w-4" />
              </Button>
            </div>
          ))}
        </div>

        <div className="space-y-1">
          <Input placeholder="Agregar ingrediente: buscar por nombre o código" value={busqueda} onChange={(e) => setBusqueda(e.target.value)} />
          {candidatos.map((p) => (
            <button key={p.id} type="button" className="flex w-full items-center justify-between rounded border p-2 text-left text-sm hover:bg-muted" onClick={() => agregar(p)}>
              <span>{p.name}</span>
              <span className="text-xs text-muted-foreground">{getUnit(p.unit).short}</span>
            </button>
          ))}
          {busqueda.trim() && candidatos.length === 0 && <p className="text-xs text-muted-foreground">Ningún artículo con existencias coincide.</p>}
        </div>

        <p className="text-sm font-medium">Costo según receta: {formatCurrency(costo)}</p>
        {(error || errorCarga) && <p role="alert" className="text-sm font-medium text-destructive">{error || `No se pudo leer la receta: ${errorCarga}`}</p>}

        <DialogFooter className="gap-2 sm:justify-between">
          <Button variant="outline" className="text-destructive" disabled={busy || !!errorCarga || (lineas.length === 0 && filas.length === 0)} onClick={() => guardar(true)}>Quitar receta</Button>
          <Button disabled={busy || !!errorCarga || filas.length === 0} onClick={() => guardar(false)}>Guardar receta</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
