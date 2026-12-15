-- Pruebas del Hotel, entrega 1 (Recepción).
-- NO es una migración: se corre contra producción dentro de una transacción que se
-- revierte siempre, después del SQL de las migraciones que falten (o sola, si ya están):
--
--   begin; <20261216100000_hotel_base.sql> <20261216110000_hotel_estadias.sql>
--          <20261216120000_hotel_cobro.sql> <este archivo> rollback;
--
-- T* = permisos, ajustes, tipos, habitaciones y tarifas (Task 2, 20261216100000).
-- E* = estadías, tiempo extra y cuenta (Task 3, 20261216110000).
-- C* = cobro por el POS y salida (Task 4, 20261216120000).
-- Los casos nuevos van antes del bloque final, que lista los que fallaron y comprueba
-- cuántos corrieron: al agregar casos, sube ese número.
--
-- Usa dos empresas de prueba propias (…e1XX y …e2XX) y usuarios que nacen aquí mismo
-- (auth.users → profiles), no la demo ni usuarios reales:
--   …e1f1 administrador de la empresa …e1a0 (sucursales …e1b1 y …e1b2).
--   …e1f2 recepción de …e1b1: hotel ver/crear/editar, pos ver/crear.
--   …e1f3 encargada de …e1b1: lo mismo más hotel-void editar.
--   …e1f4 limpieza de …e1b1: hotel-housekeeping ver/editar.
--   …e1f5 recepción de …e1b2 (mismo rol que …e1f2).
--   …e1f6 configura …e1b1 sin ser administradora: solo hotel-config ver/editar.
--   …e2f1 administrador de la otra empresa …e2a0 (sucursal …e2b1).
--
-- Lo que T1 deja hecho para los demás casos, con ids fijos:
--   …e111 tipo «Sencilla» de …e1b1; …e112 tipo «Doble» de …e1b2.
--   …e141, …e142 y …e143 habitaciones 101, 102 y 103 de …e1b1; …e151 la 201 de …e1b2.
--   …e161 «Noche» (1,800, recargo 300) y …e162 «4 horas» (800, hora extra 200), de «Sencilla».
-- T5 deja el módulo encendido en …e1a0 y apagado en …e2a0. Todas las habitaciones quedan listas.
-- T6 agrega «101» y «Cabaña Sol» a …e1b2; T9, el tipo …e113 «Suite» con una tarifa apagada a …e1b1;
-- T10, el tipo …e114 «Familiar» con la 104 y una tarifa a …e1b1.
--
-- Cada caso corre en su propio bloque y anota si pasó; al final, si alguno falló, se
-- detiene con la lista. Si pasan todos, la última consulta los muestra en «ok».

-- Sin usuario mientras se arma: los triggers de empresas y perfiles dejan hacer.
select set_config('request.jwt.claims', '', true);

create function pg_temp.igual(p_real anyelement, p_esperado anyelement, p_que text) returns void
language plpgsql as $$
begin
  if p_real is distinct from p_esperado then
    raise exception '%: dio %, esperaba %', p_que, p_real, p_esperado;
  end if;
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

create function pg_temp.como(p_user uuid) returns void language sql as $$
  select set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', 'authenticated')::text, true)
$$;

create temp table hot_resultado (caso text, error text);

-- Empresas, sucursales y usuarios de prueba (todo con tablas que ya existen).
insert into companies (id, name, max_users) values
  ('00000000-0000-0000-0000-00000000e1a0', 'Prueba hotel', null),
  ('00000000-0000-0000-0000-00000000e2a0', 'Prueba hotel otra empresa', null);
insert into branches (id, company_id, name) values
  ('00000000-0000-0000-0000-00000000e1b1', '00000000-0000-0000-0000-00000000e1a0', 'Principal'),
  ('00000000-0000-0000-0000-00000000e1b2', '00000000-0000-0000-0000-00000000e1a0', 'Segunda'),
  ('00000000-0000-0000-0000-00000000e2b1', '00000000-0000-0000-0000-00000000e2a0', 'Principal otra');

insert into auth.users (id, instance_id, aud, role, email, raw_user_meta_data, raw_app_meta_data, created_at, updated_at) values
  ('00000000-0000-0000-0000-00000000e1f1', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
   'hotel-admin@prueba.invalid', '{"name":"Ada Admin"}', '{}', now(), now()),
  ('00000000-0000-0000-0000-00000000e1f2', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
   'hotel-recepcion@prueba.invalid', '{"name":"Rosa Recepción"}', '{}', now(), now()),
  ('00000000-0000-0000-0000-00000000e1f3', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
   'hotel-encargada@prueba.invalid', '{"name":"Elsa Encargada"}', '{}', now(), now()),
  ('00000000-0000-0000-0000-00000000e1f4', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
   'hotel-limpieza@prueba.invalid', '{"name":"Lina Limpieza"}', '{}', now(), now()),
  ('00000000-0000-0000-0000-00000000e1f5', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
   'hotel-recepcion2@prueba.invalid', '{"name":"Sara Segunda"}', '{}', now(), now()),
  ('00000000-0000-0000-0000-00000000e1f6', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
   'hotel-configura@prueba.invalid', '{"name":"Cora Configura"}', '{}', now(), now()),
  ('00000000-0000-0000-0000-00000000e2f1', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
   'hotel-otra@prueba.invalid', '{"name":"Otto Otra"}', '{}', now(), now());
update profiles set company_id = '00000000-0000-0000-0000-00000000e1a0', role = 'admin'
 where id = '00000000-0000-0000-0000-00000000e1f1';
update profiles set company_id = '00000000-0000-0000-0000-00000000e1a0', role = 'cashier'
 where id in ('00000000-0000-0000-0000-00000000e1f2', '00000000-0000-0000-0000-00000000e1f3',
              '00000000-0000-0000-0000-00000000e1f4', '00000000-0000-0000-0000-00000000e1f5',
              '00000000-0000-0000-0000-00000000e1f6');
update profiles set company_id = '00000000-0000-0000-0000-00000000e2a0', role = 'admin'
 where id = '00000000-0000-0000-0000-00000000e2f1';

-- Los permisos salen del rol de la persona EN la sucursal (lo que lee hotel_tiene_permiso).
insert into roles (id, company_id, name, is_system, permissions) values
  ('00000000-0000-0000-0000-00000000e1d1', '00000000-0000-0000-0000-00000000e1a0', 'Recepción de prueba', false,
   '{"hotel":["view","create","edit"],"pos":["view","create"]}'),
  ('00000000-0000-0000-0000-00000000e1d2', '00000000-0000-0000-0000-00000000e1a0', 'Encargada de prueba', false,
   '{"hotel":["view","create","edit"],"hotel-void":["edit"],"pos":["view","create"]}'),
  ('00000000-0000-0000-0000-00000000e1d3', '00000000-0000-0000-0000-00000000e1a0', 'Limpieza de prueba', false,
   '{"hotel-housekeeping":["view","edit"]}'),
  ('00000000-0000-0000-0000-00000000e1d4', '00000000-0000-0000-0000-00000000e1a0', 'Configuración de prueba', false,
   '{"hotel-config":["view","edit"]}');
