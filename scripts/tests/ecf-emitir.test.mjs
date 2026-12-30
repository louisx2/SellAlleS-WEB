// Pruebas de la emisión de un e-CF (orquestador puro con dependencias
// inyectadas). Nunca se llama a MSeller ni a la base de datos: cada prueba arma
// dependencias falsas en memoria (con un `fetch` falso que guarda las
// peticiones) y mira qué se registra, qué se cuenta y qué se manda. `npm test`
// corre `node --test`; Node quita los tipos de emitir.ts, por eso ese archivo
// solo puede usar sintaxis borrable.
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  emitirDocumento,
  emitirLote,
  emitirUno,
  completarDocumento,
  cortaElLote,
  credencialesRechazadas,
  ErrorDatosEcf,
} from '../../supabase/functions/_shared/ecf/emitir.ts';
import {
  datosEcf,
  vencimientoDeSecuencia,
  sumarDias,
  diasEntre,
  ventaDesdeFila,
  propinaDeLaFila,
} from '../../supabase/functions/_shared/ecf/datos.ts';
import { armarEcf } from '../../supabase/functions/_shared/ecf/armar.ts';

const AHORA = new Date('2026-10-30T12:00:00.000Z');
const minutos = (n) => new Date(AHORA.getTime() + n * 60_000);

// JWT de mentira: solo importa el payload (la firma no se valida).
const b64url = (obj) => Buffer.from(JSON.stringify(obj)).toString('base64url');
const jwt = (payload) => `${b64url({ alg: 'RS256' })}.${b64url(payload)}.firma`;

const SUB = '3f2a9c1e-8b7d-4e5f-a6b1-0c9d8e7f6a5b';
const ID_TOKEN = jwt({ sub: SUB });
const ID_TOKEN_NUEVO = jwt({ sub: SUB, nuevo: true });
const PASSWORD = 'clave-super-secreta';
const API_KEY = 'api-key-secreta-123';
const REFRESH = 'refresh-secreto-456';
const SECRETOS = [PASSWORD, API_KEY, REFRESH, ID_TOKEN, ID_TOKEN_NUEVO];

const DOC_ID = '00000000-0000-0000-0000-00000000ec01';
const EMPRESA = '00000000-0000-0000-0000-0000000000aa';
const ENCF = 'E320000000001';
const BASE = 'https://ecf.api.mseller.app/TesteCF';

// Respuesta JSON de MSeller.
const res = (status, cuerpo) =>
  new Response(typeof cuerpo === 'string' ? cuerpo : JSON.stringify(cuerpo), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });

// `fetch` falso: atiende en orden lo que se le dio (una Response o un Error que
// se lanza) y guarda cada llamada.
function fetchFalso(...respuestas) {
  const llamadas = [];
  const f = async (url, init = {}) => {
    llamadas.push({
      url: String(url),
      metodo: init.method,
      headers: new Headers(init.headers),
      cuerpo: typeof init.body === 'string' ? JSON.parse(init.body) : undefined,
    });
    const r = respuestas.shift();
    if (r === undefined) throw new Error('fetch falso sin respuesta preparada');
    if (r instanceof Error) throw r;
    return r;
  };
  f.llamadas = llamadas;
  f.envios = () => llamadas.filter((l) => l.metodo === 'POST' && l.url === `${BASE}/documentos-ecf`);
  f.consultas = () => llamadas.filter((l) => l.metodo === 'GET');
  f.logins = () => llamadas.filter((l) => l.url.endsWith('/customer/authentication'));
  return f;
}

const RESPUESTA_ENVIO = {
  ecf: ENCF,
  internalTrackId: 'track-1',
  securityCode: 'fWCZCV',
  qr_url: 'https://ecf.dgii.gov.do/testecf/consultatimbre?encf=E320000000001&codigoseguridad=fWCZCV',
  signedDate: '30-10-2026 08:00:01',
};

// Factura de consumo de 1 línea con ITBIS aparte: 100 + 18 = 118.
const datos = (over = {}) => ({
  tipo: 32,
  encf: ENCF,
  fechaEmision: '2026-10-30',
  emisor: { rnc: '130000001', razonSocial: 'Supermercado Ejemplo SRL', direccion: 'Av. Principal #50' },
  comprador: null,
  itbisIncluido: false,
  aCredito: false,
  lineas: [{ nombre: 'Detergente', cantidad: 1, precio: 100, itbis: true, servicio: false }],
  totalGuardado: 118,
  itbisGuardado: 18,
  ...over,
});

// Credenciales con una sesión que sirve (no hace falta iniciar sesión).
const credenciales = (over = {}) => ({
  email: 'caja@ejemplo.com',
  password: PASSWORD,
  apiKey: API_KEY,
  refreshToken: REFRESH,
  sub: SUB,
  idToken: ID_TOKEN,
  idTokenVence: minutos(50).toISOString(),
  ...over,
});

// Dependencias falsas que anotan cada llamada. `over` pisa lo que la prueba necesita.
function armar({ intentos = 1, respuestas = [], datos: d = datos(), cred = credenciales(), over = {} } = {}) {
  const reg = { reservar: [], cargarDatos: [], leerCredenciales: [], guardarSesion: [], registrar: [], sumarUso: [] };
  const f = fetchFalso(...respuestas);
  const deps = {
    reservar: async (id) => {
      reg.reservar.push(id);
      return { id: DOC_ID, companyId: EMPRESA, encf: ENCF, ambiente: 'TesteCF', intentos };
    },
    cargarDatos: async (doc) => {
      reg.cargarDatos.push(doc);
      return d;
    },
    leerCredenciales: async (empresa, ambiente) => {
      reg.leerCredenciales.push([empresa, ambiente]);
      return cred;
    },
    guardarSesion: async (empresa, ambiente, sesion) => {
      reg.guardarSesion.push({ empresa, ambiente, sesion });
    },
    registrar: async (id, cambio, intentosReserva) => {
      reg.registrar.push({ id, cambio, intentos: intentosReserva });
      return true;
    },
    sumarUso: async (empresa, requests, comprobantes) => {
      reg.sumarUso.push([empresa, requests, comprobantes]);
    },
    fetch: f,
    ahora: () => AHORA,
    ...over,
  };
  return { deps, reg, f };
}

// Lo único que se registró (y que fue una sola vez).
function unico(reg) {
  assert.equal(reg.registrar.length, 1, `se esperaba 1 registro y hubo ${reg.registrar.length}`);
  assert.equal(reg.registrar[0].id, DOC_ID);
  return reg.registrar[0].cambio;
}

// Nada de lo que sale (registros, resultado, uso) lleva un secreto.
function sinSecretos(reg, resultado) {
  const todo = JSON.stringify([reg.registrar, reg.sumarUso, resultado]);
  for (const s of SECRETOS) assert.ok(!todo.includes(s), `se coló un secreto: ${s.slice(0, 12)}...`);
}

// ---------------------------------------------------------------------------
// Camino feliz
// ---------------------------------------------------------------------------

test('emite y devuelve el QR', async () => {
  const { deps, reg, f } = armar({ respuestas: [res(200, RESPUESTA_ENVIO)] });
  const r = await emitirDocumento(DOC_ID, deps);

  assert.deepEqual(r, {
    estado: 'recibido',
    encf: ENCF,
    qrUrl: RESPUESTA_ENVIO.qr_url,
    securityCode: 'fWCZCV',
    signedAt: '30-10-2026 08:00:01',
  });

  // Una sola llamada: el primer intento no consulta antes de enviar.
  assert.equal(f.llamadas.length, 1);
  assert.equal(f.llamadas[0].url, `${BASE}/documentos-ecf`);
  assert.equal(f.llamadas[0].headers.get('authorization'), `Bearer ${ID_TOKEN}`);
  assert.equal(f.llamadas[0].headers.get('x-api-key'), API_KEY);
  assert.equal(f.llamadas[0].cuerpo.ECF.Encabezado.IdDoc.eNCF, ENCF);

  const c = unico(reg);
  assert.equal(c.estado, 'recibido');
  assert.equal(c.qr_url, RESPUESTA_ENVIO.qr_url);
  assert.equal(c.security_code, 'fWCZCV');
  assert.equal(c.signed_at, '30-10-2026 08:00:01');
  assert.equal(c.internal_track_id, 'track-1');
  assert.deepEqual(c.request_json, f.llamadas[0].cuerpo, 'se guarda copia de lo enviado');
  assert.equal(c.ultimo_error, null);
  assert.equal(c.enviado_at, AHORA.toISOString());
  assert.equal(c.estado_at, AHORA.toISOString());
  assert.equal(c.reservado_hasta, null, 'al salir de enviando se suelta la reserva');

  assert.deepEqual(reg.sumarUso, [[EMPRESA, 1, 1]]);
  assert.deepEqual(reg.leerCredenciales, [[EMPRESA, 'TesteCF']]);
  assert.equal(reg.guardarSesion.length, 0, 'la sesión guardada servía: no hay nada que guardar');
  sinSecretos(reg, r);
});

