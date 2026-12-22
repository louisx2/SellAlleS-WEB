import { Card, CardContent } from '@/components/ui/card';

/** Lo que se ve mientras los ajustes de la sucursal no se han leído: sin ellos no se guarda nada
 *  (guardar pondría los de fábrica encima). Si la lectura falló, lo dice; «Reintentar» está arriba. */
export function Pendiente({ error, que }: { error: string | null; que: string }) {
  return (
    <Card>
      <CardContent className="p-6 text-sm text-muted-foreground">
        {error ? `No se pudo leer ${que}. Usa «Reintentar».` : `Cargando ${que}…`}
      </CardContent>
    </Card>
  );
}
