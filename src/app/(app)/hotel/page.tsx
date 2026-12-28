'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { PageHeader } from '@/components/page-header';
import { Skeleton } from '@/components/ui/skeleton';
import { useAuth } from '@/context/auth-provider';
import { useBranches } from '@/context/branch-provider';
import { usePermission } from '@/hooks/use-permission';
import { useHotel } from '@/hooks/use-hotel';
import { usePeticiones } from '@/hooks/use-peticiones';
import { useReservas } from '@/hooks/use-reservas';
import { rutaDeEstadia, type AccionDeHabitacion } from '@/lib/hotel';
import { diaDe, sumarDias } from '@/lib/hotel-reservas';
import { AvisoDeCarga } from '@/components/hotel/aviso-de-carga';
import { usePuedeCobrarEstadias } from '@/components/hotel/cobrar';
import { EntradaDialog } from '@/components/hotel/entrada-dialog';
import { LleganHoy } from '@/components/hotel/llegan-hoy';
import { LimpiezaDialog } from '@/components/hotel/limpieza-dialog';
import { MapaHabitaciones } from '@/components/hotel/mapa-habitaciones';
import { Peticiones } from '@/components/hotel/peticiones';
import { SalidasPorCobrar } from '@/components/hotel/salidas-por-cobrar';
import { useAhora } from '@/components/hotel/use-ahora';

const CADA_5_MINUTOS = 5 * 60_000;

