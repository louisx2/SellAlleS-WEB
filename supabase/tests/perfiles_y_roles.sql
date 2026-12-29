-- Pruebas de quién escribe profiles y roles (20261229140000). NO es una migración: se
-- corre contra producción dentro de una transacción que se revierte, después del SQL de
-- la migración si todavía no está aplicada:
--
--   begin; <migración> <este archivo> do $$ begin raise exception 'SUITE_OK %', (select count(*) from per_resultado); end $$;
--
-- P1–P13 lo que ya no se puede; S1–S9 lo que tiene que seguir igual. Cada caso se
-- revierte solo. Empresa demo (…00aa): sucursales Principal (…0b1) y Sucursal Prueba.

set local lock_timeout = '5s';

create temp table per_resultado (caso text, error text);

create function pg_temp.igual(p_real anyelement, p_esperado anyelement, p_que text) returns void
language plpgsql as $$
begin
  if p_real is distinct from p_esperado then
    raise exception '%: dio %, esperaba %', p_que, p_real, p_esperado;
  end if;
end $$;

-- Entra como una persona, con el rol de la API (así el RLS y los permisos sí cuentan).
create function pg_temp.entrar(p_user uuid) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', 'authenticated')::text, true);
  set local role authenticated;
end $$;

create function pg_temp.salir() returns void language plpgsql as $$
begin
  reset role;
  perform set_config('request.jwt.claims', '', true);
end $$;

-- Filas que tocó. Un UPDATE o DELETE que el RLS no deja pasar no da error: toca 0.
create function pg_temp.filas(p_sql text) returns int language plpgsql as $$
declare n int;
begin
  execute p_sql;
  get diagnostics n = row_count;
  return n;
end $$;

create function pg_temp.debe_fallar(p_sql text, p_like text) returns void
language plpgsql as $$
begin
  begin
    execute p_sql;
  exception when others then
    if sqlerrm not like p_like then
      raise exception 'falló con otro mensaje: % (esperaba %)', sqlerrm, p_like;
    end if;
    return;
  end;
  raise exception 'debió fallar: %', p_sql;
end $$;

-- El perfil como quedó en la tabla, visto sin RLS.
create function pg_temp.perfil(p_user uuid) returns text language sql security definer as $$
  select coalesce((select concat_ws(' ', name, role, case when is_active then 'activo' else 'inactivo' end,
                                    case when is_super_admin then 'SUPER' end)
                     from public.profiles where id = p_user), 'sin perfil')
$$;

create function pg_temp.caso(p_caso text, p_cuerpo text) returns void language plpgsql as $$
declare v_error text;
begin
  begin
    execute 'do ' || quote_literal(p_cuerpo);
    raise exception 'CASO_OK';
  exception when others then
    v_error := nullif(sqlerrm, 'CASO_OK');
  end;
  insert into per_resultado values (p_caso, v_error);
end $$;

-- Personas nuevas en la demo: f001 cajero, f002 compañera, f003 administradora; f004 es
-- una cuenta sin perfil (así quedan las de una empresa borrada).
update companies set max_users = null where id = '00000000-0000-0000-0000-0000000000aa';
insert into auth.users (id, aud, role, email, raw_user_meta_data) values
  ('00000000-0000-0000-0000-00000000f001', 'authenticated', 'authenticated', 'cajero@prueba.invalid', '{"name":"Cajero"}'),
  ('00000000-0000-0000-0000-00000000f002', 'authenticated', 'authenticated', 'companera@prueba.invalid', '{"name":"Compañera"}'),
  ('00000000-0000-0000-0000-00000000f003', 'authenticated', 'authenticated', 'admin@prueba.invalid', '{"name":"Administradora"}'),
  ('00000000-0000-0000-0000-00000000f004', 'authenticated', 'authenticated', 'huerfana@prueba.invalid', '{"name":"Huérfana"}');
update profiles set role = case when id = '00000000-0000-0000-0000-00000000f003' then 'admin'::user_role else 'cashier'::user_role end,
       company_id = '00000000-0000-0000-0000-0000000000aa', branch_id = '00000000-0000-0000-0000-0000000000b1'
 where id in ('00000000-0000-0000-0000-00000000f001', '00000000-0000-0000-0000-00000000f002', '00000000-0000-0000-0000-00000000f003');
