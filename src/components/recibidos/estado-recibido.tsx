import { Badge } from '@/components/ui/badge';
import type { Recibido } from '@/hooks/use-recibidos';

const ESTADO: Record<Recibido['status'], string> = {
  received: 'Por revisar',
  for_sale: 'En venta',
  discarded: 'Descartado',
  returned: 'Devuelto',
};

/** «Vendido» no se guarda: es lo que está en venta y ya no está disponible. */
export function EstadoDeRecibido({ item }: { item: Pick<Recibido, 'status' | 'disponible'> }) {
  const vendido = item.status === 'for_sale' && !item.disponible;
  return (
    <Badge variant={item.status === 'received' ? 'default' : item.status === 'for_sale' && !vendido ? 'outline' : 'secondary'} className="whitespace-nowrap">
      {vendido ? 'Vendido' : ESTADO[item.status]}
    </Badge>
  );
}
