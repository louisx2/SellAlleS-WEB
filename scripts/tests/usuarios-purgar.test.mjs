// purge_users de admin-user-actions (_shared/usuarios/purgar.ts): borra de auth.users las
// cuentas que dejó una empresa eliminada. Es irreversible: lo que no se pueda comprobar no
// se borra.
import test from 'node:test';
import assert from 'node:assert/strict';

import { llamanteDesde } from '../../supabase/functions/_shared/usuarios/permisos.ts';
import { idsDeCuentas, porQueNoPurgar, purgarCuentas } from '../../supabase/functions/_shared/usuarios/purgar.ts';
import { avisoDePurga } from '../../src/lib/purga-cuentas.ts';

const SOLA = '00000000-0000-0000-0000-00000000b001';
const CON_PERFIL = '00000000-0000-0000-0000-00000000b002';
const OTRA = '00000000-0000-0000-0000-00000000b003';
const A = 'empresa-a';

// Las cuentas de acceso y los perfiles, como dos tablas en memoria.
const base = ({ cuentas = [SOLA, CON_PERFIL, OTRA], perfiles = [CON_PERFIL], ...cambios } = {}) => {
  const quedan = new Set(cuentas);
  return {
    quedan,
    tienePerfil: async (id) => perfiles.includes(id),
    borrar: async (id) => { quedan.delete(id); },
    ...cambios,
  };
};

test('solo un super admin purga cuentas', () => {
  const perfil = { company_id: A, is_super_admin: false, profile_companies: [{ company_id: A, role: 'admin' }] };
  assert.match(porQueNoPurgar(llamanteDesde(perfil)), /super administrador/);
  assert.equal(porQueNoPurgar(llamanteDesde({ ...perfil, is_super_admin: true })), null);
});

test('la lista tiene que ser de ids de cuenta', () => {
  assert.deepEqual(idsDeCuentas([SOLA, OTRA, SOLA]), [SOLA, OTRA]);
  for (const mala of [undefined, null, SOLA, {}, [], [SOLA, null], ['no-es-un-id'], [`${SOLA}/factors`]]) {
    assert.equal(idsDeCuentas(mala), null, JSON.stringify(mala));
  }
});

test('borra las cuentas sin perfil y conserva las que tienen', async () => {
  const bd = base();
  const r = await purgarCuentas([SOLA, CON_PERFIL, OTRA], bd);
  assert.deepEqual(r, { borradas: [SOLA, OTRA], conservadas: [CON_PERFIL], fallidas: [] });
  assert.deepEqual([...bd.quedan], [CON_PERFIL]);
});

test('si no puede comprobar el perfil, no borra esa cuenta', async () => {
  const bd = base({
    tienePerfil: async (id) => { if (id === SOLA) throw new Error('sin conexión'); return false; },
  });
  const r = await purgarCuentas([SOLA, OTRA], bd);
  assert.deepEqual(r, { borradas: [OTRA], conservadas: [], fallidas: [{ id: SOLA, error: 'sin conexión' }] });
  assert.equal(bd.quedan.has(SOLA), true);
});

test('una que falla no detiene a las demás', async () => {
  const bd = base();
  const borrar = bd.borrar;
  bd.borrar = async (id) => { if (id === SOLA) throw new Error('Database error deleting user'); await borrar(id); };
  const r = await purgarCuentas([SOLA, OTRA], bd);
  assert.deepEqual(r.borradas, [OTRA]);
  assert.deepEqual(r.fallidas, [{ id: SOLA, error: 'Database error deleting user' }]);
});

// Lo que la pantalla le dice al super admin.
test('sin aviso cuando se borraron todas', async () => {
  assert.equal(await avisoDePurga(2, { borradas: [SOLA, OTRA], conservadas: [], fallidas: [] }, null), null);
});

test('avisa cuántas quedaron y por qué', async () => {
  const aviso = await avisoDePurga(2, { borradas: [OTRA], conservadas: [], fallidas: [{ id: SOLA, error: 'sin conexión' }] }, null);
  assert.match(aviso, /1 de 2/);
  assert.match(aviso, /sin conexión/);
});

// Con un status de error, supabase-js deja el cuerpo en error.context y no en data.
test('avisa con el motivo de la función cuando responde con error', async () => {
  const context = new Response(JSON.stringify({ error: 'Acción no reconocida.' }), { status: 400 });
  const aviso = await avisoDePurga(3, null, Object.assign(new Error('non-2xx status code'), { context }));
  assert.match(aviso, /3 de 3/);
  assert.match(aviso, /Acción no reconocida/);
});

test('avisa también sin respuesta o con una que no entiende', async () => {
  assert.match(await avisoDePurga(1, null, new Error('Failed to send a request')), /1 de 1.*Failed to send a request/);
  assert.match(await avisoDePurga(1, { message: 'ok' }, null), /1 de 1/);
  const context = new Response('<html>', { status: 502 });
  assert.match(await avisoDePurga(1, null, Object.assign(new Error('non-2xx'), { context })), /1 de 1.*non-2xx/);
});
