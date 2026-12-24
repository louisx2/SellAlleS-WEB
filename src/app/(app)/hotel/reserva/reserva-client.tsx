'use client';

import { useRef, useState, type ReactNode } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { ArrowLeft, MessageSquare } from 'lucide-react';
import { PageHeader } from '@/components/page-header';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from '@/components/ui/dialog';
import { Label } from '@/components/ui/label';
import { Skeleton } from '@/components/ui/skeleton';
import { Textarea } from '@/components/ui/textarea';
import { useAuth } from '@/context/auth-provider';
import { useBranches } from '@/context/branch-provider';
import { useModules } from '@/context/modules-provider';
import { useHotel } from '@/hooks/use-hotel';
import { exigir, useLectura } from '@/hooks/use-lectura';
import { usePermission } from '@/hooks/use-permission';
import { useTicketProfile } from '@/hooks/use-ticket-profile';
import { useToast } from '@/hooks/use-toast';
import { cuando, enHoras, enNoches, nombreDePiso, rutaDeEstadia, masImpuestos, propinaDeHotel } from '@/lib/hotel';
import { cancelarReserva, conLimite, noLlego, textoDeError, type RpcResult } from '@/lib/hotel-api';
import {
  avisosDelDepositoCobrado, diaDe, enSuVentana, estadoDeReserva, fechas, mensajeDeConfirmacion, ocupadaHasta,
  partesDelDeposito, precioUnico, preciosDeReserva, rowToHotelReservation, sumaDePrecios,
} from '@/lib/hotel-reservas';
import { abrirWhatsAppConTexto } from '@/lib/receipt-sharing';
import { supabase } from '@/lib/supabase/client';
import { rowToCustomer } from '@/lib/supabase/mappers';
import { useRealtimeReload } from '@/lib/use-realtime-reload';
import { cn, formatCurrency, isUuid } from '@/lib/utils';
import type { Customer, HotelReservation } from '@/lib/types';
import { AvisoDeCarga } from '@/components/hotel/aviso-de-carga';
import { CLASE_ERROR, enfocar } from '@/components/hotel/campos';
import { DetalleDeNoches } from '@/components/hotel/detalle-de-noches';
import { usePuedeCobrarEstadias } from '@/components/hotel/cobrar';
import { Deposito, useDeposito } from '@/components/hotel/deposito';
import { EntradaDeReservaDialog } from '@/components/hotel/entrada-de-reserva-dialog';
import { ReservaDialog, type ModoDeReserva } from '@/components/hotel/reserva-dialog';
import { useAhora } from '@/components/hotel/use-ahora';

type DatosDeLaReserva = {
  reserva: HotelReservation;
  branchId: string;
  /** Quién la hizo y cuándo. */
  hechaPor?: string;
  hechaEn: Date;
  /** A nombre de quién se factura, si este rol lo puede leer. */
  cliente: Customer | null;
};

/** Una reserva, en vivo; null si no existe o la base no la deja ver. */
function useReserva(id: string) {
  const { isModuleEnabled, loading: cargandoModulos } = useModules();
  const recepcion = usePermission('hotel', 'view');
  const clave = recepcion && isModuleEnabled('hotel') ? id : '';
  const lectura = useLectura<DatosDeLaReserva | null>(clave, async () => {
    const fila = exigir(await conLimite(() =>
      supabase.from('hotel_reservations').select('*, profiles(name), customers(*)').eq('id', id).maybeSingle()));
    if (!fila) return null;
    return {
      reserva: rowToHotelReservation(fila),
      branchId: fila.branch_id,
      hechaPor: fila.profiles?.name ?? undefined,
      hechaEn: new Date(fila.created_at),
      cliente: fila.customers ? rowToCustomer(fila.customers) : null,
    };
  });
  useRealtimeReload(clave ? ['hotel_reservations'] : [], lectura.reload);
  return {
    ...lectura,
    // Mientras se leen los módulos la clave va vacía: eso no es «no existe».
    loading: cargandoModulos || lectura.loading,
    error: lectura.error && `No se pudo cargar la reserva: ${textoDeError({ message: lectura.error })}`,
  };
}

const AlCalendario = () => (
  <Button variant="outline" size="sm" asChild><Link href="/hotel/calendario" prefetch={false}><ArrowLeft /> Calendario</Link></Button>
);

/** No hay reserva que enseñar: se dice por qué, con la vuelta al calendario. */
const SinReserva = ({ children }: { children: ReactNode }) => (
  <div>
    <PageHeader title="Reserva" />
    <div className="space-y-3">
      <p className="text-sm text-muted-foreground">{children}</p>
      <AlCalendario />
    </div>
  </div>
);

