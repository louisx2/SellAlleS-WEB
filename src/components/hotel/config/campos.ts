// Lo que comparten las pestañas de la configuración del Hotel.

/** Las clases de `Input`, para el `<select>` nativo (dentro de un diálogo, el de Radix congela la página). */
export const CLASE_SELECT =
  'flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm ring-offset-background focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50';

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

/** 'HH:MM' como se dice en la app: 13:00 es «1:00 p. m.» y 00:00, «12:00 a. m.». */
export const hora12 = (hhmm: string) => {
  const [h, m] = hhmm.split(':').map(Number);
  if (!Number.isFinite(h) || !Number.isFinite(m)) return hhmm;
  return `${h % 12 === 0 ? 12 : h % 12}:${String(m).padStart(2, '0')} ${h < 12 ? 'a. m.' : 'p. m.'}`;
};