delete from profiles where id = '00000000-0000-0000-0000-00000000f004';
insert into roles (id, company_id, name, permissions) values
  ('00000000-0000-0000-0000-00000000f0a1', '00000000-0000-0000-0000-0000000000aa', 'Rol prueba', '{"pos":["view"]}');

select pg_temp.caso('P1 el cajero no se hace super admin', $c$
begin
  perform pg_temp.entrar('00000000-0000-0000-0000-00000000f001');
  perform pg_temp.debe_fallar($q$update profiles set is_super_admin = true where id = '00000000-0000-0000-0000-00000000f001'$q$, '%No tienes permiso%');
  perform pg_temp.igual(is_super_admin(), false, 'super admin');
end $c$);

select pg_temp.caso('P2 ni borrando su perfil para crearlo de nuevo', $c$
begin
  perform pg_temp.entrar('00000000-0000-0000-0000-00000000f001');
  perform pg_temp.igual(pg_temp.filas($q$delete from profiles where id = '00000000-0000-0000-0000-00000000f001'$q$), 0, 'perfiles borrados');
end $c$);

-- Con company_id y role a elección, sync_profile_companies le daba además la membresía.
select pg_temp.caso('P3 una cuenta sin perfil no se crea uno de super admin', $c$
begin
  perform pg_temp.entrar('00000000-0000-0000-0000-00000000f004');
  perform pg_temp.debe_fallar($q$insert into profiles (id, name, is_super_admin) values ('00000000-0000-0000-0000-00000000f004', 'Yo', true)$q$, '%row-level security%');
end $c$);

select pg_temp.caso('P4 ni de administradora de una empresa ajena', $c$
begin
  perform pg_temp.entrar('00000000-0000-0000-0000-00000000f004');
  perform pg_temp.debe_fallar($q$insert into profiles (id, name, role, company_id) values ('00000000-0000-0000-0000-00000000f004', 'Yo', 'admin', '00000000-0000-0000-0000-0000000000aa')$q$, '%row-level security%');
end $c$);

select pg_temp.caso('P5 el cajero no edita a los demás', $c$
begin
  perform pg_temp.entrar('00000000-0000-0000-0000-00000000f001');
  perform pg_temp.filas($q$update profiles set name = 'Cambiada', is_active = false where id = '00000000-0000-0000-0000-00000000f002'$q$);
  perform pg_temp.igual(pg_temp.perfil('00000000-0000-0000-0000-00000000f002'), 'Compañera cashier activo', 'la compañera');
end $c$);

select pg_temp.caso('P6 ni los borra', $c$
begin
  perform pg_temp.entrar('00000000-0000-0000-0000-00000000f001');
  perform pg_temp.filas($q$delete from profiles where id = '00000000-0000-0000-0000-00000000f002'$q$);
  perform pg_temp.igual(pg_temp.perfil('00000000-0000-0000-0000-00000000f002'), 'Compañera cashier activo', 'la compañera');
end $c$);

-- resolve_active_role no mira el rol cuando la empresa queda vacía, y las funciones de
-- borde leen profiles.role.
select pg_temp.caso('P7 no se pone de administrador al salir de la empresa', $c$
begin
  perform pg_temp.entrar('00000000-0000-0000-0000-00000000f001');
  perform pg_temp.debe_fallar($q$update profiles set company_id = null, role = 'admin' where id = '00000000-0000-0000-0000-00000000f001'$q$, '%No tienes permiso%');
end $c$);

select pg_temp.caso('P8 ni se reactiva ni cambia el correo de su cuenta', $c$
declare v_set text;
begin
  update profiles set is_active = false where id = '00000000-0000-0000-0000-00000000f001';
  perform pg_temp.entrar('00000000-0000-0000-0000-00000000f001');
  foreach v_set in array array['is_active = true', $q$email = 'otra@prueba.invalid'$q$, 'email_confirmed_at = now()', 'email_bounced_at = now()'] loop
    perform pg_temp.debe_fallar(format($q$update profiles set %s where id = '00000000-0000-0000-0000-00000000f001'$q$, v_set), '%No tienes permiso%');
  end loop;
end $c$);

