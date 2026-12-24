'use client';

import { useRef, useState } from 'react';
import Link from 'next/link';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import type { useReservas } from '@/hooks/use-reservas';
import { useToast } from '@/hooks/use-toast';
import { cuando } from '@/lib/hotel';
import { conLimite, textoDeError } from '@/lib/hotel-api';
import { enSuVentana, llegadasDeHoy, ocupadaHasta, rutaDeReserva } from '@/lib/hotel-reservas';
import { supabase } from '@/lib/supabase/client';
import { rowToCustomer } from '@/lib/supabase/mappers';
import { cn } from '@/lib/utils';
import type { Customer, HotelRate, HotelRatePrice, HotelReservation, HotelRoom, HotelRoomType, HotelSettings, HotelStay } from '@/lib/types';
import { EntradaDeReservaDialog } from './entrada-de-reserva-dialog';
import { ReservaDialog } from './reserva-dialog';
import { useAhora } from './use-ahora';

type Dialogo = { vez: number; abierto: boolean; que: 'entrada' | 'mover'; reserva: HotelReservation; cliente: Customer | null };

/** Las que llegan hoy o no han llegado, encima del mapa, con «Dar entrada» o «Mover». Sin ninguna
 *  no se ve nada; el diálogo abierto sigue aunque su reserva salga de la lista. */
export function LleganHoy({ datos, branchId, rooms, types, rates, reglas, stays, ajustes, itbisIncluido, puede, onCambio }: {
  datos: ReturnType<typeof useReservas>;
  branchId: string;
  rooms: HotelRoom[];
  types: HotelRoomType[];
  rates: HotelRate[];
  reglas: HotelRatePrice[];
  /** La estadía en casa de cada habitación, por `roomId`. */
  stays: Map<string, HotelStay>;
  ajustes: HotelSettings;
  itbisIncluido: boolean | undefined;
  puede: { crear: boolean; editar: boolean; cobrar: boolean };
  /** Vuelve a leer las habitaciones y las reservas. */
  onCambio: () => Promise<void>;
}) {
  const { toast } = useToast();
  const ahora = useAhora(30_000, datos.reservas);
  const [dialogo, setDialogo] = useState<Dialogo | null>(null);
  const [abriendo, setAbriendo] = useState<string | null>(null);
  const enCurso = useRef(false);

  const llegadas = llegadasDeHoy({
    reservas: datos.reservas, ahora, ajustes, ocupada: (roomId) => ocupadaHasta(stays.get(roomId), ahora),
  });
  const nombre = (r: HotelReservation) => rooms.find((h) => h.id === r.roomId)?.name ?? '';

  // Antes de abrir se lee a nombre de quién se factura: sin él, el diálogo diría «Consumidor final».
  const abrir = async (que: Dialogo['que'], reserva: HotelReservation) => {
    if (enCurso.current) return;
    enCurso.current = true;
    setAbriendo(reserva.id);
    let cliente: Customer | null = null;
    try {
      if (reserva.customerId) {
        const r = await conLimite(() => supabase.from('customers').select('*').eq('id', reserva.customerId!).maybeSingle());
        if (r.error) throw r.error;
        cliente = r.data ? rowToCustomer(r.data) : null;
      }
      setDialogo((d) => ({ vez: (d?.vez ?? 0) + 1, abierto: true, que, reserva, cliente }));
      void onCambio(); // con los precios y las habitaciones de ahora
    } catch (e: any) {
      toast({ title: 'No se pudo abrir la reserva', description: textoDeError({ message: e?.message ?? '' }), variant: 'destructive' });
    }
    enCurso.current = false;
    setAbriendo(null);
  };
  const cerrar = () => setDialogo((d) => d && { ...d, abierto: false });

  const elDialogo = () => {
    if (!dialogo) return null;
    const { que, vez, abierto, cliente } = dialogo;
    const vivo = datos.reservas.find((x) => x.id === dialogo.reserva.id);
    const r = vivo ?? dialogo.reserva;
    return que === 'entrada' ? (
      <EntradaDeReservaDialog
        key={vez} open={abierto} onClose={cerrar} reserva={r} roomName={nombre(r)}
        tarifa={rates.find((t) => t.id === r.rateId)} ajustes={ajustes} cliente={cliente} itbisIncluido={itbisIncluido}
        puedeCobrar={puede.cobrar} disponible={vivo ? vivo.status === 'confirmed' : datos.loading} onCambio={onCambio}
      />
    ) : (
      <ReservaDialog
        key={vez} open={abierto} onClose={cerrar} modo="mover" branchId={branchId} rooms={rooms} types={types} rates={rates}
        reglas={reglas} ajustes={ajustes} itbisIncluido={itbisIncluido} reserva={r} cliente={cliente} onGuardada={() => void onCambio()}
      />
    );
  };

  return (
    <>
      {llegadas.length > 0 && (
        <Card>
          <CardContent className="space-y-2 p-3 sm:p-4">
            <h2 className="font-semibold">Llegan hoy</h2>
            <ul className="divide-y">
              {llegadas.map(({ r, estado }) => {
                const entrar = puede.crear && enSuVentana({ r, ahora, ajustes })
                  && (estado.clave === 'llega-hoy' || estado.clave === 'no-ha-llegado');
                const mover = puede.editar && estado.clave === 'en-conflicto';
                return (
                  <li key={r.id} className="flex items-center justify-between gap-3 py-2">
                    <Link href={rutaDeReserva(r.id)} prefetch={false} className="min-w-0 flex-1 rounded-sm text-sm hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                      <span className="block break-words font-medium">Habitación {nombre(r)}: {r.guestName}</span>
                      <span className="block text-xs text-muted-foreground">
                        {cuando(r.arrivesAt, ahora).replace(/^./, (l) => l.toUpperCase())} ·{' '}
                        <span className={cn(
                          estado.clave === 'en-conflicto' && 'font-semibold text-red-700 dark:text-red-400',
                          estado.clave === 'no-ha-llegado' && 'font-semibold text-amber-700 dark:text-amber-400',
                        )}>{estado.texto}</span>
                      </span>
                    </Link>
                    {(entrar || mover) && (
                      <Button
                        size="sm" variant={mover ? 'outline' : 'default'} disabled={!!abriendo}
                        onClick={() => void abrir(mover ? 'mover' : 'entrada', r)}
                        aria-label={abriendo === r.id ? undefined : `${mover ? 'Mover' : 'Dar entrada a'} la reserva R-${r.number}, habitación ${nombre(r)}`}
                      >
                        {abriendo === r.id ? 'Abriendo…' : mover ? 'Mover' : 'Dar entrada'}
                      </Button>
                    )}
                  </li>
                );
              })}
            </ul>
          </CardContent>
        </Card>
      )}
      {elDialogo()}
    </>
  );
}
