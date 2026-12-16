// Lo que comparten los formularios del Hotel.

/** Las clases de `Input`, para el `<select>` nativo (dentro de un diálogo, el de Radix congela la página). */
export const CLASE_SELECT =
  'flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm ring-offset-background focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50';

/** Un error en texto. `text-destructive` casi no se lee sobre el fondo oscuro. */
export const CLASE_ERROR = 'text-sm text-red-700 dark:text-red-400';

/** Por qué no se guardó. Sin respuesta, repetirlo puede dejar dos tarifas o dos tipos iguales. */
export const textoDeFallo = (r: { error: string; sinRespuesta?: boolean }) =>
  r.sinRespuesta ? 'No llegó la respuesta. Pudo quedar guardado: revisa la lista antes de repetirlo.' : r.error;

/** Pone el cursor en un campo, cuando ya se pintó, y lo centra: su aviso va debajo. */
export const enfocar = (id: string) => {
  setTimeout(() => {
    const campo = document.getElementById(id);
    campo?.focus({ preventScroll: true });
    campo?.scrollIntoView({ block: 'center' });
  }, 0);
};

/** Lo que se teclea en un campo de dinero: solo dígitos y un punto, con 2 decimales. */
export const soloDinero = (texto: string) => {
  const limpio = texto.replace(/[^\d.]/g, '');
  const [entero, ...resto] = limpio.split('.');
  return resto.length ? `${entero}.${resto.join('').slice(0, 2)}` : entero;
};

/** El dinero tecleado; null si está vacío o no es un número. */
export const dineroDe = (texto: string): number | null => {
  if (texto.trim() === '' || texto === '.') return null;
  const n = Number(texto);
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : null;
};

/** El siguiente número de orden de una lista. */
export const siguienteOrden = (xs: { position: number }[]) => xs.reduce((m, x) => Math.max(m, x.position), -1) + 1;
