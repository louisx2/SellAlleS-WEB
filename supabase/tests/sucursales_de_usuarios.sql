-- Pruebas de quién asigna sucursales y roles (20261229130000, y S4 también con
-- 20261229140000). NO es una migración: se
-- corre contra producción dentro de una transacción que se revierte, después del SQL de
-- la migración si todavía no está aplicada:
--
--   begin; <migración> <este archivo> do $$ begin raise exception 'SUITE_OK %', (select count(*) from suc_resultado); end $$;
--
-- S1–S7 lo que ya no se puede; S8–S14 lo que tiene que seguir igual. Cada caso se
-- revierte solo. Empresa demo (…00aa): sucursales Principal (…0b1) y Sucursal Prueba.

set local lock_timeout = '5s';

create temp table suc_resultado (caso text, error text);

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

-- Lo que hay en la tabla: «sucursal=rol», visto sin RLS.
create function pg_temp.tiene(p_user uuid) returns text language sql security definer as $$
  select coalesce(string_agg(b.name || '=' || r.name, ', ' order by b.name), 'nada')
    from public.profile_branches pb
    join public.branches b on b.id = pb.branch_id
    left join public.roles r on r.id = pb.role_id
   where pb.profile_id = p_user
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
  insert into suc_resultado values (p_caso, v_error);
end $$;

-- Personas: cajero y compañera nuevos en Principal; admin de la demo que no es super admin.
update companies set max_users = null where id = '00000000-0000-0000-0000-0000000000aa';
insert into auth.users (id, aud, role, email, raw_user_meta_data) values
  ('00000000-0000-0000-0000-00000000e001', 'authenticated', 'authenticated', 'cajero@prueba.invalid', '{"name":"Cajero prueba"}'),
  ('00000000-0000-0000-0000-00000000e002', 'authenticated', 'authenticated', 'companera@prueba.invalid', '{"name":"Compañera prueba"}');
update profiles set role = 'cashier', company_id = '00000000-0000-0000-0000-0000000000aa', branch_id = '00000000-0000-0000-0000-0000000000b1'
 where id in ('00000000-0000-0000-0000-00000000e001', '00000000-0000-0000-0000-00000000e002');
insert into profile_companies (profile_id, company_id, role)
values ('cc56c633-4b6c-4a8e-a7e8-6ee3a1934566', '00000000-0000-0000-0000-0000000000aa', 'admin')
on conflict (profile_id, company_id) do update set role = 'admin';
update profiles set company_id = '00000000-0000-0000-0000-0000000000aa' where id = 'cc56c633-4b6c-4a8e-a7e8-6ee3a1934566';
insert into roles (id, company_id, name, key, permissions, is_system) values
  ('00000000-0000-0000-0000-00000000e0a1', '00000000-0000-0000-0000-0000000000aa', 'Encargado prueba', null,
   '{"users":["view","create","edit","delete"],"roles":["view","create","edit","delete"]}', false);

select pg_temp.caso('S1 el cajero no se cambia el rol', $c$
begin
  perform pg_temp.entrar('00000000-0000-0000-0000-00000000e001');
  perform pg_temp.filas($q$update profile_branches set role_id = '594562c5-2d72-45f8-92f5-9da75f1f2738' where profile_id = '00000000-0000-0000-0000-00000000e001'$q$);
  perform pg_temp.igual(pg_temp.tiene('00000000-0000-0000-0000-00000000e001'), 'Principal=Cajero', 'el cajero');
end $c$);

select pg_temp.caso('S2 el cajero no se asigna otra sucursal', $c$
begin
  perform pg_temp.entrar('00000000-0000-0000-0000-00000000e001');
  perform pg_temp.debe_fallar($q$insert into profile_branches (profile_id, branch_id, company_id, role_id) values ('00000000-0000-0000-0000-00000000e001', '169fe6bb-91fa-4633-8e43-5a45e410e2b0', '00000000-0000-0000-0000-0000000000aa', '594562c5-2d72-45f8-92f5-9da75f1f2738')$q$, '%row-level security%');
end $c$);

select pg_temp.caso('S3 ni cambiando su sucursal por defecto', $c$
begin
  perform pg_temp.entrar('00000000-0000-0000-0000-00000000e001');
  perform pg_temp.debe_fallar($q$update profiles set branch_id = '169fe6bb-91fa-4633-8e43-5a45e410e2b0' where id = '00000000-0000-0000-0000-00000000e001'$q$, '%Solo un administrador%');
end $c$);