select pg_temp.caso('P9 el admin de la empresa no reparte super admin', $c$
declare v_quien uuid;
begin
  perform pg_temp.entrar('00000000-0000-0000-0000-00000000f003');
  perform pg_temp.igual(is_company_admin(), true, 'admin de la empresa');
  foreach v_quien in array array['00000000-0000-0000-0000-00000000f003', '00000000-0000-0000-0000-00000000f001']::uuid[] loop
    perform pg_temp.debe_fallar(format($q$update profiles set is_super_admin = true where id = %L$q$, v_quien), '%No tienes permiso%');
  end loop;
  perform pg_temp.debe_fallar($q$insert into profiles (id, name, company_id, is_super_admin) values ('00000000-0000-0000-0000-00000000f004', 'Otra', '00000000-0000-0000-0000-0000000000aa', true)$q$, '%row-level security%');
end $c$);

select pg_temp.caso('P10 el cajero no edita, crea ni borra roles', $c$
begin
  perform pg_temp.entrar('00000000-0000-0000-0000-00000000f001');
  perform pg_temp.igual(pg_temp.filas($q$update roles set permissions = '{"roles":["view","edit"]}' where id = 'd7bb7626-3aa0-4f4b-9b1b-eb61264a4b04'$q$), 0, 'su propio rol');
  perform pg_temp.igual(pg_temp.filas($q$delete from roles where id = '00000000-0000-0000-0000-00000000f0a1'$q$), 0, 'roles borrados');
  perform pg_temp.debe_fallar($q$insert into roles (company_id, name, permissions) values ('00000000-0000-0000-0000-0000000000aa', 'Gerente', '{}')$q$, '%row-level security%');
end $c$);

-- Quien administra es is_company_admin(): el rol «Administrador» de una sucursal no basta.
select pg_temp.caso('P11 el rol de sucursal no basta', $c$
begin
  update profile_branches set role_id = '594562c5-2d72-45f8-92f5-9da75f1f2738' where profile_id = '00000000-0000-0000-0000-00000000f001';
  perform pg_temp.entrar('00000000-0000-0000-0000-00000000f001');
  perform pg_temp.igual(pg_temp.filas($q$update roles set permissions = '{}' where id = '00000000-0000-0000-0000-00000000f0a1'$q$), 0, 'roles');
  perform pg_temp.igual(pg_temp.filas($q$update profiles set name = 'X' where id = '00000000-0000-0000-0000-00000000f002'$q$), 0, 'perfiles');
end $c$);

select pg_temp.caso('P12 el admin de otra empresa no toca esta', $c$
begin
  insert into auth.users (id, aud, role, email, raw_user_meta_data) values
    ('00000000-0000-0000-0000-00000000f005', 'authenticated', 'authenticated', 'ajeno@prueba.invalid', '{"name":"Ajeno","company_name":"Ajena prueba"}');
  perform pg_temp.entrar('00000000-0000-0000-0000-00000000f005');
  perform pg_temp.igual(is_company_admin(), true, 'admin de la suya');
  perform pg_temp.igual((select count(*)::int from roles where company_id = '00000000-0000-0000-0000-0000000000aa'), 0, 'roles ajenos que ve');
  perform pg_temp.igual(pg_temp.filas($q$update profiles set name = 'X' where company_id = '00000000-0000-0000-0000-0000000000aa'$q$), 0, 'perfiles');
  perform pg_temp.igual(pg_temp.filas($q$update roles set name = 'X' where company_id = '00000000-0000-0000-0000-0000000000aa'$q$), 0, 'roles');
  perform pg_temp.debe_fallar($q$insert into roles (company_id, name) values ('00000000-0000-0000-0000-0000000000aa', 'X')$q$, '%row-level security%');
end $c$);

select pg_temp.caso('P13 sin sesión, nada', $c$
declare v_tabla text;
begin
  foreach v_tabla in array array['public.profiles', 'public.roles'] loop
    perform pg_temp.igual(has_table_privilege('anon', v_tabla, 'select,insert,update,delete,truncate'), false, 'anon en ' || v_tabla);
    perform pg_temp.igual(has_table_privilege('authenticated', v_tabla, 'truncate'), false, 'truncate en ' || v_tabla);
  end loop;
end $c$);

