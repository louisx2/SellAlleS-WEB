'use client';

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { ArrowLeft } from 'lucide-react';
import { PageHeader } from '@/components/page-header';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { useAuth } from '@/context/auth-provider';
import { useBranches } from '@/context/branch-provider';
import { useModules } from '@/context/modules-provider';
import { useCuenta, useHotel } from '@/hooks/use-hotel';
import { usePermission } from '@/hooks/use-permission';
import { useToast } from '@/hooks/use-toast';
import { ESTADIA_NO_ENCONTRADA, accionesDeEstadia, masImpuestos, nombreDePiso, propinaDeHotel, type AccionDeEstadia } from '@/lib/hotel';
import { aceptaCargos } from '@/lib/hotel-api';
import { formatCurrency, isUuid } from '@/lib/utils';
import { AccionesEstadia } from '@/components/hotel/acciones-estadia';
import { AgregarProductoDialog } from '@/components/hotel/agregar-producto-dialog';
import { AvisoDeCarga } from '@/components/hotel/aviso-de-carga';
import { CambiarDialog } from '@/components/hotel/cambiar-dialog';
import type { PropsDeCambio } from '@/components/hotel/cambio';
import { totalesDePendientes, useCobrar, usePuedeCobrarEstadias } from '@/components/hotel/cobrar';
import { CuentaEstadia } from '@/components/hotel/cuenta-estadia';
import { EncabezadoEstadia } from '@/components/hotel/encabezado-estadia';
import { HistorialEstadia } from '@/components/hotel/historial-estadia';
import { HuespedDialog } from '@/components/hotel/huesped-dialog';
import { RebajaDialog } from '@/components/hotel/rebaja-dialog';
import { SalidaDialog } from '@/components/hotel/salida-dialog';
import { TiempoDialog } from '@/components/hotel/tiempo-dialog';

const AlMapa = () => (
  <Button variant="outline" size="sm" asChild><Link href="/hotel" prefetch={false}><ArrowLeft /> Habitaciones</Link></Button>
);

/** No hay estadía que enseñar: se dice por qué, con la vuelta al mapa. */
const SinEstadia = ({ children }: { children: React.ReactNode }) => (
  <div>
    <PageHeader title="Estadía" />
    <div className="space-y-3">
      <p className="text-sm text-muted-foreground">{children}</p>
      <AlMapa />
    </div>
  </div>
);

const NoEsta = () => (
  <SinEstadia>No encontramos esa estadía. Puede que sea de otra sucursal o que el enlace esté incompleto.</SinEstadia>
);

type Dialogo = { vez: number; abierto: boolean; accion: AccionDeEstadia; chargeId?: string; cuantas?: number };

/** `abrirSalida`: se vuelve del POS después de cobrar desde «Dar salida» (`&salida=1`); al tener
 *  la cuenta de ahora se abre otra vez la salida, para terminarla con un toque. */