const NoEsta = () => (
  <SinReserva>No encontramos esa reserva. Puede que sea de otra sucursal o que el enlace esté incompleto.</SinReserva>
);

const ESTILO_DEL_ESTADO: Record<ReturnType<typeof estadoDeReserva>['clave'], string> = {
  confirmada: 'border-emerald-600 bg-emerald-50 text-emerald-950 dark:border-emerald-500 dark:bg-emerald-950 dark:text-emerald-50',
  'llega-hoy': 'border-emerald-600 bg-emerald-50 text-emerald-950 dark:border-emerald-500 dark:bg-emerald-950 dark:text-emerald-50',
  'no-ha-llegado': 'border-amber-500 bg-amber-50 text-amber-950 dark:border-amber-400 dark:bg-amber-950 dark:text-amber-50',
  'en-conflicto': 'border-red-600 bg-red-100 text-red-950 dark:border-red-400 dark:bg-red-950 dark:text-red-50',
  'en-casa': 'border-blue-600 bg-blue-50 text-blue-950 dark:border-blue-400 dark:bg-blue-950 dark:text-blue-50',
  'ya-entro': 'border-muted-foreground/60 bg-muted text-foreground',
  cancelada: 'border-muted-foreground/60 bg-muted text-foreground',
  'no-llego': 'border-muted-foreground/60 bg-muted text-foreground',
  'por-confirmar': 'border-violet-600 bg-violet-50 text-violet-950 dark:border-violet-400 dark:bg-violet-950 dark:text-violet-50',
  vencida: 'border-amber-500 bg-amber-50 text-amber-950 dark:border-amber-400 dark:bg-amber-950 dark:text-amber-50',
  rechazada: 'border-muted-foreground/60 bg-muted text-foreground',
};

function Dato({ nombre, children, ancho }: { nombre: string; children: ReactNode; ancho?: boolean }) {
  return (
    <div className={cn('min-w-0', ancho && 'sm:col-span-2')}>
      <dt className="text-xs text-muted-foreground">{nombre}</dt>
      <dd className="whitespace-pre-wrap text-pretty break-words text-sm font-medium">{children}</dd>
    </div>
  );
}

const MOTIVO = 'hr-motivo';

/** Cancelar o marcar «No llegó»: dice qué pasa y pide el motivo (o lo admite). No va al reporte de
 *  anulaciones: no baja ninguna cuenta. */