-- Mi perfil, la vista del POS y el reporte consolidado escriben la fila propia.
select pg_temp.caso('S1 el cajero ve y edita lo suyo', $c$
begin
  perform pg_temp.entrar('00000000-0000-0000-0000-00000000f001');
  perform pg_temp.igual(pg_temp.filas($q$update profiles set name = 'Otro nombre', pos_inventory_view = 'list', consolidated_dashboard_config = '{"companyIds":[]}' where id = '00000000-0000-0000-0000-00000000f001'$q$), 1, 'su perfil');
  perform pg_temp.igual((select count(*)::int from profiles where id in ('00000000-0000-0000-0000-00000000f001', '00000000-0000-0000-0000-00000000f002')), 2, 'perfiles que ve');
  perform pg_temp.igual((select r.name from profile_branches pb join roles r on r.id = pb.role_id where pb.profile_id = '00000000-0000-0000-0000-00000000f001'), 'Cajero', 'su rol');
end $c$);

-- Los mismos pasos que updateUser en src/context/user-provider.tsx.
select pg_temp.caso('S2 el admin edita un usuario', $c$
declare v_rol text;
begin
  perform pg_temp.entrar('00000000-0000-0000-0000-00000000f003');
  foreach v_rol in array array['admin', 'cashier'] loop
    insert into profile_companies (profile_id, company_id, role) values ('00000000-0000-0000-0000-00000000f001', '00000000-0000-0000-0000-0000000000aa', v_rol::user_role)
      on conflict (profile_id, company_id) do update set role = excluded.role;
    perform pg_temp.igual(pg_temp.filas(format($q$update profiles set name = 'Editado', role = %L, branch_id = '169fe6bb-91fa-4633-8e43-5a45e410e2b0' where id = '00000000-0000-0000-0000-00000000f001'$q$, v_rol)), 1, v_rol);
    perform pg_temp.igual(pg_temp.perfil('00000000-0000-0000-0000-00000000f001'), 'Editado ' || v_rol || ' activo', 'el usuario');
  end loop;
  perform pg_temp.igual(pg_temp.filas($q$insert into profile_roles (profile_id, role_id) values ('00000000-0000-0000-0000-00000000f001', '00000000-0000-0000-0000-00000000f0a1')$q$), 1, 'rol adicional');
end $c$);

-- «create» de admin-user-actions, set-active de admin-users y resend-events.
select pg_temp.caso('S3 las funciones de borde, con la clave de servicio', $c$
begin
  insert into auth.users (id, aud, role, email, raw_user_meta_data) values
    ('00000000-0000-0000-0000-00000000f006', 'authenticated', 'authenticated', 'nueva@prueba.invalid', '{"name":"Nueva"}');
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
  set local role service_role;
  insert into profiles (id, email, name, role, company_id, branch_id, email_confirmed_at)
  values ('00000000-0000-0000-0000-00000000f006', 'nueva@prueba.invalid', 'Nueva', 'cashier', '00000000-0000-0000-0000-0000000000aa', '00000000-0000-0000-0000-0000000000b1', now())
  on conflict (id) do update set email = excluded.email, name = excluded.name, role = excluded.role, company_id = excluded.company_id, branch_id = excluded.branch_id, email_confirmed_at = excluded.email_confirmed_at;
  insert into roles (company_id, name, key, permissions, is_system) values ('00000000-0000-0000-0000-0000000000aa', 'Gerente', 'manager', '{}', false);
  update profiles set is_active = false, email_bounced_at = now() where id = '00000000-0000-0000-0000-00000000f006';
  perform pg_temp.igual(pg_temp.perfil('00000000-0000-0000-0000-00000000f006'), 'Nueva cashier inactivo', 'la nueva');
  perform pg_temp.igual(pg_temp.filas($q$delete from profiles where id = '00000000-0000-0000-0000-00000000f006'$q$), 1, 'borrarla');
end $c$);

select pg_temp.caso('S4 registrarse, confirmar el correo y trabajar', $c$
begin
  insert into auth.users (id, aud, role, email, raw_user_meta_data) values
    ('00000000-0000-0000-0000-00000000f007', 'authenticated', 'authenticated', 'duena@prueba.invalid', '{"name":"Dueña","company_name":"Nueva prueba"}');
  update auth.users set email_confirmed_at = now() where id = '00000000-0000-0000-0000-00000000f007';
  perform pg_temp.igual((select email_confirmed_at is not null from profiles where id = '00000000-0000-0000-0000-00000000f007'), true, 'correo confirmado');
  perform pg_temp.entrar('00000000-0000-0000-0000-00000000f007');
  perform pg_temp.igual(is_company_admin(), true, 'administra su empresa');
  perform pg_temp.igual((select count(*)::int from roles where key in ('admin', 'cashier')), 2, 'roles de sistema');
  perform pg_temp.igual(pg_temp.filas($q$insert into roles (name, permissions) values ('Vendedor', '{"pos":["view"]}')$q$), 1, 'crear un rol');
end $c$);