test('una sesión nueva se guarda antes de enviar', async () => {
  const { deps, reg, f } = armar({
    cred: credenciales({ idToken: null, idTokenVence: null, refreshToken: null, sub: null }),
    respuestas: [res(200, { idToken: ID_TOKEN_NUEVO, refreshToken: REFRESH }), res(200, RESPUESTA_ENVIO)],
  });
  const r = await emitirDocumento(DOC_ID, deps);

  assert.equal(r.estado, 'recibido');
  assert.equal(f.logins().length, 1);
  assert.deepEqual(f.logins()[0].cuerpo, { email: 'caja@ejemplo.com', password: PASSWORD });
  assert.equal(reg.guardarSesion.length, 1);
  assert.equal(reg.guardarSesion[0].empresa, EMPRESA);
  assert.equal(reg.guardarSesion[0].ambiente, 'TesteCF');
  assert.equal(reg.guardarSesion[0].sesion.idToken, ID_TOKEN_NUEVO);
  assert.equal(reg.guardarSesion[0].sesion.refreshToken, REFRESH);
  assert.equal(f.envios()[0].headers.get('authorization'), `Bearer ${ID_TOKEN_NUEVO}`);
  // Iniciar sesión no cuenta como request; el envío sí.
  assert.deepEqual(reg.sumarUso, [[EMPRESA, 1, 1]]);
});

test('2xx sin código ni QR: queda recibido, sin reenviar y sin esos campos', async () => {
  // R14: un 2xx significa que MSeller lo recibió; reenviar duplicaría el comprobante.
  const { deps, reg, f } = armar({ respuestas: [res(200, {})] });
  const r = await emitirDocumento(DOC_ID, deps);

  assert.deepEqual(r, { estado: 'recibido', encf: ENCF });
  assert.equal(f.envios().length, 1);
  const c = unico(reg);
  assert.equal(c.estado, 'recibido');
  for (const k of ['qr_url', 'security_code', 'signed_at', 'internal_track_id']) {
    assert.ok(!(k in c), `${k} va vacío (sin la clave) para que la fila quede en null`);
  }
  assert.ok(c.request_json);
  assert.equal(c.estado_at, AHORA.toISOString());
  assert.deepEqual(reg.sumarUso, [[EMPRESA, 1, 1]]);
});

// ---------------------------------------------------------------------------
// Reintentos: antes de reenviar se consulta
// ---------------------------------------------------------------------------

test('reintento consulta antes de enviar', async () => {
  // Review Focus 3: el envío anterior pudo llegar a MSeller aunque no vimos la
  // respuesta. Si MSeller ya lo tiene, no se manda otra vez el mismo e-NCF.
  const { deps, reg, f } = armar({
    intentos: 2,
    respuestas: [
      res(200, {
        status: 'Aceptado',
        securityCode: 'fWCZCV',
        qr_url: RESPUESTA_ENVIO.qr_url,
        internalTrackId: 'track-1',
        signedDate: '30-10-2026 08:00:01',
        dgiiResponse: [JSON.stringify({ mensajes: [{ valor: '', codigo: 0 }] })],
      }),
    ],
  });
  const r = await emitirDocumento(DOC_ID, deps);

  assert.equal(f.envios().length, 0, 'no se reenvía lo que MSeller ya tiene');
  assert.equal(f.consultas().length, 1);
  assert.equal(f.consultas()[0].url, `${BASE}/documentos-ecf?ecf=${ENCF}`);

  const c = unico(reg);
  assert.equal(c.estado, 'aceptado', 'se registra el estado que dio la consulta');
  assert.equal(c.security_code, 'fWCZCV');
  assert.equal(c.qr_url, RESPUESTA_ENVIO.qr_url);
  assert.equal(c.signed_at, '30-10-2026 08:00:01');
  assert.equal(c.internal_track_id, 'track-1');
  assert.deepEqual(c.mensajes_dgii, []);
  assert.equal(c.ultimo_error, null);
  assert.equal(c.estado_at, AHORA.toISOString());
  assert.equal(c.reservado_hasta, null);
  assert.ok(!('request_json' in c), 'no se guarda como enviado algo que esta vez no se envió');

  assert.deepEqual(r, {
    estado: 'aceptado',
    encf: ENCF,
    qrUrl: RESPUESTA_ENVIO.qr_url,
    securityCode: 'fWCZCV',
    signedAt: '30-10-2026 08:00:01',
  });
  // 1 request de la consulta; el comprobante se cuenta porque nunca se contó.
  assert.deepEqual(reg.sumarUso, [[EMPRESA, 1, 1]]);
  sinSecretos(reg, r);
});

test('reintento envía si MSeller no lo tiene', async () => {
  const { deps, reg, f } = armar({
    intentos: 2,
    respuestas: [res(404, { message: 'no existe' }), res(200, RESPUESTA_ENVIO)],
  });
  const r = await emitirDocumento(DOC_ID, deps);

  assert.equal(r.estado, 'recibido');
  assert.equal(f.consultas().length, 1);
  assert.equal(f.envios().length, 1);
  assert.deepEqual(
    f.llamadas.map((l) => l.metodo),
    ['GET', 'POST'],
    'primero se consulta y solo después se envía',
  );
  const c = unico(reg);
  assert.equal(c.estado, 'recibido');
  assert.ok(c.request_json);
  // La consulta y el envío gastan un request cada una; un solo comprobante.
  assert.deepEqual(reg.sumarUso, [[EMPRESA, 2, 1]]);
});

test('"No encontrado" en la consulta también manda a enviar', async () => {
  const { deps, f } = armar({
    intentos: 3,
    respuestas: [res(200, { status: 'No encontrado' }), res(200, RESPUESTA_ENVIO)],
  });
  const r = await emitirDocumento(DOC_ID, deps);
  assert.equal(r.estado, 'recibido');
  assert.equal(f.envios().length, 1);
});

test('si la consulta encuentra un rechazo, lo registra con los mensajes y no reenvía', async () => {
  const mensajes = [{ codigo: 1920, valor: 'El campo MontoGravadoTotal no cuadra' }];
  const { deps, reg, f } = armar({
    intentos: 2,
    respuestas: [res(200, { status: 'Rechazado', dgiiResponse: [JSON.stringify({ mensajes })] })],
  });
  const r = await emitirDocumento(DOC_ID, deps);

  assert.equal(f.envios().length, 0);
  const c = unico(reg);
  assert.equal(c.estado, 'rechazado');
  assert.deepEqual(c.mensajes_dgii, mensajes);
  assert.equal(c.ultimo_error, 'El campo MontoGravadoTotal no cuadra');
  assert.equal(c.estado_at, AHORA.toISOString());
  assert.equal(c.reservado_hasta, null);
  assert.equal(r.estado, 'rechazado');
  assert.equal(r.error, 'El campo MontoGravadoTotal no cuadra');
});

test('reintento: si MSeller ya lo tiene vale lo suyo aunque los datos ya no armen (se consulta antes de armar)', async () => {
  // R32: la venta pudo cambiar después del primer envío (un total editado);
  // armar primero lo dejaría en error_datos aunque la DGII ya lo tenga.
  const { deps, reg, f } = armar({
    intentos: 2,
    datos: datos({ totalGuardado: 120 }),
    respuestas: [res(200, { status: 'Aceptado', securityCode: 'fWCZCV', qr_url: RESPUESTA_ENVIO.qr_url })],
  });
  const r = await emitirDocumento(DOC_ID, deps);

  assert.equal(r.estado, 'aceptado');
  assert.equal(f.envios().length, 0);
  assert.equal(reg.cargarDatos.length, 0, 'ni siquiera se arma: MSeller ya lo tiene');
  const c = unico(reg);
  assert.equal(c.estado, 'aceptado');
  assert.equal(c.qr_url, RESPUESTA_ENVIO.qr_url);
  assert.deepEqual(reg.sumarUso, [[EMPRESA, 1, 1]]);
});

test('reintento: si MSeller no lo tiene y los datos no arman, error_datos sin enviar', async () => {
  const { deps, reg, f } = armar({
    intentos: 2,
    datos: datos({ totalGuardado: 120 }),
    respuestas: [res(404, 'no')],
  });
  const r = await emitirDocumento(DOC_ID, deps);

  assert.deepEqual(
    f.llamadas.map((l) => l.metodo),
    ['GET'],
    'primero la consulta; con el descuadre no se envía nada',
  );
  assert.equal(r.estado, 'error_datos');
  assert.match(unico(reg).ultimo_error, /no cuadra/);
  assert.deepEqual(reg.sumarUso, [[EMPRESA, 1, 0]], 'la consulta respondió: un request');
});

test('si la consulta falla por red, vuelve a por_enviar y no envía a ciegas', async () => {
  const { deps, reg, f } = armar({ intentos: 2, respuestas: [new TypeError('fetch failed')] });
  const r = await emitirDocumento(DOC_ID, deps);

  assert.equal(f.envios().length, 0, 'sin saber si MSeller lo tiene, no se reenvía');
  const c = unico(reg);
  assert.equal(c.estado, 'por_enviar');
  assert.equal(c.proximo_intento_at, minutos(2).toISOString(), 'intento 2: espera 2 minutos');
  assert.match(c.ultimo_error, /Sin respuesta de MSeller/);
  assert.equal(r.estado, 'por_enviar');
});

