-- Pruebas de a quién se lleva delete_company_cascade (20261231100000). NO es una
-- migración: se corre contra producción dentro de una transacción que se revierte,
-- después del SQL de la migración si todavía no está aplicada:
--
--   begin; <migración> <este archivo> do $$ begin raise exception 'SUITE_OK %', (select count(*) from bor_resultado); end $$;
--
-- Usa dos empresas propias, no la demo. Cada caso se revierte solo.
-- Empresas: …b0c1 la que se borra, …b0c2 la otra (sucursales …b0b1 y …b0b2).
-- Personas: …b001 solo de la que se borra; …b002 de las dos, con esa activa; …b003 de las
-- dos, con la otra activa; …b004 de las dos, sin ninguna activa; …b005 super admin.

set local lock_timeout = '5s';

create temp table bor_resultado (caso text, error text);

create function pg_temp.igual(p_real anyelement, p_esperado anyelement, p_que text) returns void
language plpgsql as $$
begin
  if p_real is distinct from p_esperado then
    raise exception '%: dio %, esperaba %', p_que, p_real, p_esperado;
  end if;
end $$;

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

-- Borra la empresa como lo hace Admin → Empresas y devuelve lo que devuelve la RPC.
create function pg_temp.borrar() returns uuid[] language plpgsql as $$
declare v uuid[];
begin
  perform pg_temp.entrar('00000000-0000-0000-0000-00000000b005');
  v := delete_company_cascade('00000000-0000-0000-0000-00000000b0c1');
  perform pg_temp.salir();
  perform pg_temp.igual((select count(*)::int from companies where id = '00000000-0000-0000-0000-00000000b0c1'), 0, 'la empresa');
  return v;
end $$;

-- Empresa activa, rol, sucursal activa y empresas a las que pertenece.
create function pg_temp.perfil(p_user uuid) returns text language sql as $$
  select coalesce((select concat_ws(' · ', coalesce(c.name, 'sin empresa'), p.role, coalesce(b.name, 'sin sucursal'),
                                    'de: ' || coalesce((select string_agg(c2.name, ', ' order by c2.name)
                                                          from public.profile_companies pc join public.companies c2 on c2.id = pc.company_id
                                                         where pc.profile_id = p.id), 'ninguna'))
                     from public.profiles p
                     left join public.companies c on c.id = p.company_id
                     left join public.branches b on b.id = p.branch_id
                    where p.id = p_user), 'sin perfil')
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
  insert into bor_resultado values (p_caso, v_error);
end $$;

insert into companies (id, name, max_users) values
  ('00000000-0000-0000-0000-00000000b0c1', 'Se borra', null),
  ('00000000-0000-0000-0000-00000000b0c2', 'La otra', null);
insert into branches (id, company_id, name) values
  ('00000000-0000-0000-0000-00000000b0b1', '00000000-0000-0000-0000-00000000b0c1', 'Suc. borrada'),
  ('00000000-0000-0000-0000-00000000b0b2', '00000000-0000-0000-0000-00000000b0c2', 'Suc. otra');
insert into auth.users (id, aud, role, email, raw_user_meta_data) values
  ('00000000-0000-0000-0000-00000000b001', 'authenticated', 'authenticated', 'sola@prueba.invalid', '{"name":"Sola"}'),
  ('00000000-0000-0000-0000-00000000b002', 'authenticated', 'authenticated', 'dos-aqui@prueba.invalid', '{"name":"Dos, aquí"}'),
  ('00000000-0000-0000-0000-00000000b003', 'authenticated', 'authenticated', 'dos-alla@prueba.invalid', '{"name":"Dos, allá"}'),
  ('00000000-0000-0000-0000-00000000b004', 'authenticated', 'authenticated', 'dos-fuera@prueba.invalid', '{"name":"Dos, fuera"}'),
  ('00000000-0000-0000-0000-00000000b005', 'authenticated', 'authenticated', 'super@prueba.invalid', '{"name":"Súper"}');
insert into profile_companies (profile_id, company_id, role) values
  ('00000000-0000-0000-0000-00000000b001', '00000000-0000-0000-0000-00000000b0c1', 'admin'),
  ('00000000-0000-0000-0000-00000000b002', '00000000-0000-0000-0000-00000000b0c1', 'cashier'),
  ('00000000-0000-0000-0000-00000000b002', '00000000-0000-0000-0000-00000000b0c2', 'admin'),
  ('00000000-0000-0000-0000-00000000b003', '00000000-0000-0000-0000-00000000b0c1', 'admin'),
  ('00000000-0000-0000-0000-00000000b003', '00000000-0000-0000-0000-00000000b0c2', 'cashier'),
  ('00000000-0000-0000-0000-00000000b004', '00000000-0000-0000-0000-00000000b0c1', 'cashier'),
  ('00000000-0000-0000-0000-00000000b004', '00000000-0000-0000-0000-00000000b0c2', 'cashier'),
  ('00000000-0000-0000-0000-00000000b005', '00000000-0000-0000-0000-00000000b0c1', 'admin');
update profiles set company_id = '00000000-0000-0000-0000-00000000b0c1', branch_id = '00000000-0000-0000-0000-00000000b0b1'
 where id in ('00000000-0000-0000-0000-00000000b001', '00000000-0000-0000-0000-00000000b002', '00000000-0000-0000-0000-00000000b005');
