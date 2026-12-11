'use client';

import { useEffect, useMemo, useState } from 'react';
import { Loader2, Undo2 } from 'lucide-react';
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from '@/components/ui/select';
import { useToast } from '@/hooks/use-toast';
import { fetchSale, useSales } from '@/context/sales-provider';
import type { DevolverArticulosResult, LineaDevolucion, VistaPreviaDevolucion } from '@/context/sales-provider';
import { useProducts } from '@/context/product-provider';
import { formatCurrency } from '@/lib/utils';
import { bajoLoQueQueda, cantidadEscrita, esDevolvible, porDevolver } from '@/lib/devolucion';
import { notaEsperaFactura, tipoDeEncf } from '@/lib/ecf';
import type { RefundMethod, Sale } from '@/lib/types';

interface DevolverArticulosDialogProps {
  sale: Sale;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Línea y cantidad que ya vienen puestas al abrir (la pantalla del restaurante). */
  preseleccion?: { saleItemId: string; quantity: number };
}

const METHOD_LABEL: Record<RefundMethod, string> = {
  cash: 'Efectivo',
  card: 'Tarjeta',
  transfer: 'Transferencia',
  none: 'Sin devolución',
};

// Un rechazo escrito por la base (raise exception): la devolución no se hizo y su
// texto ya es el que se le muestra a la persona.
const ERROR_DE_LA_BASE = 'P0001';

const AVISO_SIN_RESPUESTA = 'No supimos si la devolución se guardó. Revisa lo que queda antes de volver a intentar.';

