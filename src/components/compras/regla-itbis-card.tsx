'use client';

import { useState, type ReactNode } from 'react';
import { Loader2, Receipt } from 'lucide-react';
import { GuiaCompraDialog } from '@/components/compras/guia-compra-dialog';
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter,
  AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
import { Label } from '@/components/ui/label';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { Switch } from '@/components/ui/switch';
import { useAuth } from '@/context/auth-provider';
import { useModules } from '@/context/modules-provider';
import { useReglaDeCompra, type CambioDeRegla } from '@/hooks/use-comprobantes-compra';
import { useRecibeVehiculos } from '@/hooks/use-recibidos';
import { useToast } from '@/hooks/use-toast';
import { calcularCompra, calcularRecibido, conceptoDe, type ReglaIsr, type ReglaItbis } from '@/lib/comprobante-compra';
import { formatCurrency } from '@/lib/utils';

const EJEMPLO = 8000;
const ASUME = calcularCompra(EJEMPLO, 'empresa', false);
const DESCUENTA = calcularCompra(EJEMPLO, 'descuento', false);

/** `confirmar`: antes de guardarla hay que decir que se consultó con el contador. */
type Opcion<R extends string> = { valor: R; titulo: string; texto: string; aviso?: string; confirmar?: boolean };

const DEL_ITBIS: Opcion<ReglaItbis>[] = [
  {
    valor: 'empresa',
    titulo: 'Lo asume la empresa',
    texto: `La persona recibe ${formatCurrency(ASUME.reconocido)} y la empresa le paga ${formatCurrency(ASUME.itbis)} de ITBIS a la DGII.`,
  },
  {
    valor: 'descuento',
    titulo: 'Se descuenta de lo acordado',
    texto: `La persona recibe ${formatCurrency(DESCUENTA.reconocido)}. Los otros ${formatCurrency(DESCUENTA.itbis)} son el ITBIS que la empresa le paga a la DGII.`,
    aviso: 'Díselo antes de cerrar el trato.',
  },
  {
    valor: 'sin_itbis',
    titulo: 'No aplicar ITBIS',
    texto: `La persona recibe ${formatCurrency(EJEMPLO)} y el comprobante sale sin ITBIS. Es la que corresponde en el Régimen Simplificado (RST).`,
    aviso: 'En los demás casos, la DGII podría reclamarte ese ITBIS más adelante.',
    confirmar: true,
  },
];

const TASA = conceptoDe('matricula').tasa;
const VEHICULO = 100000;
const conVehiculo = (isr: ReglaIsr) => calcularRecibido(VEHICULO, { regla: 'sin_itbis', exento: true, tasa: TASA, isr });
const ISR_ASUME = conVehiculo('empresa');
const ISR_DESCUENTA = conVehiculo('descuento');

/** De dónde sale, si se retiene. No retenerlo es el interruptor apagado. */
const DEL_ISR: Opcion<ReglaIsr>[] = [
  {
    valor: 'empresa',
    titulo: 'Lo asume la empresa',
    texto: `La persona recibe ${formatCurrency(ISR_ASUME.neto)} y la empresa le paga ${formatCurrency(ISR_ASUME.isr)} de ISR a la DGII.`,
  },
  {
    valor: 'descuento',
    titulo: 'Se descuenta de lo acordado',
    texto: `La persona recibe ${formatCurrency(ISR_DESCUENTA.neto)}. Los otros ${formatCurrency(ISR_DESCUENTA.isr)} son el ISR que la empresa le paga a la DGII.`,
    aviso: 'Díselo antes de cerrar el trato.',
  },
];

/** El título de una opción dentro de una frase: solo baja la primera letra, para no tocar «ITBIS». */
const enFrase = <R extends string>(opciones: Opcion<R>[], valor: R) => {
  const titulo: string = opciones.find((o) => o.valor === valor)?.titulo ?? valor;
  return titulo.charAt(0).toLowerCase() + titulo.slice(1);
};

const nombreDelCambio = (h: CambioDeRegla) => {
  if (h.regla) return `ITBIS: ${enFrase(DEL_ITBIS, h.regla)}`;
  if (h.isrRecibido === 'no_retener') return 'Retener ISR de los vehículos recibidos: no';
  if (h.isrRecibido) return `Retener ISR de los vehículos recibidos: sí, ${enFrase(DEL_ISR, h.isrRecibido)}`;
  return h.retieneIsr ? 'Retener ISR: sí' : 'Retener ISR: no';
};

