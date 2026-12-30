'use client';

import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';

const PUNTOS: { titulo: string; texto: string }[] = [
  {
    titulo: 'Son dos comprobantes',
    texto: 'Vendes algo de RD$20,000 y recibes un usado de RD$8,000. La factura de tu venta sale por RD$20,000. ' +
      'El comprobante de compra respalda los RD$8,000 que le reconociste.',
  },
  {
    titulo: 'Por qué pedimos la cédula',
    texto: 'El comprobante sale a nombre de quien entrega el artículo. Sin la cédula no se puede recibir.',
  },
  {
    titulo: 'Si esa persona es contribuyente',
    texto: 'Le toca a ella darte su factura, y aquí no se emite nada. Pídesela.',
  },
  {
    titulo: 'Si quedó pendiente',
    texto: 'La venta ya está cobrada. Busca el artículo en Recibidos, con el filtro «Comprobante pendiente», y resuélvelo antes de fin de mes.',
  },
  {
    titulo: 'Si anulas la venta',
    texto: 'Cuando el artículo vuelve al cliente, el comprobante se anula solo. Si lo emitiste fuera de SellAlleS, ' +
      'anúlalo allá y anota aquí el número de la nota de crédito.',
  },
];

/** «¿Qué es esto?»: el comprobante de compra explicado a quien cobra. */
export function GuiaCompraDialog() {
  const [abierta, setAbierta] = useState(false);
  return (
    <>
      <Button type="button" variant="link" size="sm" className="h-auto p-0 text-xs" onClick={() => setAbierta(true)}>
        ¿Qué es esto?
      </Button>
      <Dialog open={abierta} onOpenChange={setAbierta}>
        <DialogContent className="max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>El comprobante de compra</DialogTitle>
            <DialogDescription>
              Lo emite tu empresa cuando recibe un artículo de una persona que no es contribuyente.
            </DialogDescription>
          </DialogHeader>
          <ol className="space-y-3">
            {PUNTOS.map((p, i) => (
              <li key={p.titulo} className="flex gap-3">
                <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-muted text-xs font-semibold">{i + 1}</span>
                <div>
                  <p className="text-sm font-medium">{p.titulo}</p>
                  <p className="text-sm text-muted-foreground">{p.texto}</p>
                </div>
              </li>
            ))}
          </ol>
        </DialogContent>
      </Dialog>
    </>
  );
}
