'use client';

import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from '@/components/ui/dialog';
import { cargarAHabitacion, habitacionesParaCargar } from '@/lib/restaurante-api';
import { buscarHabitaciones, textoDeHabitacion, type HabitacionParaCargar } from '@/lib/restaurante';

type Props = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  branchId: string;
  orderId: string;
  orderNumber: number;
  /** Quedó cargado en esa habitación (el número). */
  onCargado: (habitacion: string) => void;
  /** La base no lo cargó: la pantalla de atrás puede estar vieja. */
  onFallo: () => void;
};

/** «Cargar a habitación»: se busca por número o nombre y se confirma. Si la base lo
 *  rechaza, el diálogo se queda abierto con su mensaje. */
export function CargarHabitacionDialog({ open, onOpenChange, branchId, orderId, orderNumber, onCargado, onFallo }: Props) {
  // null = cargando.
  const [lista, setLista] = useState<HabitacionParaCargar[] | null>(null);
  const [errorLista, setErrorLista] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busqueda, setBusqueda] = useState('');
  const [stayId, setStayId] = useState('');
  const [busy, setBusy] = useState(false);
  const [intento, setIntento] = useState(0);
  // Un toque doble no debe cargar dos veces (el estado `busy` llega tarde).
  const enCurso = useRef(false);

  useEffect(() => {
    if (!open) return;
    setBusqueda('');
    setStayId('');
    setError(null);
    setLista(null);
  }, [open]);

  // Las habitaciones se piden al abrir, y de nuevo si cargar falla (el huésped pudo salir).
  useEffect(() => {
    if (!open) return;
    let viejo = false;
    setErrorLista(null);
    void habitacionesParaCargar(branchId).then((r) => {
      if (viejo) return;
      if (r.ok) setLista(r.data); else setErrorLista(r.error);
    });
    return () => { viejo = true; };
  }, [open, branchId, intento]);

  const visibles = buscarHabitaciones(lista ?? [], busqueda);
  // Lo que la búsqueda esconde no se confirma.
  const elegida = visibles.find((h) => h.stayId === stayId);

  const cargar = async () => {
    if (!elegida || enCurso.current) return;
    enCurso.current = true;
    setBusy(true);
    setError(null);
    try {
      const r = await cargarAHabitacion(orderId, elegida.stayId);
      if (!r.ok) {
        setError(r.error);
        setIntento((n) => n + 1);
        onFallo();
        return;
      }
      onOpenChange(false);
      onCargado(elegida.habitacion);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      enCurso.current = false;
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(o) => !busy && onOpenChange(o)}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Cargar a habitación</DialogTitle>
          <DialogDescription>El pedido #{orderNumber} se cobra en recepción, con la cuenta del huésped.</DialogDescription>
        </DialogHeader>

        {errorLista ? (
          <div role="alert" className="flex flex-wrap items-center justify-between gap-2 text-sm text-destructive">
            <span>{errorLista}</span>
            <Button variant="outline" size="sm" onClick={() => setIntento((n) => n + 1)}>Reintentar</Button>
          </div>
        ) : lista === null ? (
          <p className="text-sm text-muted-foreground">Cargando habitaciones…</p>
        ) : lista.length === 0 ? (
          <p className="text-sm text-muted-foreground">No hay habitaciones ocupadas que acepten cargos.</p>
        ) : (
          <div className="space-y-2">
            <Input
              value={busqueda}
              onChange={(e) => setBusqueda(e.target.value)}
              placeholder="Número o nombre"
              aria-label="Buscar habitación por número o nombre"
              autoComplete="off"
            />
            {visibles.length === 0 ? (
              <p className="text-sm text-muted-foreground">Nada coincide con la búsqueda.</p>
            ) : (
              <div className="max-h-64 space-y-1 overflow-y-auto">
                {visibles.map((h) => (
                  <button
                    key={h.stayId}
                    type="button"
                    disabled={busy}
                    aria-pressed={h.stayId === stayId}
                    onClick={() => { setStayId(h.stayId); setError(null); }}
                    className={`flex min-h-11 w-full items-center rounded-md border px-3 py-2 text-left text-sm font-medium ${h.stayId === stayId ? 'border-primary bg-primary/10 text-primary' : 'hover:bg-muted'}`}
                  >
                    {textoDeHabitacion(h)}
                  </button>
                ))}
              </div>
            )}
          </div>
        )}

        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}

        <DialogFooter className="gap-2">
          <Button variant="outline" disabled={busy} onClick={() => onOpenChange(false)}>Cerrar</Button>
          <Button disabled={busy || !elegida} onClick={() => void cargar()}>
            {busy ? 'Cargando…' : elegida ? `Cargar a la ${elegida.habitacion}` : 'Cargar'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