insert into profile_branches (profile_id, branch_id, company_id, role_id) values
  ('00000000-0000-0000-0000-00000000e1f2', '00000000-0000-0000-0000-00000000e1b1', '00000000-0000-0000-0000-00000000e1a0', '00000000-0000-0000-0000-00000000e1d1'),
  ('00000000-0000-0000-0000-00000000e1f3', '00000000-0000-0000-0000-00000000e1b1', '00000000-0000-0000-0000-00000000e1a0', '00000000-0000-0000-0000-00000000e1d2'),
  ('00000000-0000-0000-0000-00000000e1f4', '00000000-0000-0000-0000-00000000e1b1', '00000000-0000-0000-0000-00000000e1a0', '00000000-0000-0000-0000-00000000e1d3'),
  ('00000000-0000-0000-0000-00000000e1f5', '00000000-0000-0000-0000-00000000e1b2', '00000000-0000-0000-0000-00000000e1a0', '00000000-0000-0000-0000-00000000e1d1'),
  ('00000000-0000-0000-0000-00000000e1f6', '00000000-0000-0000-0000-00000000e1b1', '00000000-0000-0000-0000-00000000e1a0', '00000000-0000-0000-0000-00000000e1d4');

-- «Hospedaje» existe en las dos sucursales: la tarifa toma la de la suya.
insert into product_categories (id, company_id, branch_id, name) values
  ('00000000-0000-0000-0000-00000000e1c1', '00000000-0000-0000-0000-00000000e1a0', '00000000-0000-0000-0000-00000000e1b1', 'Hospedaje'),
  ('00000000-0000-0000-0000-00000000e1c2', '00000000-0000-0000-0000-00000000e1a0', '00000000-0000-0000-0000-00000000e1b2', 'Hospedaje');

-- T1. El administrador arma su sucursal: ajustes (con sus valores de fábrica; los dos
--     interruptores de tiempo extra nacen apagados), tipo, habitación y dos tarifas, cada
--     una con su artículo. Al final deja, como dueño de las tablas, lo que usan los demás.
do $$
declare
  v_room  uuid;
  v_noche record;
  v_horas record;
