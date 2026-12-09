// Pruebas de lo que hace `ecf-anular` una vez que la base dijo que se puede:
// pedir al proveedor la anulación del número de la nota, revisar antes su
// historial si un pedido anterior quedó sin resultado, y guardar lo que contestó
// la DGII. Nunca se llama al proveedor ni a la base: un `fetch` y un cliente de
// Supabase falsos guardan lo que reciben. La autorización y la RPC que prepara el
// pedido viven en ecf-anular/index.ts y en la base (probada aparte por SQL).
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  anularNumeroNota,
  mensajeParaCliente,
  motivoNoEnviada,
  sinProveedor,
} from '../../supabase/functions/_shared/ecf/anular.ts';
import { MsellerError } from '../../supabase/functions/_shared/ecf/mseller.ts';

const AHORA = new Date('2026-12-09T16:00:00.000Z');
const EMPRESA = '00000000-0000-0000-0000-0000000000aa';
const DOC = '241b5e26-183c-4dab-bb28-97b27d9a9ca0';
const ENCF = 'E340000000013';
const BASE = 'https://ecf.api.mseller.app/TesteCF';

const b64url = (obj) => Buffer.from(JSON.stringify(obj)).toString('base64url');
const jwt = (payload) => `${b64url({ alg: 'RS256' })}.${b64url(payload)}.firma`;
const SUB = '3f2a9c1e-8b7d-4e5f-a6b1-0c9d8e7f6a5b';
const ID_TOKEN = jwt({ sub: SUB });
const PASSWORD = 'clave-super-secreta';
const API_KEY = 'api-key-secreta-123';
const REFRESH = 'refresh-secreto-456';

// Sesión guardada que todavía sirve: no hace falta iniciar sesión.
const CREDENCIALES = {
  email: 'ecf@demo.com',
  password: PASSWORD,
  api_key: API_KEY,
  refresh_token: REFRESH,
  sub: SUB,
  id_token: ID_TOKEN,
  id_token_vence: '2026-12-09T16:50:00.000Z',
};

const pedido = (over = {}) => ({
  documento_id: DOC,
  company_id: EMPRESA,
  ambiente: 'TesteCF',
  encf: ENCF,
  tipo_ecf: 34,
  creado_at: '2026-12-08T19:34:32Z',
  pedida_antes: null,
  anulacion_id: null,
  ...over,
});

const res = (status, cuerpo) =>
  new Response(typeof cuerpo === 'string' ? cuerpo : JSON.stringify(cuerpo), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });

const aceptada = (over = {}) => ({
  voidId: 'void-1',
  status: 'Aceptado',
  ranges: [{ tipoeCF: '34', secuenciaDesde: ENCF, secuenciaHasta: ENCF, cantidad: 1 }],
  dgiiResponse: { codigo: '1', nombre: 'Aceptado', mensajes: [] },
  ...over,
});

function fetchFalso(...respuestas) {
  const llamadas = [];
  const f = async (url, init = {}) => {
    llamadas.push({ url: String(url), metodo: init.method, cuerpo: init.body ? JSON.parse(init.body) : undefined });
    const r = respuestas.shift();
    if (r === undefined) throw new Error('fetch falso sin respuesta preparada');
    if (r instanceof Error) throw r;
    return r;
  };
  f.llamadas = llamadas;
  return f;
}

// La base falsa: devuelve las credenciales, guarda cada RPC y contesta el estado
// final como lo haría ecf_registrar_anulacion_nota.
function dbFalso({ credenciales = CREDENCIALES, errorRegistrar = null } = {}) {
  const rpc = [];
  return {
    rpc,
    client: {
      rpc: async (fn, args) => {
        rpc.push({ fn, args });
        if (fn === 'ecf_leer_credenciales') {
          return credenciales ? { data: credenciales, error: null } : { data: null, error: null };
        }
        if (fn === 'ecf_registrar_anulacion_nota') {
          if (errorRegistrar) return { data: null, error: { message: errorRegistrar } };
          return { data: args.p_resultado === 'aceptada' ? 'anulado' : 'error_datos', error: null };
        }
        return { data: null, error: null };
      },
    },
  };
}

function deps(f) {
  const registro = [];
  return { registro, d: { fetch: f, ahora: () => AHORA, registrar: (t) => registro.push(t) } };
}

const registrado = (db) => db.rpc.find((r) => r.fn === 'ecf_registrar_anulacion_nota')?.args;
const uso = (db) => db.rpc.find((r) => r.fn === 'ecf_sumar_uso')?.args;
const sinSecretos = (t) => [PASSWORD, API_KEY, REFRESH, ID_TOKEN].every((s) => !String(t).includes(s));