select pg_temp.caso('S4 ni toca a los demás', $c$
begin
  perform pg_temp.entrar('00000000-0000-0000-0000-00000000e001');
  perform pg_temp.filas($q$delete from profile_branches where profile_id = '00000000-0000-0000-0000-00000000e002'$q$);
  perform pg_temp.igual(pg_temp.tiene('00000000-0000-0000-0000-00000000e002'), 'Principal=Cajero', 'la compañera');
  -- Su perfil ya ni se lo deja tocar el RLS (20261229140000): 0 filas, sin error.
  perform pg_temp.igual(pg_temp.filas($q$update profiles set branch_id = '169fe6bb-91fa-4633-8e43-5a45e410e2b0' where id = '00000000-0000-0000-0000-00000000e002'$q$), 0, 'su perfil');
  perform pg_temp.igual(pg_temp.tiene('00000000-0000-0000-0000-00000000e002'), 'Principal=Cajero', 'la compañera, al final');
end $c$);

-- «Administrador» de una sucursal y un rol a medida con «Usuarios» operan, no administran
-- la empresa: el resto del alta (profile_companies, profile_roles) ya se los negaba.
select pg_temp.caso('S5 el rol de sucursal no basta', $c$
declare v_rol uuid;
begin
  foreach v_rol in array array['594562c5-2d72-45f8-92f5-9da75f1f2738', '00000000-0000-0000-0000-00000000e0a1']::uuid[] loop
    perform pg_temp.salir();
    update profile_branches set role_id = v_rol where profile_id = '00000000-0000-0000-0000-00000000e001';
    perform pg_temp.entrar('00000000-0000-0000-0000-00000000e001');
    perform pg_temp.igual(pg_temp.filas($q$update profile_branches set role_id = 'd7bb7626-3aa0-4f4b-9b1b-eb61264a4b04' where profile_id = '00000000-0000-0000-0000-00000000e002'$q$), 0, 'filas de la compañera');
    perform pg_temp.debe_fallar($q$insert into profile_branches (profile_id, branch_id, company_id) values ('00000000-0000-0000-0000-00000000e001', '169fe6bb-91fa-4633-8e43-5a45e410e2b0', '00000000-0000-0000-0000-0000000000aa')$q$, '%row-level security%');
    perform pg_temp.debe_fallar($q$insert into profile_companies (profile_id, company_id, role) values ('00000000-0000-0000-0000-00000000e002', '00000000-0000-0000-0000-0000000000aa', 'cashier') on conflict (profile_id, company_id) do update set role = excluded.role$q$, '%row-level security%');
  end loop;
end $c$);

select pg_temp.caso('S6 el admin de otra empresa no toca esta', $c$
begin
  insert into auth.users (id, aud, role, email, raw_user_meta_data) values
    ('00000000-0000-0000-0000-00000000e003', 'authenticated', 'authenticated', 'ajeno@prueba.invalid', '{"name":"Ajeno","company_name":"Ajena prueba"}');
  perform pg_temp.entrar('00000000-0000-0000-0000-00000000e003');
  perform pg_temp.igual(is_company_admin(), true, 'admin de la suya');
  perform pg_temp.igual((select count(*)::int from profile_branches where company_id = '00000000-0000-0000-0000-0000000000aa'), 0, 'filas ajenas que ve');
  -- company_id falso: el disparador lo corrige con el de la sucursal y el RLS lo ve ya corregido.
  perform pg_temp.debe_fallar(format($q$insert into profile_branches (profile_id, branch_id, company_id) values ('00000000-0000-0000-0000-00000000e003', '00000000-0000-0000-0000-0000000000b1', %L)$q$, current_company_id()), '%row-level security%');
  perform pg_temp.debe_fallar($q$update profiles set branch_id = '00000000-0000-0000-0000-0000000000b1' where id = '00000000-0000-0000-0000-00000000e003'$q$, '%Solo un administrador%');
end $c$);

select pg_temp.caso('S7 sin sesión, nada', $c$
begin
  perform pg_temp.igual(has_table_privilege('anon', 'public.profile_branches', 'select,insert,update,delete,truncate'), false, 'permisos de anon');
  perform pg_temp.igual(has_table_privilege('authenticated', 'public.profile_branches', 'truncate'), false, 'truncate de authenticated');
end $c$);

