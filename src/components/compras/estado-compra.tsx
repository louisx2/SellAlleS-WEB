import { Badge } from '@/components/ui/badge';
import { estadoDeCompra, type ComprobanteCompra } from '@/lib/comprobante-compra';
import { cn } from '@/lib/utils';

/** Cómo está el comprobante de compra: en rojo si hay algo que resolver. */
export function EstadoCompra({ compra, ecfActiva, className }: { compra: ComprobanteCompra; ecfActiva: boolean; className?: string }) {
  const { etiqueta, porResolver } = estadoDeCompra(compra, ecfActiva);
  return (
    <Badge variant="outline" className={cn(porResolver ? 'border-destructive text-destructive' : 'text-muted-foreground', className)}>
      {etiqueta}
    </Badge>
  );
}
