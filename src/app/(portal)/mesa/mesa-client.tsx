'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { BellRing, Receipt, Trash2 } from 'lucide-react';
import { supabase } from '@/lib/supabase/client';
import { formatCurrency } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { ElegirOpciones } from '@/components/restaurante/elegir-opciones';
import { nombreDelPlato, precioDelPlato } from '@/lib/restaurante';
import {
  agregarAlCarrito, errorDelCarrito, excedeElMaximo, MAX_CANTIDAD_QR, MAX_NOTA_PLATO_QR, ESTADO_PLATO_CLIENTE, estadoDeSolicitud,
  gruposDelPlato, paraEnviar, subtotalDelCarrito, DISPOSITIVO_VALIDO, nuevoIdDeDispositivo, mensajeParaCliente,
  quitarLosQueYaNoHay, ERROR_DEL_NEGOCIO,
  type EstadoQr, type LineaCarritoQr, type MenuQr,
} from '@/lib/restaurante-qr';

const CLAVE_DISPOSITIVO = 'sellalles-mesa-dispositivo';
const CADA_MS = 15_000;
const INACTIVO = 'Este QR no está activo.';

const TIPO_SOLICITUD = { order: 'Pedido', waiter: 'Llamada al camarero', bill: 'Cuenta' } as const;

/** El id de este teléfono: el guardado o uno nuevo. Nunca lanza error; '' si no se pudo
 *  generar (los botones de enviar quedan desactivados). */
function dispositivoDeEsteTelefono(): string {
  try {
    const guardado = localStorage.getItem(CLAVE_DISPOSITIVO);
    if (guardado && DISPOSITIVO_VALIDO.test(guardado)) return guardado;
  } catch {
    // Sin almacenamiento (modo privado): el id nuevo vale para esta visita.
  }
  const nuevo = nuevoIdDeDispositivo(typeof crypto === 'undefined' ? undefined : crypto);
  if (nuevo) {
    try {
      localStorage.setItem(CLAVE_DISPOSITIVO, nuevo);
    } catch {
      // Vale para esta visita.
    }
  }
  return nuevo;
}

