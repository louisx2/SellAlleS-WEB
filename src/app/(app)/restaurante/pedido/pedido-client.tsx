'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { ArrowLeft, Search } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Skeleton } from '@/components/ui/skeleton';
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from '@/components/ui/dialog';
import { useAuth } from '@/context/auth-provider';
import { useBranches } from '@/context/branch-provider';
import { useModules } from '@/context/modules-provider';
import { usePermission } from '@/hooks/use-permission';
import { useToast } from '@/hooks/use-toast';
import { useFaltantes, useMenuDeHoy, useRestauranteConfig, type PlatoDelMenu } from '@/hooks/use-restaurante';
import { supabase } from '@/lib/supabase/client';
import { LINEAS_DE_LA_HABITACION, PEDIDO_CON_VENTAS, PLATO_CON_PRECIO, rowToRestaurantOrder, rowToRestaurantOrderItem } from '@/lib/supabase/mappers';
import { useRealtimeReload } from '@/lib/use-realtime-reload';
import {
  ORDER_TYPE_LABEL, accionDePropina, ajustesDeLaCuenta, conHabitacion, fechaDeNegocio, lugarDelPedido, mesasDelPedido,
  nombreDeMesa, rutaDelPedido,
} from '@/lib/restaurante';
import {
  agregarPlato, anularPlato, cambiarCamarero, cancelarPedido, cargarAHabitacion, entregar, enviarACocina,
  habitacionDePedidos, moverPedido, ponerPropina, quitarPropina, reabrirPedido, regresarPedido, soltarMesa, unirMesa,
} from '@/lib/restaurante-api';
import {
  cobroConHabitacion, faltaAlgo, faltaPorPlato, hayPartesCobradas, hayQueCargar, pagadoPorPlato, sumaDeVentas,
  type LineaDeParte,
} from '@/lib/restaurante-dividir';
import { propinaSinDesglosar } from '@/lib/totales-venta';
import { formatCurrency } from '@/lib/utils';
import { abrirCobroDelPedido, totalesDelPedido } from '@/components/restaurante/cobrar';
import { AjustesPendientes } from '@/components/restaurante/ajustes-pendientes';
import { DividirDialog } from '@/components/restaurante/dividir-dialog';
import { CargarHabitacionDialog } from '@/components/restaurante/cargar-habitacion-dialog';
import { ElegirOpciones } from '@/components/restaurante/elegir-opciones';
import { VenderIgualDialog } from '@/components/restaurante/vender-igual-dialog';
import { PlatoFila } from '@/components/restaurante/plato-fila';
import { DevolverArticulosDialog } from '@/components/sales/devolver-articulos-dialog';
import { fetchSale, useSales } from '@/context/sales-provider';
import { porDevolver, verDevolverArticulos } from '@/lib/devolucion';
import { SELECT_CLASS } from '@/components/restaurante/nuevo-pedido-dialog';
import type { RestaurantOrder, RestaurantOrderItem, Sale } from '@/lib/types';

const ENVIADO = new Set(['in_kitchen', 'ready', 'delivered']);
const TODAS = '__todas__';

