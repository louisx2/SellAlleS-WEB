import { EstadoCompra } from '@/components/compras/estado-compra';
import { Badge } from '@/components/ui/badge';
import type { ComprobanteCompra } from '@/lib/comprobante-compra';

/** El comprobante de un gasto o de una factura, en su columna: el que dio el suplidor o, si lo
 *  emite la empresa, su número y cómo está. */
export function ComprobanteEnLista({ ncf, compra, ecfActiva }: { ncf?: string; compra?: ComprobanteCompra; ecfActiva: boolean }) {
  if (ncf) return <Badge variant="secondary" className="font-mono text-[11px]">{ncf}</Badge>;
  if (!compra) return <span className="text-xs text-muted-foreground">Sin comprobante</span>;
  return (
    <div className="flex flex-col items-start gap-1">
      {compra.ncf && <Badge variant="secondary" className="font-mono text-[11px]">{compra.ncf}</Badge>}
      <EstadoCompra compra={compra} ecfActiva={ecfActiva} />
      {compra.nota && <EstadoCompra compra={compra.nota} ecfActiva={ecfActiva} />}
    </div>
  );
}