begin
  begin
    set local role authenticated;
    perform pg_temp.como('00000000-0000-0000-0000-00000000e1f1');

    -- Con fecha de ayer, para ver que al editar se mueve updated_at.
    insert into hotel_settings (branch_id, updated_at) values ('00000000-0000-0000-0000-00000000e1b1', now() - interval '1 day');
    perform pg_temp.igual(
      (select to_jsonb(s) - 'created_at' - 'updated_at' from hotel_settings s where branch_id = '00000000-0000-0000-0000-00000000e1b1'),
      '{"branch_id": "00000000-0000-0000-0000-00000000e1b1", "company_id": "00000000-0000-0000-0000-00000000e1a0",
        "rents_nightly": true, "rents_hourly": true, "checkout_time": "13:00:00", "night_cutoff": "06:00:00",
        "charge_nightly": "checkout", "charge_hourly": "checkin", "overtime_hourly": false, "overtime_nightly": false,
        "grace_minutes": 15, "warn_minutes": 15, "guest_required_nightly": true, "guest_required_hourly": false,
        "housekeeping": true}'::jsonb, 'ajustes de fábrica');
    perform pg_temp.debe_fallar($q$update hotel_settings set rents_nightly = false, rents_hourly = false
      where branch_id = '00000000-0000-0000-0000-00000000e1b1'$q$, '%hotel_settings_rents%');
    perform pg_temp.debe_fallar($q$update hotel_settings set charge_nightly = 'never'
      where branch_id = '00000000-0000-0000-0000-00000000e1b1'$q$, '%hotel_settings_charge_nightly_check%');
    perform pg_temp.debe_fallar($q$update hotel_settings set grace_minutes = 121
      where branch_id = '00000000-0000-0000-0000-00000000e1b1'$q$, '%hotel_settings_grace_minutes_check%');

    -- Guardar los ajustes como la pantalla: el upsert de PostgREST también escribe branch_id.
    insert into hotel_settings (branch_id, grace_minutes, overtime_hourly) values ('00000000-0000-0000-0000-00000000e1b1', 30, true)
    on conflict (branch_id) do update
      set branch_id = excluded.branch_id, grace_minutes = excluded.grace_minutes, overtime_hourly = excluded.overtime_hourly;
    perform pg_temp.igual((select jsonb_build_array(grace_minutes, overtime_hourly, warn_minutes) from hotel_settings
                            where branch_id = '00000000-0000-0000-0000-00000000e1b1'), '[30, true, 15]'::jsonb, 'ajustes editados');
    perform pg_temp.igual((select updated_at from hotel_settings where branch_id = '00000000-0000-0000-0000-00000000e1b1'), now(), 'updated_at se movió');
    update hotel_settings set grace_minutes = 15, overtime_hourly = false where branch_id = '00000000-0000-0000-0000-00000000e1b1';
    perform pg_temp.igual((select jsonb_build_array(grace_minutes, overtime_hourly) from hotel_settings
                            where branch_id = '00000000-0000-0000-0000-00000000e1b1'), '[15, false]'::jsonb, 'ajustes de vuelta');

    insert into hotel_room_types (id, branch_id, name, capacity) values
      ('00000000-0000-0000-0000-00000000e111', '00000000-0000-0000-0000-00000000e1b1', 'Sencila', 1);
    update hotel_room_types set name = 'Sencilla', capacity = 2, description = 'Una cama' where id = '00000000-0000-0000-0000-00000000e111';
    perform pg_temp.igual((select jsonb_build_array(name, capacity, description) from hotel_room_types
                            where id = '00000000-0000-0000-0000-00000000e111'), '["Sencilla", 2, "Una cama"]'::jsonb, 'tipo editado');
    perform pg_temp.debe_fallar($q$insert into hotel_room_types (branch_id, name, capacity)
      values ('00000000-0000-0000-0000-00000000e1b1', 'Sin nadie', 0)$q$, '%hotel_room_types_capacity_check%');

    insert into hotel_rooms (branch_id, type_id, name, floor) values
      ('00000000-0000-0000-0000-00000000e1b1', '00000000-0000-0000-0000-00000000e111', '101', 'Piso 1')
    returning id into v_room;
    perform pg_temp.igual(
      (select to_jsonb(r) - 'id' - 'created_at' from hotel_rooms r where id = v_room),
      '{"company_id": "00000000-0000-0000-0000-00000000e1a0", "branch_id": "00000000-0000-0000-0000-00000000e1b1",
        "type_id": "00000000-0000-0000-0000-00000000e111", "name": "101", "floor": "Piso 1", "position": 0,
        "is_active": true, "status": "ready", "cleaned_at": null, "cleaned_by": null,
        "out_of_service_reason": null}'::jsonb, 'habitación nueva');

    select * into v_noche from hotel_guardar_tarifa(
      '{"room_type_id": "00000000-0000-0000-0000-00000000e111", "name": " Noche ", "kind": "night",
        "price": 1800, "extra_hour_price": 300}');
    perform pg_temp.igual(
      (select to_jsonb(t) - 'id' - 'product_id' - 'created_at' from hotel_rates t where id = v_noche.id),
      '{"company_id": "00000000-0000-0000-0000-00000000e1a0", "branch_id": "00000000-0000-0000-0000-00000000e1b1",
        "room_type_id": "00000000-0000-0000-0000-00000000e111", "name": "Noche", "kind": "night", "price": 1800.00,
        "hours": null, "extra_hour_price": 300.00, "checkout_time": null, "is_active": true, "position": 0}'::jsonb,
      'tarifa por noche');
    perform pg_temp.igual(
      (select jsonb_build_object('company_id', company_id, 'branch_id', branch_id, 'category_id', category_id, 'name', name,
                                 'price', price, 'cost', cost, 'itbis', itbis, 'tracks_stock', tracks_stock,
                                 'es_servicio', es_servicio, 'unit', unit, 'stock', stock, 'is_active', is_active)
         from products where id = v_noche.product_id),
      '{"company_id": "00000000-0000-0000-0000-00000000e1a0", "branch_id": "00000000-0000-0000-0000-00000000e1b1",
        "category_id": "00000000-0000-0000-0000-00000000e1c1", "name": "Sencilla · Noche", "price": 1800, "cost": 0,
        "itbis": true, "tracks_stock": false, "es_servicio": true, "unit": "und", "stock": 0, "is_active": true}'::jsonb,
      'artículo de la tarifa por noche');

    select * into v_horas from hotel_guardar_tarifa(
      '{"room_type_id": "00000000-0000-0000-0000-00000000e111", "name": "4 horas", "kind": "hours",
        "price": 800, "hours": 4, "extra_hour_price": 200}');
    perform pg_temp.igual(v_horas.hours, 4, 'horas de la tarifa');
    perform pg_temp.igual((select count(*)::int from products
                            where branch_id = '00000000-0000-0000-0000-00000000e1b1'
                              and name in ('Sencilla · Noche', 'Sencilla · 4 horas')), 2, 'un artículo por tarifa');

    perform pg_temp.debe_fallar($q$select hotel_guardar_tarifa('{"name": "Sin tipo", "kind": "night", "price": 1}')$q$,
                                '%Tipo de habitación no encontrado%');
    perform pg_temp.debe_fallar($q$select hotel_guardar_tarifa(
      '{"room_type_id": "00000000-0000-0000-0000-00000000e111", "name": " ", "kind": "night", "price": 1}')$q$,
      '%Escribe el nombre de la tarifa%');
    perform pg_temp.debe_fallar($q$select hotel_guardar_tarifa(
      '{"room_type_id": "00000000-0000-0000-0000-00000000e111", "name": "Mal", "kind": "week", "price": 1}')$q$,
      '%por noche o por horas%');
    perform pg_temp.debe_fallar($q$select hotel_guardar_tarifa(
      '{"room_type_id": "00000000-0000-0000-0000-00000000e111", "name": "Mal", "kind": "night"}')$q$,
      '%Escribe el precio de la tarifa%');
    perform pg_temp.debe_fallar($q$select hotel_guardar_tarifa(
      '{"room_type_id": "00000000-0000-0000-0000-00000000e111", "name": "Mal", "kind": "night", "price": -1}')$q$,
      '%no puede ser negativo%');
    perform pg_temp.debe_fallar($q$select hotel_guardar_tarifa(
      '{"room_type_id": "00000000-0000-0000-0000-00000000e111", "name": "Mal", "kind": "hours", "price": 1}')$q$,
      '%cuántas horas%');
    perform pg_temp.debe_fallar($q$select hotel_guardar_tarifa(
      '{"room_type_id": "00000000-0000-0000-0000-00000000e111", "name": "Mal", "kind": "night", "price": 1, "extra_hour_price": 0}')$q$,
      '%mayor que cero%');
    perform pg_temp.igual((select count(*)::int from hotel_rates), 2, 'lo que falló no dejó tarifas');

    -- Para los casos que siguen, con ids fijos.
    reset role;
    perform set_config('request.jwt.claims', '', true);
    update hotel_rooms set id = '00000000-0000-0000-0000-00000000e141' where id = v_room;
    update hotel_rates set id = '00000000-0000-0000-0000-00000000e161' where id = v_noche.id;
    update hotel_rates set id = '00000000-0000-0000-0000-00000000e162' where id = v_horas.id;
    insert into hotel_settings (branch_id, company_id) values
      ('00000000-0000-0000-0000-00000000e1b2', '00000000-0000-0000-0000-00000000e1a0');
    insert into hotel_room_types (id, company_id, branch_id, name) values
      ('00000000-0000-0000-0000-00000000e112', '00000000-0000-0000-0000-00000000e1a0', '00000000-0000-0000-0000-00000000e1b2', 'Doble');
    insert into hotel_rooms (id, company_id, branch_id, type_id, name) values
      ('00000000-0000-0000-0000-00000000e142', '00000000-0000-0000-0000-00000000e1a0', '00000000-0000-0000-0000-00000000e1b1',
       '00000000-0000-0000-0000-00000000e111', '102'),
      ('00000000-0000-0000-0000-00000000e143', '00000000-0000-0000-0000-00000000e1a0', '00000000-0000-0000-0000-00000000e1b1',
       '00000000-0000-0000-0000-00000000e111', '103'),
      ('00000000-0000-0000-0000-00000000e151', '00000000-0000-0000-0000-00000000e1a0', '00000000-0000-0000-0000-00000000e1b2',
       '00000000-0000-0000-0000-00000000e112', '201');
    insert into hot_resultado values ('T1 el admin arma la sucursal', null);
  exception when others then
    insert into hot_resultado values ('T1 el admin arma la sucursal', sqlerrm);
  end;
end $$;

-- T2. Sin hotel-config no se configura: ni recepción ni la encargada crean o cambian
--     ajustes, tipos, habitaciones o tarifas. El estado y quién limpió no se escriben por
--     tabla, las tarifas tampoco, una habitación no cambia de empresa ni de sucursal, y nada
--     se borra: eso, ni el administrador.
do $$
declare
  v_user  uuid;
  v_tabla text;