test('la DGII anula el número: queda anulado y se cuenta una llamada', async () => {
  const db = dbFalso();
  const f = fetchFalso(res(200, aceptada()));
  const { d } = deps(f);
  const r = await anularNumeroNota(db.client, pedido(), d);
  assert.deepEqual(r, {
    ok: true,
    resultado: 'aceptada',
    estado: 'anulado',
    encf: ENCF,
    mensaje: `La DGII anuló el número ${ENCF}. La nota de crédito queda cerrada.`,
  });
  assert.equal(f.llamadas.length, 1);
  assert.equal(f.llamadas[0].url, `${BASE}/customer/void-ncf`);
  assert.deepEqual(registrado(db), { p_documento: DOC, p_resultado: 'aceptada', p_anulacion_id: 'void-1', p_mensaje: null });
  assert.deepEqual(uso(db), { p_company: EMPRESA, p_requests: 1, p_comprobantes: 0 });
});

test('la DGII no la acepta: rechazada, con su mensaje, sin el nombre del proveedor', async () => {
  const db = dbFalso();
  const f = fetchFalso(res(422, aceptada({
    voidId: 'void-2', status: 'Rechazado',
    dgiiResponse: { mensajes: [`La secuencia ${ENCF} ya fue utilizada`] },
  })));
  const r = await anularNumeroNota(db.client, pedido(), deps(f).d);
  assert.equal(r.ok, false);
  assert.equal(r.resultado, 'rechazada');
  assert.equal(r.mensaje, `La DGII no aceptó anular el número ${ENCF}: La secuencia ${ENCF} ya fue utilizada`);
  assert.equal(registrado(db).p_resultado, 'rechazada');
  assert.equal(registrado(db).p_anulacion_id, 'void-2');
});

test('sin respuesta: incierta, la base guarda la marca y no se repite a ciegas', async () => {
  const db = dbFalso();
  const f = fetchFalso(new TypeError('fetch failed'));
  const { d, registro } = deps(f);
  const r = await anularNumeroNota(db.client, pedido(), d);
  assert.equal(r.resultado, 'incierta');
  assert.match(r.mensaje, /No se pudo confirmar si la DGII anuló el número E340000000013/);
  assert.equal(registrado(db).p_resultado, 'incierta');
  assert.equal(registrado(db).p_anulacion_id, null);
  assert.equal(f.llamadas.length, 1);
  assert.equal(registro.length, 1);
  assert.ok(registro.every(sinSecretos));
});

test('un 5xx del proveedor también es incierta (pudo llegar a la DGII)', async () => {
  const db = dbFalso();
  const r = await anularNumeroNota(db.client, pedido(), deps(fetchFalso(res(502, { code: 'DGII_VOID_ERROR' }))).d);
  assert.equal(r.resultado, 'incierta');
});

test('400 del proveedor: no_enviada con su motivo, y la base borra la marca', async () => {
  const db = dbFalso();
  const f = fetchFalso(res(400, { message: 'La secuencia no pertenece a un rango autorizado', code: 'INVALID_SEQUENCE' }));
  const r = await anularNumeroNota(db.client, pedido(), deps(f).d);
  assert.equal(r.resultado, 'no_enviada');
  assert.equal(r.mensaje, `No se pudo pedir la anulación del número ${ENCF}: La secuencia no pertenece a un rango autorizado`);
  assert.equal(registrado(db).p_resultado, 'no_enviada');
});

test('sin credenciales: no_enviada sin llamar al proveedor ni contar uso', async () => {
  const db = dbFalso({ credenciales: null });
  const f = fetchFalso();
  const r = await anularNumeroNota(db.client, pedido(), deps(f).d);
  assert.equal(r.resultado, 'no_enviada');
  assert.equal(f.llamadas.length, 0);
  assert.equal(uso(db), undefined);
});

test('pedido anterior sin resultado: primero el historial; si ya está aceptada, no se pide otra vez', async () => {
  const db = dbFalso();
  const f = fetchFalso(res(200, { items: [aceptada({ voidId: 'void-viejo' })] }));
  const r = await anularNumeroNota(db.client, pedido({ pedida_antes: '2026-12-09T15:00:00Z' }), deps(f).d);
  assert.equal(r.resultado, 'aceptada');
  assert.equal(f.llamadas.length, 1);
  assert.equal(f.llamadas[0].metodo, 'GET');
  // Desde 10 minutos antes del pedido anterior.
  assert.equal(f.llamadas[0].url, `${BASE}/customer/void-ncf?fromDate=${Date.parse('2026-12-09T14:50:00Z')}&limit=100`);
  assert.equal(registrado(db).p_anulacion_id, 'void-viejo');
  assert.equal(uso(db).p_requests, 1);
});

