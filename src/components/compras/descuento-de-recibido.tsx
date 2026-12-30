import { descuentosDeRecibido } from '@/lib/parte-de-pago';
import { formatCurrency } from '@/lib/utils';

/** Debajo de un artículo al que se le descontó el ITBIS o el ISR, de dónde sale lo reconocido. */
export function DescuentoDeRecibido({ item }: { item: { value: number; agreedValue?: number; isrDescontado?: number } }) {
  const d = descuentosDeRecibido(item);
  if (!d) return null;
  return (
    <span className="block text-xs text-muted-foreground">
      Acordado {formatCurrency(d.acordado)}
      {d.itbis > 0 && <> · ITBIS −{formatCurrency(d.itbis)}</>}
      {d.isr > 0 && <> · ISR −{formatCurrency(d.isr)}</>}
      {' '}· Se le reconoce {formatCurrency(item.value)}
    </span>
  );
}