begin
  begin
    set local role authenticated;
    foreach v_user in array array['00000000-0000-0000-0000-00000000e1f2', '00000000-0000-0000-0000-00000000e1f3']::uuid[] loop
      perform pg_temp.como(v_user);
      perform pg_temp.debe_fallar($q$insert into hotel_rooms (branch_id, type_id, name) values
        ('00000000-0000-0000-0000-00000000e1b1', '00000000-0000-0000-0000-00000000e111', 'De recepción')$q$, '%row-level security%');
      perform pg_temp.debe_fallar($q$insert into hotel_room_types (branch_id, name) values
        ('00000000-0000-0000-0000-00000000e1b1', 'De recepción')$q$, '%row-level security%');
      perform pg_temp.debe_fallar($q$select hotel_guardar_tarifa('{"room_type_id": "00000000-0000-0000-0000-00000000e111",
        "name": "De recepción", "kind": "night", "price": 1}')$q$, '%no permite configurar%');
      perform pg_temp.debe_fallar($q$select hotel_guardar_tarifa(
        '{"id": "00000000-0000-0000-0000-00000000e161", "price": 1}')$q$, '%no permite configurar%');
      update hotel_settings set overtime_hourly = true where branch_id = '00000000-0000-0000-0000-00000000e1b1';
      update hotel_room_types set name = 'Cambiado' where id = '00000000-0000-0000-0000-00000000e111';
      update hotel_rooms set name = 'Cambiada' where id = '00000000-0000-0000-0000-00000000e141';
      perform pg_temp.igual((select overtime_hourly from hotel_settings where branch_id = '00000000-0000-0000-0000-00000000e1b1'), false, 'el ajuste sigue');
      perform pg_temp.igual((select name from hotel_room_types where id = '00000000-0000-0000-0000-00000000e111'), 'Sencilla', 'el tipo sigue');
      perform pg_temp.igual((select name from hotel_rooms where id = '00000000-0000-0000-0000-00000000e141'), '101', 'la habitación sigue');
      perform pg_temp.debe_fallar($q$update hotel_rooms set status = 'dirty'$q$, '%permission denied%');
    end loop;
    -- Recepción de la Segunda tampoco escribe los ajustes de la suya.
    perform pg_temp.como('00000000-0000-0000-0000-00000000e1f5');
    perform pg_temp.debe_fallar($q$insert into hotel_settings (branch_id) values ('00000000-0000-0000-0000-00000000e1b2')$q$,
                                '%row-level security%');

    perform pg_temp.como('00000000-0000-0000-0000-00000000e1f1');
    perform pg_temp.debe_fallar($q$update hotel_rooms set status = 'dirty'$q$, '%permission denied%');
    perform pg_temp.debe_fallar($q$update hotel_rooms set cleaned_at = now()$q$, '%permission denied%');
    perform pg_temp.debe_fallar($q$update hotel_rooms set cleaned_by = auth.uid()$q$, '%permission denied%');
    perform pg_temp.debe_fallar($q$update hotel_rooms set company_id = company_id$q$, '%permission denied%');
    perform pg_temp.debe_fallar($q$update hotel_rooms set branch_id = branch_id$q$, '%permission denied%');
    perform pg_temp.debe_fallar($q$update hotel_rooms set branch_id = '00000000-0000-0000-0000-00000000e1b2', type_id = '00000000-0000-0000-0000-00000000e112'
      where id = '00000000-0000-0000-0000-00000000e141'$q$, '%permission denied%');
    perform pg_temp.debe_fallar($q$insert into hotel_rooms (branch_id, type_id, name, status) values
      ('00000000-0000-0000-0000-00000000e1b1', '00000000-0000-0000-0000-00000000e111', 'Ocupada', 'occupied')$q$, '%permission denied%');
    perform pg_temp.debe_fallar($q$update hotel_rates set price = 1$q$, '%permission denied%');
    perform pg_temp.debe_fallar($q$insert into hotel_rates (branch_id, room_type_id, product_id, name, kind, price)
      select branch_id, room_type_id, product_id, 'Directa', kind, 1 from hotel_rates$q$, '%permission denied%');
    foreach v_tabla in array array['hotel_settings', 'hotel_room_types', 'hotel_rooms', 'hotel_rates'] loop
      perform pg_temp.debe_fallar(format('delete from %I', v_tabla), '%permission denied%');
    end loop;
    reset role;
    insert into hot_resultado values ('T2 sin hotel-config', null);
  exception when others then
    insert into hot_resultado values ('T2 sin hotel-config', sqlerrm);
  end;
end $$;

-- T3. Limpieza ve las habitaciones (y tarifas) de su sucursal, no las de la otra, y marca
--     una sucia como lista: queda quién y cuándo. Recepción también marca. Ni una ocupada,
--     ni una de otra sucursal, ni sin el permiso.
do $$
begin
  begin
    perform set_config('request.jwt.claims', '', true);
    update hotel_rooms set status = 'dirty' where id = '00000000-0000-0000-0000-00000000e142';
    update hotel_rooms set status = 'occupied' where id = '00000000-0000-0000-0000-00000000e141';

    set local role authenticated;
    perform pg_temp.como('00000000-0000-0000-0000-00000000e1f4');
    perform pg_temp.igual((select string_agg(name, ', ' order by name) from hotel_rooms), '101, 102, 103', 'habitaciones que ve limpieza');
    perform pg_temp.igual((select string_agg(distinct branch_id::text, ', ') from hotel_rates),
                          '00000000-0000-0000-0000-00000000e1b1', 'tarifas: las de su sucursal, sin permiso de hotel ni de configuración');
    perform hotel_marcar_habitacion('00000000-0000-0000-0000-00000000e142', true);
    perform pg_temp.igual((select status from hotel_rooms where id = '00000000-0000-0000-0000-00000000e142'), 'ready', 'quedó lista');
    perform pg_temp.igual((select cleaned_by from hotel_rooms where id = '00000000-0000-0000-0000-00000000e142'),
                          '00000000-0000-0000-0000-00000000e1f4'::uuid, 'quién la limpió');
    perform pg_temp.igual((select cleaned_at from hotel_rooms where id = '00000000-0000-0000-0000-00000000e142'), now(), 'cuándo');
    perform pg_temp.debe_fallar($q$select hotel_marcar_habitacion('00000000-0000-0000-0000-00000000e141', true)$q$,
                                'La habitación 101 está ocupada.');
    perform pg_temp.debe_fallar($q$select hotel_marcar_habitacion('00000000-0000-0000-0000-00000000e151', false)$q$,
                                'Habitación no encontrada.');

    perform pg_temp.debe_fallar($q$select hotel_marcar_habitacion('00000000-0000-0000-0000-00000000e142', null)$q$,
                                'Di si la habitación queda lista o por limpiar.');
    perform pg_temp.igual((select status from hotel_rooms where id = '00000000-0000-0000-0000-00000000e142'), 'ready', 'sin decir cómo queda, no cambia');

    -- Recepción la vuelve a mandar a limpiar: quien la limpió antes sigue anotado.
    perform pg_temp.como('00000000-0000-0000-0000-00000000e1f2');
    perform hotel_marcar_habitacion('00000000-0000-0000-0000-00000000e142', false);
    perform pg_temp.igual((select status from hotel_rooms where id = '00000000-0000-0000-0000-00000000e142'), 'dirty', 'por limpiar');
    perform pg_temp.igual((select cleaned_by from hotel_rooms where id = '00000000-0000-0000-0000-00000000e142'),
                          '00000000-0000-0000-0000-00000000e1f4'::uuid, 'la última que limpió');

    perform pg_temp.como('00000000-0000-0000-0000-00000000e1f5');
    perform pg_temp.igual((select string_agg(name, ', ') from hotel_rooms), '201', 'recepción de la Segunda ve la suya');
    perform pg_temp.debe_fallar($q$select hotel_marcar_habitacion('00000000-0000-0000-0000-00000000e142', true)$q$,
                                'Habitación no encontrada.');

    -- Con solo «ver» limpieza no marca.
    reset role;
    update roles set permissions = '{"hotel-housekeeping":["view"]}' where id = '00000000-0000-0000-0000-00000000e1d3';
    set local role authenticated;
    perform pg_temp.como('00000000-0000-0000-0000-00000000e1f4');
    perform pg_temp.debe_fallar($q$select hotel_marcar_habitacion('00000000-0000-0000-0000-00000000e142', true)$q$,
                                'Tu rol no permite marcar habitaciones.');

    reset role;
    update roles set permissions = '{"hotel-housekeeping":["view","edit"]}' where id = '00000000-0000-0000-0000-00000000e1d3';
    update hotel_rooms set status = 'ready' where status <> 'ready' and company_id = '00000000-0000-0000-0000-00000000e1a0';
    insert into hot_resultado values ('T3 limpieza', null);
  exception when others then
    insert into hot_resultado values ('T3 limpieza', sqlerrm);
  end;
end $$;

-- T4. La otra empresa no ve nada ni lo toca; las funciones de permiso miran la sucursal y
--     la empresa. En TODAS las hotel_* (también las de las migraciones que siguen): anon no
--     tiene nada, authenticated no borra, y las internas y las de trigger no las ejecuta nadie.
do $$
declare
  v_tabla text;
  v_n     int;
  v       record;
begin
  begin
    set local role authenticated;
    foreach v_tabla in array array['hotel_settings', 'hotel_room_types', 'hotel_rooms', 'hotel_rates'] loop
      perform pg_temp.como('00000000-0000-0000-0000-00000000e1f1');
      execute format('select count(*)::int from %I', v_tabla) into v_n;
      perform pg_temp.igual(v_n > 0, true, 'el admin ve ' || v_tabla);
      perform pg_temp.como('00000000-0000-0000-0000-00000000e2f1');
      execute format('select count(*)::int from %I', v_tabla) into v_n;
      perform pg_temp.igual(v_n, 0, 'otra empresa en ' || v_tabla);
    end loop;

    -- Sigue siendo el admin de la otra empresa.
    perform pg_temp.debe_fallar($q$select hotel_guardar_tarifa('{"room_type_id": "00000000-0000-0000-0000-00000000e111",
      "name": "Ajena", "kind": "night", "price": 1}')$q$, 'Tipo de habitación no encontrado.');
    perform pg_temp.debe_fallar($q$select hotel_guardar_tarifa('{"id": "00000000-0000-0000-0000-00000000e161", "price": 1}')$q$,
                                'Tarifa no encontrada.');
    perform pg_temp.debe_fallar($q$select hotel_marcar_habitacion('00000000-0000-0000-0000-00000000e141', false)$q$,
                                'Habitación no encontrada.');
    perform pg_temp.debe_fallar($q$insert into hotel_room_types (branch_id, name) values
      ('00000000-0000-0000-0000-00000000e1b1', 'Sucursal ajena')$q$, '%row-level security%');
    perform pg_temp.debe_fallar($q$insert into hotel_room_types (company_id, branch_id, name) values
      ('00000000-0000-0000-0000-00000000e1a0', '00000000-0000-0000-0000-00000000e1b1', 'Empresa ajena')$q$, '%row-level security%');
    perform pg_temp.igual(hotel_puede_configurar('00000000-0000-0000-0000-00000000e1b1', '00000000-0000-0000-0000-00000000e1a0'), false, 'configurar lo ajeno');
    perform pg_temp.igual(hotel_puede_configurar('00000000-0000-0000-0000-00000000e1b1', '00000000-0000-0000-0000-00000000e2a0'), false, 'sucursal ajena como propia');
    perform pg_temp.igual(hotel_ve_estadias('00000000-0000-0000-0000-00000000e1b1', '00000000-0000-0000-0000-00000000e1a0'), false, 'estadías ajenas');

    -- Estadías: recepción en su sucursal; limpieza no.
    perform pg_temp.como('00000000-0000-0000-0000-00000000e1f2');
    perform pg_temp.igual(hotel_ve_estadias('00000000-0000-0000-0000-00000000e1b1', '00000000-0000-0000-0000-00000000e1a0'), true, 'recepción ve estadías');
    perform pg_temp.igual(hotel_ve_estadias('00000000-0000-0000-0000-00000000e1b2', '00000000-0000-0000-0000-00000000e1a0'), false, 'recepción en la otra sucursal');
    perform pg_temp.como('00000000-0000-0000-0000-00000000e1f4');
    perform pg_temp.igual(hotel_ve_estadias('00000000-0000-0000-0000-00000000e1b1', '00000000-0000-0000-0000-00000000e1a0'), false, 'limpieza no ve estadías');
    reset role;

    perform pg_temp.como('00000000-0000-0000-0000-00000000e1f2');
    perform pg_temp.igual(_hotel_alcance('00000000-0000-0000-0000-00000000e1b1', '00000000-0000-0000-0000-00000000e1a0'), true, 'alcance: su sucursal');
    perform pg_temp.igual(_hotel_alcance('00000000-0000-0000-0000-00000000e1b2', '00000000-0000-0000-0000-00000000e1a0'), false, 'alcance: otra sucursal');
    perform pg_temp.como('00000000-0000-0000-0000-00000000e1f1');
    perform pg_temp.igual(_hotel_alcance('00000000-0000-0000-0000-00000000e1b2', '00000000-0000-0000-0000-00000000e1a0'), true, 'alcance: el admin, todas las suyas');
    perform pg_temp.igual(_hotel_alcance('00000000-0000-0000-0000-00000000e2b1', '00000000-0000-0000-0000-00000000e1a0'), false, 'alcance: sucursal de otra empresa');
    perform set_config('request.jwt.claims', '', true);

    v_n := 0;
    for v in
      select c.oid, c.relname, c.relrowsecurity from pg_class c
       where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p', 'v', 'm') and c.relname like 'hotel\_%'
    loop
      v_n := v_n + 1;
      perform pg_temp.igual(has_table_privilege('anon', v.oid, 'select, insert, update, delete, truncate')
                            or has_any_column_privilege('anon', v.oid, 'select, insert, update'), false, 'anon y ' || v.relname);
      perform pg_temp.igual(has_table_privilege('authenticated', v.oid, 'select'), true, 'authenticated lee ' || v.relname);
      perform pg_temp.igual(has_table_privilege('authenticated', v.oid, 'delete, truncate'), false, 'authenticated no borra ' || v.relname);
      perform pg_temp.igual(has_table_privilege('service_role', v.oid, 'select'), true, 'service_role lee ' || v.relname);
      perform pg_temp.igual(v.relrowsecurity, true, 'RLS en ' || v.relname);
    end loop;
    perform pg_temp.igual(v_n >= 4, true, 'existen las cuatro tablas');

    v_n := 0;
    for v in
      select p.oid, p.oid::regprocedure::text as firma, p.proconfig,
             (p.proname like '\_hotel\_%' or p.prorettype = 'trigger'::regtype) as interna
        from pg_proc p
       where p.pronamespace = 'public'::regnamespace and (p.proname like 'hotel\_%' or p.proname like '\_hotel\_%')
    loop
      v_n := v_n + 1;
      perform pg_temp.igual(has_function_privilege('anon', v.oid, 'execute'), false, 'anon y ' || v.firma);
      perform pg_temp.igual(has_function_privilege('authenticated', v.oid, 'execute'), not v.interna, 'authenticated y ' || v.firma);
      perform pg_temp.igual(has_function_privilege('service_role', v.oid, 'execute'), not v.interna, 'service_role y ' || v.firma);
      perform pg_temp.igual(coalesce('search_path=public' = any(v.proconfig), false), true, 'search_path de ' || v.firma);
    end loop;
    perform pg_temp.igual(v_n >= 10, true, 'existen las funciones');
    perform pg_temp.igual((select count(*)::int from pg_publication_tables
                            where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'hotel_rooms'), 1, 'hotel_rooms en vivo');
    insert into hot_resultado values ('T4 otra empresa, anon y grants', null);
  exception when others then
    insert into hot_resultado values ('T4 otra empresa, anon y grants', sqlerrm);
  end;
end $$;

-- T5. Al encender `hotel` nacen «Recepción» y «Limpieza» y el rol admin recibe las claves
--     que le falten, sin perder las que tenía. Apagado no crea nada; encender otra vez no
--     repite ni pisa; un rol con ese nombre hecho a mano se adopta con sus permisos.
do $$
declare
  v_perm jsonb;
begin
  begin
    perform set_config('request.jwt.claims', '', true);
    update roles set permissions = '{"pos":["view","create"]}'
     where company_id = '00000000-0000-0000-0000-00000000e1a0' and key = 'admin';
    perform pg_temp.igual(found, true, 'hay rol admin');
    insert into company_modules (company_id, module_key, enabled) values ('00000000-0000-0000-0000-00000000e1a0', 'hotel', false);
    perform pg_temp.igual((select count(*)::int from roles where company_id = '00000000-0000-0000-0000-00000000e1a0'
                            and key in ('recepcion', 'limpieza')), 0, 'apagado no crea roles');

    update company_modules set enabled = true where company_id = '00000000-0000-0000-0000-00000000e1a0' and module_key = 'hotel';
    perform pg_temp.igual((select jsonb_object_agg(key, jsonb_build_object('name', name, 'sistema', is_system, 'permisos', permissions))
                             from roles where company_id = '00000000-0000-0000-0000-00000000e1a0' and key in ('recepcion', 'limpieza')),
      '{"recepcion": {"name": "Recepción", "sistema": true,
          "permisos": {"hotel": ["view", "create", "edit"], "hotel-housekeeping": ["view", "edit"],
                       "pos": ["view", "create"], "caja": ["view", "create"], "dashboard": ["view"]}},
        "limpieza": {"name": "Limpieza", "sistema": true, "permisos": {"hotel-housekeeping": ["view", "edit"]}}}'::jsonb,
      'roles nuevos');
    select permissions into v_perm from roles where company_id = '00000000-0000-0000-0000-00000000e1a0' and key = 'admin';
    perform pg_temp.igual(v_perm,
      '{"pos": ["view", "create"], "hotel": ["view", "create", "edit"], "hotel-void": ["edit"],
        "hotel-housekeeping": ["view", "edit"], "hotel-config": ["view", "edit"]}'::jsonb, 'claves del admin');

    -- El admin cambió «Limpieza»: apagar y encender no se lo pisa.
    update roles set permissions = '{"hotel-housekeeping":["view"]}'
     where company_id = '00000000-0000-0000-0000-00000000e1a0' and key = 'limpieza';
    update company_modules set enabled = false where company_id = '00000000-0000-0000-0000-00000000e1a0' and module_key = 'hotel';
    update company_modules set enabled = true where company_id = '00000000-0000-0000-0000-00000000e1a0' and module_key = 'hotel';
    perform pg_temp.igual((select jsonb_agg(permissions) from roles
                            where company_id = '00000000-0000-0000-0000-00000000e1a0' and name = 'Limpieza'),
                          '[{"hotel-housekeeping": ["view"]}]'::jsonb, 'una sola «Limpieza», como la dejó el admin');

    -- La otra empresa ya tenía un rol «Limpieza» a mano y el admin con «hotel» solo en ver.
    update roles set permissions = '{"hotel":["view"]}'
     where company_id = '00000000-0000-0000-0000-00000000e2a0' and key = 'admin';
    insert into roles (company_id, name, is_system, permissions) values
      ('00000000-0000-0000-0000-00000000e2a0', 'Limpieza', false, '{"products":["view"]}');
    insert into company_modules (company_id, module_key, enabled) values ('00000000-0000-0000-0000-00000000e2a0', 'hotel', true);
    perform pg_temp.igual((select jsonb_agg(jsonb_build_object('key', key, 'sistema', is_system, 'permisos', permissions))
                             from roles where company_id = '00000000-0000-0000-0000-00000000e2a0' and name = 'Limpieza'),
      '[{"key": "limpieza", "sistema": true, "permisos": {"products": ["view"]}}]'::jsonb, 'adopta la que existía');
    perform pg_temp.igual((select count(*)::int from roles where company_id = '00000000-0000-0000-0000-00000000e2a0' and key = 'recepcion'), 1, 'y crea la que falta');
    select permissions into v_perm from roles where company_id = '00000000-0000-0000-0000-00000000e2a0' and key = 'admin';
    perform pg_temp.igual(v_perm -> 'hotel', '["view"]'::jsonb, 'la clave que ya tenía no se pisa');
    perform pg_temp.igual(v_perm -> 'hotel-config', '["view", "edit"]'::jsonb, 'la que faltaba sí entra');
    update company_modules set enabled = false where company_id = '00000000-0000-0000-0000-00000000e2a0' and module_key = 'hotel';
    insert into hot_resultado values ('T5 roles con el módulo', null);
  exception when others then
    insert into hot_resultado values ('T5 roles con el módulo', sqlerrm);
  end;