// ---------------------------------------------------------------------------
// Fallos del envío
// ---------------------------------------------------------------------------

test('401 inicia sesión de nuevo y reintenta una vez', async () => {
  const { deps, reg, f } = armar({
    respuestas: [
      res(401, { message: 'Unauthorized' }),
      res(200, { idToken: ID_TOKEN_NUEVO, refreshToken: REFRESH }),
      res(200, RESPUESTA_ENVIO),
    ],
  });
  const r = await emitirDocumento(DOC_ID, deps);

  assert.equal(r.estado, 'recibido');
  assert.equal(f.envios().length, 2);
  assert.equal(f.logins().length, 1);
  // El login es con la contraseña: no queda sesión ni refreshToken que reutilizar.
  assert.deepEqual(f.logins()[0].cuerpo, { email: 'caja@ejemplo.com', password: PASSWORD });
  assert.equal(f.envios()[0].headers.get('authorization'), `Bearer ${ID_TOKEN}`);
  assert.equal(f.envios()[1].headers.get('authorization'), `Bearer ${ID_TOKEN_NUEVO}`);

  assert.equal(reg.guardarSesion.length, 1, 'la sesión nueva se guarda');
  assert.equal(reg.guardarSesion[0].sesion.idToken, ID_TOKEN_NUEVO);
  assert.equal(unico(reg).estado, 'recibido');
  // El 401 no gasta cupo: solo cuenta el envío que sí se atendió.
  assert.deepEqual(reg.sumarUso, [[EMPRESA, 1, 1]]);
  sinSecretos(reg, r);
});

test('un segundo 401 no se vuelve a intentar: por_enviar', async () => {
  const { deps, reg, f } = armar({
    respuestas: [res(401, 'no'), res(200, { idToken: ID_TOKEN_NUEVO, refreshToken: REFRESH }), res(401, 'no')],
  });
  const r = await emitirDocumento(DOC_ID, deps);

  assert.equal(f.envios().length, 2, 'se reintenta una sola vez');
  assert.equal(f.logins().length, 1);
  const c = unico(reg);
  assert.equal(c.estado, 'por_enviar');
  assert.equal(c.proximo_intento_at, minutos(1).toISOString());
  assert.match(c.ultimo_error, /autenticación/);
  assert.equal(r.estado, 'por_enviar');
  assert.deepEqual(reg.sumarUso, [], 'ninguna respuesta de autenticación gasta cupo');
  sinSecretos(reg, r);
});

test('si el login con la contraseña falla, queda por_enviar (no error_datos)', async () => {
  // Una contraseña mala se arregla en la configuración; el comprobante está bien.
  const { deps, reg, f } = armar({
    cred: credenciales({ idToken: null, idTokenVence: null, refreshToken: null }),
    respuestas: [res(400, { message: `credenciales inválidas ${PASSWORD}` })],
  });
  const r = await emitirDocumento(DOC_ID, deps);

  assert.equal(f.envios().length, 0);
  const c = unico(reg);
  assert.equal(c.estado, 'por_enviar');
  assert.ok(c.proximo_intento_at);
  assert.equal(r.estado, 'por_enviar');
  // El lote sabe que fue MSeller rechazando la cuenta al iniciar sesión.
  assert.deepEqual(r.fallo, { tipo: 'auth', enLogin: true });
  assert.equal(credencialesRechazadas(r), true);
  sinSecretos(reg, r);
});

test('el resultado dice qué falló: 5xx, acceso con la sesión ya abierta, red', async () => {
  const cinco = armar({ respuestas: [res(503, 'caído')] });
  const r5 = await emitirDocumento(DOC_ID, cinco.deps);
  assert.deepEqual(r5.fallo, { tipo: 'servidor', enLogin: false });
  assert.equal(cortaElLote(r5), true);
  assert.equal(credencialesRechazadas(r5), false);

  // 401 al enviar, login nuevo que sí entra y otro 401: el acceso falló, pero no el login.
  const api = armar({
    respuestas: [res(401, 'no'), res(200, { idToken: ID_TOKEN_NUEVO, refreshToken: REFRESH }), res(401, 'no')],
  });
  const ra = await emitirDocumento(DOC_ID, api.deps);
  assert.deepEqual(ra.fallo, { tipo: 'auth', enLogin: false });
  assert.equal(cortaElLote(ra), true);
  assert.equal(credencialesRechazadas(ra), false);

  const red = armar({ respuestas: [new TypeError('fetch failed')] });
  const rr = await emitirDocumento(DOC_ID, red.deps);
  assert.deepEqual(rr.fallo, { tipo: 'red', enLogin: false });
  assert.equal(cortaElLote(rr), false, 'sin respuesta no se corta: puede ser un corte de este worker');

  // Un error de datos no dice nada de la empresa.
  const datos400 = armar({ respuestas: [res(400, 'campo inválido')] });
  const rd = await emitirDocumento(DOC_ID, datos400.deps);
  assert.equal(rd.estado, 'error_datos');
  assert.equal(rd.fallo, undefined);
  assert.equal(cortaElLote(rd), false);
});

test('429 deja sin_cupo', async () => {
  const { deps, reg, f } = armar({ respuestas: [res(429, { message: 'Too Many Requests' })] });
  const r = await emitirDocumento(DOC_ID, deps);

  assert.equal(f.envios().length, 1, 'no se insiste');
  const c = unico(reg);
  assert.equal(c.estado, 'sin_cupo');
  assert.match(c.ultimo_error, /cupo/i);
  // Pinneado: el cron decide si re-encola un sin_cupo por su estado_at.
  assert.equal(c.estado_at, AHORA.toISOString());
  assert.equal(c.reservado_hasta, null);
  assert.equal(r.estado, 'sin_cupo');
  assert.equal(r.encf, ENCF);
  // I6: MSeller no atendió la llamada; contarla como request gastaría cupo que no se gastó.
  assert.deepEqual(reg.sumarUso, [], 'un 429 no cuenta como request ni como comprobante');
});

test('un 429 en la consulta previa tampoco cuenta como request', async () => {
  const { deps, reg, f } = armar({ intentos: 2, respuestas: [res(429, 'Too Many Requests')] });
  const r = await emitirDocumento(DOC_ID, deps);

  assert.equal(f.consultas().length, 1);
  assert.equal(f.envios().length, 0);
  assert.equal(r.estado, 'sin_cupo');
  assert.deepEqual(reg.sumarUso, []);
});

test('400 deja error_datos con el mensaje', async () => {
  const mensaje = 'El campo MontoGravadoTotal del área Totales de la sección Encabezado no es válido';
  const { deps, reg, f } = armar({ respuestas: [res(400, mensaje)] });
  const r = await emitirDocumento(DOC_ID, deps);

  assert.equal(f.envios().length, 1, 'sin reintento automático');
  const c = unico(reg);
  assert.equal(c.estado, 'error_datos');
  assert.equal(c.ultimo_error, mensaje);
  assert.equal(c.estado_at, AHORA.toISOString());
  assert.equal(c.reservado_hasta, null);
  // Para soporte: lo que MSeller no aceptó.
  assert.deepEqual(c.request_json, f.llamadas[0].cuerpo);
  assert.equal(r.estado, 'error_datos');
  assert.equal(r.error, mensaje);
  assert.deepEqual(reg.sumarUso, [[EMPRESA, 1, 0]]);
});

test('red deja por_enviar con próximo intento', async () => {
  const { deps, reg } = armar({ intentos: 1, respuestas: [new TypeError('fetch failed')] });
  const r = await emitirDocumento(DOC_ID, deps);

  const c = unico(reg);
  assert.equal(c.estado, 'por_enviar');
  assert.equal(c.proximo_intento_at, minutos(1).toISOString(), 'primer intento: espera 1 minuto');
  assert.match(c.ultimo_error, /Sin respuesta de MSeller/);
  assert.equal(c.estado_at, AHORA.toISOString());
  assert.equal(c.reservado_hasta, null);
  assert.ok(!('request_json' in c), 'no se confirmó el envío: no se guarda como enviado');
  assert.equal(r.estado, 'por_enviar');
  assert.deepEqual(reg.sumarUso, [], 'sin respuesta HTTP no hay request que contar');
});

test('un 5xx deja por_enviar y la espera crece con los intentos', async () => {
  const { deps, reg } = armar({
    // Con intentos 3 primero se consulta (404: MSeller no lo tiene) y luego se envía.
    intentos: 3,
    respuestas: [res(404, 'no'), res(503, 'caído')],
  });
  const r = await emitirDocumento(DOC_ID, deps);

  const c = unico(reg);
  assert.equal(c.estado, 'por_enviar');
  assert.equal(c.proximo_intento_at, minutos(5).toISOString(), 'intento 3: espera 5 minutos');
  assert.match(c.ultimo_error, /503/);
  assert.equal(r.estado, 'por_enviar');
  assert.deepEqual(reg.sumarUso, [[EMPRESA, 2, 0]]);
});

