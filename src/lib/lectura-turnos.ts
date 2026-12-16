// Quién gana cuando varias lecturas de una misma pantalla se cruzan. Es lógica pura (sin React)
// para poder probar los cruces uno por uno.
//
// Cada lectura que se pide recibe un turno, cada vez más alto. Reglas:
// - Lo de una clave que ya no es la actual se descarta: nunca se ve con otra clave.
// - Un acierto más viejo que lo ya escrito se descarta; uno más nuevo se escribe aunque haya
//   otra lectura en camino.
// - Un fallo se avisa solo si es de la última lectura pedida.
// - El aviso se quita solo con un acierto más nuevo que el fallo avisado: uno más viejo trae
//   datos, pero no prueba que la conexión ya anda.

export type Turnos = { ultimo: number; exito: number; fallo: number };
export type EstadoLectura<T> = { clave: string; datos: T | null; error: string | null };

export const SIN_TURNOS: Turnos = { ultimo: 0, exito: 0, fallo: 0 };
export const ESTADO_INICIAL: EstadoLectura<never> = { clave: '', datos: null, error: null };

export function iniciarTurno(t: Turnos): { turnos: Turnos; turno: number } {
  const turno = t.ultimo + 1;
  return { turnos: { ...t, ultimo: turno }, turno };
}

export function recibirAcierto<T>(
  t: Turnos, estado: EstadoLectura<T>, turno: number, clave: string, claveActual: string, datos: T,
): { turnos: Turnos; estado: EstadoLectura<T> } {
  if (clave !== claveActual || turno <= t.exito) return { turnos: t, estado };
  const quitaElAviso = turno > t.fallo;
  return {
    turnos: { ...t, exito: turno },
    estado: { clave, datos, error: quitaElAviso || estado.clave !== clave ? null : estado.error },
  };
}

export function recibirFallo<T>(
  t: Turnos, estado: EstadoLectura<T>, turno: number, clave: string, claveActual: string, error: string,
): { turnos: Turnos; estado: EstadoLectura<T> } {
  if (clave !== claveActual || turno !== t.ultimo) return { turnos: t, estado };
  return {
    turnos: { ...t, fallo: turno },
    // Queda lo último que se leyó bien de esta clave.
    estado: { clave, datos: estado.clave === clave ? estado.datos : null, error },
  };
}