end $$;

-- T6. El nombre de la habitación no se repite en la sucursal (sin mirar mayúsculas); en
--     otra sucursal sí se puede.
do $$
begin
  begin
    set local role authenticated;
    perform pg_temp.como('00000000-0000-0000-0000-00000000e1f1');
    perform pg_temp.debe_fallar($q$insert into hotel_rooms (branch_id, type_id, name) values
      ('00000000-0000-0000-0000-00000000e1b1', '00000000-0000-0000-0000-00000000e111', '101')$q$, '%hotel_rooms_branch_name_uq%');
    insert into hotel_rooms (branch_id, type_id, name) values
      ('00000000-0000-0000-0000-00000000e1b2', '00000000-0000-0000-0000-00000000e112', '101'),
      ('00000000-0000-0000-0000-00000000e1b2', '00000000-0000-0000-0000-00000000e112', 'Cabaña Sol');
    perform pg_temp.debe_fallar($q$insert into hotel_rooms (branch_id, type_id, name) values
      ('00000000-0000-0000-0000-00000000e1b2', '00000000-0000-0000-0000-00000000e112', 'cabaña sol')$q$, '%hotel_rooms_branch_name_uq%');
    reset role;
    insert into hot_resultado values ('T6 nombre repetido', null);
  exception when others then
    insert into hot_resultado values ('T6 nombre repetido', sqlerrm);
  end;