test('un 2xx con un cuerpo que no es un objeto se trata como fallo del servidor', async () => {
  // MSeller respondió pero no sabemos qué: por_enviar y, como intentos pasa de 1,
  // el próximo intento consulta antes de enviar.
  const { deps, reg } = armar({ respuestas: [res(200, '[1,2]')] });
  const r = await emitirDocumento(DOC_ID, deps);

  const c = unico(reg);
  assert.equal(c.estado, 'por_enviar');
  assert.equal(c.proximo_intento_at, minutos(1).toISOString());
  assert.match(c.ultimo_error, /sin el formato esperado/);
  assert.equal(r.estado, 'por_enviar');
  assert.deepEqual(reg.sumarUso, [[EMPRESA, 1, 0]]);
});

// ---------------------------------------------------------------------------
// Antes de llamar a MSeller
// ---------------------------------------------------------------------------

test('descuadre no llama a MSeller', async () => {
  const { deps, reg, f } = armar({ datos: datos({ totalGuardado: 120 }) });
  const r = await emitirDocumento(DOC_ID, deps);

  assert.equal(f.llamadas.length, 0);
  assert.equal(reg.leerCredenciales.length, 0, 'ni siquiera se descifran las credenciales');
  const c = unico(reg);
  assert.equal(c.estado, 'error_datos');
  assert.match(c.ultimo_error, /no cuadra/);
  assert.equal(c.estado_at, AHORA.toISOString());
  assert.equal(c.reservado_hasta, null);
  assert.equal(r.estado, 'error_datos');
  assert.match(r.error, /no cuadra/);
  assert.equal(r.encf, ENCF);
  assert.deepEqual(reg.sumarUso, []);
});

test('documento ocupado no hace nada', async () => {
  const { deps, reg, f } = armar({
    over: {
      reservar: async (id) => {
        reg.reservar.push(id);
        return null;
      },
    },
  });
  const r = await emitirDocumento(DOC_ID, deps);

  assert.deepEqual(r, { estado: 'ocupado' });
  assert.deepEqual(reg.reservar, [DOC_ID]);
  assert.equal(f.llamadas.length, 0);
  assert.equal(reg.cargarDatos.length, 0);
  assert.equal(reg.leerCredenciales.length, 0);
  assert.equal(reg.registrar.length, 0);
  assert.equal(reg.sumarUso.length, 0);
});

test('un dato que falta (ErrorDatosEcf) deja error_datos y no llama a MSeller', async () => {
  const { deps, reg, f } = armar({
    over: {
      cargarDatos: async () => {
        throw new ErrorDatosEcf('La empresa no tiene configurada la facturación electrónica.');
      },
    },
  });
  const r = await emitirDocumento(DOC_ID, deps);

  assert.equal(f.llamadas.length, 0);
  const c = unico(reg);
  assert.equal(c.estado, 'error_datos');
  assert.equal(c.ultimo_error, 'La empresa no tiene configurada la facturación electrónica.');
  assert.equal(r.estado, 'error_datos');
});

test('un error inesperado al cargar los datos deja por_enviar', async () => {
  const { deps, reg, f } = armar({
    over: {
      cargarDatos: async () => {
        throw new Error('canceling statement due to statement timeout');
      },
    },
  });
  const r = await emitirDocumento(DOC_ID, deps);

  assert.equal(f.llamadas.length, 0);
  const c = unico(reg);
  assert.equal(c.estado, 'por_enviar');
  assert.equal(c.proximo_intento_at, minutos(1).toISOString());
  assert.equal(c.ultimo_error, 'canceling statement due to statement timeout');
  assert.equal(r.estado, 'por_enviar');
});

test('sin credenciales guardadas queda por_enviar con el motivo', async () => {
  const { deps, reg, f } = armar({
    over: {
      leerCredenciales: async () => {
        throw new Error('La empresa no tiene credenciales de MSeller para TesteCF.');
      },
    },
  });
  await emitirDocumento(DOC_ID, deps);

  assert.equal(f.llamadas.length, 0);
  const c = unico(reg);
  assert.equal(c.estado, 'por_enviar');
  assert.match(c.ultimo_error, /credenciales/);
});

// ---------------------------------------------------------------------------
// Robustez: lo que no puede pasar
// ---------------------------------------------------------------------------

test('si guardar la sesión falla, no se envía y queda por_enviar', async () => {
  const { deps, reg, f } = armar({
    cred: credenciales({ idToken: null, idTokenVence: null, refreshToken: null }),
    respuestas: [res(200, { idToken: ID_TOKEN_NUEVO, refreshToken: REFRESH })],
    over: {
      guardarSesion: async () => {
        throw new Error('fallo guardando');
      },
    },
  });
  await emitirDocumento(DOC_ID, deps);

  assert.equal(f.envios().length, 0);
  const c = unico(reg);
  assert.equal(c.estado, 'por_enviar');
  assert.equal(c.ultimo_error, 'fallo guardando');
});

test('si no se puede contar el uso, el comprobante igual queda recibido', async () => {
  const { deps, reg } = armar({
    respuestas: [res(200, RESPUESTA_ENVIO)],
    over: {
      sumarUso: async () => {
        throw new Error('base caída');
      },
    },
  });
  const r = await emitirDocumento(DOC_ID, deps);

  assert.equal(r.estado, 'recibido');
  assert.equal(unico(reg).estado, 'recibido');
});

test('si no se puede registrar lo recibido, el error sale y no se pisa con por_enviar', async () => {
  // Quedará enviando hasta que venza la reserva; el siguiente intento consulta
  // antes de enviar (intentos > 1), así que no se duplica.
  const intentos = [];
  const { deps, reg } = armar({
    respuestas: [res(200, RESPUESTA_ENVIO)],
    over: {
      registrar: async (id, cambio) => {
        intentos.push(cambio.estado);
        throw new Error('base caída');
      },
    },
  });
  await assert.rejects(() => emitirDocumento(DOC_ID, deps), /base caída/);

  assert.deepEqual(intentos, ['recibido']);
  assert.deepEqual(reg.sumarUso, [[EMPRESA, 1, 0]], 'el comprobante no se cuenta hasta que quede registrado');
});

test('con credenciales cargadas, ningún secreto sale en ultimo_error', async () => {
  const { deps, reg } = armar({
    cred: credenciales({ idToken: null, idTokenVence: null, refreshToken: null }),
    respuestas: [res(200, { idToken: ID_TOKEN_NUEVO, refreshToken: REFRESH })],
    over: {
      guardarSesion: async () => {
        throw new Error(`no se pudo guardar ${PASSWORD} / ${API_KEY} / ${ID_TOKEN_NUEVO} / ${REFRESH}`);
      },
    },
  });
  const r = await emitirDocumento(DOC_ID, deps);

  const c = unico(reg);
  assert.equal(c.estado, 'por_enviar');
  assert.match(c.ultimo_error, /\*\*\*/);
  sinSecretos(reg, r);
});

test('un 400 que repite un secreto no lo guarda ni en ultimo_error ni en el resultado', async () => {
  const { deps, reg } = armar({ respuestas: [res(400, `rechazado, token ${ID_TOKEN} key ${API_KEY}`)] });
  const r = await emitirDocumento(DOC_ID, deps);

  assert.equal(unico(reg).estado, 'error_datos');
  sinSecretos(reg, r);
});

// ---------------------------------------------------------------------------
// La reserva: cada registro va con los intentos de este envío (R32)
// ---------------------------------------------------------------------------

test('el registro va condicionado a los intentos de la reserva', async () => {
  const { deps, reg } = armar({ intentos: 3, respuestas: [res(404, 'no'), res(200, RESPUESTA_ENVIO)] });
  await emitirDocumento(DOC_ID, deps);
  assert.equal(reg.registrar.length, 1);
  assert.equal(reg.registrar[0].intentos, 3);
});

test('si otro worker tomó la reserva, no se pisa nada y el comprobante no se cuenta aquí', async () => {
  // La reserva venció mientras MSeller contestaba: el documento ya tiene más
  // intentos y el otro worker (que consulta antes de enviar) lo registra y lo cuenta.
  const { deps, reg, f } = armar({
    respuestas: [res(200, RESPUESTA_ENVIO)],
    over: {
      registrar: async (id, cambio, intentosReserva) => {
        reg.registrar.push({ id, cambio, intentos: intentosReserva });
        return false;
      },
    },
  });
  const r = await emitirDocumento(DOC_ID, deps);

  assert.deepEqual(r, { estado: 'reserva_perdida', encf: ENCF });
  assert.equal(f.envios().length, 1);
  assert.equal(reg.registrar.length, 1, 'un solo intento de registrar: no se sigue escribiendo');
  assert.deepEqual(reg.sumarUso, [[EMPRESA, 1, 0]], 'el request se gastó; el comprobante lo cuenta quien tiene la reserva');
});

test('con la reserva perdida un fallo tampoco se registra dos veces', async () => {
  const { deps, reg } = armar({
    respuestas: [new TypeError('fetch failed')],
    over: {
      registrar: async (id, cambio) => {
        reg.registrar.push({ id, cambio });
        return false;
      },
    },
  });
  const r = await emitirDocumento(DOC_ID, deps);
  assert.equal(r.estado, 'reserva_perdida');
  assert.equal(reg.registrar.length, 1);
});

