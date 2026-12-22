// Qué se dice, y si se puede enviar otra vez, después de mandar un cambio de una estadía. Es lógica
// pura (sin React) para probar caso por caso lo que evita agregar dos veces la misma noche.
//
// - Sin respuesta, no se sabe si quedó hecho: apagado hasta volver a leer la estadía.
// - Leída, se compara con la de antes del envío: si cambió, parece que sí quedó y no se repite; si
//   sigue igual, se puede intentar otra vez.
// - Un rechazo de la base no deja nada hecho: se dice y se puede corregir.

export type AvisoDeCambio = 'por-revisar' | 'pudo-quedar' | 'ya-no' | 'error' | 'sigue-igual';

export function estadoDelCambio(o: {
  guardando: boolean;
  /** La huella de la estadía al enviar algo que no tuvo respuesta; null si todo la tuvo. */
  enDuda: string | null;
  /** La huella de la estadía que se ve. */
  huella: string;
  /** Lo que se ve se leyó después del último envío. */
  alDia: boolean;
  /** La estadía todavía admite este cambio. */
  disponible: boolean;
  /** Lo que contestó la base al rechazarlo. */
  error: string;
}): { aviso: AvisoDeCambio | null; apagado: boolean } {
  if (o.guardando) return { aviso: null, apagado: true };
  if (o.enDuda != null && !o.alDia) return { aviso: 'por-revisar', apagado: true };
  if (o.enDuda != null && o.huella !== o.enDuda) return { aviso: 'pudo-quedar', apagado: true };
  if (!o.disponible) return { aviso: 'ya-no', apagado: true };
  if (o.error) return { aviso: 'error', apagado: false };
  return { aviso: o.enDuda != null ? 'sigue-igual' : null, apagado: false };
}