test('pedido anterior sin resultado y con su voidId: se busca por él', async () => {
  const db = dbFalso();
  const f = fetchFalso(res(200, aceptada({ voidId: 'void-5' })));
  await anularNumeroNota(db.client, pedido({ pedida_antes: '2026-12-09T15:00:00Z', anulacion_id: 'void-5' }), deps(f).d);
  assert.equal(f.llamadas[0].url, `${BASE}/customer/void-ncf?voidId=void-5`);
});

test('el voidId de un pedido ya rechazado no se usa: sin pedido pendiente se pide directo', async () => {
  const db = dbFalso();
  const f = fetchFalso(res(200, aceptada({ voidId: 'void-nuevo' })));
  await anularNumeroNota(db.client, pedido({ anulacion_id: 'void-rechazado' }), deps(f).d);
  assert.equal(f.llamadas.length, 1);
  assert.equal(f.llamadas[0].metodo, 'POST');
  assert.equal(registrado(db).p_anulacion_id, 'void-nuevo');
});

test('pedido anterior que no aparece en el historial (o quedó en Error): se pide otra vez', async () => {
  for (const items of [[], [aceptada({ status: 'Error', voidId: 'void-err' })]]) {
    const db = dbFalso();
    const f = fetchFalso(res(200, { items }), res(200, aceptada({ voidId: 'void-3' })));
    const r = await anularNumeroNota(db.client, pedido({ pedida_antes: '2026-12-09T15:00:00Z' }), deps(f).d);
    assert.equal(r.resultado, 'aceptada');
    assert.deepEqual(f.llamadas.map((l) => l.metodo), ['GET', 'POST']);
    assert.equal(uso(db).p_requests, 2);
  }
});

test('si no se puede revisar el historial, no se pide otra vez: sigue incierta', async () => {
  const db = dbFalso();
  const f = fetchFalso(new TypeError('fetch failed'));
  const r = await anularNumeroNota(db.client, pedido({ pedida_antes: '2026-12-09T15:00:00Z', anulacion_id: 'void-5' }), deps(f).d);
  assert.equal(r.resultado, 'incierta');
  assert.equal(f.llamadas.length, 1);
  // La base conserva el id del pedido pendiente.
  assert.equal(registrado(db).p_resultado, 'incierta');
  assert.equal(registrado(db).p_anulacion_id, 'void-5');
});

test('con un pedido pendiente, un fallo de credenciales no borra la marca en la base', async () => {
  const db = dbFalso({ credenciales: null });
  const r = await anularNumeroNota(db.client, pedido({ pedida_antes: '2026-12-09T15:00:00Z' }), deps(fetchFalso()).d);
  assert.equal(r.resultado, 'no_enviada');
  assert.equal(registrado(db).p_resultado, 'incierta');
});

test('si la base no guarda el resultado, lanza (la marca se queda para el próximo intento)', async () => {
  const db = dbFalso({ errorRegistrar: 'conexión cerrada' });
  await assert.rejects(
    anularNumeroNota(db.client, pedido(), deps(fetchFalso(res(200, aceptada()))).d),
    /No se pudo guardar el resultado de la anulación/,
  );
});

test('ningún mensaje lleva secretos ni el nombre del proveedor', async () => {
  const db = dbFalso();
  const f = fetchFalso(res(400, `MSeller: token ${ID_TOKEN} inválido`));
  const r = await anularNumeroNota(db.client, pedido(), deps(f).d);
  assert.ok(sinSecretos(r.mensaje), r.mensaje);
  assert.ok(sinSecretos(registrado(db).p_mensaje));
  assert.doesNotMatch(r.mensaje, /mseller/i);
});

test('motivoNoEnviada y mensajeParaCliente: textos para el cliente', () => {
  assert.match(motivoNoEnviada(new MsellerError('auth', 'x', 401)), /no aceptó la sesión/);
  assert.match(motivoNoEnviada(new MsellerError('cupo', 'x', 429)), /cupo/);
  assert.match(motivoNoEnviada(new MsellerError('red', 'x')), /no respondió/);
  assert.equal(motivoNoEnviada(new MsellerError('datos', '{"message":"Rango inválido","code":"X"}', 400)), 'Rango inválido');
  assert.equal(motivoNoEnviada(new MsellerError('datos', 'MSeller rechazó los datos (412)', 412)), 'El proveedor de firmas rechazó los datos (412)');
  assert.equal(sinProveedor('Error de MSeller'), 'Error del proveedor de firmas');
  assert.equal(mensajeParaCliente('rechazada', ENCF, ''), `La DGII no aceptó anular el número ${ENCF}.`);
  assert.equal(mensajeParaCliente('no_enviada', ENCF, 'x'), `No se pudo pedir la anulación del número ${ENCF}: x`);
});