// ---------------------------------------------------------------------------
// emitirLote: el lote del cron corta por empresa (I6)
// ---------------------------------------------------------------------------

const A = '00000000-0000-0000-0000-0000000000a1';
const B = '00000000-0000-0000-0000-0000000000b2';
const docLote = (id, companyId, ambiente = 'TesteCF') => ({ id, companyId, ambiente });

const LOGIN_RECHAZADO = { estado: 'por_enviar', error: 'MSeller rechazó la autenticación (401)', fallo: { tipo: 'auth', enLogin: true } };
const CAIDO = { estado: 'por_enviar', error: 'MSeller respondió 503', fallo: { tipo: 'servidor', enLogin: false } };
const OK = { estado: 'recibido' };

// Dependencias del lote: `resultados` dice qué devuelve cada id (por omisión, recibido).
function armarLote(resultados = {}, over = {}) {
  const reg = { emitidos: [], pospuestos: [], errores: [] };
  const deps = {
    emitir: async (id) => {
      reg.emitidos.push(id);
      const r = resultados[id] ?? OK;
      if (r instanceof Error) throw r;
      return r;
    },
    posponerPorCredenciales: async (companyId, ambiente) => {
      reg.pospuestos.push([companyId, ambiente]);
    },
    registrarError: (t) => reg.errores.push(t),
    ...over,
  };
  return { deps, reg };
}

test('lote: si MSeller rechaza el login de una empresa, lo demás de ella ni se reserva y se pospone', async () => {
  const docs = [docLote('a1', A), docLote('b1', B), docLote('a2', A), docLote('a3', A), docLote('b2', B)];
  const { deps, reg } = armarLote({ a1: LOGIN_RECHAZADO });
  const r = await emitirLote(docs, 1, deps);

  assert.deepEqual(reg.emitidos, ['a1', 'b1', 'b2'], 'a2 y a3 no se intentan (ni se reservan)');
  assert.deepEqual(reg.pospuestos, [[A, 'TesteCF']]);
  assert.deepEqual(r, { procesados: 3, saltados: 2 });
  assert.deepEqual(reg.errores, []);
});

test('lote: un 5xx de MSeller corta la empresa sin posponer (no es la contraseña)', async () => {
  const docs = [docLote('a1', A), docLote('a2', A), docLote('b1', B)];
  const { deps, reg } = armarLote({ a1: CAIDO });
  const r = await emitirLote(docs, 1, deps);

  assert.deepEqual(reg.emitidos, ['a1', 'b1']);
  assert.deepEqual(reg.pospuestos, []);
  assert.deepEqual(r, { procesados: 2, saltados: 1 });
});

test('lote: el corte es por empresa y ambiente', async () => {
  const docs = [docLote('a1', A, 'TesteCF'), docLote('a2', A, 'eCF'), docLote('a3', A, 'TesteCF')];
  const { deps, reg } = armarLote({ a1: LOGIN_RECHAZADO });
  await emitirLote(docs, 1, deps);
  assert.deepEqual(reg.emitidos, ['a1', 'a2'], 'la misma empresa en otro ambiente tiene otra cuenta');
});

test('lote: datos, cupo, red, ocupado y reserva perdida no cortan', async () => {
  const docs = ['a1', 'a2', 'a3', 'a4', 'a5', 'a6'].map((id) => docLote(id, A));
  const { deps, reg } = armarLote({
    a1: { estado: 'error_datos', error: 'campo inválido' },
    a2: { estado: 'sin_cupo', error: 'cupo' },
    a3: { estado: 'por_enviar', error: 'Sin respuesta de MSeller', fallo: { tipo: 'red', enLogin: false } },
    a4: { estado: 'ocupado' },
    a5: { estado: 'reserva_perdida' },
  });
  const r = await emitirLote(docs, 1, deps);
  assert.deepEqual(reg.emitidos, ['a1', 'a2', 'a3', 'a4', 'a5', 'a6']);
  assert.deepEqual(r, { procesados: 4, saltados: 0 }, 'ocupado y reserva perdida no cuentan como procesados');
});

test('lote: un documento que lanza se registra y no frena a los demás', async () => {
  const docs = [docLote('a1', A), docLote('a2', A)];
  const { deps, reg } = armarLote({ a1: new Error('base caída') });
  const r = await emitirLote(docs, 1, deps);
  assert.deepEqual(reg.emitidos, ['a1', 'a2']);
  assert.equal(reg.errores.length, 1);
  assert.match(reg.errores[0], /a1.*base caída/);
  assert.deepEqual(r, { procesados: 1, saltados: 0 });
});

test('lote: si posponer falla, se registra y el lote sigue', async () => {
  const docs = [docLote('a1', A), docLote('b1', B)];
  const { deps, reg } = armarLote(
    { a1: LOGIN_RECHAZADO },
    {
      posponerPorCredenciales: async () => {
        throw new Error('la base no contestó');
      },
    },
  );
  const r = await emitirLote(docs, 1, deps);
  assert.deepEqual(reg.emitidos, ['a1', 'b1']);
  assert.equal(reg.errores.length, 1);
  assert.deepEqual(r, { procesados: 2, saltados: 0 });
});

test('lote en paralelo: lo que ya iba en camino también se pospone; lo que no empezó, se salta', async () => {
  // Dos a la vez: a1 y a2 salen juntos y los dos vuelven con el login rechazado;
  // a3 y a4 todavía no habían empezado.
  let soltar;
  const espera = new Promise((r) => (soltar = r));
  const { deps, reg } = armarLote(
    {},
    {
      emitir: async (id) => {
        reg.emitidos.push(id);
        await espera;
        return LOGIN_RECHAZADO;
      },
    },
  );
  const p = emitirLote(['a1', 'a2', 'a3', 'a4'].map((id) => docLote(id, A)), 2, deps);
  soltar();
  const r = await p;
  assert.deepEqual(reg.emitidos, ['a1', 'a2']);
  assert.deepEqual(reg.pospuestos, [[A, 'TesteCF'], [A, 'TesteCF']]);
  assert.deepEqual(r, { procesados: 2, saltados: 2 });
});

test('lote vacío o sin trabajadores no hace nada', async () => {
  const { deps, reg } = armarLote();
  assert.deepEqual(await emitirLote([], 5, deps), { procesados: 0, saltados: 0 });
  assert.deepEqual(reg.emitidos, []);
});

test('lote de punta a punta: el login rechazado de emitirDocumento corta su empresa', async () => {
  // emitirDocumento de verdad, con un login que MSeller rechaza (401 en la autenticación).
  const { deps } = armar({
    cred: credenciales({ idToken: null, idTokenVence: null, refreshToken: null }),
    respuestas: [res(401, { message: 'Incorrect username or password.' })],
  });
  const { deps: lote, reg } = armarLote({}, { emitir: (id) => emitirDocumento(id, deps) });
  const r = await emitirLote([docLote('a1', EMPRESA), docLote('a2', EMPRESA)], 1, lote);

  assert.deepEqual(reg.pospuestos, [[EMPRESA, 'TesteCF']]);
  assert.deepEqual(r, { procesados: 1, saltados: 1 });
});

// ---------------------------------------------------------------------------
// completarDocumento: llenar código y QR que faltaron (R14)
// ---------------------------------------------------------------------------

const docVigente = (over = {}) => ({
  id: DOC_ID,
  companyId: EMPRESA,
  encf: ENCF,
  ambiente: 'TesteCF',
  estado: 'recibido',
  ...over,
});

const depsConsulta = (respuestas, over = {}) => {
  const { deps, reg, f } = armar({ respuestas, over });
  return { deps, reg, f };
};

test('completarDocumento llena código, QR y fecha de firma si MSeller ya los tiene', async () => {
  const { deps, reg, f } = depsConsulta([
    res(200, {
      status: 'En Cola',
      securityCode: 'fWCZCV',
      qr_url: RESPUESTA_ENVIO.qr_url,
      internalTrackId: 'track-1',
      signedDate: '30-10-2026 08:00:01',
    }),
  ]);
  const llenado = await completarDocumento(docVigente(), deps);

  assert.equal(llenado, true);
  assert.equal(f.consultas().length, 1);
  assert.equal(f.envios().length, 0, 'solo consulta: nunca reenvía');
  const c = unico(reg);
  assert.ok(!('estado' in c), 'no escribe el estado: de eso se ocupa el seguimiento');
  assert.equal(c.security_code, 'fWCZCV');
  assert.equal(c.qr_url, RESPUESTA_ENVIO.qr_url);
  assert.equal(c.signed_at, '30-10-2026 08:00:01');
  assert.equal(c.internal_track_id, 'track-1');
  assert.ok(!('estado_at' in c), 'el estado no cambió: no se toca estado_at');
  assert.deepEqual(reg.sumarUso, [[EMPRESA, 1, 0]]);
  assert.equal(reg.reservar.length, 0, 'no reserva ni cuenta intento');
});