function MotivoDeReserva({ open, onClose, titulo, descripcion, boton, obligatorio, hacer, hecho, onCambio }: {
  open: boolean;
  onClose: () => void;
  titulo: string;
  descripcion: ReactNode;
  boton: string;
  obligatorio: boolean;
  hacer: (motivo: string | null) => Promise<RpcResult<void>>;
  /** El aviso al terminar. */
  hecho: string;
  onCambio: () => Promise<void>;
}) {
  const { toast } = useToast();
  const [motivo, setMotivo] = useState('');
  const [falta, setFalta] = useState(false);
  const [error, setError] = useState('');
  const [guardando, setGuardando] = useState(false);
  const enCurso = useRef(false);

  const guardar = async () => {
    if (enCurso.current) return;
    setError('');
    const sin = obligatorio && !motivo.trim();
    setFalta(sin);
    if (sin) { enfocar(MOTIVO); return; }
    enCurso.current = true;
    setGuardando(true);
    const r = await hacer(motivo.trim() || null);
    if (!r.ok) {
      enCurso.current = false;
      setGuardando(false);
      setError(r.sinRespuesta ? 'No llegó la respuesta: el cambio pudo quedar hecho. Cierra y mira la reserva antes de repetirlo.' : r.error);
      void onCambio();
      return;
    }
    onClose();
    void onCambio();
    toast({ title: hecho });
  };

  return (
    <Dialog open={open} onOpenChange={(o) => !o && !guardando && onClose()}>
      <DialogContent className="max-h-[90vh] gap-3 overflow-y-auto p-4 sm:max-w-md sm:gap-4 sm:p-6" onInteractOutside={(e) => e.preventDefault()}>
        <DialogHeader>
          <DialogTitle className="break-words pr-4 leading-tight">{titulo}</DialogTitle>
          <DialogDescription className="break-words">{descripcion}</DialogDescription>
        </DialogHeader>
        <fieldset disabled={guardando} className="min-w-0 space-y-1.5">
          <Label htmlFor={MOTIVO}>{obligatorio ? 'Motivo' : 'Motivo (opcional)'}</Label>
          <Textarea
            id={MOTIVO} rows={2} required={obligatorio} value={motivo}
            onChange={(e) => { setMotivo(e.target.value); setFalta(false); }}
            {...(falta && { 'aria-invalid': true, 'aria-describedby': `${MOTIVO}-falta` })}
          />
          {falta && <p id={`${MOTIVO}-falta`} role="alert" className={CLASE_ERROR}>Escribe el motivo.</p>}
        </fieldset>
        {error && <p role="alert" className={CLASE_ERROR}>{error}</p>}
        <DialogFooter className="gap-2 sm:space-x-0">
          <Button variant="outline" onClick={onClose} disabled={guardando}>Volver</Button>
          <Button variant="destructive" disabled={guardando} onClick={() => void guardar()}>{guardando ? 'Guardando…' : boton}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

type Que = 'entrada' | Exclude<ModoDeReserva, 'nueva'> | 'cancelar' | 'no-llego';
type Dialogo = { vez: number; abierto: boolean; que: Que };

function LaReserva({ id, branchId }: { id: string; branchId: string }) {
  const hotel = useHotel(branchId);
  const lectura = useReserva(id);
  const deposito = useDeposito(lectura.datos?.reserva);
  const { isModuleEnabled } = useModules();
  const verVentas = usePermission('sales', 'view') && isModuleEnabled('sales');
  const { branches } = useBranches();
  const ticket = useTicketProfile(branchId);
  const crear = usePermission('hotel', 'create');
  const editar = usePermission('hotel', 'edit');
  const cobrar = usePuedeCobrarEstadias();
  const ahora = useAhora(30_000, lectura.datos);
  // Se queda puesto al cerrar (`abierto: false`) para que el diálogo se despida con su contenido;
  // `vez` lo monta de nuevo en cada apertura.
  const [dialogo, setDialogo] = useState<Dialogo | null>(null);

  const recargar = async () => { await Promise.all([lectura.reload(), hotel.reload(), deposito.reload()]); };
  const error = lectura.error ?? hotel.error;
  const datos = lectura.datos;
  const { settings, rooms, types, rates, reglas, stays } = hotel;

  if (!lectura.loading && !datos && !lectura.error) return <NoEsta />;
  if (datos && datos.branchId !== branchId) {
    const suya = branches.find((b) => b.id === datos.branchId)?.name;
    return <SinReserva>Esta reserva es de otra sucursal{suya && ` (${suya})`}. Para verla, cámbiate a esa sucursal.</SinReserva>;
  }
  // Los ajustes llevan la sucursal solo cuando ya se leyó todo.
  if (!datos || settings.branchId !== branchId) {
    return (
      <div>
        <PageHeader title="Reserva"><AlCalendario /></PageHeader>
        {error ? <AvisoDeCarga error={error} onReintentar={recargar} /> : (
          <div className="space-y-3" aria-busy>
            <Skeleton className="h-28 w-full" />
            <Skeleton className="h-40 w-full" />
          </div>
        )}
      </div>
    );
  }

  const { reserva: r, hechaPor, hechaEn, cliente } = datos;
  const room = rooms.find((h) => h.id === r.roomId);
  const tipo = types.find((t) => t.id === room?.typeId);
  const tarifa = rates.find((t) => t.id === r.rateId);
  const sucursal = branches.find((b) => b.id === branchId);
  const itbisIncluido = sucursal && !!sucursal.itbisIncluded;
  const mas = masImpuestos(itbisIncluido, tarifa?.itbis, propinaDeHotel(settings));
  const estado = estadoDeReserva({
    r, ahora, ocupadaHasta: ocupadaHasta(r.roomId ? stays.get(r.roomId) : undefined, ahora), ajustes: settings,
    // Por su estadía y no por la habitación: al huésped lo pueden haber mudado.
    enCasa: [...stays.values()].some((s) => s.id === r.stayId),
  });
  const porNoche = r.kind === 'night';
  const { desde, precios } = preciosDeReserva(r);
  const total = sumaDePrecios(precios);
  const unico = precioUnico(precios);
  const confirmada = r.status === 'confirmed';
  const ventana = confirmada && enSuVentana({ r, ahora, ajustes: settings });
  // R4: «Dar entrada» en su ventana; si quien está no ha salido, «Mover». La base tiene la última palabra.
  const puedeEntrar = crear && ventana && (estado.clave === 'llega-hoy' || estado.clave === 'no-ha-llegado');
  const mover = editar && confirmada && estado.clave === 'en-conflicto';
  const temprano = confirmada && crear && estado.clave === 'llega-hoy' && !ventana && ahora < r.arrivesAt;
  const roomName = room?.name ?? '';
  const lasFechas = fechas(diaDe(r.arrivesAt), diaDe(r.departsAt));
  // Lo que pasa con el depósito al cancelar o marcar «No llegó».
  const enQueVa = r.depositAmount != null ? deposito.datos : null;
  const delDeposito = r.depositAmount == null ? []
    : enQueVa ? avisosDelDepositoCobrado({ deposito: enQueVa, ahora, mas, dinero: formatCurrency })
    : [deposito.error ? 'No se ha podido ver el depósito: si se cobró, se queda en su venta.' : 'Revisando el depósito…'];
  const conDeposito = (texto: string) => (
    <>{texto}{delDeposito.map((aviso) => <span key={aviso} className="mt-2 block">{aviso}</span>)}</>
  );

  const abrir = (que: Que) => {
    setDialogo((d) => ({ vez: (d?.vez ?? 0) + 1, abierto: true, que }));
    void recargar(); // con la reserva, los precios y las habitaciones de ahora
  };
  const cerrar = () => setDialogo((d) => d && { ...d, abierto: false });
  const confirmarPorWhatsApp = () => abrirWhatsAppConTexto(mensajeDeConfirmacion({
    negocio: ticket.name, r, tipo: tipo?.name ?? '', habitacion: roomName, total, mas, dinero: formatCurrency,
    deposito: enQueVa ? partesDelDeposito(enQueVa) : undefined, venta: enQueVa?.sale,
  }), r.guestPhone);

  const elDialogo = () => {
    if (!dialogo) return null;
    const { que, vez, abierto } = dialogo;
    switch (que) {
      case 'entrada': return (
        <EntradaDeReservaDialog
          key={vez} open={abierto} onClose={cerrar} reserva={r} roomName={roomName} tarifa={tarifa} ajustes={settings}
          cliente={cliente} itbisIncluido={itbisIncluido} puedeCobrar={cobrar} disponible={confirmada} onCambio={recargar}
        />
      );
      case 'cancelar': return (
        <MotivoDeReserva
          key={vez} open={abierto} onClose={cerrar} titulo={`Cancelar reserva R-${r.number}`}
          descripcion={conDeposito(`La habitación ${roomName} queda libre ${lasFechas}`)} boton="Cancelar reserva" obligatorio
          hacer={(motivo) => cancelarReserva(r.id, motivo ?? '')} hecho={`Reserva R-${r.number} cancelada`} onCambio={recargar}
        />
      );
      case 'no-llego': return (
        <MotivoDeReserva
          key={vez} open={abierto} onClose={cerrar} titulo={`No llegó: reserva R-${r.number}`}
          descripcion={conDeposito(`La habitación ${roomName} queda libre.`)} boton="Marcar «No llegó»" obligatorio={false}
          hacer={(motivo) => noLlego(r.id, motivo)} hecho={`Reserva R-${r.number}: no llegó`} onCambio={recargar}
        />
      );
      default: return (
        <ReservaDialog
          key={vez} open={abierto} onClose={cerrar} modo={que} branchId={branchId} rooms={rooms} types={types} rates={rates}
          reglas={reglas} ajustes={settings} itbisIncluido={itbisIncluido} reserva={r} cliente={cliente} onGuardada={() => void recargar()}
        />
      );
    }
  };

  return (
    <div>
      <PageHeader title={`Reserva R-${r.number}`}><AlCalendario /></PageHeader>
      <AvisoDeCarga error={error} onReintentar={recargar} />
      <div className="max-w-3xl space-y-4">
        <Card>
          <CardContent className="space-y-4 p-4 sm:p-6">
            <div className="flex flex-wrap items-center gap-2">
              <span className={cn('rounded-full border-2 px-3 py-0.5 text-sm font-semibold', ESTILO_DEL_ESTADO[estado.clave])}>
                {estado.texto}
              </span>
              {r.status === 'checked_in' && r.stayId && (
                <Link href={rutaDeEstadia(r.stayId)} prefetch={false} className="text-sm font-medium text-primary underline">Ver la estadía</Link>
              )}
            </div>
            {estado.clave === 'en-conflicto' && (
              <p className={CLASE_ERROR}>
                Quien está en la habitación {roomName} no ha salido y la reserva no cabe. Muévela a otra habitación o a otras fechas.
              </p>
            )}
            <dl className="grid gap-x-6 gap-y-3 sm:grid-cols-2">
              <Dato nombre="Habitación">{[roomName, tipo?.name, room?.floor && nombreDePiso(room.floor)].filter(Boolean).join(' · ') || '—'}</Dato>
              <Dato nombre="Tarifa">{r.rateName}</Dato>
              <Dato nombre="Llegada">{cuando(r.arrivesAt, ahora)}</Dato>
              <Dato nombre="Salida">{cuando(r.departsAt, ahora)}</Dato>
              <Dato nombre={porNoche ? 'Noches' : 'Horas'}>{porNoche ? enNoches(r.nights ?? 1) : enHoras(r.hours ?? 0)}</Dato>
              <Dato nombre={unico != null ? 'Precio' : 'Precio de cada noche'} ancho={unico == null}>
                {unico != null
                  ? <>{formatCurrency(unico)}{mas} {porNoche ? 'por noche' : `por ${enHoras(r.hours ?? 0)}`}</>
                  : <><DetalleDeNoches precios={precios} desde={desde} />{mas}</>}
              </Dato>
              <Dato nombre="Total">{formatCurrency(total)}{mas}</Dato>
              <Dato nombre="Quien reserva">{r.guestName}</Dato>
              <Dato nombre="Teléfono">{r.guestPhone ?? '—'}</Dato>
              <Dato nombre="Personas">{r.people ?? '—'}</Dato>
              <Dato nombre="Facturar a nombre de">{cliente?.name ?? 'Consumidor final'}</Dato>
              <Dato nombre="Notas" ancho>{r.notes ?? '—'}</Dato>
              <Dato nombre="La hizo">{[hechaPor, cuando(hechaEn, ahora)].filter(Boolean).join(', ')}</Dato>
              {(r.status === 'cancelled' || r.status === 'no_show') && r.closedAt && (
                <Dato nombre={r.status === 'cancelled' ? 'Cancelada' : 'Se marcó «No llegó»'}>{cuando(r.closedAt, ahora)}</Dato>
              )}
              {r.closedReason && <Dato nombre="Motivo" ancho>{r.closedReason}</Dato>}
            </dl>
          </CardContent>
        </Card>

        <Deposito
          r={r} deposito={deposito} mas={mas} verVentas={verVentas} puede={{ cobrar, cambiar: editar }} onCambio={recargar}
        />

        {confirmada && (
          <div role="group" aria-label="Acciones de la reserva" className="grid grid-cols-2 gap-2 sm:flex sm:flex-wrap">
            {puedeEntrar && <Button className="col-span-2 font-semibold" onClick={() => abrir('entrada')}>Dar entrada</Button>}
            {mover && <Button className="col-span-2 font-semibold" onClick={() => abrir('mover')}>Mover</Button>}
            <Button
              variant="outline" className="col-span-2 h-auto min-h-10 whitespace-normal sm:col-auto"
              // Sin saber en qué va el depósito, el mensaje saldría sin él.
              disabled={r.depositAmount != null && !deposito.datos} onClick={confirmarPorWhatsApp}
            >
              <MessageSquare /> Confirmar por WhatsApp
            </Button>
            {editar && (
              <>
                <Button variant="outline" className="h-auto min-h-10 whitespace-normal" onClick={() => abrir('editar')}>Editar</Button>
                <Button variant="outline" className="h-auto min-h-10 whitespace-normal" onClick={() => abrir('habitacion')}>Cambiar habitación</Button>
                <Button variant="outline" className="h-auto min-h-10 whitespace-normal" onClick={() => abrir('cancelar')}>Cancelar</Button>
                {/* «No llegó» se marca desde la hora de llegada; nada se marca solo. */}
                {ahora >= r.arrivesAt && (
                  <Button variant="outline" className="h-auto min-h-10 whitespace-normal" onClick={() => abrir('no-llego')}>No llegó</Button>
                )}
              </>
            )}
          </div>
        )}
        {temprano && (
          <p className="text-sm text-muted-foreground">
            Todavía no es su hora de llegada.{editar && ' Si llegó antes, cambia la llegada con «Editar».'}
          </p>
        )}
      </div>
      {elDialogo()}
    </div>
  );
}

export function ReservaClient() {
  const params = useSearchParams();
  const id = params.get('id');
  const { appUser } = useAuth();
  const branchId = appUser?.activeBranchId ?? '';
  const ver = usePermission('hotel', 'view');

  if (!ver) return <p className="text-sm text-muted-foreground">Tu rol no permite ver las reservas.</p>;
  if (!branchId) return <SinReserva>Elige una sucursal para ver sus reservas.</SinReserva>;
  // La base contesta en inglés a un id que no tiene forma de id.
  if (!isUuid(id)) return <NoEsta />;
  // Al cambiar de sucursal o de reserva se empieza de cero: ni un diálogo abierto de la otra.
  return <LaReserva key={`${branchId}:${id}`} id={id} branchId={branchId} />;
}
