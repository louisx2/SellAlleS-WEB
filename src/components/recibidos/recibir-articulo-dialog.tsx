'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Camera, Trash } from 'lucide-react';
import { armarRecibido, type TextosDeRecibido, type TradeInDraft, type TradeInType } from '@/lib/parte-de-pago';
import { parseMonto } from '@/lib/motos';
import { CamposDeRecibido, GENERAL, TEXTOS_VACIOS } from './campos-recibido';
import { MAX_FOTOS_RECIBIDO } from './fotos-recibido';

/** Recibir un artículo en el cobro. No guarda nada: el artículo nace con la venta. */
export function RecibirArticuloDialog({ open, onOpenChange, tipos, onRecibir }: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  tipos: TradeInType[];
  onRecibir: (item: TradeInDraft) => void;
}) {
  const [textos, setTextos] = useState<TextosDeRecibido>(TEXTOS_VACIOS);
  // null = nadie lo ha elegido: vale el primer tipo activo, aunque los tipos lleguen después de abrir.
  const [elegido, setElegido] = useState<string | null>(null);
  const [fotos, setFotos] = useState<File[]>([]);
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    setTextos(TEXTOS_VACIOS); setElegido(null); setFotos([]); setError(null);
  }, [open]);

  const tipoId = elegido ?? tipos.find((t) => t.isActive)?.id ?? GENERAL;

  const vistas = useMemo(() => fotos.map((f) => URL.createObjectURL(f)), [fotos]);
  useEffect(() => () => vistas.forEach((v) => URL.revokeObjectURL(v)), [vistas]);

  const recibir = () => {
    const r = armarRecibido(textos, tipos.find((t) => t.id === tipoId), fotos, parseMonto);
    if (r.item) { onRecibir(r.item); onOpenChange(false); } else { setError(r.error); }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Recibir artículo</DialogTitle>
          <DialogDescription>
            Su valor se resta de lo que hay que cobrar. Queda en Recibidos, por revisar, hasta que lo pongas en venta.
          </DialogDescription>
        </DialogHeader>
        <CamposDeRecibido
          textos={textos} onChange={(t) => { setTextos(t); setError(null); }}
          tipoId={tipoId} onTipoChange={setElegido} tipos={tipos} conValor
        />
        <div className="space-y-2">
          {vistas.length > 0 && (
            <div className="grid grid-cols-4 gap-2">
              {vistas.map((v, i) => (
                <div key={v} className="relative aspect-square overflow-hidden rounded-md border bg-muted">
                  <img src={v} alt={`Foto ${i + 1}`} className="h-full w-full object-cover" />
                  <button
                    type="button" aria-label={`Quitar foto ${i + 1}`}
                    onClick={() => setFotos((x) => x.filter((_, j) => j !== i))}
                    className="absolute right-1 top-1 rounded bg-background/80 p-1 text-destructive"
                  >
                    <Trash className="h-3.5 w-3.5" />
                  </button>
                </div>
              ))}
            </div>
          )}
          <input
            ref={inputRef} type="file" accept="image/*" capture="environment" multiple className="hidden"
            onChange={(e) => {
              const nuevas = Array.from(e.target.files ?? []);
              e.target.value = '';
              setFotos((x) => [...x, ...nuevas].slice(0, MAX_FOTOS_RECIBIDO));
            }}
          />
          <Button type="button" variant="outline" size="sm" onClick={() => inputRef.current?.click()} disabled={fotos.length >= MAX_FOTOS_RECIBIDO}>
            <Camera className="mr-1 h-4 w-4" /> Agregar fotos
          </Button>
        </div>
        {error && <p className="text-sm text-destructive" role="alert">{error}</p>}
        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>Cancelar</Button>
          <Button type="button" onClick={recibir}>Recibir</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