export default function MesaClient() {
  const params = useSearchParams();
  const code = (params.get('c') ?? '').trim();

  const [dispositivo, setDispositivo] = useState('');
  const [menu, setMenu] = useState<MenuQr | null>(null);
  const [fallo, setFallo] = useState<string | null>(null);
  const [cargando, setCargando] = useState(true);
  const [estado, setEstado] = useState<EstadoQr | null>(null);

  const [carrito, setCarrito] = useState<LineaCarritoQr[]>([]);
  const [nombre, setNombre] = useState('');
  const [nota, setNota] = useState('');
  const [elegir, setElegir] = useState<MenuQr['platos'][number] | null>(null);
  const [enviando, setEnviando] = useState(false);
  const [aviso, setAviso] = useState<{ tipo: 'ok' | 'error'; texto: string } | null>(null);
  /** Sube con «Reintentar»: vuelve a pedir el menú sin recargar la página. */
  const [intento, setIntento] = useState(0);

  useEffect(() => { setDispositivo(dispositivoDeEsteTelefono()); }, []);

  useEffect(() => {
    if (!code) { setFallo(INACTIVO); setCargando(false); return; }
    let vivo = true;
    supabase.rpc('restaurante_qr_menu', { p_codigo: code }).then(({ data, error }) => {
      if (!vivo) return;
      if (error) setFallo(mensajeParaCliente(error));
      else if (!data) setFallo(INACTIVO);
      else setMenu(data as MenuQr);
      setCargando(false);
    });
    return () => { vivo = false; };
  }, [code, intento]);

  const reintentar = () => { setFallo(null); setCargando(true); setIntento((n) => n + 1); };

  // Tras un error del negocio al enviar (p. ej. «“X” no hay hoy.»): el menú otra vez y
  // fuera del carrito los platos que ya no salen. El aviso del servidor se queda.
  const recargarMenu = useCallback(async () => {
    if (!code) return;
    const { data, error } = await supabase.rpc('restaurante_qr_menu', { p_codigo: code });
    if (error) {
      if (error.message === INACTIVO) { setMenu(null); setFallo(INACTIVO); }
      return;
    }
    if (!data) return;
    const nuevo = data as MenuQr;
    setMenu(nuevo);
    setCarrito((c) => quitarLosQueYaNoHay(c, nuevo));
  }, [code]);

  const refrescar = useCallback(async () => {
    if (!code || !dispositivo) return;
    const { data, error } = await supabase.rpc('restaurante_qr_estado', { p_codigo: code, p_dispositivo: dispositivo });
    if (error) {
      // Si apagaron el QR mientras la página estaba abierta; otros errores se callan.
      if (error.message === INACTIVO) { setMenu(null); setFallo(INACTIVO); }
      return;
    }
    if (data) setEstado(data as EstadoQr);
  }, [code, dispositivo]);

  // Sin tiempo real para anon: se pregunta cada 15 s, solo con la página a la vista.
  useEffect(() => {
    if (!menu) return;
    void refrescar();
    const id = setInterval(() => { if (document.visibilityState === 'visible') void refrescar(); }, CADA_MS);
    const alVolver = () => { if (document.visibilityState === 'visible') void refrescar(); };
    document.addEventListener('visibilitychange', alVolver);
    return () => { clearInterval(id); document.removeEventListener('visibilitychange', alVolver); };
  }, [menu, refrescar]);

  const porCategoria = useMemo(() => {
    const grupos = new Map<string, MenuQr['platos']>();
    for (const p of [...(menu?.platos ?? [])].sort((a, b) => a.posicion - b.posicion)) {
      const c = p.categoria ?? 'Menú';
      grupos.set(c, [...(grupos.get(c) ?? []), p]);
    }
    return Array.from(grupos.entries());
  }, [menu]);

  const agregar = (p: MenuQr['platos'][number], ids: string[], notaPlato: string, cantidad: number) => {
    const elegidas = gruposDelPlato(p).flatMap((g) => g.options).filter((o) => ids.includes(o.id));
    const nueva: LineaCarritoQr = {
      productId: p.productId, cantidad, opciones: ids, nota: notaPlato || null,
      nombre: nombreDelPlato(p.nombre, elegidas), precio: precioDelPlato(p.precio, elegidas),
    };
    const pasa = excedeElMaximo(carrito, nueva);
    setCarrito((c) => agregarAlCarrito(c, {
      productId: p.productId,
      cantidad,
      opciones: ids,
      nota: notaPlato || null,
      nombre: nombreDelPlato(p.nombre, elegidas),
      precio: precioDelPlato(p.precio, elegidas),
    }));
    setElegir(null);
    setAviso(pasa ? { tipo: 'error', texto: `Máximo ${MAX_CANTIDAD_QR} de cada plato.` } : null);
  };

  const tocar = (p: MenuQr['platos'][number]) => {
    if (p.grupos.length > 0) setElegir(p);
    else agregar(p, [], '', 1);
  };

  const enviarPedido = async () => {
    const err = errorDelCarrito(carrito);
    if (err) { setAviso({ tipo: 'error', texto: err }); return; }
    setEnviando(true);
    const { error } = await supabase.rpc('restaurante_qr_enviar', {
      p_codigo: code, p_dispositivo: dispositivo, p_tipo: 'order',
      p_platos: paraEnviar(carrito), p_nombre: nombre.trim() || null, p_nota: nota.trim() || null,
    });
    setEnviando(false);
    if (error) {
      setAviso({ tipo: 'error', texto: mensajeParaCliente(error) });
      if (error.code === ERROR_DEL_NEGOCIO) void recargarMenu();
      return;
    }
    setCarrito([]);
    setNota('');
    setAviso({ tipo: 'ok', texto: 'Listo, tu pedido se envió.' });
    void refrescar();
  };

  const avisar = async (tipo: 'waiter' | 'bill') => {
    setEnviando(true);
    const { error } = await supabase.rpc('restaurante_qr_enviar', {
      p_codigo: code, p_dispositivo: dispositivo, p_tipo: tipo,
      p_platos: null, p_nombre: nombre.trim() || null, p_nota: null,
    });
    setEnviando(false);
    if (error) { setAviso({ tipo: 'error', texto: mensajeParaCliente(error) }); return; }
    setAviso({ tipo: 'ok', texto: 'Listo, ya le avisamos.' });
    void refrescar();
  };

  if (cargando || !menu) {
    return (
      <main className="flex min-h-screen items-center justify-center bg-slate-50 p-6 text-slate-900">
        <div className="max-w-sm text-center">
          <h1 className="text-xl font-semibold">{cargando ? 'Cargando el menú…' : fallo === INACTIVO ? INACTIVO : 'No se pudo cargar'}</h1>
          {!cargando && fallo !== INACTIVO && (
            <>
              <p className="mt-2 text-slate-600">{fallo || 'Vuelve a intentarlo en un momento.'}</p>
              <Button type="button" className="mt-4 h-12 px-6" onClick={reintentar}>Reintentar</Button>
            </>
          )}
        </div>
      </main>
    );
  }

  const subtotal = subtotalDelCarrito(carrito);
  const unidades = carrito.reduce((s, l) => s + l.cantidad, 0);
  const solicitudes = estado?.solicitudes ?? [];
  const pedido = estado?.pedido ?? null;

  return (
    <main className="min-h-screen bg-slate-50 px-4 pb-72 pt-6 text-slate-900">
      <div className="mx-auto max-w-md space-y-5">
        <header className="text-center">
          {menu.logo && <img src={menu.logo} alt="" className="mx-auto mb-2 max-h-16 max-w-[60%] object-contain" />}
          <h1 className="text-lg font-semibold">{menu.negocio}</h1>
          <p className="text-sm text-slate-500">{menu.mesa}</p>
        </header>

        <div className="grid grid-cols-2 gap-2">
          <Button type="button" variant="outline" className="h-12 bg-white" disabled={enviando || !dispositivo} onClick={() => void avisar('waiter')}>
            <BellRing className="mr-2 h-4 w-4" aria-hidden />Llamar al camarero
          </Button>
          <Button type="button" variant="outline" className="h-12 bg-white" disabled={enviando || !dispositivo} onClick={() => void avisar('bill')}>
            <Receipt className="mr-2 h-4 w-4" aria-hidden />Pedir la cuenta
          </Button>
        </div>

        {aviso && (
          <p role={aviso.tipo === 'error' ? 'alert' : 'status'}
            className={`rounded-md px-3 py-2 text-sm ${aviso.tipo === 'error' ? 'bg-red-50 text-red-800' : 'bg-emerald-50 text-emerald-800'}`}>
            {aviso.texto}
          </p>
        )}

        {(solicitudes.length > 0 || pedido) && (
          <section className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
            <h2 className="mb-2 text-sm font-semibold uppercase tracking-wide text-slate-500">Tu pedido</h2>
            {solicitudes.length > 0 && (
              <ul className="space-y-1.5 text-sm">
                {solicitudes.map((s) => (
                  <li key={s.id}>
                    <span className="font-medium">{TIPO_SOLICITUD[s.tipo]}</span>
                    {' · '}
                    <span className={s.estado === 'rejected' ? 'text-red-700' : s.estado === 'pending' ? 'text-amber-700' : 'text-emerald-700'}>
                      {estadoDeSolicitud(s.tipo, s.estado)}
                    </span>
                    {s.estado === 'rejected' && s.motivo && <p className="text-slate-600">{s.motivo}</p>}
                  </li>
                ))}
              </ul>
            )}
            {pedido && pedido.platos.length > 0 && (
              <ul className={`space-y-1 text-sm ${solicitudes.length > 0 ? 'mt-3 border-t border-slate-100 pt-3' : ''}`}>
                {pedido.platos.map((p, i) => (
                  <li key={i} className="flex justify-between gap-3">
                    <span>{p.cantidad} × {p.nombre}</span>
                    <span className="shrink-0 text-slate-500">{ESTADO_PLATO_CLIENTE[p.estado]}</span>
                  </li>
                ))}
              </ul>
            )}
          </section>
        )}

        {porCategoria.map(([categoria, platos]) => (
          <section key={categoria}>
            <h2 className="mb-2 text-sm font-semibold uppercase tracking-wide text-slate-500">{categoria}</h2>
            <ul className="space-y-2">
              {platos.map((p) => (
                <li key={p.productId}>
                  <button type="button" onClick={() => tocar(p)}
                    className="flex w-full items-center gap-3 rounded-xl border border-slate-200 bg-white p-3 text-left shadow-sm active:bg-slate-50">
                    {p.imagen && <img src={p.imagen} alt="" className="h-16 w-16 shrink-0 rounded-lg object-cover" />}
                    <span className="flex-1 font-medium">{p.nombre}</span>
                    <span className="shrink-0 text-sm text-slate-600">{formatCurrency(p.precio)}</span>
                  </button>
                </li>
              ))}
            </ul>
          </section>
        ))}
        {menu.platos.length === 0 && <p className="text-center text-slate-500">Hoy no hay platos para pedir por aquí.</p>}

        <div className="space-y-0.5 text-center text-xs text-slate-400">
          {!menu.itbisIncluido && <p>Precios sin ITBIS</p>}
          {menu.propina.aplica && !menu.propina.incluida && <p>Se suma el 10 % de ley</p>}
        </div>
      </div>

      <div className="fixed inset-x-0 bottom-0 border-t border-slate-200 bg-white p-3 shadow-[0_-4px_12px_rgba(0,0,0,0.06)]">
        <div className="mx-auto max-w-md space-y-2">
          {carrito.length > 0 && (
            <ul className="max-h-32 space-y-1 overflow-y-auto text-sm">
              {carrito.map((l, i) => (
                <li key={i} className="flex items-center justify-between gap-2">
                  <span className="min-w-0 flex-1">
                    {l.cantidad} × {l.nombre}
                    {l.nota && <span className="block truncate text-xs text-slate-500">{l.nota}</span>}
                  </span>
                  <span className="shrink-0">{formatCurrency(l.precio * l.cantidad)}</span>
                  <button type="button" aria-label="Quitar" className="p-1 text-slate-400" onClick={() => setCarrito((c) => c.filter((_, j) => j !== i))}>
                    <Trash2 className="h-4 w-4" />
                  </button>
                </li>
              ))}
            </ul>
          )}
          <div className="grid grid-cols-2 gap-2">
            <Input value={nombre} maxLength={40} onChange={(e) => setNombre(e.target.value)} placeholder="Tu nombre (opcional)" aria-label="Tu nombre" />
            <Input value={nota} maxLength={200} onChange={(e) => setNota(e.target.value)} placeholder="Nota (opcional)" aria-label="Nota del pedido" />
          </div>
          <Button type="button" className="h-12 w-full" disabled={enviando || !dispositivo || carrito.length === 0} onClick={() => void enviarPedido()}>
            Enviar pedido{unidades > 0 ? ` · ${formatCurrency(subtotal)}` : ''}
          </Button>
        </div>
      </div>

      <Dialog open={!!elegir} onOpenChange={(o) => { if (!o) setElegir(null); }}>
        <DialogContent className="max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{elegir?.nombre}</DialogTitle>
            <DialogDescription>{elegir ? formatCurrency(elegir.precio) : ''}</DialogDescription>
          </DialogHeader>
          {elegir && (
            <ElegirOpciones
              key={elegir.productId}
              groups={gruposDelPlato(elegir)}
              hoy={menu.hoy}
              basePrice={elegir.precio}
              permitirRetener={false}
              cantidadMaxima={MAX_CANTIDAD_QR}
              notaMaxima={MAX_NOTA_PLATO_QR}
              onConfirm={(ids, notaPlato, cantidad) => agregar(elegir, ids, notaPlato, cantidad)}
            />
          )}
        </DialogContent>
      </Dialog>
    </main>
  );
}