-- setImpersonatedCompany en src/context/auth-provider.tsx: entrar, salir a Mis Empresas y volver.
select pg_temp.caso('S5 cambiar de empresa', $c$
declare v_suya uuid;
begin
  insert into auth.users (id, aud, role, email, raw_user_meta_data) values
    ('00000000-0000-0000-0000-00000000f008', 'authenticated', 'authenticated', 'dos@prueba.invalid', '{"name":"Dos","company_name":"Suya prueba"}');
  select company_id into v_suya from profiles where id = '00000000-0000-0000-0000-00000000f008';
  insert into profile_companies (profile_id, company_id, role) values ('00000000-0000-0000-0000-00000000f008', '00000000-0000-0000-0000-0000000000aa', 'cashier');
  insert into profile_branches (profile_id, branch_id, company_id) values ('00000000-0000-0000-0000-00000000f008', '00000000-0000-0000-0000-0000000000b1', '00000000-0000-0000-0000-0000000000aa');
  perform pg_temp.entrar('00000000-0000-0000-0000-00000000f008');
  perform pg_temp.igual(pg_temp.filas($q$update profiles set company_id = '00000000-0000-0000-0000-0000000000aa', branch_id = null where id = '00000000-0000-0000-0000-00000000f008'$q$), 1, 'entrar');
  perform pg_temp.igual(pg_temp.filas($q$update profiles set branch_id = '00000000-0000-0000-0000-0000000000b1' where id = '00000000-0000-0000-0000-00000000f008'$q$), 1, 'su sucursal');
  perform pg_temp.igual(pg_temp.perfil('00000000-0000-0000-0000-00000000f008'), 'Dos cashier activo', 'en la demo');
  perform pg_temp.igual(pg_temp.filas($q$update roles set name = 'X' where id = '00000000-0000-0000-0000-00000000f0a1'$q$), 0, 'aquí no administra');
  perform pg_temp.igual(pg_temp.filas($q$update profiles set company_id = null, branch_id = null where id = '00000000-0000-0000-0000-00000000f008'$q$), 1, 'salir');
  perform pg_temp.igual(pg_temp.filas(format($q$update profiles set company_id = %L, branch_id = null where id = '00000000-0000-0000-0000-00000000f008'$q$, v_suya)), 1, 'volver');
  perform pg_temp.igual(pg_temp.perfil('00000000-0000-0000-0000-00000000f008'), 'Dos admin activo', 'en la suya');
end $c$);

-- Borrar un rol en uso lo suelta (on delete set null) de profile_branches y de profiles.
select pg_temp.caso('S6 la pantalla de Roles', $c$
begin
  perform pg_temp.entrar('00000000-0000-0000-0000-00000000f003');
  perform pg_temp.igual(pg_temp.filas($q$insert into roles (id, company_id, name, description, permissions) values ('00000000-0000-0000-0000-00000000f0a2', '00000000-0000-0000-0000-0000000000aa', 'Bodega', '', '{"products":["view"]}')$q$), 1, 'crear');
  perform pg_temp.igual(pg_temp.filas($q$update roles set name = 'Almacén', permissions = '{"products":["view","edit"]}' where id = '00000000-0000-0000-0000-00000000f0a2'$q$), 1, 'editar');
  perform pg_temp.igual(pg_temp.filas($q$update roles set permissions = permissions where id = 'd7bb7626-3aa0-4f4b-9b1b-eb61264a4b04'$q$), 1, 'editar el de sistema');
  perform pg_temp.salir();
  update profiles set role_id = '00000000-0000-0000-0000-00000000f0a2' where id = '00000000-0000-0000-0000-00000000f001';
  update profile_branches set role_id = '00000000-0000-0000-0000-00000000f0a2' where profile_id = '00000000-0000-0000-0000-00000000f001';
  perform pg_temp.entrar('00000000-0000-0000-0000-00000000f003');
  perform pg_temp.igual(pg_temp.filas($q$delete from roles where id = '00000000-0000-0000-0000-00000000f0a2'$q$), 1, 'borrar');
end $c$);

