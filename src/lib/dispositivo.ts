// El id que identifica a un teléfono en las páginas públicas (mesa y reservas del hotel).
import { DISPOSITIVO_VALIDO, nuevoIdDeDispositivo } from '@/lib/restaurante-qr';

/** El id de este teléfono bajo `clave`: el guardado o uno nuevo. Nunca lanza error; '' si no se
 *  pudo generar (los botones de enviar quedan desactivados). */
export function dispositivoDeEsteTelefono(clave: string): string {
  try {
    const guardado = localStorage.getItem(clave);
    if (guardado && DISPOSITIVO_VALIDO.test(guardado)) return guardado;
  } catch {
    // Sin almacenamiento (modo privado): el id nuevo vale para esta visita.
  }
  const nuevo = nuevoIdDeDispositivo(typeof crypto === 'undefined' ? undefined : crypto);
  if (nuevo) {
    try {
      localStorage.setItem(clave, nuevo);
    } catch {
      // Vale para esta visita.
    }
  }
  return nuevo;
}