const fecha = (d: Date) => d.toLocaleDateString('es-DO', { day: 'numeric', month: 'long', year: 'numeric' });

/** Las opciones de un ajuste, con su botón. */
function Eleccion<R extends string>({ id, guardada, opciones, puede, guardando, onGuardar, children }: {
  id: string;
  guardada: R;
  opciones: Opcion<R>[];
  puede: boolean;
  guardando: boolean;
  onGuardar: (valor: R, confirmado: boolean) => Promise<boolean>;
  children?: ReactNode;
}) {
  const [elegida, setElegida] = useState<R | null>(null);
  const [confirmado, setConfirmado] = useState(false);
  const actual = elegida ?? guardada;
  const cambio = actual !== guardada;
  const pideConfirmar = cambio && !!opciones.find((o) => o.valor === actual)?.confirmar;

  const guardar = async () => {
    if (!(await onGuardar(actual, confirmado))) return;
    setElegida(null);
    setConfirmado(false);
  };

  return (
    <>
      <RadioGroup
        value={actual}
        onValueChange={(v) => { setElegida(v as R); setConfirmado(false); }}
        disabled={!puede || guardando}
        className="gap-2"
      >
        {opciones.map((o) => (
          <Label key={o.valor} htmlFor={`${id}-${o.valor}`} className="flex items-start gap-3 rounded-lg border p-3 font-normal">
            <RadioGroupItem value={o.valor} id={`${id}-${o.valor}`} className="mt-0.5" />
            <span className="space-y-1">
              <span className="block text-sm font-medium">{o.titulo}</span>
              <span className="block text-sm leading-snug text-muted-foreground">{o.texto}</span>
              {o.aviso && <span className="block text-sm leading-snug text-amber-700 dark:text-amber-400">{o.aviso}</span>}
            </span>
          </Label>
        ))}
      </RadioGroup>
      {pideConfirmar && (
        <div className="flex items-start gap-2">
          <Checkbox id={`${id}-contador`} checked={confirmado} onCheckedChange={(v) => setConfirmado(v === true)} className="mt-0.5" />
          <Label htmlFor={`${id}-contador`} className="text-sm font-normal leading-snug">Confirmo que lo consulté con mi contador</Label>
        </div>
      )}
      {children}
      {puede && (
        <Button onClick={guardar} disabled={!cambio || guardando || (pideConfirmar && !confirmado)}>
          {guardando && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
          Guardar
        </Button>
      )}
    </>
  );
}

/** Quién pone el ITBIS del comprobante de compra, si la empresa retiene ISR y si también lo hace con los
 *  vehículos que recibe. La base solo se lo deja cambiar a un administrador. */
export function ReglaItbisCard() {
  const { toast } = useToast();
  const { appUser } = useAuth();
  const esAdmin = !!appUser?.isCompanyAdmin || !!appUser?.isSuperAdmin;
  const { isModuleEnabled } = useModules();
  const { aplica, regla, retieneIsr, isrRecibido, historial, error, loading, guardar, guardarIsr, guardarIsrRecibido } = useReglaDeCompra();
  const [guardando, setGuardando] = useState(false);
  const [apagando, setApagando] = useState(false);
  const recibe = isModuleEnabled('trade-in');
  const recibeVehiculos = useRecibeVehiculos(aplica && recibe && retieneIsr);
  if (!aplica) return null;

  const cambiar = async (guardarlo: () => Promise<void>, hecho: string): Promise<boolean> => {
    setGuardando(true);
    try {
      await guardarlo();
      toast({ title: 'Guardado', description: `${hecho} Vale para lo que se registre desde ahora.` });
      return true;
    } catch (e: any) {
      toast({ title: 'No se pudo guardar', description: e?.message || 'Inténtalo de nuevo.', variant: 'destructive' });
      return false;
    } finally {
      setGuardando(false);
    }
  };

  const retieneDeVehiculos = isrRecibido !== 'no_retener';
  const retenerDeVehiculos = () => {
    // Al volver a encenderlo, vuelve a salir de donde salía.
    const quien = historial.find((h) => h.isrRecibido && h.isrRecibido !== 'no_retener')?.isrRecibido ?? 'empresa';
    return cambiar(() => guardarIsrRecibido(quien, false), `Se retiene el ISR de los vehículos recibidos: ${enFrase(DEL_ISR, quien)}.`);
  };
  const noRetenerDeVehiculos = () =>
    cambiar(() => guardarIsrRecibido('no_retener', true), 'No se retiene el ISR de los vehículos recibidos.');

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
            <Eleccion
              id="regla" guardada={regla} opciones={DEL_ITBIS} puede={esAdmin} guardando={guardando}
              onGuardar={(v, confirmado) => cambiar(() => guardar(v, confirmado), `ITBIS: ${enFrase(DEL_ITBIS, v)}.`)}
            >
              {recibe && (
                <p className="text-xs text-muted-foreground">
                  Los artículos de un tipo exento que recibes como parte de pago van siempre sin ITBIS: se marca en Recibidos, en
                  «Tipos de artículo».
                </p>
              )}
            </Eleccion>
            <div className="flex items-start justify-between gap-4 border-t pt-4">
              <div className="space-y-1">
                <Label htmlFor="retener-isr" className="text-sm font-medium">Retener ISR</Label>
                <p className="text-sm leading-snug text-muted-foreground">
                  Se le retiene a la persona 3 % por trabajos técnicos y por vehículos, y 15 % por servicios profesionales,
                  comisiones y alquileres. Lo hacen las sociedades y los negocios de único dueño. Una persona física sin negocio
                  no retiene.
                </p>
              </div>
              <Switch
                id="retener-isr" checked={retieneIsr} disabled={!esAdmin || guardando}
                onCheckedChange={(v) => void cambiar(() => guardarIsr(v), v ? 'La empresa retiene ISR.' : 'La empresa no retiene ISR.')}
              />
            </div>
            {retieneIsr && recibeVehiculos && (
              <div className="space-y-4 border-t pt-4">
                <div className="flex items-start justify-between gap-4">
                  <div className="space-y-1">
                    <Label htmlFor="retener-isr-vehiculos" className="text-sm font-medium">Retener ISR de los vehículos que recibes</Label>
                    <p className="text-sm leading-snug text-muted-foreground">
                      Cuando una persona sin RNC te entrega un vehículo como parte de pago, su comprobante lleva {TASA} % de ISR.
                    </p>
                  </div>
                  <Switch
                    id="retener-isr-vehiculos" checked={retieneDeVehiculos} disabled={!esAdmin || guardando}
                    onCheckedChange={(v) => { if (v) void retenerDeVehiculos(); else setApagando(true); }}
                  />
                </div>
                {retieneDeVehiculos && (
                  <>
                    <p className="text-sm font-medium">
                      De dónde sale. Ejemplo con un vehículo acordado en {formatCurrency(VEHICULO)}, sin contar el ITBIS:
                    </p>
                    <Eleccion
                      id="isr-recibido" guardada={isrRecibido} opciones={DEL_ISR} puede={esAdmin} guardando={guardando}
                      onGuardar={(v) => cambiar(() => guardarIsrRecibido(v, false), `ISR de los vehículos recibidos: ${enFrase(DEL_ISR, v)}.`)}
                    />
                  </>
                )}
                <AlertDialog open={apagando} onOpenChange={setApagando}>
                  <AlertDialogContent>
                    <AlertDialogHeader>
                      <AlertDialogTitle>¿No retener el ISR de los vehículos que recibes?</AlertDialogTitle>
                      <AlertDialogDescription>
                        El comprobante saldrá sin esa retención y a la persona se le reconoce lo acordado. La DGII podría
                        reclamarte ese ISR más adelante: consúltalo antes con tu contador.
                      </AlertDialogDescription>
                    </AlertDialogHeader>
                    <AlertDialogFooter>
                      <AlertDialogCancel>Seguir reteniendo</AlertDialogCancel>
                      <AlertDialogAction onClick={() => void noRetenerDeVehiculos()}>Ya lo consulté, no retener</AlertDialogAction>
                    </AlertDialogFooter>
                  </AlertDialogContent>
                </AlertDialog>
              </div>
            )}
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
