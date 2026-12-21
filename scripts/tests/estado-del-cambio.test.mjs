import { test } from 'node:test';
import assert from 'node:assert/strict';
import { estadoDelCambio } from '../../src/lib/estado-del-cambio.ts';

// Un envío ya terminado, sin nada raro. `enDuda` es la huella de antes de un envío sin respuesta.
const de = (o) => estadoDelCambio({ guardando: false, enDuda: null, huella: 'A', alDia: true, disponible: true, error: '', ...o });

test('sin nada raro, el botón está encendido; guardando, apagado y sin aviso', () => {
  assert.deepEqual(de({}), { aviso: null, apagado: false });
  assert.deepEqual(de({ guardando: true, enDuda: 'A', alDia: false, error: 'x' }), { aviso: null, apagado: true });
});

test('un rechazo se dice y se puede corregir, aunque la cuenta se esté leyendo', () => {
  assert.deepEqual(de({ error: 'Solo quedan 3.' }), { aviso: 'error', apagado: false });
  assert.deepEqual(de({ error: 'Solo quedan 3.', alDia: false }), { aviso: 'error', apagado: false });
});

test('sin respuesta: apagado hasta volver a leer', () => {
  assert.deepEqual(de({ enDuda: 'A', alDia: false }), { aviso: 'por-revisar', apagado: true });
  // Lo que se ve cambió, pero la lectura es de antes del envío: todavía no prueba nada.
  assert.deepEqual(de({ enDuda: 'A', huella: 'B', alDia: false }), { aviso: 'por-revisar', apagado: true });
});

test('sin respuesta y la estadía cambió: no se repite', () => {
  assert.deepEqual(de({ enDuda: 'A', huella: 'B' }), { aviso: 'pudo-quedar', apagado: true });
  // «Dar salida» hecho: ya no se puede, pero lo que hay que decir es que parece que quedó.
  assert.deepEqual(de({ enDuda: 'A', huella: 'B', disponible: false }), { aviso: 'pudo-quedar', apagado: true });
});

test('sin respuesta y la estadía sigue igual: se puede repetir', () => {
  assert.deepEqual(de({ enDuda: 'A' }), { aviso: 'sigue-igual', apagado: false });
  assert.deepEqual(de({ enDuda: 'A', error: 'Solo quedan 3.' }), { aviso: 'error', apagado: false }); // lo repitió y la base dijo que no
});

test('otro lo cambió con el diálogo abierto: ya no se puede', () => {
  assert.deepEqual(de({ disponible: false }), { aviso: 'ya-no', apagado: true });
  assert.deepEqual(de({ disponible: false, error: 'Este huésped ya salió.' }), { aviso: 'ya-no', apagado: true });
  assert.deepEqual(de({ disponible: false, enDuda: 'A' }), { aviso: 'ya-no', apagado: true });
});
