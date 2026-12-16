'use client';

import { useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { useToast } from '@/hooks/use-toast';
import { rutaDeEstadia } from '@/lib/hotel';
import type { SaldoDeEstadia } from '@/lib/types';
import { abrirCobroDeEstadia } from './cobrar';

/** Las estadías que ya salieron y volvieron a deber porque se anuló una factura. Sin monto: el
 *  saldo va antes de impuestos y no sería el de la factura. */
export function SalidasPorCobrar({ porCobrar, puedeCobrar, onCambio }: {
  porCobrar: SaldoDeEstadia[];
  puedeCobrar: boolean;
  onCambio: () => void;
}) {
  const router = useRouter();
  const { toast } = useToast();
  const [abriendo, setAbriendo] = useState<string | null>(null);
  const enCurso = useRef(false);
  if (porCobrar.length === 0) return null;

  const cobrar = async (stayId: string) => {
    if (enCurso.current) return;
    enCurso.current = true;
    setAbriendo(stayId);
    const r = await abrirCobroDeEstadia(stayId);
    if (r.ok) { router.push('/pos'); return; }
    enCurso.current = false;
    setAbriendo(null);
    toast({ title: 'No se pudo abrir el cobro', description: r.error, variant: 'destructive' });
    onCambio();
  };

  return (
    <Card className="border-amber-500">
      <CardContent className="space-y-2 p-3 sm:p-4">
        <div>
          <h2 className="font-semibold">Salidas por cobrar</h2>
          <p className="text-sm text-muted-foreground">Ya salieron, pero se anuló una factura suya y falta cobrar.</p>
        </div>
        <ul className="divide-y">
          {porCobrar.map((s) => (
            <li key={s.stayId} className="flex items-center justify-between gap-3 py-2">
              <Link href={rutaDeEstadia(s.stayId)} prefetch={false} className="min-w-0 flex-1 rounded-sm text-sm hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                <span className="block break-words font-medium">Habitación {s.roomName}{s.guestName && `: ${s.guestName}`}</span>
                <span className="block text-xs text-muted-foreground">Estadía #{s.number}</span>
              </Link>
              {puedeCobrar && (
                <Button
                  size="sm" disabled={!!abriendo} onClick={() => void cobrar(s.stayId)}
                  aria-label={abriendo === s.stayId ? undefined : `Cobrar la habitación ${s.roomName}, estadía ${s.number}`}
                >
                  {abriendo === s.stayId ? 'Abriendo…' : 'Cobrar'}
                </Button>
              )}
            </li>
          ))}
        </ul>
      </CardContent>
    </Card>
  );
}
