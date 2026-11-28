import type { DateRange } from 'react-day-picker';

/**
 * Del primer al último día del mes 'yyyy-MM', en hora local: es como se agrupan
 * los documentos en el 607 y en la IT-1 (una venta del 31 a las 10 p. m. es de
 * ese mes, aunque en UTC ya sea el siguiente).
 */
export function rangoDelMes(periodo: string): DateRange | undefined {
  const m = /^(\d{4})-(\d{2})$/.exec(periodo);
  if (!m) return undefined;
  const anio = Number(m[1]);
  const mes = Number(m[2]) - 1;
  return { from: new Date(anio, mes, 1), to: new Date(anio, mes + 1, 0) };
}
