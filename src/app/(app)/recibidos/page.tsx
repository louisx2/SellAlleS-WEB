'use client';

import { Suspense, useEffect, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { PackageOpen, Search } from 'lucide-react';
import { EstadoCompra } from '@/components/compras/estado-compra';
import { GuiaCompraDialog } from '@/components/compras/guia-compra-dialog';
import { PageHeader } from '@/components/page-header';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { DescartarDialog } from '@/components/recibidos/descartar-dialog';
import { DetalleRecibidoDialog } from '@/components/recibidos/detalle-recibido-dialog';
import { EstadoDeRecibido } from '@/components/recibidos/estado-recibido';
import { PonerEnVentaDialog } from '@/components/recibidos/poner-en-venta-dialog';
import { TiposTab } from '@/components/recibidos/tipos-tab';
import { useAuth } from '@/context/auth-provider';
import { useCompanyProfile } from '@/context/company-profile-provider';
import { useModules } from '@/context/modules-provider';
import { useProducts } from '@/context/product-provider';
import { usePermission } from '@/hooks/use-permission';
import { copiarFotosAlVehiculo, useRecibidos, useTiposDeRecibido, type FiltroDeRecibidos, type Recibido } from '@/hooks/use-recibidos';
import { useToast } from '@/hooks/use-toast';
import { compraDelArticulo, type ComprobanteCompra } from '@/lib/comprobante-compra';
import { formatCurrency } from '@/lib/utils';

const PESTANAS: { key: FiltroDeRecibidos; label: string }[] = [
  { key: 'received', label: 'Por revisar' },
  { key: 'for_sale', label: 'En venta' },
  { key: 'discarded', label: 'Descartados' },
  { key: 'returned', label: 'Devueltos' },
  { key: 'todos', label: 'Todos' },
  { key: 'comprobante', label: 'Comprobante pendiente' },
];

// Artículos que los clientes entregaron como parte de pago. No están en el inventario
// hasta que alguien los revisa y los pone en venta.
// La página se exporta estática y useSearchParams necesita su Suspense.
export default function RecibidosPage() {
  return <Suspense><Recibidos /></Suspense>;
}

function Recibidos() {
  const { toast } = useToast();
  const { appUser } = useAuth();
  const companyId = appUser?.impersonatedCompanyId || appUser?.companyId;
  const canEdit = usePermission('trade-in', 'edit');
  const canCreate = usePermission('trade-in', 'create');
  const { isModuleEnabled } = useModules();
  const { reload: reloadProducts } = useProducts();
  const { profile } = useCompanyProfile();
  // El aviso de arriba llega aquí con ?comprobante=pendiente, también si la página ya estaba abierta.
  const router = useRouter();
  const pideComprobantes = useSearchParams().get('comprobante') === 'pendiente';
  const [elegido, setElegido] = useState<FiltroDeRecibidos>('received');
  const estado: FiltroDeRecibidos = pideComprobantes ? 'comprobante' : elegido;
  const setEstado = (f: FiltroDeRecibidos) => {
    if (f !== 'comprobante') setElegido(f);
    if ((f === 'comprobante') !== pideComprobantes) router.replace(f === 'comprobante' ? '/recibidos?comprobante=pendiente' : '/recibidos');
  };
  const [escrito, setEscrito] = useState('');
  const [texto, setTexto] = useState('');
  useEffect(() => { const t = setTimeout(() => setTexto(escrito), 300); return () => clearTimeout(t); }, [escrito]);

  const { items, total, error, loading, porRevisar, cargarMas, reload, editar, descartar, ponerEnVenta } = useRecibidos({ estado, texto });
  // Aparte de los de la pestaña «Tipos»: se releen al volver de ella.
  const { tipos, reload: reloadTipos } = useTiposDeRecibido();
  const [abierto, setAbierto] = useState<Recibido | null>(null);
  const [accion, setAccion] = useState<'ver' | 'vender' | 'descartar'>('ver');
  // El detalle sigue a la lista: después de editar muestra lo nuevo.
  const item = abierto ? items.find((i) => i.id === abierto.id) ?? abierto : null;
  const comoVehiculo = !!item && isModuleEnabled('motoprestamos') && !!tipos.find((t) => t.id === item.typeId)?.isVehicle;
  const cerrar = () => { setAbierto(null); setAccion('ver'); };
  // Al resolverse, el artículo sale de «Comprobante pendiente»: el detalle abierto se queda con cómo quedó.
  const alCambiarLaCompra = (r: Recibido, nueva?: ComprobanteCompra) => {
    if (nueva) setAbierto((a) => (a?.id === r.id ? { ...r, compra: nueva } : a));
    return reload();
  };

  const vender = async (r: Recibido, datos: Record<string, unknown>) => {
    const res = await ponerEnVenta(r.id, datos);
    toast({ title: 'Puesto en venta', description: res.vehicle_id ? 'La unidad está en Vehículos.' : 'Ya está en el inventario.' });
    cerrar();
    void reloadProducts();
    if (res.vehicle_id && companyId) {
      const fallos = await copiarFotosAlVehiculo(companyId, r.id, res.vehicle_id).catch(() => 1);
      if (fallos) toast({ title: 'Faltaron fotos en la ficha', description: 'Agrégalas desde la ficha del vehículo.', variant: 'destructive' });
    }
  };

  return (
    <div>
      <PageHeader title="Recibidos" />
      <Tabs defaultValue="articulos" onValueChange={(v) => { if (v === 'articulos') void reloadTipos(); }}>
        <TabsList className="mb-4">
          <TabsTrigger value="articulos">Artículos</TabsTrigger>
          <TabsTrigger value="tipos">Tipos de artículo</TabsTrigger>
        </TabsList>

        <TabsContent value="tipos"><TiposTab canEdit={canEdit} /></TabsContent>

        <TabsContent value="articulos" className="space-y-4">
          {!!porRevisar?.cantidad && (
            <p className="text-sm text-muted-foreground">
              Por revisar: {porRevisar.cantidad} {porRevisar.cantidad === 1 ? 'artículo' : 'artículos'}, {formatCurrency(porRevisar.valor)} reconocidos a los clientes.
            </p>
          )}
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex flex-wrap gap-1" role="group" aria-label="Estado">
              {PESTANAS.filter((p) => p.key !== 'comprobante' || profile.isFormalized || pideComprobantes).map((p) => (
                <Button key={p.key} size="sm" variant={estado === p.key ? 'default' : 'outline'} aria-pressed={estado === p.key} onClick={() => setEstado(p.key)}>
                  {p.label}
                </Button>
              ))}
            </div>
            <div className="relative sm:w-72">
              <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
              <Input className="pl-8" aria-label="Buscar" placeholder="Descripción, serie o cliente…" value={escrito} onChange={(e) => setEscrito(e.target.value)} />
            </div>
          </div>

          {estado === 'comprobante' && (
            <div className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
              Artículos cuyo comprobante de compra falta o no salió bien. Abre cada uno para resolverlo antes de fin de mes. <GuiaCompraDialog />
            </div>
          )}

          <Card>
            <CardContent className="p-0">
              {error && (
                <div className="p-4 text-sm text-destructive" role="alert">
                  No se pudieron cargar: {error} <Button variant="link" size="sm" onClick={() => void reload()}>Reintentar</Button>
                </div>
              )}
              {items.length === 0 && !error && (
                <p className="p-8 text-center text-sm text-muted-foreground">
                  {loading ? 'Cargando…' : texto ? 'Nada coincide con la búsqueda.' : estado === 'comprobante' ? 'No hay comprobantes de compra por resolver.' : 'No hay artículos aquí. Se reciben al cobrar una venta.'}
                </p>
              )}
              <ul className="divide-y">
                {items.map((r) => {
                  const compra = compraDelArticulo(r.compra, r.id);
                  return (
                  <li key={r.id}>
                    <button type="button" className="flex w-full items-center gap-3 p-3 text-left hover:bg-muted/50" onClick={() => { setAccion('ver'); setAbierto(r); }}>
                      <span className="flex h-14 w-14 shrink-0 items-center justify-center overflow-hidden rounded-md border bg-muted">
                        {r.foto ? <img src={r.foto} alt="" className="h-full w-full object-cover" /> : <PackageOpen className="h-5 w-5 text-muted-foreground" />}
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block break-words font-medium">{r.name}</span>
                        <span className="block break-words text-xs text-muted-foreground">
                          {[r.identifier, r.customerName, r.createdAt.toLocaleDateString('es-DO')].filter(Boolean).join(' · ')}
                        </span>
                      </span>
                      <span className="flex shrink-0 flex-col items-end gap-1">
                        <span className="font-medium">{formatCurrency(r.value)}</span>
                        <EstadoDeRecibido item={r} />
                        {compra && <EstadoCompra compra={compra} ecfActiva={profile.ecfActiva} />}
                      </span>
                    </button>
                  </li>
                  );
                })}
              </ul>
            </CardContent>
          </Card>
          {items.length < total && <Button variant="outline" onClick={cargarMas}>Cargar más ({items.length} de {total})</Button>}
        </TabsContent>
      </Tabs>

      {item && (
        <>
          <DetalleRecibidoDialog
            item={item} tipos={tipos} canEdit={canEdit} canAdd={canCreate} open={accion === 'ver'}
            onOpenChange={(v) => !v && cerrar()}
            onEditar={(datos) => editar(item.id, datos)} onCambioDeCompra={(nueva) => alCambiarLaCompra(item, nueva)}
            onPonerEnVenta={() => setAccion('vender')} onDescartar={() => setAccion('descartar')}
          />
          <PonerEnVentaDialog
            item={item} comoVehiculo={comoVehiculo} open={accion === 'vender'}
            onOpenChange={(v) => !v && setAccion('ver')} onGuardar={(datos) => vender(item, datos)}
          />
          <DescartarDialog
            nombre={item.name} open={accion === 'descartar'} onOpenChange={(v) => !v && setAccion('ver')}
            onDescartar={async (m) => { await descartar(item.id, m); toast({ title: 'Artículo descartado' }); cerrar(); }}
          />
        </>
      )}
    </div>
  );
}
