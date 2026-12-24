import { Fragment } from 'react';
import { enNoches } from '@/lib/hotel';
import { partesDeNoches, precioUnico } from '@/lib/hotel-reservas';
import { formatCurrency } from '@/lib/utils';

/** «2 noches a RD$1,800.00» o, si no cuestan lo mismo, «vie RD$1,800.00 · sáb RD$2,500.00». Solo
 *  usa `span`: va también dentro de un párrafo. */
export function DetalleDeNoches({ precios, desde }: {
  precios: number[];
  /** El día en que empieza la primera noche, 'YYYY-MM-DD'. */
  desde: string;
}) {
  const unico = precioUnico(precios);
  if (unico != null) return <>{enNoches(precios.length)} a {formatCurrency(unico)}</>;
  return (
    <>
      {partesDeNoches(precios, desde, formatCurrency).map((parte, i) => (
        // En el teléfono baja de línea entre una noche y otra, no por la mitad.
        <Fragment key={i}>{i > 0 && ' · '}<span className="inline-block">{parte}</span></Fragment>
      ))}
    </>
  );
}