test('completarDocumento no pisa el estado que el seguimiento pudo cambiar mientras consultaba (R16)', async () => {
  // El documento se leyó 'recibido'; mientras MSeller contestaba, ecf-estado lo
  // pasó a 'aceptado'. Lo que se escribe no puede llevar ningún estado, sea
  // cual sea el que se leyó antes.
  for (const leido of ['recibido', 'aceptado', 'aceptado_condicional']) {
    const { deps, reg } = depsConsulta([
      res(200, { status: 'Aceptado', securityCode: 'fWCZCV', qr_url: RESPUESTA_ENVIO.qr_url }),
    ]);
    assert.equal(await completarDocumento(docVigente({ estado: leido }), deps), true);
    const c = unico(reg);
    assert.ok(!('estado' in c), `no escribe estado (se leyó ${leido})`);
    assert.ok(!('estado_at' in c));
    assert.equal(c.security_code, 'fWCZCV');
    assert.equal(c.qr_url, RESPUESTA_ENVIO.qr_url);
  }
});

test('completarDocumento no escribe nada si MSeller tampoco los tiene', async () => {
  for (const respuesta of [res(404, 'no'), res(200, { status: 'En Cola' })]) {
    const { deps, reg } = depsConsulta([respuesta]);
    assert.equal(await completarDocumento(docVigente(), deps), false);
    assert.equal(reg.registrar.length, 0);
    assert.deepEqual(reg.sumarUso, [[EMPRESA, 1, 0]], 'la consulta respondió: gastó un request');
  }
});

test('completarDocumento es de mejor esfuerzo: un fallo no lanza', async () => {
  const { deps, reg } = depsConsulta([new TypeError('fetch failed')]);
  assert.equal(await completarDocumento(docVigente(), deps), false);
  assert.equal(reg.registrar.length, 0);

  const { deps: deps2 } = depsConsulta([], {
    leerCredenciales: async () => {
      throw new Error('sin credenciales');
    },
  });
  assert.equal(await completarDocumento(docVigente(), deps2), false);
});

// ---------------------------------------------------------------------------
// datosEcf: lo que se le pasa al armado a partir de las filas leídas
// ---------------------------------------------------------------------------

const EMISOR = { rnc: '130000001', razonSocial: 'Supermercado Ejemplo SRL', direccion: 'Av. Principal #50' };
const ZONA = 'America/Santo_Domingo';
const LINEAS = [{ nombre: 'Detergente', cantidad: 1, precio: 100, itbis: true, servicio: false }];

const entrada = (over = {}) => ({
  tipo: 32,
  encf: ENCF,
  zona: ZONA,
  emisor: EMISOR,
  venta: {
    created_at: '2026-10-30T15:00:00Z',
    total: 118,
    itbis_amount: 18,
    itbis_included: false,
    payment_status: 'paid',
  },
  lineas: LINEAS,
  cliente: null,
  ...over,
});

test('datosEcf: el día del comprobante es el de RD aunque en UTC ya sea el siguiente', () => {
  // Review Focus 1: venta a las 11:30 de la noche en RD = 03:30 UTC del día siguiente.
  const d = datosEcf(entrada({ venta: { ...entrada().venta, created_at: '2026-10-31T03:30:00Z' } }));
  assert.equal(d.fechaEmision, '2026-10-30');
});

test('datosEcf: factura de consumo pagada, sin cliente', () => {
  const d = datosEcf(entrada());
  assert.equal(d.tipo, 32);
  assert.equal(d.encf, ENCF);
  assert.equal(d.fechaEmision, '2026-10-30');
  assert.equal(d.comprador, null);
  assert.equal(d.aCredito, false);
  assert.equal(d.fechaLimitePago, undefined);
  assert.equal(d.itbisIncluido, false);
  assert.equal(d.totalGuardado, 118);
  assert.equal(d.itbisGuardado, 18);
  assert.equal(d.referencia, undefined);
  assert.equal(d.vencimientoSecuencia, undefined);
  assert.equal(armarEcf(d).ok, true);
});

test('datosEcf: el cliente pasa con su RNC y nombre; sin RNC queda sin identificar', () => {
  const con = datosEcf(entrada({ tipo: 31, cliente: { name: 'Ferretería Ana SRL', rnc: '131-23456-7' } }));
  assert.deepEqual(con.comprador, { rnc: '131-23456-7', nombre: 'Ferretería Ana SRL' });

  const sin = datosEcf(entrada({ cliente: { name: 'Juan', rnc: null } }));
  assert.deepEqual(sin.comprador, { rnc: '', nombre: 'Juan' });
  // Un E32 con cliente sin RNC sale como consumidor final; un E31 no se arma.
  assert.equal(armarEcf(sin).ok, true);
  assert.equal(armarEcf({ ...sin, tipo: 31, vencimientoSecuencia: '2028-12-31' }).ok, false);
});

test('datosEcf: venta fiada lleva la venta más 30 días como fecha límite de pago', () => {
  const d = datosEcf(entrada({ venta: { ...entrada().venta, payment_status: 'credit' } }));
  assert.equal(d.aCredito, true);
  assert.equal(d.fechaLimitePago, '2026-11-29');
});

test('datosEcf: venta a plazos lleva la fecha de la última cuota', () => {
  const d = datosEcf(
    entrada({ venta: { ...entrada().venta, payment_status: 'in_financing' }, ultimaCuota: '2027-03-15' }),
  );
  assert.equal(d.aCredito, true);
  assert.equal(d.fechaLimitePago, '2027-03-15');

  // A plazos sin cuotas guardadas: cae a la venta más 30 días.
  const sinCuotas = datosEcf(
    entrada({ venta: { ...entrada().venta, payment_status: 'in_financing' }, ultimaCuota: null }),
  );
  assert.equal(sinCuotas.fechaLimitePago, '2026-11-29');
});

test('datosEcf: la nota de crédito usa su fecha y sus totales, va de contado y referencia la venta', () => {
  const d = datosEcf(
    entrada({
      tipo: 34,
      encf: 'E340000000001',
      // La venta original era fiada: la nota no lleva fecha límite de pago (R13).
      venta: { ...entrada().venta, payment_status: 'credit' },
      nota: { created_at: '2026-11-05T16:00:00Z', total: 118, itbis_amount: 18, encfOriginal: ENCF },
    }),
  );
  assert.equal(d.tipo, 34);
  assert.equal(d.aCredito, false);
  assert.equal(d.fechaLimitePago, undefined);
  assert.equal(d.fechaEmision, '2026-11-05', 'la fecha de la nota, no la de la venta');
  assert.deepEqual(d.referencia, { encf: ENCF, fechaEmision: '2026-10-30', masDe30Dias: false });
  assert.equal(d.totalGuardado, 118);
  assert.equal(d.itbisGuardado, 18);

  const armado = armarEcf(d);
  assert.equal(armado.ok, true, armado.ok ? '' : armado.error);
  assert.equal(armado.json.ECF.InformacionReferencia.NCFModificado, ENCF);
  assert.equal(armado.json.ECF.Encabezado.IdDoc.IndicadorNotaCredito, 0);
  assert.equal(armado.json.ECF.Encabezado.IdDoc.TipoPago, 1);
});

test('datosEcf: masDe30Dias es verdadero desde el día 31, no antes', () => {
  const nota = (created_at) => ({ created_at, total: 118, itbis_amount: 18, encfOriginal: ENCF });
  const base = { tipo: 34, venta: { ...entrada().venta, created_at: '2026-10-01T15:00:00Z' } };
  // 1 de octubre -> 31 de octubre son 30 días; -> 1 de noviembre son 31.
  assert.equal(datosEcf(entrada({ ...base, nota: nota('2026-10-31T15:00:00Z') })).referencia.masDe30Dias, false);
  assert.equal(datosEcf(entrada({ ...base, nota: nota('2026-11-01T15:00:00Z') })).referencia.masDe30Dias, true);
});

test('datosEcf: un E34 sin nota no se arma', () => {
  assert.throws(() => datosEcf(entrada({ tipo: 34 })), /nota de crédito/);
});

test('datosEcf: la nota de una recuperación usa sus propias líneas y el código 3', () => {
  // Venta de 100,000 gravada (118,000 con ITBIS) con 18,000 abonados: la nota acredita 100,000.
  const lineasNota = [{ nombre: 'Moto de prueba', cantidad: 1, precio: 84745.76, itbis: true, servicio: false }];
  const d = datosEcf(
    entrada({
      tipo: 34,
      encf: 'E340000000002',
      venta: { ...entrada().venta, total: 118000, itbis_amount: 18000, payment_status: 'paid' },
      lineas: [{ nombre: 'Moto de prueba', cantidad: 1, precio: 100000, itbis: true, servicio: false }],
      nota: {
        created_at: '2026-11-05T16:00:00Z', total: 100000, itbis_amount: 15254.24, encfOriginal: ENCF,
        lineas: lineasNota, codigoModificacion: 3,
      },
    }),
  );
  assert.deepEqual(d.lineas, lineasNota, 'las líneas de la nota, no las de la venta');
  assert.equal(d.referencia.codigoModificacion, 3);
  assert.equal(d.totalGuardado, 100000);
  assert.equal(d.itbisGuardado, 15254.24);

  const armado = armarEcf(d);
  assert.equal(armado.ok, true, armado.ok ? '' : armado.error);
  assert.equal(armado.json.ECF.Encabezado.Totales.MontoTotal, 100000);
  assert.equal(armado.json.ECF.Encabezado.Totales.TotalITBIS, 15254.24);
  assert.equal(armado.json.ECF.InformacionReferencia.CodigoModificacion, 3);
});

