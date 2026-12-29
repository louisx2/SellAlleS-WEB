// Quién puede qué en admin-user-actions (_shared/usuarios/permisos.ts). La función
// escribe con la service role, que se salta el RLS: estas reglas son lo único que
// separa a un Gerente de la clave de un administrador.
import test from 'node:test';
import assert from 'node:assert/strict';

import { llamanteDesde, porQueNoCrear, porQueNoTocar } from '../../supabase/functions/_shared/usuarios/permisos.ts';

const A = 'empresa-a';
const B = 'empresa-b';

const perfil = (companyId, membresias = {}, extra = {}) => ({
  company_id: companyId,
  is_super_admin: false,
  profile_companies: Object.entries(membresias).map(([company_id, role]) => ({ company_id, role })),
  ...extra,
});
const conRol = (rol) => ({ profile_roles: [{ roles: { company_id: A, key: null, name: 'Vendedor', ...rol } }] });

const admin = llamanteDesde(perfil(A, { [A]: 'admin' }));
const gerente = llamanteDesde(perfil(A, { [A]: 'cashier' }, conRol({ name: 'Gerente' })));
const superAdmin = llamanteDesde(perfil(A, {}, { is_super_admin: true }));

const cajero = perfil(A, { [A]: 'cashier' });
const otroAdmin = perfil(A, { [A]: 'admin' });

test('quién puede llamar: administrador, Gerente o super admin', () => {
  assert.equal(admin.esAdmin, true);
  assert.equal(gerente.esAdmin, false);
  assert.equal(gerente.puedeEntrar, true);
  assert.equal(superAdmin.puedeEntrar, true);
  assert.equal(llamanteDesde(perfil(A, { [A]: 'cashier' })).puedeEntrar, false);
  assert.equal(llamanteDesde(perfil(A, { [A]: 'cashier' }, conRol({ key: 'manager', name: 'Encargada' }))).puedeEntrar, true);
});

// handle_new_user deja a toda cuenta nueva sin empresa con profiles.role = 'admin'.
test('sin empresa activa no se entra, aunque profiles.role diga admin', () => {
  assert.equal(llamanteDesde(perfil(null, {}, { role: 'admin' })).puedeEntrar, false);
  assert.equal(llamanteDesde(perfil(null, { [A]: 'admin' }, { role: 'admin' })).puedeEntrar, false);
});

test('el rol cuenta solo en la empresa activa', () => {
  assert.equal(llamanteDesde(perfil(B, { [A]: 'admin', [B]: 'cashier' })).puedeEntrar, false);
  assert.equal(llamanteDesde(perfil(B, { [A]: 'cashier', [B]: 'cashier' }, conRol({ name: 'Gerente' }))).puedeEntrar, false);
});

test('un Gerente no toca a un administrador; a un cajero sí', () => {
  assert.match(porQueNoTocar(gerente, otroAdmin), /administrador/);
  assert.equal(porQueNoTocar(gerente, cajero), null);
});

test('un administrador toca a cualquiera de su empresa', () => {
  assert.equal(porQueNoTocar(admin, otroAdmin), null);
  assert.equal(porQueNoTocar(admin, cajero), null);
});

test('nadie toca a quien está en otra empresa, no existe o no tiene empresa', () => {
  assert.match(porQueNoTocar(admin, perfil(B, { [B]: 'cashier' })), /otras empresas/);
  assert.match(porQueNoTocar(admin, null), /otras empresas/);
  assert.match(porQueNoTocar(admin, perfil(null, { [A]: 'cashier' })), /otras empresas/);
});

// La clave es una sola para todas sus empresas.
test('ni a quien administra otra empresa que el llamante no administra', () => {
  assert.match(porQueNoTocar(admin, perfil(A, { [A]: 'cashier', [B]: 'admin' })), /otra empresa/);
  const deLasDos = llamanteDesde(perfil(A, { [A]: 'admin', [B]: 'admin' }));
  assert.equal(porQueNoTocar(deLasDos, perfil(A, { [A]: 'cashier', [B]: 'admin' })), null);
});

test('a un super admin solo lo toca otro super admin', () => {
  const objetivo = perfil(A, { [A]: 'cashier' }, { is_super_admin: true });
  assert.match(porQueNoTocar(admin, objetivo), /plataforma/);
  assert.equal(porQueNoTocar(superAdmin, objetivo), null);
});

test('el super admin toca a cualquiera', () => {
  assert.equal(porQueNoTocar(superAdmin, perfil(B, { [B]: 'admin' })), null);
  assert.equal(porQueNoTocar(superAdmin, null), null);
});

test('un Gerente crea cajeros y Gerentes, no administradores', () => {
  assert.equal(porQueNoCrear(gerente, { companyId: A, role: 'cashier', roles: [] }), null);
  assert.equal(porQueNoCrear(gerente, { companyId: A, role: 'manager', roles: [] }), null);
  assert.match(porQueNoCrear(gerente, { companyId: A, role: 'admin', roles: [] }), /Administrador/);
  assert.equal(porQueNoCrear(admin, { companyId: A, role: 'admin', roles: [] }), null);
});

test('ni da el rol Administrador en una sucursal', () => {
  const roles = [{ key: 'cashier' }, { key: 'admin' }];
  assert.match(porQueNoCrear(gerente, { companyId: A, role: 'cashier', roles }), /Administrador/);
  assert.equal(porQueNoCrear(admin, { companyId: A, role: 'cashier', roles }), null);
});

test('nadie crea en otra empresa, salvo el super admin', () => {
  assert.match(porQueNoCrear(admin, { companyId: B, role: 'cashier', roles: [] }), /otra empresa/);
  assert.equal(porQueNoCrear(superAdmin, { companyId: B, role: 'admin', roles: [] }), null);
});
