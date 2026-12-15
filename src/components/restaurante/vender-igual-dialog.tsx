'use client';

import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';

type Props = {
  /** El mensaje de la base (o del POS). Con null el diálogo está cerrado. */
  mensaje: string | null;
  onVender: () => void;
  onCancel: () => void;
};

/** «¿Vender igual?»: un ingrediente no alcanza; el usuario decide si sigue. Va como hermano de otros diálogos, nunca dentro. */
export function VenderIgualDialog({ mensaje, onVender, onCancel }: Props) {
  return (
    <Dialog open={mensaje !== null} onOpenChange={(o) => { if (!o) onCancel(); }}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>¿Vender igual?</DialogTitle>
          <DialogDescription>{mensaje}</DialogDescription>
        </DialogHeader>
        <DialogFooter className="gap-2 sm:gap-0">
          <Button type="button" variant="outline" onClick={onCancel}>No</Button>
          <Button type="button" onClick={onVender}>Vender igual</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