function LaEstadia({ stayId, branchId, abrirSalida }: { stayId: string; branchId: string; abrirSalida: boolean }) {
  const router = useRouter();
  const hotel = useHotel(branchId);
  const lectura = useCuenta(stayId);
  const { branches } = useBranches();
  const { isModuleEnabled } = useModules();
  const editar = usePermission('hotel', 'edit');
  const bajar = usePermission('hotel-void', 'edit');
  const cobrar = usePuedeCobrarEstadias();
  const verVentas = usePermission('sales', 'view') && isModuleEnabled('sales');
  const conRestaurante = isModuleEnabled('restaurant');
  const verPedidos = usePermission('restaurant', 'view') && conRestaurante;
  const { toast } = useToast();
  // Mientras se guarda el interruptor «No acepta cargos».
  const [guardando, setGuardando] = useState(false);

  // Se queda puesto al cerrar (`abierto: false`) para que el diálogo se despida con su contenido;
  // `vez` lo monta de nuevo en cada apertura.
  const [dialogo, setDialogo] = useState<Dialogo | null>(null);
  // Después de un cambio nada se toca hasta volver a leer: lo que se ve es de antes, y un segundo
  // toque sobre eso agregaría otra noche.
  const [cambiadaEn, setCambiadaEn] = useState(0);

  const estadia = lectura.datos;
  const recargar = async () => { await Promise.all([lectura.reload(), hotel.reload()]); };
  const releer = () => { setCambiadaEn(performance.now()); return recargar(); };
  // Uno solo para la cuenta y para «Dar salida»: mientras se abre, lo demás se apaga. Un cambio en
  // esos segundos dejaría viejo el carrito que se está abriendo.
  const cobro = useCobrar(stayId, () => void releer());
  const error = lectura.error ?? hotel.error;

  // Una sola vez, y sin la marca en el enlace: recargar la página no vuelve a abrirla. Si la salida
  // ya no se puede dar (otra caja la dio, o falta algo por cobrar y no hay permiso), no se abre.
  const salidaPedida = useRef(abrirSalida);
  const listaParaSalir = !!estadia && estadia.stay.branchId === branchId && hotel.settings.branchId === branchId;
  useEffect(() => {
    if (!salidaPedida.current || !listaParaSalir || !estadia) return;
    salidaPedida.current = false;
    router.replace(`/hotel/estadia?id=${stayId}`);
    if (accionesDeEstadia(estadia.stay, estadia.cuenta, { editar, cobrar, bajar }).has('salida')) {
      setDialogo((d) => ({ vez: (d?.vez ?? 0) + 1, abierto: true, accion: 'salida' }));
    }
  }, [listaParaSalir, estadia, stayId, router, editar, cobrar, bajar]);

  if (!estadia && lectura.error?.includes(ESTADIA_NO_ENCONTRADA)) {
    return <NoEsta />;
  }
  if (estadia && estadia.stay.branchId !== branchId) {
    const suya = branches.find((b) => b.id === estadia.stay.branchId)?.name;
    return <SinEstadia>Esta estadía es de otra sucursal{suya && ` (${suya})`}. Para verla, cámbiate a esa sucursal.</SinEstadia>;
  }
  const { settings, rooms, types, rates, reglas } = hotel;
  // Los ajustes llevan la sucursal solo cuando ya se leyó todo.
  if (!estadia || settings.branchId !== branchId) {
    return (
      <div>
        <PageHeader title="Estadía"><AlMapa /></PageHeader>
        {error ? <AvisoDeCarga error={error} onReintentar={recargar} /> : (
          <div className="space-y-3" aria-busy>
            <Skeleton className="h-28 w-full" />
            <Skeleton className="h-64 w-full" />
          </div>
        )}
      </div>
    );
  }

  const { stay, cuenta } = estadia;
  const room = rooms.find((h) => h.id === stay.roomId);
  const roomName = room?.name ?? '';
  const sucursal = branches.find((b) => b.id === branchId);
  const itbisIncluido = sucursal && !!sucursal.itbisIncluded;
  // El ITBIS de la habitación y del tiempo extra es el del artículo de su tarifa.
  const propina = propinaDeHotel(settings);
  const mas = masImpuestos(itbisIncluido, rates.find((t) => t.id === stay.rateId)?.itbis, propina);
  // La cuenta y el historial no son de una sola tarifa: dicen lo que se les suma a los precios.
  const sumados = masImpuestos(itbisIncluido, true, propina);
  const total = itbisIncluido === undefined ? null : totalesDePendientes(cuenta.pending, estadia.productos, estadia.cliente, itbisIncluido);
  const falta = total && formatCurrency(total.total);

  // La comida de un pedido puede llevar el 10 % aparte aunque la habitación no lo lleve.
  const propinaDeLaCuenta = cuenta.pending.some((l) => l.kind === 'dish' && l.propina === 'aparte') ? 'aparte' : propina;

  const acciones = accionesDeEstadia(stay, cuenta, { editar, cobrar, bajar, restaurante: conRestaurante });
  const noAceptaCargos = conRestaurante && stay.status === 'in_house' && !stay.acceptsCharges;
  const alDia = estadia.pedidaEn >= cambiadaEn;
  const apagado = !alDia || cobro.abriendo || guardando;
  const abrir = (accion: AccionDeEstadia, con?: Pick<Dialogo, 'chargeId' | 'cuantas'>) => {
    setDialogo((d) => ({ vez: (d?.vez ?? 0) + 1, abierto: true, accion, ...con }));
    cobro.olvidar();
    void recargar(); // con la cuenta, los precios y las habitaciones de ahora
  };
  const si = (accion: AccionDeEstadia, hacer: () => void) => (acciones.has(accion) ? hacer : undefined);
  // El interruptor no abre un diálogo: se guarda y se vuelve a leer.
  const cambiarCargos = async () => {
    const acepta = !stay.acceptsCharges;
    cobro.olvidar();
    setGuardando(true);
    const r = await aceptaCargos(stay.id, acepta);
    setGuardando(false);
    // También si falló: sin respuesta pudo quedar hecho, y lo que se ve puede ser de antes.
    void releer();
    toast(r.ok
      ? { title: acepta ? `La habitación ${roomName} acepta cargos` : `La habitación ${roomName} no acepta cargos` }
      : { variant: 'destructive', title: 'No se pudo cambiar «No acepta cargos»', description: r.error });
  };

  const elDialogo = () => {
    if (!dialogo) return null;
    const { accion } = dialogo;
    const cargo = cuenta.charges.find((c) => c.id === dialogo.chargeId);
    const props: PropsDeCambio = {
      open: dialogo.abierto,
      onClose: () => setDialogo((d) => d && { ...d, abierto: false }),
      estadia, alDia, releer,
      disponible: acciones.has(accion) && (accion !== 'quitar-producto' || (cargo?.status === 'active' && cargo.billed === 0)),
    };
    switch (accion) {
      case 'cobrar': return null; // abre el POS, no un diálogo
      case 'cargos': return null; // es un interruptor
      case 'producto': return <AgregarProductoDialog key={dialogo.vez} {...props} itbisIncluido={itbisIncluido} />;
      case 'huesped': return <HuespedDialog key={dialogo.vez} {...props} ajustes={settings} />;
      case 'tiempo': return (
        <TiempoDialog
          key={dialogo.vez} {...props} inicial={dialogo.cuantas ?? 1} ajustes={settings} rates={rates} reglas={reglas} mas={mas}
          onCambiarTarifa={acciones.has('tarifa') ? () => abrir('tarifa') : null}
        />
      );
      case 'tarifa': case 'habitacion': return (
        <CambiarDialog
          key={dialogo.vez} {...props} que={accion} rooms={rooms} types={types} rates={rates} reglas={reglas} ajustes={settings}
          itbisIncluido={itbisIncluido} puedeBajar={bajar}
        />
      );
      case 'salida': return (
        <SalidaDialog
          key={dialogo.vez} {...props} roomName={roomName} ajustes={settings} falta={falta} itbisIncluido={!!itbisIncluido}
          puede={{ cobrar, bajar }} cobro={cobro}
        />
      );
      default: return (
        <RebajaDialog
          key={dialogo.vez} {...props} accion={accion} roomName={roomName} cargo={cargo} falta={falta ?? 'lo que debe'}
          limpieza={settings.housekeeping}
          // El ITBIS de un producto es el suyo, no el de la tarifa, y no lleva el 10 %.
          mas={cargo ? masImpuestos(itbisIncluido, estadia.cuenta.pending.find((l) => l.chargeId === cargo.id)?.itbis, 'no') : mas}
        />
      );
    }
  };

  return (
    <div>
      <PageHeader title={`Habitación ${roomName}`}><AlMapa /></PageHeader>
      <AvisoDeCarga error={error} onReintentar={recargar} />
      <div className="grid gap-4 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)] lg:grid-rows-[auto_1fr] lg:items-start">
        <div className="min-w-0 space-y-4">
          <EncabezadoEstadia
            estadia={estadia} ajustes={settings} tipo={types.find((t) => t.id === room?.typeId)?.name}
            piso={room?.floor && nombreDePiso(room.floor)} mas={mas} apagado={apagado} noAceptaCargos={noAceptaCargos}
            onAgregar={acciones.has('tiempo') ? (cuantas) => abrir('tiempo', { cuantas }) : undefined}
            onCambiarTarifa={si('tarifa', () => abrir('tarifa'))} onSalida={si('salida', () => abrir('salida'))}
          />
          <AccionesEstadia
            acciones={acciones} kind={stay.kind} apagado={apagado} noAceptaCargos={!stay.acceptsCharges}
            onAccion={(a) => (a === 'cargos' ? void cambiarCargos() : abrir(a))}
          />
          {!alDia && <p role="status" className="text-sm text-muted-foreground">{error ? 'No se pudo ver cómo quedó la estadía.' : 'Actualizando la cuenta…'}</p>}
        </div>
        <div className="min-w-0 lg:row-span-2">
          <CuentaEstadia
            estadia={estadia} itbisIncluido={itbisIncluido} mas={masImpuestos(itbisIncluido, true, propinaDeLaCuenta)}
            puede={{ cobrar, quitar: acciones.has('quitar-producto') }} cobro={cobro} apagado={apagado}
            onQuitar={(chargeId) => abrir('quitar-producto', { chargeId })} verVentas={verVentas} verPedidos={verPedidos}
          />
        </div>
        <HistorialEstadia bitacora={estadia.bitacora} conHuesped mas={sumados} />
      </div>
      {elDialogo()}
    </div>
  );
}

export function EstadiaClient() {
  const params = useSearchParams();
  const id = params.get('id');
  const abrirSalida = params.get('salida') === '1';
  const { appUser } = useAuth();
  const branchId = appUser?.activeBranchId ?? '';
  const ver = usePermission('hotel', 'view');

  if (!ver) return <p className="text-sm text-muted-foreground">No tienes permiso para ver las estadías.</p>;
  if (!branchId) return <SinEstadia>Elige una sucursal para ver sus habitaciones.</SinEstadia>;
  // La base contesta en inglés a un id que no tiene forma de id.
  if (!isUuid(id)) return <NoEsta />;
  // Al cambiar de sucursal o de estadía se empieza de cero: ni un diálogo abierto de la otra.
  return <LaEstadia key={`${branchId}:${id}`} stayId={id} branchId={branchId} abrirSalida={abrirSalida} />;
}
