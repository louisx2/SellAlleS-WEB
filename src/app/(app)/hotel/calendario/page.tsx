'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { CalendarPlus, ChevronLeft, ChevronRight, Lock } from 'lucide-react';
import { PageHeader } from '@/components/page-header';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { useAuth } from '@/context/auth-provider';
import { useBranches } from '@/context/branch-provider';
import { useHotel } from '@/hooks/use-hotel';
import { useIsMobile } from '@/hooks/use-mobile';
import { usePermission } from '@/hooks/use-permission';
import { usePeticiones } from '@/hooks/use-peticiones';
import { useReservas } from '@/hooks/use-reservas';
import { diaDe, diasDelCalendario, fechas, sumarDias } from '@/lib/hotel-reservas';
import { AvisoDeCarga } from '@/components/hotel/aviso-de-carga';
import { BloqueoDialog } from '@/components/hotel/bloqueo-dialog';
import { Calendario } from '@/components/hotel/calendario';
import { Peticiones } from '@/components/hotel/peticiones';
import { ReservaDialog } from '@/components/hotel/reserva-dialog';
import { useAhora } from '@/components/hotel/use-ahora';

// Se leen siempre 14 días: en el teléfono se ven los primeros 7, y girarlo no vuelve a leer.
const DIAS_QUE_SE_LEEN = 14;
const CADA_5_MINUTOS = 5 * 60_000;

type Dialogo = { vez: number; abierto: boolean } & ({ que: 'reserva'; roomId?: string; dia?: string } | { que: 'bloqueo' });

