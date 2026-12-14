'use client';

import { useEffect, useRef, useState } from 'react';
import { BellRing, Check, QrCode, Receipt, Volume2, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { VenderIgualDialog } from '@/components/restaurante/vender-igual-dialog';
import { SELECT_CLASS } from '@/components/restaurante/nuevo-pedido-dialog';
import { useSonido } from '@/hooks/use-sonido';
import { useToast } from '@/hooks/use-toast';
import { aceptarSolicitudQr, atenderSolicitudQr, rechazarSolicitudQr, type RpcResult } from '@/lib/restaurante-api';
import { tiempoDeSolicitud } from '@/lib/restaurante-qr';
import type { RestaurantQrRequest } from '@/lib/types';

const SIN_CAMARERO = '';

type Props = {
  solicitudes: RestaurantQrRequest[];
  /** Sucursal de la página y sucursal de la que son `solicitudes` (el hook trae lo viejo un instante al cambiar). */
  branchId: string;
  cargadaPara: string;
  error: string | null;
  /** Nombre de cada mesa por id. */
  mesas: Map<string, string>;
  /** Mesas que ya tienen una cuenta abierta: aceptar suma a esa cuenta y no pregunta el camarero. */
  mesasConCuenta: Set<string>;
  /** Camareros activos de la sucursal, solo si la comisión de camarero está encendida (si no, vacío):
   *  con alguno, aceptar un pedido que abre la cuenta pregunta quién atiende la mesa. */
  camareros: { id: string; name: string }[];
  now: number;
  /** Puede aceptar, rechazar y atender. Sin esto solo se ven. */
  canEdit: boolean;
  reload: () => Promise<void>;
};

/** La tarjeta «Del QR» de Pedidos: lo que los clientes piden desde la mesa. Suena al llegar una nueva. */
export function SolicitudesQr({
  solicitudes, cargadaPara, branchId, error, mesas, mesasConCuenta, camareros, now, canEdit, reload,
}: Props) {
  const { toast } = useToast();
  const { activo, pitar } = useSonido();
  const [enCurso, setEnCurso] = useState<Set<string>>(new Set());
  const [rechazando, setRechazando] = useState<string | null>(null);
  const [motivo, setMotivo] = useState('');
  // Aceptar que abre la cuenta: en la misma fila se elige quién atiende la mesa (sin diálogo encima).
  const [eligiendo, setEligiendo] = useState<string | null>(null);
  const [camarero, setCamarero] = useState(SIN_CAMARERO);
  // Un ingrediente no alcanza: se pregunta «¿Vender igual?» y se repite con el mismo camarero.
  const [vender, setVender] = useState<{ id: string; staffId: string | null; mensaje: string } | null>(null);

  // Suena solo por solicitudes que no estaban en la carga anterior de esta sucursal:
  // la primera carga de cada sucursal solo toma la foto de partida.
  const vistos = useRef<{ branch: string; ids: Set<string> } | null>(null);
  useEffect(() => {
    if (cargadaPara !== branchId) return;
    const ids = new Set(solicitudes.map((s) => s.id));
    if (vistos.current && vistos.current.branch === branchId && solicitudes.some((s) => !vistos.current!.ids.has(s.id))) pitar();
    vistos.current = { branch: branchId, ids };
  }, [solicitudes, cargadaPara, branchId, pitar]);

  if (error) {
    return (
      <div role="alert" className="flex flex-wrap items-center gap-2 rounded-md border border-red-300 bg-red-50 px-3 py-2 text-sm text-red-800">
        <span>No se pudieron cargar los pedidos del QR. {error}</span>
        <Button size="sm" variant="outline" className="ml-auto" onClick={() => void reload()}>Reintentar</Button>
      </div>
    );
  }

  if (solicitudes.length === 0) return null;

  const correr = async (
    id: string, accion: () => Promise<RpcResult<unknown>>, fallo: string, alPreguntar?: (mensaje: string) => void,
  ): Promise<boolean> => {
    if (enCurso.has(id)) return false;
    setEnCurso((e) => new Set(e).add(id));
    let ok = false;
    try {
      const r = await accion();
      if (!r.ok) {
        if (r.preguntar && alPreguntar) alPreguntar(r.error);
        else toast({ title: fallo, description: r.error, variant: 'destructive' });
      }
      ok = r.ok;
    } finally {
      await reload();
      setEnCurso((e) => { const n = new Set(e); n.delete(id); return n; });
    }
    return ok;
  };

  const confirmarRechazo = async (id: string) => {
    const texto = motivo.trim();
    const ok = await correr(id, () => rechazarSolicitudQr(id, texto || null), 'No se pudo rechazar');
    if (ok) { setRechazando(null); setMotivo(''); }
  };

  // Si el camarero elegido ya no está en la lista (lo desactivaron), se acepta sin camarero.
  const elegido = camareros.some((c) => c.id === camarero) ? camarero : SIN_CAMARERO;

  const aceptar = async (s: RestaurantQrRequest) => {
    // Solo pregunta si aceptar abre la cuenta (mesa sin cuenta abierta) y hay camareros que elegir.
    if (eligiendo !== s.id && camareros.length > 0 && !mesasConCuenta.has(s.placeId)) {
      setEligiendo(s.id);
      setCamarero(SIN_CAMARERO);
      setRechazando(null);
      return;
    }
    const staffId = eligiendo === s.id ? elegido || null : null;
    const ok = await correr(s.id, () => aceptarSolicitudQr(s.id, staffId), 'No se pudo aceptar',
      (mensaje) => setVender({ id: s.id, staffId, mensaje }));
    // Si falla, la pregunta queda abierta (como el motivo al rechazar).
    if (ok) setEligiendo((e) => (e === s.id ? null : e));
  };

  const venderIgual = async () => {
    const v = vender;
    setVender(null);
    if (!v) return;
    const ok = await correr(v.id, () => aceptarSolicitudQr(v.id, v.staffId, true), 'No se pudo aceptar');
    if (ok) setEligiendo((e) => (e === v.id ? null : e));
  };

  return (
    <>
    <VenderIgualDialog mensaje={vender?.mensaje ?? null} onCancel={() => setVender(null)} onVender={() => void venderIgual()} />
    <Card className="border-amber-400">
      <CardContent className="space-y-2 p-3 sm:p-4">
        <div className="flex items-center gap-2">
          <QrCode className="h-4 w-4" />
          <h2 className="text-sm font-semibold">Del QR ({solicitudes.length})</h2>
          {!activo && (
            <span className="ml-auto inline-flex items-center gap-1 rounded-full bg-amber-100 px-3 py-1 text-xs font-medium text-amber-900">
              <Volume2 className="h-3.5 w-3.5" /> Toca la pantalla para activar el sonido
            </span>
          )}
        </div>
        <ul className="divide-y">
          {solicitudes.map((s) => {
            const ocupada = enCurso.has(s.id);
            // Con más de 12 horas ya no se acepta (el servidor la rechaza): solo rechazar o atender.
            const cuando = tiempoDeSolicitud(s.createdAt, now);
            const preguntando = canEdit && eligiendo === s.id && s.kind === 'order' && !cuando.vieja;
            return (
              <li key={s.id} className="space-y-2 py-2">
                <div className="flex items-start gap-3">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-baseline gap-x-2">
                      <span className="font-medium">{mesas.get(s.placeId) ?? 'Mesa'}</span>
                      <span className="text-xs text-muted-foreground">{cuando.texto}</span>
                      {cuando.vieja && (
                        <span className="rounded-full bg-muted px-2 py-0.5 text-xs font-medium text-muted-foreground">Vieja</span>
                      )}
                    </div>
                    {s.kind === 'order' ? (
                      <div className="text-sm">
                        {s.customerName && <div className="text-muted-foreground">{s.customerName}</div>}
                        <ul>
                          {s.lines.map((l, i) => (
                            <li key={i}>
                              {l.nombre} ×{l.cantidad}
                              {l.nota && <span className="text-xs text-muted-foreground"> · {l.nota}</span>}
                            </li>
                          ))}
                        </ul>
                        {s.note && <div className="text-xs text-muted-foreground">Nota: {s.note}</div>}
                      </div>
                    ) : (
                      <div className="flex items-center gap-1 text-sm">
                        {s.kind === 'waiter' ? <BellRing className="h-4 w-4" /> : <Receipt className="h-4 w-4" />}
                        {s.kind === 'waiter' ? 'Llama al camarero' : 'Pide la cuenta'}
                      </div>
                    )}
                  </div>
                  {canEdit && (
                    <div className="flex shrink-0 gap-2">
                      {s.kind === 'order' ? (
                        <>
                          {!cuando.vieja && !preguntando && (
                            <Button size="sm" disabled={ocupada} onClick={() => void aceptar(s)}>
                              <Check className="mr-1 h-4 w-4" /> Aceptar
                            </Button>
                          )}
                          <Button size="sm" variant="outline" disabled={ocupada}
                            onClick={() => { setRechazando(rechazando === s.id ? null : s.id); setMotivo(''); setEligiendo(null); }}>
                            <X className="mr-1 h-4 w-4" /> Rechazar
                          </Button>
                        </>
                      ) : (
                        <Button size="sm" disabled={ocupada}
                          onClick={() => void correr(s.id, () => atenderSolicitudQr(s.id), 'No se pudo marcar')}>
                          <Check className="mr-1 h-4 w-4" /> Atendido
                        </Button>
                      )}
                    </div>
                  )}
                </div>
                {preguntando && (
                  <div className="space-y-1">
                    <Label htmlFor={`qr-camarero-${s.id}`}>¿Quién atiende la mesa?</Label>
                    <div className="flex gap-2">
                      <select id={`qr-camarero-${s.id}`} className={SELECT_CLASS} value={elegido} disabled={ocupada}
                        onChange={(e) => setCamarero(e.target.value)}>
                        <option value={SIN_CAMARERO}>Sin camarero</option>
                        {camareros.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                      </select>
                      <Button size="sm" disabled={ocupada} onClick={() => void aceptar(s)}>
                        <Check className="mr-1 h-4 w-4" /> Aceptar
                      </Button>
                      <Button size="sm" variant="outline" disabled={ocupada} onClick={() => setEligiendo(null)}>
                        Cancelar
                      </Button>
                    </div>
                  </div>
                )}
                {canEdit && rechazando === s.id && (
                  <div className="flex gap-2">
                    <Input
                      value={motivo}
                      maxLength={200}
                      placeholder="Motivo (opcional)"
                      aria-label="Motivo del rechazo"
                      onChange={(e) => setMotivo(e.target.value)}
                    />
                    <Button size="sm" variant="destructive" disabled={ocupada} onClick={() => void confirmarRechazo(s.id)}>
                      Rechazar
                    </Button>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      </CardContent>
    </Card>
    </>
  );
}