// Devolución de algunos artículos de una venta de contado: la base repone el
// inventario, emite la nota de crédito por lo devuelto y, si la devolución es en
// efectivo, lo descuenta de la caja. Aquí se eligen las líneas y se confirma.
export function DevolverArticulosDialog({ sale, open, onOpenChange, preseleccion }: DevolverArticulosDialogProps) {
  const { devolverArticulos, vistaPreviaDevolucion, reload: reloadSales } = useSales();
  const { reload: reloadProducts } = useProducts();
  const { toast } = useToast();

  // La venta leída de la base después de un error sin respuesta: lo que queda de
  // verdad. Mientras no haga falta, la que llega de la pantalla que abrió el diálogo.
  const [ventaFresca, setVentaFresca] = useState<Sale | null>(null);
  const venta = ventaFresca ?? sale;
  const lineas = useMemo(() => venta.items.filter(esDevolvible), [venta.items]);
  const [cantidades, setCantidades] = useState<Record<string, string>>({});
  const [motivo, setMotivo] = useState('');
  const [refundMethod, setRefundMethod] = useState<RefundMethod>(
    sale.paymentMethod === 'card' || sale.paymentMethod === 'transfer' ? sale.paymentMethod : 'cash'
  );
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [vista, setVista] = useState<VistaPreviaDevolucion | null>(null);
  const [calculando, setCalculando] = useState(false);
  // Tras un error sin respuesta: el aviso, si se está revisando la venta, y un contador
  // para volver a pedir la vista previa aunque las cantidades no cambien.
  const [aviso, setAviso] = useState<string | null>(null);
  const [revisando, setRevisando] = useState(false);
  const [revision, setRevision] = useState(0);

  // Al abrir se parte de cero, o de la línea que trae la pantalla que lo abrió.
  useEffect(() => {
    if (!open) return;
    const inicial: Record<string, string> = {};
    if (preseleccion) {
      const linea = sale.items.find((i) => i.cartItemId === preseleccion.saleItemId);
      const cantidad = linea ? cantidadEscrita(String(preseleccion.quantity), porDevolver(linea)) : null;
      if (linea && cantidad) inicial[linea.cartItemId] = String(cantidad);
    }
    setCantidades(inicial);
    setMotivo('');
    setError(null);
    setVista(null);
    setVentaFresca(null);
    setAviso(null);
    setRevisando(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const elegidas: LineaDevolucion[] = useMemo(
    () => lineas
      .map((l) => ({ saleItemId: l.cartItemId, quantity: Number(cantidades[l.cartItemId] ?? 0) }))
      .filter((l) => Number.isFinite(l.quantity) && l.quantity > 0),
    [lineas, cantidades],
  );
  const clave = JSON.stringify(elegidas);

  // El total sale de la base (ITBIS y propina incluidos), con 300 ms de espera.
  useEffect(() => {
    if (!open) return;
    setError(null);
    if (elegidas.length === 0) { setVista(null); setCalculando(false); return; }
    let cancelado = false;
    setCalculando(true);
    const t = setTimeout(async () => {
      try {
        const v = await vistaPreviaDevolucion(sale.id, elegidas);
        if (!cancelado) { setVista(v); setError(null); }
      } catch (e: any) {
        if (!cancelado) { setVista(null); setError(e?.message ?? 'No se pudo calcular la devolución.'); }
      } finally {
        if (!cancelado) setCalculando(false);
      }
    }, 300);
    return () => { cancelado = true; clearTimeout(t); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [clave, open, sale.id, revision]);

  const cambiarCantidad = (id: string, tope: number, valor: string) => {
    if (valor === '') { setCantidades((c) => ({ ...c, [id]: '' })); return; }
    // Hasta 3 decimales (lo de más se corta), y nunca más de lo que queda.
    const n = cantidadEscrita(valor, tope);
    if (n === null) return;
    // Lo escrito se deja tal cual mientras sea esa misma cantidad («1.», «0.50»).
    setCantidades((c) => ({ ...c, [id]: n === Number(valor) ? valor : String(n) }));
  };

  // Error sin respuesta de la base (la red, una respuesta perdida): la devolución pudo
  // guardarse igual. Antes de dejar intentar otra vez se lee la venta de la base. Si lo
  // que queda de lo pedido bajó, se borran las cantidades (no se manda lo mismo dos
  // veces); si no, se ajustan a lo que queda y se vuelve a pedir la vista previa.
  const revisarTrasError = async (antes: Sale, pedidas: LineaDevolucion[]) => {
    setRevisando(true);
    setAviso(AVISO_SIN_RESPUESTA);
    // Sin vista previa el botón no se arma hasta que llegue una nueva, ya con lo que queda.
    setVista(null);
    try {
      await reloadSales().catch(() => undefined);
      const fresca = await fetchSale(sale.id);
      if (!fresca) throw new Error('Venta no encontrada.');
      setVentaFresca(fresca);
      if (bajoLoQueQueda(antes, fresca, pedidas)) {
        setCantidades({});
        setAviso('Lo que queda de la venta ya bajó: puede que la devolución sí se guardara. Revisa lo que queda antes de devolver más.');
      } else {
        const queda = new Map(fresca.items.map((i) => [i.cartItemId, porDevolver(i)]));
        setCantidades((c) => Object.fromEntries(Object.entries(c).map(([id, v]) => {
          const n = v === '' ? null : cantidadEscrita(v, queda.get(id) ?? 0);
          return [id, n ? (n === Number(v) ? v : String(n)) : ''];
        })));
      }
    } catch {
      // Sin poder mirar la venta no se deja nada armado: se escribe de nuevo al revisarla.
      setCantidades({});
    } finally {
      setRevision((n) => n + 1);
      setRevisando(false);
    }
  };

  const motivoVacio = motivo.trim() === '';
  const puedeConfirmar = elegidas.length > 0 && !motivoVacio && !!vista && !calculando && !saving && !revisando;
  // Con devoluciones la venta ya no se anula entera (annul_sale lo impide).
  const conDevoluciones = !!venta.devoluciones?.length;

  const handleDevolver = async () => {
    const antes = venta;
    const pedidas = elegidas;
    setSaving(true);
    setError(null);
    setAviso(null);
    try {
      let result: DevolverArticulosResult;
      try {
        result = await devolverArticulos(sale.id, pedidas, refundMethod, motivo.trim());
      } catch (e: any) {
        if (e?.code === ERROR_DE_LA_BASE) {
          // El texto de la base ya es el que se le muestra a la persona.
          setError(e?.message ?? 'Inténtalo de nuevo.');
        } else {
          await revisarTrasError(antes, pedidas);
        }
        return;
      }
      // La devolución ya está hecha: si el inventario no se recarga ahora, lo hace la próxima vez.
      await reloadProducts().catch(() => undefined);
      const sinDevolucion = refundMethod === 'none';
      const notaElectronica = tipoDeEncf(result.ncf) === 34;
      const notaPorEnviar = !result.ecf || result.ecf.estado === 'por_enviar' || result.ecf.estado === 'enviando';
      const cuandoSale = !notaElectronica || !notaPorEnviar
        ? ''
        : notaEsperaFactura(sale.ecf?.estado)
          ? ` Se enviará a la DGII cuando acepte la factura ${sale.ncf}.`
          : ' Se enviará a la DGII en unos minutos.';
      toast({
        title: 'Artículos devueltos',
        description: (result.ncf
          ? `Nota de crédito ${result.ncf} por ${formatCurrency(result.total)}.` + cuandoSale
          : `Devolución por ${formatCurrency(result.total)}. El inventario fue repuesto.`)
          + (sinDevolucion ? ' No se devolvió dinero.' : ''),
      });
      onOpenChange(false);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(v) => !saving && onOpenChange(v)}>
      <DialogContent className="sm:max-w-lg max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Devolver artículos</DialogTitle>
          <DialogDescription>
            Total {formatCurrency(sale.total)}
            {sale.ncf ? <> · NCF <span className="font-mono">{sale.ncf}</span></> : null}
            {sale.customer?.name ? <> · {sale.customer.name}</> : null}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          <div className="space-y-2">
            {lineas.map((l) => {
              const queda = porDevolver(l);
              const nombre = l.product.name;
              return (
                <div key={l.cartItemId} className="flex items-center justify-between gap-3 rounded-md border p-2">
                  <div className="min-w-0">
                    <Label htmlFor={`dev-${l.cartItemId}`} className="block truncate">{nombre}</Label>
                    <p className="text-xs text-muted-foreground">queda {queda}</p>
                  </div>
                  <Input
                    id={`dev-${l.cartItemId}`}
                    type="number"
                    inputMode="decimal"
                    min={0}
                    max={queda}
                    step={0.001}
                    placeholder="0"
                    className="w-24 text-right"
                    value={cantidades[l.cartItemId] ?? ''}
                    onChange={(e) => cambiarCantidad(l.cartItemId, queda, e.target.value)}
                    disabled={saving || revisando}
                  />
                </div>
              );
            })}
          </div>

          <div className="space-y-2">
            <Label htmlFor="devolver-motivo">Motivo</Label>
            <Textarea
              id="devolver-motivo"
              placeholder="Ej: el cliente devolvió el producto, vino dañado…"
              value={motivo}
              onChange={(e) => setMotivo(e.target.value)}
              rows={2}
              disabled={saving}
            />
          </div>

          <div className="space-y-2">
            <Label>¿Cómo se devuelve el dinero?</Label>
            <Select value={refundMethod} onValueChange={(v: RefundMethod) => setRefundMethod(v)}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                {(Object.keys(METHOD_LABEL) as RefundMethod[]).map((m) => (
                  <SelectItem key={m} value={m}>{METHOD_LABEL[m]}</SelectItem>
                ))}
              </SelectContent>
            </Select>
            {refundMethod === 'cash' && (
              <p className="text-xs text-muted-foreground">
                Con el módulo de Caja activo, la devolución sale de la caja abierta de la sucursal.
              </p>
            )}
          </div>

          {aviso && (
            <div role="alert" className="rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-800 dark:border-amber-800 dark:bg-amber-950/30 dark:text-amber-300">
              {aviso}
            </div>
          )}

          {error && (
            <div role="alert" className="rounded-md border border-destructive/50 bg-destructive/5 p-3 text-sm text-destructive">
              {error}
            </div>
          )}

          {!conDevoluciones && (
            <p className="text-xs text-muted-foreground">Si la venta fue un error, usa Anular venta.</p>
          )}
        </div>

        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={saving}>
            Cancelar
          </Button>
          <Button type="button" onClick={handleDevolver} disabled={!puedeConfirmar}>
            {saving || calculando || revisando ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Undo2 className="mr-2 h-4 w-4" />}
            {vista ? `Devolver ${formatCurrency(vista.total)}` : 'Devolver'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