select pg_temp.caso('S8 el cajero sigue viendo y usando lo suyo', $c$
begin
  insert into profile_branches (profile_id, branch_id, company_id) values ('00000000-0000-0000-0000-00000000e001', '169fe6bb-91fa-4633-8e43-5a45e410e2b0', '00000000-0000-0000-0000-0000000000aa');
  perform pg_temp.entrar('00000000-0000-0000-0000-00000000e001');
  perform pg_temp.igual((select count(*)::int from profile_branches where profile_id = '00000000-0000-0000-0000-00000000e001'), 2, 'sus sucursales');
  perform pg_temp.igual((select count(*)::int from profile_branches where profile_id = '00000000-0000-0000-0000-00000000e002'), 1, 'las de su compañera');
  perform pg_temp.igual(pg_temp.filas($q$update profiles set branch_id = '169fe6bb-91fa-4633-8e43-5a45e410e2b0' where id = '00000000-0000-0000-0000-00000000e001'$q$), 1, 'cambiar a una que ya tiene');
  perform pg_temp.igual(pg_temp.filas($q$update profiles set branch_id = null where id = '00000000-0000-0000-0000-00000000e001'$q$), 1, 'quitar la de por defecto');
  perform pg_temp.igual(pg_temp.filas($q$update profiles set pos_inventory_view = 'grid', name = 'Otro nombre' where id = '00000000-0000-0000-0000-00000000e001'$q$), 1, 'su perfil');
end $c$);

-- Los mismos pasos que updateUser en src/context/user-provider.tsx.
select pg_temp.caso('S9 el admin edita un usuario', $c$
begin
  perform pg_temp.entrar('cc56c633-4b6c-4a8e-a7e8-6ee3a1934566');
  perform pg_temp.igual(is_super_admin(), false, 'no es super admin');
  insert into profile_companies (profile_id, company_id, role) values ('00000000-0000-0000-0000-00000000e001', '00000000-0000-0000-0000-0000000000aa', 'cashier')
    on conflict (profile_id, company_id) do update set role = excluded.role;
  update profiles set name = 'Editado', role = 'cashier', branch_id = '169fe6bb-91fa-4633-8e43-5a45e410e2b0' where id = '00000000-0000-0000-0000-00000000e001';
  perform pg_temp.igual(pg_temp.tiene('00000000-0000-0000-0000-00000000e001'), 'Principal=Cajero, Sucursal Prueba=Cajero', 'la de por defecto se asigna');
  perform pg_temp.igual(pg_temp.filas($q$delete from profile_branches where profile_id = '00000000-0000-0000-0000-00000000e001' and branch_id = '00000000-0000-0000-0000-0000000000b1'$q$), 1, 'quitar');
  perform pg_temp.igual(pg_temp.filas($q$update profile_branches set role_id = '594562c5-2d72-45f8-92f5-9da75f1f2738' where profile_id = '00000000-0000-0000-0000-00000000e001'$q$), 1, 'cambiar el rol');
  perform pg_temp.igual(pg_temp.filas($q$insert into profile_branches (profile_id, branch_id, company_id, role_id) values ('00000000-0000-0000-0000-00000000e001', '1e02a297-be53-44cb-98b3-8c51b804246b', '00000000-0000-0000-0000-0000000000aa', null)$q$), 1, 'agregar');
  perform pg_temp.igual(pg_temp.tiene('00000000-0000-0000-0000-00000000e001'), 'Hotel Prueba=Cajero, Sucursal Prueba=Administrador', 'al final');
end $c$);

-- Los mismos pasos que «create» en admin-user-actions, con la clave de servicio.
select pg_temp.caso('S10 crear un usuario (función de borde)', $c$
begin
  insert into auth.users (id, aud, role, email, raw_user_meta_data) values
    ('00000000-0000-0000-0000-00000000e004', 'authenticated', 'authenticated', 'nueva@prueba.invalid', '{"name":"Nueva"}');
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
  set local role service_role;
  insert into profiles (id, email, name, role, company_id, branch_id)
  values ('00000000-0000-0000-0000-00000000e004', 'nueva@prueba.invalid', 'Nueva', 'cashier', '00000000-0000-0000-0000-0000000000aa', '00000000-0000-0000-0000-0000000000b1')
  on conflict (id) do update set role = excluded.role, company_id = excluded.company_id, branch_id = excluded.branch_id;
  insert into profile_branches (profile_id, branch_id, company_id, role_id) values
    ('00000000-0000-0000-0000-00000000e004', '00000000-0000-0000-0000-0000000000b1', '00000000-0000-0000-0000-0000000000aa', '594562c5-2d72-45f8-92f5-9da75f1f2738'),
    ('00000000-0000-0000-0000-00000000e004', '169fe6bb-91fa-4633-8e43-5a45e410e2b0', '00000000-0000-0000-0000-0000000000aa', null)
  on conflict (profile_id, branch_id) do update set role_id = excluded.role_id, company_id = excluded.company_id;
  perform pg_temp.igual(pg_temp.tiene('00000000-0000-0000-0000-00000000e004'), 'Principal=Administrador, Sucursal Prueba=Cajero', 'la nueva');
  perform pg_temp.igual((select role::text from profile_companies where profile_id = '00000000-0000-0000-0000-00000000e004'), 'cashier', 'su membresía');
end $c$);