-- Alta desde Admin → Empresas: empresa, sucursal, cuenta por signUp y upsert del perfil.
select pg_temp.caso('S7 el super admin da de alta una empresa', $c$
begin
  perform pg_temp.entrar('92381752-13b2-4f43-8b09-612647754599');
  perform pg_temp.igual(is_super_admin(), true, 'super admin');
  insert into companies (id, name) values ('00000000-0000-0000-0000-00000000f0c1', 'Alta prueba');
  insert into branches (id, company_id, name, location) values ('00000000-0000-0000-0000-00000000f0b1', '00000000-0000-0000-0000-00000000f0c1', 'Principal', 'Principal');
  perform pg_temp.igual((select count(*)::int from roles where company_id = '00000000-0000-0000-0000-00000000f0c1' and is_system), 2, 'roles de sistema');
  perform pg_temp.salir();
  insert into auth.users (id, aud, role, email, raw_user_meta_data) values
    ('00000000-0000-0000-0000-00000000f009', 'authenticated', 'authenticated', 'alta@prueba.invalid', '{"name":"Alta"}');
  perform pg_temp.entrar('92381752-13b2-4f43-8b09-612647754599');
  insert into profiles (id, email, name, role, company_id, branch_id, email_confirmed_at)
  values ('00000000-0000-0000-0000-00000000f009', 'alta@prueba.invalid', 'Alta nueva', 'admin', '00000000-0000-0000-0000-00000000f0c1', '00000000-0000-0000-0000-00000000f0b1', now())
  on conflict (id) do update set id = excluded.id, email = excluded.email, name = excluded.name, role = excluded.role, company_id = excluded.company_id, branch_id = excluded.branch_id, email_confirmed_at = excluded.email_confirmed_at;
  perform pg_temp.igual(pg_temp.perfil('00000000-0000-0000-0000-00000000f009'), 'Alta nueva admin activo', 'su administradora');
end $c$);

select pg_temp.caso('S8 el super admin edita roles y usuarios sin entrar a la empresa', $c$
begin
  perform pg_temp.entrar('92381752-13b2-4f43-8b09-612647754599');
  perform pg_temp.igual(pg_temp.filas($q$update roles set name = 'Otro' where id = '00000000-0000-0000-0000-00000000f0a1'$q$), 1, 'editar el rol');
  perform pg_temp.igual(pg_temp.filas($q$delete from roles where id = '00000000-0000-0000-0000-00000000f0a1'$q$), 1, 'borrar el rol');
  perform pg_temp.igual(pg_temp.filas($q$update profiles set role = 'admin' where id = '00000000-0000-0000-0000-00000000f001'$q$), 1, 'cambiar el rol de alguien');
  perform pg_temp.igual(pg_temp.perfil('00000000-0000-0000-0000-00000000f001'), 'Cajero admin activo', 'quedó');
end $c$);

select pg_temp.caso('S9 el super admin dentro de la empresa', $c$
begin
  perform set_config('request.headers', '{"x-impersonate-company":"00000000-0000-0000-0000-0000000000aa"}', true);
  perform pg_temp.entrar('92381752-13b2-4f43-8b09-612647754599');
  perform pg_temp.igual(is_super_admin(), false, 'impersonando');
  perform pg_temp.igual(pg_temp.filas($q$insert into roles (company_id, name) values ('00000000-0000-0000-0000-0000000000aa', 'Soporte')$q$), 1, 'crear un rol');
  perform pg_temp.igual(pg_temp.filas($q$update roles set permissions = '{}' where id = '00000000-0000-0000-0000-00000000f0a1'$q$), 1, 'editar un rol');
  perform pg_temp.igual(pg_temp.filas($q$update profiles set name = 'Por soporte' where id = '00000000-0000-0000-0000-00000000f001'$q$), 1, 'editar un usuario');
end $c$);

do $$
declare f text;
begin
  select string_agg(caso || ': ' || error, E'\n' order by caso) into f from per_resultado where error is not null;
  if f is not null then raise exception E'FALLAN:\n%', f; end if;
  if (select count(*) from per_resultado) <> 22 then raise exception 'corrieron % casos de 22', (select count(*) from per_resultado); end if;
end $$;
