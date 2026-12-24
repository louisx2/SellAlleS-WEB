'use client';

import { useMemo, useState } from 'react';
import { Check, Search } from 'lucide-react';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Skeleton } from '@/components/ui/skeleton';
import { useProducts } from '@/context/product-provider';
import { useToast } from '@/hooks/use-toast';
import { agregarProducto } from '@/lib/hotel-api';
import { cantidadDe, masImpuestos } from '@/lib/hotel';
import { isSoldLoose } from '@/lib/presentations';
import { formatQuantity, getUnit, unitAllowsDecimals } from '@/lib/units';
import { cn, formatCurrency, round2 } from '@/lib/utils';
import { CLASE_ERROR, enfocar } from './campos';
import { CambioDialog, useCambio, type PropsDeCambio } from './cambio';
import { useTarifasOcultasEnPos } from './use-tarifas-ocultas';

const A_LA_VISTA = 30;

/** Un producto del inventario para la cuenta: no se vende ni baja de las existencias hasta cobrar.
 *  Cuántos quedan lo dice la base, que cuenta lo que otras estadías ya tienen pedido. */
export function AgregarProductoDialog({ itbisIncluido, ...props }: PropsDeCambio & { itbisIncluido: boolean | undefined }) {
  const { toast } = useToast();
  const cambio = useCambio(props);
  const { products, loading } = useProducts();
  const tarifas = useTarifasOcultasEnPos();
  const [busqueda, setBusqueda] = useState('');
  const [escogidoId, setEscogidoId] = useState('');
  const [cantidad, setCantidad] = useState('1');
  const [aviso, setAviso] = useState('');

  // Lo que la base acepta: ni tarifas, ni vehículos, ni lo que no se vende suelto.
  const ofrecidos = useMemo(
    () => products.filter((p) => !tarifas.has(p.id) && !p.isVehicle && isSoldLoose(p)),
    [products, tarifas],
  );
  const encontrados = useMemo(() => {
    const q = busqueda.trim().toLowerCase();
    return q ? ofrecidos.filter((p) => p.name.toLowerCase().includes(q) || (p.code ?? '').toLowerCase().includes(q)) : ofrecidos;
  }, [ofrecidos, busqueda]);
  const escogido = ofrecidos.find((p) => p.id === escogidoId);
  const decimales = unitAllowsDecimals(escogido?.unit);
  const n = cantidadDe(cantidad, decimales);
  const mas = masImpuestos(itbisIncluido, escogido?.itbis, 'no'); // un producto no lleva el 10 %

  const guardar = async () => {
    cambio.setError('');
    if (!escogido) { setAviso('Escoge un producto.'); return; }
    if (n == null) { enfocar('hp-cantidad'); return; }
    if (!await cambio.enviar(() => agregarProducto(props.estadia.stay.id, escogido.id, n))) return;
    props.onClose();
    void props.releer();
    toast({ title: `Agregado a la cuenta: ${formatQuantity(n, escogido.unit)} de ${escogido.name}` });
  };

  return (
    <CambioDialog
      open={props.open} onClose={props.onClose} cambio={cambio} titulo="Agregar producto" boton="Agregar a la cuenta"
      descripcion="Queda en la cuenta de la habitación y se cobra con ella." onGuardar={() => void guardar()}
    >
      <div className="relative">
        <Search aria-hidden className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
        <Input
          className="pl-9" autoComplete="off" placeholder="Buscar por nombre o código" aria-label="Buscar producto"
          value={busqueda} onChange={(e) => setBusqueda(e.target.value)}
        />
      </div>
      {loading && products.length === 0 ? <Skeleton className="h-40 w-full" /> : (
        <div role="group" aria-label="Productos" className="max-h-60 space-y-1 overflow-y-auto rounded-md border p-1">
          {encontrados.slice(0, A_LA_VISTA).map((p) => {
            const suyo = p.id === escogidoId;
            return (
              <button
                key={p.id} type="button" aria-pressed={suyo}
                onClick={() => { setEscogidoId(p.id); setAviso(''); cambio.setError(''); }}
                className={cn(
                  'flex min-h-11 w-full items-center gap-2 rounded-md px-3 py-2 text-left text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                  suyo ? 'bg-primary/10 font-medium' : 'hover:bg-accent hover:text-accent-foreground',
                )}
              >
                {suyo && <Check aria-hidden className="h-4 w-4 shrink-0 text-primary" />}
                <span className="min-w-0 flex-1 break-words">{p.name}</span>
                <span className="shrink-0 tabular-nums">{formatCurrency(p.price)}</span>
              </button>
            );
          })}
          {encontrados.length === 0 && (
            <p className="p-3 text-sm text-muted-foreground">{ofrecidos.length ? 'Nada coincide con la búsqueda.' : 'Esta sucursal no tiene productos.'}</p>
          )}
          {encontrados.length > A_LA_VISTA && (
            <p className="p-2 text-xs text-muted-foreground">Hay {encontrados.length - A_LA_VISTA} más: escribe para buscarlos.</p>
          )}
        </div>
      )}
      {aviso && <p role="alert" className={CLASE_ERROR}>{aviso}</p>}
      {escogido && (
        <div className="space-y-1.5">
          <Label htmlFor="hp-cantidad" className="break-words leading-snug">
            Cantidad de {escogido.name}{decimales && ` (${getUnit(escogido.unit).plural})`}
          </Label>
          <div className="flex flex-wrap items-center gap-3">
            <Input
              id="hp-cantidad" inputMode={decimales ? 'decimal' : 'numeric'} autoComplete="off" maxLength={8} className="w-24"
              value={cantidad} onChange={(e) => setCantidad(e.target.value)}
              {...(n == null && { 'aria-invalid': true, 'aria-describedby': 'hp-falta' })}
            />
            {n != null && <p className="text-sm">Suma <span className="font-semibold">{formatCurrency(round2(escogido.price * n))}</span>{mas}</p>}
          </div>
          {n == null && (
            <p id="hp-falta" role="status" className={CLASE_ERROR}>
              {decimales ? 'Escribe una cantidad hasta 9999, con 2 decimales a lo más.' : 'Escribe un número entero de 1 a 9999.'}
            </p>
          )}
        </div>
      )}
    </CambioDialog>
  );
}