function CalendarioDeLaSucursal({ branchId }: { branchId: string }) {
  const hotel = useHotel(branchId);
  const { rooms, types, rates, reglas, settings, stays } = hotel;
  const { branches } = useBranches();
  const ver = usePermission('hotel', 'view');
  const crear = usePermission('hotel', 'create') && ver;
  const editar = usePermission('hotel', 'edit') && ver;
  const configurar = usePermission('hotel-config', 'edit');
  const movil = useIsMobile();
  const ahora = useAhora(60_000);
  const hoy = diaDe(ahora);
  const [desde, setDesde] = useState(hoy);
  const leidos = diasDelCalendario(desde, DIAS_QUE_SE_LEEN);
  const dias = movil ? leidos.slice(0, 7) : leidos;
  const datos = useReservas(branchId, desde, leidos[leidos.length - 1]);
  const peticiones = usePeticiones(branchId);
  const releerPeticiones = peticiones.reload;

  // Se queda puesto al cerrar (`abierto: false`) para que el diálogo se despida con su contenido;
  // `vez` lo monta de nuevo en cada apertura.
  const [dialogo, setDialogo] = useState<Dialogo | null>(null);
  const abrir = (d: { que: 'reserva'; roomId?: string; dia?: string } | { que: 'bloqueo' }) => {
    setDialogo((antes) => ({ ...d, vez: (antes?.vez ?? 0) + 1, abierto: true }));
    void hotel.reload(); // con los precios de ahora
  };
  const cerrar = () => setDialogo((d) => d && { ...d, abierto: false });
  const recargar = async () => { await Promise.all([datos.reload(), hotel.reload(), peticiones.reload()]); };

  // Un aviso en vivo se puede perder: como en el mapa, las peticiones se releen cada tanto y al volver el internet.
  useEffect(() => {
    const leer = () => { if (document.visibilityState === 'visible') void releerPeticiones(); };
    const t = setInterval(leer, CADA_5_MINUTOS);
    window.addEventListener('online', leer);
    return () => {
      clearInterval(t);
      window.removeEventListener('online', leer);
    };
  }, [releerPeticiones]);

  const error = hotel.error ?? datos.error;
  // Los ajustes llevan la sucursal solo cuando ya se leyó todo.
  if (settings.branchId !== branchId) {
    return hotel.error ? <AvisoDeCarga error={hotel.error} onReintentar={hotel.reload} /> : (
      <div className="space-y-3" aria-busy>
        <Skeleton className="h-9 w-full max-w-md" />
        <Skeleton className="h-64 w-full" />
      </div>
    );
  }

  const sucursal = branches.find((b) => b.id === branchId);
  const itbisIncluido = sucursal && !!sucursal.itbisIncluded;
  // En el mismo sitio con y sin habitaciones: así no se desmonta con un diálogo abierto.
  const arriba = (
    <>
      <AvisoDeCarga error={error} onReintentar={recargar} />
      <Peticiones
        datos={peticiones} branchId={branchId} rooms={rooms} types={types} rates={rates} reglas={reglas} ajustes={settings}
        itbisIncluido={itbisIncluido} puedeEditar={editar} onCambio={recargar}
      />
    </>
  );
  if (!rooms.some((h) => h.isActive)) {
    return (
      <div className="space-y-4">
        {arriba}
        <p className="text-sm text-muted-foreground">
          Todavía no hay habitaciones.{' '}
          {configurar
            ? <>Agrégalas en <Link href="/hotel/config" className="font-medium text-primary underline">Configuración de Hotel</Link>.</>
            : 'Un administrador las agrega en Configuración de Hotel.'}
        </p>
      </div>
    );
  }

  const rango = fechas(dias[0], dias[dias.length - 1]);
  return (
    <div className="space-y-4">
      {arriba}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="outline" size="sm" disabled={desde === hoy} onClick={() => setDesde(hoy)}>Hoy</Button>
          <Button variant="outline" size="icon" className="h-9 w-9" aria-label="Semana anterior" onClick={() => setDesde((d) => sumarDias(d, -7))}>
            <ChevronLeft />
          </Button>
          <Button variant="outline" size="icon" className="h-9 w-9" aria-label="Semana siguiente" onClick={() => setDesde((d) => sumarDias(d, 7))}>
            <ChevronRight />
          </Button>
          <p aria-live="polite" className="text-sm font-medium">{rango.replace(/^./, (l) => l.toUpperCase())}</p>
        </div>
        {(crear || editar) && (
          <div className="flex flex-wrap gap-2">
            {crear && <Button size="sm" onClick={() => abrir({ que: 'reserva' })}><CalendarPlus /> Nueva reserva</Button>}
            {editar && <Button size="sm" variant="outline" onClick={() => abrir({ que: 'bloqueo' })}><Lock /> Bloquear fechas</Button>}
          </div>
        )}
      </div>
      {datos.loading && <p role="status" className="text-sm text-muted-foreground">Cargando las reservas…</p>}

      <Calendario
        dias={dias} hoy={hoy} ahora={ahora} rooms={rooms} types={types}
        reservas={datos.reservas} bloqueos={datos.bloqueos} estadias={datos.estadias} enCasa={stays} ajustes={settings}
        puede={{ crear, editar }} onHueco={(roomId, dia) => abrir({ que: 'reserva', roomId, dia })} onCambio={recargar}
      />

      {dialogo && (dialogo.que === 'reserva' ? (
        <ReservaDialog
          key={dialogo.vez} open={dialogo.abierto} onClose={cerrar} modo="nueva" branchId={branchId}
          rooms={rooms} types={types} rates={rates} reglas={reglas} ajustes={settings} itbisIncluido={itbisIncluido}
          roomId={dialogo.roomId} dia={dialogo.dia} onGuardada={() => void recargar()}
        />
      ) : (
        <BloqueoDialog
          key={dialogo.vez} open={dialogo.abierto} onClose={cerrar} branchId={branchId} rooms={rooms} types={types}
          onHecho={() => void recargar()}
        />
      ))}
    </div>
  );
}

export default function CalendarioPage() {
  const { appUser } = useAuth();
  const branchId = appUser?.activeBranchId ?? '';
  // Las reservas llevan los datos de quien reserva: Limpieza no las ve.
  const recepcion = usePermission('hotel', 'view');

  return (
    <div>
      <PageHeader title="Reservas" />
      {!recepcion ? (
        <p className="text-sm text-muted-foreground">Tu rol no permite ver las reservas.</p>
      ) : !branchId ? (
        <p className="text-sm text-muted-foreground">Elige una sucursal para ver sus reservas.</p>
      ) : (
        // Al cambiar de sucursal se empieza de cero: ni la semana ni un diálogo abierto de la otra.
        <CalendarioDeLaSucursal key={branchId} branchId={branchId} />
      )}
    </div>
  );
}
