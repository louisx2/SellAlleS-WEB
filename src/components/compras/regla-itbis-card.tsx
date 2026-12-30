'use client';

import { useState } from 'react';
import { Loader2, Receipt } from 'lucide-react';
import { GuiaCompraDialog } from '@/components/compras/guia-compra-dialog';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
import { Label } from '@/components/ui/label';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { Switch } from '@/components/ui/switch';
import { useAuth } from '@/context/auth-provider';
import { useModules } from '@/context/modules-provider';
import { useReglaDeCompra, type CambioDeRegla } from '@/hooks/use-comprobantes-compra';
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
    texto: `La persona recibe ${formatCurrency(ASUME.reconocido)} y la empresa le paga ${formatCurrency(ASUME.itbis)} de ITBIS a la DGII.`,
  },
  {
    regla: 'descuento',
    titulo: 'Se descuenta de lo acordado',
    texto: `La persona recibe ${formatCurrency(DESCUENTA.reconocido)}. Los otros ${formatCurrency(DESCUENTA.itbis)} son el ITBIS que la empresa le paga a la DGII.`,
    aviso: 'Díselo antes de cerrar el trato.',
  },
  {
    regla: 'sin_itbis',
    titulo: 'No aplicar ITBIS',
    texto: `La persona recibe ${formatCurrency(EJEMPLO)} y el comprobante sale sin ITBIS. Es la que corresponde en el Régimen Simplificado (RST).`,
    aviso: 'En los demás casos, la DGII podría reclamarte ese ITBIS más adelante.',
  },
];
const NOMBRE = Object.fromEntries(OPCIONES.map((o) => [o.regla, o.titulo])) as Record<ReglaItbis, string>;

const nombreDelCambio = (h: CambioDeRegla) =>
  (h.regla ? NOMBRE[h.regla] : h.retieneIsr ? 'Retener ISR: sí' : 'Retener ISR: no');

const fecha = (d: Date) => d.toLocaleDateString('es-DO', { day: 'numeric', month: 'long', year: 'numeric' });

/** Quién pone el ITBIS del comprobante de compra, y si la empresa retiene ISR. La base solo se lo
 *  deja cambiar a un administrador. */
export function ReglaItbisCard() {
  const { toast } = useToast();
  const { appUser } = useAuth();
  const esAdmin = !!appUser?.isCompanyAdmin || !!appUser?.isSuperAdmin;
  const { isModuleEnabled } = useModules();
  const { aplica, regla, retieneIsr, historial, error, loading, guardar, guardarIsr } = useReglaDeCompra();
  const [elegida, setElegida] = useState<ReglaItbis | null>(null);
  const [confirmado, setConfirmado] = useState(false);
  const [guardando, setGuardando] = useState(false);
  if (!aplica) return null;

  const actual = elegida ?? regla;
  const cambio = actual !== regla;

  const cambiar = async (guardarlo: () => Promise<void>, hecho: string) => {
    setGuardando(true);
    try {
      await guardarlo();
      toast({ title: 'Guardado', description: `${hecho} Vale para lo que se registre desde ahora.` });
    } catch (e: any) {
      toast({ title: 'No se pudo guardar', description: e?.message || 'Inténtalo de nuevo.', variant: 'destructive' });
    } finally {
      setGuardando(false);
    }
  };

  const enviar = () => cambiar(async () => {
    await guardar(actual, confirmado);
    setElegida(null);
    setConfirmado(false);
  }, `${NOMBRE[actual]}.`);

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Receipt className="h-5 w-5" />
          Compras a personas sin RNC
        </CardTitle>
        <CardDescription>
          Cuando le compras o le pagas a una persona que no es contribuyente, tu empresa emite un comprobante de compra y le
          paga a la DGII lo que le retiene. <GuiaCompraDialog de="pago" />
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {error && <p className="text-sm text-red-700 dark:text-red-400" role="alert">No se pudieron leer los ajustes: {error}</p>}
        {loading && <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />}
        {!loading && !error && (
          <>
            <p className="text-sm font-medium">De dónde sale el ITBIS. Ejemplo con algo acordado en {formatCurrency(EJEMPLO)}:</p>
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
                    {o.aviso && <span className="block text-sm leading-snug text-amber-700 dark:text-amber-400">{o.aviso}</span>}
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
            {isModuleEnabled('trade-in') && (
              <p className="text-xs text-muted-foreground">
                Los artículos de un tipo exento que recibes como parte de pago van siempre sin ITBIS: se marca en Recibidos, en
                «Tipos de artículo».
              </p>
            )}
            {esAdmin && (
              <Button onClick={enviar} disabled={!cambio || guardando || (actual === 'sin_itbis' && !confirmado)}>
                {guardando && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                Guardar
              </Button>
            )}
            <div className="flex items-start justify-between gap-4 border-t pt-4">
              <div className="space-y-1">
                <Label htmlFor="retener-isr" className="text-sm font-medium">Retener ISR</Label>
                <p className="text-sm leading-snug text-muted-foreground">
                  En Gastos y Cuentas por Pagar se le retiene a la persona 3 % por trabajos técnicos y por vehículos, y 15 % por
                  servicios profesionales, comisiones y alquileres. Lo hacen las sociedades y los negocios de único dueño. Una
                  persona física sin negocio no retiene.
                </p>
              </div>
              <Switch
                id="retener-isr" checked={retieneIsr} disabled={!esAdmin || guardando}
                onCheckedChange={(v) => void cambiar(() => guardarIsr(v), v ? 'La empresa retiene ISR.' : 'La empresa no retiene ISR.')}
              />
            </div>
            {!esAdmin && <p className="text-xs text-muted-foreground">Solo un administrador puede cambiar estos ajustes.</p>}
            {historial.length > 0 && (
              <div className="space-y-1 border-t pt-3 text-xs text-muted-foreground">
                <p className="font-medium">Cambios</p>
                {historial.map((h) => (
                  <p key={h.cuando.getTime()}>{fecha(h.cuando)}: {nombreDelCambio(h)}{h.quien ? `, ${h.quien}` : ''}</p>
                ))}
              </div>
            )}
          </>
        )}
      </CardContent>
    </Card>
  );
}
