'use client';

import { Label } from '@/components/ui/label';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';

export type QuienDa = 'factura' | 'persona' | 'ninguno';

const OPCIONES: { valor: QuienDa; titulo: string; texto: string }[] = [
  { valor: 'factura', titulo: 'Me dio su factura', texto: 'Anotas su NCF y entra al Formato 606.' },
  { valor: 'persona', titulo: 'Es una persona sin RNC', texto: 'Tu empresa emite el comprobante con la cédula de esa persona.' },
  { valor: 'ninguno', titulo: 'Sin comprobante', texto: 'Se guarda, pero no entra al Formato 606.' },
];

/** De dónde sale el comprobante de un gasto o de una factura de suplidor. */
export function QuienDaComprobante({ valor, onCambio, disabled }: {
  valor: QuienDa;
  onCambio: (v: QuienDa) => void;
  disabled?: boolean;
}) {
  return (
    <div className="space-y-2">
      <p id="quien-da-titulo" className="text-sm font-medium">¿Quién da el comprobante?</p>
      <RadioGroup
        value={valor} onValueChange={(v) => onCambio(v as QuienDa)} disabled={disabled}
        aria-labelledby="quien-da-titulo" className="gap-0 divide-y rounded-lg border"
      >
        {OPCIONES.map((o) => (
          <Label key={o.valor} htmlFor={`quien-da-${o.valor}`} className="flex cursor-pointer items-start gap-3 p-3 font-normal">
            <RadioGroupItem value={o.valor} id={`quien-da-${o.valor}`} className="mt-0.5" />
            <span className="space-y-0.5">
              <span className="block text-sm font-medium">{o.titulo}</span>
              <span className="block text-xs leading-snug text-muted-foreground">{o.texto}</span>
            </span>
          </Label>
        ))}
      </RadioGroup>
    </div>
  );
}