select pg_temp.caso('S11 registrarse con empresa propia', $c$
begin
  insert into auth.users (id, aud, role, email, raw_user_meta_data) values
    ('00000000-0000-0000-0000-00000000e005', 'authenticated', 'authenticated', 'duena@prueba.invalid', '{"name":"Dueña","company_name":"Nueva prueba"}');
  perform pg_temp.igual(pg_temp.tiene('00000000-0000-0000-0000-00000000e005'), 'Principal=Administrador', 'la dueña');
end $c$);

-- Alta desde Admin → Empresas: el super admin escribe el perfil y la sucursal.
select pg_temp.caso('S12 el super admin, sin entrar a una empresa', $c$
begin
  perform pg_temp.entrar('92381752-13b2-4f43-8b09-612647754599');
  perform pg_temp.igual(is_super_admin(), true, 'super admin');
  update profiles set branch_id = '169fe6bb-91fa-4633-8e43-5a45e410e2b0' where id = '00000000-0000-0000-0000-00000000e001';
  perform pg_temp.igual(pg_temp.filas($q$insert into profile_branches (profile_id, branch_id) values ('00000000-0000-0000-0000-00000000e001', '1e02a297-be53-44cb-98b3-8c51b804246b')$q$), 1, 'sin company_id, como la pantalla');
  perform pg_temp.igual(pg_temp.filas($q$delete from profile_branches where profile_id = '00000000-0000-0000-0000-00000000e001' and branch_id = '00000000-0000-0000-0000-0000000000b1'$q$), 1, 'quitar');
end $c$);

select pg_temp.caso('S13 el super admin dentro de la empresa', $c$
begin
  perform set_config('request.headers', '{"x-impersonate-company":"00000000-0000-0000-0000-0000000000aa"}', true);
  perform pg_temp.entrar('92381752-13b2-4f43-8b09-612647754599');
  perform pg_temp.igual(is_super_admin(), false, 'impersonando');
  update profiles set branch_id = '169fe6bb-91fa-4633-8e43-5a45e410e2b0' where id = '00000000-0000-0000-0000-00000000e001';
  perform pg_temp.igual(pg_temp.filas($q$update profile_branches set role_id = '594562c5-2d72-45f8-92f5-9da75f1f2738' where profile_id = '00000000-0000-0000-0000-00000000e001'$q$), 2, 'cambiar el rol');
end $c$);

-- Quien trabaja en dos empresas cambia de una a otra desde Mis Empresas.
select pg_temp.caso('S14 cambiar de empresa', $c$
begin
  insert into auth.users (id, aud, role, email, raw_user_meta_data) values
    ('00000000-0000-0000-0000-00000000e006', 'authenticated', 'authenticated', 'dos@prueba.invalid', '{"name":"Dos","company_name":"Suya prueba"}');
  insert into profile_companies (profile_id, company_id, role) values ('00000000-0000-0000-0000-00000000e006', '00000000-0000-0000-0000-0000000000aa', 'cashier');
  insert into profile_branches (profile_id, branch_id, company_id) values ('00000000-0000-0000-0000-00000000e006', '169fe6bb-91fa-4633-8e43-5a45e410e2b0', '00000000-0000-0000-0000-0000000000aa');
  perform pg_temp.entrar('00000000-0000-0000-0000-00000000e006');
  update profiles set company_id = '00000000-0000-0000-0000-0000000000aa', branch_id = null where id = '00000000-0000-0000-0000-00000000e006';
  perform pg_temp.igual(pg_temp.filas($q$update profiles set branch_id = '169fe6bb-91fa-4633-8e43-5a45e410e2b0' where id = '00000000-0000-0000-0000-00000000e006'$q$), 1, 'entra a la que tiene');
  perform pg_temp.debe_fallar($q$update profiles set branch_id = '00000000-0000-0000-0000-0000000000b1' where id = '00000000-0000-0000-0000-00000000e006'$q$, '%Solo un administrador%');
end $c$);

do $$
declare f text;
begin
  select string_agg(caso || ': ' || error, E'\n' order by caso) into f from suc_resultado where error is not null;
  if f is not null then raise exception E'FALLAN:\n%', f; end if;
  if (select count(*) from suc_resultado) <> 14 then raise exception 'corrieron % casos de 14', (select count(*) from suc_resultado); end if;
end $$;
