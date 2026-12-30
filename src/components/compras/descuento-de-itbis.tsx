import { formatCurrency } from '@/lib/utils';

/** Debajo de un artículo al que se le descontó el ITBIS, de dónde sale lo reconocido. */
export function DescuentoDeItbis({ item }: { item: { value: number; agreedValue?: number } }) {
  const itbis = (item.agreedValue ?? item.value) - item.value;
  if (itbis < 0.005) return null;
  return (
    <span className="block text-xs text-muted-foreground">
      Acordado {formatCurrency(item.agreedValue!)} · ITBIS −{formatCurrency(itbis)} · Se le reconoce {formatCurrency(item.value)}
    </span>
  );
}