test('datosEcf: la nota de una anulación sigue con las líneas de la venta y sin código', () => {
  const d = datosEcf(
    entrada({
      tipo: 34,
      encf: 'E340000000001',
      nota: { created_at: '2026-11-05T16:00:00Z', total: 118, itbis_amount: 18, encfOriginal: ENCF },
    }),
  );
  assert.deepEqual(d.lineas, LINEAS);
  assert.equal(d.referencia.codigoModificacion, undefined);
  const armado = armarEcf(d);
  assert.equal(armado.ok, true, armado.ok ? '' : armado.error);
  assert.equal(armado.json.ECF.InformacionReferencia.CodigoModificacion, 1);
});

test('datosEcf: pasa el vencimiento de la secuencia cuando lo hay', () => {
  assert.equal(datosEcf(entrada({ tipo: 31, vencimientoSecuencia: '2028-12-31' })).vencimientoSecuencia, '2028-12-31');
});

// La propina legal (10 % de ley) de un pedido del restaurante: un plato de 350.
const PLATO = [{ nombre: 'Chivo guisado', cantidad: 1, precio: 350, itbis: true, servicio: false }];
const ventaConPropina = (over = {}) => ({
  ...entrada().venta,
  total: 448,
  itbis_amount: 63,
  propina_legal: 35,
  ...over,
});

test('datosEcf: sin propina (sin la clave o en 0) no agrega nada a los datos', () => {
  for (const venta of [entrada().venta, { ...entrada().venta, propina_legal: 0 }]) {
    const d = datosEcf(entrada({ venta }));
    assert.equal('propinaLegal' in d, false);
    assert.equal('propinaIncluida' in d, false);
  }
});

test('datosEcf: la propina de la venta pasa al e-CF, encima o incluida según sumen las líneas', () => {
  const encima = datosEcf(entrada({ venta: ventaConPropina(), lineas: PLATO }));
  assert.equal(encima.propinaLegal, 35);
  assert.equal(encima.propinaIncluida, false);
  assert.equal(armarEcf(encima).ok, true);

  // ITBIS y 10 % incluidos: la línea de 448 ya trae los dos.
  const plato448 = [{ ...PLATO[0], precio: 448 }];
  const incluida = datosEcf(entrada({ venta: ventaConPropina({ itbis_included: true }), lineas: plato448 }));
  assert.equal(incluida.propinaLegal, 35);
  assert.equal(incluida.propinaIncluida, true);
  const armado = armarEcf(incluida);
  assert.equal(armado.ok, true, armado.ok ? '' : armado.error);
  assert.equal(armado.json.ECF.DetallesItems.Item[0].PrecioUnitarioItem, 413);
});

test('datosEcf: la nota que anula la venta lleva la propina de la venta', () => {
  const d = datosEcf(
    entrada({
      tipo: 34,
      encf: 'E340000000001',
      venta: ventaConPropina(),
      lineas: PLATO,
      nota: { created_at: '2026-11-05T16:00:00Z', total: 448, itbis_amount: 63, encfOriginal: ENCF },
    }),
  );
  assert.equal(d.propinaLegal, 35);
  assert.equal(d.propinaIncluida, false);
  assert.equal(d.totalGuardado, 448);
  const armado = armarEcf(d);
  assert.equal(armado.ok, true, armado.ok ? '' : armado.error);
  assert.equal(armado.json.ECF.Encabezado.Totales.MontoImpuestoAdicional, 35);
  assert.equal(armado.json.ECF.Encabezado.Totales.MontoTotal, 448);
});

// Fila de `sales` como la manda PostgREST con select('*') ANTES de la migración de la
// propina: numeric como texto, columnas que el e-CF no usa y sin `propina_legal`.
const FILA_SIN_PROPINA = {
  id: '00000000-0000-0000-0000-00000000a001',
  company_id: '00000000-0000-0000-0000-00000000c001',
  customer_id: null,
  subtotal: '450.00',
  total: '531.00',
  itbis_amount: '81.00',
  itbis_included: false,
  payment_status: 'paid',
  created_at: '2026-10-30T15:00:00Z',
  financing_details: null,
  notes: null,
};
const LINEAS_FILA = [
  { nombre: 'Cable', cantidad: 1, precio: 350, itbis: true, servicio: false },
  { nombre: 'Tubo', cantidad: 2, precio: 50, itbis: true, servicio: false },
];

test('ventaDesdeFila: una venta sin la columna propina_legal da el mismo e-CF que hoy', () => {
  // Hoy (3cc12c6) ecf-emitir pasaba estos campos, uno por uno, con Number().
  const deHoy = {
    created_at: FILA_SIN_PROPINA.created_at,
    total: Number(FILA_SIN_PROPINA.total),
    itbis_amount: Number(FILA_SIN_PROPINA.itbis_amount),
    itbis_included: FILA_SIN_PROPINA.itbis_included,
    payment_status: String(FILA_SIN_PROPINA.payment_status),
  };
  const venta = ventaDesdeFila(FILA_SIN_PROPINA);
  assert.deepEqual(venta, { ...deHoy, propina_legal: 0 });

  for (const [tipo, extra] of [
    [32, {}],
    [31, { cliente: { name: 'Ferretería Ana SRL', rnc: '131234567' }, vencimientoSecuencia: '2028-12-31' }],
    [34, { encf: 'E340000000001', nota: { created_at: '2026-11-05T16:00:00Z', total: 531, itbis_amount: 81, encfOriginal: ENCF } }],
  ]) {
    const hoy = datosEcf(entrada({ tipo, venta: deHoy, lineas: LINEAS_FILA, ...extra }));
    const ahora = datosEcf(entrada({ tipo, venta, lineas: LINEAS_FILA, ...extra }));
    assert.deepEqual(ahora, hoy, String(tipo));
    assert.equal('propinaLegal' in ahora, false);
    const armadoHoy = armarEcf(hoy);
    const armadoAhora = armarEcf(ahora);
    assert.equal(armadoAhora.ok, true, armadoAhora.ok ? '' : armadoAhora.error);
    assert.equal(JSON.stringify(armadoAhora), JSON.stringify(armadoHoy), String(tipo));
  }
});

test('ventaDesdeFila: con la columna, la propina pasa como número (PostgREST la manda como texto)', () => {
  const fila = { ...FILA_SIN_PROPINA, total: '448.00', itbis_amount: '63.00', subtotal: '350.00', propina_legal: '35.00' };
  const venta = ventaDesdeFila(fila);
  assert.equal(venta.propina_legal, 35);
  const d = datosEcf(entrada({ venta, lineas: PLATO }));
  assert.equal(d.propinaLegal, 35);
  const armado = armarEcf(d);
  assert.equal(armado.ok, true, armado.ok ? '' : armado.error);
  assert.equal(armado.json.ECF.Encabezado.Totales.MontoImpuestoAdicional, 35);
  // Con la columna en 0 (la venta normal después de la migración), el e-CF de siempre.
  const cero = ventaDesdeFila({ ...FILA_SIN_PROPINA, propina_legal: '0.00' });
  assert.equal(cero.propina_legal, 0);
  assert.equal(
    JSON.stringify(armarEcf(datosEcf(entrada({ venta: cero, lineas: LINEAS_FILA })))),
    JSON.stringify(armarEcf(datosEcf(entrada({ venta: ventaDesdeFila(FILA_SIN_PROPINA), lineas: LINEAS_FILA })))),
  );
});

test('propinaDeLaFila: número finito ≥ 0; lo demás es 0', () => {
  assert.equal(propinaDeLaFila(35), 35);
  assert.equal(propinaDeLaFila('35.00'), 35);
  assert.equal(propinaDeLaFila('0.01'), 0.01);
  for (const raro of [undefined, null, 0, '0', '', '  ', 'abc', -5, '-5', Number.NaN, Number.POSITIVE_INFINITY, 'Infinity', true, {}, []]) {
    assert.equal(propinaDeLaFila(raro), 0, JSON.stringify(raro) ?? String(raro));
  }
});

test('datosEcf: la nota de una recuperación va con sus líneas y sin propina', () => {
  const lineasNota = [{ nombre: 'Chivo guisado', cantidad: 1, precio: 200, itbis: true, servicio: false }];
  const d = datosEcf(
    entrada({
      tipo: 34,
      encf: 'E340000000002',
      venta: ventaConPropina(),
      lineas: PLATO,
      nota: {
        created_at: '2026-11-05T16:00:00Z', total: 236, itbis_amount: 36, encfOriginal: ENCF,
        lineas: lineasNota, codigoModificacion: 3,
      },
    }),
  );
  assert.equal('propinaLegal' in d, false);
  assert.equal('propinaIncluida' in d, false);
  const armado = armarEcf(d);
  assert.equal(armado.ok, true, armado.ok ? '' : armado.error);
  assert.equal('MontoImpuestoAdicional' in armado.json.ECF.Encabezado.Totales, false);
});

