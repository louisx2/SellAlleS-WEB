'use client';

import { useState } from 'react';
import { thumbUrl } from '@/components/products/product-image';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { cuando } from '@/lib/hotel';
import {
  depositoConImpuestos, lineasDelEnlace, loQueIncluye, type HotelDelEnlace, type OpcionDelEnlace, type TipoDelEnlace,
} from '@/lib/hotel-enlace';
import { totalesPorLinea } from '@/lib/totales-venta';
import { formatCurrency } from '@/lib/utils';

/** Cuánto cuesta y de cuándo a cuándo es: igual en la tarifa, en lo que se va a pedir y en lo ya
 *  pedido. El total es el del POS, con impuestos; las horas, las de RD. */
export function Detalle({ de, hotel }: {
  de: Pick<OpcionDelEnlace, 'precios' | 'gravado' | 'llega' | 'sale'>; hotel: HotelDelEnlace;
}) {
  const { total } = totalesPorLinea(lineasDelEnlace(de.precios, de.gravado, hotel.propina), { itbisIncluido: hotel.itbisIncluido });
  const incluye = loQueIncluye(de.gravado, hotel.propina);
  const ahora = new Date();
  return (
    <div className="text-sm text-slate-600">
      <p>Total: <span className="text-lg font-semibold text-slate-900">{formatCurrency(total)}</span></p>
      {incluye && <p>{incluye}</p>}
      <p className="mt-1">Entrada: {cuando(new Date(de.llega), ahora)}</p>
      <p>Salida: {cuando(new Date(de.sale), ahora)}</p>
    </div>
  );
}

/** El depósito como lo cobra la caja, con impuestos, para ponerlo junto al total; '' si no lleva. */
export function textoDelDeposito({ deposito, gravado }: Pick<OpcionDelEnlace, 'deposito' | 'gravado'>, hotel: HotelDelEnlace): string {
  const monto = deposito
    ? depositoConImpuestos({ deposito, gravado, itbisIncluido: hotel.itbisIncluido, propina: hotel.propina, totales: totalesPorLinea })
    : null;
  return monto === null ? '' : formatCurrency(monto);
}

function FotoGrande({ url, alt }: { url: string; alt: string }) {
  const [rota, setRota] = useState(false);
  return rota
    ? <p className="py-12 text-center text-sm text-slate-600">No se pudo cargar esta foto.</p>
    : <img src={url} alt={alt} onError={() => setRota(true)} className="max-h-[65vh] min-h-32 w-full rounded-lg bg-slate-100 object-contain" />;
}

/** Las fotos en una tira que se desliza; al tocar una, se ve grande. */
function Fotos({ fotos, nombre }: { fotos: string[]; nombre: string }) {
  // Cuántas veces falló cada una: sin miniatura se prueba con la grande, y si tampoco carga, se quita.
  const [fallos, setFallos] = useState<Record<string, number>>({});
  const [abierta, setAbierta] = useState(false);
  const [cual, setCual] = useState(0);
  const buenas = fotos.filter((f) => (fallos[f] ?? 0) < 2);
  if (buenas.length === 0) return null;

  const i = Math.min(cual, buenas.length - 1);
  const mover = (pasos: number) => setCual((i + pasos + buenas.length) % buenas.length);
  const fallo = (f: string) =>
    setFallos((antes) => ({ ...antes, [f]: (antes[f] ?? 0) + (thumbUrl(f) === f ? 2 : 1) }));

  return (
    <>
      <ul className="-mx-4 flex gap-2 overflow-x-auto px-4 pb-2">
        {buenas.map((f, n) => (
          <li key={f} className="shrink-0">
            <button type="button" onClick={() => { setCual(n); setAbierta(true); }} aria-label={`Ver grande la foto ${n + 1} de ${nombre}`}
              className="block overflow-hidden rounded-lg bg-slate-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2">
              <img src={fallos[f] ? f : thumbUrl(f)} alt="" loading="lazy" decoding="async" onError={() => fallo(f)} className="h-28 w-40 object-cover" />
            </button>
          </li>
        ))}
      </ul>
      <Dialog open={abierta} onOpenChange={setAbierta}>
        <DialogContent className="max-h-[90vh] gap-3 overflow-y-auto p-4">
          <DialogHeader>
            <DialogTitle className="px-6 leading-snug">{nombre}</DialogTitle>
            <DialogDescription>Foto {i + 1} de {buenas.length}</DialogDescription>
          </DialogHeader>
          <FotoGrande key={buenas[i]} url={buenas[i]} alt={`${nombre}, foto ${i + 1}`} />
          {buenas.length > 1 && (
            <div className="grid grid-cols-2 gap-2">
              <Button type="button" variant="outline" className="h-12 bg-white" onClick={() => mover(-1)}>Anterior</Button>
              <Button type="button" variant="outline" className="h-12 bg-white" onClick={() => mover(1)}>Siguiente</Button>
            </div>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}

/** Un tipo de habitación con algo libre: sus fotos y una tarjeta por cada tarifa que se puede pedir. */
export function TipoLibre({ tipo, hotel, escogida, quieto, onEscoger }: {
  tipo: TipoDelEnlace; hotel: HotelDelEnlace; escogida: string; quieto: boolean; onEscoger: (rateId: string) => void;
}) {
  return (
    <li className="space-y-3 rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
      <Fotos fotos={tipo.fotos} nombre={tipo.nombre} />
      <div className="break-words">
        <h3 className="text-lg font-semibold">{tipo.nombre}</h3>
        {tipo.capacidad != null && <p className="text-sm text-slate-600">Caben {tipo.capacidad}</p>}
        {tipo.descripcion && <p className="mt-1 whitespace-pre-line text-sm text-slate-600">{tipo.descripcion}</p>}
      </div>
      <ul className="space-y-3">
        {tipo.opciones.map((o) => {
          const esta = o.rateId === escogida;
          const deposito = textoDelDeposito(o, hotel);
          return (
            <li key={o.rateId} className={`space-y-2 rounded-lg border p-3 ${esta ? 'border-primary' : 'border-slate-200'}`}>
              <p className="break-words font-medium">{o.tarifa}</p>
              <Detalle de={o} hotel={hotel} />
              {deposito && <p className="text-sm text-slate-600">El hotel pide un depósito de {deposito} para confirmarla.</p>}
              <Button type="button" variant={esta ? 'default' : 'outline'} className={`h-12 w-full ${esta ? '' : 'bg-white'}`} disabled={quieto} aria-pressed={esta}
                onClick={() => onEscoger(o.rateId)}>
                {esta ? 'Escogida' : 'Escoger'}<span className="sr-only">: {tipo.nombre}, {o.tarifa}</span>
              </Button>
            </li>
          );
        })}
      </ul>
    </li>
  );
}
