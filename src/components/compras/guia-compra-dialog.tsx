'use client';

import { useState, type ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { useReglaDeCompra } from '@/hooks/use-comprobantes-compra';
import { useRecibeVehiculos } from '@/hooks/use-recibidos';
import { calcularPago, calcularRecibido, conceptoDe } from '@/lib/comprobante-compra';
import { formatCurrency } from '@/lib/utils';

type Punto = { titulo: string; texto: ReactNode };

/** Lo recibido como parte de pago de una venta. */
const DE_UNA_VENTA: Punto[] = [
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

/** Lo que se le compra o se le paga a una persona, en Gastos y en Cuentas por Pagar. */
const DE_UN_PAGO: Punto[] = [
  {
    titulo: 'Por qué lo emites tú',
    texto: 'Quien te limpia el local o te vende algo de su casa no puede darte una factura con NCF. El comprobante lo ' +
      'emite tu empresa, y con él ese pago entra al Formato 606.',
  },
  {
    titulo: 'Por qué pedimos la cédula',
    texto: 'El comprobante sale a nombre de esa persona. Sin la cédula solo se puede guardar «Sin comprobante».',
  },
  { titulo: 'Cuánto se le retiene', texto: <CuantoSeRetiene /> },
  {
    titulo: 'Si esa persona es contribuyente',
    texto: 'Le toca a ella darte su factura. Pídesela y anótala con «Me dio su factura».',
  },
  {
    titulo: 'Si quedó pendiente',
    texto: 'El pago ya está guardado. Búscalo con el filtro «Comprobante pendiente» y resuélvelo antes de fin de mes.',
  },
  {
    titulo: 'Si te equivocaste',
    texto: 'Con el comprobante hecho no se edita ni se elimina: se anula, y se registra de nuevo. Lo anulado queda a la vista.',
  },
];

const TRABAJO = 5000;

/** El ejemplo, con los ajustes de la empresa: si los cambia, cambia. */
function CuantoSeRetiene() {
  const { regla, retieneIsr, loading, sinLeer } = useReglaDeCompra();
  if (loading || sinLeer) return <>Depende de los ajustes de tu empresa. El cuadro te lo dice antes de guardar.</>;
  const p = calcularPago([TRABAJO], { regla, exento: false, tasa: retieneIsr ? conceptoDe('tecnico').tasa : 0, asumido: false });
  if (p.dgii === 0) return <>Con los ajustes de tu empresa no se le retiene nada: le pagas completo.</>;
  const partes = [p.itbis > 0 && `${formatCurrency(p.itbis)} de ITBIS`, p.isr > 0 && `${formatCurrency(p.isr)} de ISR`].filter(Boolean);
  return (
    <>
      Acuerdas {formatCurrency(TRABAJO)} por un trabajo técnico. Le pagas {formatCurrency(p.neto)} a la persona y{' '}
      {formatCurrency(p.dgii)} a la DGII ({partes.join(' y ')}). Te queda en {formatCurrency(p.total)}.
    </>
  );
}

const VEHICULO = 100000;

/** Los puntos de lo recibido, con el del ISR si la empresa recibe vehículos y lo retiene. */
function PuntosDeVenta() {
  const { aplica, regla, retieneIsr, isrRecibido, loading, sinLeer } = useReglaDeCompra();
  const recibeVehiculos = useRecibeVehiculos(aplica && retieneIsr);
  if (loading || sinLeer || !aplica || !retieneIsr || !recibeVehiculos || isrRecibido === 'no_retener') return <Lista puntos={DE_UNA_VENTA} />;
  const p = calcularRecibido(VEHICULO, { regla, exento: false, tasa: conceptoDe('matricula').tasa, isr: isrRecibido });
  const isr: Punto = {
    titulo: 'Si recibes un vehículo',
    texto: `Su comprobante lleva además ${conceptoDe('matricula').tasa} % de ISR. Por uno acordado en ${formatCurrency(VEHICULO)}, ` +
      `le reconoces ${formatCurrency(p.neto)} al cliente y le pagas ${formatCurrency(p.dgii)} a la DGII, ` +
      `${p.itbis > 0 ? `${formatCurrency(p.isr)} de ISR y ${formatCurrency(p.itbis)} de ITBIS` : 'todo de ISR'}.`,
  };
  return <Lista puntos={[...DE_UNA_VENTA.slice(0, 2), isr, ...DE_UNA_VENTA.slice(2)]} />;
}

function Lista({ puntos }: { puntos: Punto[] }) {
  return (
    <ol className="space-y-3">
      {puntos.map((p, i) => (
        <li key={p.titulo} className="flex gap-3">
          <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-muted text-xs font-semibold">{i + 1}</span>
          <div>
            <p className="text-sm font-medium">{p.titulo}</p>
            <p className="text-sm text-muted-foreground">{p.texto}</p>
          </div>
        </li>
      ))}
    </ol>
  );
}

/** «¿Qué es esto?»: el comprobante de compra explicado a quien lo usa. */
export function GuiaCompraDialog({ de = 'venta' }: { de?: 'venta' | 'pago' }) {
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
              {de === 'venta'
                ? 'Lo emite tu empresa cuando recibe un artículo de una persona que no es contribuyente.'
                : 'Lo emite tu empresa cuando le compra o le paga a una persona que no es contribuyente.'}
            </DialogDescription>
          </DialogHeader>
          {de === 'venta' ? <PuntosDeVenta /> : <Lista puntos={DE_UN_PAGO} />}
        </DialogContent>
      </Dialog>
    </>
  );
}