// Notas de devolución (4C): líneas propias, su propia propina y el código 3.
const lineaDevuelta = (precio) => [{ nombre: 'Plato prueba × 1', cantidad: 1, precio, itbis: true, servicio: false }];
const notaDevolucion = (over = {}) => ({
  created_at: '2026-11-05T16:00:00Z', total: 127.99, itbis_amount: 18, encfOriginal: ENCF,
  lineas: lineaDevuelta(99.99), codigoModificacion: 3, propina_legal: 10,
  ...over,
});
const entradaDevolucion = (nota, over = {}) =>
  entrada({
    tipo: 34,
    encf: 'E340000000003',
    venta: ventaConPropina({ total: 384, itbis_amount: 54, propina_legal: 30 }),
    lineas: [{ ...PLATO[0], precio: 300 }],
    nota,
    ...over,
  });

test('datosEcf: la nota de devolución con 10 % lleva su propia propina', () => {
  const nota = notaDevolucion();
  const d = datosEcf(entradaDevolucion(nota));
  assert.equal(d.propinaLegal, 10);
  assert.equal(d.propinaIncluida, false);
  assert.deepEqual(d.lineas, nota.lineas);
  assert.equal(d.referencia.codigoModificacion, 3);
});

test('datosEcf: la nota de devolución sin 10 % no lleva propina', () => {
  for (const propina_legal of [undefined, 0]) {
    const d = datosEcf(entradaDevolucion(notaDevolucion({ propina_legal, total: 117.99 })));
    assert.equal(d.propinaLegal, undefined);
    assert.equal('propinaIncluida' in d, false);
  }
});

test('datosEcf: la última nota de devolución cuadra con ±1 centavo', () => {
  // Totales guardados 127.98 / 17.99; las líneas dan 127.99 / 18.00.
  const d = datosEcf(entradaDevolucion(notaDevolucion({ total: 127.98, itbis_amount: 17.99 })));
  const armado = armarEcf(d);
  assert.equal(armado.ok, true, armado.ok ? '' : armado.error);
});

test('datosEcf: la nota de devolución con ITBIS y 10 % incluidos', () => {
  const d = datosEcf(
    entrada({
      tipo: 34,
      encf: 'E340000000003',
      venta: ventaConPropina({ itbis_included: true, total: 384, itbis_amount: 54, propina_legal: 30 }),
      lineas: [{ ...PLATO[0], precio: 384 }],
      nota: notaDevolucion({ lineas: lineaDevuelta(128), total: 128, itbis_amount: 18 }),
    }),
  );
  assert.equal(d.propinaLegal, 10);
  assert.equal(d.propinaIncluida, true);
  const armado = armarEcf(d);
  assert.equal(armado.ok, true, armado.ok ? '' : armado.error);
});

test('vencimientoDeSecuencia busca el prefijo y el rango que contienen el número', () => {
  const secuencias = [
    { prefix: 'E31', range_from: 1, range_to: 1000, expires_at: '2027-12-31' },
    { prefix: 'E32', range_from: 1, range_to: 500, expires_at: '2027-06-30' },
    { prefix: 'E32', range_from: 501, range_to: 2000, expires_at: '2028-12-31' },
  ];
  assert.equal(vencimientoDeSecuencia('E320000000001', secuencias), '2027-06-30');
  assert.equal(vencimientoDeSecuencia('E320000000500', secuencias), '2027-06-30');
  assert.equal(vencimientoDeSecuencia('E320000000501', secuencias), '2028-12-31');
  assert.equal(vencimientoDeSecuencia('E310000000999', secuencias), '2027-12-31');
  assert.equal(vencimientoDeSecuencia('E320000009999', secuencias), undefined, 'fuera de todo rango');
  assert.equal(vencimientoDeSecuencia('E440000000001', secuencias), undefined, 'otro prefijo');
  // PostgREST puede mandar los bigint como texto.
  assert.equal(
    vencimientoDeSecuencia('E310000000010', [
      { prefix: 'E31', range_from: '1', range_to: '100', expires_at: '2030-01-01' },
    ]),
    '2030-01-01',
  );
  assert.equal(
    vencimientoDeSecuencia('E310000000010', [{ prefix: 'E31', range_from: 1, range_to: 100, expires_at: null }]),
    undefined,
    'una secuencia sin vencimiento no inventa fecha',
  );
});

test('sumarDias y diasEntre cruzan mes, año y bisiesto', () => {
  assert.equal(sumarDias('2026-10-30', 30), '2026-11-29');
  assert.equal(sumarDias('2026-12-20', 30), '2027-01-19');
  assert.equal(sumarDias('2028-02-01', 30), '2028-03-02');
  assert.equal(diasEntre('2026-10-01', '2026-10-31'), 30);
  assert.equal(diasEntre('2027-12-31', '2028-01-01'), 1);
  assert.equal(diasEntre('2028-02-28', '2028-03-01'), 2);
  assert.equal(diasEntre('2026-11-05', '2026-11-01'), -4);
});

// ---------------------------------------------------------------------------
// emitirUno: el punto de venta manda una sola venta o nota
// ---------------------------------------------------------------------------

test('uno: si MSeller rechaza el login, se pospone lo de la empresa como en el lote', async () => {
  const { deps, reg } = armarLote({ a1: LOGIN_RECHAZADO });
  const r = await emitirUno(docLote('a1', A), deps);

  assert.equal(r, LOGIN_RECHAZADO);
  assert.deepEqual(reg.emitidos, ['a1']);
  assert.deepEqual(reg.pospuestos, [[A, 'TesteCF']]);
  assert.deepEqual(reg.errores, []);
});

test('uno: lo que no es el login rechazado no pospone nada', async () => {
  const conSesion = { estado: 'por_enviar', error: 'MSeller rechazó la autenticación (401)', fallo: { tipo: 'auth', enLogin: false } };
  for (const resultado of [OK, CAIDO, conSesion, { estado: 'ocupado' }, { estado: 'error_datos', error: 'x' }]) {
    const { deps, reg } = armarLote({ a1: resultado });
    assert.equal(await emitirUno(docLote('a1', A), deps), resultado);
    assert.deepEqual(reg.pospuestos, [], `no pospone con ${resultado.estado}`);
  }
});

test('uno: si posponer falla, se registra y la venta igual responde', async () => {
  const { deps, reg } = armarLote(
    { a1: LOGIN_RECHAZADO },
    { posponerPorCredenciales: async () => { throw new Error('la base no contestó'); } },
  );
  assert.equal(await emitirUno(docLote('a1', A), deps), LOGIN_RECHAZADO);
  assert.equal(reg.errores.length, 1);
  assert.match(reg.errores[0], /no se pudo posponer/);
});

test('uno: si no se pudo guardar el resultado, el error sube (el punto de venta responde 500)', async () => {
  const { deps, reg } = armarLote({ a1: new Error('no se pudo registrar') });
  await assert.rejects(() => emitirUno(docLote('a1', A), deps), /no se pudo registrar/);
  assert.deepEqual(reg.pospuestos, []);
});

test('uno de punta a punta: el login rechazado de emitirDocumento pospone su empresa', async () => {
  const { deps } = armar({
    cred: credenciales({ idToken: null, idTokenVence: null, refreshToken: null }),
    respuestas: [res(401, { message: 'Incorrect username or password.' })],
  });
  const { deps: uno, reg } = armarLote({}, { emitir: (id) => emitirDocumento(id, deps) });
  const r = await emitirUno(docLote('a1', EMPRESA), uno);

  assert.equal(r.estado, 'por_enviar');
  assert.deepEqual(reg.pospuestos, [[EMPRESA, 'TesteCF']]);
});

test('un comprobante de compras (E41) se arma con lo suyo y sale por la misma cola', async () => {
  const compra = {
    tipo: 41,
    encf: 'E410000000001',
    fechaEmision: '2026-10-30',
    vencimientoSecuencia: '2028-12-31',
    emisor: datos().emisor,
    vendedor: { documento: '00100000017', nombre: 'Persona Inventada' },
    lineas: [{ nombre: 'Artículo usado', base: 100, itbis: 18 }],
    itbisGuardado: 18,
    totalGuardado: 118,
  };
  const { deps, f } = armar({ datos: compra, respuestas: [res(200, { ...RESPUESTA_ENVIO, ecf: 'E410000000001' })] });
  const r = await emitirDocumento(DOC_ID, deps);
  assert.equal(r.estado, 'recibido');
  const { ECF } = f.envios()[0].cuerpo;
  assert.equal(ECF.Encabezado.IdDoc.TipoeCF, 41);
  assert.equal(ECF.Encabezado.Comprador.RNCComprador, '00100000017');
  assert.equal(ECF.Encabezado.Totales.TotalITBISRetenido, 18);
});