function HabitacionesDeLaSucursal({ branchId }: { branchId: string }) {
  const router = useRouter();
  const hotel = useHotel(branchId);
  const { rooms, types, rates, reglas, stays, saldos, settings, pedidaEn, reload } = hotel;
  // Desde ayer, por quien no ha llegado, y dos semanas adelante, para avisar al dar entrada.
  const hoy = diaDe(useAhora(60_000));
  const reservas = useReservas(branchId, sumarDias(hoy, -1), sumarDias(hoy, 14));
  const releerReservas = reservas.reload;
  const peticiones = usePeticiones(branchId);
  const releerPeticiones = peticiones.reload;
  const { branches } = useBranches();
  const ver = usePermission('hotel', 'view');
  const crear = usePermission('hotel', 'create') && ver;
  const editar = usePermission('hotel', 'edit');
  const limpiar = usePermission('hotel-housekeeping', 'edit');
  const configurar = usePermission('hotel-config', 'edit');
  const cobrar = usePuedeCobrarEstadias();
  const marcar = editar || limpiar; // lo que acepta hotel_marcar_habitacion

  // Se queda puesto al cerrar (`abierto: false`) para que el diálogo se despida con su contenido;
  // `vez` lo monta de nuevo en cada apertura.
  const [dialogo, setDialogo] = useState<{ vez: number; abierto: boolean; roomId: string; accion: AccionDeHabitacion } | null>(null);
  const room = dialogo && rooms.find((h) => h.id === dialogo.roomId);
  const cerrar = () => setDialogo((d) => d && { ...d, abierto: false });

  // El tiempo extra empieza a correr, y las tarifas y los ajustes cambian, sin avisar; y un aviso
  // en vivo se puede perder: con la pantalla a la vista se vuelve a leer cada tanto, y al volver
  // el internet. Al volver a la pantalla ya lo hace `useRealtimeReload`.
  useEffect(() => {
    const leer = () => { if (document.visibilityState === 'visible') { void reload(); void releerReservas(); void releerPeticiones(); } };
    const t = setInterval(leer, CADA_5_MINUTOS);
    window.addEventListener('online', leer);
    return () => {
      clearInterval(t);
      window.removeEventListener('online', leer);
    };
  }, [reload, releerReservas, releerPeticiones]);

  const tocar = useCallback((roomId: string, accion: AccionDeHabitacion, stayId?: string) => {
    if (accion === 'estadia') {
      if (stayId) router.push(rutaDeEstadia(stayId));
      return;
    }
    setDialogo((d) => ({ vez: (d?.vez ?? 0) + 1, abierto: true, roomId, accion }));
    // Con los precios y las reservas de ahora.
    if (accion === 'entrada') { void reload(); void releerReservas(); }
  }, [router, reload, releerReservas]);

  // Lo que se acaba de cambiar aquí no se toca hasta que el mapa lo vuelva a leer: con la red
  // lenta o caída, la habitación que se acaba de ocupar seguiría saliendo «Libre». Sirve cualquier
  // lectura pedida después del cambio; una que ya iba en camino, no.
  const [cambiadas, setCambiadas] = useState<ReadonlyMap<string, number>>(new Map());
  const actualizando = useMemo(
    () => new Set([...cambiadas].filter(([, cuando]) => pedidaEn < cuando).map(([id]) => id)),
    [cambiadas, pedidaEn],
  );
  const recargar = async () => { await Promise.all([reload(), releerReservas(), releerPeticiones()]); };
  const refrescar = (roomId: string) => {
    const cuando = performance.now();
    setCambiadas((m) => new Map(m).set(roomId, cuando));
    return recargar();
  };

  const aviso = <AvisoDeCarga error={hotel.error ?? reservas.error} onReintentar={recargar} />;
  // Los ajustes llevan la sucursal solo cuando ya se leyó todo.
  if (settings.branchId !== branchId) {
    return hotel.error ? aviso : (
      <div className="space-y-3" aria-busy>
        <Skeleton className="h-9 w-full max-w-md" />
        <Skeleton className="h-64 w-full" />
      </div>
    );
  }

  const sucursal = branches.find((b) => b.id === branchId);
  const itbisIncluido = sucursal && !!sucursal.itbisIncluded;
  return (
    <div className="space-y-4">
      {aviso}
      <SalidasPorCobrar porCobrar={hotel.porCobrar} puedeCobrar={cobrar} onCambio={() => void reload()} />
      <Peticiones
        datos={peticiones} branchId={branchId} rooms={rooms} types={types} rates={rates} reglas={reglas} ajustes={settings}
        itbisIncluido={itbisIncluido} puedeEditar={editar && ver} onCambio={recargar}
      />
      <LleganHoy
        datos={reservas} branchId={branchId} rooms={rooms} types={types} rates={rates} reglas={reglas} stays={stays} ajustes={settings}
        itbisIncluido={itbisIncluido} puede={{ crear, editar: editar && ver, cobrar }} onCambio={recargar}
      />
      {rooms.some((h) => h.isActive) ? (
        <MapaHabitaciones
          rooms={rooms} types={types} stays={stays} saldos={saldos} ajustes={settings}
          reservas={ver && !reservas.loading && !reservas.error ? reservas.reservas : undefined}
          puede={{ ver, crear, marcar }} actualizando={actualizando} onTocar={tocar}
        />
      ) : (
        <p className="text-sm text-muted-foreground">
          Todavía no hay habitaciones.{' '}
          {configurar
            ? <>Agrégalas en <Link href="/hotel/config" className="font-medium text-primary underline">Configuración de Hotel</Link>.</>
            : 'Un administrador las agrega en Configuración de Hotel.'}
        </p>
      )}

      {dialogo && room && (dialogo.accion === 'entrada' ? (
        <EntradaDialog
          key={dialogo.vez} open={dialogo.abierto} room={room} tipo={types.find((t) => t.id === room.typeId)}
          stayId={stays.get(room.id)?.id} alDia={!actualizando.has(room.id)}
          rates={rates} reglas={reglas} ajustes={settings} branchId={branchId}
          itbisIncluido={itbisIncluido} puede={{ cobrar, marcar, configurar }} tomadas={reservas}
          onClose={cerrar} onCambio={() => refrescar(room.id)}
        />
      ) : (
        <LimpiezaDialog
          key={dialogo.vez} open={dialogo.abierto} room={room} puede={{ marcar, configurar }}
          onClose={cerrar} onCambio={() => void refrescar(room.id)}
        />
      ))}
    </div>
  );
}

export default function HotelPage() {
  const { appUser } = useAuth();
  const branchId = appUser?.activeBranchId ?? '';
  const recepcion = usePermission('hotel', 'view');
  const limpieza = usePermission('hotel-housekeeping', 'view');

  return (
    <div>
      <PageHeader title="Habitaciones" />
      {!recepcion && !limpieza ? (
        <p className="text-sm text-muted-foreground">No tienes permiso para ver las habitaciones.</p>
      ) : !branchId ? (
        <p className="text-sm text-muted-foreground">Elige una sucursal para ver sus habitaciones.</p>
      ) : (
        // Al cambiar de sucursal se empieza de cero: ni filtros ni un diálogo abierto de la otra.
        <HabitacionesDeLaSucursal key={branchId} branchId={branchId} />
      )}
    </div>
  );
}
