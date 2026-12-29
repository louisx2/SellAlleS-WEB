'use client';

import { useEffect, useState } from 'react';
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';

export function DescartarDialog({ nombre, open, onOpenChange, onDescartar }: {
  nombre: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onDescartar: (motivo: string) => Promise<unknown>;
}) {
  const [motivo, setMotivo] = useState('');
  const [guardando, setGuardando] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { if (open) { setMotivo(''); setError(null); } }, [open]);

  const descartar = async () => {
    setGuardando(true);
    setError(null);
    try { await onDescartar(motivo); onOpenChange(false); }
    catch (e: any) { setError(e?.message ?? 'Inténtalo de nuevo.'); }
    finally { setGuardando(false); }
  };

  return (
    <Dialog open={open} onOpenChange={(v) => !guardando && onOpenChange(v)}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Descartar «{nombre}»</DialogTitle>
          <DialogDescription>No entra al inventario y no crea un gasto. No se puede deshacer.</DialogDescription>
        </DialogHeader>
        <div className="grid gap-1.5">
          <Label htmlFor="descartar-motivo">Motivo</Label>
          <Textarea id="descartar-motivo" rows={2} value={motivo} onChange={(e) => setMotivo(e.target.value)} placeholder="Ej: no enciende, se usó para piezas" />
          {error && <p className="text-sm text-destructive" role="alert">{error}</p>}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={guardando}>Cancelar</Button>
          <Button variant="destructive" onClick={descartar} disabled={guardando || !motivo.trim()}>{guardando ? 'Guardando…' : 'Descartar'}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
