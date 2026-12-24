'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { ChevronDown } from 'lucide-react';
import { Card, CardContent } from '@/components/ui/card';
import { useModules } from '@/context/modules-provider';
import { habitacionesParaCargar } from '@/lib/restaurante-api';
import { habitacionDelPedido, mesasDelPedido, momentoDeCarga, rutaDelPedido } from '@/lib/restaurante';
import type { RestaurantOrder, RestaurantPlace } from '@/lib/types';

type Props = {
  branchId: string;
  /** Cargados sin nada por entregar (usePedidos). */
  orders: RestaurantOrder[];
  /** id del pedido → número de habitación. */
  habitaciones: Map<string, string>;
  places: RestaurantPlace[];
  now: number;
};

/** «Cargados a habitaciones», plegado: ya no hay nada que hacerles, pero desde aquí se abren
 *  para regresarlos al Restaurante. */
export function CargadosAHabitaciones({ branchId, orders, habitaciones, places, now }: Props) {
  const conHotel = useModules().isModuleEnabled('hotel');
  const [abierto, setAbierto] = useState(false);
  // Estadía → nombre del huésped. Solo de las habitaciones que la base deja ver (ocupadas y que
  // aceptan cargos, con Hotel encendido); de las demás queda el número.
  const [huespedes, setHuespedes] = useState<Map<string, string | null>>(new Map());

  useEffect(() => {
    if (!abierto || !conHotel) return;
    let viejo = false;
    void habitacionesParaCargar(branchId).then((r) => {
      // Si falla (sin permiso o sin internet) se deja lo que había.
      if (!viejo && r.ok) setHuespedes(new Map(r.data.map((h) => [h.stayId, h.huesped])));
    });
    return () => { viejo = true; };
  }, [abierto, conHotel, branchId, orders]);

  return (
    <section className="space-y-2">
      <h2>
        <button
          type="button"
          aria-expanded={abierto}
          onClick={() => setAbierto((a) => !a)}
          className="flex min-h-11 w-full items-center gap-1.5 text-left text-sm font-semibold text-muted-foreground hover:text-foreground"
        >
          <ChevronDown className={`h-4 w-4 shrink-0 transition-transform ${abierto ? '' : '-rotate-90'}`} />
          Cargados a habitaciones ({orders.length})
        </button>
      </h2>
      {abierto && (
        <Card>
          <CardContent className="divide-y p-0">
            {orders.map((o) => {
              const cuarto = habitacionDelPedido(o, habitaciones.get(o.id));
              const conNombre = !!o.hotelStayId && huespedes.has(o.hotelStayId);
              const mesa = mesasDelPedido(o, places);
              return (
                <Link key={o.id} href={rutaDelPedido(o.id)} className="flex items-center gap-3 p-3 hover:bg-muted/50 active:bg-muted">
                  <div className="w-12 shrink-0 text-center text-lg font-bold leading-none">#{o.number}</div>
                  <div className="min-w-0 flex-1">
                    <div className="truncate font-medium">
                      {cuarto}
                      {conNombre && ` · ${huespedes.get(o.hotelStayId!) || 'Sin nombre'}`}
                    </div>
                    <div className="truncate text-xs text-muted-foreground">
                      {[mesa, o.roomChargedAt && `Cargado ${momentoDeCarga(o.roomChargedAt, new Date(now))}`]
                        .filter(Boolean).join(' · ')}
                    </div>
                  </div>
                </Link>
              );
            })}
          </CardContent>
        </Card>
      )}
    </section>
  );
}