update profiles set company_id = '00000000-0000-0000-0000-00000000b0c2', branch_id = '00000000-0000-0000-0000-00000000b0b2'
 where id = '00000000-0000-0000-0000-00000000b003';
insert into profile_branches (profile_id, branch_id, company_id) values
  ('00000000-0000-0000-0000-00000000b002', '00000000-0000-0000-0000-00000000b0b2', '00000000-0000-0000-0000-00000000b0c2');
update profiles set is_super_admin = true where id = '00000000-0000-0000-0000-00000000b005';

-- Lo que devuelve va a purge_users, que borra esas cuentas.
select pg_temp.caso('B1 se va solo quien no tiene otra empresa', $c$
begin
  perform pg_temp.igual(pg_temp.borrar(), array['00000000-0000-0000-0000-00000000b001']::uuid[], 'cuentas por borrar');
  perform pg_temp.igual(pg_temp.perfil('00000000-0000-0000-0000-00000000b001'), 'sin perfil', 'la que era solo de esta');
end $c$);

select pg_temp.caso('B2 quien la tenía activa pasa a su otra empresa, con el rol de allá', $c$
begin
  perform pg_temp.igual(pg_temp.perfil('00000000-0000-0000-0000-00000000b002'), 'Se borra · cashier · Suc. borrada · de: La otra, Se borra', 'antes');
  perform pg_temp.borrar();
  perform pg_temp.igual(pg_temp.perfil('00000000-0000-0000-0000-00000000b002'), 'La otra · admin · sin sucursal · de: La otra', 'después');
  perform pg_temp.igual((select string_agg(b.name, ', ') from profile_branches pb join branches b on b.id = pb.branch_id
                          where pb.profile_id = '00000000-0000-0000-0000-00000000b002'), 'Suc. otra', 'sus sucursales');
  perform pg_temp.entrar('00000000-0000-0000-0000-00000000b002');
  perform pg_temp.igual(current_company_id(), '00000000-0000-0000-0000-00000000b0c2'::uuid, 'entra a');
end $c$);

select pg_temp.caso('B3 quien estaba en la otra sigue igual', $c$
begin
  perform pg_temp.borrar();
  perform pg_temp.igual(pg_temp.perfil('00000000-0000-0000-0000-00000000b003'), 'La otra · cashier · Suc. otra · de: La otra', 'después');
end $c$);

-- Con una sola empresa la app ya no deja elegirla: sin esto quedaría sin ninguna activa.
select pg_temp.caso('B4 quien no tenía ninguna activa pasa a la que le queda', $c$
begin
  perform pg_temp.igual(pg_temp.perfil('00000000-0000-0000-0000-00000000b004'), 'sin empresa · admin · sin sucursal · de: La otra, Se borra', 'antes');
  perform pg_temp.borrar();
  perform pg_temp.igual(pg_temp.perfil('00000000-0000-0000-0000-00000000b004'), 'La otra · cashier · sin sucursal · de: La otra', 'después');
end $c$);

select pg_temp.caso('B5 el super admin no se borra a sí mismo', $c$
begin
  perform pg_temp.borrar();
  perform pg_temp.igual((select is_super_admin and company_id is null from profiles where id = '00000000-0000-0000-0000-00000000b005'), true, 'su perfil');
  perform pg_temp.entrar('00000000-0000-0000-0000-00000000b005');
  perform pg_temp.igual(is_super_admin(), true, 'sigue siendo super admin');
end $c$);

select pg_temp.caso('B6 solo un super admin, y no dentro de una empresa', $c$
begin
  perform pg_temp.entrar('00000000-0000-0000-0000-00000000b001');
  perform pg_temp.debe_fallar($q$select delete_company_cascade('00000000-0000-0000-0000-00000000b0c1')$q$, 'Solo un super administrador%');
  perform set_config('request.headers', '{"x-impersonate-company":"00000000-0000-0000-0000-00000000b0c2"}', true);
  perform pg_temp.entrar('00000000-0000-0000-0000-00000000b005');
  perform pg_temp.debe_fallar($q$select delete_company_cascade('00000000-0000-0000-0000-00000000b0c1')$q$, 'Solo un super administrador%');
  perform pg_temp.salir();
  perform pg_temp.igual(has_function_privilege('anon', 'public.delete_company_cascade(uuid)', 'execute'), false, 'sin sesión');
end $c$);

-- El candado se apaga durante el borrado; tiene que quedar encendido.
select pg_temp.caso('B7 el candado del último administrador queda puesto', $c$
begin
  perform pg_temp.borrar();
  perform pg_temp.igual((select tgenabled::text from pg_trigger where tgrelid = 'public.profiles'::regclass and tgname = 'trg_prevent_last_admin_lockout'), 'O', 'trigger');
end $c$);

do $$
declare f text;
begin
  select string_agg(caso || ': ' || error, E'\n' order by caso) into f from bor_resultado where error is not null;
  if f is not null then raise exception E'FALLAN:\n%', f; end if;
  if (select count(*) from bor_resultado) <> 7 then raise exception 'corrieron % casos de 7', (select count(*) from bor_resultado); end if;
end $$;