end $$;

-- T7. Una ocupada no se apaga ni se saca de servicio (con el mensaje que ve la gente), pero
--     sí se le cambia el nombre o el piso. Libre, sí; y fuera de servicio o apagada no se
--     puede ocupar (la última defensa es el check).
do $$
begin
  begin
    perform set_config('request.jwt.claims', '', true);
    update hotel_rooms set status = 'occupied' where id = '00000000-0000-0000-0000-00000000e143';

    set local role authenticated;
    perform pg_temp.como('00000000-0000-0000-0000-00000000e1f1');
    perform pg_temp.debe_fallar($q$update hotel_rooms set is_active = false where id = '00000000-0000-0000-0000-00000000e143'$q$,
                                'La habitación 103 está ocupada.');
    perform pg_temp.debe_fallar($q$update hotel_rooms set out_of_service_reason = 'Pintura' where id = '00000000-0000-0000-0000-00000000e143'$q$,
                                'La habitación 103 está ocupada.');
    update hotel_rooms set floor = 'Piso 2' where id = '00000000-0000-0000-0000-00000000e143';
    perform pg_temp.igual((select floor from hotel_rooms where id = '00000000-0000-0000-0000-00000000e143'), 'Piso 2', 'ocupada cambia de piso');

    update hotel_rooms set out_of_service_reason = 'Pintura' where id = '00000000-0000-0000-0000-00000000e142';
    perform pg_temp.debe_fallar($q$update hotel_rooms set out_of_service_reason = ' ' where id = '00000000-0000-0000-0000-00000000e142'$q$,
                                '%hotel_rooms_out_of_service_reason_check%');
    reset role;
    perform pg_temp.debe_fallar($q$update hotel_rooms set status = 'occupied' where id = '00000000-0000-0000-0000-00000000e142'$q$,
                                '%hotel_rooms_occupied_available%');
    update hotel_rooms set out_of_service_reason = null, is_active = false where id = '00000000-0000-0000-0000-00000000e142';
    perform pg_temp.debe_fallar($q$update hotel_rooms set status = 'occupied' where id = '00000000-0000-0000-0000-00000000e142'$q$,
                                '%hotel_rooms_occupied_available%');

    update hotel_rooms set is_active = true where id = '00000000-0000-0000-0000-00000000e142';
    update hotel_rooms set status = 'ready', floor = null where id = '00000000-0000-0000-0000-00000000e143';
    insert into hot_resultado values ('T7 ocupada no se apaga', null);
  exception when others then
    insert into hot_resultado values ('T7 ocupada no se apaga', sqlerrm);
  end;
