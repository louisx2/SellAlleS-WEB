'use client';

import { useState } from 'react';
import { Loader2, Receipt } from 'lucide-react';
import { GuiaCompraDialog } from '@/components/compras/guia-compra-dialog';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
import { Label } from '@/components/ui/label';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { useAuth } from '@/context/auth-provider';
import { useReglaDeCompra } from '@/hooks/use-comprobantes-compra';
import { useToast } from '@/hooks/use-toast';
import { calcularCompra, type ReglaItbis } from '@/lib/comprobante-compra';
import { formatCurrency } from '@/lib/utils';

const EJEMPLO = 8000;
const ASUME = calcularCompra(EJEMPLO, 'empresa', false);
const DESCUENTA = calcularCompra(EJEMPLO, 'descuento', false);

const OPCIONES: { regla: ReglaItbis; titulo: string; texto: string; aviso?: string }[] = [
  {
    regla: 'empresa',
    titulo: 'Lo asume la empresa',
    texto: `Le reconoces ${formatCurrency(ASUME.reconocido)} al cliente y la empresa le paga ${formatCurrency(ASUME.itbis)} de ITBIS a la DGII.`,
  },
  {
    regla: 'descuento',
    titulo: 'Se descuenta de lo acordado',
    texto: `Le reconoces ${formatCurrency(DESCUENTA.reconocido)} al cliente y los otros ${formatCurrency(DESCUENTA.itbis)} son el ITBIS que la empresa le paga a la DGII.`,
    aviso: 'Díselo al cliente antes de cerrar el trato.',
  },
  {
    regla: 'sin_itbis',
    titulo: 'No aplicar ITBIS',
    texto: `Le reconoces ${formatCurrency(EJEMPLO)} al cliente y el comprobante sale sin ITBIS.`,
    aviso: 'La DGII podría reclamarte ese ITBIS más adelante.',
  },
];
const NOMBRE = Object.fromEntries(OPCIONES.map((o) => [o.regla, o.titulo])) as Record<ReglaItbis, string>;

const fecha = (d: Date) => d.toLocaleDateString('es-DO', { day: 'numeric', month: 'long', year: 'numeric' });

/** Quién pone el ITBIS del comprobante de compra. La base solo se lo deja cambiar a un administrador. */
export function ReglaItbisCard() {
  const { toast } = useToast();
  const { appUser } = useAuth();
  const esAdmin = !!appUser?.isCompanyAdmin || !!appUser?.isSuperAdmin;
  const { aplica, regla, historial, error, loading, guardar } = useReglaDeCompra();
  const [elegida, setElegida] = useState<ReglaItbis | null>(null);
  const [confirmado, setConfirmado] = useState(false);
  const [guardando, setGuardando] = useState(false);
  if (!aplica) return null;

  const actual = elegida ?? regla;
  const cambio = actual !== regla;

  const enviar = async () => {
    setGuardando(true);
    try {
      await guardar(actual, confirmado);
      setElegida(null);
      setConfirmado(false);
      toast({ title: 'Regla guardada', description: `${NOMBRE[actual]}. Vale para las ventas nuevas.` });
    } catch (e: any) {
      toast({ title: 'No se pudo guardar', description: e?.message || 'Inténtalo de nuevo.', variant: 'destructive' });
    } finally {
      setGuardando(false);
    }
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Receipt className="h-5 w-5" />
          ITBIS de los artículos que recibes
        </CardTitle>
        <CardDescription>
          Cuando una persona que no es contribuyente te entrega un artículo como parte de pago, tu empresa emite un
          comprobante de compra y le paga el ITBIS a la DGII. Elige de dónde sale ese ITBIS. <GuiaCompraDialog />
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {error && <p className="text-sm text-destructive" role="alert">No se pudo leer la regla: {error}</p>}
        {loading && <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />}
        {!loading && !error && (
          <>
            <p className="text-sm font-medium">Ejemplo con un artículo acordado en {formatCurrency(EJEMPLO)}:</p>
            <RadioGroup
              value={actual}
              onValueChange={(v) => { setElegida(v as ReglaItbis); setConfirmado(false); }}
              disabled={!esAdmin || guardando}
              className="gap-2"
            >
              {OPCIONES.map((o) => (
                <Label key={o.regla} htmlFor={`regla-${o.regla}`} className="flex items-start gap-3 rounded-lg border p-3 font-normal">
                  <RadioGroupItem value={o.regla} id={`regla-${o.regla}`} className="mt-0.5" />
                  <span className="space-y-1">
                    <span className="block text-sm font-medium">{o.titulo}</span>
                    <span className="block text-sm leading-snug text-muted-foreground">{o.texto}</span>
                    {o.aviso && <span className="block text-sm leading-snug text-amber-600 dark:text-amber-400">{o.aviso}</span>}
                  </span>
                </Label>
              ))}
            </RadioGroup>
            {cambio && actual === 'sin_itbis' && (
              <div className="flex items-start gap-2">
                <Checkbox id="regla-contador" checked={confirmado} onCheckedChange={(v) => setConfirmado(v === true)} className="mt-0.5" />
                <Label htmlFor="regla-contador" className="text-sm font-normal leading-snug">Confirmo que lo consulté con mi contador</Label>
              </div>
            )}
            <p className="text-xs text-muted-foreground">
              Vale para las ventas nuevas. Los artículos de un tipo exento van siempre sin ITBIS: se marca en Recibidos, en
              «Tipos de artículo». Si tu empresa está en el Régimen Simplificado (RST), probablemente no pueda deducir ese ITBIS.
            </p>
            {esAdmin ? (
              <Button onClick={enviar} disabled={!cambio || guardando || (actual === 'sin_itbis' && !confirmado)}>
                {guardando && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                Guardar
              </Button>
            ) : (
              <p className="text-xs text-muted-foreground">Solo un administrador puede cambiarla.</p>
            )}
            {historial.length > 0 && (
              <div className="space-y-1 border-t pt-3 text-xs text-muted-foreground">
                <p className="font-medium">Cambios</p>
                {historial.map((h) => (
                  <p key={h.cuando.getTime()}>{fecha(h.cuando)}: {NOMBRE[h.regla]}{h.quien ? `, ${h.quien}` : ''}</p>
                ))}
              </div>
            )}
          </>
        )}
      </CardContent>
    </Card>
  );
}