export default function PedidoClient() {
  const router = useRouter();
  const params = useSearchParams();
  const id = params.get('id') ?? '';
  const { appUser } = useAuth();
  const { toast } = useToast();
  const { sales: ventasCargadas } = useSales();
  const canView = usePermission('restaurant', 'view');
  const canEdit = usePermission('restaurant', 'edit');
  const canVoidSent = usePermission('restaurant-void', 'edit');
  // La base deja al admin de la empresa aunque su rol no tenga la casilla
  // (restaurante_tiene_permiso): los roles de antes no la traen.
  const canTip = usePermission('restaurant-tip', 'edit') || !!appUser?.isCompanyAdmin;
  const { branches, loading: sucursalesCargando } = useBranches();
  const conHotel = useModules().isModuleEnabled('hotel');

  const [order, setOrder] = useState<RestaurantOrder | null>(null);
  const [items, setItems] = useState<RestaurantOrderItem[]>([]);
  // Número de la habitación del pedido; solo se pregunta si tiene una.
  const [habitacion, setHabitacion] = useState<string | undefined>();
  const [estado, setEstado] = useState<'cargando' | 'listo' | 'no-existe' | 'error'>('cargando');
  const cargado = useRef(false);
  const [busy, setBusy] = useState(false);
  const [now, setNow] = useState(() => Date.now());

  const load = useCallback(async () => {
    if (!id) { setEstado('no-existe'); return; }
    const [o, it] = await Promise.all([
      supabase.from('restaurant_orders').select(PEDIDO_CON_VENTAS).eq('id', id)
        .not(LINEAS_DE_LA_HABITACION, 'is', null).maybeSingle(),
      supabase.from('restaurant_order_items').select(PLATO_CON_PRECIO).eq('order_id', id).order('created_at').order('id'),
    ]);
    if (o.error || it.error) {
      // Con el pedido ya en pantalla se queda lo que había (la próxima recarga lo
      // intenta de nuevo); sin nada cargado, se dice en vez de dejar el esqueleto
      // o una cuenta vacía que no es real.
      if (!cargado.current) setEstado('error');
      return;
    }
    if (!o.data) { setOrder(null); setEstado('no-existe'); return; }
    const pedido = rowToRestaurantOrder(o.data);
    if (pedido.hotelStayId) {
      // Antes de enseñar el pedido, para que la etiqueta no parpadee sin número.
      const h = await habitacionDePedidos([pedido.id]);
      if (h.ok) setHabitacion(h.data.get(pedido.id));
    } else {
      setHabitacion(undefined);
    }
    setOrder(pedido);
    setItems((it.data ?? []).map(rowToRestaurantOrderItem));
    cargado.current = true;
    setEstado('listo');
  }, [id]);

  useEffect(() => { cargado.current = false; setEstado('cargando'); setHabitacion(undefined); void load(); }, [load]);
  useRealtimeReload('restaurant_orders', load);
  useRealtimeReload('restaurant_order_items', load);
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(t);
  }, []);

  const branchId = order?.branchId ?? '';
  const config = useRestauranteConfig(branchId);
  const menu = useMenuDeHoy(branchId);
  const faltan = useFaltantes(branchId);
  // Un ingrediente no alcanza: la base preguntó y se espera la respuesta del usuario.
  const [vender, setVender] = useState<{ plato: PlatoDelMenu; ids: string[]; note: string; quantity: number; hold: boolean; mensaje: string } | null>(null);
  const [categorias, setCategorias] = useState<Map<string, string>>(new Map());
  useEffect(() => {
    if (!branchId) return;
    void supabase.from('product_categories').select('id, name').eq('branch_id', branchId).then(({ data }) => {
      setCategorias(new Map((data ?? []).map((r: any) => [r.id as string, r.name as string])));
    });
  }, [branchId]);

  // ── Menú ─────────────────────────────────────────────────────────────────────
  const hoy = fechaDeNegocio(new Date(now));
  const [busqueda, setBusqueda] = useState('');
  const [categoria, setCategoria] = useState(TODAS);
  const [vista, setVista] = useState<'cuenta' | 'menu'>('cuenta');
  const [elegir, setElegir] = useState<PlatoDelMenu | null>(null);
  const [vez, setVez] = useState(0);
  const enCurso = useRef(false);
  // Un pedido recién abierto (sin platos) arranca en el menú; en el celular se ve uno a la vez.
  const vistaElegida = useRef(false);
  useEffect(() => {
    if (estado !== 'listo' || vistaElegida.current) return;
    vistaElegida.current = true;
    if (items.length === 0) setVista('menu');
  }, [estado, items.length]);

  const ofrecidos = useMemo(() => menu.items.filter((p) => p.menu.isAvailable), [menu.items]);
  const catDe = useCallback(
    (p: PlatoDelMenu) => (p.product.categoryId && categorias.get(p.product.categoryId)) || 'Sin categoría',
    [categorias],
  );
  const nombresCat = useMemo(
    () => [...new Set(ofrecidos.map(catDe))].sort((a, b) => a.localeCompare(b)),
    [ofrecidos, catDe],
  );
  const visibles = useMemo(() => {
    const q = busqueda.trim().toLowerCase();
    return ofrecidos.filter((p) =>
      (categoria === TODAS || catDe(p) === categoria) &&
      (!q || p.product.name.toLowerCase().includes(q) || (p.product.code ?? '').toLowerCase().includes(q)));
  }, [ofrecidos, busqueda, categoria, catDe]);

  // ── Datos del pedido ─────────────────────────────────────────────────────────
  const fail = (title: string, description = '') => toast({ title, description, variant: 'destructive' });
  const mismaSucursal = !!order && order.branchId === appUser?.activeBranchId;
  const abierto = order?.status === 'open';
  const cobrado = order?.status === 'paid';
  // Cargado a una habitación: lo cobra recepción. Aquí se entrega, se anula o se regresa.
  const cargadoACuarto = order?.status === 'room_charged';
  const cancelado = order?.status === 'cancelled';
  const modo = config.settings.chargeMode;
  const puedeOperar = canEdit && mismaSucursal;
  const puedeAgregar = puedeOperar && abierto;

  const vivos = items.filter((i) => i.status !== 'void');
  // Una cuenta puede cobrarse en varias partes (una venta por parte): lo pagado de cada
  // plato sale de las ventas vivas, y lo que falta es el resto.
  const ventas = order?.ventas ?? [];
  const partes = hayPartesCobradas(ventas);
  const pendiente = faltaAlgo(items, ventas);
  const falta = faltaPorPlato(items, ventas);
  const pagadoDe = pagadoPorPlato(ventas);
  const pagadoCompleto = cobrado && !pendiente;
  // La cuenta: pagada completa, lo que dicen sus facturas; con partes cobradas, lo pagado
  // y lo que falta (con los precios y ajustes de ahora); si no, lo que va a cobrar el POS.
  // Sale de la sucursal y de los ajustes: hasta tener los dos no se enseña un total a medias.
  const itbisIncluido = branches.find((b) => b.id === branchId)?.itbisIncluded;
  const ajustes = order && itbisIncluido !== undefined && config.settings.branchId === branchId
    ? ajustesDeLaCuenta(config.settings, order, itbisIncluido)
    : null;
  const totales = pagadoCompleto
    ? sumaDeVentas(ventas)
    : !partes && ajustes ? totalesDelPedido(items, ajustes) : null;
  const totalFalta = !pagadoCompleto && partes && ajustes ? totalesDelPedido(items, ajustes, falta)?.total : undefined;
  const enPartes = totalFalta !== undefined
    ? (() => {
      const pagado = sumaDeVentas(ventas).total;
      return { pagado, falta: totalFalta, total: Math.round((pagado + totalFalta) * 100) / 100 };
    })()
    : null;
  // Dividir: solo con «Cobrar al final» y con algo que cobrar.
  const puedeDividir = modo === 'at_end' && vivos.length > 0 && pendiente;
  const accionPropina = order && canTip && mismaSucursal ? accionDePropina(config.settings, order) : null;
  const porEnviar = items.filter((i) => i.status === 'pending' && !i.hold);
  const retenidos = items.filter((i) => i.status === 'pending' && i.hold);
  const listos = items.filter((i) => i.status === 'ready');
  const hayEnviados = items.some((i) => ENVIADO.has(i.status));
  // En «cobrar al final» se envía con la cuenta abierta; ya cobrado, en los dos modos
  // (lo retenido, o lo que quedó sin enviar).
  const puedeEnviar = puedeOperar && ((modo === 'at_end' && abierto) || cobrado || cargadoACuarto);
  // Cargar a habitación: abierto, con Hotel encendido y con algo por cobrar.
  const puedeCargar = !!order && abierto && conHotel && hayQueCargar(items, ventas);
  // Servicio al cuarto: ya sabe a cuál va, y cargar es lo principal.
  const stayDelCuarto = order?.orderType === 'room' ? order.hotelStayId : null;
  const conCuarto = pagadoCompleto ? cobroConHabitacion(ventas) : undefined;

  const nombreMesa = (id: string) => nombreDeMesa(config.places, id);
  // Principal y después las unidas: «Mesa 3 + Mesa 4». Sin principal, solo las unidas.
  const mesas = order ? mesasDelPedido(order, config.places) : null;
  const lugar = order ? lugarDelPedido(order, config.places, habitacion) : null;
  const camarero = order?.staffId ? config.staff.find((s) => s.id === order.staffId)?.name : undefined;
  const minutos = order ? Math.max(0, Math.floor((now - order.createdAt.getTime()) / 60_000)) : 0;

  // ── Acciones ─────────────────────────────────────────────────────────────────
  const correr = async <T,>(
    fn: () => Promise<{ ok: true; data: T } | { ok: false; error: string; preguntar?: boolean }>,
    titulo: string,
    alPreguntar?: (mensaje: string) => void,
  ) => {
    // Un toque doble no debe mandar dos veces lo mismo (el estado `busy` llega tarde).
    if (enCurso.current) return null;
    enCurso.current = true;
    setBusy(true);
    let r: Awaited<ReturnType<typeof fn>>;
    try {
      r = await fn();
    } catch (e) {
      fail(titulo, e instanceof Error ? e.message : String(e));
      return null;
    } finally {
      enCurso.current = false;
      setBusy(false);
    }
    if (!r.ok) {
      if (r.preguntar && alPreguntar) alPreguntar(r.error); else fail(titulo, r.error);
      return null;
    }
    void load();
    return r;
  };

  const agregar = async (p: PlatoDelMenu, ids: string[], note: string, quantity: number, hold: boolean, venderIgual = false) => {
    if (!order) return;
    const r = await correr(() => agregarPlato({
      orderId: order.id, productId: p.product.id, quantity, optionIds: ids, note: note || null, hold, venderIgual,
    }), 'No se pudo agregar', (mensaje) => {
      // Se cierra el selector de opciones: el diálogo de la pregunta va solo, no encima de otro.
      setElegir(null);
      setVender({ plato: p, ids, note, quantity, hold, mensaje });
    });
    if (!r) return;
    void faltan.reload();
    setElegir(null);
    toast({ title: `Agregado: ${r.data.name}` });
  };

  const tocarPlato = (p: PlatoDelMenu) => {
    if (p.menu.soldOutOn === hoy) return;
    if (p.groups.length > 0) { setVez((v) => v + 1); setElegir(p); return; }
    void agregar(p, [], '', 1, false);
  };

  const enviar = async (incluirRetenidos: boolean) => {
    if (!order) return;
    const r = await correr(() => enviarACocina(order.id, incluirRetenidos), 'No se pudo enviar');
    if (!r) return;
    toast({ title: r.data === 0 ? 'No había platos por enviar' : `${r.data} ${r.data === 1 ? 'plato enviado' : 'platos enviados'} a cocina` });
  };

  // Sin `parte`, lo que falta (sin partes cobradas, la cuenta entera); con `parte`, la que
  // se escogió en «Dividir». true si el cobro se abrió y ya se va al POS.
  const [dividiendo, setDividiendo] = useState(false);
  useEffect(() => { if (!abierto) setDividiendo(false); }, [abierto]);
  const cobrar = async (parte?: LineaDeParte[]): Promise<boolean> => {
    if (!order || enCurso.current) return false;
    enCurso.current = true;
    setBusy(true);
    let r: Awaited<ReturnType<typeof abrirCobroDelPedido>>;
    try {
      r = await abrirCobroDelPedido(order.id, parte);
    } catch (e) {
      fail('No se pudo abrir el cobro', e instanceof Error ? e.message : String(e));
      return false;
    } finally {
      enCurso.current = false;
      setBusy(false);
    }
    if (!r.ok) { fail('No se pudo abrir el cobro', r.error); return false; }
    setDividiendo(false);
    router.push('/pos');
    return true;
  };

  const entregarPlatos = async (ids: string[]) => {
    const r = await correr(() => entregar(ids), 'No se pudo entregar');
    if (r) toast({ title: ids.length === 1 ? 'Plato entregado' : `${ids.length} platos entregados` });
  };

  // ── Habitación ───────────────────────────────────────────────────────────────
  const [cargando, setCargando] = useState(false);
  const avisarCargado = (cuarto: string | undefined) =>
    toast({ title: conHabitacion('Cargado a la habitación', cuarto) });
  // Servicio al cuarto: a la habitación para la que se abrió, sin preguntar cuál.
  const cargarALaSuya = async () => {
    if (!order || !stayDelCuarto) return;
    const r = await correr(() => cargarAHabitacion(order.id, stayDelCuarto), 'No se pudo cargar a la habitación');
    if (r) avisarCargado(habitacion); else void load();
  };
  const regresar = async () => {
    if (!order) return;
    const cuenta = conHabitacion('la habitación', habitacion);
    if (!window.confirm(`¿Regresar el pedido #${order.number} al Restaurante? Sale de la cuenta de ${cuenta} y queda por cobrar aquí.`)) return;
    const r = await correr(() => regresarPedido(order.id), 'No se pudo regresar');
    if (!r) { void load(); return; }
    toast(r.data
      ? { title: 'El pedido volvió al Restaurante' }
      : { title: 'El pedido volvió sin mesa', description: 'La mesa que tenía ya no está libre. Ponlo donde toque.' });
  };

  const reabrir = async () => {
    if (!order) return;
    const r = await correr(() => reabrirPedido(order.id), 'No se pudo abrir de nuevo');
    if (r) toast({ title: 'El pedido quedó abierto', description: 'Corrige lo que haga falta y vuelve a cobrarlo.' });
  };

  // Anular (con motivo) o quitar (lo que no se ha enviado sale sin más).
  const [anulando, setAnulando] = useState<RestaurantOrderItem | null>(null);
  const [motivo, setMotivo] = useState('');
  const pedirAnular = async (item: RestaurantOrderItem) => {
    if (item.status === 'pending') {
      if (!window.confirm(`¿Quitar «${item.name}» del pedido?`)) return;
      const r = await correr(() => anularPlato(item.id, ''), 'No se pudo quitar');
      if (r) toast({ title: 'Plato quitado' });
      return;
    }
    setMotivo('');
    setAnulando(item);
  };
  const confirmarAnular = async () => {
    if (!anulando || !motivo.trim()) return;
    const r = await correr(() => anularPlato(anulando.id, motivo.trim()), 'No se pudo anular');
    if (!r) return;
    setAnulando(null);
    toast({ title: 'Plato anulado' });
  };

  // Devolver un plato ya cobrado: se abre «Devolver artículos» en la factura donde
  // está; si está en varias, primero se elige cuál. La base anula o parte el plato.
  type OpcionDevolver = { sale: Sale; saleItemId: string; quedan: number };
  const [eligiendo, setEligiendo] = useState<{ plato: RestaurantOrderItem; opciones: OpcionDevolver[] } | null>(null);
  const [devolviendo, setDevolviendo] = useState<{ sale: Sale; saleItemId: string; quedan: number } | null>(null);
  const puedeDevolver = !!appUser && (!!appUser.isCompanyAdmin || !!appUser.isSuperAdmin) && !appUser.bloqueo;
  const pedirDevolver = async (item: RestaurantOrderItem) => {
    const candidatas = ventas.filter((v) => !v.cancelled)
      .flatMap((v) => (v.lineas ?? [])
        .filter((l) => l.itemId === item.id && l.saleItemId && porDevolver(l) > 0)
        .map((l) => ({ ventaId: v.id, saleItemId: l.saleItemId as string })));
    setBusy(true);
    try {
      const opciones: OpcionDevolver[] = [];
      for (const c of candidatas) {
        const sale = ventasCargadas.find((x) => x.id === c.ventaId) ?? await fetchSale(c.ventaId);
        const linea = sale?.items.find((i) => i.cartItemId === c.saleItemId);
        if (sale && linea && verDevolverArticulos(appUser, sale) && porDevolver(linea) > 0) {
          opciones.push({ sale, saleItemId: c.saleItemId, quedan: porDevolver(linea) });
        }
      }
      if (opciones.length === 0) {
        fail('No se puede devolver este plato', 'Solo se devuelve de ventas de contado que sigan vivas.');
      } else if (opciones.length === 1) {
        setDevolviendo(opciones[0]);
      } else {
        setEligiendo({ plato: item, opciones });
      }
    } finally {
      setBusy(false);
    }
  };

  // Mover de mesa (las mesas con otra cuenta abierta no se pueden elegir).
  const [moviendo, setMoviendo] = useState(false);
  const [nuevaMesa, setNuevaMesa] = useState('');
  const [ocupadas, setOcupadas] = useState<Set<string>>(new Set());
  const abrirMover = async () => {
    if (!order) return;
    setNuevaMesa(order.placeId ?? '');
    setOcupadas(new Set());
    setMoviendo(true);
    setOcupadas(await mesasOcupadasDeOtras(order.branchId, order.id));
  };
  // Mesas con otra cuenta abierta, sea como principal o como unida.
  const mesasOcupadasDeOtras = async (branchId: string, exceptoId: string) => {
    const { data } = await supabase
      .from('restaurant_orders').select('id, place_id, joined_place_ids')
      .eq('branch_id', branchId).eq('status', 'open');
    const s = new Set<string>();
    for (const r of (data ?? []) as any[]) {
      if (r.id === exceptoId) continue;
      if (r.place_id) s.add(r.place_id as string);
      for (const j of (r.joined_place_ids ?? []) as string[]) s.add(j);
    }
    return s;
  };

  // Unir mesa: la mesa elegida pasa a ser parte de esta cuenta (si tenía cuenta, se pasan sus platos).
  const [uniendo, setUniendo] = useState(false);
  const [mesaAUnir, setMesaAUnir] = useState('');
  const [ocupadasUnir, setOcupadasUnir] = useState<Set<string>>(new Set());
  const abrirUnir = async () => {
    if (!order) return;
    setMesaAUnir('');
    setOcupadasUnir(new Set());
    setUniendo(true);
    setOcupadasUnir(await mesasOcupadasDeOtras(order.branchId, order.id));
  };
  const confirmarUnir = async () => {
    if (!order || !mesaAUnir) return;
    const r = await correr(() => unirMesa(order.id, mesaAUnir), 'No se pudo unir la mesa');
    if (!r) return;
    setUniendo(false);
    toast({ title: 'Mesa unida' });
  };
  const soltar = async (placeId: string) => {
    if (!order) return;
    const r = await correr(() => soltarMesa(order.id, placeId), 'No se pudo soltar la mesa');
    if (!r) return;
    toast({ title: 'Mesa suelta' });
  };
  const confirmarMover = async () => {
    if (!order) return;
    const r = await correr(() => moverPedido(order.id, nuevaMesa || null), 'No se pudo mover');
    if (!r) return;
    setMoviendo(false);
    toast({ title: nuevaMesa ? 'Pedido movido' : 'Pedido sin mesa' });
  };

  // Cambiar camarero.
  const [cambiandoCamarero, setCambiandoCamarero] = useState(false);
  const [nuevoCamarero, setNuevoCamarero] = useState('');
  const confirmarCamarero = async () => {
    if (!order) return;
    const r = await correr(() => cambiarCamarero(order.id, nuevoCamarero || null), 'No se pudo cambiar el camarero');
    if (!r) return;
    setCambiandoCamarero(false);
    toast({ title: 'Camarero cambiado' });
  };

  // Quitar el 10 % de ley (con motivo) o volver a ponerlo.
  const [quitandoPropina, setQuitandoPropina] = useState(false);
  const [motivoPropina, setMotivoPropina] = useState('');
  const confirmarQuitarPropina = async () => {
    if (!order || !motivoPropina.trim()) return;
    const r = await correr(() => quitarPropina(order.id, motivoPropina.trim()), 'No se pudo quitar el 10 %');
    if (!r) return;
    setQuitandoPropina(false);
    toast({ title: 'Este pedido ya no lleva el 10 %' });
  };
  const volverAPonerPropina = async () => {
    if (!order) return;
    const r = await correr(() => ponerPropina(order.id), 'No se pudo poner el 10 %');
    if (r) toast({ title: 'Este pedido vuelve a llevar el 10 %' });
  };

  // Cancelar el pedido entero.
  const [cancelando, setCancelando] = useState(false);
  const [motivoCancelar, setMotivoCancelar] = useState('');
  const confirmarCancelar = async () => {
    if (!order) return;
    if (hayEnviados && !motivoCancelar.trim()) return;
    const r = await correr(() => cancelarPedido(order.id, motivoCancelar.trim()), 'No se pudo cancelar');
    if (!r) return;
    setCancelando(false);
    toast({ title: `Pedido #${order.number} cancelado` });
    router.push('/restaurante');
  };

  // ── Pantalla ─────────────────────────────────────────────────────────────────
  if (!canView) {
    return <p className="text-sm text-muted-foreground">No tienes permiso para ver los pedidos.</p>;
  }
  if (estado === 'cargando') {
    return (
      <div className="space-y-3">
        <Skeleton className="h-10 w-64" />
        <Skeleton className="h-64 w-full" />
      </div>
    );
  }
  if (estado === 'error') {
    return (
      <div className="space-y-3">
        <p className="text-sm text-destructive">No se pudo cargar el pedido. Revisa la conexión e inténtalo de nuevo.</p>
        <div className="flex flex-wrap gap-2">
          <Button onClick={() => { setEstado('cargando'); void load(); }}>Reintentar</Button>
          <Button variant="outline" asChild><Link href="/restaurante">Volver a Pedidos</Link></Button>
        </div>
      </div>
    );
  }
  if (estado === 'no-existe' || !order) {
    return (
      <div className="space-y-3">
        <p className="text-sm text-muted-foreground">Pedido no encontrado.</p>
        <Button variant="outline" asChild><Link href="/restaurante">Volver a Pedidos</Link></Button>
      </div>
    );
  }

  const etiquetaEstado = cancelado
    ? { t: 'Cancelado', c: 'bg-red-100 text-red-700' }
    : cargadoACuarto
    ? { t: conHabitacion('Cargado a la habitación', habitacion), c: 'bg-purple-100 text-purple-800' }
    : conCuarto?.todo
    ? { t: conHabitacion('Cobrado con la habitación', habitacion), c: 'bg-blue-100 text-blue-800' }
    : cobrado && pendiente
      ? { t: partes ? 'Parte anulada' : 'Venta anulada', c: 'bg-red-100 text-red-700' }
      : cobrado
        ? { t: 'Cobrado', c: 'bg-blue-100 text-blue-800' }
        : { t: 'Por cobrar', c: 'bg-amber-100 text-amber-800' };

  const accionesSecundarias = (puedeOperar || accionPropina) && !cancelado && (
    <div className="flex flex-wrap gap-2">
      {puedeOperar && order.orderType !== 'room' && ((config.settings.usesTables && config.places.length > 0) || order.placeId) && (
        <Button variant="outline" size="sm" disabled={busy} onClick={() => void abrirMover()}>
          {order.placeId ? 'Mover de mesa' : 'Poner en mesa'}
        </Button>
      )}
      {puedeOperar && abierto && order.placeId && !partes && (
        <Button variant="outline" size="sm" disabled={busy} onClick={() => void abrirUnir()}>
          Unir mesa
        </Button>
      )}
      {puedeOperar && abierto && order.joinedPlaceIds.map((id) => (
        <Button key={id} variant="outline" size="sm" disabled={busy} onClick={() => void soltar(id)}>
          Soltar {nombreMesa(id)}
        </Button>
      ))}
      {puedeOperar && abierto && (
        <Button
          variant="outline" size="sm" disabled={busy}
          onClick={() => { setNuevoCamarero(order.staffId ?? ''); setCambiandoCamarero(true); }}
        >
          Cambiar camarero
        </Button>
      )}
      {accionPropina === 'quitar' && (
        <Button variant="outline" size="sm" disabled={busy} onClick={() => { setMotivoPropina(''); setQuitandoPropina(true); }}>
          Quitar el 10 %
        </Button>
      )}
      {accionPropina === 'poner' && (
        <Button variant="outline" size="sm" disabled={busy} onClick={() => void volverAPonerPropina()}>
          Poner el 10 %
        </Button>
      )}
      {puedeOperar && abierto && !partes && (!hayEnviados || canVoidSent) && (
        <Button
          variant="outline" size="sm" className="text-destructive hover:text-destructive" disabled={busy}
          onClick={() => { setMotivoCancelar(''); setCancelando(true); }}
        >
          Cancelar pedido
        </Button>
      )}
    </div>
  );

  const cuenta = (
    <Card>
      <CardContent className="p-0">
        {items.length === 0 ? (
          <p className="p-4 text-sm text-muted-foreground">
            Todavía no hay platos.{puedeAgregar ? ' Agrégalos desde el menú.' : ''}
          </p>
        ) : (
          <div className="divide-y">
            {items.map((it) => (
              <PlatoFila
                key={it.id}
                item={it}
                canDeliver={puedeOperar}
                // Un plato con algo cobrado no se anula: primero se anula la factura de esa parte.
                canVoid={puedeOperar && (abierto || cargadoACuarto) && (it.status === 'pending' || canVoidSent) && !((pagadoDe.get(it.id) ?? 0) > 0)}
                busy={busy}
                // Pagada completa no se marca plato por plato: ya lo dice «Cobrado».
                pagado={pagadoCompleto ? 0 : pagadoDe.get(it.id) ?? 0}
                onEntregar={(i) => void entregarPlatos([i.id])}
                onAnular={(i) => void pedirAnular(i)}
                onDevolver={puedeDevolver && (pagadoDe.get(it.id) ?? 0) > 0 ? (i) => void pedirDevolver(i) : undefined}
              />
            ))}
          </div>
        )}

        <div className="sticky bottom-0 space-y-3 rounded-b-lg border-t bg-background p-3">
          {totales ? (
            <div className="space-y-0.5 text-sm text-muted-foreground">
              <div className="flex justify-between">
                <span>Subtotal</span>
                <span className="tabular-nums">{formatCurrency(totales.subtotal)}</span>
              </div>
              <div className="flex justify-between">
                <span>ITBIS</span>
                <span className="tabular-nums">{formatCurrency(totales.itbisAmount)}</span>
              </div>
              {totales.propinaLegal > 0 && (
                <div className="flex justify-between">
                  <span>Propina legal (10 %)</span>
                  <span className="tabular-nums">{formatCurrency(totales.propinaLegal)}</span>
                </div>
              )}
              <div className="flex items-baseline justify-between">
                <span>Total</span>
                <span className="text-xl font-bold tabular-nums text-foreground">{formatCurrency(totales.total)}</span>
              </div>
            </div>
          ) : enPartes ? (
            <div className="space-y-0.5 text-sm text-muted-foreground">
              <div className="flex justify-between">
                <span>Pagado</span>
                <span className="tabular-nums">{formatCurrency(enPartes.pagado)}</span>
              </div>
              <div className="flex justify-between font-medium text-foreground">
                <span>Falta</span>
                <span className="tabular-nums">{formatCurrency(enPartes.falta)}</span>
              </div>
              <div className="flex items-baseline justify-between">
                <span>Total</span>
                <span className="text-xl font-bold tabular-nums text-foreground">{formatCurrency(enPartes.total)}</span>
              </div>
            </div>
          ) : ajustes || (itbisIncluido === undefined && !sucursalesCargando && !config.loading && !config.settingsError) ? (
            // Ya se leyó todo y aun así no hay cuenta: falta el producto de un plato o la
            // sucursal del pedido. Se dice en vez de dejar el esqueleto para siempre.
            <div role="alert" className="flex flex-wrap items-center justify-between gap-2 text-sm">
              <span className="text-destructive">
                No se pudo calcular la cuenta: falta un producto del menú o la sucursal del pedido.
              </span>
              <Button variant="outline" size="sm" onClick={() => window.location.reload()}>Recargar</Button>
            </div>
          ) : (
            <AjustesPendientes config={config} />
          )}
          {conCuarto && (
            <div className="space-y-0.5 text-xs text-muted-foreground">
              {!conCuarto.todo && <p>{conHabitacion('Una parte se cobró con la habitación', habitacion)}.</p>}
              {conCuarto.comprobantes.map((c) => (
                <p key={c.id}>
                  Comprobante: <span className="font-medium text-foreground">{c.ncf || 'Sin comprobante'}</span>
                  {/* Con dos sitios de cobro, cada comprobante con lo suyo. */}
                  {!conCuarto.todo
                    && ` · ${c.habitacion ? conHabitacion('Habitación', habitacion) : 'Restaurante'} · ${formatCurrency(c.total)}`}
                </p>
              ))}
            </div>
          )}
          {order.tipWaived && (
            <p className="text-xs text-muted-foreground">
              Sin el 10 % de ley{order.tipWaivedReason && `: ${order.tipWaivedReason}`}
            </p>
          )}
          {abierto && ajustes && propinaSinDesglosar(ajustes) && (
            <p role="alert" className="text-xs text-destructive">
              El 10 % está incluido en el precio, pero los precios de esta sucursal no traen el ITBIS. Para cobrar este
              pedido, corrígelo en Configuración del restaurante.
            </p>
          )}

          {cobrado && puedeOperar && !pendiente && hayEnviados && (
            <p className="text-xs text-muted-foreground">
              {puedeDevolver
                ? 'Para quitar un plato ya cobrado, usa «Devolver» en ese plato: se devuelve de su factura y el plato queda anulado.'
                : 'Un plato ya cobrado solo lo devuelve un administrador, con «Devolver».'}
            </p>
          )}

          {puedeOperar && !cancelado && !config.loading && (
            <div className="grid gap-2 sm:grid-cols-2">
              {listos.length > 1 && (
                <Button variant="secondary" disabled={busy} onClick={() => void entregarPlatos(listos.map((i) => i.id))}>
                  Entregar los {listos.length} listos
                </Button>
              )}
              {puedeEnviar && porEnviar.length > 0 && (
                <Button variant="secondary" disabled={busy} onClick={() => void enviar(false)}>
                  Enviar a cocina ({porEnviar.reduce((s, i) => s + i.quantity, 0)})
                </Button>
              )}
              {puedeEnviar && retenidos.length > 0 && (
                <Button variant="outline" disabled={busy} onClick={() => void enviar(true)}>
                  {porEnviar.length > 0 ? 'Enviar también lo retenido' : 'Enviar lo retenido'}
                </Button>
              )}
              {puedeCargar && stayDelCuarto && (
                <div className="flex flex-wrap gap-2 sm:col-span-2">
                  <Button className="flex-1" disabled={busy} onClick={() => void cargarALaSuya()}>
                    {conHabitacion('Cargar a la habitación', habitacion)}
                  </Button>
                  <Button variant="outline" disabled={busy} onClick={() => setCargando(true)}>
                    Otra habitación
                  </Button>
                </div>
              )}
              {abierto && (
                <div className="flex flex-wrap gap-2 sm:col-span-2">
                  {puedeDividir && (
                    <Button variant="outline" disabled={busy || !ajustes} onClick={() => setDividiendo(true)}>
                      Dividir
                    </Button>
                  )}
                  <Button
                    className="flex-1" variant={puedeCargar && stayDelCuarto ? 'outline' : 'default'}
                    disabled={busy || vivos.length === 0 || !pendiente} onClick={() => void cobrar()}
                  >
                    {partes ? 'Cobrar lo que falta' : modo === 'upfront' ? 'Cobrar y enviar' : 'Cobrar'}
                  </Button>
                  {puedeCargar && !stayDelCuarto && (
                    <Button variant="outline" className="flex-1" disabled={busy} onClick={() => setCargando(true)}>
                      Cargar a habitación
                    </Button>
                  )}
                </div>
              )}
              {cargadoACuarto && (
                <Button variant="outline" className="sm:col-span-2" disabled={busy} onClick={() => void regresar()}>
                  Regresar al Restaurante
                </Button>
              )}
              {cobrado && pendiente && (
                <Button className="sm:col-span-2" disabled={busy} onClick={() => void reabrir()}>
                  Abrir de nuevo para cobrar
                </Button>
              )}
            </div>
          )}
        </div>
      </CardContent>
    </Card>
  );

  const panelMenu = (
    <div className="space-y-3">
      <div className="relative">
        <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
        <Input
          className="pl-9"
          placeholder="Buscar plato"
          value={busqueda}
          onChange={(e) => setBusqueda(e.target.value)}
          aria-label="Buscar plato"
        />
      </div>
      {nombresCat.length > 1 && (
        <div className="-mx-1 flex gap-2 overflow-x-auto px-1 pb-1">
          {[TODAS, ...nombresCat].map((c) => (
            <button
              key={c}
              type="button"
              onClick={() => setCategoria(c)}
              className={`shrink-0 rounded-full border px-3 py-1.5 text-sm ${categoria === c ? 'border-primary bg-primary text-primary-foreground' : 'hover:bg-muted'}`}
            >
              {c === TODAS ? 'Todos' : c}
            </button>
          ))}
        </div>
      )}
      {menu.loading && menu.items.length === 0 ? (
        <Skeleton className="h-40 w-full" />
      ) : ofrecidos.length === 0 ? (
        <p className="text-sm text-muted-foreground">El menú de hoy está vacío.</p>
      ) : visibles.length === 0 ? (
        <p className="text-sm text-muted-foreground">Nada coincide con la búsqueda.</p>
      ) : (
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
          {visibles.map((p) => {
            const agotado = p.menu.soldOutOn === hoy;
            return (
              <button
                key={p.product.id}
                type="button"
                disabled={agotado || busy}
                onClick={() => tocarPlato(p)}
                className="flex min-h-[4.5rem] flex-col justify-between rounded-lg border bg-card p-2.5 text-left transition hover:border-primary active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-50 disabled:active:scale-100"
              >
                <span className={`line-clamp-2 text-sm font-medium leading-tight ${agotado ? 'line-through' : ''}`}>{p.product.name}</span>
                <span className="mt-1 flex items-center justify-between gap-1 text-xs text-muted-foreground">
                  <span>{formatCurrency(p.product.price)}</span>
                  {agotado ? <span>Agotado</span>
                    : faltan.platos.has(p.product.id) ? <span className="font-medium text-amber-700">Falta {faltan.platos.get(p.product.id)}</span>
                    : p.groups.length > 0 ? <span>Opciones…</span> : null}
                </span>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );

  return (
    <div className="space-y-4">
      <div className="flex items-start gap-2">
        <Button variant="ghost" size="icon" asChild className="shrink-0">
          <Link href="/restaurante" aria-label="Volver a Pedidos"><ArrowLeft className="h-5 w-5" /></Link>
        </Button>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-2xl font-bold tracking-tight">Pedido #{order.number}</h1>
            <span className={`rounded-full px-2 py-0.5 text-xs font-semibold ${etiquetaEstado.c}`}>{etiquetaEstado.t}</span>
          </div>
          <div className="text-sm text-muted-foreground">
            {ORDER_TYPE_LABEL[order.orderType]}
            {lugar && ` · ${lugar}`}
            {order.customerName && ` · ${order.customerName}`}
            {order.customerPhone && ` · ${order.customerPhone}`}
            {` · ${camarero ?? 'Sin camarero'}`}
            {!cancelado && ` · ${minutos} min`}
          </div>
        </div>
      </div>

      {!mismaSucursal && (
        <p className="rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-800">
          Este pedido es de otra sucursal. Cambia a esa sucursal para trabajarlo.
        </p>
      )}
      {cancelado && (order.mergedInto ? (
        // Se unió a otra cuenta: sus platos están allá.
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-red-200 bg-red-50 p-3 text-sm text-red-700">
          <span>{order.cancelReason ?? 'Este pedido está cancelado.'}</span>
          <Button variant="outline" size="sm" asChild>
            <Link href={rutaDelPedido(order.mergedInto)}>Ir a la cuenta</Link>
          </Button>
        </div>
      ) : (
        <p className="rounded-md border border-red-200 bg-red-50 p-3 text-sm text-red-700">Este pedido está cancelado.</p>
      ))}

      {accionesSecundarias}

      {puedeAgregar && (
        <div className="grid grid-cols-2 gap-2 lg:hidden">
          <Button variant={vista === 'cuenta' ? 'default' : 'outline'} onClick={() => setVista('cuenta')}>
            Cuenta ({vivos.length})
          </Button>
          <Button variant={vista === 'menu' ? 'default' : 'outline'} onClick={() => setVista('menu')}>
            Agregar platos
          </Button>
        </div>
      )}

      {puedeAgregar ? (
        <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,26rem)]">
          <div className={vista === 'menu' ? '' : 'hidden lg:block'}>{panelMenu}</div>
          <div className={vista === 'cuenta' ? '' : 'hidden lg:block'}>{cuenta}</div>
        </div>
      ) : (
        <div className="max-w-2xl">{cuenta}</div>
      )}

      {/* Plato con opciones */}
      <Dialog open={!!elegir} onOpenChange={(o) => !o && !busy && setElegir(null)}>
        <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{elegir?.product.name}</DialogTitle>
            <DialogDescription>{elegir ? formatCurrency(elegir.product.price) : ''}</DialogDescription>
          </DialogHeader>
          {elegir && (
            <ElegirOpciones
              key={`${elegir.product.id}-${vez}`}
              groups={elegir.groups}
              hoy={hoy}
              basePrice={elegir.product.price}
              faltantes={faltan.opciones}
              onConfirm={(ids, note, quantity, hold) => void agregar(elegir, ids, note, quantity, hold)}
            />
          )}
        </DialogContent>
      </Dialog>

      {/* ¿Vender igual? (un ingrediente no alcanza) */}
      <VenderIgualDialog
        mensaje={vender?.mensaje ?? null}
        onCancel={() => setVender(null)}
        onVender={() => {
          const v = vender;
          setVender(null);
          if (v) void agregar(v.plato, v.ids, v.note, v.quantity, v.hold, true);
        }}
      />

      {/* Dividir la cuenta */}
      {ajustes && (
        <DividirDialog
          open={dividiendo && abierto}
          onOpenChange={setDividiendo}
          orderId={order.id}
          items={items}
          falta={falta}
          ajustes={ajustes}
          busy={busy}
          onCobrar={(parte) => cobrar(parte)}
        />
      )}

      {/* Cargar a habitación. No se cierra si el pedido cambia: así se lee el porqué. */}
      <CargarHabitacionDialog
        open={cargando}
        onOpenChange={setCargando}
        branchId={order.branchId}
        orderId={order.id}
        orderNumber={order.number}
        onCargado={(cuarto) => { avisarCargado(cuarto); void load(); }}
        onFallo={() => void load()}
      />

      {/* ¿De cuál factura se devuelve el plato? */}
      <Dialog open={!!eligiendo} onOpenChange={(o) => !o && setEligiendo(null)}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>¿De cuál factura?</DialogTitle>
            <DialogDescription>
              {eligiendo ? `«${eligiendo.plato.name}» se cobró en más de una factura.` : ''}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-2">
            {eligiendo?.opciones.map((o) => (
              <Button
                key={o.sale.id}
                variant="outline"
                className="h-auto w-full justify-between gap-3 py-2"
                onClick={() => { setDevolviendo(o); setEligiendo(null); }}
              >
                <span>{o.sale.ncf || 'Sin comprobante'}</span>
                <span className="text-xs text-muted-foreground">Quedan {o.quedan.toLocaleString('es-DO', { maximumFractionDigits: 3 })}</span>
              </Button>
            ))}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setEligiendo(null)}>Cerrar</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Devolver el plato: el diálogo de la venta, con el plato ya puesto */}
      {devolviendo && (
        <DevolverArticulosDialog
          sale={devolviendo.sale}
          open
          onOpenChange={(o) => { if (!o) { setDevolviendo(null); void load(); } }}
          preseleccion={{ saleItemId: devolviendo.saleItemId, quantity: devolviendo.quedan }}
        />
      )}

      {/* Anular plato enviado */}
      <Dialog open={!!anulando} onOpenChange={(o) => !o && !busy && setAnulando(null)}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Anular plato</DialogTitle>
            <DialogDescription>
              {anulando ? `${anulando.quantity}× ${anulando.name}. ` : ''}Ya se envió a cocina: escribe el motivo.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-2">
            <Label htmlFor="anular-motivo">Motivo</Label>
            <Textarea id="anular-motivo" value={motivo} onChange={(e) => setMotivo(e.target.value)} placeholder="El cliente lo cambió, salió mal…" />
          </div>
          <DialogFooter className="gap-2">
            <Button variant="outline" disabled={busy} onClick={() => setAnulando(null)}>Cerrar</Button>
            <Button variant="destructive" disabled={busy || !motivo.trim()} onClick={() => void confirmarAnular()}>Anular plato</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Mover de mesa */}
      <Dialog open={moviendo} onOpenChange={(o) => !o && !busy && setMoviendo(false)}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{order.placeId ? 'Mover de mesa' : 'Poner en mesa'}</DialogTitle>
            <DialogDescription>Pedido #{order.number}{mesas ? `, ahora en ${mesas}` : ''}.</DialogDescription>
          </DialogHeader>
          <div className="space-y-2">
            <Label htmlFor="mover-mesa">Mesa</Label>
            <select id="mover-mesa" className={SELECT_CLASS} value={nuevaMesa} onChange={(e) => setNuevaMesa(e.target.value)}>
              <option value="" disabled={order.orderType === 'table'}>
                {order.orderType === 'table' ? 'Elige la mesa…' : 'Sin mesa'}
              </option>
              {config.places.filter((p) => p.isActive || p.id === order.placeId).map((p) => {
                // Solo la cuenta abierta ocupa la mesa: un pedido ya cobrado puede ir a una mesa con cuenta.
                const ocupada = abierto && ocupadas.has(p.id);
                return (
                  <option key={p.id} value={p.id} disabled={ocupada}>
                    {p.name}{ocupada ? ' (ocupada)' : ''}
                  </option>
                );
              })}
            </select>
          </div>
          <DialogFooter className="gap-2">
            <Button variant="outline" disabled={busy} onClick={() => setMoviendo(false)}>Cerrar</Button>
            <Button
              disabled={busy || (nuevaMesa || null) === order.placeId || (order.orderType === 'table' && !nuevaMesa)}
              onClick={() => void confirmarMover()}
            >
              Mover
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Unir mesa */}
      <Dialog open={uniendo} onOpenChange={(o) => !o && !busy && setUniendo(false)}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Unir mesa</DialogTitle>
            <DialogDescription>Pedido #{order.number}{mesas ? `, ahora en ${mesas}` : ''}.</DialogDescription>
          </DialogHeader>
          <div className="space-y-2">
            <Label htmlFor="unir-mesa">Mesa</Label>
            <select id="unir-mesa" className={SELECT_CLASS} value={mesaAUnir} onChange={(e) => setMesaAUnir(e.target.value)}>
              <option value="" disabled>Elige la mesa…</option>
              {config.places
                .filter((p) => p.isActive && p.id !== order.placeId && !order.joinedPlaceIds.includes(p.id))
                .map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}{ocupadasUnir.has(p.id) ? ' (tiene cuenta: se pasan sus platos)' : ''}
                  </option>
                ))}
            </select>
          </div>
          <DialogFooter className="gap-2">
            <Button variant="outline" disabled={busy} onClick={() => setUniendo(false)}>Cerrar</Button>
            <Button disabled={busy || !mesaAUnir} onClick={() => void confirmarUnir()}>Unir</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Cambiar camarero */}
      <Dialog open={cambiandoCamarero} onOpenChange={(o) => !o && !busy && setCambiandoCamarero(false)}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Cambiar camarero</DialogTitle>
            <DialogDescription>Pedido #{order.number}. Ahora lo atiende {camarero ?? 'nadie'}.</DialogDescription>
          </DialogHeader>
          <div className="space-y-2">
            <Label htmlFor="cambiar-camarero">Camarero</Label>
            <select id="cambiar-camarero" className={SELECT_CLASS} value={nuevoCamarero} onChange={(e) => setNuevoCamarero(e.target.value)}>
              <option value="">Sin camarero</option>
              {config.staff.filter((s) => s.isActive || s.id === order.staffId).map((s) => (
                <option key={s.id} value={s.id}>{s.name}</option>
              ))}
            </select>
          </div>
          <DialogFooter className="gap-2">
            <Button variant="outline" disabled={busy} onClick={() => setCambiandoCamarero(false)}>Cerrar</Button>
            <Button disabled={busy || (nuevoCamarero || null) === order.staffId} onClick={() => void confirmarCamarero()}>Guardar</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Quitar el 10 % de ley */}
      <Dialog open={quitandoPropina} onOpenChange={(o) => !o && !busy && setQuitandoPropina(false)}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Quitar el 10 %</DialogTitle>
            <DialogDescription>
              El pedido #{order.number} se cobra sin la propina legal. Queda guardado quién la quitó y por qué.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-2">
            <Label htmlFor="propina-motivo">Motivo</Label>
            <Textarea id="propina-motivo" value={motivoPropina} onChange={(e) => setMotivoPropina(e.target.value)} placeholder="El cliente no quedó conforme, es de la casa…" />
          </div>
          <DialogFooter className="gap-2">
            <Button variant="outline" disabled={busy} onClick={() => setQuitandoPropina(false)}>Cerrar</Button>
            <Button disabled={busy || !motivoPropina.trim()} onClick={() => void confirmarQuitarPropina()}>Quitar el 10 %</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Cancelar pedido */}
      <Dialog open={cancelando} onOpenChange={(o) => !o && !busy && setCancelando(false)}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Cancelar pedido #{order.number}</DialogTitle>
            <DialogDescription>
              {hayEnviados
                ? 'Hay platos que ya salieron a cocina: se anulan y hay que escribir el motivo.'
                : 'Se quitan todos los platos y el pedido se cierra sin cobrar.'}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-2">
            <Label htmlFor="cancelar-motivo">Motivo{hayEnviados ? '' : ' (opcional)'}</Label>
            <Textarea id="cancelar-motivo" value={motivoCancelar} onChange={(e) => setMotivoCancelar(e.target.value)} placeholder="El cliente se fue, se abrió por error…" />
          </div>
          <DialogFooter className="gap-2">
            <Button variant="outline" disabled={busy} onClick={() => setCancelando(false)}>Cerrar</Button>
            <Button
              variant="destructive"
              disabled={busy || (hayEnviados && !motivoCancelar.trim())}
              onClick={() => void confirmarCancelar()}
            >
              Cancelar pedido
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
