'use client';

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { Check, Link2, MessageSquare, Volume2, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import type { usePeticiones } from '@/hooks/use-peticiones';
import { useSonido } from '@/hooks/use-sonido';
import { useTicketProfile } from '@/hooks/use-ticket-profile';
import { cuando, enHoras, enNoches, propinaDeHotel } from '@/lib/hotel';
import { rechazarPeticion } from '@/lib/hotel-api';
import { totalConImpuestos } from '@/lib/hotel-enlace';
import {
  diaDe, estadoDeReserva, fechas, mensajeDePeticion, preciosDeReserva, rutaDeReserva, separarPeticiones,
} from '@/lib/hotel-reservas';
import { abrirWhatsAppConTexto } from '@/lib/receipt-sharing';
import { tiempoDeSolicitud } from '@/lib/restaurante-qr';
import { totalesPorLinea } from '@/lib/totales-venta';
import { formatCurrency } from '@/lib/utils';
import type { HotelRate, HotelRatePrice, HotelReservation, HotelRoom, HotelRoomType, HotelSettings } from '@/lib/types';
import { AvisoDeCarga } from './aviso-de-carga';
import { MotivoDeReserva } from './motivo-de-reserva';
import { ReservaDialog } from './reserva-dialog';
import { useAhora } from './use-ahora';

type Dialogo = { vez: number; abierto: boolean; que: 'confirmar' | 'rechazar'; peticion: HotelReservation };

/** La tarjeta «Por confirmar»: lo que los clientes piden por el enlace, con «Confirmar» y «Rechazar», y al
 *  final las que vencieron. Suena al llegar una nueva. Sin ninguna no se ve nada; el diálogo abierto
 *  sigue aunque su petición salga de la lista. */
export function Peticiones({ datos, branchId, rooms, types, rates, reglas, ajustes, itbisIncluido, puedeEditar, onCambio }: {
  datos: ReturnType<typeof usePeticiones>;
  branchId: string;
  rooms: HotelRoom[];
  types: HotelRoomType[];
  rates: HotelRate[];
  reglas: HotelRatePrice[];
  ajustes: HotelSettings;
  itbisIncluido: boolean | undefined;
  /** Confirmar y rechazar. Sin esto solo se ven. */
  puedeEditar: boolean;
  /** Vuelve a leer las habitaciones, las reservas y las peticiones. */
  onCambio: () => Promise<void>;
}) {
  const { peticiones, cargadaPara, error, reload } = datos;
  const ticket = useTicketProfile(branchId);
  const ahora = useAhora(30_000, peticiones);
  const { activo, pitar } = useSonido();
  const [dialogo, setDialogo] = useState<Dialogo | null>(null);

  // Suena solo por peticiones que no estaban en la carga anterior de esta sucursal: la primera carga
  // solo toma la foto de partida.
  const vistas = useRef<{ branch: string; ids: Set<string> } | null>(null);
  useEffect(() => {
    if (cargadaPara !== branchId) return;
    const antes = vistas.current;
    if (antes?.branch === branchId && peticiones.some((r) => !antes.ids.has(r.id))) pitar();
    vistas.current = { branch: branchId, ids: new Set(peticiones.map((r) => r.id)) };
  }, [peticiones, cargadaPara, branchId, pitar]);

  // Una tarifa creada después de leer el hotel: sin ella no salen ni el tipo ni el total. Se relee una vez por
  // cada una, aunque siga sin aparecer.
  const buscadas = useRef(new Set<string>());
  useEffect(() => {
    const faltan = peticiones.map((r) => r.rateId).filter((id) => !buscadas.current.has(id) && !rates.some((t) => t.id === id));
    if (faltan.length === 0) return;
    faltan.forEach((id) => buscadas.current.add(id));
    void onCambio();
  }, [peticiones, rates, onCambio]);

  const abrir = (que: Dialogo['que'], peticion: HotelReservation) => {
    setDialogo((d) => ({ vez: (d?.vez ?? 0) + 1, abierto: true, que, peticion }));
    void onCambio(); // con los precios y las habitaciones de ahora
  };
  const cerrar = () => setDialogo((d) => d && { ...d, abierto: false });

  const elDialogo = () => {
    if (!dialogo) return null;
    const { que, vez, abierto } = dialogo;
    const r = peticiones.find((x) => x.id === dialogo.peticion.id) ?? dialogo.peticion;
    return que === 'confirmar' ? (
      <ReservaDialog
        key={vez} open={abierto} onClose={cerrar} modo="confirmar" branchId={branchId} rooms={rooms} types={types} rates={rates}
        reglas={reglas} ajustes={ajustes} itbisIncluido={itbisIncluido} reserva={r} onGuardada={() => void onCambio()}
      />
    ) : (
      <MotivoDeReserva
        key={vez} open={abierto} onClose={cerrar} titulo={`Rechazar petición R-${r.number}`}
        descripcion="El cliente lo va a leer en su página." boton="Rechazar" obligatorio
        hacer={(motivo) => rechazarPeticion(r.id, motivo ?? '')} hecho={`Petición R-${r.number} rechazada`} onCambio={onCambio}
      />
    );
  };

  const fila = (r: HotelReservation) => {
    const tarifa = rates.find((t) => t.id === r.rateId);
    const estado = estadoDeReserva({ r, ahora, ajustes, ocupadaHasta: null });
    const visto = totalConImpuestos({
      precios: preciosDeReserva(r).precios, gravado: tarifa?.itbis, itbisIncluido, propina: propinaDeHotel(ajustes), totales: totalesPorLinea,
    });
    const pidio = [
      types.find((t) => t.id === tarifa?.roomTypeId)?.name,
      ...(r.kind === 'night'
        ? [fechas(diaDe(r.arrivesAt), diaDe(r.departsAt)), enNoches(r.nights ?? 1)]
        : [cuando(r.arrivesAt, ahora), enHoras(r.hours ?? 0)]),
      r.people != null && `${r.people} ${r.people === 1 ? 'persona' : 'personas'}`,
    ];
    return (
      <li key={r.id} className="flex flex-col gap-3 py-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0 flex-1 space-y-1 break-words text-sm">
          <p className="flex flex-wrap items-baseline gap-x-2">
            <Link
              href={rutaDeReserva(r.id)} prefetch={false}
              className="min-w-0 rounded-sm font-medium hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              {r.guestName}
            </Link>
            <span className="text-xs text-muted-foreground">{tiempoDeSolicitud(r.createdAt, ahora.getTime()).texto}</span>
            {estado.clave === 'vencida' && (
              <span className="text-xs font-semibold text-amber-700 dark:text-amber-400">{estado.texto}</span>
            )}
          </p>
          <p>{pidio.filter(Boolean).join(' · ')}</p>
          {visto && (
            <p>
              Total <span className="font-semibold">{formatCurrency(visto.total)}</span>
              {visto.incluye && <span className="text-xs text-muted-foreground"> ({visto.incluye})</span>}
            </p>
          )}
          {r.notes && <p className="whitespace-pre-line text-muted-foreground">Nota: {r.notes}</p>}
          {r.guestPhone && (
            <p className="flex flex-wrap items-center gap-x-2">
              {r.guestPhone}
              <Button
                variant="link" size="sm" className="px-0" aria-label={`Escribirle a ${r.guestName} por WhatsApp`}
                onClick={() => abrirWhatsAppConTexto(mensajeDePeticion({ negocio: ticket.name, r }), r.guestPhone)}
              >
                <MessageSquare /> WhatsApp
              </Button>
            </p>
          )}
        </div>
        {puedeEditar && (
          <div className="flex shrink-0 gap-2">
            <Button size="sm" onClick={() => abrir('confirmar', r)} aria-label={`Confirmar la petición R-${r.number}, ${r.guestName}`}>
              <Check /> Confirmar
            </Button>
            <Button
              size="sm" variant="outline" onClick={() => abrir('rechazar', r)} aria-label={`Rechazar la petición R-${r.number}, ${r.guestName}`}
            >
              <X /> Rechazar
            </Button>
          </div>
        )}
      </li>
    );
  };

  const { porConfirmar, vencidas } = separarPeticiones({ peticiones, ahora, ajustes });
  const lasVencidas = `Vencieron sin confirmar (${vencidas.length})`;

  return (
    <>
      <AvisoDeCarga error={error} onReintentar={reload} />
      {peticiones.length > 0 && (
        <Card className="border-amber-400">
          <CardContent className="space-y-2 p-3 sm:p-4">
            <div className="flex flex-wrap items-center gap-2">
              <Link2 aria-hidden className="h-4 w-4" />
              <h2 className="font-semibold">{porConfirmar.length > 0 ? `Por confirmar (${porConfirmar.length})` : lasVencidas}</h2>
              {!activo && (
                <span className="ml-auto inline-flex items-center gap-1 rounded-full bg-amber-100 px-3 py-1 text-xs font-medium text-amber-900">
                  <Volume2 aria-hidden className="h-3.5 w-3.5" /> Toca la pantalla para activar el sonido
                </span>
              )}
            </div>
            {porConfirmar.length > 0 && <ul className="divide-y">{porConfirmar.map(fila)}</ul>}
            {porConfirmar.length > 0 && vencidas.length > 0 && <h3 className="border-t pt-3 text-sm font-semibold">{lasVencidas}</h3>}
            {vencidas.length > 0 && <ul className="divide-y">{vencidas.map(fila)}</ul>}
          </CardContent>
        </Card>
      )}
      {elDialogo()}
    </>
  );
}