end $$;

-- T8. Una habitación o una tarifa no apuntan a un tipo de otra sucursal, ni al crearlas ni
--     al cambiarlas, ni moviendo el tipo. Vale también para quien escribe como dueño.
do $$
begin
  begin
    set local role authenticated;
    perform pg_temp.como('00000000-0000-0000-0000-00000000e1f1');
    perform pg_temp.debe_fallar($q$insert into hotel_rooms (branch_id, type_id, name) values
      ('00000000-0000-0000-0000-00000000e1b1', '00000000-0000-0000-0000-00000000e112', 'Cruzada')$q$, '%hotel_rooms_type_id_fkey%');
    perform pg_temp.debe_fallar($q$update hotel_rooms set type_id = '00000000-0000-0000-0000-00000000e112'
      where id = '00000000-0000-0000-0000-00000000e141'$q$, '%hotel_rooms_type_id_fkey%');
    perform pg_temp.debe_fallar($q$update hotel_room_types set branch_id = '00000000-0000-0000-0000-00000000e1b2'
      where id = '00000000-0000-0000-0000-00000000e111'$q$, '%foreign key%');
    perform pg_temp.debe_fallar($q$select hotel_guardar_tarifa('{"id": "00000000-0000-0000-0000-00000000e161",
      "room_type_id": "00000000-0000-0000-0000-00000000e112"}')$q$, 'Ese tipo de habitación es de otra sucursal.');
    reset role;
    perform set_config('request.jwt.claims', '', true);
    perform pg_temp.debe_fallar($q$update hotel_rates set room_type_id = '00000000-0000-0000-0000-00000000e112'
      where id = '00000000-0000-0000-0000-00000000e161'$q$, '%hotel_rates_room_type_id_fkey%');
    insert into hot_resultado values ('T8 tipo de otra sucursal', null);
  exception when others then
    insert into hot_resultado values ('T8 tipo de otra sucursal', sqlerrm);
  end;
end $$;

-- T9. Editar una tarifa: su artículo la sigue (nombre, precio, ITBIS y si está activa), no
--     nace otro, y lo que no se manda se queda como estaba. Un null explícito en «activa»,
--     ITBIS u orden tampoco cambia nada: no la enciende ni le pone ITBIS callado.
do $$
declare
  v_a record;
  v_b record;
begin
  begin
    set local role authenticated;
    perform pg_temp.como('00000000-0000-0000-0000-00000000e1f1');
    insert into hotel_room_types (id, branch_id, name) values
      ('00000000-0000-0000-0000-00000000e113', '00000000-0000-0000-0000-00000000e1b1', 'Suite');
    select * into v_a from hotel_guardar_tarifa(
      '{"room_type_id": "00000000-0000-0000-0000-00000000e111", "name": "Amanecida", "kind": "night", "price": 1200,
        "checkout_time": "08:00", "extra_hour_price": 100, "itbis": false, "position": 3, "hours": 9}');
    perform pg_temp.igual(v_a.checkout_time, '08:00'::time, 'hora de salida propia');
    perform pg_temp.igual(v_a.hours, null::int, 'por noche no lleva horas');
    perform pg_temp.igual((select itbis from products where id = v_a.product_id), false, 'sin ITBIS');

    -- Solo el precio: lo demás se queda.
    select * into v_b from hotel_guardar_tarifa(jsonb_build_object('id', v_a.id, 'price', 1250.555));
    perform pg_temp.igual(to_jsonb(v_b), to_jsonb(v_a) || '{"price": 1250.56}', 'solo cambió el precio, a 2 decimales');
    perform pg_temp.igual((select jsonb_build_array(name, price, itbis, is_active) from products where id = v_a.product_id),
                          '["Sencilla · Amanecida", 1250.56, false, true]'::jsonb, 'el artículo con el precio nuevo');

    -- Otro tipo y otro nombre, sin recargo ni hora propia, con ITBIS y apagada.
    select * into v_b from hotel_guardar_tarifa(jsonb_build_object(
      'id', v_a.id, 'room_type_id', '00000000-0000-0000-0000-00000000e113', 'name', 'Madrugada',
      'extra_hour_price', null, 'checkout_time', '', 'itbis', true, 'is_active', false));
    perform pg_temp.igual(jsonb_build_array(v_b.product_id, v_b.room_type_id, v_b.extra_hour_price, v_b.checkout_time, v_b.is_active, v_b.position),
                          jsonb_build_array(v_a.product_id, '00000000-0000-0000-0000-00000000e113', null, null, false, 3), 'tarifa cambiada');
    perform pg_temp.igual((select jsonb_build_array(name, itbis, is_active) from products where id = v_a.product_id),
                          '["Suite · Madrugada", true, false]'::jsonb, 'su artículo la sigue');

    select * into v_a from hotel_guardar_tarifa(jsonb_build_object('id', v_a.id, 'itbis', false));
    select * into v_b from hotel_guardar_tarifa(jsonb_build_object('id', v_a.id, 'itbis', null, 'is_active', null, 'position', null));
    perform pg_temp.igual(to_jsonb(v_b), to_jsonb(v_a), 'los null no cambian la tarifa');
    perform pg_temp.igual((select jsonb_build_array(itbis, is_active) from products where id = v_a.product_id),
                          '[false, false]'::jsonb, 'ni su artículo');
    reset role;
    insert into hot_resultado values ('T9 editar una tarifa', null);
  exception when others then
    insert into hot_resultado values ('T9 editar una tarifa', sqlerrm);
  end;
end $$;

-- T10. Configurar sin ser administradora: con hotel-config en …e1b1 escribe ahí ajustes,
--      tipo, habitación y tarifa; en …e1b2, donde no está, nada.
do $$
declare
  v_rate record;
begin
  begin
    set local role authenticated;
    perform pg_temp.como('00000000-0000-0000-0000-00000000e1f6');
    perform pg_temp.igual(is_company_admin(), false, 'no es administradora');

    update hotel_settings set warn_minutes = 20 where branch_id = '00000000-0000-0000-0000-00000000e1b1';
    perform pg_temp.igual((select warn_minutes from hotel_settings where branch_id = '00000000-0000-0000-0000-00000000e1b1'), 20, 'cambió el ajuste');
    update hotel_settings set warn_minutes = 15 where branch_id = '00000000-0000-0000-0000-00000000e1b1';
    insert into hotel_room_types (id, branch_id, name) values
      ('00000000-0000-0000-0000-00000000e114', '00000000-0000-0000-0000-00000000e1b1', 'Familia');
    update hotel_room_types set name = 'Familiar' where id = '00000000-0000-0000-0000-00000000e114';
    perform pg_temp.igual((select name from hotel_room_types where id = '00000000-0000-0000-0000-00000000e114'), 'Familiar', 'cambió el tipo');
    insert into hotel_rooms (branch_id, type_id, name) values
      ('00000000-0000-0000-0000-00000000e1b1', '00000000-0000-0000-0000-00000000e114', '104');
    update hotel_rooms set floor = 'Piso 1' where branch_id = '00000000-0000-0000-0000-00000000e1b1' and name = '104';
    perform pg_temp.igual((select floor from hotel_rooms where branch_id = '00000000-0000-0000-0000-00000000e1b1' and name = '104'), 'Piso 1', 'cambió la habitación');
    select * into v_rate from hotel_guardar_tarifa(
      '{"room_type_id": "00000000-0000-0000-0000-00000000e114", "name": "Noche", "kind": "night", "price": 2500}');
    select * into v_rate from hotel_guardar_tarifa(jsonb_build_object('id', v_rate.id, 'price', 2600));
    perform pg_temp.igual((select jsonb_build_array(name, price) from products where id = v_rate.product_id),
                          '["Familiar · Noche", 2600]'::jsonb, 'cambió la tarifa y su artículo');

    perform pg_temp.debe_fallar($q$insert into hotel_settings (branch_id) values ('00000000-0000-0000-0000-00000000e1b2')$q$, '%row-level security%');
    perform pg_temp.debe_fallar($q$insert into hotel_room_types (branch_id, name) values
      ('00000000-0000-0000-0000-00000000e1b2', 'En la Segunda')$q$, '%row-level security%');
    perform pg_temp.debe_fallar($q$insert into hotel_rooms (branch_id, type_id, name) values
      ('00000000-0000-0000-0000-00000000e1b2', '00000000-0000-0000-0000-00000000e112', '202')$q$, '%row-level security%');
    perform pg_temp.debe_fallar($q$select hotel_guardar_tarifa('{"room_type_id": "00000000-0000-0000-0000-00000000e112",
      "name": "En la Segunda", "kind": "night", "price": 1}')$q$, 'Tipo de habitación no encontrado.');
    -- Tampoco se lleva un tipo suyo a la otra sucursal.
    perform pg_temp.debe_fallar($q$update hotel_room_types set branch_id = '00000000-0000-0000-0000-00000000e1b2'
      where id = '00000000-0000-0000-0000-00000000e114'$q$, '%row-level security%');
    reset role;
    insert into hot_resultado values ('T10 configura sin ser admin', null);
  exception when others then
    insert into hot_resultado values ('T10 configura sin ser admin', sqlerrm);
  end;
end $$;

-- T11. Empresa suspendida: ni el administrador configura ni recepción o limpieza marcan
--      habitaciones. Lo que hay se sigue viendo. Al reactivarla, todo vuelve.
do $$
declare
  v_antes companies.status%type;
begin
  begin
    perform set_config('request.jwt.claims', '', true);
    select status into v_antes from companies where id = '00000000-0000-0000-0000-00000000e1a0';
    update companies set status = 'suspended' where id = '00000000-0000-0000-0000-00000000e1a0';

    set local role authenticated;
    perform pg_temp.como('00000000-0000-0000-0000-00000000e1f1');
    perform pg_temp.debe_fallar($q$insert into hotel_room_types (branch_id, name) values
      ('00000000-0000-0000-0000-00000000e1b1', 'Suspendida')$q$, '%está suspendida%');
    perform pg_temp.debe_fallar($q$update hotel_room_types set name = 'Suspendida'
      where id = '00000000-0000-0000-0000-00000000e111'$q$, '%está suspendida%');
    perform pg_temp.debe_fallar($q$update hotel_settings set grace_minutes = 0
      where branch_id = '00000000-0000-0000-0000-00000000e1b1'$q$, '%está suspendida%');
    perform pg_temp.debe_fallar($q$insert into hotel_rooms (branch_id, type_id, name) values
      ('00000000-0000-0000-0000-00000000e1b1', '00000000-0000-0000-0000-00000000e111', '199')$q$, '%está suspendida%');
    perform pg_temp.debe_fallar($q$select hotel_guardar_tarifa(
      '{"id": "00000000-0000-0000-0000-00000000e161", "price": 1}')$q$, '%está suspendida%');
    perform pg_temp.como('00000000-0000-0000-0000-00000000e1f2');
    perform pg_temp.debe_fallar($q$select hotel_marcar_habitacion('00000000-0000-0000-0000-00000000e142', false)$q$, '%está suspendida%');
    perform pg_temp.como('00000000-0000-0000-0000-00000000e1f4');
    perform pg_temp.debe_fallar($q$select hotel_marcar_habitacion('00000000-0000-0000-0000-00000000e142', true)$q$, '%está suspendida%');
    perform pg_temp.igual((select count(*)::int from hotel_rooms where id = '00000000-0000-0000-0000-00000000e142'), 1, 'se sigue viendo');

    -- La tabla de tarifas también, sin pasar por el artículo (como dueño, pero con usuario).
    reset role;
    perform pg_temp.debe_fallar($q$update hotel_rates set position = 9
      where id = '00000000-0000-0000-0000-00000000e161'$q$, '%está suspendida%');

    perform set_config('request.jwt.claims', '', true);
    update companies set status = v_antes where id = '00000000-0000-0000-0000-00000000e1a0';
    perform pg_temp.igual(empresa_suspendida('00000000-0000-0000-0000-00000000e1a0'), false, 'reactivada');
    set local role authenticated;
    perform pg_temp.como('00000000-0000-0000-0000-00000000e1f4');
    perform hotel_marcar_habitacion('00000000-0000-0000-0000-00000000e142', true);
    reset role;
    insert into hot_resultado values ('T11 empresa suspendida', null);
  exception when others then
    insert into hot_resultado values ('T11 empresa suspendida', sqlerrm);
  end;
end $$;

do $$
declare f text;
begin
  select string_agg(caso || ': ' || error, ' | ' order by caso) into f from hot_resultado where error is not null;
  if f is not null then raise exception 'FALLAN: %', f; end if;
  if (select count(*) from hot_resultado) <> 11 then
    raise exception 'corrieron % casos de 11', (select count(*) from hot_resultado);
  end if;
end $$;

select caso, 'ok' as resultado from hot_resultado order by caso;
