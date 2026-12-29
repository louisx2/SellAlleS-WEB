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
-- R* = reservas, bloqueos y apartados (entrega 2, Task A2, 20261222200000). Traen sus datos y
--      ayudantes antes de R1, y cada uno empieza y termina con pg_temp.limpiar().
-- F* = precios por fecha (entrega 2, Task B2, 20261224100000). Igual, con pg_temp.sin_reglas(). F10: con
--      noches a distinto precio, la bitácora guarda el de cada una (`from_prices` y `to_prices`). F11:
--      quién deja el precio fijo para las noches que vengan.
-- D* = depósito de la reserva (entrega 2, Task B3, 20261224110000). Empiezan con pg_temp.empezar()
--      y terminan con pg_temp.sin_deposito(). D11 a D15, de la revisión final: ITBIS aparte, «resto»,
--      cambiar de tarifa o habitación, a crédito, y un depósito que pasa de lo que vale la habitación.
-- L* = el 10 % de ley en la habitación (entrega 3, Task A3, 20261226110000).
-- P* = los pedidos del Restaurante a la habitación (entrega 3, Task B1, 20261228100000). Traen sus
--      datos y ayudantes antes de P1.
-- Q* = la cuenta de la habitación con esos pedidos, y su cobro (entrega 3, Task B2, 20261228110000).
--      Usan lo de los P*, y cada uno se deshace al terminar.
-- S* = devolver y anular esa factura, y el reporte de Cocina (entrega 3, Task B3, 20261228110000). Igual que los Q*.
-- N* = el enlace de reservas (entrega 4, Task 2, 20261229100000): lo que ve y pide el cliente sin sesión, y cómo
--      recepción confirma o rechaza. Traen sus datos y ayudantes antes de N1; cada uno empieza con pg_temp.enlazar()
--      y se deshace al terminar.
-- O* = el reporte de Ocupación (entrega 4, Task 6, 20261229110000): días de habitación, duración e ingreso. Traen sus
--      ayudantes antes de O1; cada uno empieza con pg_temp.abrir() y se deshace al terminar.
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
--   …e1f7 camarera de …e1b1 (nace antes de P1): restaurant ver/crear/editar, pos ver/crear.
--   …e1f8 cocinera de …e1b1 (nace antes de P1): solo restaurant-kitchen ver/editar.
--   …e2f1 administrador de la otra empresa …e2a0 (sucursal …e2b1).
--
-- Lo que T1 deja hecho para los demás casos, con ids fijos:
--   …e111 tipo «Sencilla» de …e1b1; …e112 tipo «Doble» de …e1b2.
--   …e141, …e142 y …e143 habitaciones 101, 102 y 103 de …e1b1; …e151 la 201 de …e1b2.
--   …e161 «Noche» (1,800, recargo 300) y …e162 «4 horas» (800, hora extra 200), de «Sencilla».
-- T5 deja el módulo encendido en …e1a0 y apagado en …e2a0. Todas las habitaciones quedan listas.
-- T6 agrega «101» y «Cabaña Sol» a …e1b2; T9, el tipo …e113 «Suite» con una tarifa apagada a …e1b1;
-- T10, el tipo …e114 «Familiar» con la 104 y una tarifa a …e1b1.
-- Los E* traen sus ayudantes y lo que les falta (tarifas, productos y clientes) justo antes de
-- E1. Cada uno empieza y termina con pg_temp.vaciar(): sin estadías, con las habitaciones listas
-- y los dos interruptores de tiempo extra encendidos en …e1b1. El tiempo pasa con
-- pg_temp.vencer(), que mueve la estadía entera hacia atrás.
-- Los C* traen los suyos antes de C1 (pg_temp.cobrar() cobra como el POS) y siguen la misma
-- regla; el que vende agua deja las existencias en 3. Sus ventas quedan en …e1a0 sin estadía.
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
    -- La hora de entrada es de la entrega 2: la mira R1. El depósito, D1. El enlace, N1 y N16.
    perform pg_temp.igual(
      (select to_jsonb(s) - 'created_at' - 'updated_at' - 'checkin_time' - 'deposit_mode' - 'deposit_percent' - 'link_enabled' - 'link_code' from hotel_settings s where branch_id = '00000000-0000-0000-0000-00000000e1b1'),
      '{"branch_id": "00000000-0000-0000-0000-00000000e1b1", "company_id": "00000000-0000-0000-0000-00000000e1a0",
        "rents_nightly": true, "rents_hourly": true, "checkout_time": "13:00:00", "night_cutoff": "06:00:00",
        "charge_nightly": "checkout", "charge_hourly": "checkin", "overtime_hourly": false, "overtime_nightly": false,
        "grace_minutes": 15, "warn_minutes": 15, "guest_required_nightly": true, "guest_required_hourly": false,
        "housekeeping": true, "tip_mode": "none"}'::jsonb, 'ajustes de fábrica');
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
      (select to_jsonb(t) - 'id' - 'product_id' - 'created_at' - 'on_link' from hotel_rates t where id = v_noche.id),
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
--     tiene nada, salvo las hotel_enlace_* (entrega 4), authenticated no borra, y las internas y
--     las de trigger no las ejecuta nadie.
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
      -- Los apartados (entrega 2) no los lee nadie: la pantalla los arma de las tres tablas.
      perform pg_temp.igual(has_table_privilege('authenticated', v.oid, 'select'), v.relname <> 'hotel_room_holds',
                            'authenticated lee ' || v.relname);
      perform pg_temp.igual(has_table_privilege('authenticated', v.oid, 'delete, truncate'), false, 'authenticated no borra ' || v.relname);
      perform pg_temp.igual(has_table_privilege('service_role', v.oid, 'select'), true, 'service_role lee ' || v.relname);
      perform pg_temp.igual(v.relrowsecurity, true, 'RLS en ' || v.relname);
    end loop;
    perform pg_temp.igual(v_n >= 4, true, 'existen las cuatro tablas');

    v_n := 0;
    for v in
      select p.oid, p.oid::regprocedure::text as firma, p.proconfig,
             (p.proname like '\_hotel\_%' or p.prorettype = 'trigger'::regtype) as interna,
             p.proname like 'hotel\_enlace\_%' as publica
        from pg_proc p
       where p.pronamespace = 'public'::regnamespace and (p.proname like 'hotel\_%' or p.proname like '\_hotel\_%')
    loop
      v_n := v_n + 1;
      perform pg_temp.igual(has_function_privilege('anon', v.oid, 'execute'), v.publica, 'anon y ' || v.firma);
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

-- ---------------------------------------------------------------------------
-- Estadías (E*)
-- ---------------------------------------------------------------------------

-- Los ids fijos, cortos: pg_temp.u('e141') es 00000000-0000-0000-0000-00000000e141.
create function pg_temp.u(p text) returns uuid language sql immutable as $$
  select ('00000000-0000-0000-0000-00000000' || p)::uuid
$$;

-- Da entrada en …e1b1 como quien esté puesto, con un huésped cualquiera. (Todos estos
-- ayudantes van en plpgsql: sin la migración fallan los casos, no la suite entera.)
create function pg_temp.entrar(p_room text, p_rate text, p_noches int default null) returns uuid language plpgsql as $$
begin
  return (hotel_dar_entrada(pg_temp.u('e1b1'), pg_temp.u(p_room), pg_temp.u(p_rate), p_noches,
                            '{"name": "Ana Prueba", "doc_type": "cedula", "doc": "001-0000000-1"}', null, null)).id;
end $$;

-- Los que siguen usan funciones internas o escriben las tablas: corren como el dueño aunque
-- el caso vaya de `authenticated`.

-- Pasa el tiempo: mueve la estadía entera para que su salida haya sido hace `p_hace`.
create function pg_temp.vencer(p_stay uuid, p_hace interval) returns void
language plpgsql security definer set search_path = public as $$
declare v_mover interval;
begin
  select now() - p_hace - expected_out_at into v_mover from hotel_stays where id = p_stay;
  update hotel_stays set checked_in_at = checked_in_at + v_mover, expected_out_at = expected_out_at + v_mover where id = p_stay;
  update hotel_charges set from_at = from_at + v_mover, to_at = to_at + v_mover, for_out_at = for_out_at + v_mover where stay_id = p_stay;
end $$;

-- Corre el reloj y dice cuánto vale la cuenta.
create function pg_temp.corre(p_stay uuid) returns numeric
language plpgsql security definer set search_path = public as $$
begin
  perform _hotel_correr(p_stay);
  return _hotel_valor(p_stay);
end $$;

-- Los cargos activos de una clase: cuántos son y cuánta cantidad suman.
create function pg_temp.cargos(p_stay uuid, p_kind text) returns text
language plpgsql security definer set search_path = public as $$
begin
  return (select count(*) || ' de ' || trim_scale(coalesce(sum(quantity), 0)) from hotel_charges
           where stay_id = p_stay and kind = p_kind and status = 'active');
end $$;

-- Todo libre y listo, sin pedidos y con los dos interruptores encendidos: cada caso empieza igual.
create function pg_temp.vaciar() returns void
language plpgsql security definer set search_path = public as $$
begin
  delete from restaurant_orders where company_id = pg_temp.u('e1a0');
  delete from hotel_stays where company_id = pg_temp.u('e1a0');
  update hotel_rooms set status = 'ready' where company_id = pg_temp.u('e1a0') and status <> 'ready';
  update hotel_settings set overtime_hourly = true, overtime_nightly = true, housekeeping = true
   where branch_id = pg_temp.u('e1b1');
end $$;

-- Lo que falta para los casos, con ids fijos:
--   …e115 tipo «Cabaña» de …e1b1, con la habitación …e145 «105».
--   …e163 «8 horas» (1,700, extra 200) y …e164 «Promo» (4 horas, 500, sin hora extra), de «Sencilla».
--   …e165 «Noche» (2,500, sin recargo) y …e166 «Rato» (4 horas, 900, extra 100), de «Cabaña».
--   …e167 «Noche» (1,000) de «Doble», en …e1b2.
--   …e171 Agua (50, quedan 3) · …e172 Toalla (25, no lleva existencias) · …e173 no se vende
--   suelta · …e174 vehículo · …e175 archivado · …e176 de …e1b2 · …e177 Limón (5, queda 1),
--   ingrediente de …e178 Limonada. …e193 a …e197, los artículos de las tarifas.
--   Clientes: …e181 de …e1b1, …e182 de …e1b2, …e183 de la empresa, …e184 de la otra empresa.
select set_config('request.jwt.claims', '', true);
insert into hotel_room_types (id, company_id, branch_id, name) values
  (pg_temp.u('e115'), pg_temp.u('e1a0'), pg_temp.u('e1b1'), 'Cabaña');
insert into hotel_rooms (id, company_id, branch_id, type_id, name) values
  (pg_temp.u('e145'), pg_temp.u('e1a0'), pg_temp.u('e1b1'), pg_temp.u('e115'), '105');
insert into products (id, company_id, branch_id, name, price, stock, tracks_stock, sold_loose, is_vehicle, is_active, es_servicio) values
  (pg_temp.u('e171'), pg_temp.u('e1a0'), pg_temp.u('e1b1'), 'Agua', 50, 3, true, true, false, true, false),
  (pg_temp.u('e172'), pg_temp.u('e1a0'), pg_temp.u('e1b1'), 'Toalla', 25, 0, false, true, false, true, false),
  (pg_temp.u('e173'), pg_temp.u('e1a0'), pg_temp.u('e1b1'), 'Caja de agua', 500, 9, true, false, false, true, false),
  (pg_temp.u('e174'), pg_temp.u('e1a0'), pg_temp.u('e1b1'), 'Passola', 90000, 0, true, true, true, true, false),
  (pg_temp.u('e175'), pg_temp.u('e1a0'), pg_temp.u('e1b1'), 'Jabón viejo', 10, 9, true, true, false, false, false),
  (pg_temp.u('e176'), pg_temp.u('e1a0'), pg_temp.u('e1b2'), 'Agua de la Segunda', 50, 9, true, true, false, true, false),
  (pg_temp.u('e177'), pg_temp.u('e1a0'), pg_temp.u('e1b1'), 'Limón', 5, 1, true, true, false, true, false),
  (pg_temp.u('e178'), pg_temp.u('e1a0'), pg_temp.u('e1b1'), 'Limonada', 80, 0, false, true, false, true, false),
  (pg_temp.u('e193'), pg_temp.u('e1a0'), pg_temp.u('e1b1'), 'Sencilla · 8 horas', 1700, 0, false, true, false, true, true),
  (pg_temp.u('e194'), pg_temp.u('e1a0'), pg_temp.u('e1b1'), 'Sencilla · Promo', 500, 0, false, true, false, true, true),
  (pg_temp.u('e195'), pg_temp.u('e1a0'), pg_temp.u('e1b1'), 'Cabaña · Noche', 2500, 0, false, true, false, true, true),
  (pg_temp.u('e196'), pg_temp.u('e1a0'), pg_temp.u('e1b1'), 'Cabaña · Rato', 900, 0, false, true, false, true, true),
  (pg_temp.u('e197'), pg_temp.u('e1a0'), pg_temp.u('e1b2'), 'Doble · Noche', 1000, 0, false, true, false, true, true);
insert into recipe_items (company_id, product_id, ingredient_id, quantity) values
  (pg_temp.u('e1a0'), pg_temp.u('e178'), pg_temp.u('e177'), 1);
insert into hotel_rates (id, company_id, branch_id, room_type_id, product_id, name, kind, price, hours, extra_hour_price) values
  (pg_temp.u('e163'), pg_temp.u('e1a0'), pg_temp.u('e1b1'), pg_temp.u('e111'), pg_temp.u('e193'), '8 horas', 'hours', 1700, 8, 200),
  (pg_temp.u('e164'), pg_temp.u('e1a0'), pg_temp.u('e1b1'), pg_temp.u('e111'), pg_temp.u('e194'), 'Promo', 'hours', 500, 4, null),
  (pg_temp.u('e165'), pg_temp.u('e1a0'), pg_temp.u('e1b1'), pg_temp.u('e115'), pg_temp.u('e195'), 'Noche', 'night', 2500, null, null),
  (pg_temp.u('e166'), pg_temp.u('e1a0'), pg_temp.u('e1b1'), pg_temp.u('e115'), pg_temp.u('e196'), 'Rato', 'hours', 900, 4, 100),
  (pg_temp.u('e167'), pg_temp.u('e1a0'), pg_temp.u('e1b2'), pg_temp.u('e112'), pg_temp.u('e197'), 'Noche', 'night', 1000, null, null);
insert into customers (id, company_id, branch_id, name) values
  (pg_temp.u('e181'), pg_temp.u('e1a0'), pg_temp.u('e1b1'), 'Cliente de la Principal'),
  (pg_temp.u('e182'), pg_temp.u('e1a0'), pg_temp.u('e1b2'), 'Cliente de la Segunda'),
  (pg_temp.u('e183'), pg_temp.u('e1a0'), null, 'Cliente de la empresa'),
  (pg_temp.u('e184'), pg_temp.u('e2a0'), pg_temp.u('e2b1'), 'Cliente ajeno');

-- E1. Las mismas reglas de src/lib/hotel.ts: lo esperado salió de `salidaPrevista` y
--     `tiempoExtra`. Hora de RD, corte a las 06:00, gracia de 15 minutos.
do $$
declare
  v  record;
  v2 record;
begin
  begin
    for v in select * from (values
      ('night', '2026-12-15 20:00', 2, '13:00', '2026-12-17 13:00'),
      ('night', '2026-12-16 02:00', 1, '13:00', '2026-12-16 13:00'), -- madrugada = noche del 15
      ('night', '2026-12-16 07:00', 1, '13:00', '2026-12-17 13:00'),
      ('night', '2026-12-15 22:00', 1, '08:00', '2026-12-16 08:00'), -- Amanecida
      ('night', '2026-12-30 20:00', 3, '13:00', '2027-01-02 13:00'),
      ('night', '2026-12-15 23:30', 1, '13:00', '2026-12-16 13:00'),
      ('night', '2026-12-16 06:00', 1, '13:00', '2026-12-17 13:00'), -- justo en el corte ya es la noche de hoy
      ('night', '2026-12-16 05:59', 1, '13:00', '2026-12-16 13:00'),
      ('night', '2026-12-16 02:00', 1, '01:00', '2026-12-17 01:00'),
      ('night', '2026-12-16 05:00', 1, '05:00', '2026-12-17 05:00'), -- salida igual a la entrada
      ('night', '2027-01-01 01:00', 1, '13:00', '2027-01-01 13:00'),
      ('night', '2028-02-28 20:00', 2, '13:00', '2028-03-01 13:00'),
      ('hours', '2026-12-15 14:00', 4, '13:00', '2026-12-15 18:00'),
      ('hours', '2026-12-31 22:30', 4, '13:00', '2027-01-01 02:30')
    ) t(kind, entrada, cantidad, salida, esperada) loop
      perform pg_temp.igual(
        _hotel_salida_prevista(v.kind, (v.entrada || '-04')::timestamptz, v.cantidad, v.salida::time, '06:00'),
        (v.esperada || '-04')::timestamptz, format('salida: %s %s × %s, %s', v.kind, v.entrada, v.cantidad, v.salida));
    end loop;

    for v in select * from (values
      ('hours', '2026-12-15 18:00', '2026-12-15 17:00', 200, 800, 0, 0),
      ('hours', '2026-12-15 18:00', '2026-12-15 18:00', 200, 800, 0, 0), -- justo a la salida
      ('hours', '2026-12-15 18:00', '2026-12-15 18:10', 200, 800, 0, 0),
      ('hours', '2026-12-15 18:00', '2026-12-15 18:15', 200, 800, 0, 0), -- 15 minutos: gracia
      ('hours', '2026-12-15 18:00', '2026-12-15 18:15:59', 200, 800, 0, 0),
      ('hours', '2026-12-15 18:00', '2026-12-15 18:16', 200, 800, 0, 1), -- 16: ya no
      ('hours', '2026-12-15 18:00', '2026-12-15 18:20', 200, 800, 0, 1),
      ('hours', '2026-12-15 18:00', '2026-12-15 19:00', 200, 800, 0, 1),
      ('hours', '2026-12-15 18:00', '2026-12-15 19:05', 200, 800, 0, 2),
      ('hours', '2026-12-15 18:00', '2026-12-17 18:30', 200, 800, 0, 49), -- por horas no hay tope
      ('hours', '2026-12-15 18:00', '2026-12-15 19:05', null, 800, 0, 0),
      ('night', '2026-12-16 13:00', '2026-12-16 13:00', 300, 1800, 0, 0),
      ('night', '2026-12-16 13:00', '2026-12-16 13:15', 300, 1800, 0, 0),
      ('night', '2026-12-16 13:00', '2026-12-16 13:16', 300, 1800, 0, 1),
      ('night', '2026-12-16 13:00', '2026-12-16 14:30', 300, 1800, 0, 2),
      ('night', '2026-12-16 13:00', '2026-12-16 18:00', 300, 1800, 0, 5),
      ('night', '2026-12-16 13:00', '2026-12-16 18:30', 300, 1800, 1, 0),
      ('night', '2026-12-16 13:00', '2026-12-17 13:15', 300, 1800, 1, 0),
      ('night', '2026-12-16 13:00', '2026-12-17 13:16', 300, 1800, 1, 1),
      ('night', '2026-12-16 13:00', '2026-12-17 14:30', 300, 1800, 1, 2), -- las horas, desde la salida corrida
      ('night', '2026-12-16 13:00', '2026-12-19 13:05', 300, 1800, 3, 0),
      ('night', '2026-12-16 13:00', '2026-12-17 12:00', 50, 1800, 0, 23), -- recargo bajo: 23 horas no llegan a la noche
      ('night', '2026-12-16 13:00', '2026-12-17 12:01', 50, 1800, 1, 0),  -- la 24 sí
      ('night', '2026-12-16 13:00', '2026-12-17 13:00', 50, 1800, 1, 0),
      ('night', '2026-12-16 13:00', '2026-12-17 13:16', 50, 1800, 1, 1),
      ('night', '2026-12-16 13:00', '2026-12-19 13:05', 50, 1800, 3, 0),
      ('night', '2026-12-16 13:00', '2026-12-19 13:05', null, 1800, 0, 0), -- sin recargo
      ('night', '2026-12-16 13:00', '2026-12-17 03:00', 16.40, 246, 0, 14),
      ('night', '2026-12-16 13:00', '2026-12-17 04:00', 16.40, 246, 1, 0) -- 15 × 16.40 son 246 exactos
    ) t(kind, salida, ahora, extra, noche, noches, horas) loop
      select * into v2 from _hotel_extra(v.kind, (v.salida || '-04')::timestamptz, (v.ahora || '-04')::timestamptz, 15, v.extra,
                                       array_fill(v.noche::numeric, array[4])); -- las noches que vienen, todas iguales
      perform pg_temp.igual(v2.nights || ' noches, ' || v2.hours || ' horas', v.noches || ' noches, ' || v.horas || ' horas',
                            format('extra: %s sale %s, son %s, a %s', v.kind, v.salida, v.ahora, v.extra));
    end loop;
    insert into hot_resultado values ('E1 salida y tiempo extra', null);
  exception when others then
    insert into hot_resultado values ('E1 salida y tiempo extra', sqlerrm);
  end;
end $$;

-- E2. Entrada por noche y por horas, con todo lo que queda guardado. La misma habitación no
--     se da dos veces, ni por el estado ni por el índice. Lo que no se puede dar, con su
--     mensaje, y el módulo apagado no deja.
do $$
declare
  v_noche uuid;
  v_horas uuid;
  v_dia   date := (now() at time zone 'America/Santo_Domingo')::date;
  v_out   timestamptz;
begin
  begin
    perform pg_temp.vaciar();
    update hotel_rooms set status = 'dirty' where id = pg_temp.u('e143');
    update hotel_rooms set out_of_service_reason = 'Aire dañado' where id = pg_temp.u('e145');
    set local role authenticated;
    perform pg_temp.como(pg_temp.u('e1f2'));

    select id into v_noche from hotel_dar_entrada(pg_temp.u('e1b1'), pg_temp.u('e141'), pg_temp.u('e161'), 2,
      '{"name": " Ana Prueba ", "doc_type": "passport", "doc": "X1", "nationality": "Francia", "phone": "809", "plate": "A1",
        "companions": [{"name": "Beto ", "doc": ""}, {"name": " "}]}', pg_temp.u('e181'), ' Llega tarde ');
    v_out := (v_dia + case when (now() at time zone 'America/Santo_Domingo')::time < '06:00' then 1 else 2 end + time '13:00')
             at time zone 'America/Santo_Domingo';
    -- `price_fixed` es de la entrega 2: la miran F3 y F5.
    perform pg_temp.igual((select to_jsonb(s) - 'id' - 'created_at' - 'checked_in_at' - 'expected_out_at' - 'price_fixed' from hotel_stays s where id = v_noche),
      '{"company_id": "00000000-0000-0000-0000-00000000e1a0", "branch_id": "00000000-0000-0000-0000-00000000e1b1", "number": 1,
        "room_id": "00000000-0000-0000-0000-00000000e141", "rate_id": "00000000-0000-0000-0000-00000000e161", "rate_name": "Noche",
        "kind": "night", "unit_price": 1800, "extra_hour_price": 300, "charges_overtime": true, "checkout_time": "13:00:00",
        "status": "in_house", "checked_out_at": null, "guest_name": "Ana Prueba", "guest_doc_type": "passport", "guest_doc": "X1",
        "guest_nationality": "Francia", "guest_phone": "809", "guest_plate": "A1", "companions": [{"name": "Beto"}],
        "customer_id": "00000000-0000-0000-0000-00000000e181", "notes": "Llega tarde", "charging": null, "hold_at": null,
        "hold_until": null, "unpaid_amount": null, "closed_reason": null, "accepts_charges": true,
        "opened_by": "00000000-0000-0000-0000-00000000e1f2"}'::jsonb,
      'estadía por noche');
    perform pg_temp.igual((select jsonb_build_array(checked_in_at, expected_out_at) from hotel_stays where id = v_noche),
                          jsonb_build_array(now(), v_out), 'entrada y salida por noche');
    perform pg_temp.igual((select jsonb_agg(to_jsonb(c) - 'id' - 'created_at' - 'company_id' - 'branch_id' - 'reservation_id') from hotel_charges c where stay_id = v_noche),
      jsonb_build_array(jsonb_build_object('stay_id', v_noche, 'kind', 'lodging', 'rate_id', pg_temp.u('e161'),
        'product_id', (select product_id from hotel_rates where id = pg_temp.u('e161')), 'name', 'Noche', 'quantity', 2,
        'unit_price', 1800, 'from_at', now(), 'to_at', v_out, 'for_out_at', null, 'status', 'active', 'returned_value', 0,
        'created_by', pg_temp.u('e1f2'))), 'su cargo');
    perform pg_temp.igual((select status from hotel_rooms where id = pg_temp.u('e141')), 'occupied', '101 ocupada');

    -- Por horas no hace falta el huésped ni las noches.
    select id into v_horas from hotel_dar_entrada(pg_temp.u('e1b1'), pg_temp.u('e142'), pg_temp.u('e162'), null, null, null, null);
    perform pg_temp.igual((select jsonb_build_array(number, kind, unit_price, extra_hour_price, charges_overtime, expected_out_at, guest_name)
                             from hotel_stays where id = v_horas),
                          jsonb_build_array(2, 'hours', 800, 200, true, now() + interval '4 hours', null), 'estadía por horas');
    perform pg_temp.igual((select jsonb_build_array(name, quantity, unit_price, to_at) from hotel_charges where stay_id = v_horas),
                          jsonb_build_array('4 horas', 1, 800, now() + interval '4 hours'), 'cargo por horas');

    perform pg_temp.debe_fallar($q$select pg_temp.entrar('e141', 'e162')$q$, 'La habitación 101 está ocupada.');
    perform pg_temp.debe_fallar($q$select pg_temp.entrar('e143', 'e161', 1)$q$, 'La habitación 103 está por limpiar.');
    perform pg_temp.debe_fallar($q$select pg_temp.entrar('e145', 'e165', 1)$q$, 'La habitación 105 está fuera de servicio.');
    perform pg_temp.debe_fallar($q$select pg_temp.entrar('e151', 'e167', 1)$q$, 'Habitación no encontrada.');
    reset role;
    update hotel_rooms set status = 'ready' where id = pg_temp.u('e143');
    update hotel_rooms set out_of_service_reason = null where id = pg_temp.u('e145');
    -- La 101 marcada lista por error: la para el índice, con el mismo mensaje.
    update hotel_rooms set status = 'ready' where id = pg_temp.u('e141');
    set local role authenticated;
    perform pg_temp.debe_fallar($q$select pg_temp.entrar('e141', 'e162')$q$, 'La habitación 101 está ocupada.');
    perform pg_temp.debe_fallar(format($q$select hotel_cambiar_habitacion(%L, pg_temp.u('e141'), null, null, null)$q$, v_horas),
                                'La habitación 101 está ocupada.');
    reset role;
    perform pg_temp.debe_fallar(format($q$insert into hotel_stays (company_id, branch_id, number, room_id, rate_id, rate_name, kind, unit_price, checkout_time, expected_out_at)
      select company_id, branch_id, 99, room_id, rate_id, rate_name, kind, unit_price, checkout_time, expected_out_at from hotel_stays where id = %L$q$, v_noche),
      '%hotel_stays_room_in_house_uq%');
    set local role authenticated;

    -- La 103 está lista, pero…
    perform pg_temp.debe_fallar($q$select pg_temp.entrar('e143', 'e165', 1)$q$, 'Esa tarifa no es de este tipo de habitación.');
    perform pg_temp.debe_fallar($q$select pg_temp.entrar('e143', 'e167', 1)$q$, 'Tarifa no encontrada.');
    perform pg_temp.debe_fallar($q$select pg_temp.entrar('e143', 'e161', 0)$q$, 'Las noches van de 1 a 365.');
    perform pg_temp.debe_fallar($q$select pg_temp.entrar('e143', 'e161', 366)$q$, 'Las noches van de 1 a 365.');
    perform pg_temp.debe_fallar($q$select pg_temp.entrar('e143', 'e161')$q$, 'Las noches van de 1 a 365.');
    perform pg_temp.debe_fallar($q$select hotel_dar_entrada(pg_temp.u('e1b1'), pg_temp.u('e143'), pg_temp.u('e161'), 1,
      '{"name": "Solo nombre"}', null, null)$q$, 'Escribe el nombre y el documento del huésped.');
    perform pg_temp.debe_fallar($q$select hotel_dar_entrada(pg_temp.u('e1b1'), pg_temp.u('e143'), pg_temp.u('e162'), null,
      '{"doc_type": "licencia"}', null, null)$q$, 'Escoge el tipo de documento%');
    perform pg_temp.como(pg_temp.u('e1f4'));
    perform pg_temp.debe_fallar($q$select pg_temp.entrar('e143', 'e162')$q$, 'Tu rol no permite dar entrada.');
    perform pg_temp.como(pg_temp.u('e1f5'));
    perform pg_temp.debe_fallar($q$select pg_temp.entrar('e143', 'e162')$q$, 'Sucursal no encontrada.');
    -- …y en su sucursal la Segunda lleva su propia cuenta de números.
    perform pg_temp.igual((select number from hotel_dar_entrada(pg_temp.u('e1b2'), pg_temp.u('e151'), pg_temp.u('e167'), 1,
      '{"name": "Eva", "doc": "2"}', null, null)), 1, 'número en la Segunda');
    perform pg_temp.como(pg_temp.u('e2f1'));
    perform pg_temp.debe_fallar($q$select pg_temp.entrar('e143', 'e162')$q$, 'Sucursal no encontrada.');
    perform pg_temp.debe_fallar($q$select hotel_dar_entrada(pg_temp.u('e2b1'), pg_temp.u('e143'), pg_temp.u('e162'), null, null, null, null)$q$,
                                'El módulo de Hotel está apagado.');

    reset role;
    update hotel_settings set rents_hourly = false where branch_id = pg_temp.u('e1b1');
    update hotel_rates set is_active = false where id = pg_temp.u('e163');
    set local role authenticated;
    perform pg_temp.como(pg_temp.u('e1f2'));
    perform pg_temp.debe_fallar($q$select pg_temp.entrar('e143', 'e162')$q$, 'Esta sucursal no alquila por horas.');
    perform pg_temp.debe_fallar($q$select pg_temp.entrar('e143', 'e163')$q$, 'Tarifa no encontrada.');
    reset role;
    update hotel_settings set rents_hourly = true, rents_nightly = false where branch_id = pg_temp.u('e1b1');
    set local role authenticated;
    perform pg_temp.debe_fallar($q$select pg_temp.entrar('e143', 'e161', 1)$q$, 'Esta sucursal no alquila por noche.');
    reset role;
    update hotel_settings set rents_nightly = true where branch_id = pg_temp.u('e1b1');
    update hotel_rates set is_active = true where id = pg_temp.u('e163');
    perform pg_temp.igual((select status from hotel_rooms where id = pg_temp.u('e143')), 'ready', 'lo que falló no ocupó la 103');
    perform pg_temp.igual((select count(*)::int from hotel_stays where branch_id = pg_temp.u('e1b1')), 2, 'ni dejó estadías');
    perform pg_temp.vaciar();
    insert into hot_resultado values ('E2 dar entrada', null);
  exception when others then
    insert into hot_resultado values ('E2 dar entrada', sqlerrm);
  end;
end $$;

-- E3. Tiempo extra por horas: 800 y la hora a 200. Correr el reloj dos veces no suma dos
--     veces; la hora que sigue va al mismo cargo. Con el aguante vivo se para, y solo un
--     cambio de verdad suelta el cobro a medias.
do $$
declare v uuid;
begin
  begin
    perform pg_temp.vaciar();
    set local role authenticated;
    perform pg_temp.como(pg_temp.u('e1f2'));
    v := pg_temp.entrar('e142', 'e162');
    perform pg_temp.igual(pg_temp.corre(v), 800::numeric, 'recién entrada');
    reset role;
    update hotel_stays set charging = '[]' where id = v;
    set local role authenticated;
    perform pg_temp.vencer(v, '15 minutes');
    perform pg_temp.igual(pg_temp.corre(v), 800::numeric, 'a los 15 minutos');
    perform pg_temp.igual((select charging from hotel_stays where id = v), '[]'::jsonb, 'sin cambios, el cobro a medias sigue');

    -- Pagando desde los 10 minutos: a los 20 todavía no suma; vencido el aguante, sí.
    perform pg_temp.vencer(v, '20 minutes');
    reset role;
    update hotel_stays set hold_at = now() - interval '10 minutes', hold_until = now() where id = v;
    perform pg_temp.igual(_hotel_correr(v), now() - interval '10 minutes', 'la hora del aguante');
    perform pg_temp.igual(_hotel_valor(v), 800::numeric, 'aguantada');
    update hotel_stays set hold_until = now() - interval '1 second' where id = v;
    perform pg_temp.igual(_hotel_correr(v), now(), 'sin aguante, ahora');
    set local role authenticated;
    perform pg_temp.igual(pg_temp.corre(v), 1000::numeric, 'a los 20 minutos');
    perform pg_temp.igual(pg_temp.corre(v), 1000::numeric, 'otra vez');
    perform pg_temp.igual((select charging from hotel_stays where id = v), null::jsonb, 'el cobro a medias se soltó');
    perform pg_temp.igual((select jsonb_build_array(c.name, c.quantity, c.unit_price, c.for_out_at = s.expected_out_at,
                                                    c.from_at = s.expected_out_at, c.to_at = s.expected_out_at + interval '1 hour')
                             from hotel_charges c join hotel_stays s on s.id = c.stay_id where c.stay_id = v and c.kind = 'extra'),
                          '["Hora extra", 1, 200, true, true, true]'::jsonb, 'el cargo extra');

    perform pg_temp.vencer(v, '65 minutes');
    perform pg_temp.igual(pg_temp.corre(v), 1200::numeric, 'a los 65 minutos');
    perform pg_temp.igual(pg_temp.cargos(v, 'extra'), '1 de 2', 'en el mismo cargo');
    perform pg_temp.igual((select count(*)::int from hotel_log where stay_id = v), 0, 'el reloj no escribe en la bitácora');
    perform pg_temp.vaciar();
    reset role;
    insert into hot_resultado values ('E3 extra por horas', null);
  exception when others then
    insert into hot_resultado values ('E3 extra por horas', sqlerrm);
  end;
end $$;

-- E4. Por noche: 1,800 y 300 la hora de recargo. A la hora y media, +600. A las 5 y media
--     las horas valen una noche: una más, la salida corre un día y no queda recargo. Y quien
--     se queda tres días paga tres noches.
do $$
declare
  v     uuid;
  v_out timestamptz;
begin
  begin
    perform pg_temp.vaciar();
    set local role authenticated;
    perform pg_temp.como(pg_temp.u('e1f2'));
    v := pg_temp.entrar('e141', 'e161', 1);
    perform pg_temp.vencer(v, '1 hour 30 minutes');
    perform pg_temp.igual(pg_temp.corre(v), 2400::numeric, 'a la hora y media');
    perform pg_temp.igual((select name from hotel_charges where stay_id = v and kind = 'extra'), 'Salida tarde', 'se llama');

    perform pg_temp.vencer(v, '5 hours 30 minutes');
    select expected_out_at into v_out from hotel_stays where id = v;
    perform pg_temp.igual(pg_temp.corre(v), 3600::numeric, 'a las 5 horas y media');
    perform pg_temp.igual((select expected_out_at from hotel_stays where id = v), v_out + interval '24 hours', 'la salida corre un día');
    perform pg_temp.igual(pg_temp.cargos(v, 'extra'), '0 de 0', 'sin recargo activo');
    perform pg_temp.igual(pg_temp.cargos(v, 'lodging'), '1 de 2', 'la noche va al mismo cargo');
    perform pg_temp.igual((select c.to_at = s.expected_out_at from hotel_charges c join hotel_stays s on s.id = c.stay_id
                            where c.stay_id = v and c.kind = 'lodging'), true, 'que llega hasta la salida nueva');

    -- 72 horas y 5 minutos después de esa salida: tres noches más. Y un día y hora y media
    -- después de la última: una noche y dos horas de recargo.
    perform pg_temp.vencer(v, '72 hours 5 minutes');
    perform pg_temp.igual(pg_temp.corre(v), (5 * 1800)::numeric, 'tres días de más');
    perform pg_temp.vencer(v, '25 hours 30 minutes');
    perform pg_temp.igual(pg_temp.corre(v), (6 * 1800 + 2 * 300)::numeric, 'una noche y dos horas');
    perform pg_temp.igual(pg_temp.corre(v), (6 * 1800 + 2 * 300)::numeric, 'otra vez');
    perform pg_temp.vaciar();
    reset role;
    insert into hot_resultado values ('E4 extra por noche', null);
  exception when others then
    insert into hot_resultado values ('E4 extra por noche', sqlerrm);
  end;
end $$;

-- E5. Lo perdonado no renace: en la misma hora no vuelve, y una hora después solo se suma la
--     nueva.
do $$
declare v uuid;
begin
  begin
    perform pg_temp.vaciar();
    set local role authenticated;
    perform pg_temp.como(pg_temp.u('e1f3'));
    v := pg_temp.entrar('e142', 'e162');
    perform pg_temp.debe_fallar(format('select hotel_perdonar_extra(%L, %L)', v, 'Nada'), 'No hay tiempo extra por perdonar.');
    perform pg_temp.vencer(v, '20 minutes');
    perform hotel_perdonar_extra(v, 'Cortesía'); -- corre el reloj primero: la hora ya se debía
    perform pg_temp.igual(pg_temp.corre(v), 800::numeric, 'perdonada');
    perform pg_temp.vencer(v, '60 minutes');
    perform pg_temp.igual(pg_temp.corre(v), 800::numeric, 'en la misma hora no renace');
    perform pg_temp.vencer(v, '65 minutes');
    perform pg_temp.igual(pg_temp.corre(v), 1000::numeric, 'solo la hora nueva');
    perform pg_temp.igual((select jsonb_agg(jsonb_build_array(status, quantity) order by status) from hotel_charges where stay_id = v and kind = 'extra'),
                          '[["active", 1], ["waived", 1]]'::jsonb, 'una perdonada y una por cobrar');
    perform pg_temp.vaciar();
    reset role;
    insert into hot_resultado values ('E5 perdonar no renace', null);
  exception when others then
    insert into hot_resultado values ('E5 perdonar no renace', sqlerrm);
  end;
end $$;

-- E6. Lo que baja la cuenta pide el permiso «anular y perdonar» y un motivo, por cualquiera
--     de los caminos; lo que la sube, no. Y queda en la bitácora con el antes y el después.
do $$
declare
  v_noche uuid;
  v_horas uuid;
  v_agua  uuid;
  v_sql   text;
  v_out   timestamptz;
begin
  begin
    perform pg_temp.vaciar();
    set local role authenticated;
    perform pg_temp.como(pg_temp.u('e1f2'));
    v_noche := pg_temp.entrar('e141', 'e161', 3);
    v_horas := pg_temp.entrar('e142', 'e162');
    perform hotel_agregar_producto(v_noche, pg_temp.u('e171'), 2);
    select id into v_agua from hotel_charges where stay_id = v_noche and kind = 'product';
    select expected_out_at into v_out from hotel_stays where id = v_noche;
    perform pg_temp.vencer(v_horas, '20 minutes');

    foreach v_sql in array array[
      format('select hotel_quitar_noches(%L, 1, %%L)', v_noche),
      format('select hotel_cambiar_precio(%L, 1799.99, %%L)', v_noche),
      format('select hotel_cambiar_tarifa(%L, pg_temp.u(''e161''), 2, %%L)', v_noche),
      format('select hotel_cambiar_tarifa(%L, pg_temp.u(''e162''), null, %%L)', v_noche),
      format('select hotel_cambiar_habitacion(%L, pg_temp.u(''e145''), pg_temp.u(''e166''), null, %%L)', v_noche),
      format('select hotel_quitar_cargo(%L, %%L)', v_agua),
      format('select hotel_perdonar_extra(%L, %%L)', v_horas)
    ] loop
      perform pg_temp.como(pg_temp.u('e1f2'));
      perform pg_temp.debe_fallar(format(v_sql, 'Con motivo'), 'Bajar la cuenta pide el permiso de anular y perdonar.');
      perform pg_temp.como(pg_temp.u('e1f3'));
      perform pg_temp.debe_fallar(format(v_sql, null), 'Escribe el motivo.');
      perform pg_temp.debe_fallar(format(v_sql, '  '), 'Escribe el motivo.');
    end loop;
    perform pg_temp.igual((select count(*)::int from hotel_log), 0, 'lo rechazado no dejó rastro');
    perform pg_temp.igual((select string_agg(status, ', ' order by name) from hotel_rooms where id in (pg_temp.u('e141'), pg_temp.u('e142'), pg_temp.u('e145'))),
                          'occupied, occupied, ready', 'ni movió habitaciones');

    -- La encargada, con motivo.
    perform hotel_quitar_noches(v_noche, 1, ' Se va antes ');
    perform hotel_cambiar_precio(v_noche, 1500, 'Descuento');
    perform hotel_quitar_cargo(v_agua, 'Se equivocaron');
    perform hotel_perdonar_extra(v_horas, 'Cortesía');
    perform pg_temp.igual((select jsonb_agg(jsonb_build_array(action, is_reduction, amount_before, amount_after, reason, details - 'charge_id', user_id) order by amount_before desc)
                             from hotel_log),
      jsonb_build_array(
        jsonb_build_array('remove_nights', true, 5500, 3700, 'Se va antes',
          '{"nights": 1, "from_rate": "Noche", "from_price": 1800, "from_nights": 3}'::jsonb, pg_temp.u('e1f3')),
        jsonb_build_array('change_price', true, 3700, 3100, 'Descuento',
          '{"to_price": 1500, "from_rate": "Noche", "from_price": 1800, "from_nights": 2}'::jsonb, pg_temp.u('e1f3')),
        jsonb_build_array('remove_charge', true, 3100, 3000, 'Se equivocaron', '{"name": "Agua", "quantity": 2, "unit_price": 50}'::jsonb, pg_temp.u('e1f3')),
        jsonb_build_array('waive_extra', true, 1000, 800, 'Cortesía', '{"hours": 1}'::jsonb, pg_temp.u('e1f3'))), 'bitácora');
    perform pg_temp.igual((select expected_out_at from hotel_stays where id = v_noche), v_out - interval '24 hours', 'la salida volvió un día');
    perform pg_temp.debe_fallar(format('select hotel_quitar_noches(%L, 2, %L)', v_noche, 'Todas'), 'Tiene que quedar al menos una noche%');
    perform pg_temp.debe_fallar(format('select hotel_quitar_noches(%L, 1, %L)', v_horas, 'x'), 'Esta estadía es por horas%');
    perform pg_temp.debe_fallar(format('select hotel_quitar_cargo(%L, %L)', v_agua, 'x'), 'Ese cargo ya no está en la cuenta.');
    perform pg_temp.debe_fallar(format('select hotel_quitar_cargo(%L, %L)', (select id from hotel_charges where stay_id = v_noche and kind = 'lodging'), 'x'),
                                'Aquí solo se quitan productos%');

    -- Recepción sube: de «4 horas» a «Noche» (800 → 1,800), sin motivo. Y el precio, hacia arriba.
    perform pg_temp.vaciar();
    perform pg_temp.como(pg_temp.u('e1f2'));
    v_horas := pg_temp.entrar('e142', 'e162');
    perform hotel_cambiar_tarifa(v_horas, pg_temp.u('e161'), 1, null);
    perform pg_temp.igual((select jsonb_build_array(rate_id, rate_name, kind, unit_price, extra_hour_price, charges_overtime, expected_out_at > now())
                             from hotel_stays where id = v_horas),
                          jsonb_build_array(pg_temp.u('e161'), 'Noche', 'night', 1800, 300, true, true), 'la tarifa nueva');
    perform pg_temp.igual(pg_temp.corre(v_horas), 1800::numeric, 'de 4 horas a Noche');
    perform pg_temp.igual(pg_temp.cargos(v_horas, 'lodging'), '1 de 1', 'un solo cargo de habitación');
    perform hotel_cambiar_precio(v_horas, 1900, null);
    perform pg_temp.igual((select jsonb_agg(jsonb_build_array(action, is_reduction, amount_before, amount_after) order by amount_before) from hotel_log),
                          '[["change_rate", false, 800, 1800], ["change_price", false, 1800, 1900]]'::jsonb, 'también queda anotado');
    perform pg_temp.debe_fallar(format('select hotel_cambiar_precio(%L, null, null)', v_horas), 'Escribe el precio.');
    perform pg_temp.debe_fallar(format('select hotel_cambiar_precio(%L, -1, null)', v_horas), 'El precio no puede ser negativo.');
    -- Una cuenta en NaN no «baja» nunca: se podría rebajar sin permiso.
    perform pg_temp.debe_fallar(format('select hotel_cambiar_precio(%L, %L, null)', v_horas, 'NaN'), 'Escribe el precio.');
    -- De regreso a «4 horas» ya es bajar.
    perform pg_temp.debe_fallar(format('select hotel_cambiar_tarifa(%L, pg_temp.u(''e162''), null, %L)', v_horas, 'Se arrepintió'),
                                'Bajar la cuenta pide el permiso de anular y perdonar.');
    perform pg_temp.vaciar();
    reset role;
    insert into hot_resultado values ('E6 bajar la cuenta', null);
  exception when others then
    insert into hot_resultado values ('E6 bajar la cuenta', sqlerrm);
  end;
end $$;

-- E7. Cambiar de habitación: la vieja por limpiar, la nueva ocupada y la misma cuenta. A una
--     que no está lista, no. Con tarifa nueva es además un cambio de tarifa, del tipo de la
--     habitación a la que va.
do $$
declare
  v  uuid;
  v2 uuid;
begin
  begin
    perform pg_temp.vaciar();
    set local role authenticated;
    perform pg_temp.como(pg_temp.u('e1f2'));
    v := pg_temp.entrar('e141', 'e161', 2);
    v2 := pg_temp.entrar('e142', 'e162');
    perform hotel_marcar_habitacion(pg_temp.u('e143'), false);
    perform pg_temp.debe_fallar(format($q$select hotel_cambiar_habitacion(%L, pg_temp.u('e141'), null, null, null)$q$, v), 'El huésped ya está en esa habitación.');
    perform pg_temp.debe_fallar(format($q$select hotel_cambiar_habitacion(%L, pg_temp.u('e142'), null, null, null)$q$, v), 'La habitación 102 está ocupada.');
    perform pg_temp.debe_fallar(format($q$select hotel_cambiar_habitacion(%L, pg_temp.u('e143'), null, null, null)$q$, v), 'La habitación 103 está por limpiar.');
    perform pg_temp.debe_fallar(format($q$select hotel_cambiar_habitacion(%L, pg_temp.u('e151'), null, null, null)$q$, v), 'Habitación no encontrada.');
    perform hotel_marcar_habitacion(pg_temp.u('e143'), true);

    perform hotel_cambiar_habitacion(v, pg_temp.u('e143'), null, null, null);
    perform pg_temp.igual((select string_agg(name || ' ' || status, ', ' order by name) from hotel_rooms where id in (pg_temp.u('e141'), pg_temp.u('e142'), pg_temp.u('e143'))),
                          '101 dirty, 102 occupied, 103 occupied', 'las habitaciones');
    perform pg_temp.igual((select room_id from hotel_stays where id = v), pg_temp.u('e143'), 'se mudó');
    perform pg_temp.igual(pg_temp.corre(v), 3600::numeric, 'la misma cuenta');
    perform pg_temp.igual((select jsonb_agg(jsonb_build_array(action, is_reduction, amount_before, amount_after, details)) from hotel_log where stay_id = v),
                          '[["change_room", false, 3600, 3600, {"from_room": "101", "to_room": "103"}]]'::jsonb, 'anotado');

    -- A la 105 con tarifa: solo una de «Cabaña», y sin bajar la cuenta.
    perform pg_temp.debe_fallar(format($q$select hotel_cambiar_habitacion(%L, pg_temp.u('e145'), pg_temp.u('e161'), 2, null)$q$, v),
                                'Esa tarifa no es de este tipo de habitación.');
    perform pg_temp.debe_fallar(format($q$select hotel_cambiar_habitacion(%L, pg_temp.u('e145'), pg_temp.u('e166'), null, 'x')$q$, v),
                                'Bajar la cuenta pide el permiso de anular y perdonar.');
    perform hotel_cambiar_habitacion(v, pg_temp.u('e145'), pg_temp.u('e165'), 2, null);
    perform pg_temp.igual(pg_temp.corre(v), 5000::numeric, 'dos noches de Cabaña');
    perform pg_temp.igual((select jsonb_build_array(room_id, rate_id, unit_price, extra_hour_price) from hotel_stays where id = v),
                          jsonb_build_array(pg_temp.u('e145'), pg_temp.u('e165'), 2500, null), 'tarifa y habitación');
    perform pg_temp.igual((select details from hotel_log where stay_id = v and amount_after = 5000),
                          '{"from_room": "103", "from_rate": "Noche", "from_price": 1800, "from_nights": 2,
                            "to_room": "105", "to_rate": "Noche", "to_price": 2500, "to_nights": 2}'::jsonb, 'un solo apunte con todo');
    -- En «Cabaña» ya no vale una tarifa de «Sencilla».
    perform pg_temp.debe_fallar(format($q$select hotel_cambiar_tarifa(%L, pg_temp.u('e161'), 5, null)$q$, v), 'Esa tarifa no es de este tipo de habitación.');

    -- Sin limpieza, la que deja queda lista.
    reset role;
    update hotel_settings set housekeeping = false where branch_id = pg_temp.u('e1b1');
    update hotel_rooms set status = 'ready' where id = pg_temp.u('e143');
    set local role authenticated;
    perform hotel_cambiar_habitacion(v2, pg_temp.u('e143'), null, null, null);
    perform pg_temp.igual((select status from hotel_rooms where id = pg_temp.u('e142')), 'ready', 'sin limpieza queda lista');
    perform pg_temp.vaciar();
    reset role;
    insert into hot_resultado values ('E7 cambiar de habitación', null);
  exception when others then
    insert into hot_resultado values ('E7 cambiar de habitación', sqlerrm);
  end;
end $$;

-- E8. Productos: quedan 3 aguas. Dos en una cuenta y dos en otra no alcanzan. Solo entra lo
--     que se puede vender suelto en la sucursal; un ingrediente de receta, aunque no alcance.
--     Un teléfono en la casilla de la cantidad no entra; lo que sí entra siempre se puede quitar.
do $$
declare
  v  uuid;
  v2 uuid;
begin
  begin
    perform pg_temp.vaciar();
    set local role authenticated;
    perform pg_temp.como(pg_temp.u('e1f2'));
    v := pg_temp.entrar('e141', 'e161', 1);
    v2 := pg_temp.entrar('e142', 'e162');
    reset role;
    update hotel_stays set charging = '[]' where id = v;
    set local role authenticated;
    perform hotel_agregar_producto(v, pg_temp.u('e171'), 2);
    perform pg_temp.igual((select charging from hotel_stays where id = v), null::jsonb, 'suelta el cobro a medias');
    perform pg_temp.igual((select jsonb_build_array(name, quantity, unit_price, rate_id, from_at, created_by) from hotel_charges where stay_id = v and kind = 'product'),
                          jsonb_build_array('Agua', 2, 50, null, null, pg_temp.u('e1f2')), 'su cargo');
    perform pg_temp.debe_fallar(format($q$select hotel_agregar_producto(%L, pg_temp.u('e171'), 2)$q$, v2), 'Solo queda 1 de «Agua».');
    perform hotel_agregar_producto(v2, pg_temp.u('e171'), 1);
    perform pg_temp.debe_fallar(format($q$select hotel_agregar_producto(%L, pg_temp.u('e171'), 1)$q$, v), 'Ya no queda «Agua».');
    perform pg_temp.igual((select stock from products where id = pg_temp.u('e171')), 3::numeric, 'las existencias bajan al cobrar');
    perform pg_temp.igual(pg_temp.corre(v), 1900::numeric, 'la cuenta');

    perform hotel_agregar_producto(v, pg_temp.u('e172'), 4.5);
    perform hotel_agregar_producto(v, pg_temp.u('e177'), 5);
    perform pg_temp.igual(pg_temp.corre(v), (1900 + 112.5 + 25)::numeric, 'toallas sin existencias y limones de receta');
    perform pg_temp.debe_fallar(format($q$select hotel_agregar_producto(%L, pg_temp.u('e173'), 1)$q$, v), '«Caja de agua» no se vende suelto.');
    perform pg_temp.debe_fallar(format($q$select hotel_agregar_producto(%L, pg_temp.u('e174'), 1)$q$, v), '«Passola» es un vehículo%');
    perform pg_temp.debe_fallar(format($q$select hotel_agregar_producto(%L, pg_temp.u('e175'), 1)$q$, v), '«Jabón viejo» está archivado.');
    perform pg_temp.debe_fallar(format($q$select hotel_agregar_producto(%L, pg_temp.u('e176'), 1)$q$, v), 'Producto no encontrado.');
    perform pg_temp.debe_fallar(format($q$select hotel_agregar_producto(%L, pg_temp.u('e193'), 1)$q$, v), '«Sencilla · 8 horas» es una tarifa%');
    perform pg_temp.debe_fallar(format($q$select hotel_agregar_producto(%L, pg_temp.u('e172'), 0)$q$, v), 'La cantidad debe ser mayor que cero.');
    perform pg_temp.debe_fallar(format($q$select hotel_agregar_producto(%L, pg_temp.u('e172'), 'NaN')$q$, v), 'La cantidad debe ser mayor que cero.');
    perform pg_temp.debe_fallar(format($q$select hotel_agregar_producto(%L, pg_temp.u('e172'), 0.125)$q$, v), 'La DGII acepta 2 decimales en la cantidad.');
    perform pg_temp.debe_fallar(format($q$select hotel_agregar_producto(%L, pg_temp.u('e172'), 8095551234)$q$, v2), 'La cantidad máxima es 9,999.');
    perform pg_temp.debe_fallar(format($q$select hotel_agregar_producto(%L, pg_temp.u('e172'), 9999.01)$q$, v2), 'La cantidad máxima es 9,999.');
    perform hotel_agregar_producto(v2, pg_temp.u('e172'), 9999);
    perform pg_temp.igual(pg_temp.corre(v2), (850 + 9999 * 25)::numeric, 'el tope entra');
    perform pg_temp.como(pg_temp.u('e1f3'));
    perform hotel_quitar_cargo((select id from hotel_charges where stay_id = v2 and quantity = 9999), 'Se equivocaron');
    perform pg_temp.igual(pg_temp.corre(v2), 850::numeric, 'y se quita');
    perform pg_temp.vaciar();
    reset role;
    insert into hot_resultado values ('E8 productos', null);
  exception when others then
    insert into hot_resultado values ('E8 productos', sqlerrm);
  end;
end $$;

-- E9. Agregar tiempo no cobra dos veces el rato que ya corrió. Por horas: la salida nueva
--     cuenta desde las horas extra ya contadas (también las perdonadas). Por noche: la noche
--     reemplaza al recargo.
do $$
declare
  v     uuid;
  v_out timestamptz;
begin
  begin
    perform pg_temp.vaciar();
    set local role authenticated;
    perform pg_temp.como(pg_temp.u('e1f2'));
    -- Sale a las 6:00, son las 6:20: una extra. Dos horas más: sale a las 9:00.
    v := pg_temp.entrar('e142', 'e162');
    perform pg_temp.vencer(v, '20 minutes');
    select expected_out_at into v_out from hotel_stays where id = v;
    perform hotel_agregar_horas(v, 2);
    perform pg_temp.igual((select expected_out_at from hotel_stays where id = v), v_out + interval '3 hours', 'salida a las 9:00');
    perform pg_temp.igual(pg_temp.corre(v), (800 + 200 + 400)::numeric, 'una extra y dos horas');
    perform pg_temp.igual((select jsonb_agg(jsonb_build_array(quantity, for_out_at = v_out, from_at = v_out, to_at - from_at) order by from_at) from hotel_charges where stay_id = v and kind = 'extra'),
                          '[[1, true, true, "01:00:00"], [2, null, false, "02:00:00"]]'::jsonb, 'la del reloj y la agregada');
    perform pg_temp.igual((select jsonb_agg(jsonb_build_array(action, is_reduction, amount_before, amount_after, details)) from hotel_log where stay_id = v),
                          '[["add_hours", false, 1000, 1400, {"hours": 2}]]'::jsonb, 'anotado');
    -- A las 9:20, otra del reloj, en su propio cargo.
    perform pg_temp.vencer(v, '20 minutes');
    perform pg_temp.igual(pg_temp.corre(v), 1600::numeric, 'a las 9:20');
    perform pg_temp.igual(pg_temp.cargos(v, 'extra'), '3 de 4', 'tres cargos, cuatro horas');
    perform pg_temp.debe_fallar(format('select hotel_agregar_horas(%L, 0)', v), 'Las horas van de 1 a 365.');
    perform pg_temp.debe_fallar(format('select hotel_agregar_horas(%L, 366)', v), 'Las horas van de 1 a 365.');
    perform pg_temp.debe_fallar(format('select hotel_agregar_noches(%L, 1)', v), 'Esta estadía es por horas%');

    -- Perdonada la primera, la que se agrega sigue desde ahí.
    perform pg_temp.vaciar();
    v := pg_temp.entrar('e142', 'e162');
    perform pg_temp.vencer(v, '20 minutes');
    select expected_out_at into v_out from hotel_stays where id = v;
    perform pg_temp.como(pg_temp.u('e1f3'));
    perform hotel_perdonar_extra(v, 'Cortesía');
    perform pg_temp.como(pg_temp.u('e1f2'));
    perform hotel_agregar_horas(v, 1);
    perform pg_temp.igual((select expected_out_at from hotel_stays where id = v), v_out + interval '2 hours', 'desde la hora perdonada');
    perform pg_temp.igual(pg_temp.corre(v), 1000::numeric, 'y se paga solo la agregada');

    -- Sin precio de hora extra no se alarga.
    v := pg_temp.entrar('e141', 'e164');
    perform pg_temp.debe_fallar(format('select hotel_agregar_horas(%L, 1)', v), 'Esta tarifa no tiene hora extra. Cambia la tarifa.');

    -- Por noche, con dos horas de recargo: una noche más son 3,600, no 4,200.
    v := pg_temp.entrar('e143', 'e161', 1);
    perform pg_temp.vencer(v, '1 hour 30 minutes');
    perform pg_temp.igual(pg_temp.corre(v), 2400::numeric, 'con recargo');
    select expected_out_at into v_out from hotel_stays where id = v;
    perform hotel_agregar_noches(v, 1);
    perform pg_temp.igual(pg_temp.corre(v), 3600::numeric, 'la noche reemplaza al recargo');
    perform pg_temp.igual((select expected_out_at from hotel_stays where id = v), v_out + interval '24 hours', 'sale mañana');
    perform pg_temp.igual((select jsonb_agg(jsonb_build_array(action, is_reduction, amount_before, amount_after, details)) from hotel_log where stay_id = v),
                          '[["add_nights", false, 2400, 3600, {"nights": 1}]]'::jsonb, 'anotado');
    perform pg_temp.debe_fallar(format('select hotel_agregar_noches(%L, 0)', v), 'Las noches van de 1 a 365.');
    perform pg_temp.debe_fallar(format('select hotel_agregar_horas(%L, 1)', v), 'Esta estadía es por noche%');
    perform pg_temp.vaciar();
    reset role;
    insert into hot_resultado values ('E9 agregar horas y noches', null);
  exception when others then
    insert into hot_resultado values ('E9 agregar horas y noches', sqlerrm);
  end;
end $$;

-- E10. Con los interruptores apagados el reloj no suma nada, pero recepción sí puede agregar.
--      Encenderlos después no le cobra de golpe a quien ya estaba; a una estadía nueva sí.
do $$
declare
  v_horas uuid;
  v_noche uuid;
  v       uuid;
begin
  begin
    perform pg_temp.vaciar();
    update hotel_settings set overtime_hourly = false, overtime_nightly = false where branch_id = pg_temp.u('e1b1');
    set local role authenticated;
    perform pg_temp.como(pg_temp.u('e1f2'));
    v_horas := pg_temp.entrar('e142', 'e162');
    v_noche := pg_temp.entrar('e141', 'e161', 1);
    perform pg_temp.vencer(v_horas, '3 hours');
    perform pg_temp.vencer(v_noche, '72 hours');
    perform pg_temp.igual(pg_temp.corre(v_horas), 800::numeric, 'por horas, pasada 3 horas');
    perform pg_temp.igual(pg_temp.corre(v_noche), 1800::numeric, 'por noche, pasada 3 días');
    perform pg_temp.igual((select count(*)::int from hotel_charges), 2, 'no nació ningún cargo');
    perform pg_temp.igual((select count(*)::int from hotel_stays where charges_overtime), 0, 'congelado apagado');

    perform hotel_agregar_horas(v_horas, 1);
    perform pg_temp.igual(pg_temp.corre(v_horas), 1000::numeric, 'una hora a mano');
    perform hotel_agregar_noches(v_noche, 3);
    perform pg_temp.igual(pg_temp.corre(v_noche), 7200::numeric, 'tres noches a mano');

    reset role;
    update hotel_settings set overtime_hourly = true, overtime_nightly = true where branch_id = pg_temp.u('e1b1');
    set local role authenticated;
    perform pg_temp.vencer(v_noche, '2 hours');
    perform pg_temp.igual(pg_temp.corre(v_horas), 1000::numeric, 'encendido después, a la de horas no');
    perform pg_temp.igual(pg_temp.corre(v_noche), 7200::numeric, 'ni a la de noche');
    v := pg_temp.entrar('e143', 'e162');
    perform pg_temp.vencer(v, '3 hours');
    perform pg_temp.igual(pg_temp.corre(v), 1400::numeric, 'a una nueva sí');

    -- Al cambiar de tarifa se vuelve a leer, y cada forma tiene el suyo.
    reset role;
    update hotel_settings set overtime_nightly = false where branch_id = pg_temp.u('e1b1');
    set local role authenticated;
    perform hotel_cambiar_tarifa(v, pg_temp.u('e161'), 1, null);
    perform pg_temp.igual((select charges_overtime from hotel_stays where id = v), false, 'de horas a noche, apagado');
    perform hotel_cambiar_tarifa(v_horas, pg_temp.u('e163'), null, null);
    perform pg_temp.igual((select charges_overtime from hotel_stays where id = v_horas), true, 'a otra por horas, encendido');
    perform pg_temp.vaciar();
    reset role;
    insert into hot_resultado values ('E10 interruptores apagados', null);
  exception when others then
    insert into hot_resultado values ('E10 interruptores apagados', sqlerrm);
  end;
end $$;

-- E11. Limpieza, la otra sucursal y la otra empresa no ven estadías, cargos ni bitácora, y
--      ninguna RPC les deja tocarlos. Por tabla no escribe nadie, ni el administrador.
do $$
declare
  v       uuid;
  v_cargo uuid;
  v_user  uuid;
  v_tabla text;
  v_sql   text;
  v_n     int;
  v_rpc   text[];
begin
  begin
    perform pg_temp.vaciar();
    set local role authenticated;
    perform pg_temp.como(pg_temp.u('e1f2'));
    v := pg_temp.entrar('e141', 'e161', 1);
    perform hotel_agregar_noches(v, 1);
    perform hotel_agregar_producto(v, pg_temp.u('e172'), 1);
    select id into v_cargo from hotel_charges where stay_id = v and kind = 'product';
    v_rpc := array[
      format('select hotel_guardar_huesped(%L, ''{"name": "Otro", "doc": "9"}'', null, null)', v),
      format('select hotel_agregar_noches(%L, 1)', v),
      format('select hotel_agregar_horas(%L, 1)', v),
      format('select hotel_quitar_noches(%L, 1, ''x'')', v),
      format('select hotel_cambiar_tarifa(%L, pg_temp.u(''e161''), 3, ''x'')', v),
      format('select hotel_cambiar_habitacion(%L, pg_temp.u(''e143''), null, null, ''x'')', v),
      format('select hotel_cambiar_precio(%L, 9000, ''x'')', v),
      format('select hotel_agregar_producto(%L, pg_temp.u(''e172''), 1)', v),
      format('select hotel_quitar_cargo(%L, ''x'')', v_cargo),
      format('select hotel_perdonar_extra(%L, ''x'')', v),
      format('select hotel_anular_estadia(%L, ''x'')', v)];

    foreach v_tabla in array array['hotel_stays', 'hotel_charges', 'hotel_log'] loop
      foreach v_user in array array[pg_temp.u('e1f1'), pg_temp.u('e1f2'), pg_temp.u('e1f4'), pg_temp.u('e1f5'), pg_temp.u('e1f6'), pg_temp.u('e2f1')] loop
        perform pg_temp.como(v_user);
        execute format('select count(*)::int from %I', v_tabla) into v_n;
        perform pg_temp.igual(v_n > 0, v_user in (pg_temp.u('e1f1'), pg_temp.u('e1f2')), format('%s ve %s', right(v_user::text, 4), v_tabla));
      end loop;
      perform pg_temp.como(pg_temp.u('e1f1'));
      perform pg_temp.debe_fallar(format('insert into %I select * from %I', v_tabla, v_tabla), '%permission denied%');
      perform pg_temp.debe_fallar(format('update %I set branch_id = branch_id', v_tabla), '%permission denied%');
      perform pg_temp.debe_fallar(format('delete from %I', v_tabla), '%permission denied%');
    end loop;

    foreach v_sql in array v_rpc loop
      foreach v_user in array array[pg_temp.u('e1f5'), pg_temp.u('e2f1')] loop
        perform pg_temp.como(v_user);
        perform pg_temp.debe_fallar(v_sql, case when v_sql like '%quitar_cargo%' then 'Cargo no encontrado.' else 'Estadía no encontrada.' end);
      end loop;
      perform pg_temp.como(pg_temp.u('e1f4'));
      perform pg_temp.debe_fallar(v_sql, case when v_sql like '%anular%' then 'Esto pide el permiso de anular y perdonar.' else 'Tu rol no permite cambiar estadías.' end);
    end loop;
    perform pg_temp.igual(pg_temp.corre(v), 3625::numeric, 'nadie tocó la cuenta');
    reset role;
    -- Las de la entrega 1; las de la 2 las mira R9.
    perform pg_temp.igual((select string_agg(tablename, ', ' order by tablename) from pg_publication_tables
                            where pubname = 'supabase_realtime' and schemaname = 'public'
                              and tablename in ('hotel_charges', 'hotel_log', 'hotel_rooms', 'hotel_stays')),
                          'hotel_charges, hotel_rooms, hotel_stays', 'en vivo');
    perform pg_temp.vaciar();
    insert into hot_resultado values ('E11 quién ve y quién toca', null);
  exception when others then
    insert into hot_resultado values ('E11 quién ve y quién toca', sqlerrm);
  end;
end $$;

-- E12. Lo que está en una venta viva no se toca: el reloj y las noches siguen en cargos
--      nuevos, perdonar deja lo cobrado, y ni el producto se quita ni la estadía se anula. Lo
--      cobrado es lo de las líneas, sin lo devuelto. Anulada la venta, todo vuelve. (Una sola
--      venta de prueba, puesta como dueño: cobrar de verdad es de los casos C*.)
do $$
declare
  v       uuid;
  v_noche uuid;
  v_venta uuid := pg_temp.u('e1e1');
  v_lod   uuid;
  v_agua  uuid;
  v_out   timestamptz;
begin
  begin
    perform pg_temp.vaciar();
    perform pg_temp.como(pg_temp.u('e1f3'));
    v := pg_temp.entrar('e142', 'e162');
    v_noche := pg_temp.entrar('e141', 'e161', 2);
    perform hotel_agregar_producto(v, pg_temp.u('e171'), 1);
    perform pg_temp.vencer(v, '20 minutes');
    perform pg_temp.igual(pg_temp.corre(v), 1050::numeric, 'antes de cobrar');
    select id into v_lod from hotel_charges where stay_id = v and kind = 'lodging';
    select id into v_agua from hotel_charges where stay_id = v and kind = 'product';

    perform set_config('sellalles.vendiendo', 'on', true); -- la marca de la venta (ver C13)
    insert into sales (id, company_id, branch_id, subtotal, total, payment_method, payment_status, amount_paid, hotel_stay_id) values
      (v_venta, pg_temp.u('e1a0'), pg_temp.u('e1b1'), 4650, 4650, 'card', 'paid', 4650, v);
    -- La habitación lleva su precio en `custom_price`, como lo manda el POS.
    insert into sale_items (company_id, sale_id, product_id, product_name, quantity, price, custom_price, hotel_charge_id)
    select company_id, v_venta, product_id, name, quantity, case kind when 'product' then unit_price else 1 end,
           case when kind <> 'product' then unit_price end, id
      from hotel_charges where stay_id in (v, v_noche) and status = 'active';
    perform set_config('sellalles.vendiendo', '', true);
    perform pg_temp.igual((select jsonb_agg(_hotel_cobrado(id) order by unit_price) from hotel_charges where stay_id = v), '[50, 200, 800]'::jsonb, 'cobrado');

    perform pg_temp.vencer(v, '65 minutes');
    perform pg_temp.igual(pg_temp.corre(v), 1250::numeric, 'la hora nueva');
    perform pg_temp.igual(pg_temp.cargos(v, 'extra'), '2 de 2', 'en otro cargo');
    perform hotel_perdonar_extra(v, 'Cortesía');
    perform pg_temp.igual(pg_temp.corre(v), 1050::numeric, 'perdona solo la que no se cobró');
    perform pg_temp.debe_fallar(format('select hotel_perdonar_extra(%L, %L)', v, 'Más'), 'No hay tiempo extra por perdonar.');
    perform pg_temp.debe_fallar(format('select hotel_quitar_cargo(%L, %L)', v_agua, 'x'), '«Agua» ya está cobrado%');
    perform pg_temp.debe_fallar(format('select hotel_anular_estadia(%L, %L)', v, 'x'), 'Esta estadía tiene ventas. Anúlalas o devuélvelas primero.');
    -- El agua cobrada ya bajó de las existencias: no se descuenta dos veces.
    perform pg_temp.debe_fallar(format($q$select hotel_agregar_producto(%L, pg_temp.u('e171'), 3)$q$, v), 'Solo quedan 2 de «Agua».');

    -- Dos noches cobradas y una más: va aparte. Se devuelve una de las cobradas, y quitar una
    -- noche se lleva esa, que ya no valía: no baja la cuenta ni pide permiso.
    select expected_out_at into v_out from hotel_stays where id = v_noche;
    perform hotel_agregar_noches(v_noche, 1);
    perform pg_temp.igual(pg_temp.cargos(v_noche, 'lodging'), '2 de 3', 'la noche nueva va aparte');
    update hotel_charges set returned_value = 1800 where stay_id = v_noche and quantity = 2;
    perform pg_temp.igual(pg_temp.corre(v_noche), 3600::numeric, 'una devuelta');
    perform pg_temp.como(pg_temp.u('e1f2'));
    perform hotel_quitar_noches(v_noche, 1, null);
    perform pg_temp.igual(pg_temp.corre(v_noche), 3600::numeric, 'quitar la devuelta no baja');
    perform pg_temp.igual((select jsonb_agg(jsonb_build_array(quantity, returned_value, _hotel_en_venta(id)) order by from_at) from hotel_charges where stay_id = v_noche and status = 'active'),
                          '[[1, 0, true], [1, 0, false]]'::jsonb, 'se fue la devuelta, queda la nueva');
    perform pg_temp.igual((select max(to_at) from hotel_charges where stay_id = v_noche and status = 'active'), v_out, 'las fechas siguen a la salida');
    perform pg_temp.igual((select expected_out_at from hotel_stays where id = v_noche), v_out, 'la salida volvió');
    -- La que queda cobrada ya no está devuelta: quitarla sí baja.
    perform pg_temp.debe_fallar(format('select hotel_quitar_noches(%L, 1, %L)', v_noche, 'x'), 'Bajar la cuenta pide el permiso de anular y perdonar.');
    perform pg_temp.como(pg_temp.u('e1f3'));

    -- Devuelta la habitación (como lo hace «Devolver artículos»), lo cobrado queda en 0, pero
    -- la venta sigue viva con lo demás.
    perform set_config('sellalles.devolviendo', 'on', true);
    update sale_items set returned_quantity = quantity where hotel_charge_id = v_lod;
    perform pg_temp.igual(_hotel_cobrado(v_lod), 0::numeric, 'sin lo devuelto');
    perform pg_temp.igual(_hotel_en_venta(v_lod), true, 'sigue en una venta viva');
    perform pg_temp.debe_fallar(format('select hotel_anular_estadia(%L, %L)', v, 'x'), 'Esta estadía tiene ventas%');
    update sale_items set returned_quantity = quantity where sale_id = v_venta;
    perform set_config('sellalles.devolviendo', '', true);
    begin
      perform hotel_anular_estadia(v, 'Todo devuelto');
      raise exception 'deshacer';
    exception when others then
      perform pg_temp.igual(sqlerrm, 'deshacer', 'devuelta por completo, se puede anular');
    end;

    -- Una venta con devoluciones no se anula de verdad: se deja como si no las tuviera.
    update hotel_charges set returned_value = 0 where stay_id = v;
    update sales set cancelled_at = now() where id = v_venta;
    perform pg_temp.igual(_hotel_en_venta(v_agua), false, 'anulada la venta, sin cobrar');
    perform hotel_quitar_cargo(v_agua, 'Ahora sí');
    perform hotel_perdonar_extra(v, 'Y esta');
    perform pg_temp.igual(pg_temp.corre(v), 800::numeric, 'queda la habitación');
    perform hotel_anular_estadia(v, 'No se quedó');
    perform set_config('request.jwt.claims', '', true);
    delete from sales where id = v_venta;
    update products set stock = 3 where id = pg_temp.u('e171');
    perform pg_temp.vaciar();
    insert into hot_resultado values ('E12 con una venta', null);
  exception when others then
    insert into hot_resultado values ('E12 con una venta', sqlerrm);
  end;
end $$;

-- E13. El reloj corre otra vez después de cambiar la tarifa o el precio, antes de comparar.
--      De «4 horas» a «8 horas» a las 9 horas debe una extra. Rebajar la noche puede hacer
--      que las horas ya valgan una. Lo devuelto sigue al precio. Y una tarifa usada no cambia
--      de forma, pero sí de lo demás.
do $$
declare v uuid;
begin
  begin
    perform pg_temp.vaciar();
    set local role authenticated;
    perform pg_temp.como(pg_temp.u('e1f2'));
    -- Entró hace 9 horas: 800 + 5 × 200 = 1,800. Con «8 horas», 1,700 + 200 = 1,900: sube.
    v := pg_temp.entrar('e142', 'e162');
    perform pg_temp.vencer(v, '5 hours');
    perform hotel_cambiar_tarifa(v, pg_temp.u('e163'), null, null);
    perform pg_temp.igual((select expected_out_at - checked_in_at from hotel_stays where id = v), interval '8 hours', 'salida a las 8 horas');
    perform pg_temp.igual((select jsonb_agg(jsonb_build_array(kind, name, quantity, unit_price) order by kind) from hotel_charges where stay_id = v and status = 'active'),
                          '[["extra", "Hora extra", 1, 200], ["lodging", "8 horas", 1, 1700]]'::jsonb, 'debe una extra');
    perform pg_temp.igual((select jsonb_agg(jsonb_build_array(action, is_reduction, amount_before, amount_after, details)) from hotel_log where stay_id = v),
                          '[["change_rate", false, 1800, 1900, {"from_rate": "4 horas", "from_price": 800, "from_hours": 4, "from_extra_hours": 5,
                                                                "to_rate": "8 horas", "to_price": 1700, "to_hours": 8}]]'::jsonb, 'anotado');

    -- Dos horas de recargo son 600; con la noche a 500, son otra noche.
    v := pg_temp.entrar('e141', 'e161', 1);
    perform pg_temp.vencer(v, '2 hours');
    perform pg_temp.igual(pg_temp.corre(v), 2400::numeric, 'noche y recargo');
    perform pg_temp.como(pg_temp.u('e1f3'));
    perform hotel_cambiar_precio(v, 500, 'Amiga de la casa');
    perform pg_temp.igual((select amount_after from hotel_log where stay_id = v), 1000::numeric, 'se compara con el reloj ya corrido');
    perform pg_temp.igual(pg_temp.corre(v), 1000::numeric, 'dos noches de 500');
    perform pg_temp.igual(pg_temp.cargos(v, 'extra'), '0 de 0', 'sin recargo');
    perform hotel_agregar_noches(v, 1);
    perform pg_temp.igual(pg_temp.corre(v), 1500::numeric, 'la que viene, al mismo precio');
    perform pg_temp.igual(pg_temp.cargos(v, 'lodging'), '1 de 3', 'en el mismo cargo');

    -- Dos noches con una devuelta valen una; a 1,500, vale 1,500.
    v := pg_temp.entrar('e143', 'e161', 2);
    reset role;
    update hotel_charges set returned_value = 1800 where stay_id = v;
    set local role authenticated;
    perform hotel_cambiar_precio(v, 1500, 'Descuento');
    perform pg_temp.igual(pg_temp.corre(v), 1500::numeric, 'una noche de 1,500');
    perform hotel_cambiar_precio(v, 0, 'Invitada');
    perform pg_temp.igual(pg_temp.corre(v), 0::numeric, 'nunca menos que cero');
    perform pg_temp.vaciar();

    -- Quitar una noche de alguien que sigue ahí: con el interruptor, el reloj la vuelve a
    -- sumar, y la cuenta no baja.
    perform pg_temp.como(pg_temp.u('e1f2'));
    v := pg_temp.entrar('e141', 'e161', 2);
    perform pg_temp.vencer(v, '10 minutes');
    perform hotel_quitar_noches(v, 1, null);
    perform pg_temp.igual(pg_temp.corre(v), 3600::numeric, 'sigue debiendo las dos');
    perform pg_temp.igual((select expected_out_at from hotel_stays where id = v), now() - interval '10 minutes', 'con la misma salida');

    perform pg_temp.como(pg_temp.u('e1f1'));
    perform pg_temp.debe_fallar($q$select hotel_guardar_tarifa('{"id": "00000000-0000-0000-0000-00000000e161", "kind": "hours", "hours": 3}')$q$,
                                'Esta tarifa ya se usó. Crea otra y apaga esta.');
    perform hotel_guardar_tarifa('{"id": "00000000-0000-0000-0000-00000000e161", "position": 1}');
    perform hotel_guardar_tarifa('{"id": "00000000-0000-0000-0000-00000000e164", "kind": "night"}');
    perform pg_temp.igual((select kind from hotel_rates where id = pg_temp.u('e164')), 'night', 'la que no se ha usado sí cambia');
    perform hotel_guardar_tarifa('{"id": "00000000-0000-0000-0000-00000000e164", "kind": "hours", "hours": 4}');
    -- La que se usó y se cambió por otra, tampoco.
    perform hotel_cambiar_habitacion(v, pg_temp.u('e145'), pg_temp.u('e165'), 2, null);
    perform pg_temp.debe_fallar($q$select hotel_guardar_tarifa('{"id": "00000000-0000-0000-0000-00000000e161", "kind": "hours", "hours": 3}')$q$,
                                'Esta tarifa ya se usó%');
    perform pg_temp.vaciar();
    reset role;
    insert into hot_resultado values ('E13 tarifa y precio', null);
  exception when others then
    insert into hot_resultado values ('E13 tarifa y precio', sqlerrm);
  end;
end $$;

-- E14. Editar el huésped y a quién se factura. El cliente es de la sucursal, de la empresa, o
--      de una que comparte clientes con ella. Lo que el ajuste exige, se exige también aquí y
--      al pasar de horas a noche. Cada cambio dice en la bitácora qué había antes.
do $$
declare v uuid;
begin
  begin
    perform pg_temp.vaciar();
    set local role authenticated;
    perform pg_temp.como(pg_temp.u('e1f2'));
    v := pg_temp.entrar('e141', 'e161', 1);
    perform pg_temp.debe_fallar(format('select hotel_guardar_huesped(%L, %L, null, null)', v, '{"name": "Sin documento"}'),
                                'Escribe el nombre y el documento del huésped.');
    reset role;
    update hotel_stays set charging = '[]' where id = v;
    set local role authenticated;
    perform hotel_guardar_huesped(v, '{"name": "Eva", "doc": "2", "companions": [{"name": "Noé", "doc": "3"}]}', pg_temp.u('e183'), 'VIP');
    perform pg_temp.igual((select jsonb_build_array(guest_name, guest_doc_type, guest_doc, companions, customer_id, notes) from hotel_stays where id = v),
                          jsonb_build_array('Eva', null, '2', '[{"name": "Noé", "doc": "3"}]'::jsonb, pg_temp.u('e183'), 'VIP'), 'huésped nuevo');
    perform pg_temp.igual((select charging from hotel_stays where id = v), '[]'::jsonb, 'la cuenta es la misma: el cobro a medias sigue');
    perform hotel_guardar_huesped(v, '{"name": "Eva ", "doc": "2", "companions": [{"name": "Noé", "doc": "3"}]}', pg_temp.u('e183'), 'VIP');
    perform pg_temp.igual((select jsonb_agg(jsonb_build_array(action, is_reduction, amount_before, amount_after, details, user_id)) from hotel_log where stay_id = v),
                          jsonb_build_array(jsonb_build_array('edit_guest', false, 1800, 1800,
                            '{"from": {"guest_name": "Ana Prueba", "guest_doc_type": "cedula", "guest_doc": "001-0000000-1",
                                       "companions": [], "customer_id": null, "notes": null}}'::jsonb, pg_temp.u('e1f2'))),
                          'quién estaba antes; guardar lo mismo no anota nada');
    perform pg_temp.debe_fallar(format($q$select hotel_guardar_huesped(%L, '{"name": "Eva", "doc": "2"}', pg_temp.u('e182'), null)$q$, v),
                                'Ese cliente no es de esta sucursal.');
    perform pg_temp.debe_fallar(format($q$select hotel_guardar_huesped(%L, '{"name": "Eva", "doc": "2"}', pg_temp.u('e184'), null)$q$, v),
                                'Ese cliente no es de esta sucursal.');
    reset role;
    insert into branch_sharing (company_id, scope, branch_id) values
      (pg_temp.u('e1a0'), 'clientes', pg_temp.u('e1b1')), (pg_temp.u('e1a0'), 'clientes', pg_temp.u('e1b2'));
    set local role authenticated;
    perform hotel_guardar_huesped(v, '{"name": "Eva", "doc": "2"}', pg_temp.u('e182'), null);
    reset role;
    delete from branch_sharing where company_id = pg_temp.u('e1a0');
    update hotel_stays set status = 'checked_out', checked_out_at = now() where id = v;
    set local role authenticated;
    -- Ya sin compartir y ya fuera: corregir el documento no le quita el cliente que tenía.
    perform hotel_guardar_huesped(v, '{"name": "Eva", "doc": "22"}', pg_temp.u('e182'), null);
    perform pg_temp.igual((select jsonb_build_array(guest_doc, customer_id, notes) from hotel_stays where id = v),
                          jsonb_build_array('22', pg_temp.u('e182'), null), 'corregido después de salir');
    perform pg_temp.igual((select count(*)::int from hotel_log where stay_id = v and details = '{"from": {"guest_doc": "2"}}'), 1, 'y anotado: solo lo que cambió');
    perform pg_temp.debe_fallar(format($q$select hotel_agregar_producto(%L, pg_temp.u('e172'), 1)$q$, v), 'Este huésped ya salió.');

    -- Entrar por horas sin datos y pasarse a noche no es un atajo, ni cambiando de habitación.
    select id into v from hotel_dar_entrada(pg_temp.u('e1b1'), pg_temp.u('e142'), pg_temp.u('e162'), null, '{"name": "Eva"}', null, null);
    perform pg_temp.debe_fallar(format($q$select hotel_cambiar_tarifa(%L, pg_temp.u('e161'), 1, null)$q$, v), 'Escribe el nombre y el documento del huésped.');
    perform pg_temp.debe_fallar(format($q$select hotel_cambiar_habitacion(%L, pg_temp.u('e145'), pg_temp.u('e165'), 1, null)$q$, v), 'Escribe el nombre y el documento del huésped.');
    perform hotel_cambiar_tarifa(v, pg_temp.u('e163'), null, null); -- por horas no hacen falta
    perform hotel_cambiar_habitacion(v, pg_temp.u('e143'), null, null, null); -- ni para mudarse igual
    perform hotel_guardar_huesped(v, '{"name": "Eva", "doc": "2"}', null, null);
    perform hotel_cambiar_tarifa(v, pg_temp.u('e161'), 1, null);
    perform pg_temp.igual(pg_temp.corre(v), 1800::numeric, 'con los datos, a noche');
    perform pg_temp.vaciar();
    reset role;
    insert into hot_resultado values ('E14 huésped y cliente', null);
  exception when others then
    insert into hot_resultado values ('E14 huésped y cliente', sqlerrm);
  end;
end $$;

-- E15. Anular una estadía: siempre con el permiso y un motivo. La cuenta queda en cero y la
--      habitación, por limpiar. Una que ya salió también se anula, sin tocar a quien está
--      ahora en la habitación.
do $$
declare
  v  uuid;
  v2 uuid;
begin
  begin
    perform pg_temp.vaciar();
    set local role authenticated;
    perform pg_temp.como(pg_temp.u('e1f2'));
    v := pg_temp.entrar('e142', 'e162');
    perform hotel_agregar_producto(v, pg_temp.u('e171'), 3);
    perform pg_temp.vencer(v, '20 minutes');
    perform pg_temp.debe_fallar(format('select hotel_anular_estadia(%L, %L)', v, 'Error'), 'Esto pide el permiso de anular y perdonar.');
    perform pg_temp.como(pg_temp.u('e1f3'));
    perform pg_temp.debe_fallar(format('select hotel_anular_estadia(%L, %L)', v, ' '), 'Escribe el motivo.');
    perform hotel_anular_estadia(v, 'Error de recepción');
    perform pg_temp.igual((select status from hotel_stays where id = v), 'void', 'anulada');
    perform pg_temp.igual((select status from hotel_rooms where id = pg_temp.u('e142')), 'dirty', 'la habitación, por limpiar');
    perform pg_temp.igual((select count(*)::int from hotel_charges where stay_id = v and status = 'active'), 0, 'sin cargos');
    perform pg_temp.igual((select jsonb_agg(jsonb_build_array(action, is_reduction, amount_before, amount_after, reason)) from hotel_log where stay_id = v),
                          '[["void_stay", true, 1150, 0, "Error de recepción"]]'::jsonb, 'con lo que valía hasta ahora');
    perform pg_temp.debe_fallar(format('select hotel_anular_estadia(%L, %L)', v, 'Otra vez'), 'Esta estadía está anulada.');
    perform pg_temp.debe_fallar(format('select hotel_agregar_horas(%L, 1)', v), 'Esta estadía está anulada.');
    perform pg_temp.debe_fallar(format('select hotel_guardar_huesped(%L, null, null, null)', v), 'Esta estadía está anulada.');

    -- La 102 se vuelve a alquilar, con sus aguas otra vez disponibles; el que ya salió se anula.
    perform hotel_marcar_habitacion(pg_temp.u('e142'), true);
    v := pg_temp.entrar('e142', 'e162');
    perform hotel_agregar_producto(v, pg_temp.u('e171'), 3);
    reset role;
    update hotel_stays set status = 'checked_out', checked_out_at = now() where id = v;
    update hotel_rooms set status = 'ready' where id = pg_temp.u('e142');
    set local role authenticated;
    v2 := pg_temp.entrar('e142', 'e162');
    perform pg_temp.igual((select number from hotel_stays where id = v2), 3, 'los números no se repiten');
    perform hotel_anular_estadia(v, 'Duplicada');
    perform pg_temp.igual((select status from hotel_rooms where id = pg_temp.u('e142')), 'occupied', 'la ocupa el nuevo');
    perform pg_temp.vaciar();
    reset role;
    insert into hot_resultado values ('E15 anular la estadía', null);
  exception when others then
    insert into hot_resultado values ('E15 anular la estadía', sqlerrm);
  end;
end $$;

-- E16. Con la empresa suspendida no se da entrada ni se cambia una cuenta; se sigue viendo.
--      Y una sucursal sin fila de ajustes usa los de fábrica de la tabla.
do $$
declare
  v       uuid;
  v_antes companies.status%type;
  v_tabla text;
begin
  begin
    perform pg_temp.vaciar();
    set local role authenticated;
    perform pg_temp.como(pg_temp.u('e1f2'));
    v := pg_temp.entrar('e142', 'e162');
    perform hotel_agregar_horas(v, 1);
    reset role;
    perform set_config('request.jwt.claims', '', true);
    select status into v_antes from companies where id = pg_temp.u('e1a0');
    update companies set status = 'suspended' where id = pg_temp.u('e1a0');
    set local role authenticated;
    perform pg_temp.como(pg_temp.u('e1f2'));
    perform pg_temp.debe_fallar($q$select pg_temp.entrar('e141', 'e162')$q$, '%está suspendida%');
    perform pg_temp.debe_fallar(format('select hotel_agregar_horas(%L, 1)', v), '%está suspendida%');
    perform pg_temp.debe_fallar(format($q$select hotel_agregar_producto(%L, pg_temp.u('e172'), 1)$q$, v), '%está suspendida%');
    perform pg_temp.igual((select count(*)::int from hotel_stays where id = v), 1, 'se sigue viendo');
    -- Cada tabla por su cuenta (como dueño, pero con usuario).
    reset role;
    foreach v_tabla in array array['hotel_stays', 'hotel_charges', 'hotel_log'] loop
      perform pg_temp.debe_fallar(format('update %I set branch_id = branch_id where company_id = pg_temp.u(''e1a0'')', v_tabla), '%está suspendida%');
    end loop;
    perform set_config('request.jwt.claims', '', true);
    update companies set status = v_antes where id = pg_temp.u('e1a0');
    perform pg_temp.vaciar();

    -- …e2b1 no tiene fila: se compara con la que nacería con los `default`. El enlace, no: sin fila no hay código.
    perform pg_temp.igual((select count(*)::int from hotel_settings where branch_id = pg_temp.u('e2b1')), 0, 'sin fila de ajustes');
    create temp table hot_ajustes as select to_jsonb(a) as v from _hotel_ajustes(pg_temp.u('e2b1')) a;
    insert into hotel_settings (branch_id, company_id) values (pg_temp.u('e2b1'), pg_temp.u('e2a0'));
    perform pg_temp.igual((select h.v - 'company_id' - 'created_at' - 'updated_at' - 'link_enabled' - 'link_code' from hot_ajustes h),
      (select to_jsonb(s) - 'company_id' - 'created_at' - 'updated_at' - 'link_enabled' - 'link_code' from hotel_settings s where branch_id = pg_temp.u('e2b1')),
      'los de fábrica son los de la tabla');
    delete from hotel_settings where branch_id = pg_temp.u('e2b1');
    insert into hot_resultado values ('E16 suspendida y ajustes de fábrica', null);
  exception when others then
    insert into hot_resultado values ('E16 suspendida y ajustes de fábrica', sqlerrm);
  end;
end $$;

-- E17. Nada que suba la cuenta la deja más grande que una venta. El reloj no se detiene nunca,
--      así que él sí puede pasarla: aun entonces la cuenta se toca, se rebaja y se anula, y la
--      habitación queda libre.
do $$
declare
  v       uuid;
  v_error text := 'La cuenta sería demasiado grande para una factura%';
begin
  begin
    perform pg_temp.vaciar();
    update hotel_rates set price = 100000000 where id = pg_temp.u('e165');
    update products set price = 9999999 where id = pg_temp.u('e172');
    set local role authenticated;
    perform pg_temp.como(pg_temp.u('e1f3'));
    perform pg_temp.debe_fallar($q$select pg_temp.entrar('e145', 'e165', 365)$q$, v_error);
    v := pg_temp.entrar('e141', 'e161', 1);
    perform pg_temp.debe_fallar(format($q$select hotel_agregar_producto(%L, pg_temp.u('e172'), 9999)$q$, v), v_error);
    perform pg_temp.debe_fallar(format('select hotel_cambiar_precio(%L, 9999999999.99, null)', v), v_error);
    perform pg_temp.debe_fallar(format('select hotel_cambiar_precio(%L, 100000000000, null)', v), v_error);
    perform hotel_cambiar_precio(v, 7000000000, null);
    perform pg_temp.debe_fallar(format('select hotel_agregar_noches(%L, 1)', v), v_error);

    perform pg_temp.vencer(v, '72 hours');
    perform pg_temp.igual(pg_temp.corre(v), 28000000000::numeric, 'el reloj sigue');
    perform hotel_cambiar_habitacion(v, pg_temp.u('e143'), null, null, null);
    perform hotel_cambiar_precio(v, 6000000000, 'Rebaja'); -- todavía no cabe, pero baja
    reset role;
    update hotel_stays set unpaid_amount = _hotel_valor(v) where id = v;
    set local role authenticated;
    perform hotel_anular_estadia(v, 'Error');
    perform pg_temp.igual((select jsonb_build_array(amount_before, amount_after) from hotel_log where stay_id = v and action = 'void_stay'),
                          '[24000000000, 0]'::jsonb, 'anulada');
    perform pg_temp.igual((select status from hotel_rooms where id = pg_temp.u('e143')), 'dirty', 'la habitación queda libre');
    reset role;
    update hotel_rates set price = 2500 where id = pg_temp.u('e165');
    update products set price = 25 where id = pg_temp.u('e172');
    perform pg_temp.vaciar();
    insert into hot_resultado values ('E17 cuenta demasiado grande', null);
  exception when others then
    insert into hot_resultado values ('E17 cuenta demasiado grande', sqlerrm);
  end;
end $$;

-- ---------------------------------------------------------------------------
-- Cobro y salida (C*)
-- ---------------------------------------------------------------------------

-- Pasa un rato con la estadía abierta: mueve todo hacia atrás, también el aguante del cobro.
-- (`vencer` deja el aguante donde está.)
create function pg_temp.pasar(p_stay uuid, p_rato interval) returns void
language plpgsql security definer set search_path = public as $$
begin
  update hotel_stays
     set checked_in_at = checked_in_at - p_rato, expected_out_at = expected_out_at - p_rato,
         hold_at = hold_at - p_rato, hold_until = hold_until - p_rato
   where id = p_stay;
  update hotel_charges set from_at = from_at - p_rato, to_at = to_at - p_rato, for_out_at = for_out_at - p_rato
   where stay_id = p_stay;
end $$;

-- Le pone a la estadía (y a su habitación) estas horas de RD.
create function pg_temp.fechar(p_stay uuid, p_desde timestamp, p_hasta timestamp) returns void
language plpgsql security definer set search_path = public as $$
begin
  update hotel_stays set checked_in_at = p_desde at time zone 'America/Santo_Domingo',
                         expected_out_at = p_hasta at time zone 'America/Santo_Domingo' where id = p_stay;
  update hotel_charges set from_at = p_desde at time zone 'America/Santo_Domingo', to_at = p_hasta at time zone 'America/Santo_Domingo'
   where stay_id = p_stay and kind = 'lodging' and status = 'active';
end $$;

-- Las líneas como las arma el POS (`lineasDelCobro`) con lo que devolvió hotel_preparar_cobro:
-- habitación y tiempo extra con su precio en `custom_price`; un producto o un plato, solo si no es el
-- de hoy.
create function pg_temp.lineas(p_pendiente jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
begin
  return (
    select jsonb_agg(jsonb_build_object(
             'product_id', p.id, 'product_name', x.v->'name', 'quantity', x.v->'quantity',
             'price', case when x.v->>'kind' in ('product', 'dish') then p.price else (x.v->>'unitPrice')::numeric end,
             'custom_price', case when x.v->>'kind' not in ('product', 'dish') or p.price <> (x.v->>'unitPrice')::numeric
                                  then (x.v->>'unitPrice')::numeric end,
             'itbis', p.itbis, 'unit', p.unit, 'hotel_charge_id', x.v->'chargeId',
             'restaurant_item_id', x.v->'itemId') order by x.n)
      from jsonb_array_elements(p_pendiente) with ordinality x(v, n)
      join products p on p.id = (x.v->>'productId')::uuid);
end $$;

-- Una venta como la arma el POS: en efectivo, pagada, con los precios con ITBIS incluido.
-- `p_venta` pisa los datos de la venta.
create function pg_temp.vender(p_stay uuid, p_items jsonb, p_branch uuid default null, p_venta jsonb default '{}') returns uuid language plpgsql as $$
declare
  v_total numeric;
  v_itbis numeric;
begin
  select coalesce(sum(b.bruto), 0), round(coalesce(sum(b.bruto) filter (where b.itbis), 0) * 0.18 / 1.18, 2)
    into v_total, v_itbis
    from (select round((x->>'quantity')::numeric * coalesce((x->>'custom_price')::numeric, (x->>'price')::numeric), 2) as bruto,
                 (x->>'itbis')::boolean as itbis
            from jsonb_array_elements(p_items) x) b;
  return (create_sale_with_items(
    jsonb_build_object('branch_id', coalesce(p_branch, pg_temp.u('e1b1')), 'subtotal', v_total - v_itbis, 'itbis_amount', v_itbis,
                       'total', v_total, 'itbis_included', true, 'payment_method', 'cash', 'payment_status', 'paid',
                       'amount_paid', v_total, 'ncf_type', 'consumer', 'hotel_stay_id', p_stay) || p_venta, p_items)).id;
end $$;

-- Cobra la estadía (o esos cargos) y devuelve la venta.
create function pg_temp.cobrar(p_stay uuid, p_cargos uuid[] default null) returns uuid language plpgsql as $$
begin
  return pg_temp.vender(p_stay, pg_temp.lineas(hotel_preparar_cobro(p_stay, p_cargos)));
end $$;

-- Una toalla suelta, sin estadía.
create function pg_temp.toalla() returns jsonb language plpgsql as $$
begin
  return jsonb_build_array(jsonb_build_object('product_id', pg_temp.u('e172'), 'product_name', 'Toalla', 'quantity', 1,
                                              'price', 25, 'itbis', false, 'unit', 'und'));
end $$;

-- [por cobrar, pagado de más], como lo ve la pantalla.
create function pg_temp.debe(p_stay uuid) returns jsonb language plpgsql as $$
declare v jsonb := hotel_cuenta(p_stay);
begin
  return jsonb_build_array(v->'pendingTotal', v->'overpaid');
end $$;

-- [por cobrar, ¿el tiempo extra que el reloj no ha contado dejaría más por cobrar?], como sale
-- en el mapa.
create function pg_temp.en_mapa(p_stay uuid) returns jsonb language plpgsql as $$
begin
  return (select jsonb_build_array(pending, extra_running) from hotel_saldos(pg_temp.u('e1b1')) where stay_id = p_stay);
end $$;

-- Lo que falta por cobrar: [[nombre, cantidad, precio], …].
create function pg_temp.faltan(p_stay uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
begin
  return (select coalesce(jsonb_agg(jsonb_build_array(l.name, l.quantity, l.unit_price) order by l.name), '[]'::jsonb)
            from _hotel_lineas(p_stay) l);
end $$;

create function pg_temp.cargo(p_stay uuid, p_kind text) returns uuid
language plpgsql security definer set search_path = public as $$
begin
  return (select id from hotel_charges where stay_id = p_stay and kind = p_kind and status = 'active');
end $$;

-- «Devolver artículos» y «Anular venta», que son del administrador. Queda puesto él.
create function pg_temp.devolver(p_venta uuid, p_cargo uuid, p_cantidad numeric) returns void language plpgsql as $$
begin
  perform pg_temp.como(pg_temp.u('e1f1'));
  perform devolver_articulos(p_venta, (select jsonb_build_array(jsonb_build_object('sale_item_id', id, 'quantity', p_cantidad))
                                         from sale_items where sale_id = p_venta and hotel_charge_id = p_cargo), 'none', 'Prueba');
end $$;
create function pg_temp.anular(p_venta uuid, p_metodo text default 'cash') returns void language plpgsql as $$
begin
  perform pg_temp.como(pg_temp.u('e1f1'));
  perform annul_sale(p_venta, 'Prueba', p_metodo);
end $$;

-- Para C12 y C16: un artículo en la otra empresa.
select set_config('request.jwt.claims', '', true);
insert into products (id, company_id, branch_id, name, price, cost, itbis, stock, tracks_stock) values
  (pg_temp.u('e271'), pg_temp.u('e2a0'), pg_temp.u('e2b1'), 'Refresco', 60, 30, true, 10, true);

-- C1. Dos noches de 1,800 y un agua de 50, cobradas por el POS junto con una toalla suelta:
--     la venta y sus líneas, lo que dice la cuenta antes y después, y la salida. Sin cobrar no
--     se sale.
do $$
declare
  v       uuid;
  v_venta uuid;
  v_lod   uuid;
  v_agua  uuid;
  v_pend  jsonb;
  v_noche uuid;
begin
  begin
    perform pg_temp.vaciar();
    select product_id into v_noche from hotel_rates where id = pg_temp.u('e161');
    set local role authenticated;
    perform pg_temp.como(pg_temp.u('e1f2'));
    v := pg_temp.entrar('e141', 'e161', 2);
    perform pg_temp.fechar(v, '2099-12-30 15:00', '2100-01-01 13:00');
    perform hotel_agregar_producto(v, pg_temp.u('e171'), 1);
    v_lod := pg_temp.cargo(v, 'lodging');
    v_agua := pg_temp.cargo(v, 'product');
    perform pg_temp.debe_fallar(format('select hotel_dar_salida(%L)', v), 'Falta por cobrar en la habitación 101.');

    v_pend := jsonb_build_array(
      jsonb_build_object('chargeId', v_lod, 'itemId', null, 'orderId', null, 'kind', 'lodging', 'productId', v_noche,
                         'name', 'Habitación 101 · Noche (30 de dic. al 1 de ene.)', 'quantity', 2, 'unitPrice', 1800, 'itbis', true, 'propina', 'no'),
      jsonb_build_object('chargeId', v_agua, 'itemId', null, 'orderId', null, 'kind', 'product', 'productId', pg_temp.u('e171'),
                         'name', 'Agua', 'quantity', 1, 'unitPrice', 50, 'itbis', false, 'propina', 'no'));
    perform pg_temp.igual(hotel_cuenta(v), jsonb_build_object(
      'charges', jsonb_build_array(
        jsonb_build_object('id', v_lod, 'kind', 'lodging', 'name', 'Habitación 101 · Noche (30 de dic. al 1 de ene.)',
                           'quantity', 2, 'unitPrice', 1800, 'value', 3600, 'billed', 0, 'status', 'active'),
        jsonb_build_object('id', v_agua, 'kind', 'product', 'name', 'Agua',
                           'quantity', 1, 'unitPrice', 50, 'value', 50, 'billed', 0, 'status', 'active')),
      'pending', v_pend, 'pendingTotal', 3650, 'overpaid', 0, 'overdueMinutes', 0, 'orders', '[]'::jsonb, 'openOrders', '[]'::jsonb),
      'la cuenta');
    perform pg_temp.igual(hotel_preparar_cobro(v, null), v_pend, 'lo que se va a cobrar');
    perform pg_temp.igual((select charging from hotel_stays where id = v), v_pend, 'queda apuntado');

    v_venta := pg_temp.vender(v, pg_temp.lineas(v_pend) || pg_temp.toalla());
    perform pg_temp.igual((select jsonb_build_array(hotel_stay_id, total, itbis_amount) from sales where id = v_venta),
                          jsonb_build_array(v, 3675, 549.15), 'la venta');
    perform pg_temp.igual(
      (select jsonb_agg(jsonb_build_array(hotel_charge_id, product_name, quantity, price, custom_price, itbis) order by quantity * price desc)
         from sale_items where sale_id = v_venta),
      jsonb_build_array(
        jsonb_build_array(v_lod, 'Habitación 101 · Noche (30 de dic. al 1 de ene.)', 2, 1800, 1800, true),
        jsonb_build_array(v_agua, 'Agua', 1, 50, null, false),
        jsonb_build_array(null, 'Toalla', 1, 25, null, false)), 'sus líneas');
    perform pg_temp.igual((select charging from hotel_stays where id = v), null::jsonb, 'ya no se está cobrando');
    perform pg_temp.igual(pg_temp.debe(v), '[0, 0]'::jsonb, 'nada por cobrar');
    perform pg_temp.igual((select jsonb_agg(c->'billed') from jsonb_array_elements(hotel_cuenta(v)->'charges') c), '[3600, 50]'::jsonb, 'cobrado');
    perform pg_temp.debe_fallar(format('select hotel_preparar_cobro(%L, null)', v), 'No hay nada por cobrar en esta habitación.');

    perform hotel_dar_salida(v);
    perform pg_temp.igual(
      (select jsonb_build_array(status, checked_out_at = now(), unpaid_amount, hold_at, hold_until) from hotel_stays where id = v),
      '["checked_out", true, null, null, null]'::jsonb, 'la salida');
    perform pg_temp.igual((select status from hotel_rooms where id = pg_temp.u('e141')), 'dirty', 'la habitación queda por limpiar');
    perform pg_temp.igual((select count(*)::int from hotel_log where stay_id = v), 0, 'sin nada que reportar');
    perform pg_temp.debe_fallar(format('select hotel_dar_salida(%L)', v), 'Este huésped ya salió.');
    reset role;
    perform pg_temp.igual((select stock from products where id = pg_temp.u('e171')), 2::numeric, 'el agua bajó al cobrarla');
    update products set stock = 3 where id = pg_temp.u('e171');
    perform pg_temp.vaciar();
    insert into hot_resultado values ('C1 cobrar y salir', null);
  exception when others then
    insert into hot_resultado values ('C1 cobrar y salir', sqlerrm);
  end;
end $$;

-- C2. La misma venta otra vez no entra. La habitación no se vende suelta: ni su artículo sin
--     la estadía, ni una línea de la cuenta sin decir de qué estadía es.
do $$
declare
  v       uuid;
  v_items jsonb;
begin
  begin
    perform pg_temp.vaciar();
    set local role authenticated;
    perform pg_temp.como(pg_temp.u('e1f2'));
    v := pg_temp.entrar('e141', 'e161', 1);
    v_items := pg_temp.lineas(hotel_preparar_cobro(v, null));
    perform pg_temp.debe_fallar(format('select pg_temp.vender(null, %L)', v_items), 'Una línea de Hotel necesita su estadía.');
    perform pg_temp.debe_fallar(format('select pg_temp.vender(null, %L)', v_items #- '{0,hotel_charge_id}'), '%desde su estadía%');
    perform pg_temp.debe_fallar(format('select pg_temp.vender(%L, %L)', v, v_items || jsonb_build_array(v_items->0 #- '{hotel_charge_id}')),
                                '%desde su estadía%');
    perform pg_temp.debe_fallar(format('select pg_temp.vender(%L, pg_temp.toalla())', v), '%cambió%');
    perform pg_temp.vender(v, v_items);
    perform pg_temp.debe_fallar(format('select pg_temp.vender(%L, %L)', v, v_items), '%cambió%');
    perform pg_temp.igual((select count(*)::int from sales where hotel_stay_id = v), 1, 'una sola venta');
    perform pg_temp.igual(pg_temp.debe(v), '[0, 0]'::jsonb, 'cobrada una vez');
    reset role;
    perform pg_temp.vaciar();
    insert into hot_resultado values ('C2 dos veces o sin estadía', null);
  exception when others then
    insert into hot_resultado values ('C2 dos veces o sin estadía', sqlerrm);
  end;
end $$;

-- C3. El carrito viejo no entra si la cuenta cambió, y las líneas tienen que ser las mismas:
--     ni otro precio o cantidad en la habitación, ni otro artículo, ni de menos, ni repetidas,
--     ni las buenas con otro total. El precio de un producto sí se puede cambiar en el POS.
do $$
declare
  v       uuid;
  v_items jsonb;
  v_malas jsonb;
  v_error text := 'La cuenta de la habitación cambió. Vuelve a abrir el cobro desde Hotel.';
begin
  begin
    perform pg_temp.vaciar();
    set local role authenticated;
    perform pg_temp.como(pg_temp.u('e1f2'));
    v := pg_temp.entrar('e141', 'e161', 2);
    v_items := pg_temp.lineas(hotel_preparar_cobro(v, null));
    perform hotel_agregar_producto(v, pg_temp.u('e171'), 2);
    perform pg_temp.debe_fallar(format('select pg_temp.vender(%L, %L)', v, v_items), v_error);

    v_items := pg_temp.lineas(hotel_preparar_cobro(v, null));
    foreach v_malas in array array[
      jsonb_set(v_items, '{0,custom_price}', '100'),
      jsonb_set(v_items #- '{0,custom_price}', '{0,price}', '100'),
      jsonb_set(v_items, '{0,quantity}', '1'),
      jsonb_set(v_items, '{1,quantity}', '1'),
      jsonb_set(v_items, '{0,product_id}', to_jsonb(pg_temp.u('e172'))),
      v_items - 1,
      v_items - 0,
      v_items || jsonb_build_array(v_items->0)]
    loop
      perform pg_temp.debe_fallar(format('select pg_temp.vender(%L, %L)', v, v_malas), v_error);
    end loop;
    perform pg_temp.debe_fallar(format('select pg_temp.vender(%L, %L, null, %L)', v, v_items, '{"total": 1, "amount_paid": 1}'),
                                'El total de la venta es menor que la suma de sus líneas.%');
    perform pg_temp.igual(pg_temp.debe(v), '[3700, 0]'::jsonb, 'sigue todo por cobrar');

    perform pg_temp.vender(v, jsonb_set(v_items, '{1,custom_price}', '40'));
    perform pg_temp.igual(pg_temp.debe(v), '[0, 0]'::jsonb, 'el agua a otro precio, cobrada');
    reset role;
    update products set stock = 3 where id = pg_temp.u('e171');
    perform pg_temp.vaciar();
    insert into hot_resultado values ('C3 carrito viejo', null);
  exception when others then
    insert into hot_resultado values ('C3 carrito viejo', sqlerrm);
  end;
end $$;

-- C4. Cobrar una parte: solo el agua. Queda la habitación. Devolver el agua no la vuelve a
--     poner por cobrar.
do $$
declare
  v       uuid;
  v_agua  uuid;
  v_venta uuid;
begin
  begin
    perform pg_temp.vaciar();
    set local role authenticated;
    perform pg_temp.como(pg_temp.u('e1f2'));
    v := pg_temp.entrar('e141', 'e161', 2);
    perform hotel_agregar_producto(v, pg_temp.u('e171'), 2);
    v_agua := pg_temp.cargo(v, 'product');
    v_venta := pg_temp.cobrar(v, array[v_agua]);
    perform pg_temp.igual(pg_temp.debe(v), '[3600, 0]'::jsonb, 'queda la habitación');
    perform pg_temp.igual(pg_temp.faltan(v) #- '{0,0}', '[[2, 1800]]'::jsonb, 'sus dos noches');
    perform pg_temp.igual((select status from hotel_rooms where id = pg_temp.u('e141')), 'occupied', 'sigue ocupada');
    perform pg_temp.debe_fallar(format('select hotel_preparar_cobro(%L, %L)', v, array[v_agua]), 'No hay nada por cobrar%');
    perform pg_temp.debe_fallar(format('select hotel_dar_salida(%L)', v), 'Falta por cobrar%');
    perform pg_temp.devolver(v_venta, v_agua, 1);
    perform pg_temp.igual(pg_temp.debe(v), '[3600, 0]'::jsonb, 'el agua devuelta no vuelve a la cuenta');
    perform pg_temp.como(pg_temp.u('e1f2'));
    perform pg_temp.cobrar(v);
    perform pg_temp.igual(pg_temp.debe(v), '[0, 0]'::jsonb, 'y el resto');
    reset role;
    update products set stock = 3 where id = pg_temp.u('e171');
    perform pg_temp.vaciar();
    insert into hot_resultado values ('C4 cobrar una parte', null);
  exception when others then
    insert into hot_resultado values ('C4 cobrar una parte', sqlerrm);
  end;
end $$;

-- C5. «4 horas» (800) pagada y se queda a dormir (1,800): falta solo la diferencia, en una
--     línea que dice «resto». Anulada la primera venta faltan 800; anuladas las dos, la noche.
--     Si la anulan con el cobro de la diferencia ya abierto, ese cobro entra y faltan los 800.
do $$
declare
  v       uuid;
  v_v1    uuid;
  v_v2    uuid;
  v_items jsonb;
begin
  begin
    perform pg_temp.vaciar();
    set local role authenticated;
    perform pg_temp.como(pg_temp.u('e1f2'));
    v := pg_temp.entrar('e142', 'e162');
    v_v1 := pg_temp.cobrar(v);
    perform pg_temp.igual(pg_temp.debe(v), '[0, 0]'::jsonb, 'las 4 horas, pagadas');
    perform hotel_cambiar_tarifa(v, pg_temp.u('e161'), 1, null);
    perform pg_temp.igual(pg_temp.debe(v), '[1000, 0]'::jsonb, 'la diferencia');
    perform pg_temp.igual(pg_temp.faltan(v) #- '{0,0}', '[[1, 1000]]'::jsonb, 'en una línea');
    perform pg_temp.igual(pg_temp.faltan(v)->0->>0 like 'Habitación 102 · Noche (% de %.), resto', true, 'que dice «resto»');
    v_v2 := pg_temp.cobrar(v);
    perform pg_temp.igual(pg_temp.debe(v), '[0, 0]'::jsonb, 'la noche, pagada');

    perform pg_temp.anular(v_v1);
    perform pg_temp.igual(pg_temp.debe(v), '[800, 0]'::jsonb, 'anulada la primera');
    perform pg_temp.anular(v_v2);
    perform pg_temp.igual(pg_temp.debe(v), '[1800, 0]'::jsonb, 'anuladas las dos');
    perform pg_temp.igual(pg_temp.faltan(v) #- '{0,0}', '[[1, 1800]]'::jsonb, 'la noche completa');
    perform pg_temp.igual(pg_temp.faltan(v)->0->>0 like '%resto', false, 'sin «resto»');
    perform pg_temp.cobrar(v);
    perform hotel_dar_salida(v);

    perform pg_temp.como(pg_temp.u('e1f2'));
    v := pg_temp.entrar('e143', 'e162');
    v_v1 := pg_temp.cobrar(v);
    perform hotel_cambiar_tarifa(v, pg_temp.u('e161'), 1, null);
    v_items := pg_temp.lineas(hotel_preparar_cobro(v, null));
    perform pg_temp.anular(v_v1);
    perform pg_temp.como(pg_temp.u('e1f2'));
    perform pg_temp.vender(v, v_items);
    perform pg_temp.igual(pg_temp.debe(v), '[800, 0]'::jsonb, 'anulada con el cobro abierto');
    reset role;
    perform pg_temp.vaciar();
    insert into hot_resultado values ('C5 de horas a noche', null);
  exception when others then
    insert into hot_resultado values ('C5 de horas a noche', sqlerrm);
  end;
end $$;

-- C6. Dos noches pagadas y la encargada quita una: 1,800 pagados de más, que no frenan la
--     salida. Devueltos, queda a mano; otra noche después se cobra entera. Una noche agregada
--     antes de devolver se paga sola con lo que sobraba. El tiempo extra también, y el mapa no
--     dice que corre algo por cobrar hasta que pasa de lo que sobra (también si sobra algo,
--     pero menos de lo que corre). Una noche nueva se lleva las horas de esa salida aunque
--     estén pagadas: lo pagado por ellas cubre parte de la noche.
do $$
declare
  v       uuid;
  v_venta uuid;
  v_lod   uuid;
begin
  begin
    perform pg_temp.vaciar();
    set local role authenticated;
    perform pg_temp.como(pg_temp.u('e1f2'));
    v := pg_temp.entrar('e141', 'e161', 2);
    v_lod := pg_temp.cargo(v, 'lodging');
    v_venta := pg_temp.cobrar(v);
    perform pg_temp.como(pg_temp.u('e1f3'));
    perform hotel_quitar_noches(v, 1, 'Se va antes');
    perform pg_temp.igual(pg_temp.debe(v), '[0, 1800]'::jsonb, 'pagado de más');
    perform pg_temp.igual((select jsonb_build_array(pending, overpaid) from hotel_saldos(pg_temp.u('e1b1')) where stay_id = v),
                          '[0, 1800]'::jsonb, 'en el mapa también');
    begin
      perform hotel_dar_salida(v);
      raise exception 'deshacer';
    exception when others then
      perform pg_temp.igual(sqlerrm, 'deshacer', 'lo pagado de más no frena la salida');
    end;
    begin
      perform hotel_agregar_noches(v, 1);
      perform pg_temp.igual(pg_temp.debe(v), '[0, 0]'::jsonb, 'una noche más usa lo que sobraba');
      raise exception 'deshacer';
    exception when others then
      perform pg_temp.igual(sqlerrm, 'deshacer', 'usar lo que sobraba');
    end;
    begin
      -- Sobran 1,800 y corren una noche y una hora (2,100): sobra algo, pero menos de lo que corre.
      begin
        perform pg_temp.vencer(v, '25 hours');
        perform pg_temp.igual(pg_temp.en_mapa(v), '[0, true]'::jsonb, 'en el mapa, corre más de lo que sobra');
        perform pg_temp.igual(pg_temp.debe(v), '[300, 0]'::jsonb, 'contadas la noche y la hora, falta lo que no cubre');
        raise exception 'deshacer';
      exception when others then
        perform pg_temp.igual(sqlerrm, 'deshacer', 'sobra menos de lo que corre');
      end;
      perform pg_temp.vencer(v, '5 hours');
      perform pg_temp.igual(pg_temp.en_mapa(v), '[0, false]'::jsonb, 'en el mapa, 1,500 de tiempo extra caben en lo que sobra');
      perform pg_temp.igual(pg_temp.debe(v), '[0, 300]'::jsonb, 'contadas las 5 horas, sobran 300');
      -- A las 6 horas entra una noche (1,800) y se van las 5 contadas (1,500): son justo los 300.
      perform pg_temp.vencer(v, '6 hours');
      perform pg_temp.igual(pg_temp.en_mapa(v), '[0, false]'::jsonb, 'en el mapa, la noche nueva sin las horas que quita');
      perform pg_temp.igual(pg_temp.debe(v), '[0, 0]'::jsonb, 'contada la noche, a mano');
      perform pg_temp.vencer(v, '1 hour');
      perform pg_temp.igual(pg_temp.en_mapa(v), '[0, true]'::jsonb, 'en el mapa, ya no sobra: la hora corre');
      perform pg_temp.igual(pg_temp.debe(v), '[300, 0]'::jsonb, 'contada la hora');
      -- Paga esa hora y a las 6 horas entra otra noche, que se la lleva aunque esté pagada: los
      -- 300 pagados cubren parte de la noche.
      begin
        perform pg_temp.cobrar(v);
        perform pg_temp.vencer(v, '6 hours');
        perform pg_temp.igual(pg_temp.en_mapa(v), '[0, true]'::jsonb, 'en el mapa, la noche nueva menos la hora pagada');
        perform pg_temp.igual(pg_temp.debe(v), '[1500, 0]'::jsonb, 'contada la noche, la hora pagada cubre 300');
        raise exception 'deshacer';
      exception when others then
        perform pg_temp.igual(sqlerrm, 'deshacer', 'noche nueva sobre una hora pagada');
      end;
      -- Debe esa hora y una toalla, y otra noche quita la hora: suben 1,500.
      perform hotel_agregar_producto(v, pg_temp.u('e172'), 1);
      perform pg_temp.igual(pg_temp.en_mapa(v), '[325, false]'::jsonb, 'en el mapa, debe y no corre nada');
      perform pg_temp.vencer(v, '6 hours');
      perform pg_temp.igual(pg_temp.en_mapa(v), '[325, true]'::jsonb, 'en el mapa, debe y además corre');
      perform pg_temp.igual(pg_temp.debe(v), '[1825, 0]'::jsonb, 'contada la otra noche');
      raise exception 'deshacer';
    exception when others then
      perform pg_temp.igual(sqlerrm, 'deshacer', 'lo que sobra y el tiempo extra');
    end;

    perform pg_temp.devolver(v_venta, v_lod, 1);
    perform pg_temp.igual(pg_temp.debe(v), '[0, 0]'::jsonb, 'devuelto');
    perform pg_temp.igual((select returned_value from hotel_charges where id = v_lod), 0::numeric, 'era de más: la noche que queda vale igual');
    perform pg_temp.como(pg_temp.u('e1f2'));
    perform hotel_agregar_noches(v, 1);
    perform pg_temp.igual(pg_temp.debe(v), '[1800, 0]'::jsonb, 'otra noche se cobra');
    reset role;
    perform pg_temp.vaciar();
    insert into hot_resultado values ('C6 pagado de más', null);
  exception when others then
    insert into hot_resultado values ('C6 pagado de más', sqlerrm);
  end;
end $$;

-- C7. Devolver sin quitar antes: lo devuelto no vuelve a estar por cobrar, y otra noche sí se
--     cobra. Quitar después la devuelta no deja nada de más. Igual si se devuelven de una vez
--     la noche que sobraba y la que no, y si se devuelven las «4 horas» que ya son una noche.
do $$
declare
  v       uuid;
  v_venta uuid;
  v_lod   uuid;
begin
  begin
    perform pg_temp.vaciar();
    set local role authenticated;
    perform pg_temp.como(pg_temp.u('e1f2'));
    v := pg_temp.entrar('e141', 'e161', 2);
    v_lod := pg_temp.cargo(v, 'lodging');
    v_venta := pg_temp.cobrar(v);
    perform pg_temp.devolver(v_venta, v_lod, 1);
    perform pg_temp.igual(pg_temp.debe(v), '[0, 0]'::jsonb, 'devuelta, no se vuelve a cobrar');
    perform pg_temp.igual((select returned_value from hotel_charges where id = v_lod), 1800::numeric, 'esa noche ya no vale');
    perform pg_temp.como(pg_temp.u('e1f2'));
    perform hotel_agregar_noches(v, 1);
    perform pg_temp.igual(pg_temp.debe(v), '[1800, 0]'::jsonb, 'otra noche se cobra');
    perform hotel_quitar_noches(v, 1, null);
    perform pg_temp.igual(pg_temp.debe(v), '[1800, 0]'::jsonb, 'quitar la devuelta no deja nada de más');
    perform pg_temp.cobrar(v);
    perform pg_temp.igual(pg_temp.debe(v), '[0, 0]'::jsonb, 'y se cobra la que queda');

    -- Pagadas dos, quitada una (sobran 1,800), y se devuelven las dos.
    v := pg_temp.entrar('e142', 'e161', 2);
    v_lod := pg_temp.cargo(v, 'lodging');
    v_venta := pg_temp.cobrar(v);
    perform pg_temp.como(pg_temp.u('e1f3'));
    perform hotel_quitar_noches(v, 1, 'Se va antes');
    perform pg_temp.devolver(v_venta, v_lod, 2);
    perform pg_temp.igual(pg_temp.debe(v), '[0, 0]'::jsonb, 'devueltas las dos');
    perform pg_temp.igual((select returned_value from hotel_charges where id = v_lod), 1800::numeric, 'solo cuenta la que no sobraba');

    -- Las «4 horas» pagadas se descontaron de la noche. Se devuelven: ese dinero tampoco vuelve.
    perform pg_temp.como(pg_temp.u('e1f2'));
    v := pg_temp.entrar('e143', 'e162');
    v_lod := pg_temp.cargo(v, 'lodging');
    v_venta := pg_temp.cobrar(v);
    perform hotel_cambiar_tarifa(v, pg_temp.u('e161'), 1, null);
    perform pg_temp.cobrar(v);
    perform pg_temp.devolver(v_venta, v_lod, 1);
    perform pg_temp.igual(pg_temp.debe(v), '[0, 0]'::jsonb, 'devueltas las 4 horas');
    perform pg_temp.igual((select returned_value from hotel_charges where id = pg_temp.cargo(v, 'lodging')), 800::numeric, 'a cuenta de la noche');
    perform hotel_dar_salida(v);
    reset role;
    perform pg_temp.vaciar();
    insert into hot_resultado values ('C7 devolver sin quitar', null);
  exception when others then
    insert into hot_resultado values ('C7 devolver sin quitar', sqlerrm);
  end;
end $$;

-- C8. Quien paga tiene los minutos de gracia para irse. Paga a los 59 minutos de pasado y sale
--     dos después: no debe otra hora; a los 80, sí, y el mapa lo dice antes de contarla. Abrir
--     el cobro varias veces no para el reloj, y con el aguante vencido el carrito viejo no
--     entra. Con gracia 0 son 5 minutos.
do $$
declare
  v       uuid;
  v_otra  uuid;
  v_items jsonb;
begin
  begin
    perform pg_temp.vaciar();
    set local role authenticated;
    perform pg_temp.como(pg_temp.u('e1f2'));
    v := pg_temp.entrar('e142', 'e162');
    perform pg_temp.vencer(v, '15 minutes');
    perform pg_temp.igual(pg_temp.en_mapa(v), '[800, false]'::jsonb, 'en el mapa, la gracia no corre');
    perform pg_temp.vencer(v, '59 minutes');
    perform pg_temp.igual(pg_temp.debe(v), '[1000, 0]'::jsonb, 'a los 59 minutos, una hora');
    perform pg_temp.cobrar(v);
    perform pg_temp.pasar(v, '2 minutes');
    perform pg_temp.igual(pg_temp.en_mapa(v), '[0, false]'::jsonb, 'en el mapa, quien pagó tiene sus minutos');
    perform pg_temp.igual(pg_temp.debe(v), '[0, 0]'::jsonb, 'a los 61, sin otra hora');
    perform hotel_dar_salida(v);
    perform pg_temp.igual((select count(*)::int from hotel_log where stay_id = v), 0, 'no es una salida tarde sin cobrar');

    v_otra := pg_temp.entrar('e143', 'e162');
    perform pg_temp.vencer(v_otra, '59 minutes');
    perform hotel_preparar_cobro(v_otra, null);
    perform pg_temp.igual((select jsonb_build_array(hold_at = now(), hold_until = now() + interval '15 minutes') from hotel_stays where id = v_otra),
                          '[true, true]'::jsonb, 'el aguante');
    perform pg_temp.pasar(v_otra, '5 minutes');
    v_items := pg_temp.lineas(hotel_preparar_cobro(v_otra, null));
    perform pg_temp.igual((select jsonb_build_array(hold_at = now() - interval '5 minutes', hold_until = now() + interval '10 minutes')
                             from hotel_stays where id = v_otra), '[true, true]'::jsonb, 'abrirlo otra vez no lo alarga');
    perform pg_temp.vender(v_otra, v_items);
    perform pg_temp.igual((select jsonb_build_array(hold_at = now() - interval '5 minutes', hold_until = now() + interval '15 minutes')
                             from hotel_stays where id = v_otra), '[true, true]'::jsonb, 'pagar da los minutos de nuevo');
    perform pg_temp.pasar(v_otra, '16 minutes');
    perform pg_temp.igual(pg_temp.en_mapa(v_otra), '[0, true]'::jsonb, 'en el mapa, a los 80 corre otra hora');
    perform pg_temp.igual(pg_temp.cargos(v_otra, 'extra'), '1 de 1', 'y mirarlo no la apunta');
    perform pg_temp.igual(pg_temp.debe(v_otra), '[200, 0]'::jsonb, 'a los 80, otra hora');
    perform pg_temp.igual(pg_temp.en_mapa(v_otra), '[200, false]'::jsonb, 'en el mapa, ya contada');
    perform pg_temp.debe_fallar(format('select hotel_dar_salida(%L)', v_otra), 'Falta por cobrar%');
    v_items := pg_temp.lineas(hotel_preparar_cobro(v_otra, null));
    perform pg_temp.pasar(v_otra, '60 minutes');
    perform pg_temp.debe_fallar(format('select pg_temp.vender(%L, %L)', v_otra, v_items), '%cambió%');
    perform pg_temp.igual(pg_temp.debe(v_otra), '[400, 0]'::jsonb, 'con el carrito olvidado, sigue corriendo');

    reset role;
    update hotel_settings set grace_minutes = 0 where branch_id = pg_temp.u('e1b1');
    set local role authenticated;
    v := pg_temp.entrar('e141', 'e162');
    perform hotel_preparar_cobro(v, null);
    perform pg_temp.igual((select hold_until from hotel_stays where id = v), now() + interval '5 minutes', 'con gracia 0');
    reset role;
    update hotel_settings set grace_minutes = 15 where branch_id = pg_temp.u('e1b1');
    perform pg_temp.vaciar();
    insert into hot_resultado values ('C8 el aguante del reloj', null);
  exception when others then
    insert into hot_resultado values ('C8 el aguante del reloj', sqlerrm);
  end;
end $$;

-- C9. Se anula la venta de alguien que ya salió: aparece en «Salidas por cobrar», se cobra
--     desde ahí, y la habitación y la salida quedan como estaban.
do $$
declare
  v       uuid;
  v_casa  uuid;
  v_venta uuid;
  v_antes jsonb;
begin
  begin
    perform pg_temp.vaciar();
    set local role authenticated;
    perform pg_temp.como(pg_temp.u('e1f2'));
    v_casa := pg_temp.entrar('e141', 'e161', 1);
    v := pg_temp.entrar('e145', 'e165', 1);
    perform hotel_agregar_producto(v, pg_temp.u('e172'), 2);
    v_venta := pg_temp.cobrar(v);
    perform hotel_dar_salida(v);
    perform hotel_marcar_habitacion(pg_temp.u('e145'), true);
    select to_jsonb(s) into v_antes from hotel_stays s where id = v;
    perform pg_temp.igual((select jsonb_agg(to_jsonb(x)) from hotel_saldos(pg_temp.u('e1b1')) x),
      jsonb_build_array(jsonb_build_object('stay_id', v_casa, 'room_name', '101', 'number', 1, 'guest_name', 'Ana Prueba',
                                           'status', 'in_house', 'pending', 1800, 'overpaid', 0, 'extra_running', false)), 'solo la que está en casa');

    perform pg_temp.anular(v_venta);
    perform pg_temp.como(pg_temp.u('e1f2'));
    perform pg_temp.igual((select jsonb_agg(to_jsonb(x)) from hotel_saldos(pg_temp.u('e1b1')) x where x.stay_id = v),
      jsonb_build_array(jsonb_build_object('stay_id', v, 'room_name', '105', 'number', 2, 'guest_name', 'Ana Prueba',
                                           'status', 'checked_out', 'pending', 2550, 'overpaid', 0, 'extra_running', false)), 'salió y falta por cobrar');
    perform pg_temp.cobrar(v);
    perform pg_temp.igual((select count(*)::int from hotel_saldos(pg_temp.u('e1b1')) where stay_id = v), 0, 'cobrada, ya no sale');
    perform pg_temp.igual((select status from hotel_rooms where id = pg_temp.u('e145')), 'ready', 'la habitación sigue lista');
    perform pg_temp.igual((select to_jsonb(s) - 'hold_at' - 'hold_until' from hotel_stays s where id = v),
                          v_antes - 'hold_at' - 'hold_until', 'la estadía sigue cerrada igual');
    reset role;
    perform pg_temp.vaciar();
    insert into hot_resultado values ('C9 salida por cobrar', null);
  exception when others then
    insert into hot_resultado values ('C9 salida por cobrar', sqlerrm);
  end;
end $$;

-- C10. Cerrar sin pagar pide el permiso y el motivo. Guarda lo que faltó (el agua sí se
--      cobró), libera la habitación y ya no sale por cobrar. Si el huésped vuelve a pagar, se
--      cobra por la venta normal y deja de estar perdido, sin tocar la habitación ni la
--      bitácora. Anular después una venta suya la vuelve a mostrar (ver C21).
do $$
declare
  v       uuid;
  v_venta uuid;
  v_pago  uuid;
begin
  begin
    perform pg_temp.vaciar();
    set local role authenticated;
    perform pg_temp.como(pg_temp.u('e1f2'));
    v := pg_temp.entrar('e141', 'e161', 1);
    perform hotel_agregar_producto(v, pg_temp.u('e171'), 1);
    v_venta := pg_temp.cobrar(v, array[pg_temp.cargo(v, 'product')]);
    perform pg_temp.debe_fallar(format('select hotel_cerrar_sin_pagar(%L, %L)', v, 'Se fue'), 'Esto pide el permiso de anular y perdonar.');
    perform pg_temp.como(pg_temp.u('e1f3'));
    perform pg_temp.debe_fallar(format('select hotel_cerrar_sin_pagar(%L, %L)', v, '  '), 'Escribe el motivo.');
    perform hotel_cerrar_sin_pagar(v, ' Se fue de madrugada ');
    perform pg_temp.igual((select jsonb_build_array(status, checked_out_at = now(), unpaid_amount, closed_reason) from hotel_stays where id = v),
                          '["checked_out", true, 1800, "Se fue de madrugada"]'::jsonb, 'cerrada');
    perform pg_temp.igual((select status from hotel_rooms where id = pg_temp.u('e141')), 'dirty', 'por limpiar');
    perform pg_temp.igual(
      (select jsonb_agg(jsonb_build_array(action, is_reduction, amount_before, amount_after, reason, user_id)) from hotel_log where stay_id = v),
      jsonb_build_array(jsonb_build_array('closed_unpaid', true, 1850, 50, 'Se fue de madrugada', pg_temp.u('e1f3'))), 'queda anotado');
    perform pg_temp.igual((select count(*)::int from hotel_saldos(pg_temp.u('e1b1'))), 0, 'no sale por cobrar');
    -- Al otro día vuelve y paga lo que faltó.
    perform pg_temp.igual(pg_temp.debe(v), '[1800, 0]'::jsonb, 'lo que faltó sigue en la cuenta');
    v_pago := pg_temp.cobrar(v);
    perform pg_temp.igual((select jsonb_build_array(hotel_stay_id, total) from sales where id = v_pago), jsonb_build_array(v, 1800), 'la venta');
    perform pg_temp.igual((select jsonb_build_array(status, unpaid_amount, closed_reason, charging) from hotel_stays where id = v),
                          '["checked_out", null, "Se fue de madrugada", null]'::jsonb, 'pagado, ya no está perdido');
    perform pg_temp.igual(pg_temp.debe(v), '[0, 0]'::jsonb, 'nada por cobrar');
    perform pg_temp.igual((select status from hotel_rooms where id = pg_temp.u('e141')), 'dirty', 'la habitación no se toca');
    perform pg_temp.igual((select count(*)::int from hotel_log where stay_id = v), 1, 'la bitácora no cambia');
    perform pg_temp.igual((select count(*)::int from hotel_saldos(pg_temp.u('e1b1'))), 0, 'tampoco sale por cobrar');
    perform pg_temp.anular(v_venta);
    perform pg_temp.igual((select pending from hotel_saldos(pg_temp.u('e1b1')) where stay_id = v), 50::numeric, 'anulando la del agua, vuelve');

    -- Sin deuda no hay nada que cerrar así.
    perform pg_temp.como(pg_temp.u('e1f3'));
    v := pg_temp.entrar('e142', 'e162');
    perform pg_temp.cobrar(v);
    perform pg_temp.debe_fallar(format('select hotel_cerrar_sin_pagar(%L, %L)', v, 'x'), '%nada por cobrar%');
    reset role;
    perform pg_temp.vaciar();
    insert into hot_resultado values ('C10 cerrar sin pagar', null);
  exception when others then
    insert into hot_resultado values ('C10 cerrar sin pagar', sqlerrm);
  end;
end $$;

-- C11. Con el interruptor apagado, quien se pasa dos horas se puede ir sin deber nada, pero
--      queda anotado con sus minutos. Dentro de la gracia no. Con el interruptor encendido y
--      una tarifa sin hora extra es lo mismo; si el tiempo se cobró o se perdonó, no.
do $$
declare
  v uuid;
begin
  begin
    perform pg_temp.vaciar();
    update hotel_settings set overtime_hourly = false where branch_id = pg_temp.u('e1b1');
    set local role authenticated;
    perform pg_temp.como(pg_temp.u('e1f2'));
    v := pg_temp.entrar('e142', 'e162');
    perform pg_temp.cobrar(v);
    perform pg_temp.pasar(v, '6 hours');
    perform pg_temp.igual(pg_temp.debe(v), '[0, 0]'::jsonb, 'no debe nada');
    perform pg_temp.igual(pg_temp.en_mapa(v), '[0, false]'::jsonb, 'ni corre nada en el mapa');
    perform pg_temp.igual(hotel_cuenta(v)->'overdueMinutes', '120'::jsonb, 'dice cuánto se pasó');
    perform hotel_dar_salida(v);
    perform pg_temp.igual((select jsonb_agg(jsonb_build_array(action, is_reduction, amount_before, amount_after, reason, details)) from hotel_log where stay_id = v),
                          '[["late_no_charge", false, 800, 800, null, {"minutes": 120}]]'::jsonb, 'anotada');

    v := pg_temp.entrar('e143', 'e162');
    perform pg_temp.cobrar(v);
    perform pg_temp.pasar(v, '4 hours 10 minutes');
    perform hotel_dar_salida(v);
    perform pg_temp.igual((select count(*)::int from hotel_log where stay_id = v), 0, 'a los 10 minutos no');

    reset role;
    update hotel_settings set overtime_hourly = true where branch_id = pg_temp.u('e1b1');
    update hotel_rooms set status = 'ready' where id in (pg_temp.u('e142'), pg_temp.u('e143'));
    set local role authenticated;
    v := pg_temp.entrar('e142', 'e164');
    perform pg_temp.cobrar(v);
    perform pg_temp.pasar(v, '5 hours');
    perform hotel_dar_salida(v);
    perform pg_temp.igual((select details from hotel_log where stay_id = v), '{"minutes": 60}'::jsonb, 'tarifa sin hora extra');

    perform pg_temp.como(pg_temp.u('e1f3'));
    v := pg_temp.entrar('e143', 'e162');
    perform pg_temp.cobrar(v);
    perform pg_temp.pasar(v, '5 hours');
    perform pg_temp.igual(pg_temp.en_mapa(v), '[0, true]'::jsonb, 'en el mapa, la hora sin contar');
    perform hotel_perdonar_extra(v, 'Cortesía');
    perform pg_temp.igual(pg_temp.en_mapa(v), '[0, false]'::jsonb, 'en el mapa, perdonada');
    perform hotel_dar_salida(v);
    perform pg_temp.igual((select jsonb_agg(action) from hotel_log where stay_id = v), '["waive_extra"]'::jsonb, 'perdonado: una sola nota');
    reset role;
    perform pg_temp.vaciar();
    insert into hot_resultado values ('C11 salida tarde sin cobrar', null);
  exception when others then
    insert into hot_resultado values ('C11 salida tarde sin cobrar', sqlerrm);
  end;
end $$;

-- C12. Una venta normal de una empresa sin Hotel sale igual que siempre, columna por columna.
--      (Este caso pasa también con la función de antes: lo esperado es lo que ella grababa.)
--      Cambiar o borrar sus líneas por la API no lo deja el permiso de la tabla (20261216090000).
--      `trade_in_total` es de «Artículo como parte de pago» (20261230110000): sin artículos, 0.
do $$
declare
  v_sale sales;
begin
  begin
    set local role authenticated;
    perform pg_temp.como(pg_temp.u('e2f1'));
    v_sale := create_sale_with_items(
      jsonb_build_object('branch_id', pg_temp.u('e2b1'), 'subtotal', 165, 'itbis_amount', 29.7, 'total', 194.7,
                         'itbis_included', false, 'payment_method', 'transfer', 'payment_status', 'paid', 'amount_paid', 194.7,
                         'payment_reference', 'REF-1', 'ncf_type', 'consumer', 'ncf_requested', false, 'notes', 'Prueba',
                         'user_name', 'Otto Otra', 'user_email', 'hotel-otra@prueba.invalid'),
      jsonb_build_array(
        jsonb_build_object('product_id', pg_temp.u('e271'), 'product_name', 'Refresco', 'quantity', 2, 'price', 60, 'itbis', true, 'unit', 'und'),
        jsonb_build_object('product_id', pg_temp.u('e271'), 'product_name', 'Refresco', 'quantity', 1, 'price', 60, 'custom_price', 45, 'itbis', true, 'unit', 'und')));
    perform pg_temp.igual(to_jsonb(v_sale) - 'id', jsonb_build_object(
      'company_id', pg_temp.u('e2a0'), 'branch_id', pg_temp.u('e2b1'), 'user_id', pg_temp.u('e2f1'), 'customer_id', null,
      'subtotal', 165, 'itbis_amount', 29.7, 'total', 194.7, 'payment_method', 'transfer', 'payment_status', 'paid', 'amount_paid', 194.7,
      'payment_reference', 'REF-1', 'ncf', null, 'ncf_type', 'consumer', 'notes', 'Prueba', 'financing_details', null,
      'user_name', 'Otto Otra', 'user_email', 'hotel-otra@prueba.invalid', 'created_at', now(), 'quote_id', null, 'coupon_id', null)
      || jsonb_build_object(
      'down_payment_method', null, 'down_payment_reference', null, 'itbis_included', false, 'cancelled_at', null, 'ncf_requested', false,
      'seller_id', pg_temp.u('e2f1'), 'seller_name', 'Otto Otra', 'commission_rate', null, 'service_id', null, 'recovered_at', null,
      'written_off_amount', null, 'restaurant_order_id', null, 'propina_legal', 0, 'returned_total', 0, 'returned_subtotal', 0,
      'returned_itbis', 0, 'returned_propina', 0, 'hotel_stay_id', null, 'trade_in_total', 0), 'la venta');
    perform pg_temp.igual((select to_jsonb(s) from sales s where id = v_sale.id), to_jsonb(v_sale), 'quedó como la devolvió');
    perform pg_temp.igual(
      (select jsonb_agg(to_jsonb(i) - 'id' order by i.quantity desc) from sale_items i where sale_id = v_sale.id),
      (select jsonb_agg(jsonb_build_object(
                'sale_id', v_sale.id, 'company_id', pg_temp.u('e2a0'), 'product_id', pg_temp.u('e271'), 'product_name', 'Refresco',
                'quantity', l.q, 'price', 60, 'custom_price', l.c, 'itbis', true, 'cost', 30, 'unit', 'und', 'is_quick', false,
                'presentation_id', null, 'presentation_name', null, 'units_per', 1, 'service_item_id', null, 'vehicle_id', null,
                'restaurant_item_id', null, 'returned_quantity', 0, 'hotel_charge_id', null, 'propina', null) order by l.q desc)
         from (values (2, null), (1, 45)) l(q, c)), 'sus líneas');
    perform pg_temp.igual((select stock from products where id = pg_temp.u('e271')), 7::numeric, 'las existencias');

    perform pg_temp.debe_fallar(format('update sale_items set price = 61, quantity = 3 where sale_id = %L', v_sale.id), 'permission denied for table sale_items');
    perform pg_temp.debe_fallar(format('delete from sale_items where sale_id = %L', v_sale.id), 'permission denied for table sale_items');
    reset role;
    perform pg_temp.igual((select jsonb_build_array(prosecdef, proconfig, pg_get_userbyid(proowner)) from pg_proc
                            where oid = 'public.create_sale_with_items(jsonb,jsonb)'::regprocedure),
                          '[false, ["search_path=public"], "postgres"]'::jsonb, 'la función: quien la llama, su ruta y su dueño');
    perform pg_temp.igual((select proacl::text from pg_proc where oid = 'public.create_sale_with_items(jsonb,jsonb)'::regprocedure),
                          '{=X/postgres,postgres=X/postgres,anon=X/postgres,authenticated=X/postgres,service_role=X/postgres}', 'y sus grants');
    insert into hot_resultado values ('C12 venta de otra empresa', null);
  exception when others then
    insert into hot_resultado values ('C12 venta de otra empresa', sqlerrm);
  end;
end $$;

-- C13. Nadie marca una estadía como cobrada a mano. Crear una línea de Hotel, o una venta con
--      estadía, lo para el trigger. Cambiar o borrar, el permiso de la tabla (el de `sale_items`,
--      desde 20261216090000), que se mira antes que los triggers. Llamar hotel_vincular_venta
--      directo no cobra nada.
--      Por si ese permiso vuelve, los mismos cambios se repiten como el dueño de las tablas, con
--      la sesión de recepción puesta: así corre una función SECURITY DEFINER. Tiene el permiso y
--      no lo filtra la RLS; y el trigger no lo deja pasar, porque hay usuario y no es el super
--      administrador. Las demás líneas de esa venta sí se cambian y se borran.
do $$
declare
  v         uuid;
  v_casa    uuid;
  v_venta   uuid;
  v_normal  uuid;
  v_lod     uuid;
  v_linea   uuid;
  v_suelta  uuid;
  v_cambios text[];
  v_sql     text;
begin
  begin
    perform pg_temp.vaciar();
    set local role authenticated;
    perform pg_temp.como(pg_temp.u('e1f2'));
    v := pg_temp.entrar('e141', 'e161', 2);
    v_casa := pg_temp.entrar('e142', 'e161', 1);
    v_venta := pg_temp.vender(v, pg_temp.lineas(hotel_preparar_cobro(v, null)) || pg_temp.toalla());
    v_normal := pg_temp.vender(null, pg_temp.toalla());
    v_lod := pg_temp.cargo(v_casa, 'lodging');
    select id into v_linea from sale_items where sale_id = v_venta and hotel_charge_id is not null;
    select id into v_suelta from sale_items where sale_id = v_venta and hotel_charge_id is null;
    perform hotel_preparar_cobro(v_casa, null);

    foreach v_sql in array array[
      format('insert into sales (branch_id, total, hotel_stay_id) values (%L, 1800, %L)', pg_temp.u('e1b1'), v_casa),
      format('insert into sale_items (sale_id, product_name, quantity, price, hotel_charge_id) values (%L, ''x'', 1, 1800, %L)', v_normal, v_lod)]
    loop
      perform pg_temp.debe_fallar(v_sql, '%de Hotel no se cambia a mano%');
    end loop;
    v_cambios := array[
      format('update sale_items set hotel_charge_id = %L where id = %L', v_lod, v_suelta),
      format('update sale_items set hotel_charge_id = %L where id = %L', v_lod, v_linea),
      format('update sale_items set hotel_charge_id = null where id = %L', v_linea),
      format('update sale_items set sale_id = %L where id = %L', v_normal, v_linea),
      format('update sale_items set product_id = %L where id = %L', pg_temp.u('e172'), v_linea),
      format('update sale_items set quantity = 9 where id = %L', v_linea),
      format('update sale_items set price = 1 where id = %L', v_linea),
      format('update sale_items set custom_price = 1 where id = %L', v_linea),
      format('delete from sale_items where id = %L', v_linea)];
    foreach v_sql in array v_cambios loop
      perform pg_temp.debe_fallar(v_sql, 'permission denied for table sale_items');
    end loop;
    perform pg_temp.debe_fallar(format('update sales set hotel_stay_id = %L where id = %L', v_casa, v_normal), 'permission denied for table sales');
    perform pg_temp.debe_fallar(format('delete from sales where id = %L', v_venta), 'permission denied for table sales');
    perform pg_temp.debe_fallar(format('select hotel_vincular_venta(%L)', v_venta), 'Solo se usa al grabar una venta.');
    perform hotel_vincular_venta(v_normal);
    perform pg_temp.igual(pg_temp.debe(v), '[0, 0]'::jsonb, 'la cobrada sigue cobrada');
    perform pg_temp.igual(pg_temp.debe(v_casa), '[1800, 0]'::jsonb, 'y la otra por cobrar');
    perform pg_temp.igual((select charging is not null from hotel_stays where id = v_casa), true, 'con su cobro abierto');

    -- El dueño de las tablas, con la sesión de recepción: ahora los para el trigger.
    reset role;
    foreach v_sql in array v_cambios loop
      perform pg_temp.debe_fallar(v_sql, '%de Hotel no se cambia a mano%');
    end loop;
    -- Lo que no es de Hotel, aunque vaya en la misma venta, no lo para.
    update sale_items set price = 26 where id = v_suelta;
    perform pg_temp.igual((select price from sale_items where id = v_suelta), 26::numeric, 'la toalla se edita');
    delete from sale_items where id = v_suelta;
    perform pg_temp.igual((select count(*)::int from sale_items where id = v_suelta), 0, 'y se borra');
    perform pg_temp.vaciar();
    perform pg_temp.igual((select jsonb_build_array(s.hotel_stay_id, i.hotel_charge_id) from sales s join sale_items i on i.sale_id = s.id where i.id = v_linea),
                          '[null, null]'::jsonb, 'borrada la estadía, la venta queda sin el enlace');
    insert into hot_resultado values ('C13 a mano no', null);
  exception when others then
    insert into hot_resultado values ('C13 a mano no', sqlerrm);
  end;
end $$;

-- C14. Con la empresa suspendida la cuenta se ve, sin correr el reloj (que escribe), y no se
--      cobra, ni se da salida, ni se cierra. El mapa dice que hay horas, o una noche, sin contar.
do $$
declare
  v       uuid;
  v_noche uuid;
  v_antes companies.status%type;
begin
  begin
    perform pg_temp.vaciar();
    set local role authenticated;
    perform pg_temp.como(pg_temp.u('e1f2'));
    v := pg_temp.entrar('e142', 'e162');
    perform pg_temp.vencer(v, '65 minutes');
    v_noche := pg_temp.entrar('e141', 'e161', 1);
    perform pg_temp.vencer(v_noche, '5 hours 30 minutes');
    reset role;
    perform set_config('request.jwt.claims', '', true);
    select status into v_antes from companies where id = pg_temp.u('e1a0');
    update companies set status = 'suspended' where id = pg_temp.u('e1a0');
    set local role authenticated;
    perform pg_temp.como(pg_temp.u('e1f3'));
    perform pg_temp.igual(pg_temp.debe(v), '[800, 0]'::jsonb, 'se ve, sin el tiempo extra');
    perform pg_temp.igual(hotel_cuenta(v)->'overdueMinutes', '65'::jsonb, 'y cuánto se pasó');
    perform pg_temp.igual(pg_temp.en_mapa(v), '[800, true]'::jsonb, 'en el mapa, horas sin contar');
    perform pg_temp.igual(pg_temp.en_mapa(v_noche), '[1800, true]'::jsonb, 'en el mapa, otra noche sin contar');
    perform pg_temp.debe_fallar(format('select hotel_preparar_cobro(%L, null)', v), '%está suspendida%');
    perform pg_temp.debe_fallar(format('select hotel_dar_salida(%L)', v), '%está suspendida%');
    perform pg_temp.debe_fallar(format('select hotel_cerrar_sin_pagar(%L, %L)', v, 'x'), '%está suspendida%');
    reset role;
    perform set_config('request.jwt.claims', '', true);
    update companies set status = v_antes where id = pg_temp.u('e1a0');
    perform pg_temp.vaciar();
    insert into hot_resultado values ('C14 suspendida', null);
  exception when others then
    insert into hot_resultado values ('C14 suspendida', sqlerrm);
  end;
end $$;

-- C15. La tarifa se apagó y el agua se archivó con el huésped dentro: lo que ya está en la
--      cuenta se cobra igual.
do $$
declare
  v       uuid;
  v_venta uuid;
begin
  begin
    perform pg_temp.vaciar();
    set local role authenticated;
    perform pg_temp.como(pg_temp.u('e1f2'));
    v := pg_temp.entrar('e145', 'e165', 1);
    perform hotel_agregar_producto(v, pg_temp.u('e171'), 1);
    reset role;
    update hotel_rates set is_active = false where id = pg_temp.u('e165');
    update products set is_active = false, archived_at = now() where id in (pg_temp.u('e195'), pg_temp.u('e171'));
    set local role authenticated;
    v_venta := pg_temp.cobrar(v);
    perform pg_temp.igual((select total from sales where id = v_venta), 2550::numeric, 'cobrado');
    perform hotel_dar_salida(v);
    reset role;
    update hotel_rates set is_active = true where id = pg_temp.u('e165');
    update products set is_active = true, archived_at = null where id in (pg_temp.u('e195'), pg_temp.u('e171'));
    update products set stock = 3 where id = pg_temp.u('e171');
    perform pg_temp.vaciar();
    insert into hot_resultado values ('C15 artículo archivado', null);
  exception when others then
    insert into hot_resultado values ('C15 artículo archivado', sqlerrm);
  end;
end $$;

-- C16. Limpieza, la otra sucursal y la otra empresa no ven la cuenta ni cobran. Una venta de
--      otra sucursal o de otra empresa no paga esta estadía, y una anulada no se cobra.
do $$
declare
  v       uuid;
  v_user  uuid;
  v_sql   text;
  v_items jsonb;
begin
  begin
    perform pg_temp.vaciar();
    set local role authenticated;
    perform pg_temp.como(pg_temp.u('e1f3'));
    v := pg_temp.entrar('e141', 'e161', 1);
    foreach v_user in array array[pg_temp.u('e1f4'), pg_temp.u('e1f5'), pg_temp.u('e2f1')] loop
      perform pg_temp.como(v_user);
      perform pg_temp.debe_fallar(format('select hotel_cuenta(%L)', v), 'Estadía no encontrada.');
      perform pg_temp.debe_fallar(format('select * from hotel_saldos(%L)', pg_temp.u('e1b1')), 'Sucursal no encontrada.');
      foreach v_sql in array array[format('select hotel_preparar_cobro(%L, null)', v), format('select hotel_dar_salida(%L)', v),
                                   format('select hotel_cerrar_sin_pagar(%L, %L)', v, 'x')] loop
        perform pg_temp.debe_fallar(v_sql, case when v_user <> pg_temp.u('e1f4') then 'Estadía no encontrada.'
                                                when v_sql like '%sin_pagar%' then 'Esto pide el permiso de anular y perdonar.'
                                                else 'Tu rol no permite cambiar estadías.' end);
      end loop;
    end loop;

    perform pg_temp.como(pg_temp.u('e1f1'));
    v_items := pg_temp.lineas(hotel_preparar_cobro(v, null));
    perform pg_temp.debe_fallar(format('select pg_temp.vender(%L, %L, %L)', v, v_items, pg_temp.u('e1b2')), '%otra sucursal%');
    perform pg_temp.como(pg_temp.u('e2f1'));
    perform pg_temp.debe_fallar(format('select pg_temp.vender(%L, %L, %L)', v,
      jsonb_set(pg_temp.toalla(), '{0,product_id}', to_jsonb(pg_temp.u('e271'))), pg_temp.u('e2b1')), 'Estadía no encontrada.');

    perform pg_temp.como(pg_temp.u('e1f3'));
    perform hotel_anular_estadia(v, 'No se quedó');
    perform pg_temp.debe_fallar(format('select pg_temp.vender(%L, %L)', v, v_items), 'Esta estadía está anulada.');
    perform pg_temp.igual(pg_temp.debe(v), '[0, 0]'::jsonb, 'anulada no debe nada');
    perform pg_temp.igual((select count(*)::int from sales where hotel_stay_id = v), 0, 'sin ventas');
    reset role;
    perform pg_temp.vaciar();
    insert into hot_resultado values ('C16 quién cobra', null);
  exception when others then
    insert into hot_resultado values ('C16 quién cobra', sqlerrm);
  end;
end $$;

-- C17. Cómo se llama cada línea en la factura.
do $$
declare
  v       uuid;
  v_horas uuid;
begin
  begin
    perform pg_temp.vaciar();
    perform pg_temp.como(pg_temp.u('e1f2'));
    v := pg_temp.entrar('e142', 'e161', 2);
    perform pg_temp.fechar(v, '2099-12-15 20:00', '2099-12-17 13:00');
    perform pg_temp.igual(pg_temp.faltan(v), '[["Habitación 102 · Noche (15 al 17 de dic.)", 2, 1800]]'::jsonb, 'mismo mes');
    perform hotel_agregar_noches(v, 1);
    perform pg_temp.igual(pg_temp.faltan(v), '[["Habitación 102 · Noche (15 al 18 de dic.)", 3, 1800]]'::jsonb, 'una noche más');
    v_horas := pg_temp.entrar('e143', 'e162');
    perform pg_temp.fechar(v_horas, '2099-12-15 14:00', '2099-12-15 18:00');
    perform pg_temp.igual(pg_temp.faltan(v_horas), '[["Habitación 103 · 4 horas (15 de dic., 2:00 p. m.)", 1, 800]]'::jsonb, 'por horas');
    perform pg_temp.fechar(v_horas, '2099-03-01 00:05', '2099-03-01 04:05');
    perform pg_temp.igual(pg_temp.faltan(v_horas)->0->>0, 'Habitación 103 · 4 horas (1 de mar., 12:05 a. m.)', 'de madrugada');
    perform pg_temp.vencer(v_horas, '65 minutes');
    perform pg_temp.corre(v_horas);
    perform pg_temp.igual(pg_temp.faltan(v_horas)->1, '["Habitación 103 · hora extra", 2, 200]'::jsonb, 'hora extra');
    perform pg_temp.vaciar();

    -- Llegó a las 2 de la mañana del 16: es la noche del 15.
    v := pg_temp.entrar('e142', 'e161', 1);
    perform pg_temp.fechar(v, '2099-09-16 02:00', '2099-09-16 13:00');
    perform pg_temp.igual(pg_temp.faltan(v)->0->>0, 'Habitación 102 · Noche (15 al 16 de sept.)', 'llegó de madrugada');
    perform pg_temp.vencer(v, '20 minutes');
    perform pg_temp.corre(v);
    perform pg_temp.igual(pg_temp.faltan(v)->1, '["Habitación 102 · salida tarde", 1, 300]'::jsonb, 'salida tarde');
    perform pg_temp.vaciar();
    perform set_config('request.jwt.claims', '', true);
    insert into hot_resultado values ('C17 nombres en la factura', null);
  exception when others then
    insert into hot_resultado values ('C17 nombres en la factura', sqlerrm);
  end;
end $$;

-- C18. Borrar la empresa (el super administrador) sigue pasando con ventas de Hotel. Se
--      deshace aquí mismo.
do $$
declare
  v uuid;
begin
  begin
    perform pg_temp.vaciar();
    set local role authenticated;
    perform pg_temp.como(pg_temp.u('e1f2'));
    v := pg_temp.entrar('e141', 'e161', 1);
    perform pg_temp.cobrar(v);
    reset role;
    perform set_config('request.jwt.claims', '', true);
    begin
      -- Una empresa con notas de crédito o con recetas no se deja borrar (es de antes de Hotel):
      -- fuera las de los otros casos.
      delete from credit_notes where company_id = pg_temp.u('e1a0');
      delete from recipe_items where company_id = pg_temp.u('e1a0');
      insert into auth.users (id, instance_id, aud, role, email, raw_user_meta_data, raw_app_meta_data, created_at, updated_at) values
        (pg_temp.u('e2f2'), '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
         'hotel-super@prueba.invalid', '{"name":"Sol Súper"}', '{}', now(), now());
      update profiles set is_super_admin = true where id = pg_temp.u('e2f2');
      perform pg_temp.como(pg_temp.u('e2f2'));
      perform delete_company_cascade(pg_temp.u('e1a0'));
      perform pg_temp.igual(
        (select (select count(*) from companies where id = pg_temp.u('e1a0')) + (select count(*) from sales where company_id = pg_temp.u('e1a0'))
                + (select count(*) from hotel_stays where company_id = pg_temp.u('e1a0'))), 0::bigint, 'no queda nada');
      raise exception 'deshacer';
    exception when others then
      perform pg_temp.igual(sqlerrm, 'deshacer', 'borrar la empresa');
    end;
    perform set_config('request.jwt.claims', '', true);
    perform pg_temp.vaciar();
    insert into hot_resultado values ('C18 borrar la empresa', null);
  exception when others then
    insert into hot_resultado values ('C18 borrar la empresa', sqlerrm);
  end;
end $$;

-- C19. Ventas pequeñas en cadena no paran el reloj. Cada una daba otros quince minutos desde la
--      hora aguantada: con un agua a RD$1 de vez en cuando se salía horas tarde sin deber nada
--      ni dejar rastro. Pagar en el último minuto sí da los suyos completos.
do $$
declare
  v       uuid;
  v_items jsonb;
begin
  begin
    perform pg_temp.vaciar();
    set local role authenticated;
    perform pg_temp.como(pg_temp.u('e1f2'));
    v := pg_temp.entrar('e142', 'e162');
    perform pg_temp.cobrar(v);
    perform pg_temp.pasar(v, '4 hours 14 minutes');
    perform hotel_agregar_producto(v, pg_temp.u('e172'), 1);
    v_items := jsonb_set(pg_temp.lineas(hotel_preparar_cobro(v, null)), '{0,custom_price}', '1');
    perform pg_temp.pasar(v, '15 minutes');
    perform pg_temp.vender(v, v_items);
    perform pg_temp.igual((select hold_until from hotel_stays where id = v), now() + interval '15 minutes', 'pagar en el último minuto');
    perform pg_temp.pasar(v, '14 minutes');
    perform hotel_agregar_producto(v, pg_temp.u('e172'), 1);
    perform pg_temp.vender(v, jsonb_set(pg_temp.lineas(hotel_preparar_cobro(v, null)), '{0,custom_price}', '1'));
    perform pg_temp.igual((select hold_until from hotel_stays where id = v), now() + interval '1 minute', 'la segunda venta no lo alarga');
    perform pg_temp.pasar(v, '1 minute');
    perform hotel_agregar_producto(v, pg_temp.u('e172'), 1);
    perform pg_temp.vender(v, jsonb_set(pg_temp.lineas(hotel_preparar_cobro(v, null)), '{0,custom_price}', '1'));
    perform pg_temp.igual(pg_temp.debe(v), '[0, 0]'::jsonb, 'a los 44 minutos todavía se puede ir');
    perform pg_temp.pasar(v, '1 minute');
    perform pg_temp.igual(pg_temp.debe(v), '[200, 0]'::jsonb, 'a los 45, la hora');
    perform pg_temp.pasar(v, '2 hours 15 minutes');
    perform pg_temp.igual(pg_temp.debe(v), '[600, 0]'::jsonb, 'a las 3 horas, las tres');
    perform pg_temp.debe_fallar(format('select hotel_dar_salida(%L)', v), 'Falta por cobrar%');

    -- Sin cobro de tiempo extra no debe nada, pero queda anotado.
    reset role;
    update hotel_settings set overtime_hourly = false where branch_id = pg_temp.u('e1b1');
    set local role authenticated;
    v := pg_temp.entrar('e143', 'e162');
    perform pg_temp.cobrar(v);
    perform pg_temp.pasar(v, '4 hours');
    for i in 1..3 loop
      perform pg_temp.pasar(v, '14 minutes');
      perform hotel_agregar_producto(v, pg_temp.u('e172'), 1);
      perform pg_temp.vender(v, jsonb_set(pg_temp.lineas(hotel_preparar_cobro(v, null)), '{0,custom_price}', '1'));
    end loop;
    perform pg_temp.pasar(v, '13 minutes');
    perform hotel_dar_salida(v);
    perform pg_temp.igual((select jsonb_agg(jsonb_build_array(action, details)) from hotel_log where stay_id = v),
                          '[["late_no_charge", {"minutes": 55}]]'::jsonb, 'la salida tarde, anotada');
    reset role;
    perform pg_temp.vaciar();
    insert into hot_resultado values ('C19 ventas en cadena', null);
  exception when others then
    insert into hot_resultado values ('C19 ventas en cadena', sqlerrm);
  end;
end $$;

-- C20. El total de la venta no puede ser menor que sus líneas: con las líneas exactas y un total
--      de 1, la habitación quedaba pagada por un peso. Los totales buenos los calculó el POS
--      (`totalesDeCobro`): una noche de 1,800 y 2.25 toallas de 47.25 con 7 % de descuento del
--      cliente (43.94), con el ITBIS incluido, aparte y exenta. Tampoco vale cuadrarlo con una
--      línea en negativo, ni un total que no es un número.
do $$
declare
  v       record;
  v_stay  uuid;
  v_items jsonb;
  v_error text := 'El total de la venta es menor que la suma de sus líneas. Vuelve a abrir el cobro desde Hotel.';
begin
  begin
    perform pg_temp.vaciar();
    update products set price = 47.25 where id = pg_temp.u('e172');
    set local role authenticated;
    perform pg_temp.como(pg_temp.u('e1f2'));
    for v in select * from (values
      ('e141', true, '{"subtotal": 1624.29, "itbis_amount": 274.58, "total": 1898.87, "amount_paid": 1898.87, "itbis_included": true}'::jsonb),
      ('e142', true, '{"subtotal": 1898.87, "itbis_amount": 324, "total": 2222.86, "amount_paid": 2222.86, "itbis_included": false}'),
      ('e143', false, '{"subtotal": 1898.87, "itbis_amount": 0, "total": 1898.87, "amount_paid": 1898.87, "itbis_included": false, "ncf_type": "regimen_especial"}')
    ) x(cuarto, itbis, venta)
    loop
      v_stay := pg_temp.entrar(v.cuarto, 'e161', 1);
      perform hotel_agregar_producto(v_stay, pg_temp.u('e172'), 2.25);
      select jsonb_agg(case when x.l->>'product_id' = pg_temp.u('e172')::text
                            then x.l || '{"custom_price": 43.94, "itbis": false}' else x.l || jsonb_build_object('itbis', v.itbis) end order by x.n)
        into v_items
        from jsonb_array_elements(pg_temp.lineas(hotel_preparar_cobro(v_stay, null))) with ordinality x(l, n);
      perform pg_temp.debe_fallar(format('select pg_temp.vender(%L, %L, null, %L)', v_stay, v_items, v.venta || '{"total": 1}'), v_error);
      perform pg_temp.debe_fallar(format('select pg_temp.vender(%L, %L, null, %L)', v_stay, v_items, v.venta || '{"total": 1898.85}'), v_error);
      -- También cuenta lo que se sume en el POS.
      perform pg_temp.debe_fallar(format('select pg_temp.vender(%L, %L, null, %L)', v_stay, v_items || pg_temp.toalla(), v.venta || '{"total": 1898.87}'), v_error);
      perform pg_temp.debe_fallar(format('select pg_temp.vender(%L, %L, null, %L)', v_stay,
        v_items || jsonb_set(pg_temp.toalla(), '{0,custom_price}', '-1897.87'), v.venta || '{"total": 1}'), v_error);
      perform pg_temp.debe_fallar(format('select pg_temp.vender(%L, %L, null, %L)', v_stay, v_items, v.venta || '{"total": "NaN"}'), v_error);
      perform pg_temp.vender(v_stay, v_items, null, v.venta);
      perform pg_temp.igual(pg_temp.debe(v_stay), '[0, 0]'::jsonb, 'el total del POS entra en la ' || v.cuarto);
    end loop;

    -- Una venta sin estadía sigue como siempre: la base no mira su total.
    perform pg_temp.vender(null, pg_temp.toalla(), null, '{"total": 1}');
    reset role;
    update products set price = 25 where id = pg_temp.u('e172');
    perform pg_temp.vaciar();
    insert into hot_resultado values ('C20 el total de la venta', null);
  exception when others then
    insert into hot_resultado values ('C20 el total de la venta', sqlerrm);
  end;
end $$;

-- C21. Cerrada debiendo un agua de 50 y, al otro día, se anula su venta de 3,600 para rehacerla
--      con comprobante: vuelve a salir por cobrar y se cobra. Cobrada, solo quedan los 50 que ya
--      se dieron por perdidos y se esconde sola. Si no vuelve a pagar, se cierra otra vez: con el
--      mismo permiso y motivo, sin tocar la habitación (ya tiene otro huésped) ni la salida. Un
--      carrito abierto antes de cerrarla no entra. Si después vuelve y paga por partes, lo
--      perdido baja con cada pago, y sigue sin salir por cobrar.
do $$
declare
  v       uuid;
  v_otra  uuid;
  v_lod   uuid;
  v_venta uuid;
  v_items jsonb;
begin
  begin
    perform pg_temp.vaciar();
    set local role authenticated;
    perform pg_temp.como(pg_temp.u('e1f2'));
    v := pg_temp.entrar('e141', 'e161', 2);
    perform hotel_agregar_producto(v, pg_temp.u('e171'), 1);
    v_lod := pg_temp.cargo(v, 'lodging');
    v_venta := pg_temp.cobrar(v, array[v_lod]);
    perform pg_temp.como(pg_temp.u('e1f3'));
    perform hotel_cerrar_sin_pagar(v, 'Dejó el agua');
    reset role;
    update hotel_stays set checked_out_at = now() - interval '1 day' where id = v;
    update hotel_rooms set status = 'ready' where id = pg_temp.u('e141');
    set local role authenticated;
    perform pg_temp.como(pg_temp.u('e1f2'));
    perform pg_temp.entrar('e141', 'e162');

    perform pg_temp.anular(v_venta);
    perform pg_temp.como(pg_temp.u('e1f2'));
    perform pg_temp.igual((select jsonb_build_array(status, pending) from hotel_saldos(pg_temp.u('e1b1')) where stay_id = v),
                          '["checked_out", 3650]'::jsonb, 'anulada, vuelve a salir por cobrar');
    v_items := pg_temp.lineas(hotel_preparar_cobro(v, array[v_lod]));
    v_venta := pg_temp.vender(v, v_items);
    perform pg_temp.igual(pg_temp.faltan(v), '[["Agua", 1, 50]]'::jsonb, 'queda el agua');
    perform pg_temp.igual((select count(*)::int from hotel_saldos(pg_temp.u('e1b1')) where stay_id = v), 0, 'cobrada, se esconde sola');
    perform pg_temp.debe_fallar(format('select pg_temp.vender(%L, %L)', v, v_items), 'Esta estadía se cerró sin pagar. Vuelve a abrir el cobro desde Hotel.');
    perform pg_temp.como(pg_temp.u('e1f3'));
    perform pg_temp.debe_fallar(format('select hotel_cerrar_sin_pagar(%L, %L)', v, 'x'), 'Este huésped ya salió y no queda nada más por cobrar.');

    perform pg_temp.anular(v_venta);
    perform pg_temp.como(pg_temp.u('e1f2'));
    v_items := pg_temp.lineas(hotel_preparar_cobro(v, null));
    perform pg_temp.debe_fallar(format('select hotel_cerrar_sin_pagar(%L, %L)', v, 'x'), 'Esto pide el permiso de anular y perdonar.');
    perform pg_temp.como(pg_temp.u('e1f3'));
    perform pg_temp.debe_fallar(format('select hotel_cerrar_sin_pagar(%L, %L)', v, ' '), 'Escribe el motivo.');
    perform hotel_cerrar_sin_pagar(v, 'No volvió a pagar');
    perform pg_temp.debe_fallar(format('select pg_temp.vender(%L, %L)', v, v_items), 'Esta estadía se cerró sin pagar. Vuelve a abrir el cobro desde Hotel.');
    perform pg_temp.igual((select jsonb_build_array(status, checked_out_at = now() - interval '1 day', unpaid_amount, closed_reason) from hotel_stays where id = v),
                          '["checked_out", true, 3650, "No volvió a pagar"]'::jsonb, 'cerrada otra vez');
    perform pg_temp.igual((select status from hotel_rooms where id = pg_temp.u('e141')), 'occupied', 'la habitación, con su otro huésped');
    perform pg_temp.igual((select count(*)::int from hotel_saldos(pg_temp.u('e1b1')) where stay_id = v), 0, 'ya no sale');
    perform pg_temp.igual(
      (select jsonb_agg(jsonb_build_array(action, is_reduction, amount_before, amount_after, reason) order by amount_after desc) from hotel_log where stay_id = v),
      '[["closed_unpaid", true, 3650, 3600, "Dejó el agua"], ["closed_unpaid", true, 3600, 0, "No volvió a pagar"]]'::jsonb,
      'en la bitácora, los 50 cuentan una sola vez');

    -- Vuelve y paga las noches: lo perdido baja en eso. Después el agua, y ya no queda nada perdido.
    perform pg_temp.como(pg_temp.u('e1f2'));
    perform pg_temp.cobrar(v, array[v_lod]);
    perform pg_temp.igual((select unpaid_amount from hotel_stays where id = v), 50::numeric, 'pagó las noches: quedan 50 perdidos');
    perform pg_temp.igual((select count(*)::int from hotel_saldos(pg_temp.u('e1b1')) where stay_id = v), 0, 'no sale por cobrar');
    perform pg_temp.cobrar(v);
    perform pg_temp.igual((select jsonb_build_array(status, unpaid_amount, closed_reason) from hotel_stays where id = v),
                          '["checked_out", null, "No volvió a pagar"]'::jsonb, 'pagó todo');
    perform pg_temp.igual(pg_temp.debe(v), '[0, 0]'::jsonb, 'nada por cobrar');
    perform pg_temp.igual((select status from hotel_rooms where id = pg_temp.u('e141')), 'occupied', 'la habitación sigue con su otro huésped');
    perform pg_temp.igual((select count(*)::int from hotel_log where stay_id = v), 2, 'la bitácora no cambia');

    -- Una que salió pagada y le anularon la venta.
    perform pg_temp.como(pg_temp.u('e1f2'));
    v_otra := pg_temp.entrar('e142', 'e162');
    v_venta := pg_temp.cobrar(v_otra);
    perform hotel_dar_salida(v_otra);
    perform pg_temp.como(pg_temp.u('e1f3'));
    perform pg_temp.debe_fallar(format('select hotel_cerrar_sin_pagar(%L, %L)', v_otra, 'x'), 'Este huésped ya salió y no queda nada más por cobrar.');
    perform pg_temp.anular(v_venta);
    perform pg_temp.como(pg_temp.u('e1f3'));
    perform hotel_cerrar_sin_pagar(v_otra, 'No aparece');
    perform pg_temp.igual((select jsonb_build_array(unpaid_amount, closed_reason) from hotel_stays where id = v_otra), '[800, "No aparece"]'::jsonb, 'sin pagar');
    perform pg_temp.igual((select count(*)::int from hotel_saldos(pg_temp.u('e1b1')) where stay_id = v_otra), 0, 'tampoco sale');
    reset role;
    update products set stock = 3 where id = pg_temp.u('e171');
    perform pg_temp.vaciar();
    insert into hot_resultado values ('C21 reabrir y cerrar', null);
  exception when others then
    insert into hot_resultado values ('C21 reabrir y cerrar', sqlerrm);
  end;
end $$;

-- C22. Lo que vale RD$0 no frena la salida ni cuenta como por cobrar: ni una toalla gratis ni
--      una noche que la encargada puso en 0. Con algo más que cobrar, la toalla va en la
--      factura; sola no, que una factura en cero no existe. Si la noche en 0 se pasa de la hora,
--      la que sigue también vale 0: el mapa no dice que corre algo por cobrar.
do $$
declare
  v       uuid;
  v_venta uuid;
begin
  begin
    perform pg_temp.vaciar();
    update products set price = 0 where id = pg_temp.u('e172');
    set local role authenticated;
    perform pg_temp.como(pg_temp.u('e1f2'));
    v := pg_temp.entrar('e142', 'e162');
    perform pg_temp.cobrar(v);
    perform hotel_agregar_producto(v, pg_temp.u('e172'), 1);
    perform pg_temp.igual((hotel_cuenta(v) - 'charges' - 'overdueMinutes'), '{"pending": [], "pendingTotal": 0, "overpaid": 0, "orders": [], "openOrders": []}'::jsonb, 'no hay nada por cobrar');
    perform pg_temp.debe_fallar(format('select hotel_preparar_cobro(%L, null)', v), 'No hay nada por cobrar en esta habitación.');
    perform pg_temp.como(pg_temp.u('e1f3'));
    perform pg_temp.debe_fallar(format('select hotel_cerrar_sin_pagar(%L, %L)', v, 'x'), 'No hay nada por cobrar: usa «Dar salida».');
    perform hotel_dar_salida(v);

    v := pg_temp.entrar('e143', 'e162');
    perform hotel_agregar_producto(v, pg_temp.u('e172'), 2);
    perform pg_temp.debe_fallar(format('select hotel_preparar_cobro(%L, %L)', v, array[pg_temp.cargo(v, 'product')]), 'No hay nada por cobrar en esta habitación.');
    v_venta := pg_temp.cobrar(v);
    perform pg_temp.igual((select jsonb_agg(jsonb_build_array(quantity, coalesce(custom_price, price)) order by price) from sale_items where sale_id = v_venta),
                          '[[2, 0], [1, 800]]'::jsonb, 'con la habitación, va en la factura');
    perform pg_temp.igual(pg_temp.faltan(v), '[]'::jsonb, 'y no queda nada');
    perform hotel_dar_salida(v);

    v := pg_temp.entrar('e141', 'e161', 1);
    perform hotel_cambiar_precio(v, 0, 'Cortesía');
    perform pg_temp.igual(pg_temp.debe(v), '[0, 0]'::jsonb, 'noche en 0');
    perform pg_temp.vencer(v, '2 hours');
    perform pg_temp.igual(pg_temp.en_mapa(v), '[0, false]'::jsonb, 'en el mapa, otra noche en 0 no es por cobrar');
    perform pg_temp.igual(pg_temp.debe(v), '[0, 0]'::jsonb, 'contada la otra noche en 0');
    perform pg_temp.igual(pg_temp.cargos(v, 'lodging'), '1 de 2', 'y está en la cuenta');
    perform pg_temp.debe_fallar(format('select hotel_preparar_cobro(%L, null)', v), 'No hay nada por cobrar en esta habitación.');
    perform hotel_dar_salida(v);
    reset role;
    update products set price = 25 where id = pg_temp.u('e172');
    perform pg_temp.vaciar();
    insert into hot_resultado values ('C22 lo que vale cero', null);
  exception when others then
    insert into hot_resultado values ('C22 lo que vale cero', sqlerrm);
  end;
end $$;

-- C23. Lo que se dio por perdido baja si después se paga. Cerrada con 800 de minibar sin pagar,
--      se anula la venta de la habitación, y el huésped paga las dos cosas: ya no está cerrada
--      sin pagar, y si se anula la del minibar, vuelve a salir por cobrar. Cobrada solo una
--      parte, queda perdido lo que falta. Devolver no cambia lo que falta, así que tampoco esto;
--      y lo que quedó perdido se cobra cuando vuelve a pagarlo.
do $$
declare
  v         uuid;
  v_lod     uuid;
  v_minibar uuid;
  v_agua    uuid;
  v_venta   uuid;
begin
  begin
    perform pg_temp.vaciar();
    set local role authenticated;
    perform pg_temp.como(pg_temp.u('e1f2'));
    v := pg_temp.entrar('e141', 'e161', 2);
    perform hotel_agregar_producto(v, pg_temp.u('e172'), 32);
    v_lod := pg_temp.cargo(v, 'lodging');
    v_minibar := pg_temp.cargo(v, 'product');
    v_venta := pg_temp.cobrar(v, array[v_lod]);
    perform pg_temp.como(pg_temp.u('e1f3'));
    perform hotel_cerrar_sin_pagar(v, 'No pagó el minibar');
    perform pg_temp.anular(v_venta);
    perform pg_temp.como(pg_temp.u('e1f2'));
    v_venta := pg_temp.cobrar(v, array[v_minibar]);
    perform pg_temp.igual((select unpaid_amount from hotel_stays where id = v), 800::numeric, 'con 3,600 por cobrar, sigue igual');
    perform pg_temp.cobrar(v);
    perform pg_temp.igual((select jsonb_build_array(unpaid_amount, closed_reason) from hotel_stays where id = v),
                          '[null, "No pagó el minibar"]'::jsonb, 'pagado todo, nada perdido');
    perform pg_temp.igual((select count(*)::int from hotel_saldos(pg_temp.u('e1b1')) where stay_id = v), 0, 'nada por cobrar');
    perform pg_temp.anular(v_venta);
    perform pg_temp.como(pg_temp.u('e1f2'));
    perform pg_temp.igual((select pending from hotel_saldos(pg_temp.u('e1b1')) where stay_id = v), 800::numeric, 'anulado el minibar, sale por cobrar');
    perform pg_temp.cobrar(v);
    perform pg_temp.igual(pg_temp.debe(v), '[0, 0]'::jsonb, 'y se cobra');
    perform pg_temp.igual((select count(*)::int from hotel_log where stay_id = v), 1, 'la bitácora, como estaba');

    -- Cerrada con 50, anulada la venta de antes, y lo paga todo de una vez.
    v := pg_temp.entrar('e142', 'e162');
    perform hotel_agregar_producto(v, pg_temp.u('e172'), 2);
    v_venta := pg_temp.cobrar(v, array[pg_temp.cargo(v, 'lodging')]);
    perform pg_temp.como(pg_temp.u('e1f3'));
    perform hotel_cerrar_sin_pagar(v, 'Dejó 50');
    perform pg_temp.anular(v_venta);
    perform pg_temp.como(pg_temp.u('e1f2'));
    perform pg_temp.cobrar(v);
    perform pg_temp.igual((select unpaid_amount from hotel_stays where id = v), null::numeric, 'lo pagó todo');

    -- Cerrada con 75 (agua de 50 y toalla de 25). Paga las noches y el agua: quedan 25.
    v := pg_temp.entrar('e143', 'e161', 2);
    v_lod := pg_temp.cargo(v, 'lodging');
    perform hotel_agregar_producto(v, pg_temp.u('e171'), 1);
    v_agua := pg_temp.cargo(v, 'product');
    perform hotel_agregar_producto(v, pg_temp.u('e172'), 1);
    v_venta := pg_temp.cobrar(v, array[v_lod]);
    perform pg_temp.como(pg_temp.u('e1f3'));
    perform hotel_cerrar_sin_pagar(v, 'Dejó 75');
    perform pg_temp.anular(v_venta);
    perform pg_temp.como(pg_temp.u('e1f2'));
    v_venta := pg_temp.cobrar(v, array[v_lod, v_agua]);
    perform pg_temp.igual((select unpaid_amount from hotel_stays where id = v), 25::numeric, 'queda perdida la toalla');
    perform pg_temp.devolver(v_venta, v_lod, 1);
    perform pg_temp.devolver(v_venta, v_agua, 1);
    perform pg_temp.igual(pg_temp.debe(v), '[25, 0]'::jsonb, 'devolver no cambia lo que falta');
    perform pg_temp.igual((select unpaid_amount from hotel_stays where id = v), 25::numeric, 'ni lo perdido');
    perform pg_temp.como(pg_temp.u('e1f2'));
    perform pg_temp.cobrar(v);
    perform pg_temp.igual((select unpaid_amount from hotel_stays where id = v), null::numeric, 'vuelve y paga la toalla: nada perdido');
    perform pg_temp.igual(pg_temp.debe(v), '[0, 0]'::jsonb, 'nada por cobrar');
    reset role;
    update products set stock = 3 where id = pg_temp.u('e171');
    perform pg_temp.vaciar();
    insert into hot_resultado values ('C23 lo perdido que se paga', null);
  exception when others then
    insert into hot_resultado values ('C23 lo perdido que se paga', sqlerrm);
  end;
end $$;

-- C24. Lo que el huésped ya se llevó se cobra aunque el inventario diga que no hay: dos aguas en
--      la cuenta y un conteo deja una. El cobro baja las existencias a −1 y la salida no se
--      tranca. La misma agua vendida suelta en el POS sigue sin entrar. La función que baja las
--      existencias queda como estaba, con su línea de Hotel: huella, dueño, invoker, search_path
--      y su trigger.
do $$
declare
  v uuid;
begin
  begin
    perform pg_temp.vaciar();
    update products set stock = 3 where id = pg_temp.u('e171');
    set local role authenticated;
    perform pg_temp.como(pg_temp.u('e1f2'));
    v := pg_temp.entrar('e141', 'e161', 1);
    perform hotel_agregar_producto(v, pg_temp.u('e171'), 2);
    reset role;
    update products set stock = 1 where id = pg_temp.u('e171');
    set local role authenticated;
    perform pg_temp.cobrar(v);
    perform pg_temp.igual(pg_temp.debe(v), '[0, 0]'::jsonb, 'cobrada');
    perform hotel_dar_salida(v);
    perform pg_temp.igual((select status from hotel_stays where id = v), 'checked_out', 'salió');
    perform pg_temp.debe_fallar(format('select pg_temp.vender(null, %L)', jsonb_build_array(jsonb_build_object(
      'product_id', pg_temp.u('e171'), 'product_name', 'Agua', 'quantity', 1, 'price', 50, 'itbis', false, 'unit', 'und'))),
      'Stock insuficiente para completar la venta.');
    reset role;
    perform pg_temp.igual((select stock from products where id = pg_temp.u('e171')), -1::numeric, 'quedó en −1');
    perform pg_temp.igual(md5(pg_get_functiondef('public.decrement_product_stock_for_sale_item()'::regprocedure)),
                          'df891ff4e45f5f51038fceb3af8ef74b', 'huella de la función de existencias');
    perform pg_temp.igual(
      (select jsonb_build_array(pg_get_userbyid(proowner)::text, prosecdef, proconfig::text) from pg_proc
        where oid = 'public.decrement_product_stock_for_sale_item()'::regprocedure),
      '["postgres", false, "{search_path=public}"]'::jsonb, 'dueño, invoker y search_path');
    perform pg_temp.igual(
      (select count(*)::int from pg_trigger
        where tgrelid = 'public.sale_items'::regclass and not tgisinternal
          and tgfoid = 'public.decrement_product_stock_for_sale_item()'::regprocedure), 1, 'su trigger sigue');
    update products set stock = 3 where id = pg_temp.u('e171');
    perform pg_temp.vaciar();
    insert into hot_resultado values ('C24 existencias de Hotel en negativo', null);
  exception when others then
    insert into hot_resultado values ('C24 existencias de Hotel en negativo', sqlerrm);
  end;
end $$;

-- ---------------------------------------------------------------------------
-- Reservas, bloqueos y apartados (R*)
-- ---------------------------------------------------------------------------
-- La base usa su reloj de verdad: las fechas fijas son de febrero de 2083 y lo de «hoy» se arma
-- con now(), que es el mismo en toda la suite (una sola transacción). Para dar entrada desde una
-- reserva futura, sus horas se mueven como dueño de la tabla (pg_temp.mover).
-- Por qué 2083: las reservas tienen que ser de mañana en adelante, y con fechas de 2027 la suite
-- empezaba a fallar en febrero de 2027. 2083 y 2084 tienen el mismo calendario que 2027 y 2028
-- (56 años = 2,922 semanas justas): cada fecha cae en el mismo día de la semana, que es lo que
-- miran los precios por fecha. Si algún día hay que moverlas, que sea de 28 en 28 años y sin
-- pasar de 2099 (2100 no es bisiesto y rompe el ciclo). E1 y el formato de N6 no miran el reloj
-- y se quedan con sus fechas.

-- Lo que falta para los casos:
--   …e168 «5 horas» (1,000, extra 200) de «Sencilla», con su artículo …e198.
--   …e169 «Noche con recargo» (2,000, extra 400) de «Familiar» (la 104), con su artículo …e199:
--   cinco horas tarde valen una noche.
select set_config('request.jwt.claims', '', true);
insert into products (id, company_id, branch_id, name, price, stock, tracks_stock, sold_loose, is_vehicle, is_active, es_servicio) values
  (pg_temp.u('e198'), pg_temp.u('e1a0'), pg_temp.u('e1b1'), 'Sencilla · 5 horas', 1000, 0, false, true, false, true, true),
  (pg_temp.u('e199'), pg_temp.u('e1a0'), pg_temp.u('e1b1'), 'Familiar · Noche con recargo', 2000, 0, false, true, false, true, true);
insert into hotel_rates (id, company_id, branch_id, room_type_id, product_id, name, kind, price, hours, extra_hour_price) values
  (pg_temp.u('e168'), pg_temp.u('e1a0'), pg_temp.u('e1b1'), pg_temp.u('e111'), pg_temp.u('e198'), '5 horas', 'hours', 1000, 5, 200),
  (pg_temp.u('e169'), pg_temp.u('e1a0'), pg_temp.u('e1b1'), pg_temp.u('e114'), pg_temp.u('e199'), 'Noche con recargo', 'night', 2000, null, 400);

-- Cada caso de reservas empieza igual: sin reservas ni bloqueos, todo libre y listo, y …e1b1
-- con las horas de fábrica (entra a las 3:00, sale a la 1:00, corte a las 6:00, 15 de gracia).
create function pg_temp.limpiar() returns void
language plpgsql security definer set search_path = public as $$
begin
  delete from hotel_reservations where company_id = pg_temp.u('e1a0');
  delete from hotel_room_blocks where company_id = pg_temp.u('e1a0');
  perform pg_temp.vaciar();
  update hotel_rooms set is_active = true, out_of_service_reason = null
   where branch_id = pg_temp.u('e1b1') and (not is_active or out_of_service_reason is not null);
  update hotel_settings
     set rents_nightly = true, rents_hourly = true, checkin_time = '15:00', checkout_time = '13:00',
         night_cutoff = '06:00', grace_minutes = 15
   where branch_id = pg_temp.u('e1b1');
  -- Por si un caso se quedó a medias con la tarifa subida.
  update hotel_rates set price = 1800 where id = pg_temp.u('e161') and price <> 1800;
end $$;

-- La 104 nació en T10 sin id fijo.
create function pg_temp.h104() returns uuid
language plpgsql security definer set search_path = public as $$
begin
  return (select id from hotel_rooms where branch_id = pg_temp.u('e1b1') and name = '104');
end $$;

-- Una hora de RD.
create function pg_temp.rd(p_dia date, p_hora time) returns timestamptz language sql stable as $$
  select (p_dia + p_hora) at time zone 'America/Santo_Domingo'
$$;

-- El día de la noche de ahora (antes del corte todavía es la de ayer).
create function pg_temp.dia_base() returns date language sql stable as $$
  select (now() at time zone 'America/Santo_Domingo')::date
         - case when (now() at time zone 'America/Santo_Domingo')::time < '06:00' then 1 else 0 end
$$;

-- «2083-02-18 15:00 → 2083-02-20 13:00», en hora de RD.
create function pg_temp.rato(p_desde timestamptz, p_hasta timestamptz) returns text language sql stable as $$
  select to_char(p_desde at time zone 'America/Santo_Domingo', 'YYYY-MM-DD HH24:MI') || ' → '
         || to_char(p_hasta at time zone 'America/Santo_Domingo', 'YYYY-MM-DD HH24:MI')
$$;

-- Reserva en …e1b1 como quien esté puesto: por noche (`p_noches`) o, con `p_hora`, por horas.
create function pg_temp.reservar(p_room uuid, p_rate text, p_dia date, p_noches int default null,
                                 p_hora time default null, p_cliente uuid default null) returns uuid language plpgsql as $$
begin
  return (hotel_reservar(jsonb_build_object(
    'branch_id', pg_temp.u('e1b1'), 'room_id', p_room, 'rate_id', pg_temp.u(p_rate), 'day', p_dia, 'nights', p_noches,
    'time', p_hora, 'guest_name', 'Rosa Prueba', 'guest_phone', '809-555-0101', 'people', 2, 'customer_id', p_cliente))).id;
end $$;

-- Por horas, llegando a esa hora.
create function pg_temp.reservar_a(p_room uuid, p_rate text, p_llega timestamptz) returns uuid language plpgsql as $$
begin
  return pg_temp.reservar(p_room, p_rate, (p_llega at time zone 'America/Santo_Domingo')::date, null,
                          (p_llega at time zone 'America/Santo_Domingo')::time);
end $$;

-- Entrada desde la reserva, con un huésped cualquiera.
create function pg_temp.entrada(p_res uuid) returns uuid language plpgsql as $$
begin
  return (hotel_entrada_de_reserva(p_res, '{"name": "Rosa Prueba", "doc_type": "cedula", "doc": "001-0000000-2"}',
                                   null, null)).id;
end $$;

-- Mueve la reserva, como dueño: llega y sale a esas horas.
create function pg_temp.mover(p_res uuid, p_llega timestamptz, p_sale timestamptz) returns void
language plpgsql security definer set search_path = public as $$
begin
  update hotel_reservations set arrives_at = p_llega, departs_at = p_sale where id = p_res;
end $$;

-- Las horas de la reserva.
create function pg_temp.horas(p_res uuid) returns text
language plpgsql security definer set search_path = public as $$
begin
  return (select pg_temp.rato(arrives_at, departs_at) from hotel_reservations where id = p_res);
end $$;

-- El apartado de una estadía, reserva o bloqueo: «101 2083-02-18 15:00 → …», o null.
create function pg_temp.apartado(p_id uuid) returns text
language plpgsql security definer set search_path = public as $$
begin
  return (select r.name || ' ' || pg_temp.rato(lower(h.during), upper(h.during))
            from hotel_room_holds h join hotel_rooms r on r.id = h.room_id
           where p_id in (h.stay_id, h.reservation_id, h.block_id));
end $$;

-- R1. Reservar por noche: llega el 18 de feb. a las 3:00 p. m. (la hora de entrada nueva) y sale
--     el 20 a la 1:00 p. m., con el número 1 y el precio de la tarifa congelado. Subir la tarifa
--     no cambia la reserva; editar solo el teléfono tampoco; editar las fechas, sí. Y lo que no
--     deja reservar.
do $$
declare
  v   uuid;
  v_r record;
begin
  begin
    perform pg_temp.limpiar();
    perform pg_temp.igual((select checkin_time from hotel_settings where branch_id = pg_temp.u('e1b1')), '15:00'::time, 'hora de entrada');
    perform pg_temp.igual((_hotel_ajustes(pg_temp.u('e2b1'))).checkin_time, '15:00'::time, 'hora de entrada sin fila de ajustes');

    set local role authenticated;
    perform pg_temp.como(pg_temp.u('e1f2'));
    v := pg_temp.reservar(pg_temp.u('e141'), 'e161', '2083-02-18', 2);
    select * into v_r from hotel_reservations where id = v;
    perform pg_temp.igual(
      jsonb_build_array(v_r.number, v_r.company_id, v_r.room_id, v_r.rate_id, v_r.rate_name, v_r.kind, v_r.nights, v_r.hours,
                        v_r.unit_price, v_r.guest_name, v_r.guest_phone, v_r.people, v_r.customer_id, v_r.status,
                        v_r.stay_id, v_r.created_by),
      jsonb_build_array(1, pg_temp.u('e1a0'), pg_temp.u('e141'), pg_temp.u('e161'), 'Noche', 'night', 2, null,
                        1800, 'Rosa Prueba', '809-555-0101', 2, null, 'confirmed', null, pg_temp.u('e1f2')),
      'la reserva');
    perform pg_temp.igual(pg_temp.horas(v), '2083-02-18 15:00 → 2083-02-20 13:00', 'llega y sale');
    perform pg_temp.igual(pg_temp.apartado(v), '101 2083-02-18 15:00 → 2083-02-20 13:00', 'su apartado');

    perform pg_temp.como(pg_temp.u('e1f1'));
    perform hotel_guardar_tarifa(jsonb_build_object('id', pg_temp.u('e161'), 'price', 2000));
    perform pg_temp.como(pg_temp.u('e1f2'));
    perform pg_temp.igual((select unit_price from hotel_reservations where id = v), 1800::numeric, 'subir la tarifa');
    perform hotel_editar_reserva(v, '{"guest_phone": "809-555-0202"}');
    select * into v_r from hotel_reservations where id = v;
    perform pg_temp.igual(jsonb_build_array(v_r.unit_price, v_r.guest_phone, v_r.guest_name, v_r.people, v_r.nights),
                          jsonb_build_array(1800, '809-555-0202', 'Rosa Prueba', 2, 2), 'editar el teléfono');
    perform hotel_editar_reserva(v, '{"day": "2083-02-19"}');
    select * into v_r from hotel_reservations where id = v;
    perform pg_temp.igual(jsonb_build_array(v_r.unit_price, v_r.guest_phone, v_r.nights), jsonb_build_array(2000, '809-555-0202', 2),
                          'editar las fechas');
    perform pg_temp.igual(pg_temp.horas(v), '2083-02-19 15:00 → 2083-02-21 13:00', 'las fechas nuevas');
    perform pg_temp.igual(pg_temp.apartado(v), '101 2083-02-19 15:00 → 2083-02-21 13:00', 'el apartado se mudó');
    perform pg_temp.debe_fallar(format($q$select hotel_editar_reserva(%L, '{"guest_name": "  "}')$q$, v),
                                'Escribe el nombre de quien reserva.');

    -- Lo que no deja.
    perform pg_temp.debe_fallar($q$select pg_temp.reservar(pg_temp.u('e142'), 'e161', '2083-03-01', 0)$q$, 'Las noches van de 1 a 365.');
    perform pg_temp.debe_fallar($q$select pg_temp.reservar(pg_temp.u('e142'), 'e161', '2083-03-01')$q$, 'Las noches van de 1 a 365.');
    perform pg_temp.debe_fallar($q$select pg_temp.reservar(pg_temp.u('e142'), 'e165', '2083-03-01', 1)$q$,
                                'Esa tarifa no es de este tipo de habitación.');
    perform pg_temp.debe_fallar($q$select pg_temp.reservar(pg_temp.u('e142'), 'e167', '2083-03-01', 1)$q$, 'Tarifa no encontrada.');
    perform pg_temp.debe_fallar($q$select pg_temp.reservar(pg_temp.u('e151'), 'e161', '2083-03-01', 1)$q$, 'Habitación no encontrada.');
    perform pg_temp.debe_fallar($q$select hotel_reservar(jsonb_build_object('branch_id', pg_temp.u('e1b1'), 'room_id', pg_temp.u('e142'),
      'rate_id', pg_temp.u('e161'), 'day', '2083-03-01', 'nights', 1, 'guest_name', '  '))$q$, 'Escribe el nombre de quien reserva.');
    perform pg_temp.debe_fallar($q$select hotel_reservar(jsonb_build_object('branch_id', pg_temp.u('e1b1'), 'room_id', pg_temp.u('e142'),
      'rate_id', pg_temp.u('e161'), 'nights', 1, 'guest_name', 'Rosa'))$q$, 'Escoge el día de llegada.');
    perform pg_temp.debe_fallar($q$select pg_temp.reservar(pg_temp.u('e142'), 'e162', '2083-03-01')$q$, 'Escoge la hora de llegada.');
    perform pg_temp.debe_fallar($q$select pg_temp.reservar(pg_temp.u('e142'), 'e161',
      (now() at time zone 'America/Santo_Domingo')::date - 1, 1)$q$, 'La llegada no puede ser antes de hoy.');
    perform pg_temp.debe_fallar($q$select pg_temp.reservar_a(pg_temp.u('e142'), 'e162', now() - interval '1 hour')$q$,
                                'La hora de llegada ya pasó.');
    perform pg_temp.debe_fallar($q$select hotel_reservar(jsonb_build_object('branch_id', pg_temp.u('e1b1'), 'room_id', pg_temp.u('e142'),
      'rate_id', pg_temp.u('e161'), 'day', '2083-03-01', 'nights', 1, 'guest_name', 'Rosa', 'people', 0))$q$,
      'Las personas tienen que ser al menos una.');
    perform pg_temp.debe_fallar($q$select pg_temp.reservar(pg_temp.u('e142'), 'e161', '2083-03-01', 1, null, pg_temp.u('e182'))$q$,
                                'Ese cliente no es de esta sucursal.');
    perform pg_temp.debe_fallar($q$select pg_temp.reservar(pg_temp.u('e142'), 'e161', '2083-03-01', 1, null, pg_temp.u('e184'))$q$,
                                'Ese cliente no es de esta sucursal.');
    perform pg_temp.como(pg_temp.u('e2f1'));
    perform pg_temp.debe_fallar($q$select hotel_reservar(jsonb_build_object('branch_id', pg_temp.u('e2b1')))$q$,
                                'El módulo de Hotel está apagado.');
    reset role;
    perform set_config('request.jwt.claims', '', true);
    update hotel_settings set rents_hourly = false where branch_id = pg_temp.u('e1b1');
    set local role authenticated;
    perform pg_temp.como(pg_temp.u('e1f2'));
    perform pg_temp.debe_fallar($q$select pg_temp.reservar(pg_temp.u('e142'), 'e162', '2083-03-01', null, '15:00')$q$,
                                'Esta sucursal no alquila por horas.');
    perform pg_temp.igual((select count(*)::int from hotel_reservations where company_id = pg_temp.u('e1a0')), 1, 'solo entró una');

    perform pg_temp.como(pg_temp.u('e1f1'));
    perform hotel_guardar_tarifa(jsonb_build_object('id', pg_temp.u('e161'), 'price', 1800));
    reset role;
    perform set_config('request.jwt.claims', '', true);
    perform pg_temp.limpiar();
    insert into hot_resultado values ('R1 reservar y congelar el precio', null);
  exception when others then
    insert into hot_resultado values ('R1 reservar y congelar el precio', sqlerrm);
  end;
end $$;

-- R2. Dos reservas no se cruzan en la misma habitación, por noche ni por horas. La que sale a la
--     1:00 y la que llega a las 3:00 el mismo día, sí. Y la garantía es de la base: un apartado
--     escrito directo que se cruce no entra.
do $$
declare
  v       uuid;
  v_otra  uuid;
  v_horas uuid;
  v_choca boolean := false;
begin
  begin
    perform pg_temp.limpiar();
    set local role authenticated;
    perform pg_temp.como(pg_temp.u('e1f2'));
    v := pg_temp.reservar(pg_temp.u('e141'), 'e161', '2083-02-18', 2);
    perform pg_temp.debe_fallar($q$select pg_temp.reservar(pg_temp.u('e141'), 'e161', '2083-02-19', 2)$q$,
                                'La habitación 101 ya está apartada: reserva R-1 del 18 al 20 de feb.');
    perform pg_temp.debe_fallar($q$select pg_temp.reservar(pg_temp.u('e141'), 'e161', '2083-02-17', 2)$q$,
                                '%ya está apartada: reserva R-1 del 18 al 20 de feb.%');
    v_otra := pg_temp.reservar(pg_temp.u('e141'), 'e161', '2083-02-20', 2);
    perform pg_temp.igual((select number from hotel_reservations where id = v_otra), 2, 'del 20 al 22 entra');
    v_otra := pg_temp.reservar(pg_temp.u('e141'), 'e161', '2083-02-17', 1);
    perform pg_temp.igual((select number from hotel_reservations where id = v_otra), 3, 'la noche del 17 entra');

    v_horas := pg_temp.reservar(pg_temp.u('e142'), 'e162', '2083-02-18', null, '15:00');
    perform pg_temp.igual(pg_temp.apartado(v_horas), '102 2083-02-18 15:00 → 2083-02-18 19:00', 'el apartado por horas');
    perform pg_temp.debe_fallar($q$select pg_temp.reservar(pg_temp.u('e142'), 'e161', '2083-02-18', 1)$q$,
                                'La habitación 102 ya está apartada: reserva R-4, 18 de feb. de 3:00 p. m. a 7:00 p. m.');
    perform pg_temp.debe_fallar($q$select pg_temp.reservar(pg_temp.u('e142'), 'e163', '2083-02-18', null, '12:00')$q$,
                                'La habitación 102 ya está apartada: reserva R-4, 18 de feb. de 3:00 p. m. a 7:00 p. m.');
    -- La de 11:00 a 3:00 termina cuando la otra empieza.
    perform pg_temp.reservar(pg_temp.u('e142'), 'e162', '2083-02-18', null, '11:00');
    -- Cambiar una reserva a otra habitación también mira.
    perform pg_temp.debe_fallar(format($q$select hotel_editar_reserva(%L, jsonb_build_object('room_id', pg_temp.u('e141')))$q$, v_horas),
                                'La habitación 101 ya está apartada: reserva R-1 del 18 al 20 de feb.');
    perform pg_temp.igual(pg_temp.apartado(v_horas), '102 2083-02-18 15:00 → 2083-02-18 19:00', 'se quedó donde estaba');
    reset role;
    perform set_config('request.jwt.claims', '', true);

    -- Dos personas en el mismo segundo: la segunda escritura del apartado choca en la tabla.
    begin
      delete from hotel_room_holds where reservation_id = v_horas;
      insert into hotel_room_holds (company_id, branch_id, room_id, during, reservation_id)
      values (pg_temp.u('e1a0'), pg_temp.u('e1b1'), pg_temp.u('e141'),
              tstzrange(pg_temp.rd('2083-02-19', '00:00'), pg_temp.rd('2083-02-19', '04:00')), v_horas);
      raise exception 'el apartado directo entró';
    exception when exclusion_violation then
      v_choca := true;
    end;
    perform pg_temp.igual(v_choca, true, 'apartado directo que se cruza');
    perform pg_temp.igual(pg_temp.apartado(v_horas), '102 2083-02-18 15:00 → 2083-02-18 19:00', 'sigue el de antes');
    perform pg_temp.debe_fallar(format($q$insert into hotel_room_holds (company_id, branch_id, room_id, during, reservation_id, block_id)
      values (pg_temp.u('e1a0'), pg_temp.u('e1b1'), pg_temp.u('e143'), tstzrange(now(), now() + interval '1 hour'), %L, null)$q$, v_horas),
      '%hotel_room_holds_reservation_id_key%');
    perform pg_temp.debe_fallar($q$insert into hotel_room_holds (company_id, branch_id, room_id, during)
      values (pg_temp.u('e1a0'), pg_temp.u('e1b1'), pg_temp.u('e143'), tstzrange(now(), now() + interval '1 hour'))$q$,
      '%hotel_room_holds_una_fuente%');

    perform pg_temp.limpiar();
    insert into hot_resultado values ('R2 choques entre reservas', null);
  exception when others then
    insert into hot_resultado values ('R2 choques entre reservas', sqlerrm);
  end;
end $$;

-- R3. Bloqueos: aparta del primer día a la hora de salida al día después del último a la misma
--     hora. No entra encima de una reserva, y una reserva no entra encima de él. Sin motivo, antes
--     de hoy o al revés, no. Quitarlo libera.
do $$
declare
  v_b record;
begin
  begin
    perform pg_temp.limpiar();
    set local role authenticated;
    perform pg_temp.como(pg_temp.u('e1f2'));
    perform pg_temp.reservar(pg_temp.u('e141'), 'e161', '2083-02-18', 2);
    perform pg_temp.debe_fallar($q$select hotel_bloquear(pg_temp.u('e1b1'), pg_temp.u('e141'), '2083-02-18', '2083-02-19', 'Pintura')$q$,
                                'La habitación 101 ya está apartada: reserva R-1 del 18 al 20 de feb.');

    select * into v_b from hotel_bloquear(pg_temp.u('e1b1'), pg_temp.u('e142'), '2083-02-18', '2083-02-19', ' Pintura ');
    perform pg_temp.igual(jsonb_build_array(v_b.company_id, v_b.room_id, v_b.reason, v_b.created_by, v_b.removed_at),
                          jsonb_build_array(pg_temp.u('e1a0'), pg_temp.u('e142'), 'Pintura', pg_temp.u('e1f2'), null), 'el bloqueo');
    perform pg_temp.igual(pg_temp.apartado(v_b.id), '102 2083-02-18 13:00 → 2083-02-20 13:00', 'su apartado');
    perform pg_temp.debe_fallar($q$select pg_temp.reservar(pg_temp.u('e142'), 'e161', '2083-02-19', 2)$q$,
                                'La habitación 102 está bloqueada del 18 al 19 de feb.: Pintura.');
    perform pg_temp.debe_fallar($q$select pg_temp.reservar(pg_temp.u('e142'), 'e162', '2083-02-19', null, '08:00')$q$,
                                '%bloqueada del 18 al 19 de feb.: Pintura%');
    -- Quien sale el 18 a la 1:00 y quien llega el 20 a las 3:00 no chocan.
    perform pg_temp.reservar(pg_temp.u('e142'), 'e161', '2083-02-17', 1);
    perform pg_temp.reservar(pg_temp.u('e142'), 'e161', '2083-02-20', 1);
    -- Un día solo.
    perform hotel_bloquear(pg_temp.u('e1b1'), pg_temp.u('e143'), '2083-02-25', '2083-02-25', 'Avería');
    perform pg_temp.debe_fallar($q$select pg_temp.reservar(pg_temp.u('e143'), 'e161', '2083-02-25', 1)$q$,
                                'La habitación 103 está bloqueada el 25 de feb.: Avería.');
    perform pg_temp.reservar(pg_temp.u('e143'), 'e161', '2083-02-24', 1);

    perform pg_temp.debe_fallar($q$select hotel_bloquear(pg_temp.u('e1b1'), pg_temp.u('e143'), '2083-03-01', '2083-03-02', '  ')$q$,
                                'Escribe el motivo.');
    perform pg_temp.debe_fallar($q$select hotel_bloquear(pg_temp.u('e1b1'), pg_temp.u('e143'), null, '2083-03-02', 'Pintura')$q$,
                                'Escoge las fechas del bloqueo.');
    perform pg_temp.debe_fallar($q$select hotel_bloquear(pg_temp.u('e1b1'), pg_temp.u('e143'), '2083-03-02', '2083-03-01', 'Pintura')$q$,
                                'La fecha final no puede ser antes de la inicial.');
    perform pg_temp.debe_fallar($q$select hotel_bloquear(pg_temp.u('e1b1'), pg_temp.u('e143'), '2083-03-01', '2084-03-01', 'Pintura')$q$,
                                'Un bloqueo dura como mucho un año.');
    perform pg_temp.debe_fallar($q$select hotel_bloquear(pg_temp.u('e1b1'), pg_temp.u('e143'),
      (now() at time zone 'America/Santo_Domingo')::date - 1, (now() at time zone 'America/Santo_Domingo')::date, 'Pintura')$q$,
      'El bloqueo no puede empezar antes de hoy.');
    perform pg_temp.debe_fallar($q$select hotel_bloquear(pg_temp.u('e1b1'), pg_temp.u('e151'), '2083-03-01', '2083-03-02', 'Pintura')$q$,
                                'Habitación no encontrada.');

    perform hotel_quitar_bloqueo(v_b.id);
    perform pg_temp.igual(pg_temp.apartado(v_b.id), null::text, 'quitarlo suelta el apartado');
    perform pg_temp.igual((select jsonb_build_array(removed_at is not null, removed_by) from hotel_room_blocks where id = v_b.id),
                          jsonb_build_array(true, pg_temp.u('e1f2')), 'quién lo quitó');
    perform pg_temp.reservar(pg_temp.u('e142'), 'e161', '2083-02-18', 2);
    perform pg_temp.debe_fallar(format('select hotel_quitar_bloqueo(%L)', v_b.id), 'Este bloqueo ya se quitó.');
    reset role;
    perform set_config('request.jwt.claims', '', true);
    perform pg_temp.limpiar();
    insert into hot_resultado values ('R3 bloqueos', null);
  exception when others then
    insert into hot_resultado values ('R3 bloqueos', sqlerrm);
  end;
end $$;

-- R4. Entrada directa con una reserva por horas más tarde en la misma habitación: por 4 horas
--     entra (sale unos segundos después de que la otra llega, pero el apartado va al minuto); por
--     5 horas o por noche, no.
do $$
declare
  v_t timestamptz := date_trunc('minute', now()) + interval '4 hours';
  v   uuid;
begin
  begin
    perform pg_temp.limpiar();
    set local role authenticated;
    perform pg_temp.como(pg_temp.u('e1f2'));
    perform pg_temp.reservar_a(pg_temp.u('e143'), 'e162', v_t);
    perform pg_temp.debe_fallar($q$select pg_temp.entrar('e143', 'e168')$q$, 'La habitación 103 ya está apartada: reserva R-1, %');
    perform pg_temp.debe_fallar($q$select pg_temp.entrar('e143', 'e161', 1)$q$, '%reserva R-%');
    v := pg_temp.entrar('e143', 'e162');
    perform pg_temp.igual(pg_temp.apartado(v), '103 ' || pg_temp.rato(date_trunc('minute', now()), v_t), 'termina cuando llega la otra');
    perform pg_temp.igual((select expected_out_at >= v_t from hotel_stays where id = v), true, 'sale unos segundos después');
    reset role;
    perform set_config('request.jwt.claims', '', true);
    perform pg_temp.limpiar();
    insert into hot_resultado values ('R4 entrada directa con reserva más tarde', null);
  exception when others then
    insert into hot_resultado values ('R4 entrada directa con reserva más tarde', sqlerrm);
  end;
end $$;

-- R5. La realidad manda. Estadía por noche en la 104, con el interruptor encendido y una reserva
--     que llega a la salida + 2 horas. Pasadas 5 horas el reloj cuenta otra noche sin error: el
--     apartado de la estadía se queda y la reserva sigue confirmada. Agregar una noche a mano sí
--     falla con el mensaje de la reserva. Cobrar y dar salida funcionan y sueltan el apartado.
do $$
declare
  v_h     uuid := pg_temp.h104();
  v       uuid;
  v_res   uuid;
  v_out   timestamptz;
  v_mover interval;
  v_antes text;
begin
  begin
    perform pg_temp.limpiar();
    set local role authenticated;
    perform pg_temp.como(pg_temp.u('e1f2'));
    v := (hotel_dar_entrada(pg_temp.u('e1b1'), v_h, pg_temp.u('e169'), 1,
                            '{"name": "Ana Prueba", "doc_type": "cedula", "doc": "001-0000000-1"}', null, null)).id;
    select expected_out_at into v_out from hotel_stays where id = v;
    v_res := pg_temp.reservar(v_h, 'e169', (v_out at time zone 'America/Santo_Domingo')::date, 1);
    perform pg_temp.igual((select arrives_at from hotel_reservations where id = v_res), v_out + interval '2 hours', 'llega a la salida + 2 horas');

    -- Pasan las horas para las dos.
    perform pg_temp.vencer(v, '5 hours');
    v_mover := now() - interval '5 hours' - v_out;
    perform pg_temp.mover(v_res, v_out + interval '2 hours' + v_mover, v_out + interval '1 day' + v_mover);
    v_antes := pg_temp.apartado(v);
    perform pg_temp.igual(v_antes like '104 %', true, 'el apartado de la estadía');

    perform hotel_cuenta(v);
    perform pg_temp.igual((select expected_out_at from hotel_stays where id = v), now() + interval '19 hours', 'corrió la noche');
    perform pg_temp.igual(pg_temp.cargos(v, 'lodging'), '1 de 2', 'dos noches');
    perform pg_temp.igual(pg_temp.apartado(v), v_antes, 'el apartado se quedó');
    perform pg_temp.igual((select status from hotel_reservations where id = v_res), 'confirmed', 'la reserva sigue');
    perform pg_temp.igual(pg_temp.apartado(v_res), '104 ' || pg_temp.rato(now() - interval '3 hours', now() + interval '19 hours'),
                          'y su apartado');
    perform pg_temp.igual(current_setting('sellalles.hotel_reloj', true), '', 'la marca se apagó');

    perform pg_temp.debe_fallar(format('select hotel_agregar_noches(%L, 1)', v), 'La habitación 104 ya está apartada: reserva R-1 %');
    perform pg_temp.cobrar(v);
    perform hotel_dar_salida(v);
    perform pg_temp.igual((select status from hotel_stays where id = v), 'checked_out', 'salió');
    perform pg_temp.igual(pg_temp.apartado(v), null::text, 'soltó el apartado');
    reset role;
    perform set_config('request.jwt.claims', '', true);
    perform pg_temp.limpiar();
    insert into hot_resultado values ('R5 la realidad manda', null);
  exception when others then
    insert into hot_resultado values ('R5 la realidad manda', sqlerrm);
  end;
end $$;

-- R6. Entrada desde la reserva. 3 noches del 18 de feb. a 1,800 y la tarifa subida después a
--     2,000: todavía no es el día; con las fechas movidas a hoy, la estadía sale el día reservado
--     con 3 noches a 1,800 y el cliente de la reserva. La reserva queda con su estadía; su
--     apartado se fue y está el de la estadía. Por horas, antes de la hora, tampoco.
do $$
declare
  v_b     date := pg_temp.dia_base();
  v       uuid;
  v_stay  uuid;
  v_s     record;
  v_t     timestamptz := date_trunc('minute', now()) + interval '2 hours';
  v_local timestamp := v_t at time zone 'America/Santo_Domingo';
  v_msg   text;
begin
  begin
    perform pg_temp.limpiar();
    set local role authenticated;
    perform pg_temp.como(pg_temp.u('e1f2'));
    v := pg_temp.reservar(pg_temp.u('e141'), 'e161', '2083-02-18', 3, null, pg_temp.u('e181'));
    perform pg_temp.como(pg_temp.u('e1f1'));
    perform hotel_guardar_tarifa(jsonb_build_object('id', pg_temp.u('e161'), 'price', 2000));
    perform pg_temp.como(pg_temp.u('e1f2'));
    perform pg_temp.debe_fallar(format('select pg_temp.entrada(%L)', v), 'Esta reserva es para el 18 de feb.');

    perform pg_temp.mover(v, pg_temp.rd(v_b, '15:00'), pg_temp.rd(v_b + 3, '13:00'));
    v_stay := pg_temp.entrada(v);
    select * into v_s from hotel_stays where id = v_stay;
    perform pg_temp.igual(jsonb_build_array(v_s.room_id, v_s.rate_id, v_s.kind, v_s.unit_price, v_s.customer_id, v_s.guest_name, v_s.status),
                          jsonb_build_array(pg_temp.u('e141'), pg_temp.u('e161'), 'night', 1800, pg_temp.u('e181'), 'Rosa Prueba', 'in_house'),
                          'la estadía');
    perform pg_temp.igual(v_s.expected_out_at, pg_temp.rd(v_b + 3, '13:00'), 'sale el día reservado');
    perform pg_temp.igual(pg_temp.cargos(v_s.id, 'lodging'), '1 de 3', 'tres noches');
    perform pg_temp.igual(pg_temp.corre(v_s.id), 5400::numeric, 'a 1,800');
    perform pg_temp.igual((select jsonb_build_array(status, stay_id) from hotel_reservations where id = v),
                          jsonb_build_array('checked_in', v_s.id), 'la reserva tiene su estadía');
    perform pg_temp.igual(pg_temp.apartado(v), null::text, 'la reserva soltó su apartado');
    perform pg_temp.igual(pg_temp.apartado(v_s.id), '101 ' || pg_temp.rato(date_trunc('minute', now()), pg_temp.rd(v_b + 3, '13:00')),
                          'y está el de la estadía');
    perform pg_temp.debe_fallar(format('select pg_temp.entrada(%L)', v), 'Esta reserva ya tiene entrada.');
    perform pg_temp.debe_fallar(format($q$select hotel_editar_reserva(%L, '{"guest_phone": "1"}')$q$, v), 'Esta reserva ya tiene entrada.');

    -- Por horas: el 18 de feb. es otro día; hoy, antes de la hora menos la gracia, dice la hora.
    v := pg_temp.reservar(pg_temp.u('e142'), 'e162', '2083-02-18', null, '15:00');
    perform pg_temp.debe_fallar(format('select pg_temp.entrada(%L)', v), 'Esta reserva es para el 18 de feb.');
    v := pg_temp.reservar_a(pg_temp.u('e143'), 'e162', v_t);
    v_msg := case
      when v_local::date <> (now() at time zone 'America/Santo_Domingo')::date then
        'Esta reserva es para el ' || extract(day from v_local)::int || ' de %'
      else
        'Esta reserva es para ' || case when to_char(v_local, 'FMHH12') = '1' then 'la ' else 'las ' end
        || to_char(v_local, 'FMHH12:MI') || case when extract(hour from v_local) < 12 then ' a. m.' else ' p. m.' end
    end;
    perform pg_temp.debe_fallar(format('select pg_temp.entrada(%L)', v), v_msg);
    perform pg_temp.mover(v, date_trunc('minute', now()) + interval '10 minutes', date_trunc('minute', now()) + interval '250 minutes');
    v_stay := pg_temp.entrada(v);
    perform pg_temp.igual((select expected_out_at from hotel_stays where id = v_stay), now() + interval '4 hours',
                          'dentro de la gracia entra');

    perform pg_temp.como(pg_temp.u('e1f1'));
    perform hotel_guardar_tarifa(jsonb_build_object('id', pg_temp.u('e161'), 'price', 1800));
    reset role;
    perform set_config('request.jwt.claims', '', true);
    perform pg_temp.limpiar();
    insert into hot_resultado values ('R6 entrada desde la reserva', null);
  exception when others then
    insert into hot_resultado values ('R6 entrada desde la reserva', sqlerrm);
  end;
end $$;

-- R7. Llega tarde: 2 noches que llegaban ayer cobran 1 y salen el día reservado. Por horas, las
--     horas cuentan desde que entra. Lo que ya pasó no entra.
do $$
declare
  v_b    date := pg_temp.dia_base();
  v      uuid;
  v_stay uuid;
  v_s    record;
begin
  begin
    perform pg_temp.limpiar();
    set local role authenticated;
    perform pg_temp.como(pg_temp.u('e1f2'));
    v := pg_temp.reservar(pg_temp.u('e141'), 'e161', '2083-02-18', 2);
    perform pg_temp.mover(v, pg_temp.rd(v_b - 1, '15:00'), pg_temp.rd(v_b + 1, '13:00'));
    v_stay := pg_temp.entrada(v);
    select * into v_s from hotel_stays where id = v_stay;
    perform pg_temp.igual(v_s.expected_out_at, pg_temp.rd(v_b + 1, '13:00'), 'sale el día reservado');
    perform pg_temp.igual(pg_temp.cargos(v_s.id, 'lodging'), '1 de 1', 'una noche');
    perform pg_temp.igual(pg_temp.corre(v_s.id), 1800::numeric, 'la noche perdida no se cobra');

    v := pg_temp.reservar_a(pg_temp.u('e142'), 'e162', date_trunc('minute', now()) + interval '1 hour');
    perform pg_temp.mover(v, date_trunc('minute', now()) - interval '1 hour', date_trunc('minute', now()) + interval '3 hours');
    v_stay := pg_temp.entrada(v);
    perform pg_temp.igual((select expected_out_at from hotel_stays where id = v_stay), now() + interval '4 hours',
                          'las 4 horas desde que entra');

    v := pg_temp.reservar(pg_temp.u('e143'), 'e161', '2083-02-18', 1);
    perform pg_temp.mover(v, pg_temp.rd(v_b - 2, '15:00'), pg_temp.rd(v_b, '13:00'));
    perform pg_temp.debe_fallar(format('select pg_temp.entrada(%L)', v), 'Esta reserva ya pasó.');
    v := pg_temp.reservar_a(pg_temp.u('e145'), 'e166', date_trunc('minute', now()) + interval '1 hour');
    perform pg_temp.mover(v, now() - interval '6 hours', now() - interval '2 hours');
    perform pg_temp.debe_fallar(format('select pg_temp.entrada(%L)', v), 'Esta reserva ya pasó.');
    reset role;
    perform set_config('request.jwt.claims', '', true);
    perform pg_temp.limpiar();
    insert into hot_resultado values ('R7 llega tarde', null);
  exception when others then
    insert into hot_resultado values ('R7 llega tarde', sqlerrm);
  end;
end $$;

-- R8. Cancelar pide el motivo y libera las fechas. «No llegó» desde la hora de llegada: antes
--     falla; después, libera.
do $$
declare
  v_b  date := pg_temp.dia_base();
  v    uuid;
  v2   uuid;
  v_r  record;
begin
  begin
    perform pg_temp.limpiar();
    set local role authenticated;
    perform pg_temp.como(pg_temp.u('e1f2'));
    v := pg_temp.reservar(pg_temp.u('e141'), 'e161', '2083-02-18', 2);
    perform pg_temp.debe_fallar(format('select hotel_cancelar_reserva(%L, %L)', v, '  '), 'Escribe el motivo.');
    perform hotel_cancelar_reserva(v, ' Cambió de planes ');
    select * into v_r from hotel_reservations where id = v;
    perform pg_temp.igual(jsonb_build_array(v_r.status, v_r.closed_reason, v_r.closed_at is not null, v_r.closed_by),
                          jsonb_build_array('cancelled', 'Cambió de planes', true, pg_temp.u('e1f2')), 'cancelada');
    perform pg_temp.igual(pg_temp.apartado(v), null::text, 'soltó el apartado');
    v2 := pg_temp.reservar(pg_temp.u('e141'), 'e161', '2083-02-18', 2);
    perform pg_temp.debe_fallar(format('select hotel_cancelar_reserva(%L, %L)', v, 'Otra vez'), 'Esta reserva está cancelada.');
    perform pg_temp.debe_fallar(format($q$select hotel_editar_reserva(%L, '{"guest_phone": "1"}')$q$, v), 'Esta reserva está cancelada.');
    perform pg_temp.debe_fallar(format('select pg_temp.entrada(%L)', v), 'Esta reserva está cancelada.');

    perform pg_temp.debe_fallar(format('select hotel_no_llego(%L, null)', v2), 'Todavía no es la hora de llegada.');
    perform pg_temp.mover(v2, pg_temp.rd(v_b - 1, '15:00'), pg_temp.rd(v_b + 1, '13:00'));
    perform hotel_no_llego(v2, null);
    select * into v_r from hotel_reservations where id = v2;
    perform pg_temp.igual(jsonb_build_array(v_r.status, v_r.closed_reason, v_r.closed_by),
                          jsonb_build_array('no_show', null, pg_temp.u('e1f2')), 'no llegó');
    perform pg_temp.igual(pg_temp.apartado(v2), null::text, 'soltó el apartado');
    perform pg_temp.debe_fallar(format('select pg_temp.entrada(%L)', v2), 'Esta reserva se marcó «No llegó».');
    perform pg_temp.debe_fallar(format('select hotel_no_llego(%L, null)', v2), 'Esta reserva se marcó «No llegó».');
    -- La 101 queda libre para quien llega.
    perform pg_temp.entrar('e141', 'e161', 1);
    reset role;
    perform set_config('request.jwt.claims', '', true);
    perform pg_temp.limpiar();
    insert into hot_resultado values ('R8 cancelar y no llegó', null);
  exception when others then
    insert into hot_resultado values ('R8 cancelar y no llegó', sqlerrm);
  end;
end $$;

-- R9. Quién ve qué: reservas y bloqueos, recepción de la sucursal y el administrador; limpieza,
--     la otra sucursal y la otra empresa, no. Los apartados no los lee nadie y nadie escribe
--     directo en las tres; anon no tiene nada. Las RPC piden lo suyo, y con la empresa suspendida
--     no se escribe. La venta y las existencias siguen con su huella.
do $$
declare
  v      uuid;
  v_b    uuid;
  v_user uuid;
  v_n    int;
  v_tab  text;
  v_antes companies.status%type;
begin
  begin
    perform pg_temp.limpiar();
    set local role authenticated;
    perform pg_temp.como(pg_temp.u('e1f2'));
    v := pg_temp.reservar(pg_temp.u('e141'), 'e161', '2083-02-18', 2);
    v_b := (hotel_bloquear(pg_temp.u('e1b1'), pg_temp.u('e142'), '2083-02-18', '2083-02-19', 'Pintura')).id;

    foreach v_user in array array[pg_temp.u('e1f1'), pg_temp.u('e1f2'), pg_temp.u('e1f3'), pg_temp.u('e1f4'),
                                  pg_temp.u('e1f5'), pg_temp.u('e1f6'), pg_temp.u('e2f1')] loop
      perform pg_temp.como(v_user);
      v_n := case when v_user in (pg_temp.u('e1f1'), pg_temp.u('e1f2'), pg_temp.u('e1f3')) then 1 else 0 end;
      perform pg_temp.igual((select count(*)::int from hotel_reservations), v_n, 'reservas que ve ' || v_user);
      perform pg_temp.igual((select count(*)::int from hotel_room_blocks), v_n, 'bloqueos que ve ' || v_user);
    end loop;

    perform pg_temp.como(pg_temp.u('e1f1'));
    perform pg_temp.debe_fallar('select count(*) from hotel_room_holds', '%permission denied%');
    perform pg_temp.debe_fallar(format($q$insert into hotel_reservations (company_id, branch_id, number, room_id, rate_id, rate_name, kind,
      nights, arrives_at, departs_at, unit_price, guest_name) values (pg_temp.u('e1a0'), pg_temp.u('e1b1'), 9, pg_temp.u('e143'),
      pg_temp.u('e161'), 'Noche', 'night', 1, now() + interval '1 day', now() + interval '2 days', 1, 'Directo')$q$), '%permission denied%');
    perform pg_temp.debe_fallar($q$update hotel_reservations set unit_price = 1$q$, '%permission denied%');
    perform pg_temp.debe_fallar($q$delete from hotel_reservations$q$, '%permission denied%');
    perform pg_temp.debe_fallar($q$insert into hotel_room_blocks (company_id, branch_id, room_id, starts_on, ends_on, reason)
      values (pg_temp.u('e1a0'), pg_temp.u('e1b1'), pg_temp.u('e143'), '2083-03-01', '2083-03-01', 'Directo')$q$, '%permission denied%');
    perform pg_temp.debe_fallar($q$update hotel_room_blocks set removed_at = now()$q$, '%permission denied%');
    perform pg_temp.debe_fallar($q$delete from hotel_room_blocks$q$, '%permission denied%');
    perform pg_temp.debe_fallar($q$delete from hotel_room_holds$q$, '%permission denied%');
    perform pg_temp.debe_fallar($q$insert into hotel_room_holds (company_id, branch_id, room_id, during)
      values (pg_temp.u('e1a0'), pg_temp.u('e1b1'), pg_temp.u('e143'), tstzrange(now(), now() + interval '1 hour'))$q$, '%permission denied%');
    reset role;
    perform set_config('request.jwt.claims', '', true);
    foreach v_tab in array array['hotel_reservations', 'hotel_room_blocks', 'hotel_room_holds'] loop
      perform pg_temp.igual(has_table_privilege('anon', v_tab, 'select, insert, update, delete, truncate, references, trigger'),
                            false, 'anon y ' || v_tab);
      perform pg_temp.igual(has_table_privilege('authenticated', v_tab, 'insert, update, delete, truncate, references, trigger'),
                            false, 'authenticated no escribe ' || v_tab);
    end loop;

    -- Las RPC: limpieza no tiene Recepción; la otra sucursal y la otra empresa no la encuentran.
    set local role authenticated;
    perform pg_temp.como(pg_temp.u('e1f4'));
    perform pg_temp.debe_fallar($q$select pg_temp.reservar(pg_temp.u('e143'), 'e161', '2083-03-01', 1)$q$, 'Tu rol no permite reservar.');
    perform pg_temp.debe_fallar(format($q$select hotel_editar_reserva(%L, '{"guest_phone": "1"}')$q$, v), 'Tu rol no permite cambiar reservas.');
    perform pg_temp.debe_fallar(format('select hotel_cancelar_reserva(%L, %L)', v, 'x'), 'Tu rol no permite cambiar reservas.');
    perform pg_temp.debe_fallar(format('select hotel_no_llego(%L, null)', v), 'Tu rol no permite cambiar reservas.');
    perform pg_temp.debe_fallar(format('select pg_temp.entrada(%L)', v), 'Tu rol no permite dar entrada.');
    perform pg_temp.debe_fallar($q$select hotel_bloquear(pg_temp.u('e1b1'), pg_temp.u('e143'), '2083-03-01', '2083-03-01', 'x')$q$,
                                'Tu rol no permite bloquear habitaciones.');
    perform pg_temp.debe_fallar(format('select hotel_quitar_bloqueo(%L)', v_b), 'Tu rol no permite bloquear habitaciones.');
    foreach v_user in array array[pg_temp.u('e1f5'), pg_temp.u('e2f1')] loop
      perform pg_temp.como(v_user);
      perform pg_temp.debe_fallar($q$select pg_temp.reservar(pg_temp.u('e143'), 'e161', '2083-03-01', 1)$q$, 'Sucursal no encontrada.');
      perform pg_temp.debe_fallar(format($q$select hotel_editar_reserva(%L, '{"guest_phone": "1"}')$q$, v), 'Reserva no encontrada.');
      perform pg_temp.debe_fallar(format('select hotel_cancelar_reserva(%L, %L)', v, 'x'), 'Reserva no encontrada.');
      perform pg_temp.debe_fallar(format('select hotel_no_llego(%L, null)', v), 'Reserva no encontrada.');
      perform pg_temp.debe_fallar(format('select pg_temp.entrada(%L)', v), 'Reserva no encontrada.');
      perform pg_temp.debe_fallar($q$select hotel_bloquear(pg_temp.u('e1b1'), pg_temp.u('e143'), '2083-03-01', '2083-03-01', 'x')$q$,
                                  'Sucursal no encontrada.');
      perform pg_temp.debe_fallar(format('select hotel_quitar_bloqueo(%L)', v_b), 'Bloqueo no encontrado.');
    end loop;
    reset role;
    perform set_config('request.jwt.claims', '', true);

    -- Con la empresa suspendida, nada se escribe.
    select status into v_antes from companies where id = pg_temp.u('e1a0');
    update companies set status = 'suspended' where id = pg_temp.u('e1a0');
    set local role authenticated;
    perform pg_temp.como(pg_temp.u('e1f2'));
    perform pg_temp.debe_fallar($q$select pg_temp.reservar(pg_temp.u('e143'), 'e161', '2083-03-01', 1)$q$, '%está suspendida%');
    perform pg_temp.debe_fallar(format('select hotel_cancelar_reserva(%L, %L)', v, 'x'), '%está suspendida%');
    perform pg_temp.debe_fallar($q$select hotel_bloquear(pg_temp.u('e1b1'), pg_temp.u('e143'), '2083-03-01', '2083-03-01', 'x')$q$,
                                '%está suspendida%');
    perform pg_temp.debe_fallar(format('select hotel_quitar_bloqueo(%L)', v_b), '%está suspendida%');
    reset role;
    perform set_config('request.jwt.claims', '', true);
    update companies set status = v_antes where id = pg_temp.u('e1a0');

    perform pg_temp.igual((select string_agg(tablename, ', ' order by tablename) from pg_publication_tables
                            where pubname = 'supabase_realtime' and schemaname = 'public' and tablename like 'hotel\_%'),
                          'hotel_charges, hotel_reservations, hotel_room_blocks, hotel_rooms, hotel_stays', 'en vivo');
    -- Huellas al día con «Artículo como parte de pago» (29-dic-2026): create_sale_with_items y annul_sale
    -- cambiaron solo por sus parches (20261230110000 y 20261230130000). Deshechos esos parches sobre la
    -- versión viva, dan las huellas de antes (242383f3… y 3dc37920…). Lo mismo en F8, D7 y Q14.
    perform pg_temp.igual(md5(pg_get_functiondef('public.create_sale_with_items(jsonb, jsonb)'::regprocedure)),
                          '4a27bd67220956f6d51e4447e464c26c', 'huella de create_sale_with_items');
    perform pg_temp.igual(md5(pg_get_functiondef('public.decrement_product_stock_for_sale_item()'::regprocedure)),
                          'df891ff4e45f5f51038fceb3af8ef74b', 'huella de la función de existencias');
    perform pg_temp.limpiar();
    insert into hot_resultado values ('R9 quién ve qué', null);
  exception when others then
    insert into hot_resultado values ('R9 quién ve qué', sqlerrm);
  end;
end $$;

-- R10. Lo que cambia una estadía mueve su apartado: cambiar de habitación lo muda, y a una
--      apartada no deja; agregar noches lo alarga. Cerrar sin pagar y anular lo sueltan.
do $$
declare
  v_b   date := pg_temp.dia_base();
  v     uuid;
  v2    uuid;
  v_res uuid;
  v_out timestamptz;
begin
  begin
    perform pg_temp.limpiar();
    set local role authenticated;
    perform pg_temp.como(pg_temp.u('e1f2'));
    v := pg_temp.entrar('e141', 'e161', 1);
    select expected_out_at into v_out from hotel_stays where id = v;
    perform pg_temp.igual(pg_temp.apartado(v), '101 ' || pg_temp.rato(date_trunc('minute', now()), v_out), 'el apartado al entrar');
    v_res := pg_temp.reservar(pg_temp.u('e143'), 'e161', '2083-02-18', 1);
    perform pg_temp.mover(v_res, pg_temp.rd(v_b, '15:00'), pg_temp.rd(v_b + 1, '13:00'));

    perform hotel_cambiar_habitacion(v, pg_temp.u('e142'), null, null, null);
    perform pg_temp.igual(pg_temp.apartado(v), '102 ' || pg_temp.rato(date_trunc('minute', now()), v_out), 'se mudó a la 102');
    perform pg_temp.debe_fallar(format('select hotel_cambiar_habitacion(%L, %L, null, null, null)', v, pg_temp.u('e143')),
                                'La habitación 103 ya está apartada: reserva R-1 del %');
    perform pg_temp.igual((select room_id from hotel_stays where id = v), pg_temp.u('e142'), 'sigue en la 102');
    perform hotel_agregar_noches(v, 1);
    perform pg_temp.igual(pg_temp.apartado(v), '102 ' || pg_temp.rato(date_trunc('minute', now()), v_out + interval '1 day'),
                          'agregar una noche lo alarga');

    perform pg_temp.como(pg_temp.u('e1f3'));
    perform hotel_cerrar_sin_pagar(v, 'Se fue sin pagar');
    perform pg_temp.igual(pg_temp.apartado(v), null::text, 'cerrar sin pagar lo suelta');
    perform pg_temp.como(pg_temp.u('e1f2'));
    v2 := pg_temp.entrar('e145', 'e165', 1);
    perform pg_temp.igual(pg_temp.apartado(v2) like '105 %', true, 'la 105 apartada');
    perform pg_temp.como(pg_temp.u('e1f3'));
    perform hotel_anular_estadia(v2, 'Entró por error');
    perform pg_temp.igual(pg_temp.apartado(v2), null::text, 'anular lo suelta');
    reset role;
    perform set_config('request.jwt.claims', '', true);
    perform pg_temp.limpiar();
    insert into hot_resultado values ('R10 los cambios mueven el apartado', null);
  exception when others then
    insert into hot_resultado values ('R10 los cambios mueven el apartado', sqlerrm);
  end;
end $$;

-- R11. Una habitación fuera de servicio no se reserva; una por limpiar u ocupada, para mañana,
--      sí. Antes de que salga quien está, no: dice hasta cuándo está ocupada.
do $$
declare
  v_b date := pg_temp.dia_base();
begin
  begin
    perform pg_temp.limpiar();
    update hotel_rooms set out_of_service_reason = 'Goteras' where id = pg_temp.u('e143');
    update hotel_rooms set status = 'dirty' where id = pg_temp.u('e142');
    set local role authenticated;
    perform pg_temp.como(pg_temp.u('e1f2'));
    perform pg_temp.debe_fallar($q$select pg_temp.reservar(pg_temp.u('e143'), 'e161', '2083-02-18', 1)$q$,
                                'La habitación 103 está fuera de servicio.');
    perform pg_temp.reservar(pg_temp.u('e142'), 'e161', v_b + 1, 1);
    perform pg_temp.entrar('e141', 'e161', 1);
    perform pg_temp.reservar(pg_temp.u('e141'), 'e161', v_b + 1, 1);
    perform pg_temp.debe_fallar($q$select pg_temp.reservar_a(pg_temp.u('e141'), 'e162', date_trunc('minute', now()) + interval '1 hour')$q$,
                                'La habitación 101 está ocupada hasta el %, 1:00 p. m.');
    perform pg_temp.igual((select count(*)::int from hotel_reservations where company_id = pg_temp.u('e1a0')), 2, 'entraron dos');
    reset role;
    perform set_config('request.jwt.claims', '', true);
    perform pg_temp.limpiar();
    insert into hot_resultado values ('R11 habitaciones que no se pueden o sí', null);
  exception when others then
    insert into hot_resultado values ('R11 habitaciones que no se pueden o sí', sqlerrm);
  end;
end $$;

-- R12. El precio se congela al confirmar: con la tarifa subida a 2,000, mover la reserva a otra
--      habitación del mismo tipo y con la misma tarifa se queda en 1,800 (y muda el apartado);
--      a una de otro tipo, la tarifa no sirve. Cambiar las noches sí toma el precio de hoy.
do $$
declare
  v_h uuid := pg_temp.h104();
  v   uuid;
  v_r record;
begin
  begin
    perform pg_temp.limpiar();
    set local role authenticated;
    perform pg_temp.como(pg_temp.u('e1f2'));
    v := pg_temp.reservar(pg_temp.u('e141'), 'e161', '2083-02-18', 2);
    perform pg_temp.igual((select unit_price from hotel_reservations where id = v), 1800::numeric, 'reservada a 1,800');
    perform pg_temp.como(pg_temp.u('e1f1'));
    perform hotel_guardar_tarifa(jsonb_build_object('id', pg_temp.u('e161'), 'price', 2000));
    perform pg_temp.como(pg_temp.u('e1f2'));

    perform hotel_editar_reserva(v, jsonb_build_object('room_id', pg_temp.u('e142')));
    select * into v_r from hotel_reservations where id = v;
    perform pg_temp.igual(jsonb_build_array(v_r.room_id, v_r.rate_id, v_r.unit_price, v_r.nights),
                          jsonb_build_array(pg_temp.u('e142'), pg_temp.u('e161'), 1800, 2), 'otra habitación, el mismo precio');
    perform pg_temp.igual(pg_temp.apartado(v), '102 2083-02-18 15:00 → 2083-02-20 13:00', 'el apartado se mudó');
    perform pg_temp.debe_fallar(format('select hotel_editar_reserva(%L, %L)', v, jsonb_build_object('room_id', v_h)),
                                'Esa tarifa no es de este tipo de habitación.');
    perform pg_temp.igual((select jsonb_build_array(room_id, unit_price) from hotel_reservations where id = v),
                          jsonb_build_array(pg_temp.u('e142'), 1800), 'se quedó en la 102');

    perform hotel_editar_reserva(v, '{"nights": 3}');
    select * into v_r from hotel_reservations where id = v;
    perform pg_temp.igual(jsonb_build_array(v_r.room_id, v_r.unit_price, v_r.nights),
                          jsonb_build_array(pg_temp.u('e142'), 2000, 3), 'otras noches, el precio de hoy');
    perform pg_temp.igual(pg_temp.apartado(v), '102 2083-02-18 15:00 → 2083-02-21 13:00', 'el apartado se alargó');

    perform pg_temp.como(pg_temp.u('e1f1'));
    perform hotel_guardar_tarifa(jsonb_build_object('id', pg_temp.u('e161'), 'price', 1800));
    reset role;
    perform set_config('request.jwt.claims', '', true);
    perform pg_temp.limpiar();
    insert into hot_resultado values ('R12 mover conserva el precio', null);
  exception when others then
    insert into hot_resultado values ('R12 mover conserva el precio', sqlerrm);
  end;
end $$;

-- ---------------------------------------------------------------------------
-- Precios por fecha (F*)
-- ---------------------------------------------------------------------------
-- Las fechas fijas son de 2083 (el 20 de feb. y el 25 de dic. son sábados, como en 2027). Lo de «hoy» sale de
-- now(): las reglas se ponen en el día de la semana que toca, así que da igual a qué hora corra.

-- Cada caso empieza y termina así: lo de pg_temp.limpiar(), y ningún precio por fecha.
create function pg_temp.sin_reglas() returns void
language plpgsql security definer set search_path = public as $$
begin
  perform pg_temp.limpiar();
  delete from hotel_rate_prices where company_id = pg_temp.u('e1a0');
end $$;

-- El día de la semana, como lo guardan las reglas: 0 es domingo.
create function pg_temp.dow(p_dia date) returns int language sql immutable as $$
  select extract(dow from p_dia)::int
$$;

-- Guarda un precio por fecha como quien esté puesto: por días de la semana o entre fechas.
create function pg_temp.regla(p_rate text, p_precio numeric, p_dias int[], p_desde date default null,
                              p_hasta date default null, p_label text default null) returns uuid language plpgsql as $$
begin
  return (hotel_guardar_precio_por_fecha(jsonb_build_object(
    'rate_id', pg_temp.u(p_rate), 'price', p_precio, 'weekdays', p_dias, 'starts_on', p_desde, 'ends_on', p_hasta,
    'label', p_label))).id;
end $$;

-- Como pg_temp.vencer, y dice el día en que debió salir: el de la noche que viene.
create function pg_temp.vencio(p_stay uuid, p_hace interval) returns date
language plpgsql security definer set search_path = public as $$
begin
  perform pg_temp.vencer(p_stay, p_hace);
  return (select (expected_out_at at time zone 'America/Santo_Domingo')::date from hotel_stays where id = p_stay);
end $$;

-- La habitación en la cuenta, por fecha: [[noches, precio, día en que terminan], …].
create function pg_temp.noches(p_stay uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
begin
  return (select jsonb_agg(jsonb_build_array(quantity, unit_price, (to_at at time zone 'America/Santo_Domingo')::date) order by from_at)
            from hotel_charges where stay_id = p_stay and kind = 'lodging' and status = 'active');
end $$;

-- F1. Qué precio manda: el de entre fechas; si no hay, el del día de la semana; si no, el de la
--     tarifa. «Noche» vale 1,800, los sábados 2,500 y «Navidad», del 24 al 26 de dic. de 2083,
--     3,000. Lo pone quien configura, sin ser administradora.
do $$
declare
  v   record;
  v_r record;
begin
  begin
    perform pg_temp.sin_reglas();
    set local role authenticated;
    perform pg_temp.como(pg_temp.u('e1f6'));
    select * into v_r from hotel_guardar_precio_por_fecha(jsonb_build_object('rate_id', pg_temp.u('e161'), 'weekdays', '[6]'::jsonb, 'price', 2500));
    perform pg_temp.igual(to_jsonb(v_r) - 'id' - 'created_at',
      '{"company_id": "00000000-0000-0000-0000-00000000e1a0", "branch_id": "00000000-0000-0000-0000-00000000e1b1",
        "rate_id": "00000000-0000-0000-0000-00000000e161", "weekdays": [6], "starts_on": null, "ends_on": null,
        "price": 2500, "label": null}'::jsonb, 'la regla del sábado');
    perform pg_temp.regla('e161', 3000, null, '2083-12-24', '2083-12-26', ' Navidad ');
    perform pg_temp.igual((select jsonb_build_array(weekdays, starts_on, ends_on, price, label) from hotel_rate_prices where starts_on is not null),
                          '[null, "2083-12-24", "2083-12-26", 3000, "Navidad"]'::jsonb, 'la de Navidad');
    -- Los días se guardan sin repetir y en orden. El 0 es domingo.
    perform pg_temp.regla('e162', 950.555, '{6,0,6}');
    perform pg_temp.igual((select jsonb_build_array(weekdays, price) from hotel_rate_prices where rate_id = pg_temp.u('e162')),
                          '[[0, 6], 950.56]'::jsonb, 'días en orden');
    reset role;
    perform set_config('request.jwt.claims', '', true);

    for v in select * from (values
      ('e161', '2083-02-19', 1800), -- viernes
      ('e161', '2083-02-20', 2500), -- sábado
      ('e161', '2083-02-21', 1800),
      ('e161', '2083-12-23', 1800),
      ('e161', '2083-12-24', 3000),
      ('e161', '2083-12-25', 3000), -- sábado y Navidad: manda la fecha
      ('e161', '2083-12-26', 3000),
      ('e161', '2083-12-27', 1800),
      ('e161', '2084-12-25', 1800), -- la de otro año no cuenta
      ('e162', '2083-02-19', 800),  -- otra tarifa, sus reglas
      ('e162', '2083-02-20', 950.56),
      ('e162', '2083-02-21', 950.56)
    ) t(tarifa, dia, precio) loop
      perform pg_temp.igual(_hotel_precio(pg_temp.u(v.tarifa), v.dia::date), v.precio::numeric, format('precio de %s el %s', v.tarifa, v.dia));
    end loop;
    perform pg_temp.igual(_hotel_precios(pg_temp.u('e161'), '2083-02-19', 3), '{1800,2500,1800}'::numeric[], 'tres noches desde el viernes');
    perform pg_temp.sin_reglas();
    insert into hot_resultado values ('F1 qué precio manda', null);
  exception when others then
    insert into hot_resultado values ('F1 qué precio manda', sqlerrm);
  end;
end $$;

-- F2. Dos reglas de la misma clase no se pisan en una tarifa, ni al crearlas ni al editarlas, y el
--     mensaje dice con cuál. Una no choca consigo misma. Lo que no está bien escrito, con su
--     mensaje. Y sin pasar por la función, la tabla tampoco deja.
do $$
declare
  v_sab uuid;
  v_nav uuid;
  v_r   record;
begin
  begin
    perform pg_temp.sin_reglas();
    set local role authenticated;
    perform pg_temp.como(pg_temp.u('e1f6'));
    v_sab := pg_temp.regla('e161', 2500, '{6}');
    v_nav := pg_temp.regla('e161', 3000, null, '2083-12-24', '2083-12-26', 'Navidad');
    perform pg_temp.debe_fallar($q$select pg_temp.regla('e161', 2600, '{6}')$q$, 'Ya hay un precio para el sábado en esta tarifa.');
    perform pg_temp.debe_fallar($q$select pg_temp.regla('e161', 2600, '{2,6}')$q$, 'Ya hay un precio para el sábado en esta tarifa.');
    perform pg_temp.debe_fallar($q$select pg_temp.regla('e161', 3100, null, '2083-12-26', '2084-01-02')$q$,
                                'Ya hay un precio del 24 al 26 de dic. en esta tarifa.');
    perform pg_temp.debe_fallar($q$select pg_temp.regla('e161', 3100, null, '2083-12-25', '2083-12-25')$q$,
                                'Ya hay un precio del 24 al 26 de dic. en esta tarifa.');
    perform pg_temp.regla('e161', 3500, null, '2083-12-31', '2083-12-31', 'Fin de año');
    perform pg_temp.debe_fallar($q$select pg_temp.regla('e161', 3100, null, '2083-12-27', '2084-01-02')$q$,
                                'Ya hay un precio el 31 de dic. en esta tarifa.');
    -- Pegadas, otros días y otra tarifa, sí.
    perform pg_temp.regla('e161', 2900, null, '2083-12-27', '2083-12-30');
    perform pg_temp.regla('e161', 2200, '{5,0}');
    perform pg_temp.regla('e163', 2000, '{6}');
    perform pg_temp.debe_fallar($q$select pg_temp.regla('e161', 1, '{0}')$q$, 'Ya hay un precio para el domingo en esta tarifa.');

    -- Editar: lo que no viene se queda, y no choca consigo misma.
    select * into v_r from hotel_guardar_precio_por_fecha(jsonb_build_object('id', v_nav, 'price', 3200));
    perform pg_temp.igual(jsonb_build_array(v_r.id, v_r.starts_on, v_r.ends_on, v_r.price, v_r.label),
                          jsonb_build_array(v_nav, '2083-12-24', '2083-12-26', 3200, 'Navidad'), 'solo el precio');
    select * into v_r from hotel_guardar_precio_por_fecha(jsonb_build_object('id', v_nav, 'starts_on', '2083-12-23', 'label', null));
    perform pg_temp.igual(jsonb_build_array(v_r.starts_on, v_r.ends_on, v_r.label), '["2083-12-23", "2083-12-26", null]'::jsonb, 'un día antes y sin nombre');
    perform pg_temp.debe_fallar(format($q$select hotel_guardar_precio_por_fecha('{"id": "%s", "ends_on": "2083-12-28"}')$q$, v_nav),
                                'Ya hay un precio del 27 al 30 de dic. en esta tarifa.');
    perform hotel_guardar_precio_por_fecha(jsonb_build_object('id', v_sab, 'weekdays', '[6, 1]'::jsonb));
    perform pg_temp.debe_fallar(format($q$select hotel_guardar_precio_por_fecha('{"id": "%s", "weekdays": [6, 5]}')$q$, v_sab),
                                'Ya hay un precio para el viernes en esta tarifa.');
    perform pg_temp.igual((select weekdays from hotel_rate_prices where id = v_sab), '{1,6}'::smallint[], 'se quedó como estaba');
    -- De días a fechas: el null quita los días.
    select * into v_r from hotel_guardar_precio_por_fecha(jsonb_build_object(
      'id', v_sab, 'weekdays', null, 'starts_on', '2083-08-01', 'ends_on', '2083-08-31'));
    perform pg_temp.igual(jsonb_build_array(v_r.weekdays, v_r.starts_on, v_r.ends_on), '[null, "2083-08-01", "2083-08-31"]'::jsonb, 'de días a fechas');
    perform pg_temp.debe_fallar(format($q$select hotel_guardar_precio_por_fecha(jsonb_build_object('id', '%s', 'rate_id', pg_temp.u('e163')))$q$, v_sab),
                                'Ese precio es de otra tarifa.');

    -- Lo que no deja.
    perform pg_temp.debe_fallar($q$select hotel_guardar_precio_por_fecha('{"price": 1, "weekdays": [2]}')$q$, 'Tarifa no encontrada.');
    perform pg_temp.debe_fallar($q$select pg_temp.regla('e167', 1, '{2}')$q$, 'Tarifa no encontrada.'); -- de la otra sucursal
    perform pg_temp.debe_fallar($q$select hotel_guardar_precio_por_fecha('{"id": "00000000-0000-0000-0000-00000000e1ff", "price": 1}')$q$,
                                'Precio por fecha no encontrado.');
    perform pg_temp.debe_fallar($q$select pg_temp.regla('e161', 1, null)$q$, 'Escoge los días de la semana o las fechas.');
    perform pg_temp.debe_fallar($q$select pg_temp.regla('e161', 1, '{}')$q$, 'Escoge los días de la semana o las fechas.');
    perform pg_temp.debe_fallar($q$select pg_temp.regla('e161', 1, '{2}', '2083-03-01', '2083-03-02')$q$,
                                'Escoge días de la semana o fechas, no las dos cosas.');
    perform pg_temp.debe_fallar($q$select pg_temp.regla('e161', 1, '{7}')$q$, 'Los días de la semana van de 0 (domingo) a 6 (sábado).');
    perform pg_temp.debe_fallar($q$select pg_temp.regla('e161', 1, '{2,null}')$q$, 'Los días de la semana van de 0 (domingo) a 6 (sábado).');
    perform pg_temp.debe_fallar($q$select pg_temp.regla('e161', 1, null, '2083-03-01')$q$, 'Escoge la fecha inicial y la final.');
    perform pg_temp.debe_fallar($q$select pg_temp.regla('e161', 1, null, null, '2083-03-01')$q$, 'Escoge la fecha inicial y la final.');
    perform pg_temp.debe_fallar($q$select pg_temp.regla('e161', 1, null, '2083-03-02', '2083-03-01')$q$,
                                'La fecha final no puede ser antes de la inicial.');
    perform pg_temp.debe_fallar($q$select pg_temp.regla('e161', null, '{2}')$q$, 'Escribe el precio.');
    perform pg_temp.debe_fallar($q$select pg_temp.regla('e161', 'NaN', '{2}')$q$, 'Escribe el precio.');
    perform pg_temp.debe_fallar($q$select pg_temp.regla('e161', -1, '{2}')$q$, 'El precio no puede ser negativo.');
    perform pg_temp.debe_fallar($q$select pg_temp.regla('e161', 99999999999, '{2}')$q$, 'La cuenta sería demasiado grande para una factura%');
    reset role;
    perform set_config('request.jwt.claims', '', true);

    -- La última defensa, sin el trigger que da el mensaje.
    alter table hotel_rate_prices disable trigger trg_hotel_precio_sin_choques;
    perform pg_temp.debe_fallar($q$insert into hotel_rate_prices (company_id, branch_id, rate_id, starts_on, ends_on, price)
      values (pg_temp.u('e1a0'), pg_temp.u('e1b1'), pg_temp.u('e161'), '2083-12-26', '2083-12-26', 1)$q$, '%hotel_rate_prices_sin_choques%');
    perform pg_temp.debe_fallar(format($q$update hotel_rate_prices set price = 'NaN' where id = '%s'$q$, v_nav), '%hotel_rate_prices_price_check%');
    perform pg_temp.debe_fallar(format($q$update hotel_rate_prices set starts_on = null, ends_on = null, weekdays = '{}' where id = '%s'$q$, v_nav),
                                '%hotel_rate_prices_dias%');
    perform pg_temp.debe_fallar(format($q$update hotel_rate_prices set weekdays = '{2}' where id = '%s'$q$, v_nav), '%hotel_rate_prices_forma%');
    perform pg_temp.debe_fallar(format($q$update hotel_rate_prices set ends_on = null where id = '%s'$q$, v_nav), '%hotel_rate_prices_fechas%');
    alter table hotel_rate_prices enable trigger trg_hotel_precio_sin_choques;
    perform pg_temp.sin_reglas();
    insert into hot_resultado values ('F2 reglas que se pisan', null);
  exception when others then
    insert into hot_resultado values ('F2 reglas que se pisan', sqlerrm);
  end;
end $$;

-- F3. Dos precios en una estadía: la noche de hoy a 1,800 y la de mañana a 2,500 son dos cargos, y
--     en la factura dos líneas, cada una con su fecha. Quitar una noche quita la de 2,500. Quien
--     entra de madrugada, antes del corte, paga la noche del día anterior.
do $$
declare
  v_b     date := pg_temp.dia_base();
  v_hoy   date := (now() at time zone 'America/Santo_Domingo')::date;
  v_regla uuid;
  v       uuid;
  v_venta uuid;
begin
  begin
    perform pg_temp.sin_reglas();
    set local role authenticated;
    perform pg_temp.como(pg_temp.u('e1f1'));
    v_regla := pg_temp.regla('e161', 2500, array[pg_temp.dow(v_b + 1)]);
    perform pg_temp.como(pg_temp.u('e1f3'));
    v := pg_temp.entrar('e141', 'e161', 2);
    perform pg_temp.igual((select jsonb_agg(jsonb_build_array(name, quantity, unit_price, from_at, to_at) order by from_at) from hotel_charges where stay_id = v),
      jsonb_build_array(jsonb_build_array('Noche', 1, 1800, now(), pg_temp.rd(v_b + 1, '13:00')),
                        jsonb_build_array('Noche', 1, 2500, pg_temp.rd(v_b + 1, '13:00'), pg_temp.rd(v_b + 2, '13:00'))), 'dos cargos');
    perform pg_temp.igual((select jsonb_build_array(unit_price, price_fixed, expected_out_at) from hotel_stays where id = v),
                          jsonb_build_array(1800, false, pg_temp.rd(v_b + 2, '13:00')), 'la estadía, con el precio de la primera');
    perform pg_temp.igual(pg_temp.corre(v), 4300::numeric, 'la cuenta');
    perform hotel_quitar_noches(v, 1, 'Se va antes');
    perform pg_temp.igual(pg_temp.noches(v), jsonb_build_array(jsonb_build_array(1, 1800, v_b + 1)), 'se fue la de 2,500');

    -- La factura, llevada a fechas fijas para los nombres.
    v := pg_temp.entrar('e142', 'e161', 2);
    perform pg_temp.pasar(v, make_interval(days => v_b + 2 - date '2099-03-02'));
    v_venta := pg_temp.cobrar(v);
    perform pg_temp.igual((select jsonb_agg(jsonb_build_array(product_name, quantity, custom_price) order by custom_price) from sale_items where sale_id = v_venta),
      '[["Habitación 102 · Noche (28 de feb. al 1 de mar.)", 1, 1800], ["Habitación 102 · Noche (1 al 2 de mar.)", 1, 2500]]'::jsonb, 'dos líneas');
    perform pg_temp.igual((select total from sales where id = v_venta), 4300::numeric, 'el total');
    perform pg_temp.igual(pg_temp.debe(v), '[0, 0]'::jsonb, 'nada más por cobrar');

    -- Con el corte a medianoche, a cualquier hora es «de madrugada»: la noche es la de ayer.
    perform pg_temp.como(pg_temp.u('e1f1'));
    perform hotel_quitar_precio_por_fecha(v_regla);
    perform pg_temp.regla('e161', 2500, array[pg_temp.dow(v_hoy - 1)]);
    update hotel_settings set night_cutoff = '24:00', checkout_time = '23:59:59.999999' where branch_id = pg_temp.u('e1b1');
    perform pg_temp.como(pg_temp.u('e1f2'));
    v := pg_temp.entrar('e143', 'e161', 1);
    perform pg_temp.igual(pg_temp.noches(v), jsonb_build_array(jsonb_build_array(1, 2500, v_hoy)), 'la noche de ayer');

    -- Entró el sábado 20 de feb. de 2083 a las 2:00 a. m.: paga la noche del viernes y la del sábado.
    perform pg_temp.como(pg_temp.u('e1f1'));
    perform hotel_quitar_precio_por_fecha(id) from hotel_rate_prices;
    perform pg_temp.regla('e161', 2500, '{6}');
    update hotel_settings set night_cutoff = '06:00', checkout_time = '13:00' where branch_id = pg_temp.u('e1b1');
    perform pg_temp.fechar(v, '2083-02-20 02:00', '2083-02-20 13:00');
    perform hotel_cambiar_tarifa(v, pg_temp.u('e161'), 2, 'De madrugada');
    perform pg_temp.igual(pg_temp.noches(v), '[[1, 1800, "2083-02-20"], [1, 2500, "2083-02-21"]]'::jsonb, 'viernes y sábado');
    -- Y con la salida antes del corte, entrando entre las dos: igual, y al quitar una se va la última.
    update hotel_settings set checkout_time = '05:00' where branch_id = pg_temp.u('e1b1');
    perform pg_temp.fechar(v, '2083-02-20 05:30', '2083-02-21 05:00');
    perform hotel_cambiar_tarifa(v, pg_temp.u('e161'), 2, 'De madrugada');
    perform pg_temp.igual(pg_temp.noches(v), '[[1, 1800, "2083-02-20"], [1, 2500, "2083-02-21"]]'::jsonb, 'la primera ya terminó');
    perform pg_temp.como(pg_temp.u('e1f3'));
    perform hotel_quitar_noches(v, 1, 'Se va antes');
    perform pg_temp.igual(pg_temp.noches(v), '[[1, 1800, "2083-02-20"]]'::jsonb, 'queda la del viernes');
    reset role;
    perform set_config('request.jwt.claims', '', true);
    perform pg_temp.sin_reglas();
    insert into hot_resultado values ('F3 dos precios en una estadía', null);
  exception when others then
    insert into hot_resultado values ('F3 dos precios en una estadía', sqlerrm);
  end;
end $$;

-- F4. Las noches que se agregan valen lo de su día: las del precio del último cargo van a ese, y las
--     demás a otro. La que suma el reloj, también, y el mapa la estima con ese precio: quien pagó
--     1,800 de más no debe nada por una noche de 1,800, pero sí por una de 2,500.
do $$
declare
  v_b date := pg_temp.dia_base();
  v_d date;
  v   uuid;
begin
  begin
    perform pg_temp.sin_reglas();
    set local role authenticated;
    perform pg_temp.como(pg_temp.u('e1f1'));
    perform pg_temp.regla('e161', 2500, array[pg_temp.dow(v_b + 2)]);
    perform pg_temp.como(pg_temp.u('e1f3'));
    v := pg_temp.entrar('e141', 'e161', 1);
    perform hotel_agregar_noches(v, 2);
    perform pg_temp.igual(pg_temp.noches(v), jsonb_build_array(jsonb_build_array(2, 1800, v_b + 2), jsonb_build_array(1, 2500, v_b + 3)),
                          'la de 1,800 al mismo cargo y la de 2,500 aparte');
    perform hotel_agregar_noches(v, 1);
    perform pg_temp.igual(pg_temp.noches(v), jsonb_build_array(jsonb_build_array(2, 1800, v_b + 2), jsonb_build_array(1, 2500, v_b + 3),
                                                               jsonb_build_array(1, 1800, v_b + 4)), 'otra de 1,800');
    perform pg_temp.igual((select jsonb_agg(jsonb_build_array(amount_before, amount_after) order by amount_before) from hotel_log where stay_id = v),
                          '[[1800, 6100], [6100, 7900]]'::jsonb, 'anotado');
    perform pg_temp.igual((select jsonb_build_array(unit_price, expected_out_at) from hotel_stays where id = v),
                          jsonb_build_array(1800, pg_temp.rd(v_b + 4, '13:00')), 'la estadía');

    -- Pagó dos noches, se le quitó una (le sobran 1,800) y no salió.
    v := pg_temp.entrar('e142', 'e161', 2);
    perform pg_temp.cobrar(v);
    perform hotel_quitar_noches(v, 1, 'Se va antes');
    perform pg_temp.igual(pg_temp.debe(v), '[0, 1800]'::jsonb, 'pagado de más');
    -- 9 horas tarde (2,700) son una noche, valga 1,800 o 2,500. Hasta dónde son horas, F9.
    v_d := pg_temp.vencio(v, '8 hours 30 minutes');
    perform pg_temp.igual(pg_temp.en_mapa(v), '[0, false]'::jsonb, 'una noche de 1,800 ya está paga');
    perform pg_temp.como(pg_temp.u('e1f1'));
    perform pg_temp.regla('e161', 2500, array[pg_temp.dow(v_d)]);
    perform pg_temp.como(pg_temp.u('e1f3'));
    perform pg_temp.igual(pg_temp.en_mapa(v), '[0, true]'::jsonb, 'una de 2,500, no');
    perform pg_temp.igual(pg_temp.corre(v), 4300::numeric, 'el reloj la suma a 2,500');
    perform pg_temp.igual(pg_temp.noches(v), jsonb_build_array(jsonb_build_array(1, 1800, v_d), jsonb_build_array(1, 2500, v_d + 1)), 'en su cargo');
    perform pg_temp.igual(pg_temp.debe(v), '[700, 0]'::jsonb, 'debe la diferencia');
    reset role;
    perform set_config('request.jwt.claims', '', true);
    perform pg_temp.sin_reglas();
    insert into hot_resultado values ('F4 agregar noches', null);
  exception when others then
    insert into hot_resultado values ('F4 agregar noches', sqlerrm);
  end;
end $$;

-- F5. El precio que pone a mano quien puede «anular y perdonar» manda: deja todas las noches iguales,
--     y también las que vengan, agregadas o del reloj (sin ese permiso, F11). Ponerle una tarifa vuelve
--     a los precios por fecha.
do $$
declare
  v_b date := pg_temp.dia_base();
  v   uuid;
begin
  begin
    perform pg_temp.sin_reglas();
    set local role authenticated;
    perform pg_temp.como(pg_temp.u('e1f1'));
    perform pg_temp.regla('e161', 2500, array[pg_temp.dow(v_b + 1), pg_temp.dow(v_b + 2)]);
    perform pg_temp.como(pg_temp.u('e1f3'));
    v := pg_temp.entrar('e141', 'e161', 2);
    perform pg_temp.igual(pg_temp.corre(v), 4300::numeric, 'antes');
    perform hotel_cambiar_precio(v, 1500, 'Amiga de la casa');
    perform pg_temp.igual(pg_temp.noches(v), jsonb_build_array(jsonb_build_array(1, 1500, v_b + 1), jsonb_build_array(1, 1500, v_b + 2)), 'todo a 1,500');
    perform pg_temp.igual((select jsonb_build_array(unit_price, price_fixed) from hotel_stays where id = v), '[1500, true]'::jsonb, 'puesto a mano');
    perform hotel_agregar_noches(v, 1);
    perform pg_temp.igual(pg_temp.noches(v), jsonb_build_array(jsonb_build_array(1, 1500, v_b + 1), jsonb_build_array(2, 1500, v_b + 3)), 'la agregada también');
    perform pg_temp.igual(pg_temp.en_mapa(v), '[4500, false]'::jsonb, 'en el mapa, a tiempo');

    perform hotel_cambiar_tarifa(v, pg_temp.u('e161'), 2, 'Se acabó la cortesía');
    perform pg_temp.igual(pg_temp.noches(v), jsonb_build_array(jsonb_build_array(1, 1800, v_b + 1), jsonb_build_array(1, 2500, v_b + 2)), 'otra vez por fecha');
    perform pg_temp.igual((select jsonb_build_array(unit_price, price_fixed) from hotel_stays where id = v), '[1800, false]'::jsonb, 'ya no es a mano');

    -- El reloj: con la noche a 1,500 pagada de más, el mapa no espera nada, y la que suma vale 1,500.
    v := pg_temp.entrar('e142', 'e161', 2);
    perform hotel_cambiar_precio(v, 1500, 'Amiga de la casa');
    perform pg_temp.cobrar(v);
    perform hotel_quitar_noches(v, 1, 'Se va antes');
    perform pg_temp.vencer(v, '5 hours 30 minutes');
    perform pg_temp.igual(pg_temp.en_mapa(v), '[0, false]'::jsonb, 'el mapa la cuenta a 1,500');
    perform pg_temp.igual(pg_temp.corre(v), 3000::numeric, 'la del reloj, a 1,500');
    reset role;
    perform set_config('request.jwt.claims', '', true);
    perform pg_temp.sin_reglas();
    insert into hot_resultado values ('F5 precio a mano', null);
  exception when others then
    insert into hot_resultado values ('F5 precio a mano', sqlerrm);
  end;
end $$;

-- F6. La reserva congela cada noche: la del 19 al 21 de feb., 1,800 y 2,500. Cambiar después las
--     reglas, la tarifa o los ajustes no la toca, ni moverla sola a otra habitación. Entrar cobra lo
--     congelado; quien llega un día tarde paga solo la segunda noche. Cambiar las noches toma los
--     precios de hoy.
do $$
declare
  v_b     date := pg_temp.dia_base();
  v_sab   uuid;
  v       uuid;
  v_tarde uuid;
  v_otra  uuid;
  v_horas uuid;
  v_stay  uuid;
  v_antes jsonb;
begin
  begin
    perform pg_temp.sin_reglas();
    set local role authenticated;
    perform pg_temp.como(pg_temp.u('e1f1'));
    v_sab := pg_temp.regla('e161', 2500, '{6}');
    perform pg_temp.como(pg_temp.u('e1f2'));
    v := pg_temp.reservar(pg_temp.u('e141'), 'e161', '2083-02-19', 2);
    v_tarde := pg_temp.reservar(pg_temp.u('e142'), 'e161', '2083-02-19', 2);
    v_otra := pg_temp.reservar(pg_temp.u('e141'), 'e161', '2083-02-12', 2);
    v_horas := pg_temp.reservar(pg_temp.u('e141'), 'e162', '2083-02-27', null, '15:00');
    perform pg_temp.igual((select jsonb_build_array(unit_price, night_prices) from hotel_reservations where id = v), '[1800, [1800, 2500]]'::jsonb, 'cada noche');

    -- Cambia todo lo que se congeló.
    perform pg_temp.como(pg_temp.u('e1f1'));
    perform hotel_guardar_precio_por_fecha(jsonb_build_object('id', v_sab, 'price', 2700));
    perform hotel_guardar_tarifa(jsonb_build_object('id', pg_temp.u('e161'), 'price', 2000, 'name', 'Noche nueva', 'checkout_time', '11:00'));
    perform hotel_guardar_tarifa(jsonb_build_object('id', pg_temp.u('e162'), 'price', 900, 'name', 'Cinco', 'hours', 5));
    update hotel_settings set checkin_time = '16:00' where branch_id = pg_temp.u('e1b1');
    perform pg_temp.como(pg_temp.u('e1f2'));
    perform hotel_editar_reserva(v, '{"guest_phone": "809-555-0202"}');
    perform pg_temp.igual((select jsonb_build_array(unit_price, night_prices) from hotel_reservations where id = v), '[1800, [1800, 2500]]'::jsonb, 'sigue congelada');

    -- Otra habitación sola: el mismo trato entero, por noche y por horas.
    perform pg_temp.debe_fallar(format('select hotel_editar_reserva(%L, %L)', v, jsonb_build_object('room_id', pg_temp.u('e145'))),
                                'Esa tarifa no es de este tipo de habitación.');
    perform pg_temp.debe_fallar(format('select hotel_editar_reserva(%L, %L)', v, jsonb_build_object('room_id', pg_temp.u('e142'))),
                                'La habitación 102 ya está apartada: reserva R-2 del 19 al 21 de feb.');
    select to_jsonb(r) - 'room_id' into v_antes from hotel_reservations r where id = v;
    perform hotel_editar_reserva(v, jsonb_build_object('room_id', pg_temp.u('e143')));
    perform pg_temp.igual((select to_jsonb(r) - 'room_id' from hotel_reservations r where id = v), v_antes, 'el mismo trato');
    perform pg_temp.igual(jsonb_build_array(v_antes->'rate_name', v_antes->'unit_price', v_antes->'night_prices'), '["Noche", 1800, [1800, 2500]]'::jsonb, 'el de antes');
    perform pg_temp.igual(pg_temp.apartado(v), '103 2083-02-19 15:00 → 2083-02-21 13:00', 'en la 103, a las mismas horas');
    select to_jsonb(r) - 'room_id' into v_antes from hotel_reservations r where id = v_horas;
    perform hotel_editar_reserva(v_horas, jsonb_build_object('room_id', pg_temp.u('e143')));
    perform pg_temp.igual((select to_jsonb(r) - 'room_id' from hotel_reservations r where id = v_horas), v_antes, 'por horas, también');
    perform pg_temp.igual(jsonb_build_array(v_antes->'rate_name', v_antes->'unit_price', v_antes->'hours'), '["4 horas", 800, 4]'::jsonb, 'a 800 por 4 horas');
    perform pg_temp.igual(pg_temp.apartado(v_horas), '103 2083-02-27 15:00 → 2083-02-27 19:00', 'de 3:00 a 7:00');

    -- Otra habitación y otras fechas a la vez: que la vieja esté apartada esos días no importa.
    perform hotel_editar_reserva(pg_temp.reservar(pg_temp.u('e142'), 'e161', '2083-02-12', 2),
                                 jsonb_build_object('room_id', pg_temp.u('e141'), 'day', '2083-02-19'));

    -- Otras noches: los precios, el nombre y las horas de hoy.
    perform hotel_editar_reserva(v_otra, '{"nights": 3}');
    perform pg_temp.igual((select jsonb_build_array(rate_name, unit_price, night_prices, pg_temp.rato(arrives_at, departs_at)) from hotel_reservations where id = v_otra),
                          '["Noche nueva", 2000, [2000, 2700, 2000], "2083-02-12 16:00 → 2083-02-15 11:00"]'::jsonb, 'otras noches, lo de hoy');

    -- Entrar hoy cobra lo congelado, y no deja rastro de los cargos con el precio de hoy.
    perform pg_temp.mover(v, pg_temp.rd(v_b, '15:00'), pg_temp.rd(v_b + 2, '13:00'));
    v_stay := pg_temp.entrada(v);
    perform pg_temp.igual(pg_temp.noches(v_stay), jsonb_build_array(jsonb_build_array(1, 1800, v_b + 1), jsonb_build_array(1, 2500, v_b + 2)), 'entra a lo congelado');
    perform pg_temp.igual((select jsonb_build_array(count(*), min(from_at), max(to_at)) from hotel_charges where stay_id = v_stay),
                          (select jsonb_build_array(2, now(), expected_out_at) from hotel_stays where id = v_stay), 'solo esos dos, de la entrada a la salida');
    perform pg_temp.igual((select jsonb_build_array(unit_price, price_fixed) from hotel_stays where id = v_stay), '[1800, false]'::jsonb, 'la estadía');
    -- La noche que se agrega ya no es de la reserva: vale lo de su día, hoy.
    perform hotel_agregar_noches(v_stay, 1);
    perform pg_temp.igual(pg_temp.noches(v_stay)->2, jsonb_build_array(1, case when pg_temp.dow(v_b + 2) = 6 then 2700 else 2000 end, v_b + 3), 'la agregada');

    -- Llegaba ayer: la primera noche no se paga.
    perform pg_temp.mover(v_tarde, pg_temp.rd(v_b - 1, '15:00'), pg_temp.rd(v_b + 1, '13:00'));
    v_stay := pg_temp.entrada(v_tarde);
    perform pg_temp.igual(pg_temp.noches(v_stay), jsonb_build_array(jsonb_build_array(1, 2500, v_b + 1)), 'paga solo la segunda');
    perform pg_temp.igual((select unit_price from hotel_stays where id = v_stay), 2500::numeric, 'la primera que paga');

    -- Sin los precios por noche, todas al precio de la reserva.
    reset role;
    update hotel_reservations set night_prices = null, unit_price = 1700 where id = v_otra;
    set local role authenticated;
    perform pg_temp.mover(v_otra, pg_temp.rd(v_b, '15:00'), pg_temp.rd(v_b + 3, '13:00'));
    v_stay := pg_temp.entrada(v_otra);
    perform pg_temp.igual(pg_temp.noches(v_stay), jsonb_build_array(jsonb_build_array(3, 1700, v_b + 3)), 'tres noches a 1,700');

    perform pg_temp.como(pg_temp.u('e1f1'));
    perform hotel_guardar_tarifa(jsonb_build_object('id', pg_temp.u('e161'), 'price', 1800, 'name', 'Noche', 'checkout_time', null));
    perform hotel_guardar_tarifa(jsonb_build_object('id', pg_temp.u('e162'), 'price', 800, 'name', '4 horas', 'hours', 4));
    reset role;
    perform set_config('request.jwt.claims', '', true);
    perform pg_temp.sin_reglas();
    insert into hot_resultado values ('F6 reserva congelada', null);
  exception when others then
    insert into hot_resultado values ('F6 reserva congelada', sqlerrm);
  end;
end $$;

-- F7. Por horas manda el día de calendario de la entrada, aunque sea de madrugada; al reservar, el
--     de la llegada. Y entrar desde la reserva cobra lo reservado.
do $$
declare
  v_hoy   date := (now() at time zone 'America/Santo_Domingo')::date;
  v_ayer  uuid;
  v_regla uuid;
  v       uuid;
  v_stay  uuid;
begin
  begin
    perform pg_temp.sin_reglas();
    -- Con el corte a medianoche, a cualquier hora es «de madrugada».
    update hotel_settings set night_cutoff = '24:00' where branch_id = pg_temp.u('e1b1');
    set local role authenticated;
    perform pg_temp.como(pg_temp.u('e1f1'));
    v_ayer := pg_temp.regla('e162', 700, array[pg_temp.dow(v_hoy - 1)]);
    v := pg_temp.entrar('e142', 'e162');
    perform pg_temp.igual((select unit_price from hotel_stays where id = v), 800::numeric, 'el precio de ayer no cuenta');
    v_regla := pg_temp.regla('e162', 950, array[pg_temp.dow(v_hoy)]);
    v := pg_temp.entrar('e143', 'e162');
    perform pg_temp.igual((select jsonb_build_array(s.unit_price, s.price_fixed, s.extra_hour_price, c.quantity, c.unit_price, c.to_at)
                             from hotel_stays s join hotel_charges c on c.stay_id = s.id where s.id = v),
                          jsonb_build_array(950, false, 200, 1, 950, now() + interval '4 hours'), 'el de hoy');

    perform hotel_quitar_precio_por_fecha(v_ayer);
    perform hotel_quitar_precio_por_fecha(v_regla);
    v_regla := pg_temp.regla('e162', 990, null, '2083-02-20', '2083-02-20');
    v := pg_temp.reservar(pg_temp.u('e142'), 'e162', '2083-02-19', null, '23:00');
    perform pg_temp.igual((select unit_price from hotel_reservations where id = v), 800::numeric, 'llega el 19 a las 11:00 p. m.');
    v := pg_temp.reservar(pg_temp.u('e141'), 'e162', '2083-02-20', null, '01:00');
    perform pg_temp.igual((select jsonb_build_array(unit_price, night_prices) from hotel_reservations where id = v), '[990, null]'::jsonb, 'llega el 20 a la 1:00 a. m.');
    perform hotel_guardar_precio_por_fecha(jsonb_build_object('id', v_regla, 'price', 1200));
    perform pg_temp.mover(v, date_trunc('minute', now()), date_trunc('minute', now()) + interval '4 hours');
    v_stay := pg_temp.entrada(v);
    perform pg_temp.igual((select jsonb_agg(jsonb_build_array(s.unit_price, c.quantity, c.unit_price)) from hotel_stays s join hotel_charges c on c.stay_id = s.id where s.id = v_stay),
                          '[[990, 1, 990]]'::jsonb, 'entra a lo reservado');
    reset role;
    perform set_config('request.jwt.claims', '', true);
    perform pg_temp.sin_reglas();
    insert into hot_resultado values ('F7 por horas', null);
  exception when others then
    insert into hot_resultado values ('F7 por horas', sqlerrm);
  end;
end $$;

-- F8. Nada más cambia: sin reglas, una estadía y una reserva son un solo cargo, como siempre. Las
--     reglas las ve quien ve las tarifas y las escribe solo quien configura, por las funciones; con
--     la empresa suspendida, nadie. La venta, las existencias y el reloj siguen con su huella.
do $$
declare
  v_b     date := pg_temp.dia_base();
  v       uuid;
  v_regla uuid;
  v_user  uuid;
  v_antes companies.status%type;
begin
  begin
    perform pg_temp.sin_reglas();
    set local role authenticated;
    perform pg_temp.como(pg_temp.u('e1f2'));
    v := pg_temp.entrar('e141', 'e161', 3);
    perform hotel_agregar_noches(v, 1);
    perform pg_temp.igual(pg_temp.noches(v), jsonb_build_array(jsonb_build_array(4, 1800, v_b + 4)), 'un solo cargo');
    perform pg_temp.igual(pg_temp.en_mapa(v), '[7200, false]'::jsonb, 'en el mapa');
    v := pg_temp.reservar(pg_temp.u('e142'), 'e161', '2083-02-19', 2);
    perform pg_temp.igual((select jsonb_build_array(unit_price, night_prices) from hotel_reservations where id = v), '[1800, [1800, 1800]]'::jsonb, 'la reserva');
    perform pg_temp.mover(v, pg_temp.rd(v_b, '15:00'), pg_temp.rd(v_b + 2, '13:00'));
    perform pg_temp.igual(pg_temp.noches(pg_temp.entrada(v)), jsonb_build_array(jsonb_build_array(2, 1800, v_b + 2)), 'y su estadía');

    perform pg_temp.como(pg_temp.u('e1f6'));
    v_regla := pg_temp.regla('e161', 2500, '{6}');
    foreach v_user in array array[pg_temp.u('e1f1'), pg_temp.u('e1f2'), pg_temp.u('e1f4'), pg_temp.u('e1f5'), pg_temp.u('e1f6'), pg_temp.u('e2f1')] loop
      perform pg_temp.como(v_user);
      perform pg_temp.igual((select count(*)::int from hotel_rate_prices), case when v_user in (pg_temp.u('e1f5'), pg_temp.u('e2f1')) then 0 else 1 end,
                            'reglas que ve ' || v_user);
    end loop;
    foreach v_user in array array[pg_temp.u('e1f2'), pg_temp.u('e1f3'), pg_temp.u('e1f4')] loop
      perform pg_temp.como(v_user);
      perform pg_temp.debe_fallar($q$select pg_temp.regla('e161', 1, '{2}')$q$, 'Tu rol no permite configurar el hotel.');
      perform pg_temp.debe_fallar(format($q$select hotel_guardar_precio_por_fecha('{"id": "%s", "price": 1}')$q$, v_regla), 'Tu rol no permite configurar el hotel.');
      perform pg_temp.debe_fallar(format('select hotel_quitar_precio_por_fecha(%L)', v_regla), 'Tu rol no permite configurar el hotel.');
    end loop;
    foreach v_user in array array[pg_temp.u('e1f5'), pg_temp.u('e2f1')] loop
      perform pg_temp.como(v_user);
      perform pg_temp.debe_fallar($q$select pg_temp.regla('e161', 1, '{2}')$q$, 'Tarifa no encontrada.');
      perform pg_temp.debe_fallar(format($q$select hotel_guardar_precio_por_fecha('{"id": "%s", "price": 1}')$q$, v_regla), 'Precio por fecha no encontrado.');
      perform pg_temp.debe_fallar(format('select hotel_quitar_precio_por_fecha(%L)', v_regla), 'Precio por fecha no encontrado.');
    end loop;
    perform pg_temp.como(pg_temp.u('e1f1'));
    perform pg_temp.debe_fallar($q$insert into hotel_rate_prices (company_id, branch_id, rate_id, weekdays, price)
      values (pg_temp.u('e1a0'), pg_temp.u('e1b1'), pg_temp.u('e161'), '{2}', 1)$q$, '%permission denied%');
    perform pg_temp.debe_fallar('update hotel_rate_prices set price = 1', '%permission denied%');
    perform pg_temp.debe_fallar('delete from hotel_rate_prices', '%permission denied%');
    reset role;
    perform set_config('request.jwt.claims', '', true);
    perform pg_temp.igual(has_table_privilege('anon', 'hotel_rate_prices', 'select, insert, update, delete, truncate, references, trigger'), false, 'anon');
    perform pg_temp.igual(has_table_privilege('authenticated', 'hotel_rate_prices', 'insert, update, delete, truncate, references, trigger'), false, 'authenticated no escribe');

    select status into v_antes from companies where id = pg_temp.u('e1a0');
    update companies set status = 'suspended' where id = pg_temp.u('e1a0');
    set local role authenticated;
    perform pg_temp.como(pg_temp.u('e1f1'));
    perform pg_temp.debe_fallar($q$select pg_temp.regla('e161', 1, '{2}')$q$, '%está suspendida%');
    perform pg_temp.debe_fallar(format($q$select hotel_guardar_precio_por_fecha('{"id": "%s", "price": 1}')$q$, v_regla), '%está suspendida%');
    perform pg_temp.debe_fallar(format('select hotel_quitar_precio_por_fecha(%L)', v_regla), '%está suspendida%');
    reset role;
    perform set_config('request.jwt.claims', '', true);
    update companies set status = v_antes where id = pg_temp.u('e1a0');
    set local role authenticated;
    perform pg_temp.como(pg_temp.u('e1f6'));
    perform hotel_quitar_precio_por_fecha(v_regla);
    perform pg_temp.debe_fallar(format('select hotel_quitar_precio_por_fecha(%L)', v_regla), 'Precio por fecha no encontrado.');
    reset role;
    perform set_config('request.jwt.claims', '', true);

    perform pg_temp.igual(
      (select jsonb_object_agg(f, md5(pg_get_functiondef(f::regprocedure)))
         from unnest(array['public.create_sale_with_items(jsonb, jsonb)', 'public.decrement_product_stock_for_sale_item()',
                           'public._hotel_correr(uuid)']) f),
      '{"public.create_sale_with_items(jsonb, jsonb)": "4a27bd67220956f6d51e4447e464c26c",
        "public.decrement_product_stock_for_sale_item()": "df891ff4e45f5f51038fceb3af8ef74b",
        "public._hotel_correr(uuid)": "2250f9bcd2f2c5119293b17487132d45"}'::jsonb, 'huellas');
    perform pg_temp.sin_reglas();
    insert into hot_resultado values ('F8 nada más cambia', null);
  exception when others then
    insert into hot_resultado values ('F8 nada más cambia', sqlerrm);
  end;
end $$;

-- F9. El tope de las horas tarde es la noche que viene: las horas suman hasta que valen lo que esa
--     noche, y ahí pasan a serlo. Por eso ni el reloj ni agregar una noche bajan la cuenta, y
--     recepción la agrega sin permiso ni motivo. Con varios días de atraso, cada noche con la suya; y
--     con el precio puesto a mano, ese es el tope.
do $$
declare
  v_b     date := pg_temp.dia_base();
  v_d     date;
  v_regla uuid;
  v_r2    uuid;
  v       uuid;
  v_noche numeric;
  v_valor numeric;
  v_antes numeric;
begin
  begin
    perform pg_temp.sin_reglas();
    set local role authenticated;

    -- La primera noche a 2,500 y la que viene a 1,800. La regla sigue al día de la primera noche.
    perform pg_temp.como(pg_temp.u('e1f1'));
    v_regla := pg_temp.regla('e161', 2500, array[pg_temp.dow(v_b)]);
    v := pg_temp.entrar('e141', 'e161', 1);
    v_d := pg_temp.vencio(v, '4 hours 30 minutes');
    perform hotel_guardar_precio_por_fecha(jsonb_build_object('id', v_regla, 'weekdays', array[pg_temp.dow(v_d - 1)]));
    perform pg_temp.igual(pg_temp.corre(v), 4000::numeric, '5 horas: 2,500 + 1,500');
    perform pg_temp.como(pg_temp.u('e1f2'));
    perform hotel_agregar_noches(v, 1);
    perform pg_temp.igual(pg_temp.corre(v), 4300::numeric, 'recepción agrega la noche');
    perform pg_temp.igual((select jsonb_agg(jsonb_build_array(action, is_reduction, amount_before, amount_after)) from hotel_log where stay_id = v),
                          '[["add_nights", false, 4000, 4300]]'::jsonb, 'la cuenta subió');

    perform pg_temp.como(pg_temp.u('e1f1'));
    perform hotel_guardar_precio_por_fecha(jsonb_build_object('id', v_regla, 'weekdays', array[pg_temp.dow(v_b)]));
    v := pg_temp.entrar('e142', 'e161', 1);
    v_d := pg_temp.vencio(v, '6 hours 30 minutes');
    perform hotel_guardar_precio_por_fecha(jsonb_build_object('id', v_regla, 'weekdays', array[pg_temp.dow(v_d - 1)]));
    perform pg_temp.igual(pg_temp.corre(v), 4300::numeric, '7 horas ya son la noche de 1,800');
    perform pg_temp.igual(pg_temp.cargos(v, 'extra'), '0 de 0', 'sin horas');
    perform pg_temp.como(pg_temp.u('e1f2'));
    perform hotel_agregar_noches(v, 1);
    perform pg_temp.igual(pg_temp.corre(v), 6100::numeric, 'y recepción agrega otra');

    -- La primera a 1,800 y la que viene a 2,500: 8 horas siguen siendo horas, y 9 ya son la noche.
    perform pg_temp.como(pg_temp.u('e1f1'));
    perform hotel_quitar_precio_por_fecha(v_regla);
    v := pg_temp.entrar('e143', 'e161', 1);
    v_d := pg_temp.vencio(v, '7 hours 30 minutes');
    v_regla := pg_temp.regla('e161', 2500, array[pg_temp.dow(v_d)]);
    perform pg_temp.igual(pg_temp.corre(v), 4200::numeric, '8 horas: 1,800 + 2,400');
    perform pg_temp.igual(pg_temp.cargos(v, 'extra'), '1 de 8', 'son horas');
    v_d := pg_temp.vencio(v, '8 hours 30 minutes');
    perform hotel_guardar_precio_por_fecha(jsonb_build_object('id', v_regla, 'weekdays', array[pg_temp.dow(v_d)]));
    perform pg_temp.igual(pg_temp.corre(v), 4300::numeric, '9 horas: 1,800 + 2,500');
    perform pg_temp.igual(pg_temp.noches(v), jsonb_build_array(jsonb_build_array(1, 1800, v_d), jsonb_build_array(1, 2500, v_d + 1)), 'son la noche');
    perform pg_temp.igual(pg_temp.cargos(v, 'extra'), '0 de 0', 'y ya no horas');

    -- Dos días y 8 horas y media de atraso: las noches de 2,500 y 2,000, y 9 horas (2,700) que no
    -- llegan a la de 3,000. Pagó 7,200 de más, justo eso: el mapa no espera nada, y con un peso más, sí.
    perform pg_temp.limpiar();
    perform hotel_quitar_precio_por_fecha(v_regla);
    v := pg_temp.entrar('e141', 'e161', 5);
    perform pg_temp.cobrar(v);
    perform hotel_quitar_noches(v, 4, 'Se va antes');
    perform pg_temp.igual(pg_temp.debe(v), '[0, 7200]'::jsonb, 'pagado de más');
    v_d := pg_temp.vencio(v, '56 hours 30 minutes');
    v_regla := pg_temp.regla('e161', 2501, array[pg_temp.dow(v_d)]);
    v_r2 := pg_temp.regla('e161', 2000, array[pg_temp.dow(v_d + 1)]);
    perform pg_temp.regla('e161', 3000, array[pg_temp.dow(v_d + 2)]);
    perform pg_temp.igual(pg_temp.en_mapa(v), '[0, true]'::jsonb, 'el mapa espera un peso');
    perform hotel_guardar_precio_por_fecha(jsonb_build_object('id', v_regla, 'price', 2500));
    perform pg_temp.igual(pg_temp.en_mapa(v), '[0, false]'::jsonb, 'el mapa no espera nada');
    perform pg_temp.igual(pg_temp.corre(v), 9000::numeric, 'el reloj suma 7,200');
    perform pg_temp.igual(pg_temp.noches(v), jsonb_build_array(jsonb_build_array(1, 1800, v_d), jsonb_build_array(1, 2500, v_d + 1),
                                                               jsonb_build_array(1, 2000, v_d + 2)), 'cada noche a lo suyo');
    perform pg_temp.igual(pg_temp.cargos(v, 'extra'), '1 de 9', 'y 9 horas');
    perform pg_temp.igual(pg_temp.debe(v), '[0, 0]'::jsonb, 'quedó en cero, como decía el mapa');

    -- Puesto a mano manda sobre la fecha: a 3,000 con la que viene a 2,000, 9 horas siguen siendo
    -- horas; a 1,500 con la que viene a 2,500, 5 horas ya son la noche.
    perform pg_temp.sin_reglas();
    v := pg_temp.entrar('e141', 'e161', 1);
    perform hotel_cambiar_precio(v, 3000, 'Fin de semana largo');
    v_d := pg_temp.vencio(v, '8 hours 30 minutes');
    perform pg_temp.regla('e161', 2000, array[pg_temp.dow(v_d)]);
    perform pg_temp.igual(pg_temp.corre(v), 5700::numeric, 'a mano, 3,000 + 2,700');
    perform pg_temp.igual(pg_temp.cargos(v, 'extra'), '1 de 9', 'a mano, horas');
    perform pg_temp.sin_reglas();
    v := pg_temp.entrar('e141', 'e161', 1);
    perform hotel_cambiar_precio(v, 1500, 'Amiga de la casa');
    v_d := pg_temp.vencio(v, '4 hours 30 minutes');
    perform pg_temp.regla('e161', 2500, array[pg_temp.dow(v_d)]);
    perform pg_temp.igual(pg_temp.corre(v), 3000::numeric, 'a mano, 1,500 + 1,500');
    perform pg_temp.igual(pg_temp.cargos(v, 'extra'), '0 de 0', 'a mano, la noche');

    -- Hora por hora, con la noche que viene más barata, igual, más cara o más cara que 24 horas: la
    -- cuenta nunca baja sola, y recepción siempre puede agregar una noche.
    foreach v_noche in array array[200, 1800, 2500, 8000] loop
      perform pg_temp.sin_reglas();
      perform pg_temp.como(pg_temp.u('e1f1'));
      v := pg_temp.entrar('e141', 'e161', 1);
      perform pg_temp.regla('e161', v_noche, '{0,1,2,3,4,5,6}');
      perform pg_temp.vencio(v, '-30 minutes');
      perform pg_temp.como(pg_temp.u('e1f2'));
      v_antes := pg_temp.corre(v);
      for i in 1 .. 30 loop
        perform pg_temp.pasar(v, '1 hour');
        v_valor := pg_temp.corre(v);
        if v_valor < v_antes then
          raise exception 'la noche a %, hora %: el reloj bajó la cuenta de % a %', v_noche, i, v_antes, v_valor;
        end if;
        v_antes := v_valor;
        begin
          perform hotel_agregar_noches(v, 1);
          raise sqlstate 'HTL01';
        exception
          when sqlstate 'HTL01' then null; -- se pudo; se deshace para seguir con la hora que viene
          when others then raise exception 'la noche a %, hora %: %', v_noche, i, sqlerrm;
        end;
      end loop;
    end loop;
    reset role;
    perform set_config('request.jwt.claims', '', true);
    perform pg_temp.sin_reglas();
    insert into hot_resultado values ('F9 tope de las horas tarde', null);
  exception when others then
    insert into hot_resultado values ('F9 tope de las horas tarde', sqlerrm);
  end;
end $$;

-- F10. La bitácora dice todos los precios: con noches a distinto precio, `from_prices` y `to_prices`
--      llevan el de cada una; con uno solo, el apunte queda como antes.
do $$
declare
  v_b date := pg_temp.dia_base();
  v   uuid;
begin
  begin
    perform pg_temp.sin_reglas();
    set local role authenticated;
    perform pg_temp.como(pg_temp.u('e1f1'));
    perform pg_temp.regla('e161', 2500, array[pg_temp.dow(v_b + 1)]);
    perform pg_temp.como(pg_temp.u('e1f3'));
    v := pg_temp.entrar('e141', 'e161', 2);

    perform hotel_cambiar_precio(v, 2000, 'Amiga de la casa');
    perform pg_temp.igual((select details from hotel_log where stay_id = v and action = 'change_price'),
      '{"from_rate": "Noche", "from_price": 1800, "from_nights": 2, "from_prices": [1800, 2500], "to_price": 2000}'::jsonb,
      'cambiar el precio');

    -- Otra vez por fecha: antes, todo a 2,000; después, dos precios.
    perform hotel_cambiar_tarifa(v, pg_temp.u('e161'), 2, 'Se acabó la cortesía');
    perform pg_temp.igual((select details from hotel_log where stay_id = v and action = 'change_rate'),
      '{"from_rate": "Noche", "from_price": 2000, "from_nights": 2, "to_rate": "Noche", "to_price": 1800, "to_nights": 2,
        "to_prices": [1800, 2500]}'::jsonb, 'a una con dos precios');

    perform hotel_cambiar_tarifa(v, pg_temp.u('e162'), null, 'Se va hoy');
    perform pg_temp.igual((select details from hotel_log where stay_id = v and action = 'change_rate' and details->>'to_rate' = '4 horas'),
      '{"from_rate": "Noche", "from_price": 1800, "from_nights": 2, "from_prices": [1800, 2500], "to_rate": "4 horas",
        "to_price": 800, "to_hours": 4}'::jsonb, 'desde una con dos precios');
    reset role;
    perform set_config('request.jwt.claims', '', true);
    perform pg_temp.sin_reglas();
    insert into hot_resultado values ('F10 la bitácora dice todos los precios', null);
  exception when others then
    insert into hot_resultado values ('F10 la bitácora dice todos los precios', sqlerrm);
  end;
end $$;

-- F11. Solo quien puede «anular y perdonar» deja el precio fijo para las noches que vengan. Entra la
--      víspera de tres noches a 3,000; recepción la sube de 1,800 a 1,801 y agrega las tres: 1,801 +
--      9,000. La encargada, haciendo lo mismo, se las deja a 1,801; y si ya estaba fijo, sigue fijo.
do $$
declare
  v_b date := pg_temp.dia_base();
  v   uuid;
begin
  begin
    perform pg_temp.sin_reglas();
    set local role authenticated;
    perform pg_temp.como(pg_temp.u('e1f1'));
    perform pg_temp.regla('e161', 3000, null, v_b + 1, v_b + 3, 'Navidad');

    perform pg_temp.como(pg_temp.u('e1f2'));
    v := pg_temp.entrar('e141', 'e161', 1);
    perform hotel_cambiar_precio(v, 1801, null);
    perform pg_temp.igual(pg_temp.corre(v), 1801::numeric, 'la noche de ahora sí cambia');
    perform hotel_agregar_noches(v, 3);
    perform pg_temp.igual(pg_temp.corre(v), 10801::numeric, 'recepción: 1,801 y tres de 3,000');
    perform pg_temp.igual(pg_temp.noches(v), jsonb_build_array(jsonb_build_array(1, 1801, v_b + 1), jsonb_build_array(3, 3000, v_b + 4)), 'cada noche a lo suyo');
    perform pg_temp.igual((select jsonb_build_array(unit_price, price_fixed) from hotel_stays where id = v), '[1801, false]'::jsonb, 'no queda fijo');

    perform pg_temp.como(pg_temp.u('e1f3'));
    v := pg_temp.entrar('e142', 'e161', 1);
    perform hotel_cambiar_precio(v, 1801, null);
    perform hotel_agregar_noches(v, 3);
    perform pg_temp.igual(pg_temp.corre(v), 7204::numeric, 'con el permiso: cuatro de 1,801');
    perform pg_temp.igual((select jsonb_build_array(unit_price, price_fixed) from hotel_stays where id = v), '[1801, true]'::jsonb, 'fijo');

    -- Recepción sube uno que ya estaba fijo: el trato de la encargada no se pierde.
    perform pg_temp.como(pg_temp.u('e1f2'));
    perform hotel_cambiar_precio(v, 1900, null);
    perform hotel_agregar_noches(v, 1);
    perform pg_temp.igual(pg_temp.corre(v), 9500::numeric, 'cinco de 1,900');
    perform pg_temp.igual((select price_fixed from hotel_stays where id = v), true, 'sigue fijo');
    reset role;
    perform set_config('request.jwt.claims', '', true);
    perform pg_temp.sin_reglas();
    insert into hot_resultado values ('F11 quién deja fijo el precio', null);
  exception when others then
    insert into hot_resultado values ('F11 quién deja fijo el precio', sqlerrm);
  end;
end $$;

-- ---------------------------------------------------------------------------
-- Depósito de la reserva (D*)
-- ---------------------------------------------------------------------------
-- El fin de semana del 19 al 21 de feb. de 2083 vale 1,800 el viernes y 2,500 el sábado. Para dar
-- entrada, la reserva se mueve a hoy (pg_temp.a_hoy): sus precios ya están congelados.

-- Lo que pide …e1b1 al reservar.
create function pg_temp.pide(p_modo text, p_porciento int default null) returns void
language plpgsql security definer set search_path = public as $$
begin
  update hotel_settings set deposit_mode = p_modo, deposit_percent = p_porciento where branch_id = pg_temp.u('e1b1');
end $$;

-- Cada caso termina así: lo de pg_temp.sin_reglas(), y sin pedir depósito.
create function pg_temp.sin_deposito() returns void
language plpgsql security definer set search_path = public as $$
begin
  perform pg_temp.sin_reglas();
  perform pg_temp.pide('none');
end $$;

-- Y empieza así: lo mismo, con los sábados a 2,500 y lo que pide la sucursal. Queda recepción.
create function pg_temp.empezar(p_modo text, p_porciento int default null) returns void language plpgsql as $$
begin
  perform pg_temp.sin_deposito();
  perform pg_temp.pide(p_modo, p_porciento);
  perform pg_temp.como(pg_temp.u('e1f1'));
  perform pg_temp.regla('e161', 2500, '{6}');
  perform pg_temp.como(pg_temp.u('e1f2'));
end $$;

-- La 101 ese fin de semana. `p_mas` pisa o agrega claves de la reserva (`deposit`, otra habitación…).
create function pg_temp.finde(p_mas jsonb default '{}') returns uuid language plpgsql as $$
begin
  return (hotel_reservar(jsonb_build_object(
    'branch_id', pg_temp.u('e1b1'), 'room_id', pg_temp.u('e141'), 'rate_id', pg_temp.u('e161'), 'day', '2083-02-19', 'nights', 2,
    'guest_name', 'Rosa Prueba') || p_mas)).id;
end $$;

-- La reserva de dos noches llega hoy (o hace `p_tarde` días).
create function pg_temp.a_hoy(p_res uuid, p_tarde int default 0) returns void language plpgsql as $$
begin
  perform pg_temp.mover(p_res, pg_temp.rd(pg_temp.dia_base() - p_tarde, '15:00'), pg_temp.rd(pg_temp.dia_base() - p_tarde + 2, '13:00'));
end $$;

-- [monto, cobrado, por cobrar], como lo ve la pantalla de la reserva.
create function pg_temp.va(p_res uuid) returns jsonb language plpgsql as $$
declare v jsonb := hotel_deposito(p_res);
begin
  return jsonb_build_array(v->'amount', v->'billed', v->'due');
end $$;

-- Los cargos de la reserva: [[estado, nombre, artículo, precio, estadía], …].
create function pg_temp.sus_cargos(p_res uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
begin
  return (select coalesce(jsonb_agg(jsonb_build_array(status, name, product_id, unit_price, stay_id) order by status, unit_price), '[]'::jsonb)
            from hotel_charges where reservation_id = p_res);
end $$;

-- El que está vivo.
create function pg_temp.su_cargo(p_res uuid) returns uuid
language plpgsql security definer set search_path = public as $$
begin
  return (select id from hotel_charges where reservation_id = p_res and status = 'active');
end $$;

-- ¿Tiene un cobro apuntado?
create function pg_temp.apuntado(p_res uuid) returns boolean
language plpgsql security definer set search_path = public as $$
begin
  return (select charging is not null from hotel_reservations where id = p_res);
end $$;

-- El carrito del depósito, y cobrarlo: una venta sin estadía.
create function pg_temp.carrito(p_res uuid) returns jsonb language plpgsql as $$
begin
  return pg_temp.lineas(hotel_preparar_deposito(p_res));
end $$;
create function pg_temp.cobrar_deposito(p_res uuid) returns uuid language plpgsql as $$
begin
  return pg_temp.vender(null, pg_temp.carrito(p_res));
end $$;

-- Lo mismo, a crédito del cliente …e181 y sin inicial. `p_venta` pisa los datos de la venta.
create function pg_temp.a_credito(p_res uuid, p_venta jsonb default '{}') returns uuid language plpgsql as $$
begin
  return pg_temp.vender(null, pg_temp.carrito(p_res), null,
    jsonb_build_object('payment_method', 'credit', 'payment_status', 'credit', 'amount_paid', 0, 'customer_id', pg_temp.u('e181')) || p_venta);
end $$;

-- Una venta como la arma el POS de una sucursal que cobra el ITBIS aparte.
create function pg_temp.vender_aparte(p_stay uuid, p_items jsonb) returns uuid language plpgsql as $$
declare
  v_neto  numeric;
  v_itbis numeric;
begin
  select sum(b.bruto), round(coalesce(sum(b.bruto) filter (where b.itbis), 0) * 0.18, 2) into v_neto, v_itbis
    from (select round((x->>'quantity')::numeric * coalesce((x->>'custom_price')::numeric, (x->>'price')::numeric), 2) as bruto,
                 (x->>'itbis')::boolean as itbis
            from jsonb_array_elements(p_items) x) b;
  return pg_temp.vender(p_stay, p_items, null, jsonb_build_object('itbis_included', false, 'subtotal', v_neto, 'itbis_amount', v_itbis,
                                                                  'total', v_neto + v_itbis, 'amount_paid', v_neto + v_itbis));
end $$;

-- D1. El depósito que pide la sucursal: la primera noche (1,800), un porciento de las dos (el 50 % de
--     4,300 son 2,150) o nada. Quien reserva puede poner otro, o ninguno. Por horas, sobre el precio
--     de la reserva. No puede ser cero, ni negativo, ni pasar de lo que vale la habitación. Y el
--     ajuste no se guarda a medias.
do $$
declare
  v       uuid;
  v_r     record;
  v_artic uuid;
  v_malo  text;
begin
  begin
    perform pg_temp.empezar('first_night');
    select product_id into v_artic from hotel_rates where id = pg_temp.u('e161');
    set local role authenticated;
    select * into v_r from hotel_reservar(jsonb_build_object(
      'branch_id', pg_temp.u('e1b1'), 'room_id', pg_temp.u('e141'), 'rate_id', pg_temp.u('e161'), 'day', '2083-02-19', 'nights', 2,
      'guest_name', 'Rosa Prueba'));
    perform pg_temp.igual(v_r.deposit_amount, 1800::numeric, 'primera noche, en lo que devuelve la función');
    perform pg_temp.igual(pg_temp.va(v_r.id), '[1800, 0, 1800]'::jsonb, 'primera noche');
    perform pg_temp.igual(pg_temp.sus_cargos(v_r.id),
                          jsonb_build_array(jsonb_build_array('active', 'Reserva R-1 · depósito, Sencilla', v_artic, 1800, null)), 'su cargo');
    perform pg_temp.igual((select jsonb_build_array(kind, rate_id, quantity, from_at, to_at, branch_id, company_id, created_by)
                             from hotel_charges where reservation_id = v_r.id),
                          jsonb_build_array('deposit', pg_temp.u('e161'), 1, null, null, pg_temp.u('e1b1'), pg_temp.u('e1a0'), pg_temp.u('e1f2')), 'lo demás del cargo');
    v := pg_temp.reservar(pg_temp.u('e142'), 'e162', '2083-02-19', null, '15:00');
    perform pg_temp.igual(pg_temp.va(v), '[800, 0, 800]'::jsonb, 'por horas, su precio');

    perform pg_temp.pide('percent', 50);
    perform pg_temp.igual(pg_temp.va(pg_temp.finde('{"day": "2083-02-26"}')), '[2150, 0, 2150]'::jsonb, 'el 50 %');
    perform pg_temp.igual(pg_temp.va(pg_temp.reservar(pg_temp.u('e142'), 'e162', '2083-02-20', null, '15:00')), '[400, 0, 400]'::jsonb, 'por horas, el 50 %');
    -- 1 % de 2,500.50 son 25.005: sube a 25.01, como en `depositoSugerido`.
    perform pg_temp.como(pg_temp.u('e1f1'));
    perform pg_temp.regla('e161', 2500.50, null, '2083-03-06', '2083-03-06');
    perform pg_temp.como(pg_temp.u('e1f2'));
    perform pg_temp.pide('percent', 1);
    perform pg_temp.igual(pg_temp.va(pg_temp.finde('{"day": "2083-03-06", "nights": 1}')), '[25.01, 0, 25.01]'::jsonb, 'redondeo');

    -- Lo que escoge quien reserva manda sobre el ajuste.
    v := pg_temp.finde('{"day": "2083-03-12", "deposit": null}');
    perform pg_temp.igual(pg_temp.va(v), '[null, 0, 0]'::jsonb, 'sin depósito');
    perform pg_temp.igual(pg_temp.sus_cargos(v), '[]'::jsonb, 'ni cargo');
    perform pg_temp.igual(pg_temp.va(pg_temp.finde('{"day": "2083-03-19", "deposit": 1234.567}')), '[1234.57, 0, 1234.57]'::jsonb, 'otro monto');
    perform pg_temp.pide('none');
    v := pg_temp.finde('{"day": "2083-03-26"}');
    perform pg_temp.igual(pg_temp.va(v), '[null, 0, 0]'::jsonb, 'la sucursal no pide');
    perform pg_temp.igual(pg_temp.va(pg_temp.finde('{"day": "2083-04-02", "deposit": 4300}')), '[4300, 0, 4300]'::jsonb, 'todo lo que vale');

    foreach v_malo in array array['0', '0.004', '-5'] loop
      perform pg_temp.debe_fallar(format('select pg_temp.finde(%L)', jsonb_build_object('day', '2083-04-09', 'deposit', v_malo)),
                                  'El depósito tiene que ser mayor que cero.');
      perform pg_temp.debe_fallar(format('select hotel_fijar_deposito(%L, %L)', v, v_malo), 'El depósito tiene que ser mayor que cero.');
    end loop;
    perform pg_temp.debe_fallar(format('select pg_temp.finde(%L)', '{"day": "2083-04-09", "deposit": "NaN"}'), 'Escribe el monto del depósito.');
    perform pg_temp.debe_fallar(format('select hotel_fijar_deposito(%L, ''NaN'')', v), 'Escribe el monto del depósito.');
    foreach v_malo in array array['4300.01', 'Infinity'] loop
      perform pg_temp.debe_fallar(format('select pg_temp.finde(%L)', jsonb_build_object('day', '2083-04-09', 'deposit', v_malo)),
                                  'El depósito no puede pasar de lo que vale la habitación (RD$4,300.00).');
      perform pg_temp.debe_fallar(format('select hotel_fijar_deposito(%L, %L)', v, v_malo),
                                  'El depósito no puede pasar de lo que vale la habitación (RD$4,300.00).');
    end loop;
    perform hotel_fijar_deposito(v, 0.01);
    perform pg_temp.igual(pg_temp.va(v), '[0.01, 0, 0.01]'::jsonb, 'un centavo');
    perform hotel_fijar_deposito(v, null);
    perform pg_temp.igual(pg_temp.va(v), '[null, 0, 0]'::jsonb, 'y ninguno');
    perform pg_temp.igual((select count(*)::int from hotel_charges where reservation_id = v and status = 'active'), 0, 'sin cargo vivo');

    -- El ajuste se guarda como la pantalla: por la tabla.
    perform pg_temp.como(pg_temp.u('e1f6'));
    update hotel_settings set deposit_mode = 'percent', deposit_percent = 100 where branch_id = pg_temp.u('e1b1');
    perform pg_temp.igual((select jsonb_build_array(deposit_mode, deposit_percent) from hotel_settings where branch_id = pg_temp.u('e1b1')),
                          '["percent", 100]'::jsonb, 'lo guarda quien configura');
    foreach v_malo in array array['deposit_percent = null', 'deposit_percent = 0', 'deposit_percent = 101', 'deposit_mode = ''half'''] loop
      perform pg_temp.debe_fallar(format('update hotel_settings set %s where branch_id = pg_temp.u(''e1b1'')', v_malo), '%hotel_settings_deposit_%');
    end loop;
    reset role;
    perform set_config('request.jwt.claims', '', true);
    perform pg_temp.sin_deposito();
    insert into hot_resultado values ('D1 monto del depósito', null);
  exception when others then
    insert into hot_resultado values ('D1 monto del depósito', sqlerrm);
  end;
end $$;

-- D2. Cobrar el depósito es una venta normal, sin estadía y con su ITBIS. Después no falta nada, no se
--     vuelve a cobrar y no se cambia. Solo entra el carrito que se abrió: si el monto cambió mientras
--     tanto, si alguien le tocó el precio o el total, o si es la segunda vez, no entra.
do $$
declare
  v       uuid;
  v_otra  uuid;
  v_linea jsonb;
  v_items jsonb;
  v_venta uuid;
begin
  begin
    perform pg_temp.empezar('first_night');
    set local role authenticated;
    v := pg_temp.finde();
    perform pg_temp.igual(pg_temp.apuntado(v), false, 'todavía no se cobra');
    v_linea := hotel_preparar_deposito(v);
    perform pg_temp.igual(v_linea, jsonb_build_array(jsonb_build_object(
      'chargeId', pg_temp.su_cargo(v), 'kind', 'deposit', 'productId', (select product_id from hotel_rates where id = pg_temp.u('e161')),
      'name', 'Reserva R-1 · depósito, Sencilla', 'quantity', 1, 'unitPrice', 1800, 'itbis', true, 'propina', 'no')), 'la línea');
    perform pg_temp.igual((select charging from hotel_reservations where id = v), v_linea, 'queda apuntada');
    v_items := pg_temp.lineas(v_linea);

    perform pg_temp.debe_fallar(format('select pg_temp.vender(null, %L)', jsonb_set(v_items, '{0,custom_price}', '1700')), '%cambió%');
    perform pg_temp.debe_fallar(format('select pg_temp.vender(null, %L)', jsonb_set(v_items, '{0,quantity}', '2')), '%cambió%');
    perform pg_temp.debe_fallar(format('select pg_temp.vender(null, %L)', jsonb_set(v_items, '{0,product_id}', to_jsonb(pg_temp.u('e172')))), '%cambió%');
    perform pg_temp.debe_fallar(format('select pg_temp.vender(null, %L)', v_items || v_items), '%cambió%');
    perform pg_temp.debe_fallar(format('select pg_temp.vender(null, %L, null, ''{"total": 100}'')', v_items), 'El total de la venta es menor que la suma de sus líneas.%');
    perform pg_temp.debe_fallar(format('select pg_temp.vender(null, %L, null, ''{"total": "NaN"}'')', v_items), 'El total de la venta es menor que la suma de sus líneas.%');
    perform pg_temp.igual(pg_temp.va(v), '[1800, 0, 1800]'::jsonb, 'nada de eso cobró');

    -- En la misma factura caben otras cosas.
    v_venta := pg_temp.vender(null, v_items || pg_temp.toalla());
    perform pg_temp.igual((select jsonb_build_array(hotel_stay_id, total, itbis_amount) from sales where id = v_venta), '[null, 1825, 274.58]'::jsonb, 'la venta');
    perform pg_temp.igual((select jsonb_build_array(product_name, quantity, custom_price, itbis) from sale_items where sale_id = v_venta and hotel_charge_id = pg_temp.su_cargo(v)),
                          '["Reserva R-1 · depósito, Sencilla", 1, 1800, true]'::jsonb, 'su línea');
    perform pg_temp.igual(hotel_deposito(v), jsonb_build_object('amount', 1800, 'billed', 1800, 'credit', 0, 'due', 0,
                            'sale', (select jsonb_build_object('id', id, 'ncf', ncf, 'fecha', created_at, 'propina', null) from sales where id = v_venta)), 'cobrado');
    perform pg_temp.igual(pg_temp.apuntado(v), false, 'el cobro se cerró');
    perform pg_temp.debe_fallar(format('select hotel_preparar_deposito(%L)', v), 'Esta reserva no tiene depósito por cobrar.');
    perform pg_temp.debe_fallar(format('select pg_temp.vender(null, %L)', v_items), '%cambió%');
    perform pg_temp.debe_fallar(format('select hotel_fijar_deposito(%L, 1000)', v), 'El depósito ya se cobró. Para cambiarlo, anula su venta.');
    perform pg_temp.debe_fallar(format('select hotel_fijar_deposito(%L, null)', v), 'El depósito ya se cobró. Para cambiarlo, anula su venta.');
    perform pg_temp.debe_fallar(format('select hotel_vincular_venta(%L)', v_venta), 'Solo se usa al grabar una venta.');
    perform pg_temp.igual((select count(*)::int from sale_items where hotel_charge_id = pg_temp.su_cargo(v)), 1, 'cobrado una vez');

    -- El monto cambia con el carrito abierto: ese ya no entra, y el nuevo sí.
    v_otra := pg_temp.finde('{"day": "2083-02-26"}');
    v_items := pg_temp.carrito(v_otra);
    perform hotel_fijar_deposito(v_otra, 1000);
    perform pg_temp.igual(pg_temp.apuntado(v_otra), false, 'se suelta el cobro');
    perform pg_temp.debe_fallar(format('select pg_temp.vender(null, %L)', v_items), '%cambió%');
    v_items := pg_temp.carrito(v_otra);
    perform hotel_editar_reserva(v_otra, '{"deposit": 900}');
    perform pg_temp.debe_fallar(format('select pg_temp.vender(null, %L)', v_items), '%cambió%');
    perform pg_temp.igual(pg_temp.va(v_otra), '[900, 0, 900]'::jsonb, 'por cobrar, el de ahora');
    v_items := pg_temp.carrito(v_otra);
    -- Lo que no toca el depósito no molesta a quien ya está cobrando.
    perform hotel_editar_reserva(v_otra, '{"guest_phone": "809-555-0303"}');
    perform hotel_editar_reserva(v_otra, '{"deposit": 900}');
    perform hotel_fijar_deposito(v_otra, 900);
    perform pg_temp.vender(null, v_items);
    perform pg_temp.igual(pg_temp.va(v_otra), '[900, 900, 0]'::jsonb, 'y se cobra');
    reset role;
    perform set_config('request.jwt.claims', '', true);
    perform pg_temp.sin_deposito();
    insert into hot_resultado values ('D2 cobrar el depósito', null);
  exception when others then
    insert into hot_resultado values ('D2 cobrar el depósito', sqlerrm);
  end;
end $$;

-- D3. Con el depósito de la primera noche pagado, en la cuenta falta solo la segunda, a 2,500. Entre
--     las dos ventas, 4,300 antes de impuestos. El depósito sale en la cuenta como un renglón que vale
--     cero y ya está cobrado; entrar no toca su venta. Quien llega un día tarde tenía 1,800 pagados y
--     debe el resto de la segunda noche.
do $$
declare
  v       uuid;
  v_stay  uuid;
  v_dep   uuid;
  v_resto uuid;
  v_antes jsonb;
begin
  begin
    perform pg_temp.empezar('first_night');
    set local role authenticated;
    v := pg_temp.finde();
    v_dep := pg_temp.cobrar_deposito(v);
    select jsonb_build_array(to_jsonb(s), (select jsonb_agg(to_jsonb(i)) from sale_items i where i.sale_id = s.id)) into v_antes from sales s where id = v_dep;
    perform pg_temp.a_hoy(v);
    v_stay := pg_temp.entrada(v);
    perform pg_temp.igual((select jsonb_build_array(to_jsonb(s), (select jsonb_agg(to_jsonb(i)) from sale_items i where i.sale_id = s.id)) from sales s where id = v_dep),
                          v_antes, 'la venta del depósito, igual');
    perform pg_temp.igual((select stay_id from hotel_charges where id = pg_temp.su_cargo(v)), v_stay, 'el depósito está en la cuenta');
    perform pg_temp.igual(pg_temp.debe(v_stay), '[2500, 0]'::jsonb, 'falta la segunda noche');
    perform pg_temp.igual((select jsonb_agg(jsonb_build_array(l->'quantity', l->'unitPrice', l->'kind')) from jsonb_array_elements(hotel_cuenta(v_stay)->'pending') l),
                          '[[1, 2500, "lodging"]]'::jsonb, 'una noche a 2,500');
    perform pg_temp.igual((select c - 'id' from jsonb_array_elements(hotel_cuenta(v_stay)->'charges') c where c->>'kind' = 'deposit'),
                          '{"kind": "deposit", "name": "Depósito de la reserva R-1", "quantity": 1, "unitPrice": 1800, "value": 0, "billed": 1800, "status": "active"}'::jsonb,
                          'su renglón');
    perform pg_temp.igual(pg_temp.en_mapa(v_stay), '[2500, false]'::jsonb, 'en el mapa');
    perform pg_temp.igual(pg_temp.corre(v_stay), 4300::numeric, 'la cuenta vale las dos noches, sin el depósito');
    perform pg_temp.igual(pg_temp.va(v), '[1800, 1800, 0]'::jsonb, 'desde la reserva');
    -- Lo que mueve la cuenta anota lo que vale de verdad.
    perform hotel_agregar_producto(v_stay, pg_temp.u('e172'), 1);
    perform pg_temp.como(pg_temp.u('e1f3'));
    perform hotel_quitar_cargo(pg_temp.cargo(v_stay, 'product'), 'No la usó');
    perform pg_temp.debe_fallar(format('select hotel_quitar_cargo(%L, ''x'')', pg_temp.su_cargo(v)), 'Aquí solo se quitan productos.%');
    perform pg_temp.debe_fallar(format('select hotel_anular_estadia(%L, ''x'')', v_stay), 'Esta estadía tiene ventas. Anúlalas o devuélvelas primero.');
    perform pg_temp.como(pg_temp.u('e1f2'));
    perform pg_temp.igual((select jsonb_build_array(amount_before, amount_after) from hotel_log where stay_id = v_stay), '[4325, 4300]'::jsonb, 'en la bitácora');

    perform pg_temp.debe_fallar(format('select hotel_dar_salida(%L)', v_stay), 'Falta por cobrar en la habitación 101.');
    v_resto := pg_temp.cobrar(v_stay);
    perform hotel_dar_salida(v_stay);
    perform pg_temp.igual((select sum(quantity * custom_price) from sale_items where sale_id in (v_dep, v_resto)), 4300::numeric, 'entre las dos ventas');
    perform pg_temp.igual((select count(*)::int from hotel_saldos(pg_temp.u('e1b1')) where stay_id = v_stay), 0, 'nada por cobrar');

    v := pg_temp.finde('{"room_id": "00000000-0000-0000-0000-00000000e142"}');
    perform pg_temp.cobrar_deposito(v);
    perform pg_temp.a_hoy(v, 1);
    v_stay := pg_temp.entrada(v);
    perform pg_temp.igual(pg_temp.debe(v_stay), '[700, 0]'::jsonb, 'llegó un día tarde');
    perform pg_temp.cobrar(v_stay);
    perform pg_temp.igual(pg_temp.debe(v_stay), '[0, 0]'::jsonb, 'pagó el resto');
    reset role;
    perform set_config('request.jwt.claims', '', true);
    perform pg_temp.sin_deposito();
    insert into hot_resultado values ('D3 entrada y salida con depósito', null);
  exception when others then
    insert into hot_resultado values ('D3 entrada y salida con depósito', sqlerrm);
  end;
end $$;

-- D4. Se va el sábado: pagó 2,150 de depósito (el 50 %) y le quitan, con permiso, la noche de 2,500.
--     Queda «Pagado de más» 350 y puede salir. La bitácora baja de 4,300 a 1,800.
do $$
declare
  v      uuid;
  v_stay uuid;
begin
  begin
    perform pg_temp.empezar('percent', 50);
    set local role authenticated;
    v := pg_temp.finde();
    perform pg_temp.cobrar_deposito(v);
    perform pg_temp.a_hoy(v);
    v_stay := pg_temp.entrada(v);
    perform pg_temp.igual(pg_temp.debe(v_stay), '[2150, 0]'::jsonb, 'falta la mitad');
    perform pg_temp.debe_fallar(format('select hotel_quitar_noches(%L, 1, ''Se va antes'')', v_stay), 'Bajar la cuenta pide el permiso de anular y perdonar.');
    perform pg_temp.como(pg_temp.u('e1f3'));
    perform hotel_quitar_noches(v_stay, 1, 'Se va antes');
    perform pg_temp.igual(pg_temp.debe(v_stay), '[0, 350]'::jsonb, 'pagado de más');
    perform pg_temp.igual((select jsonb_build_array(amount_before, amount_after, is_reduction) from hotel_log where stay_id = v_stay), '[4300, 1800, true]'::jsonb, 'en la bitácora');
    perform hotel_dar_salida(v_stay);
    perform pg_temp.igual((select status from hotel_stays where id = v_stay), 'checked_out', 'salió');
    reset role;
    perform set_config('request.jwt.claims', '', true);
    perform pg_temp.sin_deposito();
    insert into hot_resultado values ('D4 sale antes', null);
  exception when others then
    insert into hot_resultado values ('D4 sale antes', sqlerrm);
  end;
end $$;

-- D5. Cancelar o «No llegó». El depósito cobrado se queda en su venta; el que nadie pagó se quita. Un
--     carrito que quedó abierto con él ya no entra.
do $$
declare
  v         uuid;
  v_cobrada uuid;
  v_venta   uuid;
  v_items   jsonb;
  v_como    text;
  v_texto   text;
  v_dia     date := '2083-02-19';
begin
  begin
    perform pg_temp.empezar('first_night');
    set local role authenticated;
    foreach v_como in array array['select hotel_cancelar_reserva(%L, ''No viene'')', 'select hotel_no_llego(%L, null)'] loop
      v_texto := case when v_como like '%cancelar%' then 'Esta reserva está cancelada.' else 'Esta reserva se marcó «No llegó».' end;
      v_cobrada := pg_temp.finde(jsonb_build_object('day', v_dia));
      v_venta := pg_temp.cobrar_deposito(v_cobrada);
      v := pg_temp.finde(jsonb_build_object('day', v_dia, 'room_id', pg_temp.u('e142')));
      v_items := pg_temp.carrito(v);
      perform pg_temp.igual(pg_temp.apuntado(v), true, 'el carrito está abierto');
      -- «No llegó» se marca desde la hora de llegada.
      perform pg_temp.a_hoy(v_cobrada, 1);
      perform pg_temp.a_hoy(v, 1);
      execute format(v_como, v_cobrada);
      execute format(v_como, v);

      perform pg_temp.igual((select cancelled_at is null from sales where id = v_venta), true, 'la venta sigue viva');
      perform pg_temp.igual(pg_temp.va(v_cobrada), '[1800, 1800, 0]'::jsonb, 'el cobrado se queda');
      perform pg_temp.igual(pg_temp.sus_cargos(v_cobrada)->0->>0, 'active', 'en su cargo');
      perform pg_temp.igual((select jsonb_agg(c->0) from jsonb_array_elements(pg_temp.sus_cargos(v)) c), '["void"]'::jsonb, 'el que no se pagó, quitado');
      perform pg_temp.igual(pg_temp.va(v), '[1800, 0, 0]'::jsonb, 'ya no se cobra');
      perform pg_temp.igual(pg_temp.apuntado(v), false, 'ni queda apuntado');
      perform pg_temp.debe_fallar(format('select pg_temp.vender(null, %L)', v_items), 'Esta reserva ya no está confirmada. Vacía el carrito; si el huésped ya entró, cobra desde su habitación.');
      perform pg_temp.debe_fallar(format('select hotel_preparar_deposito(%L)', v), v_texto);
      perform pg_temp.debe_fallar(format('select hotel_fijar_deposito(%L, 500)', v), v_texto);
      -- Anulada después su venta, no hay a quién cobrarle.
      perform pg_temp.anular(v_venta);
      perform pg_temp.como(pg_temp.u('e1f2'));
      perform pg_temp.igual(hotel_deposito(v_cobrada), '{"amount": 1800, "billed": 0, "credit": 0, "due": 0, "sale": null}'::jsonb, 'anulada su venta');
      v_dia := v_dia + 7;
    end loop;
    reset role;
    perform set_config('request.jwt.claims', '', true);
    perform pg_temp.sin_deposito();
    insert into hot_resultado values ('D5 cancelar y no llegó', null);
  exception when others then
    insert into hot_resultado values ('D5 cancelar y no llegó', sqlerrm);
  end;
end $$;

-- D6. Se anula la venta del depósito. Con la reserva confirmada, vuelve a estar por cobrar y se puede
--     cambiar. Con el huésped en casa, la habitación se debe completa. Y si ya salió, la estadía vuelve
--     a «Salidas por cobrar», aunque esa venta no diga de qué estadía es.
do $$
declare
  v       uuid;
  v_stay  uuid;
  v_venta uuid;
begin
  begin
    perform pg_temp.empezar('first_night');
    set local role authenticated;
    v := pg_temp.finde();
    v_venta := pg_temp.cobrar_deposito(v);
    perform pg_temp.anular(v_venta);
    perform pg_temp.como(pg_temp.u('e1f2'));
    perform pg_temp.igual(hotel_deposito(v), '{"amount": 1800, "billed": 0, "credit": 0, "due": 1800, "sale": null}'::jsonb, 'otra vez por cobrar');
    perform hotel_fijar_deposito(v, 1000);
    v_venta := pg_temp.cobrar_deposito(v);
    perform pg_temp.igual(pg_temp.va(v), '[1000, 1000, 0]'::jsonb, 'cobrado de nuevo');
    perform pg_temp.igual(hotel_deposito(v)->'sale'->>'id', v_venta::text, 'en la venta viva');

    perform pg_temp.a_hoy(v);
    v_stay := pg_temp.entrada(v);
    perform pg_temp.igual(pg_temp.debe(v_stay), '[3300, 0]'::jsonb, 'en casa, falta lo demás');
    perform pg_temp.anular(v_venta);
    perform pg_temp.como(pg_temp.u('e1f2'));
    perform pg_temp.igual(pg_temp.debe(v_stay), '[4300, 0]'::jsonb, 'la habitación se debe completa');
    perform pg_temp.igual(pg_temp.en_mapa(v_stay), '[4300, false]'::jsonb, 'en el mapa');
    perform pg_temp.cobrar(v_stay);
    perform hotel_dar_salida(v_stay);
    perform pg_temp.igual((select count(*)::int from hotel_saldos(pg_temp.u('e1b1')) where stay_id = v_stay), 0, 'pagada, no sale por cobrar');

    -- Ya salió. Ninguna de sus propias ventas se anuló: solo la del depósito.
    v := pg_temp.finde('{"room_id": "00000000-0000-0000-0000-00000000e142"}');
    v_venta := pg_temp.cobrar_deposito(v);
    perform pg_temp.a_hoy(v);
    v_stay := pg_temp.entrada(v);
    perform pg_temp.cobrar(v_stay);
    perform hotel_dar_salida(v_stay);
    perform pg_temp.anular(v_venta);
    perform pg_temp.como(pg_temp.u('e1f2'));
    perform pg_temp.igual((select jsonb_build_array(room_name, status, pending, overpaid) from hotel_saldos(pg_temp.u('e1b1')) where stay_id = v_stay),
                          '["102", "checked_out", 1800, 0]'::jsonb, 'sale por cobrar');
    perform pg_temp.cobrar(v_stay);
    perform pg_temp.igual((select count(*)::int from hotel_saldos(pg_temp.u('e1b1')) where stay_id = v_stay), 0, 'y se cobra');
    reset role;
    perform set_config('request.jwt.claims', '', true);
    perform pg_temp.sin_deposito();
    insert into hot_resultado values ('D6 anular la venta del depósito', null);
  exception when others then
    insert into hot_resultado values ('D6 anular la venta del depósito', sqlerrm);
  end;
end $$;

-- D7. Cada cosa en su venta: el depósito no entra en la de una estadía, ni el de dos reservas en una,
--     ni en otra sucursal. Lo de una estadía sigue sin entrar suelto. Una venta sin Hotel sale igual
--     que antes (C12), y las que graban ventas y existencias, con su huella.
do $$
declare
  v       uuid;
  v_otra  uuid;
  v_stay  uuid;
  v_dep   jsonb;
  v_dep2  jsonb;
  v_items jsonb;
  v_venta uuid;
begin
  begin
    perform pg_temp.empezar('first_night');
    set local role authenticated;
    v := pg_temp.finde();
    v_otra := pg_temp.finde('{"room_id": "00000000-0000-0000-0000-00000000e142"}');
    v_dep := pg_temp.carrito(v);
    v_dep2 := pg_temp.carrito(v_otra);
    v_stay := pg_temp.entrar('e143', 'e161', 1);
    v_items := pg_temp.lineas(hotel_preparar_cobro(v_stay, null));
    perform pg_temp.debe_fallar(format('select pg_temp.vender(%L, %L)', v_stay, v_items || v_dep), 'La cuenta de la habitación cambió. Vuelve a abrir el cobro desde Hotel.');
    perform pg_temp.debe_fallar(format('select pg_temp.vender(%L, %L)', v_stay, v_dep), 'La cuenta de la habitación cambió. Vuelve a abrir el cobro desde Hotel.');
    perform pg_temp.debe_fallar(format('select pg_temp.vender(null, %L)', v_items || v_dep), 'Una línea de Hotel necesita su estadía.');
    perform pg_temp.debe_fallar(format('select pg_temp.vender(null, %L)', v_items), 'Una línea de Hotel necesita su estadía.');
    perform pg_temp.debe_fallar(format('select pg_temp.vender(null, %L)', v_dep || v_dep2), 'Una línea de Hotel necesita su estadía.');
    perform pg_temp.debe_fallar(format('select pg_temp.vender(null, %L)', v_dep #- '{0,hotel_charge_id}'), '%desde su estadía%');
    perform pg_temp.como(pg_temp.u('e1f1'));
    perform pg_temp.debe_fallar(format('select pg_temp.vender(null, %L, pg_temp.u(''e1b2''))', v_dep), '%otra sucursal%');
    perform pg_temp.como(pg_temp.u('e1f2'));
    perform pg_temp.igual(jsonb_build_array(pg_temp.va(v), pg_temp.va(v_otra), pg_temp.debe(v_stay)), '[[1800, 0, 1800], [1800, 0, 1800], [1800, 0]]'::jsonb, 'nada se cobró');

    v_venta := pg_temp.vender(null, pg_temp.toalla());
    perform pg_temp.igual((select jsonb_build_array(s.hotel_stay_id, s.total, i.hotel_charge_id, i.product_name) from sales s join sale_items i on i.sale_id = s.id where s.id = v_venta),
                          '[null, 25, null, "Toalla"]'::jsonb, 'una venta normal');
    perform pg_temp.igual(jsonb_build_array(pg_temp.apuntado(v), pg_temp.apuntado(v_otra)), '[true, true]'::jsonb, 'no toca lo que se está cobrando');
    perform pg_temp.vender(null, v_dep);
    perform pg_temp.igual(jsonb_build_array(pg_temp.va(v), pg_temp.va(v_otra)), '[[1800, 1800, 0], [1800, 0, 1800]]'::jsonb, 'cobra el suyo');
    reset role;
    perform set_config('request.jwt.claims', '', true);
    perform pg_temp.igual(
      (select jsonb_object_agg(f, md5(pg_get_functiondef(f::regprocedure)))
         from unnest(array['public.create_sale_with_items(jsonb, jsonb)', 'public.decrement_product_stock_for_sale_item()',
                           'public._hotel_correr(uuid)']) f),
      '{"public.create_sale_with_items(jsonb, jsonb)": "4a27bd67220956f6d51e4447e464c26c",
        "public.decrement_product_stock_for_sale_item()": "df891ff4e45f5f51038fceb3af8ef74b",
        "public._hotel_correr(uuid)": "2250f9bcd2f2c5119293b17487132d45"}'::jsonb, 'huellas');
    perform pg_temp.sin_deposito();
    insert into hot_resultado values ('D7 cada cosa en su venta', null);
  exception when others then
    insert into hot_resultado values ('D7 cada cosa en su venta', sqlerrm);
  end;
end $$;

-- D8. Editar la reserva. Sin decir nada del depósito, queda como estaba, aunque la sucursal pida otra
--     cosa. Si la habitación baja a menos que lo pedido, hay que bajarlo. Con otra tarifa, el cargo
--     toma su artículo y su nombre. Uno ya cobrado no cambia, diga lo que diga el diálogo.
do $$
declare
  v       uuid;
  v_sin   uuid;
  v_antes jsonb;
begin
  begin
    perform pg_temp.empezar('percent', 50);
    set local role authenticated;
    v := pg_temp.finde();
    v_sin := pg_temp.finde('{"day": "2083-02-26", "deposit": null}');
    perform pg_temp.pide('first_night');
    v_antes := pg_temp.sus_cargos(v);
    perform hotel_editar_reserva(v, '{"guest_phone": "809-555-0202"}');
    perform hotel_editar_reserva(v, jsonb_build_object('room_id', pg_temp.u('e142')));
    perform pg_temp.igual(pg_temp.sus_cargos(v), v_antes, 'el mismo');
    perform hotel_editar_reserva(v, '{"nights": 3}');
    perform pg_temp.igual((select jsonb_build_array(deposit_amount, night_prices) from hotel_reservations where id = v), '[2150, [1800, 2500, 1800]]'::jsonb, 'más noches, el mismo');
    perform hotel_editar_reserva(v_sin, '{"nights": 3}');
    perform pg_temp.igual(pg_temp.va(v_sin), '[null, 0, 0]'::jsonb, 'la que no tenía sigue sin él');

    -- Una sola noche vale 1,800: menos que los 2,150 pedidos.
    perform pg_temp.debe_fallar(format('select hotel_editar_reserva(%L, ''{"nights": 1}'')', v), 'El depósito no puede pasar de lo que vale la habitación (RD$1,800.00).');
    perform pg_temp.igual((select nights from hotel_reservations where id = v), 3, 'no se guardó a medias');
    perform pg_temp.igual((select deposit_amount from hotel_editar_reserva(v, '{"nights": 1, "deposit": 1500}')), 1500::numeric, 'bajándolo, sí');
    perform hotel_editar_reserva(v, '{"deposit": null}');
    perform pg_temp.igual(pg_temp.va(v), '[null, 0, 0]'::jsonb, 'se quita');
    perform hotel_editar_reserva(v, '{"deposit": 700}');
    perform pg_temp.igual(pg_temp.va(v), '[700, 0, 700]'::jsonb, 'y se pone');

    -- Otra tarifa: la «Noche» de la cabaña, 2,500.
    perform hotel_editar_reserva(v, jsonb_build_object('room_id', pg_temp.u('e145'), 'rate_id', pg_temp.u('e165')));
    perform pg_temp.igual((select jsonb_agg(c) from jsonb_array_elements(pg_temp.sus_cargos(v)) c where c->>0 = 'active'),
                          jsonb_build_array(jsonb_build_array('active', 'Reserva R-1 · depósito, Cabaña', (select product_id from hotel_rates where id = pg_temp.u('e165')), 700, null)),
                          'el artículo y el nombre de la tarifa nueva');
    perform pg_temp.igual((select rate_id from hotel_charges where id = pg_temp.su_cargo(v)), pg_temp.u('e165'), 'y su tarifa');

    -- Cobrado: ni otro monto, ni quitarlo, ni una habitación que vale menos lo cambian.
    perform pg_temp.cobrar_deposito(v);
    v_antes := pg_temp.sus_cargos(v);
    perform hotel_editar_reserva(v, '{"deposit": 2000}');
    perform hotel_editar_reserva(v, '{"deposit": null}');
    perform hotel_editar_reserva(v, '{"deposit": -1}');
    perform hotel_editar_reserva(v, jsonb_build_object('room_id', pg_temp.u('e142'), 'rate_id', pg_temp.u('e162'), 'time', '15:00', 'deposit', 100));
    perform pg_temp.igual(pg_temp.sus_cargos(v), v_antes, 'cobrado, el mismo cargo');
    perform pg_temp.igual(pg_temp.va(v), '[700, 700, 0]'::jsonb, 'y el mismo monto');
    reset role;
    perform set_config('request.jwt.claims', '', true);
    perform pg_temp.sin_deposito();
    insert into hot_resultado values ('D8 editar con depósito', null);
  exception when others then
    insert into hot_resultado values ('D8 editar con depósito', sqlerrm);
  end;
end $$;

-- D9. Entrar sin haberlo cobrado: el depósito se quita y la cuenta es la de siempre; el carrito que
--     quedó abierto no entra. Devuelta una parte, esa parte vuelve a estar por cobrar en la reserva; en
--     la estadía lo devuelto no se cobra otra vez, como con cualquier noche. Devuelto entero es como no
--     cobrado.
do $$
declare
  v       uuid;
  v_stay  uuid;
  v_venta uuid;
  v_items jsonb;
begin
  begin
    perform pg_temp.empezar('first_night');
    set local role authenticated;
    v := pg_temp.finde();
    v_items := pg_temp.carrito(v);
    perform pg_temp.a_hoy(v);
    v_stay := pg_temp.entrada(v);
    perform pg_temp.igual(pg_temp.debe(v_stay), '[4300, 0]'::jsonb, 'sin pagar, se debe todo');
    perform pg_temp.igual((select jsonb_agg(c->'kind') from jsonb_array_elements(hotel_cuenta(v_stay)->'charges') c), '["lodging", "lodging"]'::jsonb, 'y no sale en la cuenta');
    perform pg_temp.igual(jsonb_build_array(pg_temp.sus_cargos(v)->0->0, pg_temp.sus_cargos(v)->0->4), '["void", null]'::jsonb, 'quitado, fuera de la cuenta');
    perform pg_temp.igual(pg_temp.apuntado(v), false, 'nada apuntado');
    perform pg_temp.igual(pg_temp.va(v), '[1800, 0, 0]'::jsonb, 'ya no se cobra por la reserva');
    perform pg_temp.debe_fallar(format('select pg_temp.vender(null, %L)', v_items), 'Esta reserva ya no está confirmada. Vacía el carrito; si el huésped ya entró, cobra desde su habitación.');

    -- La mitad devuelta, todavía en la reserva.
    v := pg_temp.finde('{"room_id": "00000000-0000-0000-0000-00000000e142"}');
    v_venta := pg_temp.cobrar_deposito(v);
    reset role;
    update sales set created_at = created_at - interval '1 hour' where id = v_venta; -- la otra es de después
    set local role authenticated;
    perform pg_temp.devolver(v_venta, pg_temp.su_cargo(v), 0.5);
    perform pg_temp.como(pg_temp.u('e1f2'));
    perform pg_temp.igual(pg_temp.va(v), '[1800, 900, 900]'::jsonb, 'media devuelta, media por cobrar');
    perform pg_temp.igual((select returned_value from hotel_charges where id = pg_temp.su_cargo(v)), 0::numeric, 'no ajusta nada');
    perform pg_temp.debe_fallar(format('select hotel_fijar_deposito(%L, 1000)', v), 'El depósito ya se cobró. Para cambiarlo, anula su venta.');
    perform pg_temp.igual((select jsonb_build_array(l->'name', l->'quantity', l->'unitPrice') from jsonb_array_elements(hotel_preparar_deposito(v)) l),
                          '["Reserva R-2 · depósito, Sencilla, resto", 1, 900]'::jsonb, 'se cobra lo que falta');
    perform pg_temp.vender(null, pg_temp.lineas((select charging from hotel_reservations where id = v)));
    perform pg_temp.igual(pg_temp.va(v), '[1800, 1800, 0]'::jsonb, 'completo');
    perform pg_temp.igual(hotel_deposito(v)->'sale'->>'id', v_venta::text, 'la primera venta');
    perform pg_temp.devolver(v_venta, pg_temp.su_cargo(v), 0.5);
    perform pg_temp.como(pg_temp.u('e1f2'));
    perform pg_temp.igual(pg_temp.va(v), '[1800, 900, 900]'::jsonb, 'queda la segunda');
    perform pg_temp.a_hoy(v);
    v_stay := pg_temp.entrada(v);
    perform pg_temp.igual(pg_temp.debe(v_stay), '[3400, 0]'::jsonb, 'con 900 pagados');

    -- En la estadía.
    v := pg_temp.finde('{"room_id": "00000000-0000-0000-0000-00000000e143"}');
    v_venta := pg_temp.cobrar_deposito(v);
    perform pg_temp.a_hoy(v);
    v_stay := pg_temp.entrada(v);
    perform pg_temp.igual(pg_temp.debe(v_stay), '[2500, 0]'::jsonb, 'falta la segunda noche');
    perform pg_temp.devolver(v_venta, pg_temp.su_cargo(v), 0.5);
    perform pg_temp.como(pg_temp.u('e1f2'));
    perform pg_temp.igual(pg_temp.debe(v_stay), '[2500, 0]'::jsonb, 'lo devuelto no se cobra otra vez');
    perform pg_temp.igual(pg_temp.corre(v_stay), 3400::numeric, 'la cuenta vale 900 menos');

    -- Devuelto entero antes de llegar: no cobrado.
    v := pg_temp.finde('{"day": "2083-02-26", "room_id": "00000000-0000-0000-0000-00000000e145", "rate_id": "00000000-0000-0000-0000-00000000e165"}');
    v_venta := pg_temp.cobrar_deposito(v);
    perform pg_temp.devolver(v_venta, pg_temp.su_cargo(v), 1);
    perform pg_temp.como(pg_temp.u('e1f2'));
    perform pg_temp.igual(hotel_deposito(v), '{"amount": 2500, "billed": 0, "credit": 0, "due": 2500, "sale": null}'::jsonb, 'devuelto, otra vez por cobrar');
    perform pg_temp.a_hoy(v);
    v_stay := pg_temp.entrada(v);
    perform pg_temp.igual(pg_temp.debe(v_stay), '[5000, 0]'::jsonb, 'se debe todo');
    perform pg_temp.igual(pg_temp.sus_cargos(v)->0->>0, 'void', 'y se quita');
    reset role;
    perform set_config('request.jwt.claims', '', true);
    perform pg_temp.sin_deposito();
    insert into hot_resultado values ('D9 sin cobrar y devuelto', null);
  exception when others then
    insert into hot_resultado values ('D9 sin cobrar y devuelto', sqlerrm);
  end;
end $$;

-- D10. Quién puede. El depósito lo ve y lo cobra recepción de su sucursal; su cargo, sin estadía, se ve
--      igual que los demás. Limpieza, la otra sucursal y la otra empresa, nada. Con el módulo apagado o
--      la empresa suspendida no se cambia. `anon` no recibe nada, y las internas nadie las llama.
do $$
declare
  v        uuid;
  v_cargo  uuid;
  v_user   uuid;
  v_f      text;
  v_antes  companies.status%type;
begin
  begin
    perform pg_temp.empezar('first_night');
    set local role authenticated;
    v := pg_temp.finde();
    v_cargo := pg_temp.su_cargo(v);
    foreach v_user in array array[pg_temp.u('e1f1'), pg_temp.u('e1f2'), pg_temp.u('e1f3')] loop
      perform pg_temp.como(v_user);
      perform pg_temp.igual((select count(*)::int from hotel_charges where id = v_cargo and stay_id is null), 1, 've el cargo ' || v_user);
      perform pg_temp.igual(pg_temp.va(v), '[1800, 0, 1800]'::jsonb, 've el depósito ' || v_user);
    end loop;
    foreach v_user in array array[pg_temp.u('e1f4'), pg_temp.u('e1f5'), pg_temp.u('e1f6'), pg_temp.u('e2f1')] loop
      perform pg_temp.como(v_user);
      perform pg_temp.igual((select count(*)::int from hotel_charges where id = v_cargo), 0, 'no ve el cargo ' || v_user);
      perform pg_temp.debe_fallar(format('select hotel_deposito(%L)', v), 'Reserva no encontrada.');
    end loop;
    perform pg_temp.como(pg_temp.u('e1f4'));
    perform pg_temp.debe_fallar(format('select hotel_fijar_deposito(%L, 1)', v), 'Tu rol no permite cambiar reservas.');
    perform pg_temp.debe_fallar(format('select hotel_preparar_deposito(%L)', v), 'Tu rol no permite cambiar reservas.');
    foreach v_user in array array[pg_temp.u('e1f5'), pg_temp.u('e2f1')] loop
      perform pg_temp.como(v_user);
      perform pg_temp.debe_fallar(format('select hotel_fijar_deposito(%L, 1)', v), 'Reserva no encontrada.');
      perform pg_temp.debe_fallar(format('select hotel_preparar_deposito(%L)', v), 'Reserva no encontrada.');
    end loop;
    perform pg_temp.como(pg_temp.u('e1f2'));
    perform pg_temp.debe_fallar('select hotel_deposito(null)', 'Reserva no encontrada.');
    perform pg_temp.debe_fallar(format('select hotel_quitar_cargo(%L, ''x'')', v_cargo), 'Estadía no encontrada.');
    reset role;

    -- El cargo es de una reserva o de una estadía, y uno solo por reserva.
    perform set_config('request.jwt.claims', '', true);
    perform pg_temp.debe_fallar(format('update hotel_charges set reservation_id = null where id = %L', v_cargo), '%hotel_charges_deposit%');
    perform pg_temp.debe_fallar(format('update hotel_charges set kind = ''lodging'' where id = %L', v_cargo), '%hotel_charges_%');
    perform pg_temp.debe_fallar(format('insert into hotel_charges (company_id, branch_id, kind, reservation_id, rate_id, product_id, name, quantity, unit_price)
      select company_id, branch_id, kind, reservation_id, rate_id, product_id, name, 1, 1 from hotel_charges where id = %L', v_cargo), '%hotel_charges_deposit_uq%');

    foreach v_f in array array['hotel_deposito(uuid)', 'hotel_fijar_deposito(uuid,numeric)', 'hotel_preparar_deposito(uuid)'] loop
      perform pg_temp.igual(jsonb_build_array(has_function_privilege('anon', v_f, 'execute'), has_function_privilege('authenticated', v_f, 'execute'),
                                              has_function_privilege('service_role', v_f, 'execute')), '[false, true, true]'::jsonb, v_f);
    end loop;
    perform pg_temp.igual(
      (select string_agg(p.proname, ', ') from pg_proc p
        where p.pronamespace = 'public'::regnamespace and (p.proname like '\_hotel\_%' or p.proname = 'hotel_devolucion')
          and (has_function_privilege('anon', p.oid, 'execute') or has_function_privilege('authenticated', p.oid, 'execute')
               or has_function_privilege('service_role', p.oid, 'execute'))), null::text, 'las internas');

    update company_modules set enabled = false where company_id = pg_temp.u('e1a0') and module_key = 'hotel';
    set local role authenticated;
    perform pg_temp.como(pg_temp.u('e1f2'));
    perform pg_temp.debe_fallar(format('select hotel_fijar_deposito(%L, 1)', v), 'El módulo de Hotel está apagado.');
    perform pg_temp.debe_fallar(format('select hotel_preparar_deposito(%L)', v), 'El módulo de Hotel está apagado.');
    reset role;
    perform set_config('request.jwt.claims', '', true);
    update company_modules set enabled = true where company_id = pg_temp.u('e1a0') and module_key = 'hotel';

    select status into v_antes from companies where id = pg_temp.u('e1a0');
    update companies set status = 'suspended' where id = pg_temp.u('e1a0');
    set local role authenticated;
    perform pg_temp.como(pg_temp.u('e1f2'));
    perform pg_temp.debe_fallar(format('select hotel_fijar_deposito(%L, 1)', v), '%está suspendida%');
    perform pg_temp.debe_fallar(format('select hotel_preparar_deposito(%L)', v), '%está suspendida%');
    perform pg_temp.igual(pg_temp.va(v), '[1800, 0, 1800]'::jsonb, 'suspendida, se sigue viendo');
    reset role;
    perform set_config('request.jwt.claims', '', true);
    update companies set status = v_antes where id = pg_temp.u('e1a0');
    perform pg_temp.sin_deposito();
    insert into hot_resultado values ('D10 quién puede', null);
  exception when others then
    insert into hot_resultado values ('D10 quién puede', sqlerrm);
  end;
end $$;

-- D11. Con el ITBIS aparte, como en casi todas las sucursales: el depósito de 1,800 se factura en 2,124
--      y la segunda noche, de 2,500, en 2,950. Entre las dos, 5,074. La reserva y la cuenta hablan
--      siempre en el precio de la tarifa.
do $$
declare
  v       uuid;
  v_stay  uuid;
  v_dep   uuid;
  v_resto uuid;
begin
  begin
    perform pg_temp.empezar('first_night');
    set local role authenticated;
    v := pg_temp.finde();
    v_dep := pg_temp.vender_aparte(null, pg_temp.carrito(v));
    perform pg_temp.igual((select jsonb_build_array(subtotal, itbis_amount, total, itbis_included) from sales where id = v_dep), '[1800, 324, 2124, false]'::jsonb, 'el depósito');
    perform pg_temp.igual(pg_temp.va(v), '[1800, 1800, 0]'::jsonb, 'en la reserva, sin el ITBIS');
    perform pg_temp.a_hoy(v);
    v_stay := pg_temp.entrada(v);
    perform pg_temp.igual(pg_temp.debe(v_stay), '[2500, 0]'::jsonb, 'falta la segunda noche');
    v_resto := pg_temp.vender_aparte(v_stay, pg_temp.lineas(hotel_preparar_cobro(v_stay, null)));
    perform pg_temp.igual((select jsonb_build_array(subtotal, itbis_amount, total) from sales where id = v_resto), '[2500, 450, 2950]'::jsonb, 'lo demás');
    perform pg_temp.igual((select sum(total) from sales where id in (v_dep, v_resto)), 5074::numeric, 'entre las dos facturas');
    perform pg_temp.igual(pg_temp.debe(v_stay), '[0, 0]'::jsonb, 'nada por cobrar');
    perform hotel_dar_salida(v_stay);
    reset role;
    perform set_config('request.jwt.claims', '', true);
    perform pg_temp.sin_deposito();
    insert into hot_resultado values ('D11 con el ITBIS aparte', null);
  exception when others then
    insert into hot_resultado values ('D11 con el ITBIS aparte', sqlerrm);
  end;
end $$;

-- D12. Dos noches iguales con la primera pagada: la factura dice el rato entero y cobra una noche, así
--      que la línea termina en «, resto». Lo mismo con las horas extra a medio cubrir. Los productos, no;
--      ni la habitación cuando se cobra entera.
do $$
declare
  v       uuid;
  v_stay  uuid;
  v_venta uuid;
begin
  begin
    perform pg_temp.empezar('first_night');
    set local role authenticated;
    v := pg_temp.finde('{"day": "2083-02-16"}'); -- martes y miércoles: 1,800 cada una
    v_venta := pg_temp.cobrar_deposito(v);
    perform pg_temp.a_hoy(v);
    v_stay := pg_temp.entrada(v);
    perform pg_temp.fechar(v_stay, '2099-02-19 20:00', '2099-02-21 13:00');
    perform hotel_agregar_producto(v_stay, pg_temp.u('e171'), 2);
    perform pg_temp.igual(pg_temp.faltan(v_stay), '[["Agua", 2, 50], ["Habitación 101 · Noche (19 al 21 de feb.), resto", 1, 1800]]'::jsonb, 'una de las dos noches');
    -- Sin el depósito se cobran las dos, y ya no es un resto.
    begin
      perform pg_temp.anular(v_venta);
      perform pg_temp.igual(pg_temp.faltan(v_stay)->1, '["Habitación 101 · Noche (19 al 21 de feb.)", 2, 1800]'::jsonb, 'las dos noches');
      raise exception 'deshacer';
    exception when others then
      perform pg_temp.igual(sqlerrm, 'deshacer', 'sin el depósito');
    end;
    perform pg_temp.como(pg_temp.u('e1f2'));
    v_venta := pg_temp.cobrar(v_stay);
    perform pg_temp.igual((select jsonb_agg(jsonb_build_array(product_name, quantity, coalesce(custom_price, price)) order by product_name) from sale_items where sale_id = v_venta),
                          '[["Agua", 2, 50], ["Habitación 101 · Noche (19 al 21 de feb.), resto", 1, 1800]]'::jsonb, 'en la factura');
    perform pg_temp.igual(pg_temp.debe(v_stay), '[0, 0]'::jsonb, 'pagada');

    -- Seis horas extra (1,200) con 1,000 pagados de más: falta una hora de las seis.
    v := pg_temp.finde('{"room_id": "00000000-0000-0000-0000-00000000e142"}');
    perform pg_temp.cobrar_deposito(v);
    perform pg_temp.a_hoy(v);
    v_stay := pg_temp.entrada(v);
    perform pg_temp.como(pg_temp.u('e1f3'));
    perform hotel_cambiar_tarifa(v_stay, pg_temp.u('e162'), null, 'Se va hoy');
    perform pg_temp.vencer(v_stay, '6 hours');
    perform pg_temp.corre(v_stay);
    perform pg_temp.igual(pg_temp.faltan(v_stay), '[["Habitación 102 · hora extra, resto", 1, 200]]'::jsonb, 'hora extra');

    -- Pagó las dos noches en dos ventas, le devolvieron la segunda y anularon la del depósito: se cobra
    -- la que durmió, y el nombre sigue diciendo las dos.
    perform pg_temp.como(pg_temp.u('e1f2'));
    v := pg_temp.finde('{"room_id": "00000000-0000-0000-0000-00000000e143", "day": "2083-02-16"}');
    v_venta := pg_temp.cobrar_deposito(v);
    perform pg_temp.a_hoy(v);
    v_stay := pg_temp.entrada(v);
    perform pg_temp.fechar(v_stay, '2099-02-19 20:00', '2099-02-21 13:00');
    perform pg_temp.devolver(pg_temp.cobrar(v_stay), pg_temp.cargo(v_stay, 'lodging'), 1);
    perform pg_temp.igual(pg_temp.debe(v_stay), '[0, 0]'::jsonb, 'devuelta la segunda');
    perform pg_temp.anular(v_venta);
    perform pg_temp.igual(pg_temp.faltan(v_stay), '[["Habitación 103 · Noche (19 al 21 de feb.), resto", 1, 1800]]'::jsonb, 'la que durmió');
    reset role;
    perform set_config('request.jwt.claims', '', true);
    perform pg_temp.sin_deposito();
    insert into hot_resultado values ('D12 el nombre de lo que falta', null);
  exception when others then
    insert into hot_resultado values ('D12 el nombre de lo que falta', sqlerrm);
  end;
end $$;

-- D13. Con el depósito (1,800) ya en la cuenta: la encargada la pasa a «4 horas» (800) y quedan 1,000
--      pagados de más. Mudarlo de habitación no toca el depósito, y con una más cara se debe la
--      diferencia completa.
do $$
declare
  v      uuid;
  v_stay uuid;
begin
  begin
    perform pg_temp.empezar('first_night');
    set local role authenticated;
    v := pg_temp.finde();
    perform pg_temp.cobrar_deposito(v);
    perform pg_temp.a_hoy(v);
    v_stay := pg_temp.entrada(v);
    perform pg_temp.debe_fallar(format('select hotel_cambiar_tarifa(%L, pg_temp.u(''e162''), null, ''Se va hoy'')', v_stay), 'Bajar la cuenta pide el permiso de anular y perdonar.');
    perform pg_temp.como(pg_temp.u('e1f3'));
    perform hotel_cambiar_tarifa(v_stay, pg_temp.u('e162'), null, 'Se va hoy');
    perform pg_temp.igual(pg_temp.debe(v_stay), '[0, 1000]'::jsonb, 'pagado de más');
    perform pg_temp.igual((select jsonb_build_array(amount_before, amount_after) from hotel_log where stay_id = v_stay), '[4300, 800]'::jsonb, 'en la bitácora');
    perform pg_temp.igual(pg_temp.va(v), '[1800, 1800, 0]'::jsonb, 'el depósito, igual');
    perform hotel_dar_salida(v_stay);

    perform pg_temp.como(pg_temp.u('e1f2'));
    v := pg_temp.finde('{"room_id": "00000000-0000-0000-0000-00000000e142"}');
    perform pg_temp.cobrar_deposito(v);
    perform pg_temp.a_hoy(v);
    v_stay := pg_temp.entrada(v);
    perform hotel_cambiar_habitacion(v_stay, pg_temp.u('e143'), null, null, null);
    perform pg_temp.igual(pg_temp.debe(v_stay), '[2500, 0]'::jsonb, 'otra habitación, lo mismo');
    perform hotel_cambiar_habitacion(v_stay, pg_temp.u('e145'), pg_temp.u('e165'), 2, null);
    perform pg_temp.igual(pg_temp.debe(v_stay), '[3200, 0]'::jsonb, 'a la cabaña: 5,000 menos el depósito');
    perform pg_temp.igual((select jsonb_build_array(c->'name', c->'value', c->'billed') from jsonb_array_elements(hotel_cuenta(v_stay)->'charges') c where c->>'kind' = 'deposit'),
                          '["Depósito de la reserva R-2", 0, 1800]'::jsonb, 'sigue en la cuenta');
    perform pg_temp.cobrar(v_stay);
    perform hotel_dar_salida(v_stay);
    reset role;
    perform set_config('request.jwt.claims', '', true);
    perform pg_temp.sin_deposito();
    insert into hot_resultado values ('D13 cambiar de tarifa o habitación', null);
  exception when others then
    insert into hot_resultado values ('D13 cambiar de tarifa o habitación', sqlerrm);
  end;
end $$;

-- D14. El depósito vendido a crédito o financiado cuenta como cobrado (no se cobra dos veces y paga la
--      primera noche), pero la reserva dice cuánto de eso no se ha pagado, hasta que el cliente termina
--      de pagar esa factura. Anulada su venta, la habitación se debe completa.
do $$
declare
  v         uuid;
  v_stay    uuid;
  v_venta   uuid;
  v_contado uuid;
begin
  begin
    perform pg_temp.empezar('first_night');
    set local role authenticated;
    v := pg_temp.finde(jsonb_build_object('customer_id', pg_temp.u('e181')));
    v_venta := pg_temp.a_credito(v);
    perform pg_temp.igual(hotel_deposito(v) #- '{sale,fecha}' #- '{sale,ncf}', jsonb_build_object('amount', 1800, 'billed', 1800, 'credit', 1800, 'due', 0,
                          'sale', jsonb_build_object('id', v_venta, 'propina', null)), 'a crédito');
    perform pg_temp.debe_fallar(format('select hotel_fijar_deposito(%L, 1000)', v), 'El depósito ya se cobró. Para cambiarlo, anula su venta.');
    perform pg_temp.debe_fallar(format('select hotel_preparar_deposito(%L)', v), 'Esta reserva no tiene depósito por cobrar.');
    perform pg_temp.a_hoy(v);
    v_stay := pg_temp.entrada(v);
    perform pg_temp.igual(pg_temp.debe(v_stay), '[2500, 0]'::jsonb, 'al entrar cuenta como cobrado');
    perform pg_temp.cobrar(v_stay);
    perform pg_temp.igual(pg_temp.debe(v_stay), '[0, 0]'::jsonb, 'pagó lo demás');
    perform pg_temp.anular(v_venta, null);
    perform pg_temp.como(pg_temp.u('e1f2'));
    perform pg_temp.igual(pg_temp.debe(v_stay), '[1800, 0]'::jsonb, 'anulada, se debe la primera noche');
    perform pg_temp.debe_fallar(format('select hotel_dar_salida(%L)', v_stay), 'Falta por cobrar en la habitación 101.');
    perform pg_temp.igual(hotel_deposito(v), '{"amount": 1800, "billed": 0, "credit": 0, "due": 0, "sale": null}'::jsonb, 'y no queda nada a crédito');
    perform pg_temp.cobrar(v_stay);
    perform hotel_dar_salida(v_stay);

    -- El cliente va pagando su factura: es a crédito hasta el último peso.
    v := pg_temp.finde(jsonb_build_object('customer_id', pg_temp.u('e181'), 'room_id', pg_temp.u('e142')));
    v_venta := pg_temp.a_credito(v);
    perform pg_temp.como(pg_temp.u('e1f1'));
    perform register_sale_payment(v_venta, 800, 'transfer', pg_temp.u('e1b1'));
    perform pg_temp.igual(hotel_deposito(v)->'credit', '1800'::jsonb, 'con un abono');
    perform register_sale_payment(v_venta, 1000, 'transfer', pg_temp.u('e1b1'));
    perform pg_temp.igual(hotel_deposito(v) - 'sale', '{"amount": 1800, "billed": 1800, "credit": 0, "due": 0}'::jsonb, 'terminó de pagar');

    -- Financiado, igual.
    v := pg_temp.finde(jsonb_build_object('customer_id', pg_temp.u('e181'), 'room_id', pg_temp.u('e143')));
    v_venta := pg_temp.a_credito(v, '{"payment_method": "financing", "payment_status": "in_financing", "financing_details": {"interestRate": 0, "installments": 2}}');
    perform pg_temp.igual(hotel_deposito(v)->'credit', '1800'::jsonb, 'financiado');

    -- Pagado, devuelto a medias y la otra mitad a crédito: cada parte a lo suyo, y la venta que se dice
    -- es la pagada.
    perform pg_temp.como(pg_temp.u('e1f2'));
    v := pg_temp.finde(jsonb_build_object('customer_id', pg_temp.u('e181'), 'day', '2083-02-26'));
    v_contado := pg_temp.cobrar_deposito(v);
    perform pg_temp.devolver(v_contado, pg_temp.su_cargo(v), 0.5);
    perform pg_temp.como(pg_temp.u('e1f2'));
    perform pg_temp.a_credito(v);
    perform pg_temp.igual(hotel_deposito(v) #- '{sale,fecha}' #- '{sale,ncf}', jsonb_build_object('amount', 1800, 'billed', 1800, 'credit', 900, 'due', 0,
                          'sale', jsonb_build_object('id', v_contado, 'propina', null)), 'la mitad a crédito');
    reset role;
    perform set_config('request.jwt.claims', '', true);
    perform pg_temp.sin_deposito();
    insert into hot_resultado values ('D14 a crédito', null);
  exception when others then
    insert into hot_resultado values ('D14 a crédito', sqlerrm);
  end;
end $$;

-- D15. Cobró 1,800, la reserva pasó a un día de 1,500 y se anuló esa venta: el depósito vale más que la
--      habitación y así no se cobra. Bajándolo, con «Cambiar depósito» o al editar la reserva, sí.
do $$
declare
  v       uuid;
  v_venta uuid;
  v_error text := 'El depósito no puede pasar de lo que vale la habitación (RD$1,500.00).';
begin
  begin
    perform pg_temp.empezar('first_night');
    set local role authenticated;
    perform pg_temp.como(pg_temp.u('e1f1'));
    perform pg_temp.regla('e161', 1500, null, '2083-03-10', '2083-03-11');
    perform pg_temp.como(pg_temp.u('e1f2'));
    v := pg_temp.finde('{"nights": 1}');
    v_venta := pg_temp.cobrar_deposito(v);
    perform hotel_editar_reserva(v, '{"day": "2083-03-10"}');
    perform pg_temp.igual(pg_temp.va(v), '[1800, 1800, 0]'::jsonb, 'cobrado, no cambia');
    perform pg_temp.anular(v_venta);
    perform pg_temp.como(pg_temp.u('e1f2'));
    perform pg_temp.igual(pg_temp.va(v), '[1800, 0, 1800]'::jsonb, 'anulado, por cobrar');
    perform pg_temp.debe_fallar(format('select hotel_preparar_deposito(%L)', v), v_error);
    perform pg_temp.debe_fallar(format('select hotel_editar_reserva(%L, ''{"guest_phone": "809-555-0404"}'')', v), v_error);
    perform hotel_fijar_deposito(v, 1500);
    v_venta := pg_temp.cobrar_deposito(v);
    perform pg_temp.igual(pg_temp.va(v), '[1500, 1500, 0]'::jsonb, 'bajado, se cobra');

    -- Otra vez, y ahora lo baja al editar.
    perform pg_temp.anular(v_venta);
    perform pg_temp.como(pg_temp.u('e1f2'));
    perform hotel_editar_reserva(v, '{"guest_phone": "809-555-0404", "deposit": 1400}');
    perform pg_temp.cobrar_deposito(v);
    perform pg_temp.igual(pg_temp.va(v), '[1400, 1400, 0]'::jsonb, 'bajado al editar');
    reset role;
    perform set_config('request.jwt.claims', '', true);
    perform pg_temp.sin_deposito();
    insert into hot_resultado values ('D15 el depósito pasa de lo que vale', null);
  exception when others then
    insert into hot_resultado values ('D15 el depósito pasa de lo que vale', sqlerrm);
  end;
end $$;

-- ---------------------------------------------------------------------------
-- El 10 % de ley en la habitación (L*, entrega 3, Task A3, 20261226110000)
-- ---------------------------------------------------------------------------

-- Los montos de una venta con el 10 %, para pisar los de pg_temp.vender.
create function pg_temp.con_propina(p_sub numeric, p_itbis numeric, p_propina numeric, p_incluido boolean default false,
                                    p_total numeric default null) returns jsonb language sql as $$
  select jsonb_build_object('subtotal', p_sub, 'itbis_amount', p_itbis, 'propina_legal', p_propina,
                            'itbis_included', p_incluido, 'total', coalesce(p_total, p_sub + p_itbis + p_propina),
                            'amount_paid', coalesce(p_total, p_sub + p_itbis + p_propina))
$$;

-- [[cargo, propina], …] de las líneas de una venta, de la más cara a la más barata.
create function pg_temp.propinas(p_venta uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
begin
  return (select jsonb_agg(propina order by quantity * coalesce(custom_price, price) desc) from sale_items where sale_id = p_venta);
end $$;

-- L1. «Se suma al precio», con ITBIS aparte: dos noches de 1,800, un producto de 100 y una toalla
--     suelta. El 10 % es solo de la habitación: 360.
do $$
declare
  v       uuid;
  v_venta uuid;
  v_pend  jsonb;
  v_items jsonb;
  v_error text := 'El 10 % de ley de esta cuenta no cuadra. Vuelve a abrir el cobro desde Hotel.';
begin
  begin
    perform pg_temp.vaciar();
    perform set_config('request.jwt.claims', '', true);
    insert into products (id, company_id, branch_id, name, price, stock, tracks_stock, itbis) values
      (pg_temp.u('e179'), pg_temp.u('e1a0'), pg_temp.u('e1b1'), 'Vino', 100, 0, false, true);
    set local role authenticated;
    perform pg_temp.como(pg_temp.u('e1f1'));
    update hotel_settings set tip_mode = 'aparte' where branch_id = pg_temp.u('e1b1');
    perform pg_temp.debe_fallar($q$update hotel_settings set tip_mode = 'otra'
      where branch_id = '00000000-0000-0000-0000-00000000e1b1'$q$, '%hotel_settings_tip_mode_check%');

    perform pg_temp.como(pg_temp.u('e1f2'));
    v := pg_temp.entrar('e141', 'e161', 2);
    perform hotel_agregar_producto(v, pg_temp.u('e179'), 1);
    v_pend := hotel_preparar_cobro(v, null);
    perform pg_temp.igual((select jsonb_agg(jsonb_build_array(l->'kind', l->'propina') order by n)
                             from jsonb_array_elements(v_pend) with ordinality x(l, n)),
                          '[["lodging", "aparte"], ["product", "no"]]'::jsonb, 'lo que lleva cada línea');
    v_items := pg_temp.lineas(v_pend) || pg_temp.toalla();

    perform pg_temp.debe_fallar(format('select pg_temp.vender(%L, %L, null, %L)', v, v_items, pg_temp.con_propina(3725, 666, 370)), v_error);
    perform pg_temp.debe_fallar(format('select pg_temp.vender(%L, %L, null, %L)', v, v_items, pg_temp.con_propina(3725, 666, 0)), v_error);
    perform pg_temp.debe_fallar(format('select pg_temp.vender(%L, %L, null, %L)', v, v_items, pg_temp.con_propina(3725, 600, 360)), v_error);
    perform pg_temp.debe_fallar(format('select pg_temp.vender(%L, %L, null, %L)', v, v_items, pg_temp.con_propina(3725, 666, 360, false, 4800)), v_error);
    -- El total consigo mismo no basta: tiene que ser el de sus líneas. Y ni 2 centavos de más.
    perform pg_temp.debe_fallar(format('select pg_temp.vender(%L, %L, null, %L)', v, v_items, pg_temp.con_propina(2699, 666, 360)), v_error);
    perform pg_temp.debe_fallar(format('select pg_temp.vender(%L, %L, null, %L)', v, v_items, pg_temp.con_propina(3725, 666, 360.02)), v_error);
    -- Con 1 centavo de más en la propina y el total cuadrado sí entra (y se deshace).
    begin
      perform pg_temp.vender(v, v_items, null, pg_temp.con_propina(3725, 666, 360.01));
      raise exception 'deshacer';
    exception when others then
      perform pg_temp.igual(sqlerrm, 'deshacer', 'con un centavo');
    end;
    -- Sin el 10 % en la venta, como la mandaría una pantalla vieja.
    perform pg_temp.debe_fallar(format('select pg_temp.vender(%L, %L)', v, v_items), v_error);

    v_venta := pg_temp.vender(v, v_items, null, pg_temp.con_propina(3725, 666, 360));
    perform pg_temp.igual((select jsonb_build_array(total, itbis_amount, propina_legal) from sales where id = v_venta),
                          '[4751, 666, 360]'::jsonb, 'la venta');
    perform pg_temp.igual(pg_temp.propinas(v_venta), '["aparte", "no", "no"]'::jsonb, 'sus líneas');
    perform pg_temp.igual(pg_temp.debe(v), '[0, 0]'::jsonb, 'cobrada');
    reset role;
    perform set_config('request.jwt.claims', '', true);
    update hotel_settings set tip_mode = 'none' where branch_id = pg_temp.u('e1b1');
    perform pg_temp.vaciar();
    insert into hot_resultado values ('L1 el 10 % se suma al precio', null);
  exception when others then
    insert into hot_resultado values ('L1 el 10 % se suma al precio', sqlerrm);
  end;
end $$;

-- L2. «No se cobra»: entra sin 10 %, las líneas quedan sin ese dato y uno con 10 % se rechaza.
do $$
declare
  v       uuid;
  v_venta uuid;
  v_pend  jsonb;
  v_items jsonb;
begin
  begin
    perform pg_temp.vaciar();
    set local role authenticated;
    perform pg_temp.como(pg_temp.u('e1f2'));
    perform pg_temp.igual((select tip_mode from hotel_settings where branch_id = pg_temp.u('e1b1')), 'none', 'el ajuste con que corre el caso');
    v := pg_temp.entrar('e141', 'e161', 1);
    v_pend := hotel_preparar_cobro(v, null);
    perform pg_temp.igual(v_pend->0->>'propina', 'no', 'la línea no lo lleva');
    v_items := pg_temp.lineas(v_pend);
    perform pg_temp.debe_fallar(format('select pg_temp.vender(%L, %L, null, %L)', v, v_items, pg_temp.con_propina(1800, 0, 50)),
                                'El 10 % de ley de esta cuenta no cuadra. Vuelve a abrir el cobro desde Hotel.');
    v_venta := pg_temp.vender(v, v_items);
    perform pg_temp.igual((select propina_legal from sales where id = v_venta), 0::numeric, 'la venta');
    perform pg_temp.igual(pg_temp.propinas(v_venta), '[null]'::jsonb, 'las líneas quedan en null');
    reset role;
    perform set_config('request.jwt.claims', '', true);
    perform pg_temp.vaciar();
    insert into hot_resultado values ('L2 sin 10 %', null);
  exception when others then
    insert into hot_resultado values ('L2 sin 10 %', sqlerrm);
  end;
end $$;

-- L3. «Ya va en el precio» en una sucursal cuyos precios no traen el ITBIS: no se abre el cobro (ni
--     el del depósito), pero la cuenta se sigue leyendo. Con ITBIS incluido, se cobra.
do $$
declare
  v       uuid;
  v_res   uuid;
  v_venta uuid;
  v_pend  jsonb;
  v_error text := 'El 10 % va incluido en el precio, pero los precios de esta sucursal no traen el ITBIS. Corrígelo en Configuración de Hotel.';
begin
  begin
    perform pg_temp.empezar('first_night');
    perform pg_temp.vaciar();
    perform pg_temp.como(pg_temp.u('e1f1'));
    set local role authenticated;
    update hotel_settings set tip_mode = 'incluida' where branch_id = pg_temp.u('e1b1');
    perform pg_temp.como(pg_temp.u('e1f2'));
    v := pg_temp.entrar('e141', 'e161', 1);
    perform pg_temp.debe_fallar(format('select hotel_preparar_cobro(%L, null)', v), v_error);
    perform pg_temp.igual(hotel_cuenta(v)->'pending'->0->>'propina', 'incluida', 'la cuenta se lee');
    v_res := pg_temp.finde('{"room_id": "00000000-0000-0000-0000-00000000e142"}');
    perform pg_temp.debe_fallar(format('select hotel_preparar_deposito(%L)', v_res), v_error);
    perform pg_temp.igual(pg_temp.apuntado(v_res), false, 'no quedó apuntado');

    reset role;
    update branches set itbis_included = true where id = pg_temp.u('e1b1');
    set local role authenticated;
    v_pend := hotel_preparar_cobro(v, null);
    -- Deja de traerlo con el cobro abierto: el mismo aviso, mande lo que mande la pantalla.
    reset role;
    update branches set itbis_included = false where id = pg_temp.u('e1b1');
    set local role authenticated;
    perform pg_temp.debe_fallar(format('select pg_temp.vender(%L, %L, null, %L)', v, pg_temp.lineas(v_pend),
                                       pg_temp.con_propina(1406.24, 253.13, 140.63, false, 1800)), v_error);
    perform pg_temp.debe_fallar(format('select pg_temp.vender(%L, %L, null, %L)', v, pg_temp.lineas(v_pend),
                                       pg_temp.con_propina(1406.24, 253.13, 140.63, true, 1800)), v_error);
    reset role;
    update branches set itbis_included = true where id = pg_temp.u('e1b1');
    set local role authenticated;
    v_venta := pg_temp.vender(v, pg_temp.lineas(v_pend), null, pg_temp.con_propina(1406.24, 253.13, 140.63, true, 1800));
    perform pg_temp.igual(pg_temp.propinas(v_venta), '["incluida"]'::jsonb, 'incluida en la línea');
    reset role;
    perform set_config('request.jwt.claims', '', true);
    update branches set itbis_included = false where id = pg_temp.u('e1b1');
    update hotel_settings set tip_mode = 'none' where branch_id = pg_temp.u('e1b1');
    perform pg_temp.vaciar();
    perform pg_temp.sin_deposito();
    insert into hot_resultado values ('L3 el 10 % incluido pide ITBIS incluido', null);
  exception when others then
    insert into hot_resultado values ('L3 el 10 % incluido pide ITBIS incluido', sqlerrm);
  end;
end $$;

-- L4. El depósito también lo lleva: 1,800 con 180.
do $$
declare
  v       uuid;
  v_venta uuid;
  v_pend  jsonb;
  v_items jsonb;
begin
  begin
    perform pg_temp.empezar('first_night');
    set local role authenticated;
    perform pg_temp.como(pg_temp.u('e1f1'));
    update hotel_settings set tip_mode = 'aparte' where branch_id = pg_temp.u('e1b1');
    perform pg_temp.como(pg_temp.u('e1f2'));
    v := pg_temp.finde();
    v_pend := hotel_preparar_deposito(v);
    perform pg_temp.igual(jsonb_build_array(v_pend->0->'kind', v_pend->0->'propina'), '["deposit", "aparte"]'::jsonb, 'su línea');
    v_items := pg_temp.lineas(v_pend);
    perform pg_temp.debe_fallar(format('select pg_temp.vender(null, %L, null, %L)', v_items, pg_temp.con_propina(1800, 324, 0)),
                                'El 10 % de ley de esta cuenta no cuadra. Vuelve a abrir el cobro desde Hotel.');
    v_venta := pg_temp.vender(null, v_items, null, pg_temp.con_propina(1800, 324, 180));
    perform pg_temp.igual((select jsonb_build_array(total, propina_legal, hotel_stay_id) from sales where id = v_venta),
                          '[2304, 180, null]'::jsonb, 'la venta');
    perform pg_temp.igual(pg_temp.propinas(v_venta), '["aparte"]'::jsonb, 'en la línea');
    perform pg_temp.igual(pg_temp.va(v), '[1800, 1800, 0]'::jsonb, 'depósito cobrado');
    perform pg_temp.como(pg_temp.u('e1f1'));
    update hotel_settings set tip_mode = 'none' where branch_id = pg_temp.u('e1b1');
    reset role;
    perform set_config('request.jwt.claims', '', true);
    perform pg_temp.sin_deposito();
    insert into hot_resultado values ('L4 el depósito con 10 %', null);
  exception when others then
    insert into hot_resultado values ('L4 el depósito con 10 %', sqlerrm);
  end;
end $$;

-- L5. Una venta sin pedido ni Hotel sigue sin poder llevar 10 %, y ninguna es de un pedido y de
--     una habitación a la vez.
do $$
declare
  v       uuid;
  v_items jsonb;
begin
  begin
    perform pg_temp.vaciar();
    perform set_config('request.jwt.claims', '', true);
    insert into restaurant_orders (id, company_id, branch_id, number, order_type) values
      (pg_temp.u('e1a9'), pg_temp.u('e1a0'), pg_temp.u('e1b1'), 1, 'counter');
    set local role authenticated;
    perform pg_temp.como(pg_temp.u('e1f2'));
    perform pg_temp.debe_fallar(format('select pg_temp.vender(null, pg_temp.toalla(), null, %L)', pg_temp.con_propina(25, 0, 2.5)),
                                'La propina legal solo va en pedidos del restaurante.');
    v := pg_temp.entrar('e141', 'e161', 1);
    v_items := pg_temp.lineas(hotel_preparar_cobro(v, null));
    perform pg_temp.debe_fallar(format('select pg_temp.vender(%L, %L, null, %L)', v, v_items,
                                       jsonb_build_object('restaurant_order_id', pg_temp.u('e1a9'))),
                                'Una venta no puede ser de un pedido y de una habitación.');
    reset role;
    perform set_config('request.jwt.claims', '', true);
    perform pg_temp.vaciar();
    insert into hot_resultado values ('L5 pedido y habitación', null);
  exception when others then
    insert into hot_resultado values ('L5 pedido y habitación', sqlerrm);
  end;
end $$;

-- L6. Se anula una venta de Hotel con 10 % y la estadía se vuelve a cobrar con el ajuste de ese día.
do $$
declare
  v       uuid;
  v_venta uuid;
  v_pend  jsonb;
begin
  begin
    perform pg_temp.vaciar();
    update hotel_settings set tip_mode = 'aparte' where branch_id = pg_temp.u('e1b1');
    set local role authenticated;
    perform pg_temp.como(pg_temp.u('e1f2'));
    v := pg_temp.entrar('e141', 'e161', 1);
    v_venta := pg_temp.vender(v, pg_temp.lineas(hotel_preparar_cobro(v, null)), null, pg_temp.con_propina(1800, 324, 180));
    perform pg_temp.anular(v_venta);
    reset role;
    update hotel_settings set tip_mode = 'none' where branch_id = pg_temp.u('e1b1');
    set local role authenticated;
    perform pg_temp.como(pg_temp.u('e1f2'));
    v_pend := hotel_preparar_cobro(v, null);
    perform pg_temp.igual(v_pend->0->>'propina', 'no', 'con el ajuste de ahora');
    v_venta := pg_temp.vender(v, pg_temp.lineas(v_pend));
    perform pg_temp.igual(pg_temp.propinas(v_venta), '[null]'::jsonb, 'la venta nueva, sin 10 %');
    perform pg_temp.igual(pg_temp.debe(v), '[0, 0]'::jsonb, 'cobrada');
    reset role;
    perform set_config('request.jwt.claims', '', true);
    perform pg_temp.vaciar();
    insert into hot_resultado values ('L6 anular y volver a cobrar', null);
  exception when others then
    insert into hot_resultado values ('L6 anular y volver a cobrar', sqlerrm);
  end;
end $$;

-- L7. Con «se suma al precio», cobrar solo los productos no lleva 10 %.
do $$
declare
  v       uuid;
  v_venta uuid;
begin
  begin
    perform pg_temp.vaciar();
    update hotel_settings set tip_mode = 'aparte' where branch_id = pg_temp.u('e1b1');
    set local role authenticated;
    perform pg_temp.como(pg_temp.u('e1f2'));
    v := pg_temp.entrar('e141', 'e161', 1);
    perform hotel_agregar_producto(v, pg_temp.u('e172'), 1);
    v_venta := pg_temp.cobrar(v, array[pg_temp.cargo(v, 'product')]);
    perform pg_temp.igual((select propina_legal from sales where id = v_venta), 0::numeric, 'la venta');
    perform pg_temp.igual(pg_temp.propinas(v_venta), '[null]'::jsonb, 'la línea en null');
    reset role;
    perform set_config('request.jwt.claims', '', true);
    update hotel_settings set tip_mode = 'none' where branch_id = pg_temp.u('e1b1');
    perform pg_temp.vaciar();
    insert into hot_resultado values ('L7 solo productos', null);
  exception when others then
    insert into hot_resultado values ('L7 solo productos', sqlerrm);
  end;
end $$;

-- L8. Un cobro apuntado sin la clave `propina` (abierto antes de la migración) no lleva 10 %.
do $$
declare
  v       uuid;
  v_venta uuid;
  v_items jsonb;
begin
  begin
    perform pg_temp.vaciar();
    update hotel_settings set tip_mode = 'aparte' where branch_id = pg_temp.u('e1b1');
    set local role authenticated;
    perform pg_temp.como(pg_temp.u('e1f2'));
    v := pg_temp.entrar('e141', 'e161', 1);
    v_items := pg_temp.lineas(hotel_preparar_cobro(v, null));
    reset role;
    update hotel_stays set charging = (select jsonb_agg(l - 'propina') from jsonb_array_elements(charging) l) where id = v;
    set local role authenticated;
    perform pg_temp.debe_fallar(format('select pg_temp.vender(%L, %L, null, %L)', v, v_items, pg_temp.con_propina(1800, 324, 180)),
                                'El 10 % de ley de esta cuenta no cuadra. Vuelve a abrir el cobro desde Hotel.');
    v_venta := pg_temp.vender(v, v_items);
    perform pg_temp.igual(pg_temp.propinas(v_venta), '[null]'::jsonb, 'la línea en null');
    reset role;
    perform set_config('request.jwt.claims', '', true);
    update hotel_settings set tip_mode = 'none' where branch_id = pg_temp.u('e1b1');
    perform pg_temp.vaciar();
    insert into hot_resultado values ('L8 apuntado sin la clave', null);
  exception when others then
    insert into hot_resultado values ('L8 apuntado sin la clave', sqlerrm);
  end;
end $$;

-- L9. Una venta exenta (régimen especial) también lleva el 10 %: 1,800 y 180.
do $$
declare
  v       uuid;
  v_venta uuid;
  v_items jsonb;
begin
  begin
    perform pg_temp.vaciar();
    update hotel_settings set tip_mode = 'aparte' where branch_id = pg_temp.u('e1b1');
    set local role authenticated;
    perform pg_temp.como(pg_temp.u('e1f2'));
    v := pg_temp.entrar('e141', 'e161', 1);
    v_items := jsonb_set(pg_temp.lineas(hotel_preparar_cobro(v, null)), '{0,itbis}', 'false');
    v_venta := pg_temp.vender(v, v_items, null,
                              pg_temp.con_propina(1800, 0, 180) || '{"ncf_type": "regimen_especial"}'::jsonb);
    perform pg_temp.igual((select jsonb_build_array(total, itbis_amount, propina_legal) from sales where id = v_venta),
                          '[1980, 0, 180]'::jsonb, 'la venta');
    perform pg_temp.igual(pg_temp.propinas(v_venta), '["aparte"]'::jsonb, 'en la línea');
    reset role;
    perform set_config('request.jwt.claims', '', true);
    update hotel_settings set tip_mode = 'none' where branch_id = pg_temp.u('e1b1');
    perform pg_temp.vaciar();
    insert into hot_resultado values ('L9 exenta con 10 %', null);
  exception when others then
    insert into hot_resultado values ('L9 exenta con 10 %', sqlerrm);
  end;
end $$;

-- L10. Ventas de verdad y devoluciones de verdad: la noche y un producto con «se suma al precio».
--      El 10 % vuelve entero con la noche, el producto sale sin él y la venta queda en cero.
do $$
declare
  v       uuid;
  v_venta uuid;
  v_lod   uuid;
  v_prod  uuid;
begin
  begin
    perform pg_temp.vaciar();
    perform set_config('request.jwt.claims', '', true);
    insert into products (id, company_id, branch_id, name, price, stock, tracks_stock, itbis) values
      (pg_temp.u('e17b'), pg_temp.u('e1a0'), pg_temp.u('e1b1'), 'Copa', 100, 0, false, true);
    update hotel_settings set tip_mode = 'aparte' where branch_id = pg_temp.u('e1b1');
    set local role authenticated;
    perform pg_temp.como(pg_temp.u('e1f2'));
    v := pg_temp.entrar('e141', 'e161', 1);
    perform hotel_agregar_producto(v, pg_temp.u('e17b'), 1);
    v_lod := pg_temp.cargo(v, 'lodging');
    v_prod := pg_temp.cargo(v, 'product');
    v_venta := pg_temp.vender(v, pg_temp.lineas(hotel_preparar_cobro(v, null)), null, pg_temp.con_propina(1900, 342, 180));

    perform pg_temp.devolver(v_venta, v_lod, 1);
    perform pg_temp.igual((select jsonb_agg(jsonb_build_array(subtotal, itbis_amount, propina_legal, total)) from credit_notes where sale_id = v_venta),
                          '[[1800, 324, 180, 2304]]'::jsonb, 'la nota de la noche');
    perform pg_temp.como(pg_temp.u('e1f2'));
    perform pg_temp.igual((select jsonb_object_agg(c->>'kind', c->'billed') from jsonb_array_elements(hotel_cuenta(v)->'charges') c),
                          '{"lodging": 0, "product": 100}'::jsonb, 'cobrado de cada cargo');
    -- Lo devuelto de una noche no se vuelve a cobrar: se le resta a lo que vale la cuenta.
    perform pg_temp.igual(pg_temp.debe(v), '[0, 0]'::jsonb, 'por cobrar');
    perform pg_temp.igual((select returned_value from hotel_charges where id = v_lod), 1800::numeric, 'esa noche ya no vale');

    perform pg_temp.devolver(v_venta, v_prod, 1);
    perform pg_temp.igual((select jsonb_agg(jsonb_build_array(subtotal, itbis_amount, propina_legal, total) order by total desc)
                             from credit_notes where sale_id = v_venta),
                          '[[1800, 324, 180, 2304], [100, 18, 0, 118]]'::jsonb, 'las dos notas');
    perform pg_temp.igual((select jsonb_build_array(returned_subtotal - subtotal, returned_itbis - itbis_amount,
                                                    returned_propina - propina_legal, returned_total - total) from sales where id = v_venta),
                          '[0, 0, 0, 0]'::jsonb, 'la venta queda en cero');
    perform pg_temp.como(pg_temp.u('e1f2'));
    perform pg_temp.igual(pg_temp.debe(v), '[0, 0]'::jsonb, 'nada por cobrar');
    reset role;
    perform set_config('request.jwt.claims', '', true);
    update hotel_settings set tip_mode = 'none' where branch_id = pg_temp.u('e1b1');
    perform pg_temp.vaciar();
    insert into hot_resultado values ('L10 devolver la noche y el producto', null);
  exception when others then
    insert into hot_resultado values ('L10 devolver la noche y el producto', sqlerrm);
  end;
end $$;

-- L11. El ajuste cambia entre el depósito y el resto. Cada venta lleva el del día en que se cobra,
--      y `hotel_deposito` dice el de la suya.
do $$
declare
  v      uuid;
  v_stay uuid;
  v_dep  uuid;
  v_rest uuid;
  c      record;
begin
  begin
    perform pg_temp.empezar('first_night');
    for c in
      select * from (values
        ('none', 'aparte', 'e141', 0, 250, null::text, 'aparte'),
        ('aparte', 'none', 'e142', 180, 0, 'aparte', null::text)
      ) x(antes, despues, habitacion, prop_dep, prop_resto, linea_dep, linea_resto)
    loop
      reset role;
      update hotel_settings set tip_mode = c.antes where branch_id = pg_temp.u('e1b1');
      set local role authenticated;
      perform pg_temp.como(pg_temp.u('e1f2'));
      v := pg_temp.finde(jsonb_build_object('room_id', pg_temp.u(c.habitacion)));
      v_dep := pg_temp.vender(null, pg_temp.carrito(v), null, pg_temp.con_propina(1800, 324, c.prop_dep));
      reset role;
      update hotel_settings set tip_mode = c.despues where branch_id = pg_temp.u('e1b1');
      set local role authenticated;
      perform pg_temp.como(pg_temp.u('e1f2'));
      perform pg_temp.a_hoy(v);
      v_stay := pg_temp.entrada(v);
      v_rest := pg_temp.vender(v_stay, pg_temp.lineas(hotel_preparar_cobro(v_stay, null)), null, pg_temp.con_propina(2500, 450, c.prop_resto));
      perform pg_temp.igual(pg_temp.propinas(v_rest), jsonb_build_array(c.linea_resto), c.antes || ': el resto');
      perform pg_temp.igual(pg_temp.propinas(v_dep), jsonb_build_array(c.linea_dep), c.antes || ': el depósito no cambia');
      perform pg_temp.igual((select propina_legal from sales where id = v_rest), c.prop_resto::numeric, c.antes || ': 10 % de lo que falta');
      perform pg_temp.igual(hotel_deposito(v)->'sale'->'propina', coalesce(to_jsonb(c.linea_dep), 'null'::jsonb), c.antes || ': lo que dice el depósito');
      perform pg_temp.igual(pg_temp.debe(v_stay), '[0, 0]'::jsonb, c.antes || ': pagada');
    end loop;
    reset role;
    perform set_config('request.jwt.claims', '', true);
    update hotel_settings set tip_mode = 'none' where branch_id = pg_temp.u('e1b1');
    perform pg_temp.vaciar();
    perform pg_temp.sin_deposito();
    insert into hot_resultado values ('L11 el ajuste cambia entre depósito y resto', null);
  exception when others then
    insert into hot_resultado values ('L11 el ajuste cambia entre depósito y resto', sqlerrm);
  end;
end $$;

-- ---------------------------------------------------------------------------
-- Restaurante a la habitación (P*, entrega 3, Task B1, 20261228100000)
-- ---------------------------------------------------------------------------

-- Lo que falta para los casos: el Restaurante encendido en …e1a0. …e1b1 cobra al final, sin el 10 %,
-- con QR y con todos los tipos de pedido.
--   …e121 Cena (850), …e122 Desayuno (400) y …e124 Cortesía (0), sin existencias · …e123 Cerveza
--   (150, quedan 3).
--   También está en el menú la Limonada …e178, que lleva el Limón …e177 (queda 1).
--   …e131 y …e132, Mesas 1 y 2.
-- pg_temp.vaciar() borra también los pedidos: cada caso empieza sin ninguno.
select set_config('request.jwt.claims', '', true);
insert into auth.users (id, instance_id, aud, role, email, raw_user_meta_data, raw_app_meta_data, created_at, updated_at) values
  (pg_temp.u('e1f7'), '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
   'hotel-camarera@prueba.invalid', '{"name":"Cami Camarera"}', '{}', now(), now()),
  (pg_temp.u('e1f8'), '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
   'hotel-cocinera@prueba.invalid', '{"name":"Coco Cocinera"}', '{}', now(), now());
update profiles set company_id = pg_temp.u('e1a0'), role = 'cashier' where id in (pg_temp.u('e1f7'), pg_temp.u('e1f8'));
insert into roles (id, company_id, name, is_system, permissions) values
  (pg_temp.u('e1d5'), pg_temp.u('e1a0'), 'Camarera de prueba', false,
   '{"restaurant":["view","create","edit"],"pos":["view","create"]}'),
  (pg_temp.u('e1d6'), pg_temp.u('e1a0'), 'Cocinera de prueba', false, '{"restaurant-kitchen":["view","edit"]}');
insert into profile_branches (profile_id, branch_id, company_id, role_id) values
  (pg_temp.u('e1f7'), pg_temp.u('e1b1'), pg_temp.u('e1a0'), pg_temp.u('e1d5')),
  (pg_temp.u('e1f8'), pg_temp.u('e1b1'), pg_temp.u('e1a0'), pg_temp.u('e1d6'));
insert into company_modules (company_id, module_key, enabled) values (pg_temp.u('e1a0'), 'restaurant', true);
insert into restaurant_settings (branch_id, company_id, charge_mode, uses_tables, order_types, qr_enabled) values
  (pg_temp.u('e1b1'), pg_temp.u('e1a0'), 'at_end', true, '{table,counter,takeout,delivery,room}', true);
insert into restaurant_places (id, company_id, branch_id, name) values
  (pg_temp.u('e131'), pg_temp.u('e1a0'), pg_temp.u('e1b1'), 'Mesa 1'),
  (pg_temp.u('e132'), pg_temp.u('e1a0'), pg_temp.u('e1b1'), 'Mesa 2');
insert into products (id, company_id, branch_id, name, price, stock, tracks_stock) values
  (pg_temp.u('e121'), pg_temp.u('e1a0'), pg_temp.u('e1b1'), 'Cena', 850, 0, false),
  (pg_temp.u('e122'), pg_temp.u('e1a0'), pg_temp.u('e1b1'), 'Desayuno', 400, 0, false),
  (pg_temp.u('e124'), pg_temp.u('e1a0'), pg_temp.u('e1b1'), 'Cortesía', 0, 0, false),
  (pg_temp.u('e123'), pg_temp.u('e1a0'), pg_temp.u('e1b1'), 'Cerveza', 150, 3, true);
insert into restaurant_menu_items (company_id, branch_id, product_id) values
  (pg_temp.u('e1a0'), pg_temp.u('e1b1'), pg_temp.u('e121')), (pg_temp.u('e1a0'), pg_temp.u('e1b1'), pg_temp.u('e122')),
  (pg_temp.u('e1a0'), pg_temp.u('e1b1'), pg_temp.u('e123')), (pg_temp.u('e1a0'), pg_temp.u('e1b1'), pg_temp.u('e178')),
  (pg_temp.u('e1a0'), pg_temp.u('e1b1'), pg_temp.u('e124'));

-- Abre un pedido en …e1b1 como quien esté puesto. Sin estadía, como lo llama la app de hoy: por
-- nombre y sin `p_hotel_stay_id`.
create function pg_temp.pedir(p_mesa text, p_tipo text default 'table', p_stay uuid default null) returns uuid language plpgsql as $$
begin
  if p_stay is null then
    return (restaurante_abrir_pedido(p_branch_id => pg_temp.u('e1b1'), p_order_type => p_tipo, p_place_id => pg_temp.u(p_mesa),
                                     p_customer_name => null, p_customer_phone => null, p_staff_id => null)).id;
  end if;
  return (restaurante_abrir_pedido(p_branch_id => pg_temp.u('e1b1'), p_order_type => p_tipo, p_place_id => pg_temp.u(p_mesa),
                                   p_customer_name => null, p_customer_phone => null, p_staff_id => null, p_hotel_stay_id => p_stay)).id;
end $$;

create function pg_temp.plato(p_pedido uuid, p_producto text, p_cantidad numeric default 1, p_retener boolean default false)
returns uuid language plpgsql as $$
begin
  return (restaurante_agregar_plato(p_pedido, pg_temp.u(p_producto), p_cantidad, '{}'::uuid[], null, p_retener)).id;
end $$;

-- Un pedido con una cena, cargado a esa estadía.
create function pg_temp.cargado(p_mesa text, p_stay uuid) returns uuid language plpgsql as $$
declare v uuid := pg_temp.pedir(p_mesa);
begin
  perform pg_temp.plato(v, 'e121');
  perform restaurante_cargar_a_habitacion(v, p_stay);
  return v;
end $$;

-- El pedido: [estado, estadía, mesa].
create function pg_temp.pedido(p_pedido uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
begin
  return (select jsonb_build_array(status, hotel_stay_id, place_id) from restaurant_orders where id = p_pedido);
end $$;

-- Sus platos, por nombre: [[nombre, estado, ¿tiene ticket?], …].
create function pg_temp.platos(p_pedido uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
begin
  return (select jsonb_agg(jsonb_build_array(i.name, i.status, exists (select 1 from restaurant_kitchen_tickets t where t.item_id = i.id))
                           order by i.name)
            from restaurant_order_items i where i.order_id = p_pedido);
end $$;

-- ¿La estadía tiene un cobro abierto?
create function pg_temp.cobrando(p_stay uuid) returns boolean
language plpgsql security definer set search_path = public as $$
begin
  return (select charging is not null from hotel_stays where id = p_stay);
end $$;

-- Cobra el pedido en el Restaurante: lo que le falta, o solo ese plato si va por partes.
create function pg_temp.lineas_pedido(p_pedido uuid, p_plato uuid default null) returns jsonb
language plpgsql security definer set search_path = public as $$
begin
  return (select jsonb_agg(jsonb_build_object('product_id', i.product_id, 'product_name', i.name, 'quantity', i.quantity - p.pagado,
                                              'price', i.unit_price, 'itbis', false, 'unit', 'und', 'restaurant_item_id', i.id) order by i.name)
            from restaurant_order_items i join _restaurante_pagado(p_pedido) p on p.item_id = i.id
           where i.status <> 'void' and p.pagado < i.quantity and (p_plato is null or i.id = p_plato));
end $$;
create function pg_temp.cobrar_pedido(p_pedido uuid, p_plato uuid default null) returns uuid language plpgsql as $$
begin
  if p_plato is not null then
    perform restaurante_preparar_parte(p_pedido, jsonb_build_array(jsonb_build_object('item_id', p_plato, 'quantity', 1)));
  end if;
  return pg_temp.vender(null, pg_temp.lineas_pedido(p_pedido, p_plato), null, jsonb_build_object('restaurant_order_id', p_pedido));
end $$;

-- Enciende o apaga un módulo de …e1a0.
create function pg_temp.modulo(p_cual text, p_encendido boolean) returns void
language plpgsql security definer set search_path = public as $$
begin
  update company_modules set enabled = p_encendido where company_id = pg_temp.u('e1a0') and module_key = p_cual;
end $$;

-- P1. Cargar desde una mesa, cobrando al pedir y al final: el pedido queda cargado (quién y cuándo),
--     lo pendiente va a cocina y lo retenido espera, la mesa queda libre y el cobro que recepción
--     tuviera abierto ya no vale. La cocina sigue igual, y lo retenido se manda desde el pedido.
do $$
declare
  v      uuid;
  v_ped  uuid;
  v_cena uuid;
  v_modo text;
  v_fila tid;
begin
  begin
    foreach v_modo in array array['upfront', 'at_end'] loop
      perform pg_temp.vaciar();
      update restaurant_settings set charge_mode = v_modo where branch_id = pg_temp.u('e1b1');
      set local role authenticated;
      perform pg_temp.como(pg_temp.u('e1f2'));
      v := pg_temp.entrar('e141', 'e161', 1);
      perform hotel_preparar_cobro(v, null);
      perform pg_temp.como(pg_temp.u('e1f7'));
      v_ped := pg_temp.pedir('e131');
      v_cena := pg_temp.plato(v_ped, 'e121');
      perform pg_temp.plato(v_ped, 'e122', 1, true);
      if v_modo = 'at_end' then
        perform restaurante_preparar_parte(v_ped, jsonb_build_array(jsonb_build_object('item_id', v_cena, 'quantity', 1)));
      end if;
      perform restaurante_cargar_a_habitacion(v_ped, v);
      perform pg_temp.igual((select jsonb_build_array(status, hotel_stay_id, place_id, room_charged_at, room_charged_by, charging_part, paid_at)
                               from restaurant_orders where id = v_ped),
                            jsonb_build_array('room_charged', v, pg_temp.u('e131'), now(), pg_temp.u('e1f7'), null, null), v_modo || ': el pedido');
      perform pg_temp.igual(pg_temp.platos(v_ped), '[["Cena", "in_kitchen", true], ["Desayuno", "pending", false]]'::jsonb, v_modo || ': sus platos');
      perform pg_temp.igual(pg_temp.cobrando(v), false, v_modo || ': el cobro abierto ya no vale');

      -- La mesa es de quien llegue. Sin cobro abierto la estadía también se toca: así se entera la
      -- pantalla de recepción.
      reset role;
      v_fila := (select ctid from hotel_stays where id = v);
      set local role authenticated;
      perform pg_temp.cargado('e131', v);
      reset role;
      perform pg_temp.igual((select ctid <> v_fila from hotel_stays where id = v), true, v_modo || ': recepción se entera');
      set local role authenticated;

      perform pg_temp.igual(restaurante_enviar_a_cocina(v_ped, true), 1, v_modo || ': manda lo retenido');
      perform pg_temp.como(pg_temp.u('e1f8'));
      perform restaurante_marcar_listo(t.id) from restaurant_kitchen_tickets t where t.order_id = v_ped;
      perform pg_temp.como(pg_temp.u('e1f7'));
      perform restaurante_entregar(array(select id from restaurant_order_items where order_id = v_ped));
      perform pg_temp.igual(pg_temp.platos(v_ped), '[["Cena", "delivered", true], ["Desayuno", "delivered", true]]'::jsonb, v_modo || ': entregado');
      perform pg_temp.igual(pg_temp.pedido(v_ped)->>0, 'room_charged', v_modo || ': y sigue cargado');
      reset role;
    end loop;
    perform pg_temp.vaciar();
    insert into hot_resultado values ('P1 cargar desde una mesa', null);
  exception when others then
    insert into hot_resultado values ('P1 cargar desde una mesa', sqlerrm);
  end;
end $$;

-- P2. A un pedido cargado no se le agrega, no se le quita ni se le pone el 10 %, no se le cambia el
--     camarero, no se cancela, no se divide ni se une, no se carga otra vez, no se «vuelve a abrir» y
--     no se cobra solo. Ni el administrador. Lo único que cambia es su mesa, como en uno cobrado: los
--     platos se siguen llevando.
do $$
declare
  v     uuid;
  v_ped uuid;
  v_num int;
begin
  begin
    perform pg_temp.vaciar();
    set local role authenticated;
    perform pg_temp.como(pg_temp.u('e1f2'));
    v := pg_temp.entrar('e141', 'e161', 1);
    perform pg_temp.como(pg_temp.u('e1f1'));
    v_ped := pg_temp.pedir('e131');
    perform pg_temp.plato(v_ped, 'e121');
    perform restaurante_unir_mesa(v_ped, pg_temp.u('e132'));
    perform restaurante_cargar_a_habitacion(v_ped, v);
    v_num := (select number from restaurant_orders where id = v_ped);
    perform pg_temp.debe_fallar(format('select pg_temp.plato(%L, %L)', v_ped, 'e122'), 'Este pedido ya está cerrado.');
    perform pg_temp.debe_fallar(format('select restaurante_quitar_propina(%L, %L)', v_ped, 'Amigo'), 'Este pedido ya está cerrado.');
    perform pg_temp.debe_fallar(format('select restaurante_poner_propina(%L)', v_ped), 'Este pedido ya está cerrado.');
    perform pg_temp.debe_fallar(format('select restaurante_cambiar_camarero(%L, null)', v_ped), 'Este pedido ya está cerrado.');
    perform pg_temp.debe_fallar(format('select restaurante_cancelar_pedido(%L, %L)', v_ped, 'Error'), 'Este pedido ya está cerrado.');
    perform pg_temp.debe_fallar(format('select restaurante_reabrir_pedido(%L)', v_ped), 'El pedido #' || v_num || ' ya está cargado a una habitación.');
    perform pg_temp.debe_fallar(format('select pg_temp.cobrar_pedido(%L, (select id from restaurant_order_items where order_id = %L))', v_ped, v_ped),
                                'Este pedido ya no está abierto.');
    perform pg_temp.debe_fallar(format('select restaurante_unir_mesa(%L, %L)', v_ped, pg_temp.u('e132')), 'Este pedido ya no está abierto.');
    perform pg_temp.debe_fallar(format('select restaurante_cargar_a_habitacion(%L, %L)', v_ped, v),
                                'El pedido #' || v_num || ' ya está cargado a una habitación.');
    perform pg_temp.debe_fallar(format('select pg_temp.cobrar_pedido(%L)', v_ped),
                                'El pedido #' || v_num || ' está cargado a una habitación: se cobra con la cuenta de la habitación.');
    perform pg_temp.igual((select count(*)::int from sales where restaurant_order_id = v_ped), 0, 'sin venta');
    perform pg_temp.igual(pg_temp.pedido(v_ped), jsonb_build_array('room_charged', v, pg_temp.u('e131')), 'sigue cargado');
    perform pg_temp.igual(pg_temp.platos(v_ped), '[["Cena", "in_kitchen", true]]'::jsonb, 'con lo suyo');
    -- Su mesa: suelta la que tenía unida y se muda a ella.
    perform restaurante_soltar_mesa(v_ped, pg_temp.u('e132'));
    perform pg_temp.igual((select joined_place_ids from restaurant_orders where id = v_ped), '{}'::uuid[], 'mesa suelta');
    perform restaurante_mover_pedido(v_ped, pg_temp.u('e132'));
    perform pg_temp.igual(pg_temp.pedido(v_ped), jsonb_build_array('room_charged', v, pg_temp.u('e132')), 'en la otra mesa');
    reset role;
    perform pg_temp.vaciar();
    insert into hot_resultado values ('P2 un pedido cargado no se toca', null);
  exception when others then
    insert into hot_resultado values ('P2 un pedido cargado no se toca', sqlerrm);
  end;
end $$;

-- P3. Lo que no se carga: a una estadía de otra sucursal, que ya salió, anulada o que no acepta
--     cargos; con un módulo apagado; sin permiso; un pedido sin nada que cobrar (vacío, todo anulado o
--     que suma RD$0), cancelado o cobrado. Ninguno de los intentos cambia el pedido ni lo manda a cocina.
do $$
declare
  v       uuid;
  v_otra  uuid;
  v_ped   uuid;
  v_vacio uuid;
  v_sql   text;
begin
  begin
    perform pg_temp.vaciar();
    set local role authenticated;
    perform pg_temp.como(pg_temp.u('e1f5'));
    v_otra := (hotel_dar_entrada(pg_temp.u('e1b2'), pg_temp.u('e151'), pg_temp.u('e167'), 1,
                                 '{"name": "Luis Prueba", "doc_type": "cedula", "doc": "001-0000000-2"}', null, null)).id;
    perform pg_temp.como(pg_temp.u('e1f2'));
    v := pg_temp.entrar('e141', 'e161', 1);
    perform pg_temp.como(pg_temp.u('e1f7'));
    v_ped := pg_temp.pedir('e131');
    perform pg_temp.plato(v_ped, 'e121');
    v_sql := format('select restaurante_cargar_a_habitacion(%L, %L)', v_ped, v);

    perform pg_temp.debe_fallar(format('select restaurante_cargar_a_habitacion(%L, %L)', v_ped, v_otra), 'Esa habitación no es de esta sucursal.');
    perform pg_temp.debe_fallar(format('select restaurante_cargar_a_habitacion(%L, null)', v_ped), 'Esa habitación no es de esta sucursal.');
    perform pg_temp.como(pg_temp.u('e1f2'));
    perform hotel_acepta_cargos(v, false);
    perform pg_temp.debe_fallar(v_sql, 'Tu rol no permite cambiar pedidos.');
    perform pg_temp.como(pg_temp.u('e1f8'));
    perform pg_temp.debe_fallar(v_sql, 'Tu rol no permite cambiar pedidos.');
    perform pg_temp.como(pg_temp.u('e2f1'));
    perform pg_temp.debe_fallar(v_sql, 'Pedido no encontrado.');
    perform pg_temp.como(pg_temp.u('e1f7'));
    perform pg_temp.debe_fallar(v_sql, 'Esta habitación no acepta cargos.');
    perform pg_temp.como(pg_temp.u('e1f2'));
    perform hotel_acepta_cargos(v, true);

    perform pg_temp.como(pg_temp.u('e1f7'));
    reset role;
    update hotel_stays set status = 'checked_out', checked_out_at = now() where id = v;
    set local role authenticated;
    perform pg_temp.debe_fallar(v_sql, 'Este huésped ya salió.');
    reset role;
    update hotel_stays set status = 'void', checked_out_at = null where id = v;
    set local role authenticated;
    perform pg_temp.debe_fallar(v_sql, 'Esta estadía está anulada.');
    reset role;
    update hotel_stays set status = 'in_house' where id = v;
    set local role authenticated;

    perform pg_temp.modulo('hotel', false);
    perform pg_temp.debe_fallar(v_sql, 'El módulo de Hotel está apagado.');
    perform pg_temp.modulo('hotel', true);
    perform pg_temp.modulo('restaurant', false);
    perform pg_temp.debe_fallar(v_sql, 'El módulo de Restaurante está apagado.');
    perform pg_temp.modulo('restaurant', true);
    perform pg_temp.igual(pg_temp.pedido(v_ped), jsonb_build_array('open', null, pg_temp.u('e131')), 'sigue abierto en su mesa');
    perform pg_temp.igual(pg_temp.platos(v_ped), '[["Cena", "pending", false]]'::jsonb, 'nada fue a cocina');

    -- Vacío, y con todo anulado.
    v_vacio := pg_temp.pedir('e132');
    perform pg_temp.debe_fallar(format('select restaurante_cargar_a_habitacion(%L, %L)', v_vacio, v), 'El pedido no tiene nada que cargar.');
    perform pg_temp.plato(v_vacio, 'e122');
    perform restaurante_enviar_a_cocina(v_vacio, false);
    perform pg_temp.como(pg_temp.u('e1f1'));
    perform restaurante_anular_plato((select id from restaurant_order_items where order_id = v_vacio), 'Prueba');
    perform pg_temp.como(pg_temp.u('e1f7'));
    perform pg_temp.debe_fallar(format('select restaurante_cargar_a_habitacion(%L, %L)', v_vacio, v), 'El pedido no tiene nada que cargar.');
    perform restaurante_cancelar_pedido(v_vacio, null);
    perform pg_temp.debe_fallar(format('select restaurante_cargar_a_habitacion(%L, %L)', v_vacio, v), 'El pedido #% está cancelado.');
    -- Lo que suma RD$0 la habitación no lo cobraría nunca. Se redondea por plato, como en su cuenta:
    -- 0.004 y 0.004 son cero.
    v_vacio := pg_temp.pedir('e132');
    perform pg_temp.plato(v_vacio, 'e124', 0.004), pg_temp.plato(v_vacio, 'e124', 0.004);
    perform pg_temp.debe_fallar(format('select restaurante_cargar_a_habitacion(%L, %L)', v_vacio, v), 'El pedido no tiene nada que cargar.');
    reset role;
    update restaurant_order_items set unit_price = 1 where order_id = v_vacio;
    set local role authenticated;
    perform pg_temp.debe_fallar(format('select restaurante_cargar_a_habitacion(%L, %L)', v_vacio, v), 'El pedido no tiene nada que cargar.');
    -- Con uno que sí vale, se carga todo.
    v_vacio := pg_temp.pedir(null, 'counter');
    perform pg_temp.plato(v_vacio, 'e124'), pg_temp.plato(v_vacio, 'e122');
    perform restaurante_cargar_a_habitacion(v_vacio, v);
    perform pg_temp.igual(pg_temp.platos(v_vacio), '[["Cortesía", "in_kitchen", true], ["Desayuno", "in_kitchen", true]]'::jsonb, 'la cortesía va con el desayuno');
    perform pg_temp.cobrar_pedido(v_ped);
    perform pg_temp.debe_fallar(v_sql, 'El pedido #% ya fue cobrado.');
    reset role;
    perform pg_temp.vaciar();
    insert into hot_resultado values ('P3 lo que no se carga', null);
  exception when others then
    insert into hot_resultado values ('P3 lo que no se carga', sqlerrm);
  end;
end $$;

-- P4. Regresar al Restaurante: abierto otra vez, en su mesa y sin habitación, y el cobro abierto en
--     recepción ya no vale. Con la mesa ocupada, unida a otra cuenta, apagada o borrada, vuelve sin mesa
--     y dice que no.
--     Vale también con Hotel apagado y con el huésped ya fuera: ningún pedido se queda trancado.
do $$
declare
  v      uuid;
  v_ped  uuid;
  v_otro uuid;
begin
  begin
    perform pg_temp.vaciar();
    set local role authenticated;
    perform pg_temp.como(pg_temp.u('e1f2'));
    v := pg_temp.entrar('e141', 'e161', 1);
    perform pg_temp.como(pg_temp.u('e1f7'));
    v_ped := pg_temp.cargado('e131', v);
    perform pg_temp.como(pg_temp.u('e1f2'));
    perform hotel_preparar_cobro(v, null);
    perform pg_temp.debe_fallar(format('select restaurante_regresar_pedido(%L)', v_ped), 'Tu rol no permite cambiar pedidos.');
    perform pg_temp.como(pg_temp.u('e2f1'));
    perform pg_temp.debe_fallar(format('select restaurante_regresar_pedido(%L)', v_ped), 'Pedido no encontrado.');
    perform pg_temp.como(pg_temp.u('e1f7'));
    perform pg_temp.igual(restaurante_regresar_pedido(v_ped), true, 'volvió a su mesa');
    perform pg_temp.igual((select jsonb_build_array(status, hotel_stay_id, place_id, room_charged_at, room_charged_by) from restaurant_orders where id = v_ped),
                          jsonb_build_array('open', null, pg_temp.u('e131'), null, null), 'abierto, sin habitación');
    perform pg_temp.igual(pg_temp.platos(v_ped), '[["Cena", "in_kitchen", true]]'::jsonb, 'la cocina no cambia');
    perform pg_temp.igual(pg_temp.cobrando(v), false, 'el cobro abierto ya no vale');
    perform pg_temp.debe_fallar(format('select restaurante_regresar_pedido(%L)', v_ped), 'El pedido #% no está cargado a una habitación.');
    -- Es un pedido como cualquiera: se le agrega.
    perform pg_temp.plato(v_ped, 'e122');

    -- Hay otra cuenta en su mesa.
    perform restaurante_cargar_a_habitacion(v_ped, v);
    v_otro := pg_temp.pedir('e131');
    perform pg_temp.igual(restaurante_regresar_pedido(v_ped), false, 'su mesa está ocupada');
    perform pg_temp.igual(pg_temp.pedido(v_ped), '["open", null, null]'::jsonb, 'abierto y sin mesa');
    perform restaurante_mover_pedido(v_ped, pg_temp.u('e132'));

    -- Su mesa se unió a la otra cuenta.
    perform restaurante_cargar_a_habitacion(v_ped, v);
    perform restaurante_unir_mesa(v_otro, pg_temp.u('e132'));
    perform pg_temp.igual(restaurante_regresar_pedido(v_ped), false, 'su mesa está unida a otra cuenta');
    perform pg_temp.igual(pg_temp.pedido(v_ped), '["open", null, null]'::jsonb, 'también sin mesa');

    -- El que tenía mesas unidas vuelve solo con la suya.
    perform restaurante_cargar_a_habitacion(v_otro, v) from pg_temp.plato(v_otro, 'e121');
    perform pg_temp.igual(restaurante_regresar_pedido(v_otro), true, 'el de dos mesas');
    perform pg_temp.igual((select jsonb_build_array(place_id, joined_place_ids) from restaurant_orders where id = v_otro),
                          jsonb_build_array(pg_temp.u('e131'), '[]'::jsonb), 'sin mesas unidas');

    -- Su mesa se apagó, y otra se borró, mientras estaba cargado.
    reset role;
    insert into restaurant_places (id, company_id, branch_id, name) values (pg_temp.u('e133'), pg_temp.u('e1a0'), pg_temp.u('e1b1'), 'Mesa 3');
    set local role authenticated;
    v_otro := pg_temp.cargado('e133', v);
    reset role;
    update restaurant_places set is_active = false where id = pg_temp.u('e133');
    set local role authenticated;
    perform pg_temp.igual(restaurante_regresar_pedido(v_otro), false, 'su mesa está apagada');
    perform pg_temp.igual(pg_temp.pedido(v_otro), '["open", null, null]'::jsonb, 'sin la mesa apagada');
    reset role;
    update restaurant_places set is_active = true where id = pg_temp.u('e133');
    set local role authenticated;
    v_otro := pg_temp.cargado('e133', v);
    reset role;
    delete from restaurant_places where id = pg_temp.u('e133');
    set local role authenticated;
    perform pg_temp.igual(restaurante_regresar_pedido(v_otro), false, 'su mesa se borró');
    perform pg_temp.igual(pg_temp.pedido(v_otro), '["open", null, null]'::jsonb, 'sin la mesa borrada');

    -- Hotel apagado y el huésped ya fuera. El de mostrador nunca tuvo mesa: no la perdió.
    v_otro := pg_temp.pedir(null, 'counter');
    perform pg_temp.plato(v_otro, 'e121');
    perform restaurante_cargar_a_habitacion(v_otro, v);
    perform pg_temp.modulo('hotel', false);
    reset role;
    update hotel_stays set status = 'checked_out', checked_out_at = now() where id = v;
    set local role authenticated;
    perform pg_temp.igual(restaurante_regresar_pedido(v_otro), true, 'con Hotel apagado');
    perform pg_temp.igual(pg_temp.pedido(v_otro), '["open", null, null]'::jsonb, 'el de mostrador');
    perform pg_temp.cobrar_pedido(v_otro);
    perform pg_temp.igual(pg_temp.pedido(v_otro)->>0, 'paid', 'y se cobra en el Restaurante');
    perform pg_temp.modulo('hotel', true);
    reset role;
    perform pg_temp.vaciar();
    insert into hot_resultado values ('P4 regresar al Restaurante', null);
  exception when others then
    insert into hot_resultado values ('P4 regresar al Restaurante', sqlerrm);
  end;
end $$;

-- P5. Servicio al cuarto: el pedido nace abierto y pegado a la habitación, sin mesa, y no se pone en
--     una ni se une a otra. Se carga (a la suya o a otra) o se cobra ahí mismo, y mientras está abierto
--     no tranca la salida.
do $$
declare
  v     uuid;
  v2    uuid;
  v_ped uuid;
begin
  begin
    perform pg_temp.vaciar();
    set local role authenticated;
    perform pg_temp.como(pg_temp.u('e1f2'));
    v := pg_temp.entrar('e141', 'e161', 1);
    v2 := pg_temp.entrar('e142', 'e161', 1);
    perform pg_temp.como(pg_temp.u('e1f1'));
    update restaurant_settings set order_types = '{table,counter,takeout,delivery}' where branch_id = pg_temp.u('e1b1');
    perform pg_temp.debe_fallar(format('select pg_temp.pedir(null, %L, %L)', 'room', v), 'Ese tipo de pedido no está activo en esta sucursal.');
    update restaurant_settings set order_types = '{table,counter,takeout,delivery,room}', tip_order_types = '{table,room}'
     where branch_id = pg_temp.u('e1b1');
    perform pg_temp.debe_fallar($q$update restaurant_settings set order_types = '{habitacion}'
      where branch_id = pg_temp.u('e1b1')$q$, '%restaurant_settings_order_types_check%');
    perform pg_temp.debe_fallar($q$update restaurant_settings set tip_order_types = '{habitacion}'
      where branch_id = pg_temp.u('e1b1')$q$, '%restaurant_settings_tip_order_types_check%');

    perform pg_temp.como(pg_temp.u('e1f7'));
    perform pg_temp.debe_fallar($q$select pg_temp.pedir(null, 'room')$q$, 'Elige la habitación.');
    perform pg_temp.debe_fallar(format('select pg_temp.pedir(%L, %L, %L)', 'e131', 'room', v), 'Un pedido para una habitación no lleva mesa.');
    perform pg_temp.debe_fallar(format('select pg_temp.pedir(null, %L, %L)', 'counter', v), 'Solo un pedido de tipo «Habitación» lleva habitación.');
    perform pg_temp.debe_fallar(format('select pg_temp.pedir(null, %L, %L)', 'room', gen_random_uuid()), 'Esa habitación no es de esta sucursal.');
    perform pg_temp.como(pg_temp.u('e1f2'));
    perform pg_temp.debe_fallar(format('select pg_temp.pedir(null, %L, %L)', 'room', v), 'Tu rol no permite abrir pedidos.');
    perform hotel_acepta_cargos(v, false);
    perform pg_temp.como(pg_temp.u('e1f7'));
    perform pg_temp.debe_fallar(format('select pg_temp.pedir(null, %L, %L)', 'room', v), 'Esta habitación no acepta cargos.');
    perform pg_temp.como(pg_temp.u('e1f2'));
    perform hotel_acepta_cargos(v, true);
    perform pg_temp.como(pg_temp.u('e1f7'));
    perform pg_temp.modulo('hotel', false);
    perform pg_temp.debe_fallar(format('select pg_temp.pedir(null, %L, %L)', 'room', v), 'El módulo de Hotel está apagado.');
    perform pg_temp.modulo('hotel', true);

    v_ped := pg_temp.pedir(null, 'room', v);
    perform pg_temp.igual(pg_temp.pedido(v_ped), jsonb_build_array('open', v, null), 'abierto y pegado a la 101');
    perform pg_temp.plato(v_ped, 'e121');
    perform pg_temp.debe_fallar(format('select restaurante_mover_pedido(%L, %L)', v_ped, pg_temp.u('e131')), 'Un pedido para una habitación no lleva mesa.');
    perform pg_temp.debe_fallar(format('select restaurante_unir_mesa(%L, %L)', v_ped, pg_temp.u('e131')), 'Pon primero esta cuenta en una mesa.');
    perform restaurante_cargar_a_habitacion(v_ped, v);
    perform pg_temp.debe_fallar(format('select restaurante_mover_pedido(%L, %L)', v_ped, pg_temp.u('e131')), 'Un pedido para una habitación no lleva mesa.');
    perform pg_temp.igual(restaurante_regresar_pedido(v_ped), true, 'no pierde ninguna mesa');
    perform pg_temp.igual(pg_temp.pedido(v_ped), jsonb_build_array('open', v, null), 'al regresar sigue siendo de la 101');
    -- Era para la 102.
    perform restaurante_cargar_a_habitacion(v_ped, v2);
    perform pg_temp.igual(pg_temp.pedido(v_ped), jsonb_build_array('room_charged', v2, null), 'cargado a la 102');

    -- Uno que se queda abierto no tranca la salida de la 101, y se cobra en la puerta.
    v_ped := pg_temp.pedir(null, 'room', v);
    perform pg_temp.plato(v_ped, 'e122');
    perform pg_temp.como(pg_temp.u('e1f2'));
    perform pg_temp.cobrar(v);
    perform hotel_dar_salida(v);
    perform pg_temp.como(pg_temp.u('e1f7'));
    perform pg_temp.cobrar_pedido(v_ped);
    perform pg_temp.igual(pg_temp.pedido(v_ped), jsonb_build_array('paid', v, null), 'cobrado');
    reset role;
    -- La tabla tampoco deja uno cargado, o de este tipo, sin habitación.
    perform pg_temp.debe_fallar(format('update restaurant_orders set hotel_stay_id = null where id = %L', v_ped), '%restaurant_orders_habitacion_check%');
    perform pg_temp.debe_fallar(format('update restaurant_orders set order_type = %L, status = %L, hotel_stay_id = null where id = %L',
                                       'counter', 'room_charged', v_ped), '%restaurant_orders_habitacion_check%');
    -- Ni uno de este tipo con mesa: así, unir una mesa o pedir por su QR nunca lo encuentra.
    perform pg_temp.debe_fallar(format('update restaurant_orders set place_id = %L where id = %L', pg_temp.u('e131'), v_ped),
                                '%restaurant_orders_habitacion_mesa_check%');
    perform pg_temp.vaciar();
    insert into hot_resultado values ('P5 servicio al cuarto', null);
  exception when others then
    insert into hot_resultado values ('P5 servicio al cuarto', sqlerrm);
  end;
end $$;

-- P6. «Volver a abrir» un pedido cobrado que fue de una habitación lo deja abierto y sin ella; el de
--     servicio al cuarto sigue pegado a la suya.
do $$
declare
  v       uuid;
  v_ped   uuid;
  v_cena  uuid;
  v_desa  uuid;
  v_venta uuid;
begin
  begin
    perform pg_temp.vaciar();
    set local role authenticated;
    perform pg_temp.como(pg_temp.u('e1f2'));
    v := pg_temp.entrar('e141', 'e161', 1);

    -- Pagó la cena, cargó el desayuno y se anuló: quedó cobrado. Luego se anula la factura de la cena.
    perform pg_temp.como(pg_temp.u('e1f7'));
    v_ped := pg_temp.pedir('e131');
    v_cena := pg_temp.plato(v_ped, 'e121');
    v_desa := pg_temp.plato(v_ped, 'e122', 1, true);
    v_venta := pg_temp.cobrar_pedido(v_ped, v_cena);
    perform restaurante_cargar_a_habitacion(v_ped, v);
    perform restaurante_anular_plato(v_desa, null);
    perform pg_temp.igual(pg_temp.pedido(v_ped), jsonb_build_array('paid', v, pg_temp.u('e131')), 'cobrado');
    perform pg_temp.anular(v_venta);
    perform pg_temp.como(pg_temp.u('e1f7'));
    perform restaurante_reabrir_pedido(v_ped);
    perform pg_temp.igual((select jsonb_build_array(status, hotel_stay_id, place_id, room_charged_at, room_charged_by, paid_at)
                             from restaurant_orders where id = v_ped),
                          jsonb_build_array('open', null, pg_temp.u('e131'), null, null, null), 'abierto y sin habitación');

    v_ped := pg_temp.pedir(null, 'room', v);
    perform pg_temp.plato(v_ped, 'e121');
    v_venta := pg_temp.cobrar_pedido(v_ped);
    perform pg_temp.anular(v_venta);
    perform pg_temp.como(pg_temp.u('e1f7'));
    perform restaurante_reabrir_pedido(v_ped);
    perform pg_temp.igual(pg_temp.pedido(v_ped), jsonb_build_array('open', v, null), 'el de servicio al cuarto');
    reset role;
    perform pg_temp.vaciar();
    insert into hot_resultado values ('P6 volver a abrirlo', null);
  exception when others then
    insert into hot_resultado values ('P6 volver a abrirlo', sqlerrm);
  end;
end $$;

-- P7. Anular un plato de un pedido cargado sigue las reglas de siempre (permiso y motivo si ya fue a
--     cocina) y el cobro abierto en recepción deja de valer. El último, sin nada cobrado, deja el
--     pedido cancelado; con partes cobradas, cobrado.
do $$
declare
  v      uuid;
  v_ped  uuid;
  v_cena uuid;
  v_desa uuid;
  v_cerv uuid;
begin
  begin
    perform pg_temp.vaciar();
    set local role authenticated;
    perform pg_temp.como(pg_temp.u('e1f2'));
    v := pg_temp.entrar('e141', 'e161', 1);
    perform pg_temp.como(pg_temp.u('e1f7'));
    v_ped := pg_temp.pedir('e131');
    v_cena := pg_temp.plato(v_ped, 'e121');
    v_desa := pg_temp.plato(v_ped, 'e122');
    v_cerv := pg_temp.plato(v_ped, 'e123', 1, true);
    perform restaurante_cargar_a_habitacion(v_ped, v);
    perform pg_temp.como(pg_temp.u('e1f2'));
    perform hotel_preparar_cobro(v, null);

    perform pg_temp.como(pg_temp.u('e1f7'));
    perform pg_temp.debe_fallar(format('select restaurante_anular_plato(%L, %L)', v_cena, 'Fría'), 'Tu rol no permite anular platos enviados a cocina.');
    perform pg_temp.como(pg_temp.u('e1f1'));
    perform pg_temp.debe_fallar(format('select restaurante_anular_plato(%L, %L)', v_cena, ' '), 'Escribe el motivo de la anulación.');
    perform pg_temp.igual(pg_temp.cobrando(v), true, 'el cobro sigue abierto');
    perform restaurante_anular_plato(v_cena, 'Fría');
    perform pg_temp.igual(pg_temp.cobrando(v), false, 'el cobro abierto ya no vale');
    perform pg_temp.igual(pg_temp.platos(v_ped), '[["Cena", "void", false], ["Cerveza", "pending", false], ["Desayuno", "in_kitchen", true]]'::jsonb,
                          'solo la cena');
    perform pg_temp.igual(pg_temp.pedido(v_ped)->>0, 'room_charged', 'el pedido sigue cargado');
    -- Lo que no ha ido a cocina lo quita la camarera.
    perform pg_temp.como(pg_temp.u('e1f7'));
    perform restaurante_anular_plato(v_cerv, null);
    perform pg_temp.igual(pg_temp.pedido(v_ped)->>0, 'room_charged', 'queda el desayuno');
    perform pg_temp.como(pg_temp.u('e1f1'));
    perform restaurante_anular_plato(v_desa, ' Se arrepintió ');
    perform pg_temp.igual((select jsonb_build_array(status, cancelled_at, cancelled_by, cancel_reason, paid_at) from restaurant_orders where id = v_ped),
                          jsonb_build_array('cancelled', now(), pg_temp.u('e1f1'), 'Se arrepintió', null), 'era lo último: cancelado');

    -- Con la cena ya cobrada en el Restaurante.
    perform pg_temp.como(pg_temp.u('e1f7'));
    v_ped := pg_temp.pedir('e131');
    v_cena := pg_temp.plato(v_ped, 'e121');
    v_desa := pg_temp.plato(v_ped, 'e122');
    perform pg_temp.cobrar_pedido(v_ped, v_cena);
    perform restaurante_cargar_a_habitacion(v_ped, v);
    perform pg_temp.como(pg_temp.u('e1f1'));
    perform pg_temp.debe_fallar(format('select restaurante_anular_plato(%L, %L)', v_cena, 'Fría'),
                                'Ya se cobró una parte de este plato. Anula primero la factura de esa parte.');
    perform restaurante_anular_plato(v_desa, 'Se arrepintió');
    perform pg_temp.igual((select jsonb_build_array(status, paid_at, cancelled_at) from restaurant_orders where id = v_ped),
                          jsonb_build_array('paid', now(), null), 'con una parte cobrada: cobrado');
    reset role;
    perform pg_temp.vaciar();
    insert into hot_resultado values ('P7 anular un plato cargado', null);
  exception when others then
    insert into hot_resultado values ('P7 anular un plato cargado', sqlerrm);
  end;
end $$;

-- P8. Una estadía con un pedido cargado no se anula hasta regresarlo. Uno abierto de servicio al
--     cuarto no la tranca: no es de su cuenta.
do $$
declare
  v     uuid;
  v_ped uuid;
begin
  begin
    perform pg_temp.vaciar();
    set local role authenticated;
    perform pg_temp.como(pg_temp.u('e1f2'));
    v := pg_temp.entrar('e141', 'e161', 1);
    perform pg_temp.como(pg_temp.u('e1f7'));
    perform pg_temp.pedir(null, 'room', v);
    v_ped := pg_temp.cargado('e131', v);
    perform pg_temp.como(pg_temp.u('e1f3'));
    perform pg_temp.debe_fallar(format('select hotel_anular_estadia(%L, %L)', v, 'Error'),
                                'Esta estadía tiene pedidos del Restaurante. Regrésalos primero.');
    perform pg_temp.igual((select status from hotel_stays where id = v), 'in_house', 'sigue en casa');
    perform pg_temp.como(pg_temp.u('e1f7'));
    perform restaurante_regresar_pedido(v_ped);
    perform pg_temp.como(pg_temp.u('e1f3'));
    perform hotel_anular_estadia(v, 'Error');
    perform pg_temp.igual((select status from hotel_stays where id = v), 'void', 'anulada');
    reset role;
    perform pg_temp.vaciar();
    insert into hot_resultado values ('P8 anular una estadía con pedidos', null);
  exception when others then
    insert into hot_resultado values ('P8 anular una estadía con pedidos', sqlerrm);
  end;
end $$;

-- P9. Quién ve qué. A quien toma pedidos le salen las habitaciones ocupadas que aceptan cargos, con
--     el número y el nombre, nada más; a la cocina, solo la habitación de los pedidos que ve. Quién
--     dice «No acepta cargos». Y los permisos de lo nuevo.
do $$
declare
  v       uuid;
  v2      uuid;
  v_ped   uuid;
  v_room  uuid;
  v_venta uuid;
  v_n     int := 0;
  v_sql   text := 'select restaurante_habitaciones(''00000000-0000-0000-0000-00000000e1b1'')';
  f       record;
begin
  begin
    perform pg_temp.vaciar();
    set local role authenticated;
    perform pg_temp.como(pg_temp.u('e1f2'));
    v2 := pg_temp.entrar('e142', 'e161', 1);
    v := pg_temp.entrar('e141', 'e161', 1);
    v_room := pg_temp.entrar('e143', 'e161', 1);
    perform hotel_acepta_cargos(v_room, false);
    perform pg_temp.igual((select accepts_charges from hotel_stays where id = v_room), false, 'no acepta cargos');
    perform pg_temp.debe_fallar(format('select hotel_acepta_cargos(%L, null)', v), 'Di si la habitación acepta cargos.');
    perform pg_temp.como(pg_temp.u('e1f7'));
    perform pg_temp.debe_fallar(format('select hotel_acepta_cargos(%L, false)', v), 'Tu rol no permite cambiar estadías.');
    perform pg_temp.como(pg_temp.u('e1f5'));
    perform pg_temp.debe_fallar(format('select hotel_acepta_cargos(%L, false)', v), 'Estadía no encontrada.');

    perform pg_temp.como(pg_temp.u('e1f7'));
    perform pg_temp.igual((select jsonb_agg(to_jsonb(h)) from restaurante_habitaciones(pg_temp.u('e1b1')) h),
                          jsonb_build_array(jsonb_build_object('stay_id', v, 'room_name', '101', 'guest_name', 'Ana Prueba'),
                                            jsonb_build_object('stay_id', v2, 'room_name', '102', 'guest_name', 'Ana Prueba')),
                          'las que aceptan, en orden y sin más datos');
    perform pg_temp.igual((select count(*)::int from hotel_stays), 0, 'las estadías no las ve');
    perform pg_temp.debe_fallar($q$select restaurante_habitaciones('00000000-0000-0000-0000-00000000e1b2')$q$, 'Sucursal no encontrada.');
    perform pg_temp.modulo('hotel', false);
    perform pg_temp.debe_fallar(v_sql, 'El módulo de Hotel está apagado.');
    perform pg_temp.modulo('hotel', true);
    perform pg_temp.modulo('restaurant', false);
    perform pg_temp.debe_fallar(v_sql, 'El módulo de Restaurante está apagado.');
    perform pg_temp.modulo('restaurant', true);
    v_ped := pg_temp.cargado('e131', v);
    perform pg_temp.pedir('e132');

    perform pg_temp.como(pg_temp.u('e1f8'));
    perform pg_temp.debe_fallar(v_sql, 'Tu rol no permite cargar pedidos a una habitación.');
    perform pg_temp.igual((select jsonb_agg(to_jsonb(h)) from restaurante_habitacion_de_pedidos(array(select id from restaurant_orders)) h),
                          jsonb_build_array(jsonb_build_object('order_id', v_ped, 'room_name', '101')), 'la cocina ve la habitación');
    perform pg_temp.como(pg_temp.u('e1f2'));
    perform pg_temp.debe_fallar(v_sql, 'Tu rol no permite cargar pedidos a una habitación.');
    perform pg_temp.igual((select count(*)::int from restaurante_habitacion_de_pedidos(array[v_ped])), 0, 'recepción no ve pedidos');
    -- Se cambia de habitación: el pedido va con el huésped.
    perform hotel_cambiar_habitacion(v, pg_temp.h104(), null, null, 'Ruido');
    perform pg_temp.como(pg_temp.u('e1f8'));
    perform pg_temp.igual((select room_name from restaurante_habitacion_de_pedidos(array[v_ped])), '104', 'la habitación de ahora');
    perform pg_temp.como(pg_temp.u('e2f1'));
    perform pg_temp.igual((select count(*)::int from restaurante_habitacion_de_pedidos(array[v_ped])), 0, 'ni otra empresa');

    -- El reparto se ve como las ventas, y no lo escribe nadie por la tabla.
    reset role;
    perform pg_temp.como(pg_temp.u('e1f2'));
    v_venta := pg_temp.vender(null, pg_temp.toalla());
    insert into restaurant_room_sales (company_id, branch_id, sale_id, order_id, subtotal, itbis_amount, propina_legal, total) values
      (pg_temp.u('e1a0'), pg_temp.u('e1b1'), v_venta, v_ped, 850, 153, 85, 1088);
    perform pg_temp.debe_fallar(format('insert into restaurant_room_sales (company_id, branch_id, sale_id, order_id, subtotal, itbis_amount, propina_legal, total)
      values (%L, %L, %L, %L, 1, 0, 0, 1)', pg_temp.u('e1a0'), pg_temp.u('e1b1'), v_venta, v_ped), '%restaurant_room_sales_sale_order_uq%');
    set local role authenticated;
    for f in select * from (values ('e1f1', 1), ('e1f2', 1), ('e1f7', 1), ('e1f5', 0), ('e2f1', 0)) x(quien, ve) loop
      perform pg_temp.como(pg_temp.u(f.quien));
      perform pg_temp.igual((select count(*)::int from restaurant_room_sales), f.ve, 'el reparto que ve ' || f.quien);
    end loop;
    perform pg_temp.como(pg_temp.u('e1f1'));
    perform pg_temp.debe_fallar('update restaurant_room_sales set total = 0', '%permission denied%');
    perform pg_temp.debe_fallar('delete from restaurant_room_sales', '%permission denied%');
    perform pg_temp.debe_fallar('insert into restaurant_room_sales (total) values (1)', '%permission denied%');
    reset role;
    perform pg_temp.igual(has_table_privilege('anon', 'public.restaurant_room_sales', 'select, insert, update, delete, truncate'), false, 'anon y el reparto');
    perform pg_temp.igual(has_table_privilege('service_role', 'public.restaurant_room_sales', 'select'), true, 'service_role y el reparto');
    -- Con una llave o restricción única de dos FK, PostgREST la tomaría por tabla puente y los
    -- pedidos con sus ventas responderían 300.
    perform pg_temp.igual((select count(*)::int from pg_constraint
                            where conrelid = 'public.restaurant_room_sales'::regclass and contype in ('p', 'u') and cardinality(conkey) > 1), 0, 'sin llave doble');
    perform pg_temp.igual((select max(n)::int from (select count(*) as n from pg_constraint
                            where conrelid in ('public.restaurant_orders'::regclass, 'public.restaurant_room_sales'::regclass) and contype = 'f'
                            group by conrelid, confrelid) x), 1, 'una sola FK entre dos tablas');

    for f in
      select p.oid, p.oid::regprocedure::text as firma, p.proname like '\_%' as interna, p.proconfig
        from pg_proc p
       where p.pronamespace = 'public'::regnamespace
         and p.proname in ('restaurante_habitaciones', 'restaurante_cargar_a_habitacion', 'restaurante_regresar_pedido', 'restaurante_abrir_pedido',
                           'restaurante_habitacion_de_pedidos', 'hotel_acepta_cargos', '_restaurante_propina', '_restaurante_le_falta', '_restaurante_exigir_hotel',
                           '_restaurante_tomar_estadia')
    loop
      v_n := v_n + 1;
      perform pg_temp.igual(has_function_privilege('anon', f.oid, 'execute'), false, 'anon y ' || f.firma);
      perform pg_temp.igual(has_function_privilege('authenticated', f.oid, 'execute'), not f.interna, 'authenticated y ' || f.firma);
      perform pg_temp.igual(has_function_privilege('service_role', f.oid, 'execute'), not f.interna, 'service_role y ' || f.firma);
      perform pg_temp.igual(coalesce('search_path=public' = any (f.proconfig), false), true, 'search_path de ' || f.firma);
    end loop;
    -- Las diez, y una sola forma de abrir.
    perform pg_temp.igual(v_n, 10, 'funciones nuevas');
    perform pg_temp.vaciar();
    insert into hot_resultado values ('P9 quién ve la habitación', null);
  exception when others then
    insert into hot_resultado values ('P9 quién ve la habitación', sqlerrm);
  end;
end $$;

-- P10. Lo cargado y sin cobrar aparta existencias como un pedido abierto, en el menú del camarero, en
--      el del QR y en las recetas. Al cobrarse, deja de apartar.
do $$
declare
  v     uuid;
  v_ped uuid;
  v_dos uuid;
  v_qr  text;
begin
  begin
    perform pg_temp.vaciar();
    v_qr := (select qr_code from restaurant_places where id = pg_temp.u('e132'));
    set local role authenticated;
    perform pg_temp.como(pg_temp.u('e1f2'));
    v := pg_temp.entrar('e141', 'e161', 1);
    perform pg_temp.como(pg_temp.u('e1f7'));
    v_ped := pg_temp.pedir('e131');
    perform pg_temp.plato(v_ped, 'e123', 2);
    perform pg_temp.plato(v_ped, 'e178');
    perform restaurante_cargar_a_habitacion(v_ped, v);
    v_dos := pg_temp.pedir('e131');
    perform pg_temp.debe_fallar(format('select pg_temp.plato(%L, %L, 2)', v_dos, 'e123'), '«Cerveza» no hay hoy (sin existencia).');
    perform pg_temp.debe_fallar(format('select pg_temp.plato(%L, %L)', v_dos, 'e178'), 'Se acabó «Limón»: quedan 0 und y se necesitan 1 und.');
    perform pg_temp.igual(jsonb_path_exists(restaurante_qr_menu(v_qr), '$.platos[*] ? (@.nombre == "Cerveza")'), true, 'queda una en el QR');
    perform pg_temp.plato(v_dos, 'e123');
    perform pg_temp.igual(jsonb_path_exists(restaurante_qr_menu(v_qr), '$.platos[*] ? (@.nombre == "Cerveza")'), false, 'ya no queda ninguna');

    -- Se regresa y se cobra: bajan de verdad y dejan de estar apartadas.
    perform restaurante_regresar_pedido(v_ped);
    perform pg_temp.cobrar_pedido(v_ped);
    perform pg_temp.igual((select stock from products where id = pg_temp.u('e123')), 1::numeric, 'queda la del otro pedido');
    perform pg_temp.debe_fallar(format('select pg_temp.plato(%L, %L)', v_dos, 'e123'), '«Cerveza» no hay hoy (sin existencia).');
    reset role;
    update products set stock = 3 where id = pg_temp.u('e123');
    update products set stock = 1 where id = pg_temp.u('e177');
    perform pg_temp.vaciar();
    insert into hot_resultado values ('P10 lo cargado aparta existencias', null);
  exception when others then
    insert into hot_resultado values ('P10 lo cargado aparta existencias', sqlerrm);
  end;
end $$;

-- P11. Quien pidió por el QR de su mesa sigue viendo el pedido cargado hasta que se le entregue todo,
--      como uno cobrado (y como ese, no el de anteayer). La mesa ya es de otra cuenta: lo que se pida
--      ahora por el QR abre una nueva.
do $$
declare
  v       uuid;
  v_ped   uuid;
  v_nuevo uuid;
  v_qr    text;
  v_req   uuid;
  v_visto jsonb;
begin
  begin
    perform pg_temp.vaciar();
    v_qr := (select qr_code from restaurant_places where id = pg_temp.u('e131'));
    set local role authenticated;
    perform pg_temp.como(pg_temp.u('e1f2'));
    v := pg_temp.entrar('e141', 'e161', 1);
    perform pg_temp.como(pg_temp.u('e1f7'));
    v_ped := pg_temp.cargado('e131', v);
    v_visto := restaurante_qr_estado(v_qr, 'telefono-de-prueba')->'pedido';
    perform pg_temp.igual(v_visto, jsonb_build_object('numero', (select number from restaurant_orders where id = v_ped),
                            'platos', '[{"nombre": "Cena", "cantidad": 1, "estado": "in_kitchen"}]'::jsonb), 'lo ve en cocina');
    reset role;
    update restaurant_orders set business_date = business_date - 2 where id = v_ped;
    perform pg_temp.igual(restaurante_qr_estado(v_qr, 'telefono-de-prueba')->'pedido', 'null'::jsonb, 'uno de anteayer, no');
    update restaurant_orders set business_date = business_date + 2 where id = v_ped;

    v_req := restaurante_qr_enviar(v_qr, 'telefono-de-prueba', 'order',
                                   jsonb_build_array(jsonb_build_object('productId', pg_temp.u('e122'), 'cantidad', 1)), null, null);
    set local role authenticated;
    v_nuevo := restaurante_qr_aceptar(v_req);
    perform pg_temp.igual(v_nuevo <> v_ped, true, 'otra cuenta');
    perform pg_temp.igual(pg_temp.pedido(v_nuevo), jsonb_build_array('open', null, pg_temp.u('e131')), 'en la misma mesa');
    perform pg_temp.igual(pg_temp.platos(v_ped), '[["Cena", "in_kitchen", true]]'::jsonb, 'al cargado no le entró nada');

    perform pg_temp.como(pg_temp.u('e1f8'));
    perform restaurante_marcar_listo(t.id) from restaurant_kitchen_tickets t where t.order_id = v_ped;
    perform pg_temp.como(pg_temp.u('e1f7'));
    perform restaurante_entregar(array(select id from restaurant_order_items where order_id = v_ped));
    perform pg_temp.igual((select jsonb_agg(p->'nombre') from jsonb_array_elements(restaurante_qr_estado(v_qr, 'telefono-de-prueba')->'pedido'->'platos') p),
                          '["Desayuno"]'::jsonb, 'entregado, ya no sale');
    reset role;
    perform pg_temp.vaciar();
    insert into hot_resultado values ('P11 el QR de la mesa', null);
  exception when others then
    insert into hot_resultado values ('P11 el QR de la mesa', sqlerrm);
  end;
end $$;

-- P12. El 10 % de un pedido, como lo dice una línea: según el ajuste, su tipo y si se quitó.
do $$
declare
  v     uuid;
  v_ped uuid;
  c     record;
begin
  begin
    perform pg_temp.vaciar();
    set local role authenticated;
    perform pg_temp.como(pg_temp.u('e1f2'));
    v := pg_temp.entrar('e141', 'e161', 1);
    perform pg_temp.como(pg_temp.u('e1f7'));
    v_ped := pg_temp.pedir(null, 'room', v);
    reset role;
    for c in
      select * from (values
        (false, '{table,room}', false, false, 'no'),
        (true, '{table,room}', false, false, 'aparte'),
        (true, '{table,room}', true, false, 'incluida'),
        (true, '{table}', false, false, 'no'),
        (true, '{table,room}', false, true, 'no')
      ) x(encendido, tipos, incluido, quitado, lleva)
    loop
      update restaurant_settings set tip_enabled = c.encendido, tip_order_types = c.tipos::text[], tip_included = c.incluido
       where branch_id = pg_temp.u('e1b1');
      update restaurant_orders set tip_waived = c.quitado where id = v_ped;
      perform pg_temp.igual(_restaurante_propina(v_ped), c.lleva, c::text);
    end loop;
    -- Una sucursal sin ajustes guardados.
    delete from restaurant_settings where branch_id = pg_temp.u('e1b1');
    perform pg_temp.igual(_restaurante_propina(v_ped), 'no', 'sin ajustes');
    raise exception 'deshacer';
  exception when others then
    insert into hot_resultado values ('P12 el 10 % del pedido', nullif(sqlerrm, 'deshacer'));
  end;
end $$;

-- P13. Borrar la empresa sigue pasando con un pedido cargado y con el reparto de una factura. Se
--      deshace aquí mismo, como en C18.
do $$
declare
  v     uuid;
  v_ped uuid;
begin
  begin
    perform pg_temp.vaciar();
    set local role authenticated;
    perform pg_temp.como(pg_temp.u('e1f2'));
    v := pg_temp.entrar('e141', 'e161', 1);
    perform pg_temp.como(pg_temp.u('e1f7'));
    v_ped := pg_temp.cargado('e131', v);
    perform pg_temp.como(pg_temp.u('e1f2'));
    reset role;
    perform pg_temp.cobrar(v);
    perform pg_temp.igual((select count(*)::int from restaurant_room_sales where order_id = v_ped), 1, 'el reparto que se va a borrar');
    perform set_config('request.jwt.claims', '', true);
    delete from credit_notes where company_id = pg_temp.u('e1a0');
    delete from recipe_items where company_id = pg_temp.u('e1a0');
    insert into auth.users (id, instance_id, aud, role, email, raw_user_meta_data, raw_app_meta_data, created_at, updated_at) values
      (pg_temp.u('e2f2'), '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
       'hotel-super@prueba.invalid', '{"name":"Sol Súper"}', '{}', now(), now());
    update profiles set is_super_admin = true where id = pg_temp.u('e2f2');
    perform pg_temp.como(pg_temp.u('e2f2'));
    perform delete_company_cascade(pg_temp.u('e1a0'));
    perform pg_temp.igual((select (select count(*) from restaurant_orders where company_id = pg_temp.u('e1a0'))
                                  + (select count(*) from restaurant_room_sales where company_id = pg_temp.u('e1a0'))
                                  + (select count(*) from hotel_stays where company_id = pg_temp.u('e1a0'))), 0::bigint, 'no queda nada');
    raise exception 'deshacer';
  exception when others then
    insert into hot_resultado values ('P13 borrar la empresa con pedidos', nullif(sqlerrm, 'deshacer'));
  end;
end $$;

-- ---------------------------------------------------------------------------
-- La cuenta de la habitación con sus pedidos (Q*, entrega 3, Task B2, 20261228110000)
-- ---------------------------------------------------------------------------

-- Usan los datos y ayudantes de los P*. Cada caso termina con 'deshacer': lo suyo (ajustes,
-- existencias, ventas) se revierte ahí mismo y el siguiente empieza como antes de él.

-- El 10 % de ley de los pedidos y el de la habitación en …e1b1 (no, aparte o incluida), y si sus
-- precios traen el ITBIS.
create function pg_temp.diez(p_pedidos text, p_habitacion text, p_itbis_incluido boolean default false) returns void
language plpgsql security definer set search_path = public as $$
begin
  update restaurant_settings set tip_enabled = p_pedidos <> 'no', tip_included = p_pedidos = 'incluida', tip_order_types = '{table,counter,room}'
   where branch_id = pg_temp.u('e1b1');
  update hotel_settings set tip_mode = case p_habitacion when 'no' then 'none' else p_habitacion end where branch_id = pg_temp.u('e1b1');
  update branches set itbis_included = p_itbis_incluido where id = pg_temp.u('e1b1');
end $$;

-- Otro pedido en …e1b1, sin mesa, con estos platos de a uno, cargado a esa estadía. Lo hace la camarera.
create function pg_temp.cargar(p_stay uuid, variadic p_productos text[]) returns uuid language plpgsql as $$
declare v uuid;
begin
  perform pg_temp.como(pg_temp.u('e1f7'));
  v := pg_temp.pedir(null, 'counter');
  perform pg_temp.plato(v, x) from unnest(p_productos) x;
  perform restaurante_cargar_a_habitacion(v, p_stay);
  return v;
end $$;

-- El plato de ese producto en ese pedido.
create function pg_temp.su_plato(p_pedido uuid, p_producto text) returns uuid
language plpgsql security definer set search_path = public as $$
begin
  return (select id from restaurant_order_items where order_id = p_pedido and product_id = pg_temp.u(p_producto));
end $$;

-- Lo que esa venta cobró de cada pedido: [[subtotal, ITBIS, 10 %, total], …], de más a menos.
create function pg_temp.reparto(p_venta uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
begin
  return (select coalesce(jsonb_agg(jsonb_build_array(subtotal, itbis_amount, propina_legal, total) order by total desc), '[]'::jsonb)
            from restaurant_room_sales where sale_id = p_venta);
end $$;

-- Lo que no cuadra en el reparto de una venta, por columna: los pedidos y la habitación (lo que resta) suman
-- la venta sin partes negativas; sin líneas de la habitación, a ella no le toca nada; lo devuelto de cada
-- uno va de 0 a lo suyo, y devuelta la venta completa, es todo lo suyo.
create function pg_temp.descuadres(p_venta uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
begin
  return (
    select coalesce(jsonb_agg(jsonb_build_array(c.col, c.venta, x.suyo, c.devuelto, x.devuelto)), '[]'::jsonb)
      from sales s
      cross join lateral (values ('subtotal', s.subtotal, s.returned_subtotal), ('itbis', s.itbis_amount, s.returned_itbis),
                                 ('propina', s.propina_legal, s.returned_propina), ('total', s.total, s.returned_total)) c(col, venta, devuelto)
      cross join lateral (
        select sum(v.suyo) as suyo, sum(v.devuelto) as devuelto, bool_or(v.suyo < 0 or v.devuelto < 0 or v.devuelto > v.suyo) as mal
          from restaurant_room_sales r
          cross join lateral (values ('subtotal', r.subtotal, r.returned_subtotal), ('itbis', r.itbis_amount, r.returned_itbis),
                                     ('propina', r.propina_legal, r.returned_propina), ('total', r.total, r.returned_total)) v(col, suyo, devuelto)
         where r.sale_id = s.id and v.col = c.col) x
      cross join lateral (
        select bool_or(i.restaurant_item_id is null) as con_habitacion, bool_and(i.returned_quantity = i.quantity) as devuelta
          from sale_items i where i.sale_id = s.id) l
     where s.id = p_venta
       and (x.mal or x.suyo > c.venta or c.devuelto - x.devuelto not between 0 and c.venta - x.suyo
            or (not l.con_habitacion and x.suyo <> c.venta) or (l.devuelta and x.devuelto <> x.suyo)));
end $$;

-- Si alguien tomó la fila de ese plato (`for update` o una llave foránea) desde que se creó.
create function pg_temp.tomado(p_plato uuid) returns boolean
language sql security definer set search_path = public as $$
  select xmax::text <> '0' from restaurant_order_items where id = p_plato;
$$;

-- Lo que se dio por perdido en la estadía.
create function pg_temp.perdido(p_stay uuid) returns numeric
language plpgsql security definer set search_path = public as $$
begin
  return (select unpaid_amount from hotel_stays where id = p_stay);
end $$;

-- Q1. La cuenta del diseño: dos noches (3,600) y dos pedidos de 850 y 400, con el 10 % en las mesas y
--     no en la habitación. Una sola venta de 5,848.00, el 10 % solo en los pedidos, los dos quedan
--     cobrados con la comisión de su camarero, y se guarda lo que la factura cobró de cada uno.
do $$
declare
  v       uuid;
  v_a     uuid;
  v_b     uuid;
  v_ia    uuid;
  v_ib    uuid;
  v_venta uuid;
  v_pend  jsonb;
  v_items jsonb;
begin
  begin
    perform pg_temp.vaciar();
    perform pg_temp.diez('aparte', 'no');
    update products set itbis = true where id in (pg_temp.u('e121'), pg_temp.u('e122'));
    update restaurant_settings set waiter_commission = true where branch_id = pg_temp.u('e1b1');
    insert into restaurant_staff (id, company_id, branch_id, name, commission_rate) values
      (pg_temp.u('e1c1'), pg_temp.u('e1a0'), pg_temp.u('e1b1'), 'Mesera', 8), (pg_temp.u('e1c2'), pg_temp.u('e1a0'), pg_temp.u('e1b1'), 'Mesero', 5);
    set local role authenticated;
    perform pg_temp.como(pg_temp.u('e1f2'));
    v := pg_temp.entrar('e141', 'e161', 2);
    perform pg_temp.fechar(v, '2099-12-30 15:00', '2100-01-01 13:00');
    perform pg_temp.como(pg_temp.u('e1f7'));
    v_a := pg_temp.pedir('e131');
    v_ia := pg_temp.plato(v_a, 'e121');
    perform restaurante_cambiar_camarero(v_a, pg_temp.u('e1c1'));
    v_b := pg_temp.pedir('e132');
    v_ib := pg_temp.plato(v_b, 'e122');
    perform restaurante_cambiar_camarero(v_b, pg_temp.u('e1c2'));
    -- Se cargan al revés: la cuenta los lleva en el orden en que se pidieron.
    perform restaurante_cargar_a_habitacion(v_b, v);
    perform restaurante_cargar_a_habitacion(v_a, v);

    perform pg_temp.como(pg_temp.u('e1f2'));
    v_pend := (select jsonb_build_array(
        jsonb_build_object('chargeId', c.id, 'itemId', null, 'orderId', null, 'kind', 'lodging', 'productId', c.product_id,
                           'name', 'Habitación 101 · Noche (30 de dic. al 1 de ene.)', 'quantity', 2, 'unitPrice', 1800, 'itbis', true, 'propina', 'no'),
        jsonb_build_object('chargeId', null, 'itemId', v_ia, 'orderId', v_a, 'kind', 'dish', 'productId', pg_temp.u('e121'),
                           'name', 'Cena', 'quantity', 1, 'unitPrice', 850, 'itbis', true, 'propina', 'aparte'),
        jsonb_build_object('chargeId', null, 'itemId', v_ib, 'orderId', v_b, 'kind', 'dish', 'productId', pg_temp.u('e122'),
                           'name', 'Desayuno', 'quantity', 1, 'unitPrice', 400, 'itbis', true, 'propina', 'aparte'))
      from hotel_charges c where c.stay_id = v);
    perform pg_temp.igual(hotel_preparar_cobro(v, null), v_pend, 'lo que se va a cobrar');
    perform pg_temp.igual(hotel_cuenta(v) - 'charges' - 'overdueMinutes', jsonb_build_object(
      'pending', v_pend, 'pendingTotal', 4850, 'overpaid', 0, 'openOrders', '[]'::jsonb,
      'orders', jsonb_build_array(
        jsonb_build_object('id', v_a, 'number', 1, 'at', now(), 'status', 'room_charged',
                           'items', '[{"name": "Cena", "quantity": 1, "unitPrice": 850, "paid": 0, "void": false}]'::jsonb),
        jsonb_build_object('id', v_b, 'number', 2, 'at', now(), 'status', 'room_charged',
                           'items', '[{"name": "Desayuno", "quantity": 1, "unitPrice": 400, "paid": 0, "void": false}]'::jsonb))), 'la cuenta');
    perform pg_temp.igual(pg_temp.en_mapa(v), '[4850, false]'::jsonb, 'en el mapa');

    v_items := pg_temp.lineas(v_pend);
    -- El 10 % de toda la cuenta, o de ninguna línea, no es el de esta.
    perform pg_temp.debe_fallar(format('select pg_temp.vender(%L, %L, null, %L)', v, v_items, pg_temp.con_propina(4850, 873, 485)),
                                'El 10 % de ley de esta cuenta no cuadra. Vuelve a abrir el cobro desde Hotel.');
    perform pg_temp.debe_fallar(format('select pg_temp.vender(%L, %L, null, %L)', v, v_items, pg_temp.con_propina(4850, 873, 0)),
                                'El 10 % de ley de esta cuenta no cuadra. Vuelve a abrir el cobro desde Hotel.');
    v_venta := pg_temp.vender(v, v_items, null, pg_temp.con_propina(4850, 873, 125));

    perform pg_temp.igual((select jsonb_build_array(hotel_stay_id, restaurant_order_id, subtotal, itbis_amount, propina_legal, total)
                             from sales where id = v_venta), jsonb_build_array(v, null, 4850, 873, 125, 5848), 'la venta');
    perform pg_temp.igual((select jsonb_agg(jsonb_build_array(product_name, restaurant_item_id, propina) order by quantity * price desc)
                             from sale_items where sale_id = v_venta and restaurant_item_id is not null),
                          jsonb_build_array(jsonb_build_array('Cena', v_ia, 'aparte'), jsonb_build_array('Desayuno', v_ib, 'aparte')), 'los platos');
    perform pg_temp.igual(pg_temp.propinas(v_venta), '["no", "aparte", "aparte"]'::jsonb, 'el 10 % de cada línea');
    reset role;
    perform pg_temp.igual((select jsonb_agg(jsonb_build_array(status, hotel_stay_id, paid_at, commission_rate) order by number)
                             from restaurant_orders where id in (v_a, v_b)),
                          jsonb_build_array(jsonb_build_array('paid', v, now(), 8), jsonb_build_array('paid', v, now(), 5)), 'los pedidos');
    perform pg_temp.igual((select jsonb_agg(jsonb_build_array(order_id, subtotal, itbis_amount, propina_legal, total,
                                                              returned_subtotal, returned_itbis, returned_propina, returned_total) order by total desc)
                             from restaurant_room_sales where sale_id = v_venta),
                          jsonb_build_array(jsonb_build_array(v_a, 850, 153, 85, 1088, 0, 0, 0, 0), jsonb_build_array(v_b, 400, 72, 40, 512, 0, 0, 0, 0)),
                          'lo de cada pedido');

    set local role authenticated;
    perform pg_temp.como(pg_temp.u('e1f2'));
    perform pg_temp.igual(hotel_cuenta(v) - 'charges' - 'overdueMinutes', jsonb_build_object(
      'pending', '[]'::jsonb, 'pendingTotal', 0, 'overpaid', 0, 'openOrders', '[]'::jsonb,
      'orders', jsonb_build_array(
        jsonb_build_object('id', v_a, 'number', 1, 'at', now(), 'status', 'paid',
                           'items', '[{"name": "Cena", "quantity": 1, "unitPrice": 850, "paid": 1, "void": false}]'::jsonb),
        jsonb_build_object('id', v_b, 'number', 2, 'at', now(), 'status', 'paid',
                           'items', '[{"name": "Desayuno", "quantity": 1, "unitPrice": 400, "paid": 1, "void": false}]'::jsonb))), 'pagada');
    perform pg_temp.debe_fallar(format('select hotel_preparar_cobro(%L, null)', v), 'No hay nada por cobrar en esta habitación.');
    perform hotel_dar_salida(v);
    raise exception 'deshacer';
  exception when others then
    insert into hot_resultado values ('Q1 todo en una factura', nullif(sqlerrm, 'deshacer'));
  end;
end $$;

-- Q2. Los ingredientes de cada plato bajan una vez, y un plato que ya se comieron se cobra aunque el
--     inventario diga que no hay. La misma cerveza agregada en el POS, o en un pedido sin habitación,
--     sigue sin entrar.
do $$
declare
  v        uuid;
  v_ped    uuid;
  v_suelto uuid;
  v_venta  uuid;
  v_items  jsonb;
begin
  begin
    perform pg_temp.vaciar();
    update products set stock = 4 where id = pg_temp.u('e123');
    set local role authenticated;
    perform pg_temp.como(pg_temp.u('e1f2'));
    v := pg_temp.entrar('e141', 'e161', 1);
    v_ped := pg_temp.cargar(v, 'e123', 'e123', 'e178');
    v_suelto := pg_temp.pedir('e131');
    perform pg_temp.plato(v_suelto, 'e123', 2);
    reset role;
    perform pg_temp.igual((select stock from products where id = pg_temp.u('e177')), 1::numeric, 'cargar no baja el limón');
    -- Un conteo mal hecho.
    update products set stock = 0 where id = pg_temp.u('e177');
    update products set stock = 1 where id = pg_temp.u('e123');
    set local role authenticated;
    perform pg_temp.como(pg_temp.u('e1f2'));
    v_items := pg_temp.lineas(hotel_preparar_cobro(v, null));
    perform pg_temp.debe_fallar(format('select pg_temp.vender(%L, %L)', v, v_items || jsonb_build_array(jsonb_build_object(
      'product_id', pg_temp.u('e123'), 'product_name', 'Cerveza', 'quantity', 1, 'price', 150, 'itbis', false, 'unit', 'und'))),
      'Stock insuficiente para completar la venta.');
    -- Sin habitación, un plato sin existencias tampoco entra, como siempre.
    perform pg_temp.como(pg_temp.u('e1f7'));
    perform pg_temp.debe_fallar(format('select pg_temp.cobrar_pedido(%L)', v_suelto), 'Stock insuficiente para completar la venta.');
    perform pg_temp.como(pg_temp.u('e1f2'));
    v_venta := pg_temp.vender(v, v_items);
    reset role;
    perform pg_temp.igual((select jsonb_object_agg(name, stock) from products where id in (pg_temp.u('e123'), pg_temp.u('e177'))),
                          '{"Cerveza": -1, "Limón": -1}'::jsonb, 'cada cosa bajó una vez');
    perform pg_temp.igual((select jsonb_agg(jsonb_build_array(g.ingredient_id, g.quantity)) from sale_item_ingredients g
                             join sale_items i on i.id = g.sale_item_id where i.sale_id = v_venta),
                          jsonb_build_array(jsonb_build_array(pg_temp.u('e177'), 1)), 'el limón de la limonada');
    raise exception 'deshacer';
  exception when others then
    insert into hot_resultado values ('Q2 las existencias de los platos', nullif(sqlerrm, 'deshacer'));
  end;
end $$;

-- Q3. Un pedido con partes ya cobradas en el Restaurante trae solo lo que falta. El precio de un plato
--     puede venir rebajado (descuento del cliente), como el de un producto: se reparte lo cobrado.
do $$
declare
  v       uuid;
  v_ped   uuid;
  v_cena  uuid;
  v_desa  uuid;
  v_venta uuid;
  v_items jsonb;
begin
  begin
    perform pg_temp.vaciar();
    set local role authenticated;
    perform pg_temp.como(pg_temp.u('e1f2'));
    v := pg_temp.entrar('e141', 'e161', 1);
    perform pg_temp.como(pg_temp.u('e1f7'));
    v_ped := pg_temp.pedir('e131');
    v_cena := pg_temp.plato(v_ped, 'e121');
    v_desa := pg_temp.plato(v_ped, 'e122', 3);
    perform restaurante_preparar_parte(v_ped, jsonb_build_array(jsonb_build_object('item_id', v_cena, 'quantity', 1),
                                                                jsonb_build_object('item_id', v_desa, 'quantity', 1)));
    perform pg_temp.vender(null, (select jsonb_agg(l || '{"quantity": 1}') from jsonb_array_elements(pg_temp.lineas_pedido(v_ped)) l), null,
                           jsonb_build_object('restaurant_order_id', v_ped));
    perform restaurante_cargar_a_habitacion(v_ped, v);
    perform pg_temp.como(pg_temp.u('e1f2'));
    perform pg_temp.igual((select jsonb_agg(f) from jsonb_array_elements(pg_temp.faltan(v)) f where f->>0 not like 'Habitación%'),
                          '[["Desayuno", 2, 400]]'::jsonb, 'solo lo que falta');
    perform pg_temp.igual(pg_temp.debe(v), '[2600, 0]'::jsonb, 'por cobrar');
    perform pg_temp.igual((select jsonb_agg(jsonb_build_array(i->'name', i->'quantity', i->'paid') order by i->>'name')
                             from jsonb_array_elements(hotel_cuenta(v)->'orders'->0->'items') i),
                          '[["Cena", 1, 1], ["Desayuno", 3, 1]]'::jsonb, 'la cuenta dice lo ya pagado');

    v_items := (select jsonb_agg(case when l->'restaurant_item_id' = 'null'::jsonb then l else l || '{"custom_price": 360}' end)
                  from jsonb_array_elements(pg_temp.lineas(hotel_preparar_cobro(v, null))) l);
    v_venta := pg_temp.vender(v, v_items);
    perform pg_temp.igual((select total from sales where id = v_venta), 2520::numeric, 'la venta, con el descuento');
    perform pg_temp.igual(pg_temp.reparto(v_venta), '[[720, 0, 0, 720]]'::jsonb, 'del pedido, lo que cobró esta factura');
    perform pg_temp.igual(pg_temp.pedido(v_ped)->>0, 'paid', 'cobrado');
    perform pg_temp.como(pg_temp.u('e1f2'));
    perform pg_temp.igual(pg_temp.debe(v), '[0, 0]'::jsonb, 'nada por cobrar');
    raise exception 'deshacer';
  exception when others then
    insert into hot_resultado values ('Q3 un pedido con partes cobradas', nullif(sqlerrm, 'deshacer'));
  end;
end $$;

-- Q4. Cobrar por separado: un pedido se marca entero, y lo demás sigue por cobrar. Mientras quede uno,
--     no se da la salida y la habitación sigue saliendo por cobrar, aunque las noches estén pagadas.
do $$
declare
  v       uuid;
  v_otra  uuid;
  v_a     uuid;
  v_b     uuid;
  v_ajeno uuid;
  v_venta uuid;
begin
  begin
    perform pg_temp.vaciar();
    set local role authenticated;
    perform pg_temp.como(pg_temp.u('e1f2'));
    v := pg_temp.entrar('e141', 'e161', 1);
    v_otra := pg_temp.entrar('e142', 'e161', 1);
    v_a := pg_temp.cargar(v, 'e121');
    v_b := pg_temp.cargar(v, 'e122', 'e123');
    v_ajeno := pg_temp.cargar(v_otra, 'e121');

    perform pg_temp.como(pg_temp.u('e1f2'));
    perform pg_temp.debe_fallar(format('select hotel_preparar_cobro(%L, %L)', v, array[v_ajeno]), 'No hay nada por cobrar en esta habitación.');
    v_venta := pg_temp.cobrar(v, array[v_b, v_ajeno]);
    perform pg_temp.igual((select jsonb_agg(product_name order by price desc) from sale_items where sale_id = v_venta), '["Desayuno", "Cerveza"]'::jsonb,
                          'el pedido entero, y nada más');
    perform pg_temp.igual(jsonb_build_array(pg_temp.pedido(v_a)->0, pg_temp.pedido(v_b)->0, pg_temp.pedido(v_ajeno)->0),
                          '["room_charged", "paid", "room_charged"]'::jsonb, 'solo ese quedó cobrado');
    perform pg_temp.igual(pg_temp.debe(v), '[2650, 0]'::jsonb, 'faltan la noche y el otro');

    perform pg_temp.cobrar(v, array[pg_temp.cargo(v, 'lodging')]);
    perform pg_temp.igual(pg_temp.faltan(v), '[["Cena", 1, 850]]'::jsonb, 'falta el otro pedido');
    perform pg_temp.igual(pg_temp.en_mapa(v), '[850, false]'::jsonb, 'y en el mapa');
    perform pg_temp.debe_fallar(format('select hotel_dar_salida(%L)', v), 'Falta por cobrar en la habitación 101.');
    perform pg_temp.cobrar(v);
    perform pg_temp.igual((select jsonb_agg(o->'status') from jsonb_array_elements(hotel_cuenta(v)->'orders') o), '["paid", "paid"]'::jsonb,
                          'los dos, pagados con la habitación');
    perform hotel_dar_salida(v);
    raise exception 'deshacer';
  exception when others then
    insert into hot_resultado values ('Q4 cobrar por separado', nullif(sqlerrm, 'deshacer'));
  end;
end $$;

-- Q5. Con el cobro abierto, si se anula un plato, se regresa el pedido, se carga otro o cambia el 10 %
--     (el de los pedidos o el de la habitación), la venta no entra y no gasta comprobante.
do $$
declare
  v       uuid;
  v_ped   uuid;
  v_venta uuid;
  v_items jsonb;
  v_datos jsonb := pg_temp.con_propina(3050, 324, 305) || '{"ncf_requested": true}'::jsonb;
  v_que   text;
begin
  begin
    perform pg_temp.vaciar();
    perform pg_temp.diez('aparte', 'aparte');
    update companies set is_formalized = true, ncf_enabled = true where id = pg_temp.u('e1a0');
    update platform_settings set ncf_b_fecha_corte = company_today(pg_temp.u('e1a0')) + 30;
    delete from ncf_sequences where company_id = pg_temp.u('e1a0');
    insert into ncf_sequences (company_id, tipo, prefix, range_from, range_to, current_val, active, electronica) values
      (pg_temp.u('e1a0'), 'consumer', 'B02', 1, 100, 1, true, false);
    set local role authenticated;
    perform pg_temp.como(pg_temp.u('e1f2'));
    v := pg_temp.entrar('e141', 'e161', 1);
    v_ped := pg_temp.cargar(v, 'e121', 'e122');

    foreach v_que in array array['anular', 'regresar', 'cargar', 'pedidos', 'habitacion'] loop
      perform pg_temp.como(pg_temp.u('e1f2'));
      v_items := pg_temp.lineas(hotel_preparar_cobro(v, null));
      begin
        perform pg_temp.como(pg_temp.u('e1f1'));
        if v_que = 'anular' then perform restaurante_anular_plato(pg_temp.su_plato(v_ped, 'e122'), 'Frío');
        elsif v_que = 'regresar' then perform restaurante_regresar_pedido(v_ped);
        elsif v_que = 'cargar' then perform pg_temp.cargar(v, 'e123');
        elsif v_que = 'pedidos' then perform pg_temp.diez('no', 'aparte');
        else perform pg_temp.diez('aparte', 'no');
        end if;
        perform pg_temp.como(pg_temp.u('e1f2'));
        perform pg_temp.debe_fallar(format('select pg_temp.vender(%L, %L, null, %L)', v, v_items, v_datos),
                                    'La cuenta de la habitación cambió. Vuelve a abrir el cobro desde Hotel.');
        raise exception 'deshacer';
      exception when others then
        perform pg_temp.igual(sqlerrm, 'deshacer', v_que);
      end;
    end loop;
    reset role;
    perform pg_temp.igual((select current_val::int from ncf_sequences where company_id = pg_temp.u('e1a0')), 1, 'ningún número gastado');
    set local role authenticated;
    perform pg_temp.como(pg_temp.u('e1f2'));
    v_venta := pg_temp.vender(v, pg_temp.lineas(hotel_preparar_cobro(v, null)), null, v_datos);
    perform pg_temp.igual((select jsonb_build_array(ncf, total) from sales where id = v_venta), '["B0200000001", 3679]'::jsonb,
                          'sin cambios, entra con el primero');
    raise exception 'deshacer';
  exception when others then
    insert into hot_resultado values ('Q5 la cuenta cambió con el cobro abierto', nullif(sqlerrm, 'deshacer'));
  end;
end $$;

-- Q6. No entra un plato que no es de lo que se abrió a cobrar: de un pedido de otra habitación o sin
--     cargar, repetido, de más, con otro artículo o con el pedido a medias. Y sin habitación, ninguno.
--     Aunque lo apuntado también esté mal (cambió lo cobrado en el Restaurante), el pedido manda.
do $$
declare
  v        uuid;
  v_otra   uuid;
  v_ped    uuid;
  v_ajeno  uuid;
  v_suelto uuid;
  v_pend   jsonb;
  v_items  jsonb;
  v_otro   jsonb;
  v_venta  uuid;
  v_cambio text := 'La cuenta de la habitación cambió. Vuelve a abrir el cobro desde Hotel.';
  c        record;
begin
  begin
    perform pg_temp.vaciar();
    set local role authenticated;
    perform pg_temp.como(pg_temp.u('e1f2'));
    v := pg_temp.entrar('e141', 'e161', 1);
    v_otra := pg_temp.entrar('e142', 'e161', 1);
    v_ped := pg_temp.cargar(v, 'e121', 'e122');
    v_ajeno := pg_temp.cargar(v_otra, 'e121');
    v_suelto := pg_temp.pedir('e131');
    perform pg_temp.plato(v_suelto, 'e121');
    perform pg_temp.como(pg_temp.u('e1f2'));
    v_pend := (select jsonb_agg(l order by l->>'name') from jsonb_array_elements(hotel_preparar_cobro(v, array[v_ped])) l);
    v_items := pg_temp.lineas(v_pend);
    v_otro := v_items->0; -- la cena
    for c in
      select * from (values
        ('de otra habitación', v_items || jsonb_set(v_otro, '{restaurant_item_id}', to_jsonb(pg_temp.su_plato(v_ajeno, 'e121')))),
        ('en vez del suyo', jsonb_set(v_items, '{0,restaurant_item_id}', to_jsonb(pg_temp.su_plato(v_ajeno, 'e121')))),
        ('sin cargar', v_items || jsonb_set(v_otro, '{restaurant_item_id}', to_jsonb(pg_temp.su_plato(v_suelto, 'e121')))),
        ('repetido', v_items || v_otro),
        ('de más', jsonb_set(v_items, '{0,quantity}', '2')),
        ('de menos', jsonb_set(v_items, '{0,quantity}', '0.5')),
        ('a medias', v_items - 0),
        ('otro artículo', jsonb_set(v_items, '{0,product_id}', to_jsonb(pg_temp.u('e122'))))
      ) x(que, items)
    loop
      begin
        perform pg_temp.debe_fallar(format('select pg_temp.vender(%L, %L)', v, c.items), v_cambio);
      exception when others then
        raise exception '%: %', c.que, sqlerrm;
      end;
    end loop;
    perform pg_temp.debe_fallar(format('select pg_temp.vender(null, %L)', v_items), 'Una línea de Restaurante necesita su pedido.');
    perform pg_temp.debe_fallar(format('select pg_temp.vender(null, %L, null, %L)', v_items, jsonb_build_object('restaurant_order_id', v_ped)),
                                'El pedido #% está cargado a una habitación: se cobra con la cuenta de la habitación.');

    -- Lo apuntado y la venta dicen lo mismo, y el pedido no.
    for c in
      select * from (values
        ('a medias', v_pend - 1),
        ('repetido', v_pend || (v_pend->0)),
        ('de otra habitación', v_pend || jsonb_set(v_pend->0, '{itemId}', to_jsonb(pg_temp.su_plato(v_ajeno, 'e121')))),
        ('sin cargar', v_pend || jsonb_set(v_pend->0, '{itemId}', to_jsonb(pg_temp.su_plato(v_suelto, 'e121'))))
      ) x(que, pend)
    loop
      reset role;
      update hotel_stays set charging = c.pend where id = v;
      set local role authenticated;
      begin
        perform pg_temp.debe_fallar(format('select pg_temp.vender(%L, %L)', v, pg_temp.lineas(c.pend)), v_cambio);
      exception when others then
        raise exception 'apuntado %: %', c.que, sqlerrm;
      end;
    end loop;

    -- Con el cobro abierto, se anula en Movimientos la parte que se había cobrado en el Restaurante.
    perform pg_temp.como(pg_temp.u('e1f7'));
    perform restaurante_regresar_pedido(v_ped);
    v_venta := pg_temp.cobrar_pedido(v_ped, pg_temp.su_plato(v_ped, 'e121'));
    perform restaurante_cargar_a_habitacion(v_ped, v);
    perform pg_temp.como(pg_temp.u('e1f2'));
    v_items := pg_temp.lineas(hotel_preparar_cobro(v, array[v_ped]));
    perform pg_temp.anular(v_venta);
    perform pg_temp.como(pg_temp.u('e1f2'));
    perform pg_temp.debe_fallar(format('select pg_temp.vender(%L, %L)', v, v_items), v_cambio);
    v_venta := pg_temp.cobrar(v, array[v_ped]);
    perform pg_temp.igual((select total from sales where id = v_venta), 1250::numeric, 'abierto otra vez, va completo');
    perform pg_temp.igual(jsonb_build_array(pg_temp.pedido(v_ped)->0, pg_temp.pedido(v_ajeno)->0, pg_temp.pedido(v_suelto)->0),
                          '["paid", "room_charged", "open"]'::jsonb, 'los pedidos');
    raise exception 'deshacer';
  exception when others then
    insert into hot_resultado values ('Q6 un plato que no va', nullif(sqlerrm, 'deshacer'));
  end;
end $$;

-- Q7. El 10 % incluido en los platos y aparte en la habitación, en la misma factura: cada línea con lo
--     suyo. Si los precios no traen el ITBIS, el mensaje dice dónde se corrige.
do $$
declare
  v       uuid;
  v_venta uuid;
  v_items jsonb;
  v_del_restaurante text := 'El 10 % va incluido en el precio, pero los precios de esta sucursal no traen el ITBIS. Corrígelo en Configuración del restaurante.';
  v_de_hotel        text := 'El 10 % va incluido en el precio, pero los precios de esta sucursal no traen el ITBIS. Corrígelo en Configuración de Hotel.';
begin
  begin
    perform pg_temp.vaciar();
    update products set itbis = true where id = pg_temp.u('e121');
    set local role authenticated;
    perform pg_temp.como(pg_temp.u('e1f2'));
    v := pg_temp.entrar('e141', 'e161', 1);
    perform pg_temp.cargar(v, 'e121');
    perform pg_temp.como(pg_temp.u('e1f2'));
    perform pg_temp.diez('incluida', 'aparte', false);
    perform pg_temp.debe_fallar(format('select hotel_preparar_cobro(%L, null)', v), v_del_restaurante);
    perform pg_temp.igual(pg_temp.debe(v), '[2650, 0]'::jsonb, 'la cuenta se lee');
    perform pg_temp.igual(jsonb_array_length(hotel_preparar_cobro(v, array[pg_temp.cargo(v, 'lodging')])), 1, 'la noche sola se cobra');
    perform pg_temp.diez('aparte', 'incluida', false);
    perform pg_temp.debe_fallar(format('select hotel_preparar_cobro(%L, null)', v), v_de_hotel);

    perform pg_temp.diez('incluida', 'aparte', true);
    v_items := pg_temp.lineas(hotel_preparar_cobro(v, null));
    perform pg_temp.diez('incluida', 'aparte', false);
    perform pg_temp.debe_fallar(format('select pg_temp.vender(%L, %L, null, %L)', v, v_items, pg_temp.con_propina(2189.48, 394.11, 218.95, true)),
                                v_del_restaurante);
    perform pg_temp.diez('incluida', 'aparte', true);
    v_venta := pg_temp.vender(v, v_items, null, pg_temp.con_propina(2189.48, 394.11, 218.95, true));
    perform pg_temp.igual((select total from sales where id = v_venta), 2802.54, 'la venta: 2,650 más el 10 % de la noche');
    perform pg_temp.igual(pg_temp.propinas(v_venta), '["aparte", "incluida"]'::jsonb, 'cada línea con lo suyo');
    perform pg_temp.igual(pg_temp.reparto(v_venta), '[[664.06, 119.53, 66.41, 850]]'::jsonb, 'lo del pedido');
    raise exception 'deshacer';
  exception when others then
    insert into hot_resultado values ('Q7 incluida en los platos y aparte en la habitación', nullif(sqlerrm, 'deshacer'));
  end;
end $$;

-- Q8. Con el 10 % en las líneas, cada una se redondea a centavos antes de sumar, como la app
--     (totales-venta.test.mjs trae la misma cuenta) y como la devolución. Sin él, se suma como siempre.
do $$
declare
  v       uuid;
  v_ped   uuid;
  v_venta uuid;
  v_items jsonb;
begin
  begin
    perform pg_temp.vaciar();
    perform pg_temp.diez('aparte', 'incluida', true);
    set local role authenticated;
    perform pg_temp.como(pg_temp.u('e1f2'));
    v := pg_temp.entrar('e141', 'e161', 2);
    perform pg_temp.como(pg_temp.u('e1f3'));
    perform hotel_cambiar_precio(v, 1008.79, 'Acuerdo');
    perform pg_temp.como(pg_temp.u('e1f7'));
    v_ped := pg_temp.pedir('e131');
    perform pg_temp.plato(v_ped, 'e121', 4.915);
    reset role;
    update restaurant_order_items set unit_price = 443 where order_id = v_ped;
    set local role authenticated;
    perform restaurante_cargar_a_habitacion(v_ped, v);
    perform pg_temp.como(pg_temp.u('e1f2'));
    -- Exenta (régimen especial): 2 × 1,008.79 con el 10 % adentro y 4.915 × 443 con el 10 % encima.
    v_items := (select jsonb_agg(l || '{"itbis": false}') from jsonb_array_elements(pg_temp.lineas(hotel_preparar_cobro(v, null))) l);
    v_venta := pg_temp.vender(v, v_items, null, pg_temp.con_propina(4011.51, 0, 401.16, true) || '{"ncf_type": "regimen_especial"}'::jsonb);
    perform pg_temp.igual((select total from sales where id = v_venta), 4412.67, 'la venta');
    perform pg_temp.igual(pg_temp.propinas(v_venta), '["aparte", "incluida"]'::jsonb, 'sus líneas');
    perform pg_temp.igual(pg_temp.reparto(v_venta), '[[2177.35, 0, 217.74, 2395.09]]'::jsonb, 'lo del pedido');

    -- Cuatro platos de 1.4 × 33.31 = 46.634, que son 46.63 cada uno: 186.52. Sin redondear, 186.54.
    v := pg_temp.entrar('e142', 'e161', 1);
    perform pg_temp.como(pg_temp.u('e1f7'));
    v_ped := pg_temp.pedir('e131');
    perform pg_temp.plato(v_ped, 'e121', 1.4) from generate_series(1, 4);
    reset role;
    update restaurant_order_items set unit_price = 33.31 where order_id = v_ped;
    set local role authenticated;
    perform restaurante_cargar_a_habitacion(v_ped, v);
    perform pg_temp.como(pg_temp.u('e1f2'));
    begin
      perform pg_temp.diez('incluida', 'no', true);
      v_items := pg_temp.lineas(hotel_preparar_cobro(v, array[v_ped]));
      perform pg_temp.debe_fallar(format('select pg_temp.vender(%L, %L, null, %L)', v, v_items, pg_temp.con_propina(169.58, 0, 16.96, true)),
                                  'El 10 % de ley de esta cuenta no cuadra. Vuelve a abrir el cobro desde Hotel.');
      v_venta := pg_temp.vender(v, v_items, null, pg_temp.con_propina(169.56, 0, 16.96, true));
      perform pg_temp.igual((select total from sales where id = v_venta), 186.52, 'con el 10 %, por línea');
      raise exception 'deshacer';
    exception when others then
      perform pg_temp.igual(sqlerrm, 'deshacer', 'con el 10 %');
    end;
    perform pg_temp.diez('no', 'no', true);
    v_items := pg_temp.lineas(hotel_preparar_cobro(v, array[v_ped]));
    perform pg_temp.debe_fallar(format('select pg_temp.vender(%L, %L, null, %L)', v, v_items, pg_temp.con_propina(186.52, 0, 0, true)),
                                'El total de la venta es menor que la suma de sus líneas. Vuelve a abrir el cobro desde Hotel.');
    v_venta := pg_temp.vender(v, v_items, null, pg_temp.con_propina(186.54, 0, 0, true));
    perform pg_temp.igual(pg_temp.propinas(v_venta), '[null, null, null, null]'::jsonb, 'sin el 10 %, como siempre');
    raise exception 'deshacer';
  exception when others then
    insert into hot_resultado values ('Q8 el centavo de cada línea', nullif(sqlerrm, 'deshacer'));
  end;
end $$;

-- Q9. Cerrar sin pagar da por perdidos también los pedidos, y «Anulaciones de Hotel» los cuenta. Si
--     después el Restaurante regresa uno o le anula un plato, lo perdido baja con lo que falta, y nunca
--     sube. Si lo que falta crece (se anuló una parte cobrada allá), la estadía vuelve a salir por cobrar.
do $$
declare
  v       uuid;
  v_a     uuid;
  v_b     uuid;
  v_venta uuid;
begin
  begin
    perform pg_temp.vaciar();
    set local role authenticated;
    perform pg_temp.como(pg_temp.u('e1f2'));
    v := pg_temp.entrar('e141', 'e161', 1);
    v_a := pg_temp.cargar(v, 'e121');
    v_b := pg_temp.cargar(v, 'e122', 'e123');
    perform pg_temp.como(pg_temp.u('e1f3'));
    perform hotel_cerrar_sin_pagar(v, 'Se fue');
    perform pg_temp.igual(pg_temp.perdido(v), 3200::numeric, 'la noche y los dos pedidos');
    perform pg_temp.igual((select jsonb_agg(jsonb_build_array(action, is_reduction, amount_before, amount_after)) from hotel_log where stay_id = v),
                          '[["closed_unpaid", true, 3200, 0]]'::jsonb, 'en «Anulaciones de Hotel»');
    perform pg_temp.igual((select count(*)::int from hotel_saldos(pg_temp.u('e1b1'))), 0, 'cerrada, no sale por cobrar');

    perform pg_temp.como(pg_temp.u('e1f7'));
    perform restaurante_regresar_pedido(v_a);
    perform pg_temp.igual(pg_temp.perdido(v), 2350::numeric, 'regresada la cena');
    perform pg_temp.como(pg_temp.u('e1f1'));
    perform restaurante_anular_plato(pg_temp.su_plato(v_b, 'e123'), 'No la tomó');
    perform pg_temp.igual(pg_temp.perdido(v), 2200::numeric, 'anulada la cerveza');
    perform pg_temp.como(pg_temp.u('e1f2'));
    perform pg_temp.cobrar(v, array[v_b]);
    perform pg_temp.igual(pg_temp.perdido(v), 1800::numeric, 'volvió y pagó el desayuno');
    perform pg_temp.cobrar(v);
    perform pg_temp.igual(pg_temp.perdido(v), null::numeric, 'y la noche: nada perdido');

    -- Solo se perdió la mitad de un pedido y una cerveza. Se anula la factura de la otra mitad.
    v := pg_temp.entrar('e142', 'e161', 1);
    perform pg_temp.cobrar(v);
    perform pg_temp.como(pg_temp.u('e1f7'));
    v_a := pg_temp.pedir('e131');
    perform pg_temp.plato(v_a, 'e121'), pg_temp.plato(v_a, 'e122');
    v_venta := pg_temp.cobrar_pedido(v_a, pg_temp.su_plato(v_a, 'e121'));
    perform restaurante_cargar_a_habitacion(v_a, v);
    v_b := pg_temp.cargar(v, 'e123');
    perform pg_temp.como(pg_temp.u('e1f3'));
    perform hotel_cerrar_sin_pagar(v, 'No quiso pagar');
    perform pg_temp.igual(pg_temp.perdido(v), 550::numeric, 'lo que no pagó');
    perform pg_temp.anular(v_venta);
    perform pg_temp.como(pg_temp.u('e1f2'));
    perform pg_temp.igual((select jsonb_agg(jsonb_build_array(stay_id, status, pending)) from hotel_saldos(pg_temp.u('e1b1'))),
                          jsonb_build_array(jsonb_build_array(v, 'checked_out', 1400)), 'sale por cobrar');
    perform pg_temp.como(pg_temp.u('e1f7'));
    perform restaurante_regresar_pedido(v_b);
    perform pg_temp.igual(pg_temp.perdido(v), 550::numeric, 'faltan 1,250: lo perdido no sube');
    perform pg_temp.como(pg_temp.u('e1f3'));
    perform hotel_cerrar_sin_pagar(v, 'No vuelve');
    perform pg_temp.igual((select jsonb_agg(jsonb_build_array(amount_before, amount_after) order by amount_before) from hotel_log where stay_id = v),
                          '[[2350, 1800], [2500, 1800]]'::jsonb, 'los 550 cuentan una sola vez');
    perform pg_temp.como(pg_temp.u('e1f7'));
    perform restaurante_regresar_pedido(v_a);
    perform pg_temp.igual(pg_temp.perdido(v), null::numeric, 'sin pedidos, nada perdido');
    raise exception 'deshacer';
  exception when others then
    insert into hot_resultado values ('Q9 cerrar sin pagar con pedidos', nullif(sqlerrm, 'deshacer'));
  end;
end $$;

-- Q10. Una venta de la habitación con solo platos también impide anular la estadía.
do $$
declare
  v     uuid;
  v_ped uuid;
begin
  begin
    perform pg_temp.vaciar();
    set local role authenticated;
    perform pg_temp.como(pg_temp.u('e1f2'));
    v := pg_temp.entrar('e141', 'e161', 1);
    v_ped := pg_temp.cargar(v, 'e121');
    perform pg_temp.como(pg_temp.u('e1f2'));
    perform pg_temp.cobrar(v, array[v_ped]);
    perform pg_temp.como(pg_temp.u('e1f3'));
    perform pg_temp.debe_fallar(format('select hotel_anular_estadia(%L, %L)', v, 'Error'),
                                'Esta estadía tiene ventas. Anúlalas o devuélvelas primero.');
    raise exception 'deshacer';
  exception when others then
    insert into hot_resultado values ('Q10 anular una estadía que pagó un pedido', nullif(sqlerrm, 'deshacer'));
  end;
end $$;

-- Q11. Un pedido cargado que quedó en RD$0 (se anuló la cena y queda la cortesía) no se cierra solo. La
--      cuenta lo muestra y no lo cobra, no frena la salida y el Restaurante lo regresa. Si la habitación
--      tiene algo más por cobrar, va en esa factura.
do $$
declare
  v       uuid;
  v_ped   uuid;
  v_venta uuid;
begin
  begin
    perform pg_temp.vaciar();
    set local role authenticated;
    perform pg_temp.como(pg_temp.u('e1f2'));
    v := pg_temp.entrar('e141', 'e161', 1);
    perform pg_temp.cobrar(v);
    v_ped := pg_temp.cargar(v, 'e121', 'e124');
    perform pg_temp.como(pg_temp.u('e1f1'));
    perform restaurante_anular_plato(pg_temp.su_plato(v_ped, 'e121'), 'Fría');
    perform pg_temp.igual(pg_temp.pedido(v_ped)->>0, 'room_charged', 'no se cierra solo');
    perform pg_temp.como(pg_temp.u('e1f2'));
    perform pg_temp.igual(hotel_cuenta(v)->'pending', '[]'::jsonb, 'nada por cobrar');
    perform pg_temp.igual(pg_temp.debe(v), '[0, 0]'::jsonb, 'suma cero');
    perform pg_temp.igual((select jsonb_agg(i order by i->>'name') from jsonb_array_elements(hotel_cuenta(v)->'orders'->0->'items') i),
                          '[{"name": "Cena", "quantity": 1, "unitPrice": 850, "paid": 0, "void": true},
                            {"name": "Cortesía", "quantity": 1, "unitPrice": 0, "paid": 0, "void": false}]'::jsonb, 'la cuenta lo muestra');
    perform pg_temp.debe_fallar(format('select hotel_preparar_cobro(%L, %L)', v, array[v_ped]), 'No hay nada por cobrar en esta habitación.');
    perform hotel_dar_salida(v);
    perform pg_temp.como(pg_temp.u('e1f7'));
    perform restaurante_regresar_pedido(v_ped);
    perform pg_temp.igual(pg_temp.pedido(v_ped), '["open", null, null]'::jsonb, 'y el Restaurante lo regresa');

    perform pg_temp.como(pg_temp.u('e1f2'));
    v := pg_temp.entrar('e142', 'e161', 1);
    v_ped := pg_temp.cargar(v, 'e121', 'e124');
    perform pg_temp.como(pg_temp.u('e1f1'));
    perform restaurante_anular_plato(pg_temp.su_plato(v_ped, 'e121'), 'Fría');
    perform pg_temp.como(pg_temp.u('e1f2'));
    v_venta := pg_temp.cobrar(v);
    perform pg_temp.igual((select jsonb_agg(coalesce(custom_price, price) order by price desc) from sale_items where sale_id = v_venta), '[1800, 0]'::jsonb,
                          'la cortesía va con la noche');
    perform pg_temp.igual(pg_temp.pedido(v_ped)->>0, 'paid', 'y el pedido queda cobrado');
    perform pg_temp.igual(pg_temp.reparto(v_venta), '[[0, 0, 0, 0]]'::jsonb, 'en cero');
    raise exception 'deshacer';
  exception when others then
    insert into hot_resultado values ('Q11 un pedido cargado en RD$0', nullif(sqlerrm, 'deshacer'));
  end;
end $$;

-- Q12. El tope de una factura cuenta los pedidos cargados: ni se carga uno que no quepa, ni se agregan
--      noches o productos que con él no quepan.
do $$
declare
  v       uuid;
  v_ped   uuid;
  v_error text := 'La cuenta sería demasiado grande para una factura. Revisa la cantidad y el precio.';
begin
  begin
    perform pg_temp.vaciar();
    set local role authenticated;
    perform pg_temp.como(pg_temp.u('e1f2'));
    v := pg_temp.entrar('e141', 'e161', 1);
    perform pg_temp.como(pg_temp.u('e1f7'));
    v_ped := pg_temp.pedir('e131');
    perform pg_temp.plato(v_ped, 'e121');
    reset role;
    update restaurant_order_items set unit_price = 7812498300 where order_id = v_ped;
    set local role authenticated;
    perform pg_temp.debe_fallar(format('select restaurante_cargar_a_habitacion(%L, %L)', v_ped, v), v_error);
    reset role;
    update restaurant_order_items set unit_price = 7812498000 where order_id = v_ped;
    set local role authenticated;
    perform restaurante_cargar_a_habitacion(v_ped, v);
    perform pg_temp.como(pg_temp.u('e1f2'));
    perform pg_temp.debe_fallar(format('select hotel_agregar_noches(%L, 1)', v), v_error);
    perform pg_temp.debe_fallar(format('select hotel_agregar_producto(%L, %L, 9)', v, pg_temp.u('e172')), v_error);
    perform hotel_agregar_producto(v, pg_temp.u('e172'), 7);
    raise exception 'deshacer';
  exception when others then
    insert into hot_resultado values ('Q12 el tope de una factura', nullif(sqlerrm, 'deshacer'));
  end;
end $$;

-- Q13. Servicio al cuarto: mientras está abierto, la cuenta lo avisa y no lo suma, ni frena la salida.
--      Cobrado allá mismo, no es de la cuenta.
do $$
declare
  v     uuid;
  v_a   uuid;
  v_b   uuid;
begin
  begin
    perform pg_temp.vaciar();
    set local role authenticated;
    perform pg_temp.como(pg_temp.u('e1f2'));
    v := pg_temp.entrar('e141', 'e161', 1);
    perform pg_temp.cobrar(v);
    perform pg_temp.como(pg_temp.u('e1f7'));
    v_a := pg_temp.pedir(null, 'room', v);
    v_b := pg_temp.pedir(null, 'room', v);
    perform pg_temp.plato(v_a, 'e121'), pg_temp.plato(v_b, 'e122');
    perform pg_temp.como(pg_temp.u('e1f2'));
    perform pg_temp.igual(hotel_cuenta(v) - 'charges' - 'overdueMinutes', jsonb_build_object(
      'pending', '[]'::jsonb, 'pendingTotal', 0, 'overpaid', 0, 'orders', '[]'::jsonb,
      'openOrders', jsonb_build_array(jsonb_build_object('id', v_a, 'number', 1), jsonb_build_object('id', v_b, 'number', 2))), 'avisa');
    perform pg_temp.como(pg_temp.u('e1f7'));
    perform pg_temp.cobrar_pedido(v_a);
    perform restaurante_cargar_a_habitacion(v_b, v);
    perform pg_temp.como(pg_temp.u('e1f2'));
    perform pg_temp.igual((select jsonb_build_array(jsonb_agg(o->'id'), c->'openOrders', c->'pendingTotal')
                             from hotel_cuenta(v) c, jsonb_array_elements(c->'orders') o group by c),
                          jsonb_build_array(jsonb_build_array(v_b), '[]'::jsonb, 400), 'solo el que se cargó');
    perform pg_temp.cobrar(v);
    perform pg_temp.como(pg_temp.u('e1f7'));
    perform pg_temp.pedir(null, 'room', v);
    perform pg_temp.como(pg_temp.u('e1f2'));
    perform hotel_dar_salida(v);
    raise exception 'deshacer';
  exception when others then
    insert into hot_resultado values ('Q13 servicio al cuarto en la cuenta', nullif(sqlerrm, 'deshacer'));
  end;
end $$;

-- Q14. Lo nuevo no lo llama nadie desde fuera, y vender y anular quedan como estaban.
do $$
declare
  f   record;
  v_n int := 0;
begin
  begin
    for f in
      select p.oid, p.oid::regprocedure::text as firma, p.proconfig, p.prosecdef
        from pg_proc p
       where p.pronamespace = 'public'::regnamespace
         and p.proname in ('_hotel_lineas', '_hotel_consumos', '_hotel_linea_propina', '_hotel_bajar_perdido', '_restaurante_reparto',
                           '_restaurante_cobrar_con_habitacion', 'hotel_tomar_pedidos', '_repartir_centavos',
                           'restaurante_habitacion_anulada', '_restaurante_tiene_ventas')
    loop
      v_n := v_n + 1;
      perform pg_temp.igual(has_function_privilege('anon', f.oid, 'execute') or has_function_privilege('authenticated', f.oid, 'execute')
                            or has_function_privilege('service_role', f.oid, 'execute'), false, 'quién llama a ' || f.firma);
      perform pg_temp.igual((f.prosecdef or f.firma like '\_repartir\_centavos%') and coalesce('search_path=public' = any (f.proconfig), false), true, 'definer y search_path de ' || f.firma);
    end loop;
    perform pg_temp.igual(v_n, 10, 'funciones nuevas');
    perform pg_temp.igual((select jsonb_object_agg(tgname, tgenabled) from pg_trigger
                            where tgrelid = 'public.sales'::regclass and tgname in ('trg_hotel_tomar_pedidos', 'trg_restaurante_habitacion_anulada')),
                          '{"trg_hotel_tomar_pedidos": "O", "trg_restaurante_habitacion_anulada": "O"}'::jsonb, 'los triggers de la venta');
    perform pg_temp.igual(
      (select jsonb_object_agg(f1, md5(pg_get_functiondef(f1::regprocedure)))
         from unnest(array['public.create_sale_with_items(jsonb, jsonb)', 'public.annul_sale(uuid, text, text)']) f1),
      '{"public.create_sale_with_items(jsonb, jsonb)": "4a27bd67220956f6d51e4447e464c26c",
        "public.annul_sale(uuid, text, text)": "0c8580affbaa74ed47a8ec5594136e20"}'::jsonb, 'huellas');
    insert into hot_resultado values ('Q14 nada más se abre', null);
  exception when others then
    insert into hot_resultado values ('Q14 nada más se abre', sqlerrm);
  end;
end $$;

-- Q15. Lo de cada pedido y lo de la habitación (lo que resta) suman la factura al centavo, en cada columna,
--      y lo devuelto también. El centavo que sobra o falta se lo lleva el pedido de más monto, no una
--      cortesía. Las líneas se redondean solo si alguna lleva el 10 %, como la venta.
do $$
declare
  v       uuid;
  v_a     uuid;
  v_b     uuid;
  v_c     uuid;
  v_plato uuid;
  v_venta uuid;
  v_linea uuid;
begin
  begin
    perform pg_temp.vaciar();
    perform pg_temp.diez('aparte', 'no');
    update products set price = 100.05, itbis = true where id = pg_temp.u('e121');
    set local role authenticated;
    perform pg_temp.como(pg_temp.u('e1f2'));

    -- Una noche y dos pedidos de 100.05: a cada pedido solo le tocarían 10.01 de propina, y la venta lleva 20.01.
    -- Uno lleva además un plato anulado: no va en la cuenta, pero la venta lo toma como a los demás.
    v := pg_temp.entrar('e141', 'e161', 1);
    v_a := pg_temp.cargar(v, 'e121', 'e124');
    v_b := pg_temp.cargar(v, 'e121');
    perform pg_temp.como(pg_temp.u('e1f1'));
    perform restaurante_anular_plato(pg_temp.su_plato(v_a, 'e124'), 'Fría');
    v_plato := pg_temp.su_plato(v_a, 'e124');
    reset role;
    -- Una copia recién hecha: al original ya lo tomó su comanda.
    insert into restaurant_order_items
      select (jsonb_populate_record(i, jsonb_build_object('id', gen_random_uuid()))).* from restaurant_order_items i where id = v_plato
      returning id into v_plato;
    set local role authenticated;
    perform pg_temp.igual(pg_temp.tomado(v_plato), false, 'el plato, antes de la venta');
    perform pg_temp.como(pg_temp.u('e1f2'));
    v_venta := pg_temp.vender(v, pg_temp.lineas(hotel_preparar_cobro(v, null)), null, pg_temp.con_propina(2000.10, 360.02, 20.01));
    perform pg_temp.igual(pg_temp.tomado(v_plato), true, 'la venta toma todos los platos de sus pedidos');
    perform pg_temp.igual(pg_temp.reparto(v_venta), '[[100.05, 18.01, 10.01, 128.07], [100.05, 18.01, 10.00, 128.06]]'::jsonb, 'con la noche');
    perform pg_temp.igual(pg_temp.descuadres(v_venta), '[]'::jsonb, 'con la noche, cuadra');

    -- Se devuelve cada plato y después la noche.
    foreach v_linea in array array(select id from sale_items where sale_id = v_venta order by restaurant_item_id nulls last) loop
      perform pg_temp.como(pg_temp.u('e1f1'));
      perform devolver_articulos(v_venta, jsonb_build_array(jsonb_build_object('sale_item_id', v_linea, 'quantity', 1)), 'none', 'Prueba');
      perform pg_temp.igual(pg_temp.descuadres(v_venta), '[]'::jsonb, 'al devolver, cuadra');
    end loop;

    -- Solo platos: nada es de la habitación. El centavo que falta de propina (10.01 y 30.02, y la venta
    -- lleva 40.02) es del pedido más grande, y no de una cortesía en RD$0.
    v := pg_temp.entrar('e142', 'e161', 1);
    v_a := pg_temp.cargar(v, 'e121');
    v_b := pg_temp.cargar(v, 'e121', 'e121', 'e121');
    v_c := pg_temp.cargar(v, 'e121', 'e124');
    perform pg_temp.como(pg_temp.u('e1f1'));
    perform restaurante_anular_plato(pg_temp.su_plato(v_c, 'e121'), 'Fría');
    perform pg_temp.como(pg_temp.u('e1f2'));
    begin
      v_venta := pg_temp.vender(v, pg_temp.lineas(hotel_preparar_cobro(v, array[v_a, v_b])), null, pg_temp.con_propina(400.20, 72.04, 40.02));
      perform pg_temp.igual(pg_temp.reparto(v_venta), '[[300.15, 54.03, 30.01, 384.19], [100.05, 18.01, 10.01, 128.07]]'::jsonb, 'solo platos');
      perform pg_temp.igual(pg_temp.descuadres(v_venta), '[]'::jsonb, 'solo platos, cuadra');
      raise exception 'deshacer';
    exception when others then
      perform pg_temp.igual(sqlerrm, 'deshacer', 'sin la cortesía');
    end;
    v_venta := pg_temp.vender(v, pg_temp.lineas(hotel_preparar_cobro(v, array[v_a, v_b, v_c])), null, pg_temp.con_propina(400.20, 72.04, 40.02));
    perform pg_temp.igual(pg_temp.reparto(v_venta), '[[300.15, 54.03, 30.01, 384.19], [100.05, 18.01, 10.01, 128.07], [0, 0, 0, 0]]'::jsonb,
                          'la cortesía, en cero');
    perform pg_temp.igual(pg_temp.descuadres(v_venta), '[]'::jsonb, 'con la cortesía, cuadra');

    -- Uno exento de 400 y dos gravados de 100.02 (18.00 de ITBIS cada uno, y la venta lleva 36.01): el centavo
    -- del ITBIS no es del exento, aunque sea el más grande, y cada pedido suma sus columnas.
    perform pg_temp.diez('no', 'no');
    reset role;
    update products set price = 100.02 where id = pg_temp.u('e121');
    update products set itbis = false where id = pg_temp.u('e122');
    set local role authenticated;
    v := pg_temp.entrar('e143', 'e161', 1);
    v_a := pg_temp.cargar(v, 'e122');
    v_b := pg_temp.cargar(v, 'e121');
    v_c := pg_temp.cargar(v, 'e121');
    perform pg_temp.como(pg_temp.u('e1f2'));
    begin
      v_venta := pg_temp.vender(v, pg_temp.lineas(hotel_preparar_cobro(v, array[v_a, v_b, v_c])), null, pg_temp.con_propina(600.04, 36.01, 0));
      perform pg_temp.igual(pg_temp.reparto(v_venta), '[[400, 0, 0, 400], [100.02, 18.01, 0, 118.03], [100.02, 18.00, 0, 118.02]]'::jsonb, 'exento y gravados');
      perform pg_temp.igual(pg_temp.descuadres(v_venta), '[]'::jsonb, 'exento y gravados, cuadra');
      raise exception 'deshacer';
    exception when others then
      perform pg_temp.igual(sqlerrm, 'deshacer', 'el centavo del ITBIS');
    end;

    -- Dos pedidos de cuatro platos de 1.4 × 33.31 (46.634) sin el 10 %: la venta suma sin redondear cada
    -- línea, y ellos también. Uno solo da 186.54, y los dos juntos, 373.07.
    perform pg_temp.diez('no', 'no', true);
    perform pg_temp.como(pg_temp.u('e1f7'));
    v_a := pg_temp.pedir('e131');
    v_b := pg_temp.pedir('e132');
    perform pg_temp.plato(v_a, 'e122', 1.4), pg_temp.plato(v_b, 'e122', 1.4) from generate_series(1, 4);
    reset role;
    update restaurant_order_items set unit_price = 33.31 where order_id in (v_a, v_b);
    set local role authenticated;
    perform restaurante_cargar_a_habitacion(v_a, v), restaurante_cargar_a_habitacion(v_b, v);
    perform pg_temp.como(pg_temp.u('e1f2'));
    begin
      v_venta := pg_temp.vender(v, pg_temp.lineas(hotel_preparar_cobro(v, array[v_a])), null, pg_temp.con_propina(186.54, 0, 0, true));
      perform pg_temp.igual(pg_temp.reparto(v_venta), '[[186.54, 0, 0, 186.54]]'::jsonb, 'uno, sin el 10 %');
      raise exception 'deshacer';
    exception when others then
      perform pg_temp.igual(sqlerrm, 'deshacer', 'uno solo');
    end;
    v_venta := pg_temp.vender(v, pg_temp.lineas(hotel_preparar_cobro(v, array[v_a, v_b])), null, pg_temp.con_propina(373.07, 0, 0, true));
    perform pg_temp.igual(pg_temp.reparto(v_venta), '[[186.54, 0, 0, 186.54], [186.53, 0, 0, 186.53]]'::jsonb, 'los dos, sin el 10 %');
    perform pg_temp.igual(pg_temp.descuadres(v_venta), '[]'::jsonb, 'sin el 10 %, cuadra');
    raise exception 'deshacer';
  exception when others then
    insert into hot_resultado values ('Q15 el reparto cuadra al centavo', nullif(sqlerrm, 'deshacer'));
  end;
end $$;

-- Q16. Lo pagado de un plato es lo de las ventas de su pedido o de una habitación. Colgado en una venta sin
--      habitación y de otro pedido, no cuenta: sigue por cobrar.
do $$
declare
  v_a     uuid;
  v_b     uuid;
  v_ia    uuid;
  v_venta uuid;
begin
  begin
    perform pg_temp.vaciar();
    set local role authenticated;
    perform pg_temp.como(pg_temp.u('e1f7'));
    v_a := pg_temp.pedir('e131');
    v_ia := pg_temp.plato(v_a, 'e121');
    v_b := pg_temp.pedir('e132');
    perform pg_temp.plato(v_b, 'e121');
    v_venta := pg_temp.cobrar_pedido(v_b);
    reset role;
    update sale_items set restaurant_item_id = v_ia where sale_id = v_venta;
    perform pg_temp.igual((select pagado from _restaurante_pagado(v_a)), 0::numeric, 'no lo paga otro pedido');
    raise exception 'deshacer';
  exception when others then
    insert into hot_resultado values ('Q16 un plato en la venta de otro pedido', nullif(sqlerrm, 'deshacer'));
  end;
end $$;

-- Q17. Servicio al cuarto con una parte cobrada en el Restaurante y el resto con la habitación. Si esa parte
--      se anula y el pedido se abre otra vez, la cuenta lo lleva una sola vez, entre los abiertos.
do $$
declare
  v       uuid;
  v_ped   uuid;
  v_venta uuid;
begin
  begin
    perform pg_temp.vaciar();
    set local role authenticated;
    perform pg_temp.como(pg_temp.u('e1f2'));
    v := pg_temp.entrar('e141', 'e161', 1);
    perform pg_temp.como(pg_temp.u('e1f7'));
    v_ped := pg_temp.pedir(null, 'room', v);
    perform pg_temp.plato(v_ped, 'e121'), pg_temp.plato(v_ped, 'e122');
    v_venta := pg_temp.cobrar_pedido(v_ped, pg_temp.su_plato(v_ped, 'e121'));
    perform restaurante_cargar_a_habitacion(v_ped, v);
    perform pg_temp.como(pg_temp.u('e1f2'));
    perform pg_temp.cobrar(v);
    perform pg_temp.igual((select jsonb_build_array(c->'orders'->0->'status', c->'openOrders') from hotel_cuenta(v) c), '["paid", []]'::jsonb,
                          'pagado con la habitación');
    perform pg_temp.anular(v_venta);
    perform pg_temp.como(pg_temp.u('e1f7'));
    perform restaurante_reabrir_pedido(v_ped);
    perform pg_temp.como(pg_temp.u('e1f2'));
    perform pg_temp.igual((select jsonb_build_array(c->'orders', c->'openOrders') from hotel_cuenta(v) c),
                          jsonb_build_array('[]'::jsonb, jsonb_build_array(jsonb_build_object('id', v_ped, 'number', 1))), 'una sola vez');
    raise exception 'deshacer';
  exception when others then
    insert into hot_resultado values ('Q17 un pedido de habitación abierto otra vez', nullif(sqlerrm, 'deshacer'));
  end;
end $$;

-- Q18. Un pedido cargado aparta existencias mientras el huésped está en casa. Cerrada la estadía sin pagar, ya
--      no: se cuenta el inventario, queda una de cada cosa y se puede pedir, el artículo con existencias, el
--      plato con receta y en el menú del QR. Si el huésped vuelve y paga, bajan una sola vez.
do $$
declare
  v     uuid;
  v_dos uuid;
  v_qr  text;
begin
  begin
    perform pg_temp.vaciar();
    v_qr := (select qr_code from restaurant_places where id = pg_temp.u('e132'));
    set local role authenticated;
    perform pg_temp.como(pg_temp.u('e1f2'));
    v := pg_temp.entrar('e141', 'e161', 1);
    perform pg_temp.cargar(v, 'e123', 'e123', 'e178');
    v_dos := pg_temp.pedir('e131');
    reset role;
    update products set stock = 1 where id in (pg_temp.u('e123'), pg_temp.u('e177'));
    set local role authenticated;
    perform pg_temp.debe_fallar(format('select pg_temp.plato(%L, %L)', v_dos, 'e123'), '«Cerveza» no hay hoy (sin existencia).');
    perform pg_temp.debe_fallar(format('select pg_temp.plato(%L, %L)', v_dos, 'e178'), 'Se acabó «Limón»: quedan 0 und y se necesitan 1 und.');
    perform pg_temp.igual(jsonb_path_exists(restaurante_qr_menu(v_qr), '$.platos[*] ? (@.nombre == "Cerveza")'), false, 'en casa, no sale en el QR');

    perform pg_temp.como(pg_temp.u('e1f3'));
    perform hotel_cerrar_sin_pagar(v, 'Se fue');
    perform pg_temp.como(pg_temp.u('e1f7'));
    perform pg_temp.igual(jsonb_path_exists(restaurante_qr_menu(v_qr), '$.platos[*] ? (@.nombre == "Cerveza")'), true, 'ya salió: está en el QR');
    perform pg_temp.plato(v_dos, 'e123');
    perform pg_temp.plato(v_dos, 'e178');
    perform pg_temp.debe_fallar(format('select pg_temp.plato(%L, %L)', v_dos, 'e123'), '«Cerveza» no hay hoy (sin existencia).');
    perform pg_temp.debe_fallar(format('select pg_temp.plato(%L, %L)', v_dos, 'e178'), 'Se acabó «Limón»: quedan 0 und y se necesitan 1 und.');

    reset role;
    update products set stock = 5 where id in (pg_temp.u('e123'), pg_temp.u('e177'));
    set local role authenticated;
    perform pg_temp.como(pg_temp.u('e1f2'));
    perform pg_temp.cobrar(v);
    reset role;
    perform pg_temp.igual((select jsonb_object_agg(name, stock) from products where id in (pg_temp.u('e123'), pg_temp.u('e177'))),
                          '{"Cerveza": 3, "Limón": 4}'::jsonb, 'volvió y pagó: bajan una vez');
    raise exception 'deshacer';
  exception when others then
    insert into hot_resultado values ('Q18 cerrada sin pagar, no aparta', nullif(sqlerrm, 'deshacer'));
  end;
end $$;

-- Q19. Lo mismo si salió con el pedido cargado en RD$0 (se anuló la cena; quedan dos cervezas y una limonada de
--      cortesía, que no frenan la salida). Regresado al Restaurante vuelve a apartar, y al cobrarlo bajan una vez.
do $$
declare
  v     uuid;
  v_ped uuid;
  v_dos uuid;
  v_qr  text;
begin
  begin
    perform pg_temp.vaciar();
    v_qr := (select qr_code from restaurant_places where id = pg_temp.u('e132'));
    update products set price = 0 where id in (pg_temp.u('e123'), pg_temp.u('e178'));
    set local role authenticated;
    perform pg_temp.como(pg_temp.u('e1f2'));
    v := pg_temp.entrar('e141', 'e161', 1);
    perform pg_temp.cobrar(v);
    v_ped := pg_temp.cargar(v, 'e121', 'e123', 'e123', 'e178');
    v_dos := pg_temp.pedir('e131');
    perform pg_temp.como(pg_temp.u('e1f1'));
    perform restaurante_anular_plato(pg_temp.su_plato(v_ped, 'e121'), 'Fría');
    reset role;
    update products set stock = 1 where id in (pg_temp.u('e123'), pg_temp.u('e177'));
    set local role authenticated;
    perform pg_temp.como(pg_temp.u('e1f7'));
    perform pg_temp.debe_fallar(format('select pg_temp.plato(%L, %L)', v_dos, 'e123'), '«Cerveza» no hay hoy (sin existencia).');

    perform pg_temp.como(pg_temp.u('e1f2'));
    perform hotel_dar_salida(v);
    perform pg_temp.igual(pg_temp.pedido(v_ped)->>0, 'room_charged', 'sigue cargado');
    perform pg_temp.como(pg_temp.u('e1f7'));
    perform pg_temp.igual(jsonb_path_exists(restaurante_qr_menu(v_qr), '$.platos[*] ? (@.nombre == "Cerveza")'), true, 'ya salió: está en el QR');
    perform pg_temp.plato(v_dos, 'e123');
    perform pg_temp.plato(v_dos, 'e178');

    reset role;
    update products set stock = 3 where id in (pg_temp.u('e123'), pg_temp.u('e177'));
    set local role authenticated;
    perform pg_temp.como(pg_temp.u('e1f7'));
    perform restaurante_regresar_pedido(v_ped);
    perform pg_temp.debe_fallar(format('select pg_temp.plato(%L, %L)', v_dos, 'e123'), '«Cerveza» no hay hoy (sin existencia).');
    perform pg_temp.cobrar_pedido(v_ped);
    reset role;
    perform pg_temp.igual((select jsonb_object_agg(name, stock) from products where id in (pg_temp.u('e123'), pg_temp.u('e177'))),
                          '{"Cerveza": 1, "Limón": 2}'::jsonb, 'cobrado en el Restaurante: bajan una vez');
    raise exception 'deshacer';
  exception when others then
    insert into hot_resultado values ('Q19 salió con el pedido en RD$0, no aparta', nullif(sqlerrm, 'deshacer'));
  end;
end $$;

-- ---------------------------------------------------------------------------
-- Devolver y anular la factura de la habitación (S*, entrega 3, Task B3, 20261228110000)
-- ---------------------------------------------------------------------------

-- Como los Q*: usan los datos y ayudantes de los P* y Q*, y cada caso se deshace al terminar.

-- «Devolver artículos» de un plato de esa venta. Queda puesto el administrador.
create function pg_temp.devolver_plato(p_venta uuid, p_plato uuid, p_cantidad numeric default 1, p_metodo text default 'none')
returns void language plpgsql as $$
begin
  perform pg_temp.como(pg_temp.u('e1f1'));
  perform devolver_articulos(p_venta, (select jsonb_build_array(jsonb_build_object('sale_item_id', id, 'quantity', p_cantidad))
                                         from sale_items where sale_id = p_venta and restaurant_item_id = p_plato), p_metodo, 'Fría');
end $$;

-- Lo devuelto de cada pedido en esa venta: [[subtotal, ITBIS, 10 %, total], …], en el orden de pg_temp.reparto.
create function pg_temp.devuelto(p_venta uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
begin
  return (select jsonb_agg(jsonb_build_array(returned_subtotal, returned_itbis, returned_propina, returned_total) order by total desc)
            from restaurant_room_sales where sale_id = p_venta);
end $$;

-- Los platos de un pedido, también lo devuelto: [[nombre, estado, cantidad, motivo], …].
create function pg_temp.motivos(p_pedido uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
begin
  return (select jsonb_agg(jsonb_build_array(name, status, quantity, cancel_reason) order by name, status)
            from restaurant_order_items where order_id = p_pedido);
end $$;

-- S1. Devolver la cena de la factura del diseño (3,600 + 850 + 400): queda anulada con su motivo, su limón
--     vuelve porque no se llegó a hacer, y el pedido apunta 850 / 153 / 85 devueltos. Devolver una noche no
--     toca ningún pedido. La cuenta no vuelve a pedir nada, y el pedido sigue cobrado hasta sin platos.
do $$
declare
  v       uuid;
  v_a     uuid;
  v_b     uuid;
  v_venta uuid;
begin
  begin
    perform pg_temp.vaciar();
    perform pg_temp.diez('aparte', 'no');
    update products set itbis = true where id in (pg_temp.u('e121'), pg_temp.u('e122'));
    insert into recipe_items (company_id, product_id, ingredient_id, quantity) values
      (pg_temp.u('e1a0'), pg_temp.u('e121'), pg_temp.u('e177'), 2), (pg_temp.u('e1a0'), pg_temp.u('e122'), pg_temp.u('e177'), 1);
    update products set stock = 10 where id = pg_temp.u('e177');
    set local role authenticated;
    perform pg_temp.como(pg_temp.u('e1f2'));
    v := pg_temp.entrar('e141', 'e161', 2);
    v_a := pg_temp.cargar(v, 'e121');
    v_b := pg_temp.cargar(v, 'e122');
    perform pg_temp.como(pg_temp.u('e1f2'));
    v_venta := pg_temp.vender(v, pg_temp.lineas(hotel_preparar_cobro(v, null)), null, pg_temp.con_propina(4850, 873, 125));

    perform pg_temp.devolver(v_venta, pg_temp.cargo(v, 'lodging'), 1);
    perform pg_temp.igual(pg_temp.devuelto(v_venta), '[[0, 0, 0, 0], [0, 0, 0, 0]]'::jsonb, 'una noche no es de ningún pedido');
    perform pg_temp.igual(pg_temp.platos(v_a) || pg_temp.platos(v_b), '[["Cena", "in_kitchen", true], ["Desayuno", "in_kitchen", true]]'::jsonb,
                          'los platos, como estaban');

    perform pg_temp.devolver_plato(v_venta, pg_temp.su_plato(v_a, 'e121'));
    perform pg_temp.igual(pg_temp.devuelto(v_venta), '[[850, 153, 85, 1088], [0, 0, 0, 0]]'::jsonb, 'lo devuelto es de su pedido');
    perform pg_temp.igual(pg_temp.descuadres(v_venta), '[]'::jsonb, 'cuadra');
    perform pg_temp.igual(pg_temp.motivos(v_a), '[["Cena", "void", 1, "Devolución: Fría"]]'::jsonb, 'el plato queda anulado');
    perform pg_temp.igual(pg_temp.platos(v_a)->0->2, 'false'::jsonb, 'y sale de la cocina');
    reset role;
    perform pg_temp.igual((select stock from products where id = pg_temp.u('e177')), 9::numeric, 'su limón volvió: 10 − 3 + 2');
    set local role authenticated;

    -- El desayuno ya se entregó: su limón no vuelve.
    perform pg_temp.como(pg_temp.u('e1f8'));
    perform restaurante_marcar_listo(t.id) from restaurant_kitchen_tickets t where t.order_id = v_b;
    perform pg_temp.devolver_plato(v_venta, pg_temp.su_plato(v_b, 'e122'));
    perform pg_temp.igual(pg_temp.devuelto(v_venta), '[[850, 153, 85, 1088], [400, 72, 40, 512]]'::jsonb, 'los dos, devueltos');
    reset role;
    perform pg_temp.igual((select stock from products where id = pg_temp.u('e177')), 9::numeric, 'el limón del que se hizo no vuelve');
    set local role authenticated;

    perform pg_temp.como(pg_temp.u('e1f2'));
    perform pg_temp.igual(jsonb_build_array(pg_temp.pedido(v_a)->0, pg_temp.pedido(v_b)->0), '["paid", "paid"]'::jsonb, 'siguen cobrados');
    perform pg_temp.igual(pg_temp.debe(v), '[0, 0]'::jsonb, 'la cuenta no los vuelve a pedir');
    perform hotel_dar_salida(v);
    raise exception 'deshacer';
  exception when others then
    insert into hot_resultado values ('S1 devolver un plato', nullif(sqlerrm, 'deshacer'));
  end;
end $$;

-- S2. Devolver un plato por partes, y platos de dos pedidos en una sola nota: cada pedido, lo suyo, hasta
--     dejar la factura en cero.
do $$
declare
  v       uuid;
  v_a     uuid;
  v_b     uuid;
  v_plato uuid;
  v_venta uuid;
begin
  begin
    perform pg_temp.vaciar();
    perform pg_temp.diez('aparte', 'aparte');
    set local role authenticated;
    perform pg_temp.como(pg_temp.u('e1f2'));
    v := pg_temp.entrar('e141', 'e161', 1);
    perform pg_temp.como(pg_temp.u('e1f7'));
    v_a := pg_temp.pedir('e131');
    v_plato := pg_temp.plato(v_a, 'e121', 3);
    perform restaurante_cargar_a_habitacion(v_a, v);
    v_b := pg_temp.cargar(v, 'e122');
    perform pg_temp.como(pg_temp.u('e1f2'));
    v_venta := pg_temp.vender(v, pg_temp.lineas(hotel_preparar_cobro(v, null)), null, pg_temp.con_propina(4750, 324, 475));

    perform pg_temp.devolver_plato(v_venta, v_plato, 1);
    perform pg_temp.igual(pg_temp.devuelto(v_venta), '[[850, 0, 85, 935], [0, 0, 0, 0]]'::jsonb, 'una de tres');
    perform pg_temp.igual(pg_temp.motivos(v_a), '[["Cena", "in_kitchen", 2, null], ["Cena", "void", 1, "Devolución: Fría"]]'::jsonb, 'quedan dos');
    perform devolver_articulos(v_venta, (select jsonb_agg(jsonb_build_object('sale_item_id', id, 'quantity', 1)) from sale_items
                                          where sale_id = v_venta and restaurant_item_id is not null), 'none', 'Fría');
    perform pg_temp.igual(pg_temp.devuelto(v_venta), '[[1700, 0, 170, 1870], [400, 0, 40, 440]]'::jsonb, 'una de cada pedido');
    perform devolver_articulos(v_venta, (select jsonb_agg(jsonb_build_object('sale_item_id', id, 'quantity', quantity - returned_quantity)) from sale_items
                                          where sale_id = v_venta and quantity > returned_quantity), 'none', 'Fría');
    perform pg_temp.igual(pg_temp.devuelto(v_venta), pg_temp.reparto(v_venta), 'todo lo suyo');
    perform pg_temp.igual(pg_temp.descuadres(v_venta), '[]'::jsonb, 'en cero, cuadra');
    raise exception 'deshacer';
  exception when others then
    insert into hot_resultado values ('S2 devolver por partes', nullif(sqlerrm, 'deshacer'));
  end;
end $$;

-- S3. Anular la factura: los dos pedidos vuelven a la cuenta de la habitación, sin comisión, y las
--     existencias también. El cobro que recepción tenía abierto ya no vale. Se cobra todo otra vez y cada
--     camarero recupera lo suyo. Una factura sin pedidos se anula como siempre.
do $$
declare
  v       uuid;
  v_a     uuid;
  v_b     uuid;
  v_agua  uuid;
  v_venta uuid;
  v_items jsonb;
begin
  begin
    perform pg_temp.vaciar();
    perform pg_temp.diez('aparte', 'no');
    update products set itbis = true where id in (pg_temp.u('e121'), pg_temp.u('e122'));
    insert into recipe_items (company_id, product_id, ingredient_id, quantity) values (pg_temp.u('e1a0'), pg_temp.u('e121'), pg_temp.u('e177'), 2);
    update products set stock = 10 where id = pg_temp.u('e177');
    update restaurant_settings set waiter_commission = true where branch_id = pg_temp.u('e1b1');
    insert into restaurant_staff (id, company_id, branch_id, name, commission_rate) values
      (pg_temp.u('e1c1'), pg_temp.u('e1a0'), pg_temp.u('e1b1'), 'Mesera', 8), (pg_temp.u('e1c2'), pg_temp.u('e1a0'), pg_temp.u('e1b1'), 'Mesero', 5);
    set local role authenticated;
    perform pg_temp.como(pg_temp.u('e1f2'));
    v := pg_temp.entrar('e141', 'e161', 2);
    perform pg_temp.como(pg_temp.u('e1f7'));
    v_a := pg_temp.pedir('e131');
    perform pg_temp.plato(v_a, 'e121'), restaurante_cambiar_camarero(v_a, pg_temp.u('e1c1'));
    v_b := pg_temp.pedir('e132');
    perform pg_temp.plato(v_b, 'e122'), pg_temp.plato(v_b, 'e123'), restaurante_cambiar_camarero(v_b, pg_temp.u('e1c2'));
    perform restaurante_cargar_a_habitacion(v_a, v), restaurante_cargar_a_habitacion(v_b, v);
    perform pg_temp.como(pg_temp.u('e1f2'));
    v_venta := pg_temp.vender(v, pg_temp.lineas(hotel_preparar_cobro(v, null)), null, pg_temp.con_propina(5000, 873, 140));
    reset role;
    perform pg_temp.igual((select jsonb_object_agg(name, stock) from products where id in (pg_temp.u('e123'), pg_temp.u('e177'))),
                          '{"Cerveza": 2, "Limón": 8}'::jsonb, 'lo que bajó');
    set local role authenticated;

    -- Piden un agua y recepción abre su cobro. Anular la factura del agua no lo cierra: no lleva pedidos.
    perform hotel_agregar_producto(v, pg_temp.u('e171'), 1);
    v_agua := pg_temp.cobrar(v);
    perform hotel_agregar_producto(v, pg_temp.u('e172'), 1);
    v_items := pg_temp.lineas(hotel_preparar_cobro(v, null));
    perform pg_temp.anular(v_agua);
    perform pg_temp.igual(pg_temp.cobrando(v), true, 'sin pedidos, el cobro abierto sigue');

    perform pg_temp.anular(v_venta);
    reset role;
    perform pg_temp.igual((select jsonb_agg(jsonb_build_array(status, hotel_stay_id, place_id, room_charged_at, paid_at, commission_rate) order by number)
                             from restaurant_orders where id in (v_a, v_b)),
                          jsonb_build_array(jsonb_build_array('room_charged', v, pg_temp.u('e131'), now(), null, null),
                                            jsonb_build_array('room_charged', v, pg_temp.u('e132'), now(), null, null)), 'los pedidos vuelven a la cuenta');
    perform pg_temp.igual((select jsonb_object_agg(name, stock) from products where id in (pg_temp.u('e123'), pg_temp.u('e177'))),
                          '{"Cerveza": 3, "Limón": 10}'::jsonb, 'y las existencias');
    set local role authenticated;
    perform pg_temp.igual(pg_temp.cobrando(v), false, 'el cobro abierto ya no vale');

    perform pg_temp.como(pg_temp.u('e1f2'));
    perform pg_temp.debe_fallar(format('select pg_temp.vender(%L, %L)', v, v_items), 'La cuenta de la habitación cambió. Vuelve a abrir el cobro desde Hotel.');
    perform pg_temp.igual((select jsonb_build_array(c->'pendingTotal', jsonb_agg(o->'status')) from hotel_cuenta(v) c, jsonb_array_elements(c->'orders') o group by c),
                          '[5075, ["room_charged", "room_charged"]]'::jsonb, 'la cuenta los pide otra vez');
    perform pg_temp.debe_fallar(format('select hotel_dar_salida(%L)', v), 'Falta por cobrar en la habitación 101.');
    v_venta := pg_temp.vender(v, pg_temp.lineas(hotel_preparar_cobro(v, null)), null, pg_temp.con_propina(5075, 873, 140));
    perform pg_temp.igual(pg_temp.reparto(v_venta), '[[850, 153, 85, 1088], [550, 72, 55, 677]]'::jsonb, 'cobrados otra vez');
    reset role;
    perform pg_temp.igual((select jsonb_agg(jsonb_build_array(status, commission_rate) order by number) from restaurant_orders where id in (v_a, v_b)),
                          '[["paid", 8], ["paid", 5]]'::jsonb, 'cada camarero, su comisión');
    perform pg_temp.igual((select jsonb_object_agg(name, stock) from products where id in (pg_temp.u('e123'), pg_temp.u('e177'))),
                          '{"Cerveza": 2, "Limón": 8}'::jsonb, 'y las existencias bajan una sola vez');
    set local role authenticated;
    perform hotel_dar_salida(v);
    raise exception 'deshacer';
  exception when others then
    insert into hot_resultado values ('S3 anular la factura', nullif(sqlerrm, 'deshacer'));
  end;
end $$;

-- S4. Anularla con el huésped ya fuera, y hasta con Hotel apagado: el pedido no se pierde. Sale en «Salidas
--     por cobrar» con el monto completo, también si el resto se dio por perdido, y se cobra desde ahí.
do $$
declare
  v       uuid;
  v_ped   uuid;
  v_venta uuid;
begin
  begin
    perform pg_temp.vaciar();
    set local role authenticated;
    perform pg_temp.como(pg_temp.u('e1f2'));
    v := pg_temp.entrar('e141', 'e161', 1);
    v_ped := pg_temp.cargar(v, 'e121');
    perform pg_temp.como(pg_temp.u('e1f2'));
    v_venta := pg_temp.cobrar(v);
    perform hotel_dar_salida(v);
    perform pg_temp.modulo('hotel', false);
    perform pg_temp.anular(v_venta);
    perform pg_temp.modulo('hotel', true);
    perform pg_temp.igual(pg_temp.pedido(v_ped), jsonb_build_array('room_charged', v, null), 'el pedido sigue siendo de la habitación');
    perform pg_temp.como(pg_temp.u('e1f2'));
    perform pg_temp.igual((select jsonb_agg(jsonb_build_array(stay_id, status, pending)) from hotel_saldos(pg_temp.u('e1b1'))),
                          jsonb_build_array(jsonb_build_array(v, 'checked_out', 2650)), 'en «Salidas por cobrar», completo');
    perform pg_temp.cobrar(v);
    perform pg_temp.igual((select count(*)::int from hotel_saldos(pg_temp.u('e1b1'))), 0, 'cobrada, ya no sale');

    v := pg_temp.entrar('e142', 'e161', 1);
    v_ped := pg_temp.cargar(v, 'e121');
    perform pg_temp.como(pg_temp.u('e1f2'));
    v_venta := pg_temp.cobrar(v, array[v_ped]);
    perform pg_temp.como(pg_temp.u('e1f3'));
    perform hotel_cerrar_sin_pagar(v, 'Se fue');
    perform pg_temp.anular(v_venta);
    perform pg_temp.como(pg_temp.u('e1f2'));
    perform pg_temp.igual((select jsonb_agg(jsonb_build_array(stay_id, status, pending)) from hotel_saldos(pg_temp.u('e1b1'))),
                          jsonb_build_array(jsonb_build_array(v, 'checked_out', 2650)), 'cerrada sin pagar la noche, también');
    raise exception 'deshacer';
  exception when others then
    insert into hot_resultado values ('S4 anular con el huésped fuera', nullif(sqlerrm, 'deshacer'));
  end;
end $$;

-- S5. Después de anular, el pedido se regresa al Restaurante y se cobra allá. Uno que ya se había abierto
--     otra vez (se anuló la parte cobrada allá) se queda abierto, y debe todo.
do $$
declare
  v       uuid;
  v_ped   uuid;
  v_parte uuid;
  v_venta uuid;
begin
  begin
    perform pg_temp.vaciar();
    set local role authenticated;
    perform pg_temp.como(pg_temp.u('e1f2'));
    v := pg_temp.entrar('e141', 'e161', 1);
    perform pg_temp.como(pg_temp.u('e1f7'));
    v_ped := pg_temp.cargado('e131', v);
    perform pg_temp.como(pg_temp.u('e1f2'));
    v_venta := pg_temp.cobrar(v, array[v_ped]);
    perform pg_temp.anular(v_venta);
    perform pg_temp.como(pg_temp.u('e1f7'));
    perform pg_temp.igual(restaurante_regresar_pedido(v_ped), true, 'vuelve a su mesa');
    perform pg_temp.igual(pg_temp.pedido(v_ped), jsonb_build_array('open', null, pg_temp.u('e131')), 'abierto');
    v_venta := pg_temp.cobrar_pedido(v_ped);
    perform pg_temp.igual((select total from sales where id = v_venta), 850::numeric, 'se cobra en el Restaurante');
    perform pg_temp.igual(pg_temp.pedido(v_ped)->>0, 'paid', 'cobrado');

    v_ped := pg_temp.pedir('e132');
    perform pg_temp.plato(v_ped, 'e121'), pg_temp.plato(v_ped, 'e122');
    v_parte := pg_temp.cobrar_pedido(v_ped, pg_temp.su_plato(v_ped, 'e121'));
    perform restaurante_cargar_a_habitacion(v_ped, v);
    perform pg_temp.como(pg_temp.u('e1f2'));
    v_venta := pg_temp.cobrar(v, array[v_ped]);
    perform pg_temp.anular(v_parte);
    perform pg_temp.como(pg_temp.u('e1f7'));
    perform restaurante_reabrir_pedido(v_ped);
    perform pg_temp.anular(v_venta);
    perform pg_temp.igual(pg_temp.pedido(v_ped), jsonb_build_array('open', null, pg_temp.u('e132')), 'el que ya estaba abierto, igual');
    perform pg_temp.como(pg_temp.u('e1f2'));
    perform pg_temp.igual(pg_temp.debe(v), '[1800, 0]'::jsonb, 'la habitación no lo debe');
    perform pg_temp.como(pg_temp.u('e1f7'));
    v_venta := pg_temp.cobrar_pedido(v_ped);
    perform pg_temp.igual((select total from sales where id = v_venta), 1250::numeric, 'debe todo');
    raise exception 'deshacer';
  exception when others then
    insert into hot_resultado values ('S5 regresarlo después de anular', nullif(sqlerrm, 'deshacer'));
  end;
end $$;

-- S6. Un pedido con dos pagos, la cena en el Restaurante y el desayuno con la habitación: al anular esta
--     factura debe solo el desayuno. Si después se anula la otra, debe todo a la habitación.
do $$
declare
  v       uuid;
  v_ped   uuid;
  v_parte uuid;
  v_venta uuid;
begin
  begin
    perform pg_temp.vaciar();
    set local role authenticated;
    perform pg_temp.como(pg_temp.u('e1f2'));
    v := pg_temp.entrar('e141', 'e161', 1);
    perform pg_temp.como(pg_temp.u('e1f7'));
    v_ped := pg_temp.pedir('e131');
    perform pg_temp.plato(v_ped, 'e121'), pg_temp.plato(v_ped, 'e122');
    v_parte := pg_temp.cobrar_pedido(v_ped, pg_temp.su_plato(v_ped, 'e121'));
    perform restaurante_cargar_a_habitacion(v_ped, v);
    perform pg_temp.como(pg_temp.u('e1f2'));
    v_venta := pg_temp.cobrar(v);
    perform pg_temp.anular(v_venta);
    perform pg_temp.igual(pg_temp.pedido(v_ped), jsonb_build_array('room_charged', v, pg_temp.u('e131')), 'vuelve a la cuenta');
    perform pg_temp.como(pg_temp.u('e1f2'));
    perform pg_temp.igual((select jsonb_agg(f) from jsonb_array_elements(pg_temp.faltan(v)) f where f->>0 not like 'Habitación%'),
                          '[["Desayuno", 1, 400]]'::jsonb, 'debe solo lo de esta factura');
    perform pg_temp.anular(v_parte);
    perform pg_temp.como(pg_temp.u('e1f2'));
    perform pg_temp.igual(pg_temp.debe(v), '[3050, 0]'::jsonb, 'con la otra anulada, todo');
    v_venta := pg_temp.cobrar(v);
    perform pg_temp.igual(pg_temp.reparto(v_venta), '[[1250, 0, 0, 1250]]'::jsonb, 'se cobra junto');
    raise exception 'deshacer';
  exception when others then
    insert into hot_resultado values ('S6 anular uno con dos pagos', nullif(sqlerrm, 'deshacer'));
  end;
end $$;

-- S7. Con algo devuelto, «Anular venta» no deja. Si de todos modos queda anulada (aquí, a mano), cada pedido
--     debe solo lo que no se devolvió, y el que se devolvió completo no vuelve a la cuenta.
do $$
declare
  v       uuid;
  v_a     uuid;
  v_b     uuid;
  v_c     uuid;
  v_plato uuid;
  v_venta uuid;
begin
  begin
    perform pg_temp.vaciar();
    set local role authenticated;
    perform pg_temp.como(pg_temp.u('e1f2'));
    v := pg_temp.entrar('e141', 'e161', 1);
    v_a := pg_temp.cargar(v, 'e121', 'e122');
    v_b := pg_temp.cargar(v, 'e121');
    v_c := pg_temp.pedir('e131');
    v_plato := pg_temp.plato(v_c, 'e123', 3);
    perform restaurante_cargar_a_habitacion(v_c, v);
    perform pg_temp.como(pg_temp.u('e1f2'));
    v_venta := pg_temp.cobrar(v);
    perform pg_temp.devolver_plato(v_venta, pg_temp.su_plato(v_a, 'e121'));
    perform pg_temp.devolver_plato(v_venta, pg_temp.su_plato(v_b, 'e121'));
    perform pg_temp.devolver_plato(v_venta, v_plato, 1);
    perform pg_temp.debe_fallar(format('select pg_temp.anular(%L)', v_venta), 'Esta venta tiene devoluciones. Devuelve lo que queda en vez de anularla.');
    reset role;
    update sales set cancelled_at = now() where id = v_venta;
    set local role authenticated;
    perform pg_temp.igual(jsonb_build_array(pg_temp.pedido(v_a)->0, pg_temp.pedido(v_b)->0, pg_temp.pedido(v_c)->0),
                          '["room_charged", "paid", "room_charged"]'::jsonb, 'el que quedó sin platos no vuelve');
    perform pg_temp.como(pg_temp.u('e1f2'));
    perform pg_temp.igual((select jsonb_agg(f) from jsonb_array_elements(pg_temp.faltan(v)) f where f->>0 not like 'Habitación%'),
                          '[["Cerveza", 2, 150], ["Desayuno", 1, 400]]'::jsonb, 'deben lo que no se devolvió');
    raise exception 'deshacer';
  exception when others then
    insert into hot_resultado values ('S7 devolver y después anular', nullif(sqlerrm, 'deshacer'));
  end;
end $$;

-- S8. Reporte de Cocina: de una factura de habitación, cada mesa se lleva lo de sus pedidos, sin lo devuelto,
--     y los platos salen de sus líneas; ni la noche ni la toalla suelta. El tiempo de la mesa llega hasta que
--     el pedido se cargó, no hasta que el huésped pagó. Uno con dos pagos es una sola cuenta.
do $$
declare
  v       uuid;
  v_a     uuid;
  v_b     uuid;
  v_d     uuid;
  v_ib    uuid;
  v_venta uuid;
  v_otra  uuid;
  v_rep   jsonb;
begin
  begin
    perform pg_temp.vaciar();
    perform pg_temp.diez('aparte', 'aparte');
    update products set itbis = true where id = pg_temp.u('e121');
    set local role authenticated;
    perform pg_temp.como(pg_temp.u('e1f2'));
    v := pg_temp.entrar('e141', 'e161', 1);
    perform pg_temp.como(pg_temp.u('e1f7'));
    v_a := pg_temp.pedir('e131');
    perform pg_temp.plato(v_a, 'e121'), pg_temp.plato(v_a, 'e123');
    v_b := pg_temp.pedir('e132');
    v_ib := pg_temp.plato(v_b, 'e122', 2);
    perform restaurante_cargar_a_habitacion(v_a, v), restaurante_cargar_a_habitacion(v_b, v);
    perform pg_temp.cargar(v, 'e122'); -- sin mesa
    reset role;
    update restaurant_orders set created_at = now() - interval '2 days 45 minutes', room_charged_at = now() - interval '2 days' where id = v_a;
    set local role authenticated;
    perform pg_temp.como(pg_temp.u('e1f2'));
    -- 1,800 + 850 + 150 + 800 + 400 + la toalla de 25. ITBIS de la noche y la cena; 10 % de todo menos la toalla.
    v_venta := pg_temp.vender(v, pg_temp.lineas(hotel_preparar_cobro(v, null)) || pg_temp.toalla(), null, pg_temp.con_propina(4025, 477, 400));

    perform pg_temp.como(pg_temp.u('e1f1'));
    v_rep := restaurante_reporte_cocina(pg_temp.u('e1b1'), now() - interval '1 hour', now() + interval '1 hour');
    perform pg_temp.igual((select jsonb_agg(jsonb_build_array(m->'nombre', m->'cuentas', m->'platos', m->'vendido', m->'minutosPromedio') order by m->>'nombre')
                             from jsonb_array_elements(v_rep->'mesas') m), '[["Mesa 1", 1, 2, 1000, 45], ["Mesa 2", 1, 2, 800, 0]]'::jsonb, 'cada mesa, lo suyo');
    perform pg_temp.igual((select jsonb_agg(jsonb_build_array(p->'nombre', p->'cantidad', p->'vendido') order by p->>'nombre')
                             from jsonb_array_elements(v_rep->'platos') p), '[["Cena", 1, 850], ["Cerveza", 1, 150], ["Desayuno", 3, 1200]]'::jsonb, 'los platos');
    perform pg_temp.igual(restaurante_reporte_cocina(null, now() - interval '1 hour', now() + interval '1 hour')->'mesas', v_rep->'mesas', 'de toda la empresa');
    perform pg_temp.igual(restaurante_reporte_cocina(pg_temp.u('e1b1'), now() - interval '2 hours', now() - interval '1 hour')->'platos', '[]'::jsonb, 'otro rato, nada');
    perform pg_temp.igual(restaurante_reporte_cocina(pg_temp.u('e1b2'), now() - interval '1 hour', now() + interval '1 hour')->'mesas', '[]'::jsonb, 'otra sucursal, nada');

    -- Un desayuno devuelto de la Mesa 2, y en la Mesa 1 una cena pagada allá con su cerveza en la habitación.
    perform pg_temp.devolver_plato(v_venta, v_ib, 1);
    perform pg_temp.como(pg_temp.u('e1f7'));
    v_d := pg_temp.pedir('e131');
    perform pg_temp.plato(v_d, 'e121'), pg_temp.plato(v_d, 'e123');
    perform restaurante_preparar_parte(v_d, jsonb_build_array(jsonb_build_object('item_id', pg_temp.su_plato(v_d, 'e121'), 'quantity', 1)));
    perform pg_temp.vender(null, pg_temp.lineas_pedido(v_d, pg_temp.su_plato(v_d, 'e121')), null,
                           pg_temp.con_propina(850, 0, 85) || jsonb_build_object('restaurant_order_id', v_d));
    perform restaurante_cargar_a_habitacion(v_d, v);
    perform pg_temp.como(pg_temp.u('e1f2'));
    v_otra := pg_temp.vender(v, pg_temp.lineas(hotel_preparar_cobro(v, null)), null, pg_temp.con_propina(150, 0, 15));
    perform pg_temp.como(pg_temp.u('e1f1'));
    v_rep := restaurante_reporte_cocina(pg_temp.u('e1b1'), now() - interval '1 hour', now() + interval '1 hour');
    perform pg_temp.igual((select jsonb_agg(jsonb_build_array(m->'nombre', m->'cuentas', m->'platos', m->'vendido') order by m->>'nombre')
                             from jsonb_array_elements(v_rep->'mesas') m), '[["Mesa 1", 2, 4, 2000], ["Mesa 2", 1, 1, 400]]'::jsonb, 'sin lo devuelto, y con dos pagos');
    perform pg_temp.igual((select jsonb_agg(jsonb_build_array(p->'nombre', p->'cantidad', p->'vendido') order by p->>'nombre')
                             from jsonb_array_elements(v_rep->'platos') p), '[["Cena", 2, 1700], ["Cerveza", 2, 300], ["Desayuno", 2, 800]]'::jsonb, 'los platos, sin lo devuelto');

    perform pg_temp.anular(v_otra);
    perform pg_temp.igual((select jsonb_agg(m->'vendido' order by m->>'nombre') from jsonb_array_elements(
                             restaurante_reporte_cocina(pg_temp.u('e1b1'), now() - interval '1 hour', now() + interval '1 hour')->'mesas') m),
                          '[1850, 400]'::jsonb, 'anulada, no cuenta');
    raise exception 'deshacer';
  exception when others then
    insert into hot_resultado values ('S8 el reporte de cocina', nullif(sqlerrm, 'deshacer'));
  end;
end $$;

-- S9. Devolver toma los pedidos y todos sus platos antes que la caja, las existencias y la estadía, aunque la
--     empresa no tenga recetas. Se ve con una devolución que se cae en la caja: lo que ya había tomado queda
--     marcado. En una venta sin habitación, como siempre, no toma los platos que no devuelve.
do $$
declare
  v        uuid;
  v_a      uuid;
  v_b      uuid;
  v_venta  uuid;
  v_suelta uuid;
  v_ia     uuid;
  v_ib     uuid;
  v_marcas text[];
begin
  begin
    perform pg_temp.vaciar();
    delete from recipe_items where company_id = pg_temp.u('e1a0');
    set local role authenticated;
    perform pg_temp.como(pg_temp.u('e1f2'));
    v := pg_temp.entrar('e141', 'e161', 1);
    v_a := pg_temp.cargar(v, 'e121');
    perform pg_temp.como(pg_temp.u('e1f2'));
    v_venta := pg_temp.cobrar(v);
    perform pg_temp.como(pg_temp.u('e1f7'));
    v_b := pg_temp.pedir('e131');
    perform pg_temp.plato(v_b, 'e121');
    v_suelta := pg_temp.cobrar_pedido(v_b);
    reset role;
    -- Otro plato en cada pedido, recién hecho y sin tomar.
    insert into restaurant_order_items
      select (jsonb_populate_record(i, jsonb_build_object('id', gen_random_uuid(), 'status', 'void'))).* from restaurant_order_items i where i.order_id = v_a
      returning id into v_ia;
    insert into restaurant_order_items
      select (jsonb_populate_record(i, jsonb_build_object('id', gen_random_uuid(), 'status', 'void'))).* from restaurant_order_items i where i.order_id = v_b
      returning id into v_ib;
    -- A los pedidos ya los marcó ese plato: se mira si la marca cambia.
    select array_agg(xmax::text order by number) into v_marcas from restaurant_orders where id in (v_a, v_b);
    insert into company_modules (company_id, module_key, enabled) values (pg_temp.u('e1a0'), 'caja', true);
    update branches set caja_enabled = true where id = pg_temp.u('e1b1');
    set local role authenticated;
    perform pg_temp.igual(jsonb_build_array(pg_temp.tomado(v_ia), pg_temp.tomado(v_ib)), '[false, false]'::jsonb, 'antes de devolver');
    perform pg_temp.debe_fallar(format('select pg_temp.devolver_plato(%L, restaurant_item_id, 1, ''cash'') from sale_items where sale_id = %L and restaurant_item_id is not null', v_venta, v_venta),
                                'No hay una caja abierta en esta sucursal. Abre caja antes de devolver efectivo.');
    perform pg_temp.debe_fallar(format('select pg_temp.devolver_plato(%L, restaurant_item_id, 1, ''cash'') from sale_items where sale_id = %L and restaurant_item_id is not null', v_suelta, v_suelta),
                                'No hay una caja abierta en esta sucursal. Abre caja antes de devolver efectivo.');
    perform pg_temp.igual(jsonb_build_array(pg_temp.tomado(v_ia), pg_temp.tomado(v_ib)), '[true, false]'::jsonb, 'solo los de la habitación');
    reset role;
    perform pg_temp.igual((select jsonb_agg(xmax::text <> v_marcas[n] order by n) from (select xmax, row_number() over (order by number) n from restaurant_orders
                                                                                          where id in (v_a, v_b)) o), '[true, false]'::jsonb, 'y su pedido');
    raise exception 'deshacer';
  exception when others then
    insert into hot_resultado values ('S9 lo que toma al devolver', nullif(sqlerrm, 'deshacer'));
  end;
end $$;

-- Los S10 a S14 parten de un pedido con dos pagos que se volvió a abrir: la cena se cobró en el Restaurante y
-- el desayuno con la habitación (p_hab), se anuló la cena y se reabrió. Queda en la Mesa 1 y puesta la camarera.
create function pg_temp.reabierto(p_stay uuid, out p_pedido uuid, out p_hab uuid) language plpgsql as $$
declare
  v_parte uuid;
begin
  perform pg_temp.como(pg_temp.u('e1f7'));
  p_pedido := pg_temp.pedir('e131');
  perform pg_temp.plato(p_pedido, 'e121'), pg_temp.plato(p_pedido, 'e122');
  v_parte := pg_temp.cobrar_pedido(p_pedido, pg_temp.su_plato(p_pedido, 'e121'));
  perform restaurante_cargar_a_habitacion(p_pedido, p_stay);
  perform pg_temp.como(pg_temp.u('e1f2'));
  p_hab := pg_temp.cobrar(p_stay, array[p_pedido]);
  perform pg_temp.anular(v_parte);
  perform pg_temp.como(pg_temp.u('e1f7'));
  perform restaurante_reabrir_pedido(p_pedido);
end $$;

-- Lo que falta de los pedidos en la cuenta de la habitación. Queda puesta recepción.
create function pg_temp.debe_platos(p_stay uuid) returns jsonb language plpgsql as $$
begin
  perform pg_temp.como(pg_temp.u('e1f2'));
  return (select coalesce(jsonb_agg(f), '[]'::jsonb) from jsonb_array_elements(pg_temp.faltan(p_stay)) f where f->>0 not like 'Habitación%');
end $$;

-- S10. La cena se vuelve a cobrar en el Restaurante y después se anula la factura de la habitación: el pedido
--      vuelve a la cuenta debiendo solo el desayuno. Al reabrirlo perdió la fecha de carga: vale la del último pago,
--      y en Cocina la mesa no sale con días.
do $$
declare
  v     uuid;
  v_ped uuid;
  v_hab uuid;
begin
  begin
    perform pg_temp.vaciar();
    set local role authenticated;
    perform pg_temp.como(pg_temp.u('e1f2'));
    v := pg_temp.entrar('e141', 'e161', 1);
    select p_pedido, p_hab into v_ped, v_hab from pg_temp.reabierto(v);
    perform pg_temp.cobrar_pedido(v_ped);
    perform pg_temp.igual(pg_temp.pedido(v_ped), jsonb_build_array('paid', null, pg_temp.u('e131')), 'cobrado otra vez allá');
    reset role;
    update restaurant_orders set created_at = now() - interval '2 days 45 minutes', paid_at = now() - interval '2 days' where id = v_ped;
    set local role authenticated;
    perform pg_temp.anular(v_hab);
    reset role;
    perform pg_temp.igual((select jsonb_build_array(status, hotel_stay_id, room_charged_at, room_charged_by) from restaurant_orders where id = v_ped),
                          jsonb_build_array('room_charged', v, now() - interval '2 days', pg_temp.u('e1f1')), 'vuelve a la cuenta, con la fecha del último pago');
    set local role authenticated;
    perform pg_temp.igual((select jsonb_agg(jsonb_build_array(m->'vendido', m->'minutosPromedio')) from jsonb_array_elements(
                             restaurante_reporte_cocina(pg_temp.u('e1b1'), now() - interval '1 hour', now() + interval '1 hour')->'mesas') m),
                          '[[850, 45]]'::jsonb, 'los minutos de la mesa');
    perform pg_temp.igual(pg_temp.debe_platos(v), '[["Desayuno", 1, 400]]'::jsonb, 'debe solo la parte de esta factura');
    raise exception 'deshacer';
  exception when others then
    insert into hot_resultado values ('S10 cobrado otra vez y anular', nullif(sqlerrm, 'deshacer'));
  end;
end $$;

-- S11. No se une a otra mesa, ni otra a ella: sus platos cambiarían de pedido y la factura de la habitación
--      quedaría apuntada en el que ya no los tiene. Devolver el desayuno sigue cuadrando. Con la factura anulada, sí.
do $$
declare
  v       uuid;
  v_ped   uuid;
  v_hab   uuid;
  v_otro  uuid;
  v_venta uuid;
begin
  begin
    perform pg_temp.vaciar();
    set local role authenticated;
    perform pg_temp.como(pg_temp.u('e1f2'));
    v := pg_temp.entrar('e141', 'e161', 1);
    select p_pedido, p_hab into v_ped, v_hab from pg_temp.reabierto(v);
    v_otro := pg_temp.pedir('e132');
    perform pg_temp.plato(v_otro, 'e123');
    perform pg_temp.debe_fallar(format('select restaurante_unir_mesa(%L, %L)', v_otro, pg_temp.u('e131')), 'No se puede unir: una de las cuentas ya tiene partes cobradas.');
    perform pg_temp.debe_fallar(format('select restaurante_unir_mesa(%L, %L)', v_ped, pg_temp.u('e132')), 'No se puede unir: una de las cuentas ya tiene partes cobradas.');

    begin
      perform pg_temp.devolver_plato(v_hab, pg_temp.su_plato(v_ped, 'e122'));
      perform pg_temp.igual(pg_temp.devuelto(v_hab), '[[400, 0, 0, 400]]'::jsonb, 'una sola fila');
      perform pg_temp.igual(pg_temp.descuadres(v_hab), '[]'::jsonb, 'cuadra');
      raise exception 'deshacer';
    exception when others then
      if sqlerrm <> 'deshacer' then raise; end if;
    end;

    perform pg_temp.anular(v_hab);
    perform pg_temp.como(pg_temp.u('e1f7'));
    perform restaurante_unir_mesa(v_otro, pg_temp.u('e131'));
    v_venta := pg_temp.cobrar_pedido(v_otro);
    perform pg_temp.igual((select total from sales where id = v_venta), 1400::numeric, 'unido, se cobra todo');
    perform pg_temp.igual(pg_temp.debe_platos(v), '[]'::jsonb, 'la habitación no debe platos');
    raise exception 'deshacer';
  exception when others then
    insert into hot_resultado values ('S11 unir mesas', nullif(sqlerrm, 'deshacer'));
  end;
end $$;

-- S12. No se cancela: el huésped ya pagó el desayuno. Con la factura anulada, sí.
do $$
declare
  v     uuid;
  v_ped uuid;
  v_hab uuid;
begin
  begin
    perform pg_temp.vaciar();
    set local role authenticated;
    perform pg_temp.como(pg_temp.u('e1f2'));
    v := pg_temp.entrar('e141', 'e161', 1);
    select p_pedido, p_hab into v_ped, v_hab from pg_temp.reabierto(v);
    perform pg_temp.como(pg_temp.u('e1f1'));
    perform pg_temp.debe_fallar(format('select restaurante_cancelar_pedido(%L, %L)', v_ped, 'Se fue'), 'Este pedido tiene partes cobradas. Anula sus facturas primero.');
    perform pg_temp.igual(pg_temp.pedido(v_ped)->>0, 'open', 'sigue abierto');
    perform pg_temp.anular(v_hab);
    perform restaurante_cancelar_pedido(v_ped, 'Se fue');
    perform pg_temp.igual(pg_temp.pedido(v_ped)->>0, 'cancelled', 'sin nada cobrado, se cancela');
    raise exception 'deshacer';
  exception when others then
    insert into hot_resultado values ('S12 cancelar el pedido', nullif(sqlerrm, 'deshacer'));
  end;
end $$;

-- S13. Cargado otra vez, anular la cena, lo único que faltaba, lo deja cobrado y no cancelado. Si después se anula
--      la factura de la habitación, el desayuno se debe ahí.
do $$
declare
  v     uuid;
  v_ped uuid;
  v_hab uuid;
begin
  begin
    perform pg_temp.vaciar();
    set local role authenticated;
    perform pg_temp.como(pg_temp.u('e1f2'));
    v := pg_temp.entrar('e141', 'e161', 1);
    select p_pedido, p_hab into v_ped, v_hab from pg_temp.reabierto(v);
    perform restaurante_cargar_a_habitacion(v_ped, v);
    perform pg_temp.como(pg_temp.u('e1f1'));
    perform restaurante_anular_plato(pg_temp.su_plato(v_ped, 'e121'), 'No la quiso');
    perform pg_temp.igual(pg_temp.pedido(v_ped)->>0, 'paid', 'queda cobrado');
    perform pg_temp.igual(pg_temp.debe_platos(v), '[]'::jsonb, 'no debe platos');
    perform pg_temp.anular(v_hab);
    perform pg_temp.igual(pg_temp.pedido(v_ped), jsonb_build_array('room_charged', v, pg_temp.u('e131')), 'vuelve a la cuenta');
    perform pg_temp.igual(pg_temp.debe_platos(v), '[["Desayuno", 1, 400]]'::jsonb, 'debe el desayuno');
    raise exception 'deshacer';
  exception when others then
    insert into hot_resultado values ('S13 anular lo que faltaba, cargado', nullif(sqlerrm, 'deshacer'));
  end;
end $$;

-- S14. Lo mismo sin cargarlo otra vez: abierto, también queda cobrado, como cuando la parte pagada es del Restaurante.
do $$
declare
  v     uuid;
  v_ped uuid;
  v_hab uuid;
begin
  begin
    perform pg_temp.vaciar();
    set local role authenticated;
    perform pg_temp.como(pg_temp.u('e1f2'));
    v := pg_temp.entrar('e141', 'e161', 1);
    select p_pedido, p_hab into v_ped, v_hab from pg_temp.reabierto(v);
    perform pg_temp.como(pg_temp.u('e1f1'));
    perform restaurante_anular_plato(pg_temp.su_plato(v_ped, 'e121'), 'No la quiso');
    perform pg_temp.igual(pg_temp.pedido(v_ped)->>0, 'paid', 'queda cobrado');
    perform pg_temp.anular(v_hab);
    perform pg_temp.igual(pg_temp.pedido(v_ped), jsonb_build_array('room_charged', v, pg_temp.u('e131')), 'vuelve a la cuenta');
    perform pg_temp.igual(pg_temp.debe_platos(v), '[["Desayuno", 1, 400]]'::jsonb, 'debe el desayuno');
    raise exception 'deshacer';
  exception when others then
    insert into hot_resultado values ('S14 anular lo que faltaba, abierto', nullif(sqlerrm, 'deshacer'));
  end;
end $$;

-- S15. La factura con pedidos, a crédito y con un inicial: el cliente queda debiendo el resto con el 10 % de los
--      platos, los pedidos quedan cobrados y el huésped se puede ir. Al anularla ya no debe eso, su inicial se
--      anula, los pedidos y las existencias vuelven, y la habitación sale en «Salidas por cobrar» con todo. Se cobra
--      otra vez, de contado.
do $$
declare
  v         uuid;
  v_a       uuid;
  v_b       uuid;
  v_venta   uuid;
  v_debia   numeric;
  v_credito jsonb := jsonb_build_object('payment_method', 'credit', 'payment_status', 'credit', 'amount_paid', 0, 'customer_id', pg_temp.u('e181'));
begin
  begin
    perform pg_temp.vaciar();
    perform pg_temp.diez('aparte', 'no');
    update products set itbis = true where id in (pg_temp.u('e121'), pg_temp.u('e122'));
    insert into recipe_items (company_id, product_id, ingredient_id, quantity) values (pg_temp.u('e1a0'), pg_temp.u('e121'), pg_temp.u('e177'), 2);
    update products set stock = 10 where id = pg_temp.u('e177');
    set local role authenticated;
    perform pg_temp.como(pg_temp.u('e1f2'));
    -- El cliente ya debe de otra venta.
    perform pg_temp.vender(null, pg_temp.toalla(), null, v_credito);
    reset role;
    v_debia := (select credit_balance from customers where id = pg_temp.u('e181'));
    set local role authenticated;
    v := pg_temp.entrar('e141', 'e161', 1);
    v_a := pg_temp.cargar(v, 'e121');
    v_b := pg_temp.cargar(v, 'e122', 'e123');
    perform pg_temp.como(pg_temp.u('e1f2'));
    v_venta := pg_temp.vender(v, pg_temp.lineas(hotel_preparar_cobro(v, null)), null, pg_temp.con_propina(3200, 549, 140)
      || v_credito || '{"amount_paid": 1000}');
    reset role;
    perform pg_temp.igual((select jsonb_build_array(payment_status, total, amount_paid) from sales where id = v_venta),
                          '["credit", 3889, 1000]'::jsonb, 'a crédito');
    perform pg_temp.igual((select credit_balance from customers where id = pg_temp.u('e181')), v_debia + 2889, 'debe 2,889 más');
    perform pg_temp.igual(pg_temp.reparto(v_venta), '[[850, 153, 85, 1088], [550, 72, 55, 677]]'::jsonb, 'lo de cada pedido');
    perform pg_temp.igual(pg_temp.descuadres(v_venta), '[]'::jsonb, 'cuadra con la factura');
    perform pg_temp.igual(jsonb_build_array(pg_temp.pedido(v_a)->0, pg_temp.pedido(v_b)->0), '["paid", "paid"]'::jsonb, 'los pedidos, cobrados');
    perform pg_temp.igual((select jsonb_object_agg(name, stock) from products where id in (pg_temp.u('e123'), pg_temp.u('e177'))),
                          '{"Cerveza": 2, "Limón": 8}'::jsonb, 'lo que bajó');
    set local role authenticated;
    perform pg_temp.igual(pg_temp.debe(v), '[0, 0]'::jsonb, 'la habitación no debe');
    perform hotel_dar_salida(v);

    perform pg_temp.anular(v_venta, null);
    reset role;
    perform pg_temp.igual((select credit_balance from customers where id = pg_temp.u('e181')), v_debia, 'anulada: solo lo de antes');
    perform pg_temp.igual((select jsonb_agg(jsonb_build_array(kind, amount, voided_at is not null)) from credit_payments where sale_id = v_venta),
                          '[["down_payment", 1000, true]]'::jsonb, 'el inicial, anulado');
    perform pg_temp.igual(jsonb_build_array(pg_temp.pedido(v_a), pg_temp.pedido(v_b)),
                          jsonb_build_array(jsonb_build_array('room_charged', v, null), jsonb_build_array('room_charged', v, null)), 'los pedidos vuelven a la cuenta');
    perform pg_temp.igual((select jsonb_object_agg(name, stock) from products where id in (pg_temp.u('e123'), pg_temp.u('e177'))),
                          '{"Cerveza": 3, "Limón": 10}'::jsonb, 'y las existencias');
    set local role authenticated;
    perform pg_temp.como(pg_temp.u('e1f2'));
    perform pg_temp.igual((select jsonb_agg(jsonb_build_array(stay_id, status, pending)) from hotel_saldos(pg_temp.u('e1b1'))),
                          jsonb_build_array(jsonb_build_array(v, 'checked_out', 3200)), 'en «Salidas por cobrar», completo');

    v_venta := pg_temp.vender(v, pg_temp.lineas(hotel_preparar_cobro(v, null)), null, pg_temp.con_propina(3200, 549, 140));
    reset role;
    perform pg_temp.igual(pg_temp.reparto(v_venta), '[[850, 153, 85, 1088], [550, 72, 55, 677]]'::jsonb, 'cobrados otra vez');
    perform pg_temp.igual((select credit_balance from customers where id = pg_temp.u('e181')), v_debia, 'de contado, sin deuda nueva');
    perform pg_temp.igual((select jsonb_object_agg(name, stock) from products where id in (pg_temp.u('e123'), pg_temp.u('e177'))),
                          '{"Cerveza": 2, "Limón": 8}'::jsonb, 'bajan una sola vez');
    raise exception 'deshacer';
  exception when others then
    insert into hot_resultado values ('S15 a crédito con pedidos, y anularla', nullif(sqlerrm, 'deshacer'));
  end;
end $$;

-- ---------------------------------------------------------------------------
-- El enlace de reservas (N*, entrega 4, Task 2, 20261229100000)
-- ---------------------------------------------------------------------------
-- El cliente no tiene sesión: llama como `anon`. Las fechas se cuentan desde hoy en RD, y lo que «ya pasó»
-- se arma con la hora de entrada o la gracia, así que da igual a qué hora corra. Cada caso empieza con
-- pg_temp.enlazar() y se deshace al terminar.

-- Lo que falta para los casos: el tipo …e116 «Villa» de …e1b1, con una sola habitación, la 106 (…e146), y
-- sus tarifas …e16a «Noche» (2,000), …e16b «3 horas» (600, exenta de ITBIS) y …e16c «6 horas» (1,000).
select set_config('request.jwt.claims', '', true);
insert into hotel_room_types (id, company_id, branch_id, name, description, capacity) values
  (pg_temp.u('e116'), pg_temp.u('e1a0'), pg_temp.u('e1b1'), 'Villa', 'Con piscina', 4);
insert into hotel_rooms (id, company_id, branch_id, type_id, name) values
  (pg_temp.u('e146'), pg_temp.u('e1a0'), pg_temp.u('e1b1'), pg_temp.u('e116'), '106');
insert into products (id, company_id, branch_id, name, price, stock, tracks_stock, itbis, es_servicio) values
  (pg_temp.u('e19a'), pg_temp.u('e1a0'), pg_temp.u('e1b1'), 'Villa · Noche', 2000, 0, false, true, true),
  (pg_temp.u('e19b'), pg_temp.u('e1a0'), pg_temp.u('e1b1'), 'Villa · 3 horas', 600, 0, false, false, true),
  (pg_temp.u('e19c'), pg_temp.u('e1a0'), pg_temp.u('e1b1'), 'Villa · 6 horas', 1000, 0, false, true, true);
insert into hotel_rates (id, company_id, branch_id, room_type_id, product_id, name, kind, price, hours, position) values
  (pg_temp.u('e16a'), pg_temp.u('e1a0'), pg_temp.u('e1b1'), pg_temp.u('e116'), pg_temp.u('e19a'), 'Noche', 'night', 2000, null, 0),
  (pg_temp.u('e16b'), pg_temp.u('e1a0'), pg_temp.u('e1b1'), pg_temp.u('e116'), pg_temp.u('e19b'), '3 horas', 'hours', 600, 3, 1),
  (pg_temp.u('e16c'), pg_temp.u('e1a0'), pg_temp.u('e1b1'), pg_temp.u('e116'), pg_temp.u('e19c'), '6 horas', 'hours', 1000, 6, 2);

-- El día de hoy en RD.
create function pg_temp.hoy() returns date language sql stable as $$
  select (now() at time zone 'America/Santo_Domingo')::date
$$;

-- Quién llama: el cliente (sin sesión), alguien con sesión, o el dueño de las tablas.
create function pg_temp.soy_cliente() returns void language plpgsql as $$
begin
  set local role anon;
  perform set_config('request.jwt.claims', '{"role": "anon"}', true);
end $$;
create function pg_temp.soy(p_quien text) returns void language plpgsql as $$
begin
  set local role authenticated;
  perform pg_temp.como(pg_temp.u(p_quien));
end $$;
create function pg_temp.soy_dueno() returns void language plpgsql as $$
begin
  reset role;
  perform set_config('request.jwt.claims', '', true);
end $$;

-- Todo libre, con el enlace encendido y solo la «Villa» en él. Queda el dueño.
create function pg_temp.enlazar(p_deposito text default 'none', p_porciento int default null) returns void
language plpgsql as $$
begin
  perform pg_temp.soy_dueno();
  perform pg_temp.sin_deposito();
  perform pg_temp.pide(p_deposito, p_porciento);
  update hotel_settings set link_enabled = true, link_code = 'PruebaHt234567' where branch_id = pg_temp.u('e1b1');
  update hotel_rates set on_link = (room_type_id = pg_temp.u('e116')) where branch_id = pg_temp.u('e1b1');
end $$;

-- Lo que ve quien busca: dos noches dentro de 40 días. `p` pisa claves.
create function pg_temp.buscar(p jsonb default '{}') returns jsonb language plpgsql as $$
begin
  return hotel_enlace_disponibles('PruebaHt234567',
    jsonb_build_object('forma', 'night', 'dia', pg_temp.hoy() + 40, 'noches', '2') || p);
end $$;

-- Lo mismo, solo los nombres: «Villa: 3 horas, 6 horas», o «nada».
create function pg_temp.sale(p jsonb default '{}') returns text language plpgsql as $$
begin
  return coalesce((select string_agg((t->>'nombre') || ': ' || (select string_agg(o->>'tarifa', ', ') from jsonb_array_elements(t->'opciones') o), ' | ')
                     from jsonb_array_elements(pg_temp.buscar(p)) t), 'nada');
end $$;

-- Pide esas mismas noches de la «Villa» y dice el número. `p` pisa claves.
create function pg_temp.peticion(p jsonb default '{}', p_aparato text default 'aparato-de-prueba-1') returns int language plpgsql as $$
begin
  return (hotel_enlace_pedir('PruebaHt234567', p_aparato, jsonb_build_object(
    'forma', 'night', 'dia', pg_temp.hoy() + 40, 'noches', '2', 'rate_id', pg_temp.u('e16a'),
    'nombre', 'Carla Cliente', 'telefono', '809-555-0101', 'personas', '2') || p)->>'numero')::int;
end $$;

create function pg_temp.la_peticion(p_numero int) returns hotel_reservations
language plpgsql security definer set search_path = public as $$
declare v hotel_reservations%rowtype;
begin
  select * into v from hotel_reservations where branch_id = pg_temp.u('e1b1') and number = p_numero;
  return v;
end $$;

-- Cuántas peticiones y reservas hay.
create function pg_temp.cuantas() returns int
language plpgsql security definer set search_path = public as $$
begin
  return (select count(*) from hotel_reservations where company_id = pg_temp.u('e1a0'));
end $$;

-- Mete peticiones de otros aparatos y otros teléfonos, hechas hace `p_hace`, para esas noches.
create function pg_temp.llenar(p_cuantas int, p_estado text, p_hace interval) returns void
language plpgsql security definer set search_path = public as $$
begin
  insert into hotel_reservations (company_id, branch_id, number, rate_id, rate_name, kind, nights, arrives_at, departs_at,
                                  unit_price, night_prices, guest_name, guest_phone, people, status, link_device, created_at)
  select pg_temp.u('e1a0'), pg_temp.u('e1b1'), m.ultimo + n, pg_temp.u('e16a'), 'Noche', 'night', 1,
         pg_temp.rd(pg_temp.hoy() + 40, '15:00'), pg_temp.rd(pg_temp.hoy() + 41, '13:00'), 2000, '{2000}',
         'Relleno', '829555' || (1000 + n), 1, p_estado, 'aparato-de-relleno-' || n, now() - p_hace
    from generate_series(1, p_cuantas) n, (select coalesce(max(number), 0) as ultimo from hotel_reservations where branch_id = pg_temp.u('e1b1')) m;
end $$;

-- N1. La puerta: con el interruptor o el módulo apagado, la empresa suspendida o en solo facturación (ahí
--     recepción no puede responder), la sucursal desactivada o un código que no es, las cuatro dicen lo
--     mismo. La prueba vigente y la vencida de quien ya pagó no la cierran. Con todo encendido, el hotel dice lo suyo y nada más. Quien no tiene sesión
--     ejecuta esas cuatro, ninguna otra de Hotel, y no lee ninguna tabla.
do $$
declare
  v     record;
  v_sql text;
begin
  begin
    perform pg_temp.debe_fallar('select hotel_enlace_ver(''NoEs2345678ABC'')', 'Este enlace no está activo.');
    perform pg_temp.enlazar();
    for v in select * from (values
      ('un código que no existe', 'NoEs2345678ABC', null::text),
      ('sin código', null, null),
      ('el código vacío', '', null),
      ('el interruptor', 'PruebaHt234567', 'update hotel_settings set link_enabled = false where branch_id = pg_temp.u(''e1b1'')'),
      ('el módulo', 'PruebaHt234567', 'select pg_temp.modulo(''hotel'', false)'),
      ('la empresa', 'PruebaHt234567', 'update companies set status = ''suspended'' where id = pg_temp.u(''e1a0'')'),
      ('la prueba vencida', 'PruebaHt234567', 'update companies set status = ''trial'', trial_ends_at = now() - interval ''1 minute'' where id = pg_temp.u(''e1a0'')'),
      ('solo ventas por atraso', 'PruebaHt234567', 'update companies set status = ''active'', solo_ventas = true where id = pg_temp.u(''e1a0'')'),
      ('la sucursal', 'PruebaHt234567', 'update branches set is_active = false where id = pg_temp.u(''e1b1'')')
    ) t(que, codigo, hace) loop
      begin
        if v.hace is not null then
          execute v.hace;
        end if;
        perform pg_temp.soy_cliente();
        foreach v_sql in array array[
          'select hotel_enlace_ver(%L)', 'select hotel_enlace_disponibles(%L, ''{}'')',
          'select hotel_enlace_pedir(%L, ''x'', ''{}'')', 'select hotel_enlace_estado(%L, ''x'')'] loop
          perform pg_temp.debe_fallar(format(v_sql, v.codigo), 'Este enlace no está activo.');
        end loop;
        raise exception 'siguiente';
      exception when others then
        if sqlerrm <> 'siguiente' then
          raise exception '%: %', v.que, sqlerrm;
        end if;
      end;
    end loop;
    for v in select * from (values
      ('la prueba vigente', 'trial', now() + interval '1 day'),
      ('la prueba sin fecha de fin', 'trial', null),
      ('ya pagó', 'active', now() - interval '1 day')
    ) t(que, estado, fin) loop
      perform pg_temp.soy_dueno();
      update companies set status = v.estado::company_status, trial_ends_at = v.fin, solo_ventas = false where id = pg_temp.u('e1a0');
      perform pg_temp.soy_cliente();
      perform pg_temp.igual(hotel_enlace_ver('PruebaHt234567')->>'sucursal', 'Principal', v.que);
    end loop;

    perform pg_temp.soy_cliente();
    perform pg_temp.igual(hotel_enlace_ver('PruebaHt234567'), jsonb_build_object(
      'negocio', 'Prueba hotel', 'logo', null, 'sucursal', 'Principal', 'hoy', pg_temp.hoy(),
      'porNoche', true, 'porHoras', true, 'itbisIncluido', false, 'propina', 'no'), 'el hotel');

    -- Una forma sin ninguna tarifa que ofrecer, o apagada, no sale. El 10 % incluido, solo con ITBIS incluido.
    for v in select * from (values
      ('sin tarifas por horas', 'update hotel_rates set on_link = false where kind = ''hours''', '{"porHoras": false}'),
      ('las de por noche, apagadas', 'update hotel_rates set is_active = false where id = pg_temp.u(''e16a'')', '{"porNoche": false}'),
      ('no alquila por noche', 'update hotel_settings set rents_nightly = false where branch_id = pg_temp.u(''e1b1'')', '{"porNoche": false}'),
      ('el tipo apagado', 'update hotel_room_types set is_active = false where id = pg_temp.u(''e116'')', '{"porNoche": false, "porHoras": false}'),
      ('10 % aparte', 'update hotel_settings set tip_mode = ''aparte'' where branch_id = pg_temp.u(''e1b1'')', '{"propina": "aparte"}'),
      ('10 % incluido sin ITBIS incluido', 'update hotel_settings set tip_mode = ''incluida'' where branch_id = pg_temp.u(''e1b1'')', '{"propina": "no"}'),
      ('10 % incluido', 'with b as (update branches set itbis_included = true, logo_url = ''https://x.invalid/l.png'' where id = pg_temp.u(''e1b1''))
                         update hotel_settings set tip_mode = ''incluida'' where branch_id = pg_temp.u(''e1b1'')',
       '{"propina": "incluida", "itbisIncluido": true, "logo": "https://x.invalid/l.png"}')
    ) t(que, hace, cambia) loop
      begin
        perform pg_temp.soy_dueno();
        execute v.hace;
        perform pg_temp.soy_cliente();
        perform pg_temp.igual(hotel_enlace_ver('PruebaHt234567') @> v.cambia::jsonb, true, v.que);
        raise exception 'siguiente';
      exception when others then
        if sqlerrm <> 'siguiente' then
          raise;
        end if;
      end;
    end loop;

    perform pg_temp.debe_fallar('select count(*) from hotel_reservations', '%permission denied%');
    perform pg_temp.debe_fallar('select link_code from hotel_settings', '%permission denied%');
    perform pg_temp.debe_fallar('select hotel_nuevo_codigo_enlace(pg_temp.u(''e1b1''))', '%permission denied%');
    perform pg_temp.debe_fallar('select hotel_confirmar_peticion(pg_temp.u(''e1b1''), ''{}'')', '%permission denied%');
    perform pg_temp.debe_fallar('select hotel_rechazar_peticion(pg_temp.u(''e1b1''), ''x'')', '%permission denied%');
    perform pg_temp.soy_dueno();
    perform pg_temp.igual((select string_agg(p.proname, ', ' order by p.proname) from pg_proc p
                            where p.pronamespace = 'public'::regnamespace and p.proname like '%hotel%' and has_function_privilege('anon', p.oid, 'execute')),
                          'hotel_enlace_disponibles, hotel_enlace_estado, hotel_enlace_pedir, hotel_enlace_ver', 'lo que ejecuta anon');
    perform pg_temp.igual((select count(*)::int from pg_class c
                            where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p', 'v', 'm') and c.relname like 'hotel%'
                              and (has_table_privilege('anon', c.oid, 'select, insert, update, delete, truncate')
                                   or has_any_column_privilege('anon', c.oid, 'select, insert, update'))), 0, 'tablas que toca anon');
    raise exception 'deshacer';
  exception when others then
    insert into hot_resultado values ('N1 la puerta del enlace', nullif(sqlerrm, 'deshacer'));
  end;
end $$;

-- N2. Sale el tipo que tiene algo libre, con lo suyo y nada más: ni habitaciones ni cuántas quedan. Con la
--     única habitación reservada, en casa, bloqueada, fuera de servicio o apagada, no sale; con el tipo, la
--     tarifa, «Sale en el enlace» o la forma apagados, tampoco. Una petición no aparta nada.
do $$
declare
  v     record;
  v_dia date := pg_temp.hoy() + 40;
begin
  begin
    perform pg_temp.enlazar();
    update hotel_room_types set photos = '{https://x.invalid/1.jpg,https://x.invalid/2.jpg}' where id = pg_temp.u('e116');
    perform pg_temp.debe_fallar($q$update hotel_room_types set photos = '{1,2,3,4,5,6,7}' where id = pg_temp.u('e116')$q$, '%hotel_room_types_photos%');
    perform pg_temp.soy_cliente();
    perform pg_temp.igual(pg_temp.buscar(), jsonb_build_array(jsonb_build_object(
      'tipoId', pg_temp.u('e116'), 'nombre', 'Villa', 'descripcion', 'Con piscina', 'capacidad', 4,
      'fotos', '["https://x.invalid/1.jpg", "https://x.invalid/2.jpg"]'::jsonb,
      'opciones', jsonb_build_array(jsonb_build_object(
        'rateId', pg_temp.u('e16a'), 'tarifa', 'Noche', 'horas', null,
        'llega', pg_temp.rd(v_dia, '15:00'), 'sale', pg_temp.rd(v_dia + 2, '13:00'),
        'precios', '[2000, 2000]'::jsonb, 'gravado', true, 'deposito', null)))), 'lo que ve');
    perform pg_temp.igual(pg_temp.buscar('{"forma": "hours", "hora": "15:00"}')->0->'opciones'->0, jsonb_build_object(
      'rateId', pg_temp.u('e16b'), 'tarifa', '3 horas', 'horas', 3,
      'llega', pg_temp.rd(v_dia, '15:00'), 'sale', pg_temp.rd(v_dia, '18:00'),
      'precios', '[600]'::jsonb, 'gravado', false, 'deposito', null), 'por horas');
    perform pg_temp.peticion();
    perform pg_temp.igual(pg_temp.sale(), 'Villa: Noche', 'una petición no aparta');

    for v in select * from (values
      ('reservada', 'e1f2', 'select pg_temp.reservar(pg_temp.u(''e146''), ''e16a'', pg_temp.hoy() + 41, 1)', '{}'),
      ('reservada por horas', 'e1f2', 'select pg_temp.reservar(pg_temp.u(''e146''), ''e16b'', pg_temp.hoy() + 41, null, ''09:00'')', '{}'),
      ('en casa', 'e1f2', 'select pg_temp.entrar(''e146'', ''e16a'', 3)', jsonb_build_object('dia', pg_temp.hoy())::text),
      ('bloqueada', 'e1f2', 'select hotel_bloquear(pg_temp.u(''e1b1''), pg_temp.u(''e146''), pg_temp.hoy() + 41, pg_temp.hoy() + 41, ''Pintura'')', '{}'),
      ('fuera de servicio', 'e1f1', 'update hotel_rooms set out_of_service_reason = ''Avería'' where id = pg_temp.u(''e146'')', '{}'),
      ('habitación apagada', 'e1f1', 'update hotel_rooms set is_active = false where id = pg_temp.u(''e146'')', '{}'),
      ('tipo apagado', 'e1f1', 'update hotel_room_types set is_active = false where id = pg_temp.u(''e116'')', '{}'),
      ('tarifa apagada', 'e1f1', 'select hotel_guardar_tarifa(''{"id": "00000000-0000-0000-0000-00000000e16a", "is_active": false}'')', '{}'),
      ('fuera del enlace', 'e1f1', 'select hotel_guardar_tarifa(''{"id": "00000000-0000-0000-0000-00000000e16a", "on_link": false}'')', '{}'),
      ('no alquila por noche', 'e1f1', 'update hotel_settings set rents_nightly = false where branch_id = pg_temp.u(''e1b1'')', '{}'),
      ('una forma que no existe', 'e1f1', 'select 1', '{"forma": "week"}'),
      ('sin forma', 'e1f1', 'select 1', '{"forma": null}')
    ) t(que, quien, hace, busca) loop
      begin
        perform pg_temp.soy(v.quien);
        execute v.hace;
        perform pg_temp.soy_cliente();
        perform pg_temp.igual(pg_temp.buscar(v.busca::jsonb), '[]'::jsonb, v.que);
        raise exception 'siguiente';
      exception when others then
        if sqlerrm <> 'siguiente' then
          raise;
        end if;
      end;
    end loop;

    -- Con otra igual, sale mientras quede una, y el texto no cambia: no dice cuántas quedan.
    perform pg_temp.soy_dueno();
    insert into hotel_rooms (id, company_id, branch_id, type_id, name) values
      (pg_temp.u('e147'), pg_temp.u('e1a0'), pg_temp.u('e1b1'), pg_temp.u('e116'), '107');
    create temp table hot_enlace as select pg_temp.buscar() as v;
    perform pg_temp.soy('e1f2');
    perform pg_temp.reservar(pg_temp.u('e146'), 'e16a', v_dia, 2);
    perform pg_temp.soy_dueno();
    perform pg_temp.igual(pg_temp.buscar(), (select h.v from hot_enlace h), 'queda la 107');
    perform pg_temp.igual((select h.v::text from hot_enlace h) ~ 'e146|e147|106|107', false, 'ni nombres ni ids de habitación');

    -- Los tipos, por posición y nombre; las tarifas, por posición. La otra sucursal no sale.
    update hotel_rates set on_link = true where branch_id = pg_temp.u('e1b1');
    update hotel_rates set is_active = false where id not in (pg_temp.u('e16a'), pg_temp.u('e16b'), pg_temp.u('e16c'), pg_temp.u('e161'), pg_temp.u('e165'),
                                                              pg_temp.u('e162')) and company_id = pg_temp.u('e1a0');
    update hotel_room_types set position = 5 where id = pg_temp.u('e115');
    update hotel_rates set position = 9 where id = pg_temp.u('e16b');
    perform pg_temp.soy_cliente();
    perform pg_temp.igual(pg_temp.sale(), 'Sencilla: Noche | Villa: Noche | Cabaña: Noche', 'el orden de los tipos');
    perform pg_temp.igual(pg_temp.sale('{"forma": "hours", "hora": "09:00"}'), 'Sencilla: 4 horas | Villa: 6 horas, 3 horas', 'el de las tarifas');
    raise exception 'deshacer';
  exception when others then
    insert into hot_resultado values ('N2 los tipos libres', nullif(sqlerrm, 'deshacer'));
  end;
end $$;

-- N3. El borde: quien sale a la 1:00 p. m. y quien llega a las 3:00 p. m. del mismo día no chocan, por
--     ninguno de los dos lados. Un día más, sí.
do $$
declare
  v_dia date := pg_temp.hoy() + 40;
begin
  begin
    perform pg_temp.enlazar();
    perform pg_temp.soy('e1f2');
    perform pg_temp.reservar(pg_temp.u('e146'), 'e16a', v_dia - 1, 1);
    perform pg_temp.reservar(pg_temp.u('e146'), 'e16a', v_dia + 2, 1);
    perform pg_temp.soy_cliente();
    perform pg_temp.igual(pg_temp.sale(), 'Villa: Noche', 'entre una salida y una llegada');
    perform pg_temp.igual(pg_temp.sale('{"noches": 3}'), 'nada', 'una noche más');
    perform pg_temp.igual(pg_temp.sale(jsonb_build_object('dia', v_dia - 1)), 'nada', 'un día antes');
    raise exception 'deshacer';
  exception when others then
    insert into hot_resultado values ('N3 salida y llegada el mismo día', nullif(sqlerrm, 'deshacer'));
  end;
end $$;

-- N4. Por horas, cada tarifa mira su propio rato: con una reserva cuatro horas después, cabe la de 3 y no
--     la de 6.
do $$
declare
  v_dia date := pg_temp.hoy() + 40;
begin
  begin
    perform pg_temp.enlazar();
    perform pg_temp.soy('e1f2');
    perform pg_temp.reservar(pg_temp.u('e146'), 'e16b', v_dia, null, '16:00');
    perform pg_temp.soy_cliente();
    perform pg_temp.igual(pg_temp.sale('{"forma": "hours", "hora": "12:00"}'), 'Villa: 3 horas', 'cuatro horas antes');
    perform pg_temp.igual(pg_temp.sale('{"forma": "hours", "hora": "10:00"}'), 'Villa: 3 horas, 6 horas', 'la de 6 termina justo cuando llega la otra');
    perform pg_temp.igual(pg_temp.sale('{"forma": "hours", "hora": "13:01"}'), 'nada', 'por un minuto');
    perform pg_temp.igual(pg_temp.sale('{"forma": "hours", "hora": "19:00"}'), 'Villa: 3 horas, 6 horas', 'cuando sale la otra');
    raise exception 'deshacer';
  exception when others then
    insert into hot_resultado values ('N4 por horas, cada una su rato', nullif(sqlerrm, 'deshacer'));
  end;
end $$;

-- N5. El cliente ve los mismos números que deja recepción al reservar esas fechas: precios por fecha y
--     depósito, en cada forma de pedirlo. Y son los que guarda su petición. La noche de la «Villa» sale a las
--     11:00, no a la hora de la sucursal.
do $$
declare
  v_dia date := pg_temp.hoy() + 40;
  v     record;
  v_b   jsonb;
  v_o   jsonb;
  v_r   hotel_reservations%rowtype;
begin
  begin
    for v in select * from (values
      ('none', null::int, null::numeric, null::numeric),
      ('first_night', null, 2000, 650),
      ('percent', 33, 1485.17, 214.5)
    ) t(modo, porciento, noche, horas) loop
      begin
        perform pg_temp.enlazar(v.modo, v.porciento);
        update hotel_rates set checkout_time = '11:00' where id = pg_temp.u('e16a');
        perform pg_temp.soy('e1f1');
        perform pg_temp.regla('e16a', 2500.50, null, v_dia + 1, v_dia + 1);
        perform pg_temp.regla('e16b', 650, null, v_dia, v_dia);

        foreach v_b in array array['{"rate_id": "00000000-0000-0000-0000-00000000e16a"}',
                                   '{"rate_id": "00000000-0000-0000-0000-00000000e16b", "forma": "hours", "hora": "12:00"}']::jsonb[] loop
          perform pg_temp.soy_cliente();
          v_o := pg_temp.buscar(v_b)->0->'opciones'->0;
          v_r := pg_temp.la_peticion(pg_temp.peticion(v_b));
          perform pg_temp.igual(v_o, jsonb_build_object(
            'rateId', v_r.rate_id, 'tarifa', v_r.rate_name, 'horas', v_r.hours, 'llega', v_r.arrives_at, 'sale', v_r.departs_at,
            'precios', coalesce(to_jsonb(v_r.night_prices), jsonb_build_array(v_r.unit_price)), 'gravado', v_r.kind = 'night',
            'deposito', v_r.deposit_amount), v.modo || ', la petición guarda los del momento de enviarla');
          perform pg_temp.soy('e1f2');
          select * into v_r from hotel_reservar(jsonb_build_object(
            'branch_id', pg_temp.u('e1b1'), 'room_id', pg_temp.u('e146'), 'rate_id', v_r.rate_id, 'day', v_dia,
            'nights', case when v_r.kind = 'night' then 2 end, 'time', '12:00', 'guest_name', 'Rosa Prueba'));
          perform pg_temp.igual(jsonb_build_array(v_o->'precios', v_o->'deposito', v_o->'llega', v_o->'sale'),
                                jsonb_build_array(coalesce(to_jsonb(v_r.night_prices), jsonb_build_array(v_r.unit_price)), v_r.deposit_amount,
                                                  v_r.arrives_at, v_r.departs_at), v.modo || ', los de recepción');
          perform pg_temp.igual(jsonb_build_array(v_o->'precios', v_o->'deposito', v_o->'sale'),
                                case v_r.kind when 'night' then jsonb_build_array('[2000, 2500.50]'::jsonb, v.noche, pg_temp.rd(v_dia + 2, '11:00'))
                                              else jsonb_build_array('[650]'::jsonb, v.horas, pg_temp.rd(v_dia, '15:00')) end, v.modo || ', los números');
          perform hotel_cancelar_reserva(v_r.id, 'Prueba');
        end loop;
        raise exception 'siguiente';
      exception when others then
        if sqlerrm <> 'siguiente' then
          raise;
        end if;
      end;
    end loop;
    raise exception 'deshacer';
  exception when others then
    insert into hot_resultado values ('N5 los números de recepción', nullif(sqlerrm, 'deshacer'));
  end;
end $$;

-- N6. Las fechas que no entran, al buscar y al pedir, con el mensaje de la página. Hoy, 30 noches y dentro
--     de 365 días, sí; por horas, la llegada aguanta los minutos de gracia.
do $$
declare
  v_hoy date := pg_temp.hoy();
  v     record;
begin
  begin
    perform pg_temp.enlazar();
    update hotel_settings set grace_minutes = 0 where branch_id = pg_temp.u('e1b1');
    perform pg_temp.soy_cliente();
    for v in select * from (values
      (jsonb_build_object('dia', v_hoy - 1), 'La llegada no puede ser antes de hoy.'),
      (jsonb_build_object('dia', v_hoy - 1, 'forma', 'hours', 'hora', '23:59'), 'La llegada no puede ser antes de hoy.'),
      (jsonb_build_object('dia', v_hoy + 366), 'Solo se puede pedir hasta un año antes.'),
      ('{"dia": "9999-12-31"}', 'Solo se puede pedir hasta un año antes.'),
      ('{"dia": null}', 'Escoge el día de llegada.'),
      ('{"dia": ""}', 'Escoge el día de llegada.'),
      ('{"dia": "infinity"}', 'Escoge el día de llegada.'),
      ('{"dia": "today"}', 'Escoge el día de llegada.'),
      ('{"dia": "2027-02-31"}', 'Escoge el día de llegada.'),
      ('{"dia": "0000-00-00"}', 'Escoge el día de llegada.'),
      ('{"dia": 20270218}', 'Escoge el día de llegada.'),
      ('{"dia": ["2027-02-18"]}', 'Escoge el día de llegada.'),
      ('{"dia": "2027-02-18 15:00"}', 'Escoge el día de llegada.'),
      ('{"noches": 0}', 'Escribe cuántas noches: de 1 a 30.'),
      ('{"noches": "31"}', 'Escribe cuántas noches: de 1 a 30.'),
      ('{"noches": -1}', 'Escribe cuántas noches: de 1 a 30.'),
      ('{"noches": 1.5}', 'Escribe cuántas noches: de 1 a 30.'),
      ('{"noches": null}', 'Escribe cuántas noches: de 1 a 30.'),
      ('{"noches": "dos"}', 'Escribe cuántas noches: de 1 a 30.'),
      ('{"noches": [2]}', 'Escribe cuántas noches: de 1 a 30.'),
      ('{"noches": 99999999999999999999}', 'Escribe cuántas noches: de 1 a 30.'),
      ('{"forma": "hours"}', 'Escoge la hora de llegada.'),
      ('{"forma": "hours", "hora": "24:00"}', 'Escoge la hora de llegada.'),
      ('{"forma": "hours", "hora": "3 p. m."}', 'Escoge la hora de llegada.'),
      ('{"forma": "hours", "hora": {"h": 3}}', 'Escoge la hora de llegada.'),
      (jsonb_build_object('dia', v_hoy, 'forma', 'hours', 'hora', '00:00'), 'La hora de llegada ya pasó.')
    ) t(p, mensaje) loop
      perform pg_temp.debe_fallar(format('select pg_temp.buscar(%L)', v.p), v.mensaje);
      perform pg_temp.debe_fallar(format('select pg_temp.peticion(%L)', v.p), v.mensaje);
    end loop;
    -- Lo que ni siquiera es un objeto.
    for v in select * from (values (null::text), ('null'), ('5'), ('"x"'), ('[]'), ('{}')) t(p) loop
      perform pg_temp.debe_fallar(format('select hotel_enlace_disponibles(%L, %L)', 'PruebaHt234567', v.p), 'Escoge el día de llegada.');
      perform pg_temp.debe_fallar(format('select hotel_enlace_pedir(%L, %L, %L)', 'PruebaHt234567', 'aparato-de-prueba-1', v.p), 'Escribe tu nombre.');
    end loop;

    -- Lo que sí entra.
    perform pg_temp.igual(pg_temp.sale(jsonb_build_object('dia', v_hoy)), 'Villa: Noche', 'esta noche');
    perform pg_temp.igual(pg_temp.sale(jsonb_build_object('dia', v_hoy + 365, 'noches', ' 30 ')), 'Villa: Noche', 'un año y 30 noches');
    perform pg_temp.soy_dueno();
    perform pg_temp.igual(pg_temp.cuantas(), 0, 'nada quedó guardado');
    update hotel_settings set grace_minutes = 15 where branch_id = pg_temp.u('e1b1');
    perform pg_temp.soy_cliente();
    perform pg_temp.igual(pg_temp.sale(jsonb_build_object('dia', v_hoy, 'forma', 'hours',
      'hora', to_char(now() at time zone 'America/Santo_Domingo', 'HH24:MI'))), 'Villa: 3 horas, 6 horas', 'llega ahora mismo');
    raise exception 'deshacer';
  exception when others then
    insert into hot_resultado values ('N6 las fechas', nullif(sqlerrm, 'deshacer'));
  end;
end $$;

-- N7. Pedir deja la petición por confirmar, con su número, sin habitación y sin apartar nada: guarda los
--     precios de ese momento y nadie con sesión la hizo. Recepción todavía puede reservar esa última habitación.
do $$
declare
  v   int;
  v_r hotel_reservations%rowtype;
begin
  begin
    perform pg_temp.enlazar('first_night');
    perform pg_temp.soy('e1f2');
    perform pg_temp.reservar(pg_temp.u('e141'), 'e161', pg_temp.hoy() + 10, 1);
    perform pg_temp.soy_cliente();
    v := pg_temp.peticion('{"nombre": "  Carla Cliente ", "telefono": " +1 (809) 555-0101 ", "personas": 3, "nota": " Llego tarde\n"}');
    perform pg_temp.igual(v, 2, 'el número que sigue');
    v_r := pg_temp.la_peticion(v);
    perform pg_temp.igual(to_jsonb(v_r) - 'id' - 'created_at' - 'updated_at', jsonb_build_object(
      'company_id', pg_temp.u('e1a0'), 'branch_id', pg_temp.u('e1b1'), 'number', 2, 'room_id', null, 'rate_id', pg_temp.u('e16a'),
      'rate_name', 'Noche', 'kind', 'night', 'nights', 2, 'hours', null, 'arrives_at', pg_temp.rd(pg_temp.hoy() + 40, '15:00'),
      'departs_at', pg_temp.rd(pg_temp.hoy() + 42, '13:00'), 'unit_price', 2000, 'night_prices', '[2000, 2000]'::jsonb,
      'guest_name', 'Carla Cliente', 'guest_phone', '+1 (809) 555-0101', 'people', 3, 'customer_id', null, 'notes', 'Llego tarde',
      'status', 'requested', 'stay_id', null, 'closed_reason', null, 'closed_at', null, 'closed_by', null, 'created_by', null,
      'deposit_amount', 2000, 'charging', null, 'link_device', 'aparato-de-prueba-1'), 'la petición');
    perform pg_temp.igual(pg_temp.apartado(v_r.id), null::text, 'no aparta');
    perform pg_temp.igual(pg_temp.sus_cargos(v_r.id), '[]'::jsonb, 'ni abre el cargo del depósito');
    perform pg_temp.soy('e1f2');
    perform pg_temp.igual((select count(*)::int from hotel_reservations where id = v_r.id), 1, 'recepción la ve');
    perform pg_temp.reservar(pg_temp.u('e146'), 'e16a', pg_temp.hoy() + 40, 2);
    perform pg_temp.igual((pg_temp.la_peticion(v)).status, 'requested', 'y sigue por confirmar');

    -- Por horas, sin noches.
    perform pg_temp.soy_cliente();
    v_r := pg_temp.la_peticion(pg_temp.peticion(jsonb_build_object('forma', 'hours', 'hora', '12:00', 'dia', pg_temp.hoy() + 45, 'rate_id', pg_temp.u('e16b'))));
    perform pg_temp.igual(jsonb_build_array(v_r.kind, v_r.nights, v_r.hours, v_r.unit_price, v_r.night_prices, v_r.deposit_amount, v_r.notes, pg_temp.horas(v_r.id)),
                          jsonb_build_array('hours', null, 3, 600, null, 600, null,
                                            pg_temp.rato(pg_temp.rd(pg_temp.hoy() + 45, '12:00'), pg_temp.rd(pg_temp.hoy() + 45, '15:00'))), 'por horas');
    raise exception 'deshacer';
  exception when others then
    insert into hot_resultado values ('N7 pedir', nullif(sqlerrm, 'deshacer'));
  end;
end $$;

-- N8. La misma petición dos veces (doble toque, o se cayó la señal) es una sola y devuelve su número, aunque
--     ya no quede habitación o la tarifa haya salido del enlace. Se queda con el nombre, el teléfono, las
--     personas y la nota de la última vez; si son los mismos, la fila no se escribe. Otro aparato, otra tarifa
--     u otras fechas son otra; y una ya respondida se puede volver a pedir.
do $$
declare
  v           int;
  v_horas     int;
  v_por_horas jsonb := '{"forma": "hours", "hora": "12:00", "rate_id": "00000000-0000-0000-0000-00000000e16b"}';
  v_otros     jsonb := '{"nombre": "Carla C.", "telefono": "829-555-0177", "personas": "3", "noches": 2, "nota": "Otra vez"}';
  v_suyos     text[] := '{guest_name,guest_phone,people,notes,updated_at}';
  v_antes     jsonb;
  v_despues   jsonb;
begin
  begin
    perform pg_temp.enlazar();
    perform pg_temp.soy_cliente();
    v := pg_temp.peticion();
    -- Escrita hace una hora: si la repetida la toca, se nota.
    perform pg_temp.soy_dueno();
    update hotel_reservations set updated_at = now() - interval '1 hour' where company_id = pg_temp.u('e1a0');
    perform pg_temp.soy_cliente();
    v_antes := to_jsonb(pg_temp.la_peticion(v));
    perform pg_temp.igual(pg_temp.peticion(), v, 'el mismo número');
    perform pg_temp.igual(to_jsonb(pg_temp.la_peticion(v)), v_antes, 'con los mismos datos no se toca');
    -- Con los precios de otro día puestos entre las dos: los de la petición no cambian, ni sus fechas ni su hora.
    perform pg_temp.soy('e1f1');
    perform pg_temp.regla('e16a', 2700, null, pg_temp.hoy() + 40, pg_temp.hoy() + 40);
    perform pg_temp.soy_cliente();
    perform pg_temp.igual(pg_temp.peticion(v_otros), v, 'con otros datos, también');
    v_despues := to_jsonb(pg_temp.la_peticion(v));
    perform pg_temp.igual(jsonb_build_array(v_despues->'guest_name', v_despues->'guest_phone', v_despues->'people', v_despues->'notes'),
                          '["Carla C.", "829-555-0177", 3, "Otra vez"]'::jsonb, 'se queda con lo nuevo');
    perform pg_temp.igual((pg_temp.la_peticion(v)).updated_at, now(), 'y queda escrita ahora');
    perform pg_temp.igual(v_despues - v_suyos, v_antes - v_suyos, 'lo demás no cambia');
    v_horas := pg_temp.peticion(v_por_horas);
    perform pg_temp.igual(pg_temp.peticion(v_por_horas), v_horas, 'por horas');
    perform pg_temp.igual(pg_temp.cuantas(), 2, 'una sola fila de cada una');

    perform pg_temp.soy('e1f2');
    perform pg_temp.reservar(pg_temp.u('e146'), 'e16a', pg_temp.hoy() + 40, 2);
    perform pg_temp.soy_cliente();
    perform pg_temp.igual(pg_temp.peticion(), v, 'ya sin habitación');
    perform pg_temp.soy_dueno();
    update hotel_rates set on_link = false where id = pg_temp.u('e16a');
    perform pg_temp.soy_cliente();
    perform pg_temp.igual(pg_temp.peticion(), v, 'fuera del enlace');
    perform pg_temp.soy_dueno();
    update hotel_rates set on_link = true where id = pg_temp.u('e16a');
    perform pg_temp.igual(pg_temp.cuantas(), 3, 'las dos y la reserva');

    -- Las que no son la misma.
    perform pg_temp.soy_cliente();
    perform pg_temp.igual(pg_temp.peticion(jsonb_build_object('dia', pg_temp.hoy() + 42)) in (v, v_horas), false, 'otro día');
    perform pg_temp.igual(pg_temp.peticion('{"telefono": "809-555-0102", "forma": "hours", "hora": "11:30", "rate_id": "00000000-0000-0000-0000-00000000e16b"}',
                                           'aparato-de-prueba-2') in (v, v_horas), false, 'otro aparato y otra hora');
    perform pg_temp.igual(pg_temp.peticion(v_por_horas || '{"telefono": "809-555-0102"}', 'aparato-de-prueba-2') in (v, v_horas), false, 'otro aparato');
    perform pg_temp.soy('e1f2');
    perform hotel_rechazar_peticion((pg_temp.la_peticion(v_horas)).id, 'Cerrado ese día');
    perform pg_temp.soy_dueno();
    update hotel_reservations set created_at = now() - interval '11 minutes' where link_device = 'aparato-de-prueba-1';
    perform pg_temp.soy_cliente();
    perform pg_temp.igual(pg_temp.peticion(v_por_horas) in (v, v_horas), false, 'la rechazada no cuenta');
    raise exception 'deshacer';
  exception when others then
    insert into hot_resultado values ('N8 la misma dos veces', nullif(sqlerrm, 'deshacer'));
  end;
end $$;

-- N9. Los topes. Por aparato y por teléfono, 3 sin responder, y las vencidas no cuentan; por aparato, 3 en
--     10 minutos aunque ya le respondieran; por sucursal, 30 en una hora y 100 sin responder. Recepción
--     reserva a mano igual, y lo suyo no cuenta.
do $$
declare
  v_dia   date := pg_temp.hoy() + 40;
  v_tres  text := 'Ya tienes 3 peticiones por confirmar. Espera la respuesta del hotel.';
  v_lleno text := 'Ahora mismo no podemos recibir más peticiones por aquí. Comunícate con el hotel.';
  v       int;
begin
  begin
    perform pg_temp.enlazar();
    perform pg_temp.soy_cliente();
    for v in 0..2 loop
      perform pg_temp.peticion(jsonb_build_object('dia', v_dia + v));
    end loop;
    perform pg_temp.debe_fallar(format('select pg_temp.peticion(%L)', jsonb_build_object('dia', v_dia + 3)), v_tres);
    perform pg_temp.debe_fallar(format('select pg_temp.peticion(%L)', jsonb_build_object('dia', v_dia + 3, 'telefono', '829-555-0199')), v_tres);
    perform pg_temp.debe_fallar(format('select pg_temp.peticion(%L, %L)', jsonb_build_object('dia', v_dia + 3, 'telefono', '+1 (809) 555 0101'),
                                       'aparato-de-prueba-2'), v_tres);
    perform pg_temp.peticion('{"telefono": "829-555-0199"}', 'aparato-de-prueba-2');

    -- Las tres, vencidas y de hace rato: puede volver a pedir. De hace un minuto, todavía no.
    perform pg_temp.soy_dueno();
    update hotel_reservations set arrives_at = pg_temp.rd(pg_temp.hoy() - 1, '15:00'), departs_at = pg_temp.rd(pg_temp.hoy() + 1, '13:00'),
                                  created_at = now() - interval '1 minute' where link_device = 'aparato-de-prueba-1';
    perform pg_temp.soy_cliente();
    perform pg_temp.debe_fallar('select pg_temp.peticion()', 'Espera un momento antes de pedir otra vez.');
    perform pg_temp.soy_dueno();
    update hotel_reservations set created_at = now() - interval '10 minutes' where link_device = 'aparato-de-prueba-1';
    perform pg_temp.soy_cliente();
    perform pg_temp.peticion();

    -- Tres rechazadas al momento.
    for v in 0..2 loop
      perform pg_temp.soy_cliente();
      perform pg_temp.peticion(jsonb_build_object('dia', v_dia + v, 'telefono', '829-555-0133'), 'aparato-de-prueba-3');
      perform pg_temp.soy_dueno();
      update hotel_reservations set status = 'rejected' where link_device = 'aparato-de-prueba-3';
    end loop;
    perform pg_temp.soy_cliente();
    perform pg_temp.debe_fallar('select pg_temp.peticion(''{"telefono": "829-555-0133"}'', ''aparato-de-prueba-3'')', 'Espera un momento antes de pedir otra vez.');

    -- La sucursal: 30 en una hora, en cualquier estado.
    perform pg_temp.soy_dueno();
    delete from hotel_reservations where company_id = pg_temp.u('e1a0');
    perform pg_temp.llenar(29, 'rejected', '59 minutes');
    perform pg_temp.soy('e1f2');
    perform hotel_cancelar_reserva(pg_temp.reservar(pg_temp.u('e146'), 'e16a', v_dia, 2), 'Prueba');
    perform pg_temp.soy_cliente();
    perform pg_temp.igual(pg_temp.peticion(), 31, 'la de recepción no cuenta');
    perform pg_temp.debe_fallar('select pg_temp.peticion(''{"telefono": "829-555-0144"}'', ''aparato-de-prueba-4'')', v_lleno);
    perform pg_temp.igual(pg_temp.peticion(), 31, 'repetir la suya no choca con el tope');
    perform pg_temp.soy('e1f2');
    perform hotel_cancelar_reserva(pg_temp.reservar(pg_temp.u('e146'), 'e16a', v_dia, 2), 'Prueba');
    perform pg_temp.soy_dueno();
    update hotel_reservations set created_at = now() - interval '1 hour' where company_id = pg_temp.u('e1a0');
    perform pg_temp.soy_cliente();
    perform pg_temp.peticion('{"telefono": "829-555-0144"}', 'aparato-de-prueba-4');

    -- Y 100 sin responder, sin las vencidas.
    perform pg_temp.soy_dueno();
    delete from hotel_reservations where company_id = pg_temp.u('e1a0');
    perform pg_temp.llenar(99, 'requested', '2 hours');
    perform pg_temp.soy_cliente();
    perform pg_temp.peticion();
    perform pg_temp.debe_fallar('select pg_temp.peticion(''{"telefono": "829-555-0144"}'', ''aparato-de-prueba-4'')', v_lleno);
    perform pg_temp.soy('e1f2');
    perform hotel_cancelar_reserva(pg_temp.reservar(pg_temp.u('e146'), 'e16a', v_dia, 2), 'Prueba');
    perform pg_temp.soy_dueno();
    perform pg_temp.mover((pg_temp.la_peticion(1)).id, pg_temp.rd(pg_temp.hoy() - 1, '15:00'), pg_temp.rd(pg_temp.hoy() + 1, '13:00'));
    perform pg_temp.soy_cliente();
    perform pg_temp.peticion('{"telefono": "829-555-0144"}', 'aparato-de-prueba-4');

    -- Lo de una sucursal no cuenta en otra: la Segunda, con el mismo aparato y teléfono.
    perform pg_temp.soy_dueno();
    update hotel_settings set link_enabled = true, link_code = 'Segunda2345678' where branch_id = pg_temp.u('e1b2');
    update hotel_rates set is_active = true, on_link = true where id = pg_temp.u('e167');
    perform pg_temp.soy_cliente();
    perform pg_temp.igual(hotel_enlace_pedir('Segunda2345678', 'aparato-de-prueba-1', jsonb_build_object('forma', 'night', 'dia', v_dia, 'noches', '1',
      'rate_id', pg_temp.u('e167'), 'nombre', 'Carla', 'telefono', '809-555-0101', 'personas', '1')), '{"numero": 1}'::jsonb, 'en la Segunda');
    raise exception 'deshacer';
  exception when others then
    insert into hot_resultado values ('N9 los topes', nullif(sqlerrm, 'deshacer'));
  end;
end $$;

-- N10. Los datos: el aparato, el nombre, el teléfono, las personas y la nota, cada uno con su mensaje. Lo que
--      no es un texto no pasa por serlo. En el límite, entra.
do $$
declare
  v     record;
  v_tel text := 'Escribe un teléfono válido, con su código de área.';
  v_per text := 'Escribe cuántas personas: de 1 a 99.';
  v_r   hotel_reservations%rowtype;
begin
  begin
    perform pg_temp.enlazar();
    perform pg_temp.soy_cliente();
    for v in select * from (values
      (null::text), (''), ('quince-letras-1'), (repeat('a', 65)), ('con espacios en medio'), ('aparato-de-prueba-ñ'), (E'aparato-de-prueba-1\n')
    ) t(aparato) loop
      perform pg_temp.debe_fallar(format('select pg_temp.peticion(''{"nombre": ""}'', %L)', v.aparato), 'No se pudo identificar tu dispositivo.');
      perform pg_temp.debe_fallar(format('select hotel_enlace_estado(%L, %L)', 'PruebaHt234567', v.aparato), 'No se pudo identificar tu dispositivo.');
    end loop;

    for v in select * from (values
      ('{"nombre": null}'::jsonb, 'Escribe tu nombre.'),
      (jsonb_build_object('nombre', E' \t\n '), 'Escribe tu nombre.'),
      ('{"nombre": ["Carla"]}', 'Escribe tu nombre.'),
      (jsonb_build_object('nombre', repeat('a', 81)), 'El nombre es muy largo.'),
      ('{"telefono": null}', v_tel),
      ('{"telefono": "555-0101"}', v_tel),
      ('{"telefono": "1234567890123456"}', v_tel),
      ('{"telefono": "no tengo"}', v_tel),
      ('{"telefono": ["809-555-0101"]}', v_tel),
      (jsonb_build_object('telefono', '809-555-0101' || repeat('-', 30)), v_tel),
      ('{"personas": null}', v_per),
      ('{"personas": "0"}', v_per),
      ('{"personas": 100}', v_per),
      ('{"personas": 2.5}', v_per),
      ('{"personas": "dos"}', v_per),
      ('{"personas": "-1"}', v_per),
      ('{"personas": true}', v_per),
      (jsonb_build_object('nota', repeat('a', 301)), 'La nota es muy larga.')
    ) t(p, mensaje) loop
      perform pg_temp.debe_fallar(format('select pg_temp.peticion(%L)', v.p), v.mensaje);
    end loop;
    perform pg_temp.igual(pg_temp.cuantas(), 0, 'nada quedó guardado');

    v_r := pg_temp.la_peticion(pg_temp.peticion(jsonb_build_object('nombre', repeat('a', 80), 'telefono', '+34 612 34 56 78', 'personas', ' 99 ',
                                                                   'nota', repeat('a', 300) || ' '), repeat('a', 64)));
    perform pg_temp.igual(jsonb_build_array(length(v_r.guest_name), v_r.guest_phone, v_r.people, length(v_r.notes)), '[80, "+34 612 34 56 78", 99, 300]'::jsonb, 'en el límite');
    perform pg_temp.igual((pg_temp.la_peticion(pg_temp.peticion('{"nota": {"a": 1}}'))).notes, null::text, 'una nota que no es texto');

    -- `telefonoLimpio` (src/lib/hotel-enlace.ts), con los mismos resultados.
    perform pg_temp.soy_dueno();
    for v in select * from (values
      ('809-555-0101', '8095550101'), ('+1 (809) 555 0101', '8095550101'), ('1-809-555-0101', '8095550101'), ('+34 612 34 56 78', '34612345678'),
      ('555-0101', null), ('180955501', null), ('28095550101', '28095550101'), ('123456789012345', '123456789012345'),
      ('1234567890123456', null), ('', null), (null, null), ('٨٠٩٥٥٥٠١٠١', null)
    ) t(escrito, limpio) loop
      perform pg_temp.igual(_hotel_telefono_limpio(v.escrito), v.limpio, format('teléfono «%s»', v.escrito));
    end loop;
    raise exception 'deshacer';
  exception when others then
    insert into hot_resultado values ('N10 los datos', nullif(sqlerrm, 'deshacer'));
  end;
end $$;

-- N11. Mientras llenaba sus datos, recepción apartó la última o la tarifa dejó de ofrecerse: cada cosa con su
--      mensaje, y no queda petición. Tampoco entra una tarifa ajena, ni una de la otra forma.
do $$
declare
  v          record;
  v_no_queda text := 'Ya no queda esa habitación para esas fechas. Vuelve a buscar.';
  v_no_sale  text := 'Esa tarifa ya no está disponible. Vuelve a buscar.';
begin
  begin
    perform pg_temp.enlazar();
    perform pg_temp.soy_cliente();
    perform pg_temp.igual(pg_temp.sale(), 'Villa: Noche', 'cuando buscó');
    for v in select * from (values
      ('apartada', 'e1f2', 'select pg_temp.reservar(pg_temp.u(''e146''), ''e16a'', pg_temp.hoy() + 41, 1)', '{}', v_no_queda),
      ('fuera de servicio', 'e1f1', 'update hotel_rooms set out_of_service_reason = ''Avería'' where id = pg_temp.u(''e146'')', '{}', v_no_queda),
      ('fuera del enlace', 'e1f1', 'select hotel_guardar_tarifa(''{"id": "00000000-0000-0000-0000-00000000e16a", "on_link": false}'')', '{}', v_no_sale),
      ('tarifa apagada', 'e1f1', 'select hotel_guardar_tarifa(''{"id": "00000000-0000-0000-0000-00000000e16a", "is_active": false}'')', '{}', v_no_sale),
      ('tipo apagado', 'e1f1', 'update hotel_room_types set is_active = false where id = pg_temp.u(''e116'')', '{}', v_no_sale),
      ('no alquila por noche', 'e1f1', 'update hotel_settings set rents_nightly = false where branch_id = pg_temp.u(''e1b1'')', '{}', v_no_sale),
      ('de la otra sucursal', 'e1f1', 'select 1', '{"rate_id": "00000000-0000-0000-0000-00000000e167"}', v_no_sale),
      ('de un tipo que no está en el enlace', 'e1f1', 'select 1', '{"rate_id": "00000000-0000-0000-0000-00000000e161"}', v_no_sale),
      ('de la otra forma', 'e1f1', 'select 1', '{"rate_id": "00000000-0000-0000-0000-00000000e16b"}', v_no_sale),
      ('una que no existe', 'e1f1', 'select 1', '{"rate_id": "00000000-0000-0000-0000-00000000ffff"}', v_no_sale),
      ('mal escrita', 'e1f1', 'select 1', '{"rate_id": "x'' or true --"}', v_no_sale),
      ('sin tarifa', 'e1f1', 'select 1', '{"rate_id": null}', v_no_sale),
      ('un arreglo', 'e1f1', 'select 1', '{"rate_id": ["00000000-0000-0000-0000-00000000e16a"]}', v_no_sale),
      ('sin forma', 'e1f1', 'select 1', '{"forma": null}', v_no_sale)
    ) t(que, quien, hace, p, mensaje) loop
      begin
        perform pg_temp.soy(v.quien);
        execute v.hace;
        perform pg_temp.soy_cliente();
        perform pg_temp.debe_fallar(format('select pg_temp.peticion(%L)', v.p), v.mensaje);
        raise exception 'siguiente';
      exception when others then
        if sqlerrm <> 'siguiente' then
          raise exception '%: %', v.que, sqlerrm;
        end if;
      end;
    end loop;
    perform pg_temp.igual(pg_temp.cuantas(), 0, 'no queda ninguna petición');
    raise exception 'deshacer';
  exception when others then
    insert into hot_resultado values ('N11 se fue mientras llenaba', nullif(sqlerrm, 'deshacer'));
  end;
end $$;

-- N12. Confirmar: queda con habitación, su apartado, el precio, el nombre y el depósito de hoy, y quién
--      confirmó. En una ocupada dice con qué choca y sigue por confirmar; de dos peticiones para la última,
--      entra una. Y lo que no deja, cada cosa con su mensaje.
do $$
declare
  v_dia date := pg_temp.hoy() + 40;
  v_106 jsonb := jsonb_build_object('room_id', pg_temp.u('e146'));
  v     record;
  v_a   uuid;
  v_b   uuid;
  v_c   uuid;
  v_r   hotel_reservations%rowtype;
begin
  begin
    perform pg_temp.enlazar('first_night');
    perform pg_temp.soy_cliente();
    v_a := (pg_temp.la_peticion(pg_temp.peticion('{"nota": "Llego tarde"}'))).id;
    v_b := (pg_temp.la_peticion(pg_temp.peticion('{"telefono": "829-555-0102"}', 'aparato-de-prueba-2'))).id;
    v_c := (pg_temp.la_peticion(pg_temp.peticion(jsonb_build_object('dia', v_dia + 10)))).id;

    -- Cambia la tarifa después de pedir.
    perform pg_temp.soy('e1f1');
    perform hotel_guardar_tarifa('{"id": "00000000-0000-0000-0000-00000000e16a", "price": 2200, "name": "Noche con desayuno", "on_link": false}');
    perform pg_temp.regla('e16a', 3000, null, v_dia + 1, v_dia + 1);

    perform pg_temp.soy('e1f2');
    perform pg_temp.debe_fallar(format('select hotel_confirmar_peticion(%L, ''{}'')', v_a), 'Escoge la habitación.');
    perform pg_temp.debe_fallar(format('select hotel_confirmar_peticion(%L, null)', v_a), 'Escoge la habitación.');
    perform pg_temp.debe_fallar(format('select hotel_confirmar_peticion(%L, ''{"room_id": ""}'')', v_a), 'Escoge la habitación.');
    perform pg_temp.debe_fallar(format('select hotel_confirmar_peticion(%L, %L)', v_a, jsonb_build_object('room_id', pg_temp.u('e141'))),
                                'Esa tarifa no es de este tipo de habitación.');
    perform pg_temp.debe_fallar(format('select hotel_confirmar_peticion(null, %L)', v_106 || jsonb_build_object('branch_id', pg_temp.u('e1b1'),
      'rate_id', pg_temp.u('e16a'), 'day', v_dia, 'nights', 1, 'guest_name', 'Rosa')), 'Reserva no encontrada.');

    -- Ocupada esas noches: la segunda noche de la petición es de otra reserva.
    perform pg_temp.reservar(pg_temp.u('e146'), 'e16a', v_dia + 1, 1);
    perform pg_temp.debe_fallar(format('select hotel_confirmar_peticion(%L, %L)', v_a, v_106),
      'La habitación 106 ya está apartada: reserva R-4 %');
    v_r := pg_temp.la_peticion(1);
    perform pg_temp.igual(jsonb_build_array(v_r.status, v_r.room_id, v_r.unit_price, v_r.created_by), '["requested", null, 2000, null]'::jsonb, 'sigue por confirmar, como la dejó');
    perform hotel_cancelar_reserva((pg_temp.la_peticion(4)).id, 'Prueba');

    select * into v_r from hotel_confirmar_peticion(v_a, v_106);
    perform pg_temp.igual(to_jsonb(v_r) - 'id' - 'created_at' - 'updated_at', to_jsonb(pg_temp.la_peticion(1)) - 'id' - 'created_at' - 'updated_at', 'lo que devuelve');
    perform pg_temp.igual(jsonb_build_array(v_r.number, v_r.status, v_r.room_id, v_r.rate_name, v_r.unit_price, v_r.night_prices, v_r.deposit_amount,
                                            v_r.created_by, v_r.guest_name, v_r.guest_phone, v_r.people, v_r.notes, v_r.link_device),
                          jsonb_build_array(1, 'confirmed', pg_temp.u('e146'), 'Noche con desayuno', 2200, '[2200, 3000]'::jsonb, 2200,
                                            pg_temp.u('e1f2'), 'Carla Cliente', '809-555-0101', 2, 'Llego tarde', 'aparato-de-prueba-1'), 'confirmada');
    perform pg_temp.igual(pg_temp.apartado(v_a), '106 ' || pg_temp.rato(pg_temp.rd(v_dia, '15:00'), pg_temp.rd(v_dia + 2, '13:00')), 'su apartado');
    perform pg_temp.igual(pg_temp.va(v_a), '[2200, 0, 2200]'::jsonb, 'su depósito, por cobrar');

    -- La otra petición para esa última habitación no entra.
    perform pg_temp.debe_fallar(format('select hotel_confirmar_peticion(%L, %L)', v_b, v_106),
      'La habitación 106 ya está apartada: reserva R-1 %');
    perform pg_temp.igual((pg_temp.la_peticion(2)).status, 'requested', 'la segunda sigue por confirmar');
    -- Con otras fechas y otros datos, sí; sin depósito, no queda ni el que traía la petición.
    select * into v_r from hotel_confirmar_peticion(v_b, v_106 || jsonb_build_object('day', v_dia + 4, 'nights', 1, 'guest_name', 'Carlos', 'deposit', null));
    perform pg_temp.igual(jsonb_build_array(v_r.status, v_r.guest_name, v_r.nights, v_r.night_prices, v_r.deposit_amount), '["confirmed", "Carlos", 1, [2200], null]'::jsonb, 'con otras fechas');
    perform pg_temp.igual(pg_temp.sus_cargos(v_b), '[]'::jsonb, 'sin cargo de depósito');
    -- Con el depósito que diga recepción.
    select * into v_r from hotel_confirmar_peticion(v_c, v_106 || '{"deposit": 500}');
    perform pg_temp.igual(pg_temp.va(v_c), '[500, 0, 500]'::jsonb, 'otro depósito');
    -- Desde aquí es una reserva como las demás.
    perform hotel_editar_reserva(v_c, '{"guest_phone": "809-555-0404"}');
    perform pg_temp.igual(jsonb_build_array((pg_temp.la_peticion(3)).guest_phone, (pg_temp.la_peticion(3)).deposit_amount, (pg_temp.la_peticion(3)).created_by),
                          jsonb_build_array('809-555-0404', 500, pg_temp.u('e1f2')), 'se edita como siempre');

    -- Una que ya se respondió.
    perform pg_temp.debe_fallar(format('select hotel_confirmar_peticion(%L, %L)', v_a, v_106), 'Esta petición ya se confirmó.');
    for v in select * from (values
      ('checked_in', 'Esta petición ya se confirmó.'), ('no_show', 'Esta petición ya se confirmó.'),
      ('rejected', 'Esta petición se rechazó.'), ('cancelled', 'Esta reserva está cancelada.')
    ) t(estado, mensaje) loop
      perform pg_temp.soy_dueno();
      update hotel_reservations set status = v.estado where id = v_a;
      perform pg_temp.soy('e1f2');
      perform pg_temp.debe_fallar(format('select hotel_confirmar_peticion(%L, %L)', v_a, v_106), v.mensaje);
      perform pg_temp.debe_fallar(format('select hotel_rechazar_peticion(%L, %L)', v_a, 'No'), v.mensaje);
    end loop;

    -- Vencida: con sus fechas, no; con otras, sí. Por noche y por horas.
    perform pg_temp.soy_dueno();
    delete from hotel_reservations where company_id = pg_temp.u('e1a0');
    update hotel_rates set on_link = true where id = pg_temp.u('e16a');
    perform pg_temp.soy_cliente();
    v_a := (pg_temp.la_peticion(pg_temp.peticion())).id;
    v_b := (pg_temp.la_peticion(pg_temp.peticion('{"forma": "hours", "hora": "12:00", "rate_id": "00000000-0000-0000-0000-00000000e16b"}'))).id;
    perform pg_temp.mover(v_a, pg_temp.rd(pg_temp.hoy() - 1, '15:00'), pg_temp.rd(pg_temp.hoy() + 1, '13:00'));
    perform pg_temp.mover(v_b, now() - interval '17 minutes', now() + interval '3 hours');
    perform pg_temp.soy('e1f2');
    perform pg_temp.debe_fallar(format('select hotel_confirmar_peticion(%L, %L)', v_a, v_106), 'La llegada no puede ser antes de hoy.');
    perform pg_temp.debe_fallar(format('select hotel_confirmar_peticion(%L, %L)', v_b, v_106), 'La hora de llegada ya pasó.');
    perform hotel_confirmar_peticion(v_a, v_106 || jsonb_build_object('day', v_dia));
    perform hotel_confirmar_peticion(v_b, v_106 || jsonb_build_object('day', v_dia + 4, 'time', '09:00'));
    perform pg_temp.igual(pg_temp.apartado(v_b), '106 ' || pg_temp.rato(pg_temp.rd(v_dia + 4, '09:00'), pg_temp.rd(v_dia + 4, '12:00')), 'con otra hora');

    -- Quién puede. Recepción de otra sucursal y otra empresa ni la encuentran.
    perform pg_temp.soy_cliente();
    v_c := (pg_temp.la_peticion(pg_temp.peticion(jsonb_build_object('dia', v_dia + 20)))).id;
    for v in select * from (values
      ('e1f4', 'Tu rol no permite cambiar reservas.'), ('e1f6', 'Tu rol no permite cambiar reservas.'),
      ('e1f5', 'Reserva no encontrada.'), ('e2f1', 'Reserva no encontrada.')
    ) t(quien, mensaje) loop
      perform pg_temp.soy(v.quien);
      perform pg_temp.debe_fallar(format('select hotel_confirmar_peticion(%L, %L)', v_c, v_106), v.mensaje);
      perform pg_temp.debe_fallar(format('select hotel_rechazar_peticion(%L, %L)', v_c, 'No'), v.mensaje);
    end loop;
    perform pg_temp.soy_dueno();
    perform pg_temp.modulo('hotel', false);
    perform pg_temp.soy('e1f2');
    perform pg_temp.debe_fallar(format('select hotel_confirmar_peticion(%L, %L)', v_c, v_106), 'El módulo de Hotel está apagado.');
    perform pg_temp.debe_fallar(format('select hotel_rechazar_peticion(%L, %L)', v_c, 'No'), 'El módulo de Hotel está apagado.');
    raise exception 'deshacer';
  exception when others then
    insert into hot_resultado values ('N12 confirmar', nullif(sqlerrm, 'deshacer'));
  end;
end $$;

-- N13. Rechazar pide el motivo y deja quién y cuándo; no hace falta habitación. No rechaza una confirmada,
--      ni una reserva de recepción; una vencida, sí.
do $$
declare
  v_a uuid;
  v_b uuid;
  v_r hotel_reservations%rowtype;
begin
  begin
    perform pg_temp.enlazar();
    perform pg_temp.soy_cliente();
    v_a := (pg_temp.la_peticion(pg_temp.peticion())).id;
    v_b := (pg_temp.la_peticion(pg_temp.peticion(jsonb_build_object('dia', pg_temp.hoy() + 50)))).id;
    perform pg_temp.mover(v_b, pg_temp.rd(pg_temp.hoy() - 1, '15:00'), pg_temp.rd(pg_temp.hoy() + 1, '13:00'));
    perform pg_temp.soy('e1f2');
    perform pg_temp.debe_fallar(format('select hotel_rechazar_peticion(%L, %L)', v_a, '  '), 'Escribe el motivo.');
    perform pg_temp.debe_fallar(format('select hotel_rechazar_peticion(%L, null)', v_a), 'Escribe el motivo.');
    perform pg_temp.debe_fallar('select hotel_rechazar_peticion(null, ''No'')', 'Reserva no encontrada.');
    perform hotel_rechazar_peticion(v_a, ' Estamos llenos ');
    v_r := pg_temp.la_peticion(1);
    perform pg_temp.igual(jsonb_build_array(v_r.status, v_r.closed_reason, v_r.closed_at = now(), v_r.closed_by, v_r.room_id, v_r.created_by),
                          jsonb_build_array('rejected', 'Estamos llenos', true, pg_temp.u('e1f2'), null, null), 'rechazada');
    perform pg_temp.debe_fallar(format('select hotel_rechazar_peticion(%L, %L)', v_a, 'Otra vez'), 'Esta petición se rechazó.');
    perform hotel_rechazar_peticion(v_b, 'Se pasó la fecha');
    perform pg_temp.igual((pg_temp.la_peticion(2)).status, 'rejected', 'la vencida');
    v_a := pg_temp.reservar(pg_temp.u('e146'), 'e16a', pg_temp.hoy() + 40, 2);
    perform pg_temp.debe_fallar(format('select hotel_rechazar_peticion(%L, %L)', v_a, 'No'), 'Esta petición ya se confirmó.');
    perform pg_temp.igual((pg_temp.la_peticion(3)).status, 'confirmed', 'sigue confirmada');
    raise exception 'deshacer';
  exception when others then
    insert into hot_resultado values ('N13 rechazar', nullif(sqlerrm, 'deshacer'));
  end;
end $$;

-- N14. «Tus peticiones»: solo las de ese aparato en esa sucursal, la más nueva primero, con los seis estados.
--      Una para esta noche, pedida después de la hora de entrada, sigue por confirmar. El motivo sale solo si
--      se rechazó; el depósito, solo por confirmar o confirmada, y si ya lo recibieron: a crédito, todavía no.
--      Las que no han pasado salen aunque se pidieran hace mucho. Nunca la habitación.
do $$
declare
  v_hoy  date := pg_temp.hoy();
  v_106  jsonb := jsonb_build_object('room_id', pg_temp.u('e146'));
  v      record;
  v_ids  uuid[] := '{}';
  v_todo jsonb;
  v_fia  uuid;
begin
  begin
    perform pg_temp.enlazar('first_night');
    -- Entran a las 12:00 a. m.: a cualquier hora que corra, la llegada de hoy ya pasó.
    update hotel_settings set checkin_time = '00:00' where branch_id = pg_temp.u('e1b1');
    for v in select * from generate_series(1, 7) n loop
      perform pg_temp.soy_cliente();
      v_ids := v_ids || (pg_temp.la_peticion(pg_temp.peticion(jsonb_build_object('dia', case v.n when 1 then v_hoy else v_hoy + 40 + v.n * 3 end, 'nota', 'Sin gluten')))).id;
      -- Que no lo paren los topes, y que se sepa cuál es la más nueva.
      perform pg_temp.soy_dueno();
      update hotel_reservations set created_at = now() - make_interval(mins => 30 - v.n) where id = v_ids[v.n];
      perform pg_temp.soy('e1f2');
      case v.n
        when 1 then null;
        when 2 then
          perform hotel_confirmar_peticion(v_ids[2], v_106);
        when 3 then
          perform hotel_rechazar_peticion(v_ids[3], 'Estamos llenos');
        when 4 then
          perform hotel_confirmar_peticion(v_ids[4], v_106);
          perform hotel_cancelar_reserva(v_ids[4], 'El cliente no pagó: ojo con él');
        when 5 then
          perform hotel_confirmar_peticion(v_ids[5], v_106);
          perform pg_temp.mover(v_ids[5], pg_temp.rd(v_hoy - 5, '15:00'), pg_temp.rd(v_hoy - 3, '13:00'));
          perform hotel_no_llego(v_ids[5], 'No contestó');
        when 6 then
          perform hotel_confirmar_peticion(v_ids[6], v_106);
          perform pg_temp.a_hoy(v_ids[6]);
          perform pg_temp.entrada(v_ids[6]);
        when 7 then
          perform pg_temp.mover(v_ids[7], pg_temp.rd(v_hoy - 1, '15:00'), pg_temp.rd(v_hoy + 1, '13:00'));
      end case;
    end loop;

    perform pg_temp.soy_cliente();
    v_todo := hotel_enlace_estado('PruebaHt234567', 'aparato-de-prueba-1');
    perform pg_temp.igual((select jsonb_agg(jsonb_build_array(x->'numero', x->'estado', x->'motivo', x->'deposito', x->'depositoRecibido')) from jsonb_array_elements(v_todo) x),
      '[[7, "vencida", null, null, false], [6, "en-el-hotel", null, null, false], [5, "cancelada", null, null, false], [4, "cancelada", null, null, false],
        [3, "rechazada", "Estamos llenos", null, false], [2, "confirmada", null, 2000, false], [1, "por-confirmar", null, 2000, false]]'::jsonb, 'los estados');
    perform pg_temp.igual(v_todo->5, jsonb_build_object(
      'numero', 2, 'estado', 'confirmada', 'tipo', 'Villa', 'tarifa', 'Noche', 'llega', pg_temp.rd(v_hoy + 46, '00:00'), 'sale', pg_temp.rd(v_hoy + 48, '13:00'),
      'personas', 2, 'precios', '[2000, 2000]'::jsonb, 'gravado', true, 'motivo', null, 'deposito', 2000, 'depositoRecibido', false), 'lo que dice de cada una, y nada más');
    perform pg_temp.igual(v_todo::text ~* '106|e146|gluten|ojo con|contestó|809', false, 'ni habitación, ni nota, ni motivos de recepción');

    -- Otro aparato, y el mismo en la otra sucursal, no ven nada.
    perform pg_temp.igual(hotel_enlace_estado('PruebaHt234567', 'aparato-de-prueba-2'), '[]'::jsonb, 'otro aparato');
    perform pg_temp.soy_dueno();
    update hotel_settings set link_enabled = true, link_code = 'Segunda2345678' where branch_id = pg_temp.u('e1b2');
    perform pg_temp.soy_cliente();
    perform pg_temp.igual(hotel_enlace_estado('Segunda2345678', 'aparato-de-prueba-1'), '[]'::jsonb, 'la otra sucursal');

    -- El depósito, vendido a crédito: es recibido cuando el cliente termina de pagar esa venta.
    begin
      perform pg_temp.soy('e1f2');
      v_fia := pg_temp.a_credito(v_ids[2]);
      perform pg_temp.igual(hotel_enlace_estado('PruebaHt234567', 'aparato-de-prueba-1')->5->'depositoRecibido', 'false'::jsonb, 'a crédito');
      perform pg_temp.soy('e1f1');
      perform register_sale_payment(v_fia, 800, 'transfer', pg_temp.u('e1b1'));
      perform pg_temp.igual(hotel_enlace_estado('PruebaHt234567', 'aparato-de-prueba-1')->5->'depositoRecibido', 'false'::jsonb, 'con un abono');
      perform register_sale_payment(v_fia, 1200, 'transfer', pg_temp.u('e1b1'));
      perform pg_temp.igual(hotel_enlace_estado('PruebaHt234567', 'aparato-de-prueba-1')->5->'depositoRecibido', 'true'::jsonb, 'terminó de pagarla');
      raise exception 'siguiente';
    exception when others then
      if sqlerrm <> 'siguiente' then
        raise;
      end if;
    end;

    -- Cobrado el depósito.
    perform pg_temp.soy('e1f2');
    perform pg_temp.cobrar_deposito(v_ids[2]);
    perform pg_temp.soy_cliente();
    v_todo := hotel_enlace_estado('PruebaHt234567', 'aparato-de-prueba-1')->5;
    perform pg_temp.igual(jsonb_build_array(v_todo->'deposito', v_todo->'depositoRecibido'), '[2000, true]'::jsonb, 'depósito recibido');

    -- Por horas: aguanta la gracia; después, venció. Sin precios por noche, todas al de la petición.
    v_ids[1] := (pg_temp.la_peticion(pg_temp.peticion('{"forma": "hours", "hora": "12:00", "rate_id": "00000000-0000-0000-0000-00000000e16b"}'))).id;
    perform pg_temp.mover(v_ids[1], now() - interval '14 minutes', now() + interval '3 hours');
    v_todo := hotel_enlace_estado('PruebaHt234567', 'aparato-de-prueba-1')->0;
    perform pg_temp.igual(jsonb_build_array(v_todo->'numero', v_todo->'estado', v_todo->'precios', v_todo->'gravado', v_todo->'tarifa'),
                          '[8, "por-confirmar", [600], false, "3 horas"]'::jsonb, 'por horas, en la gracia');
    perform pg_temp.mover(v_ids[1], now() - interval '16 minutes', now() + interval '3 hours');
    perform pg_temp.igual(hotel_enlace_estado('PruebaHt234567', 'aparato-de-prueba-1')->0->>'estado', 'vencida', 'por horas, pasada');
    perform pg_temp.soy_dueno();
    update hotel_reservations set night_prices = null where id = v_ids[2];
    perform pg_temp.igual(hotel_enlace_estado('PruebaHt234567', 'aparato-de-prueba-1')->6->'precios', '[2000, 2000]'::jsonb, 'sin precios por noche');

    -- Las 20 últimas. De las que ya pasaron, solo las pedidas de 90 días para acá.
    delete from hotel_reservations where company_id = pg_temp.u('e1a0');
    perform pg_temp.llenar(25, 'rejected', '89 days');
    update hotel_reservations set link_device = 'aparato-de-prueba-1', arrives_at = pg_temp.rd(v_hoy - 2, '15:00'), departs_at = pg_temp.rd(v_hoy - 1, '13:00')
     where company_id = pg_temp.u('e1a0');
    perform pg_temp.igual(jsonb_array_length(hotel_enlace_estado('PruebaHt234567', 'aparato-de-prueba-1')), 20, 'las 20 últimas');
    perform pg_temp.igual(hotel_enlace_estado('PruebaHt234567', 'aparato-de-prueba-1')->0->'numero', '25'::jsonb, 'la más nueva primero');
    update hotel_reservations set created_at = now() - interval '100 days' where company_id = pg_temp.u('e1a0');
    perform pg_temp.igual(hotel_enlace_estado('PruebaHt234567', 'aparato-de-prueba-1'), '[]'::jsonb, 'pedidas hace 100 días y ya pasadas');
    perform pg_temp.mover((pg_temp.la_peticion(7)).id, pg_temp.rd(v_hoy + 60, '15:00'), pg_temp.rd(v_hoy + 61, '13:00'));
    perform pg_temp.igual((select jsonb_agg(x->'numero') from jsonb_array_elements(hotel_enlace_estado('PruebaHt234567', 'aparato-de-prueba-1')) x),
                          '[7]'::jsonb, 'pedida hace 100 días para dentro de 60');
    raise exception 'deshacer';
  exception when others then
    insert into hot_resultado values ('N14 tus peticiones', nullif(sqlerrm, 'deshacer'));
  end;
end $$;

-- N15. Lo de siempre: una petición no se edita, no se cancela, no se marca «No llegó», no da entrada ni cobra
--      depósito. Primero se confirma. Una rechazada, tampoco.
do $$
declare
  v     uuid;
  v_sql text;
begin
  begin
    perform pg_temp.enlazar('first_night');
    perform pg_temp.soy_cliente();
    v := (pg_temp.la_peticion(pg_temp.peticion())).id;
    perform pg_temp.soy('e1f2');
    foreach v_sql in array array['select hotel_editar_reserva(%L, ''{"guest_phone": "1"}'')', 'select hotel_cancelar_reserva(%L, ''x'')',
                                 'select hotel_no_llego(%L, null)', 'select pg_temp.entrada(%L)', 'select hotel_fijar_deposito(%L, 100)',
                                 'select hotel_preparar_deposito(%L)'] loop
      perform pg_temp.debe_fallar(format(v_sql, v), 'Esta reserva todavía no está confirmada.');
    end loop;
    perform hotel_rechazar_peticion(v, 'Estamos llenos');
    perform pg_temp.debe_fallar(format('select hotel_editar_reserva(%L, ''{"guest_phone": "1"}'')', v), 'Esta reserva está cancelada.');
    raise exception 'deshacer';
  exception when others then
    insert into hot_resultado values ('N15 una petición no es una reserva', nullif(sqlerrm, 'deshacer'));
  end;
end $$;

-- N16. El código: 14 letras y números, distinto en cada sucursal. Cambiarlo mata el viejo y sirve el nuevo; lo
--      cambia quien configura, y crea los ajustes de la sucursal que no los tenía, con el enlace apagado.
--      Y `hotel_guardar_tarifa` guarda «Sale en el enlace»; sin mandarlo, lo deja como estaba.
do $$
declare
  v       text;
  v_quien text;
  v_rate  hotel_rates%rowtype;
begin
  begin
    perform pg_temp.enlazar();
    perform pg_temp.igual((select jsonb_build_array(count(distinct c), count(*) filter (where c !~ '^[2-9a-km-np-zA-HJ-NP-Z]{14}$')) from (select hotel_codigo_enlace() as c from generate_series(1, 200)) x),
                          '[200, 0]'::jsonb, 'los códigos');
    perform pg_temp.igual((select link_code ~ '^[2-9a-km-np-zA-HJ-NP-Z]{14}$' and not link_enabled from hotel_settings where branch_id = pg_temp.u('e1b2')), true, 'nace con código y apagado');
    perform pg_temp.debe_fallar('update hotel_settings set link_code = ''corto'' where branch_id = pg_temp.u(''e1b1'')', '%hotel_settings_link_code%');
    perform pg_temp.debe_fallar('update hotel_settings set link_code = ''PruebaHt23456l'' where branch_id = pg_temp.u(''e1b1'')', '%hotel_settings_link_code%');
    perform pg_temp.debe_fallar('update hotel_settings set link_code = ''PruebaHt234567'' where branch_id = pg_temp.u(''e1b2'')', '%hotel_settings_link_code%');

    foreach v_quien in array array['e1f2', 'e1f4', 'e1f5', 'e2f1'] loop
      perform pg_temp.soy(v_quien);
      perform pg_temp.debe_fallar('select hotel_nuevo_codigo_enlace(pg_temp.u(''e1b1''))', 'Tu rol no permite configurar el hotel.');
    end loop;
    perform pg_temp.soy('e1f6');
    perform pg_temp.debe_fallar('select hotel_nuevo_codigo_enlace(pg_temp.u(''e1b2''))', 'Tu rol no permite configurar el hotel.');
    perform pg_temp.debe_fallar('select hotel_nuevo_codigo_enlace(null)', 'Tu rol no permite configurar el hotel.');
    v := hotel_nuevo_codigo_enlace(pg_temp.u('e1b1'));
    perform pg_temp.igual((select jsonb_build_array(link_code, link_enabled) from hotel_settings where branch_id = pg_temp.u('e1b1')), jsonb_build_array(v, true), 'cambia solo el código');
    perform pg_temp.igual(length(v), 14, 'de 14');
    perform pg_temp.soy_cliente();
    perform pg_temp.debe_fallar('select hotel_enlace_ver(''PruebaHt234567'')', 'Este enlace no está activo.');
    perform pg_temp.igual(hotel_enlace_ver(v)->>'sucursal', 'Principal', 'el nuevo sirve');

    perform pg_temp.soy_dueno();
    delete from hotel_settings where branch_id = pg_temp.u('e1b2');
    perform pg_temp.soy('e1f1');
    v := hotel_nuevo_codigo_enlace(pg_temp.u('e1b2'));
    perform pg_temp.igual((select jsonb_build_array(link_code, link_enabled, company_id, grace_minutes) from hotel_settings where branch_id = pg_temp.u('e1b2')),
                          jsonb_build_array(v, false, pg_temp.u('e1a0'), 15), 'la que no tenía ajustes');

    -- La tarifa.
    select * into v_rate from hotel_guardar_tarifa('{"id": "00000000-0000-0000-0000-00000000e16a", "on_link": false}');
    perform pg_temp.igual(v_rate.on_link, false, 'fuera del enlace');
    select * into v_rate from hotel_guardar_tarifa('{"id": "00000000-0000-0000-0000-00000000e16a", "price": 2100}');
    perform pg_temp.igual(jsonb_build_array(v_rate.on_link, v_rate.price), '[false, 2100]'::jsonb, 'sin mandarlo, como estaba');
    select * into v_rate from hotel_guardar_tarifa('{"id": "00000000-0000-0000-0000-00000000e16a", "on_link": null}');
    perform pg_temp.igual(v_rate.on_link, false, 'null es como no mandarlo');
    select * into v_rate from hotel_guardar_tarifa('{"id": "00000000-0000-0000-0000-00000000e16a", "on_link": true}');
    perform pg_temp.igual(v_rate.on_link, true, 'de vuelta');
    select * into v_rate from hotel_guardar_tarifa('{"room_type_id": "00000000-0000-0000-0000-00000000e116", "name": "Corporativa", "kind": "night", "price": 1500, "on_link": false}');
    perform pg_temp.igual(v_rate.on_link, false, 'una nueva, solo de recepción');
    select * into v_rate from hotel_guardar_tarifa('{"room_type_id": "00000000-0000-0000-0000-00000000e116", "name": "Fin de semana", "kind": "night", "price": 1500}');
    perform pg_temp.igual(v_rate.on_link, true, 'una nueva sin decir nada, sale');
    raise exception 'deshacer';
  exception when others then
    insert into hot_resultado values ('N16 el código y la tarifa', nullif(sqlerrm, 'deshacer'));
  end;
end $$;

-- ---------------------------------------------------------------------------
-- El reporte de Ocupación (O*, entrega 4, Task 6, 20261229110000)
-- ---------------------------------------------------------------------------
-- Las fechas se cuentan desde hoy en RD (-3 es hace tres días) y casi todo lo que se mira ya pasó, así que da
-- igual a qué hora corra. Cada caso empieza con pg_temp.abrir() y se deshace al terminar.

-- Todo libre, sin estadías ni cobros de otros casos, y con solo esas habitaciones encendidas en la empresa, que
-- ya existían hace 400 días. Queda el dueño.
create function pg_temp.abrir(variadic p_rooms text[]) returns void language plpgsql as $$
begin
  perform pg_temp.soy_dueno();
  perform pg_temp.sin_deposito();
  update hotel_rooms set is_active = id in (select pg_temp.u(x) from unnest(p_rooms) x), created_at = now() - interval '400 days'
   where company_id = pg_temp.u('e1a0');
end $$;

-- Alguien que ya salió: entró y salió esos días a esas horas de RD.
create function pg_temp.estuvo(p_room text, p_rate text, p_dia_entra int, p_entra time, p_dia_sale int, p_sale time) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_entra timestamptz := pg_temp.rd(pg_temp.hoy() + p_dia_entra, p_entra);
  v_sale  timestamptz := pg_temp.rd(pg_temp.hoy() + p_dia_sale, p_sale);
  v       uuid;
begin
  insert into hotel_stays (company_id, branch_id, number, room_id, rate_id, rate_name, kind, unit_price, checkout_time,
                           status, checked_in_at, expected_out_at, checked_out_at)
  select r.company_id, r.branch_id, coalesce((select max(number) from hotel_stays where branch_id = r.branch_id), 0) + 1,
         pg_temp.u(p_room), r.id, r.name, r.kind, r.price, '13:00', 'checked_out', v_entra, v_sale, v_sale
    from hotel_rates r where r.id = pg_temp.u(p_rate)
  returning id into v;
  return v;
end $$;

-- El reporte de esos días, como quien esté puesto.
create function pg_temp.ocupacion(p_desde int, p_hasta int, variadic p_branches text[] default '{e1b1}') returns jsonb language plpgsql as $$
begin
  return hotel_ocupacion((select array_agg(pg_temp.u(x)) from unnest(p_branches) x), pg_temp.hoy() + p_desde, pg_temp.hoy() + p_hasta);
end $$;

-- La fila de un tipo: [habitaciones, disponibles, ocupadas, noches, alquileres, salidas por noche, sus noches,
-- salidas por horas, sus horas]. Null si ese tipo no sale.
create function pg_temp.fila(p jsonb, p_tipo text) returns jsonb language sql immutable as $$
  select jsonb_build_array(t->'habitaciones', t->'disponibles', t->'ocupadas', t->'noches', t->'alquileres',
                           t->'salidasPorNoche', t->'nochesDeSalidas', t->'salidasPorHoras', t->'horasDeSalidas')
    from jsonb_array_elements(p->'tipos') t where t->>'tipoId' = pg_temp.u(p_tipo)::text
$$;

-- Las tarifas, en su orden: [[tipo, tarifa, estadías, ingreso], …].
create function pg_temp.tarifas(p jsonb) returns jsonb language sql immutable as $$
  select coalesce(jsonb_agg(jsonb_build_array(t->'tipo', t->'tarifa', t->'estadias', t->'ingreso') order by n), '[]'::jsonb)
    from jsonb_array_elements(p->'tarifas') with ordinality x(t, n)
$$;

-- O1. Dos habitaciones y diez días son 20 días de habitación; una estadía de tres noches ocupa 3. La anulada no
--     cuenta, la sucursal repetida cuenta una vez, y un tipo o una tarifa sin nada que decir no salen.
do $$
declare
  v uuid;
  r jsonb;
begin
  begin
    perform pg_temp.abrir('e141', 'e142');
    perform pg_temp.estuvo('e141', 'e161', -6, '15:00', -3, '13:00');
    v := pg_temp.estuvo('e142', 'e162', -6, '15:00', -6, '19:00');
    update hotel_stays set status = 'void' where id = v;
    perform pg_temp.soy('e1f2');
    r := pg_temp.ocupacion(-10, -1);
    perform pg_temp.igual(r, jsonb_build_object(
      'dias', 10,
      'tipos', jsonb_build_array(jsonb_build_object(
        'branchId', pg_temp.u('e1b1'), 'tipoId', pg_temp.u('e111'), 'tipo', 'Sencilla', 'habitaciones', 2, 'disponibles', 20,
        'ocupadas', 3, 'noches', 3, 'alquileres', 0, 'salidasPorNoche', 1, 'nochesDeSalidas', 3, 'salidasPorHoras', 0, 'horasDeSalidas', 0)),
      'tarifas', jsonb_build_array(jsonb_build_object(
        'branchId', pg_temp.u('e1b1'), 'rateId', pg_temp.u('e161'), 'tarifa', 'Noche', 'tipoId', pg_temp.u('e111'), 'tipo', 'Sencilla',
        'forma', 'night', 'estadias', 1, 'ingreso', 0))), 'el reporte');
    perform pg_temp.igual(pg_temp.ocupacion(-10, -1, 'e1b1', 'e1b1'), r, 'la sucursal repetida');
    raise exception 'deshacer';
  exception when others then
    insert into hot_resultado values ('O1 días de habitación', nullif(sqlerrm, 'deshacer'));
  end;
end $$;

-- O2. La misma habitación, alquilada dos veces por horas en un día, está ocupada un día. Quien entró a las diez
--     de la noche y salió a las dos es de ese día, y su salida, del siguiente. Las horas son las de verdad.
do $$
begin
  begin
    perform pg_temp.abrir('e141');
    perform pg_temp.estuvo('e141', 'e162', -3, '08:00', -3, '12:00');
    perform pg_temp.estuvo('e141', 'e164', -3, '14:00', -3, '17:20');
    perform pg_temp.soy('e1f2');
    perform pg_temp.igual(pg_temp.fila(pg_temp.ocupacion(-3, -3), 'e111'), '[1, 1, 1, 0, 2, 0, 0, 2, 7.33]'::jsonb, 'dos veces en un día');
    perform pg_temp.igual(pg_temp.tarifas(pg_temp.ocupacion(-3, -3)), '[["Sencilla", "4 horas", 1, 0], ["Sencilla", "Promo", 1, 0]]'::jsonb, 'cada una en su tarifa');
    perform pg_temp.igual(pg_temp.ocupacion(-3, -3)->'tarifas'->0->>'forma', 'hours', 'la forma');

    perform pg_temp.soy_dueno();
    perform pg_temp.estuvo('e141', 'e162', -3, '22:00', -2, '02:00');
    perform pg_temp.soy('e1f2');
    perform pg_temp.igual(pg_temp.fila(pg_temp.ocupacion(-3, -3), 'e111'), '[1, 1, 1, 0, 3, 0, 0, 2, 7.33]'::jsonb, 'la que cruza la medianoche');
    perform pg_temp.igual(pg_temp.fila(pg_temp.ocupacion(-2, -2), 'e111'), '[1, 1, 0, 0, 0, 0, 0, 1, 4]'::jsonb, 'al otro día, solo su salida');
    perform pg_temp.igual(pg_temp.tarifas(pg_temp.ocupacion(-2, -2)), '[]'::jsonb, 'que no es una estadía más');
    raise exception 'deshacer';
  exception when others then
    insert into hot_resultado values ('O2 por horas', nullif(sqlerrm, 'deshacer'));
  end;
end $$;

-- O3. De una estadía que entró antes y salió después, solo los días de adentro; la duración es la completa y va
--     con la salida. A las 2:00 a. m. todavía es la noche anterior, y a las 6:00 en punto ya no, según el corte de
--     la sucursal. A quien sigue en casa pasado de su salida se le cuenta hasta ahora.
do $$
declare
  v uuid;
begin
  begin
    perform pg_temp.abrir('e141');
    perform pg_temp.estuvo('e141', 'e161', -10, '15:00', -2, '13:00');
    perform pg_temp.soy('e1f2');
    perform pg_temp.igual(pg_temp.fila(pg_temp.ocupacion(-7, -5), 'e111'), '[1, 3, 3, 3, 0, 0, 0, 0, 0]'::jsonb, 'en medio');
    perform pg_temp.igual(pg_temp.tarifas(pg_temp.ocupacion(-7, -5)), '[]'::jsonb, 'no empezó ahí');
    perform pg_temp.igual(pg_temp.fila(pg_temp.ocupacion(-12, -9), 'e111'), '[1, 4, 2, 2, 0, 0, 0, 0, 0]'::jsonb, 'donde entra');
    perform pg_temp.igual(pg_temp.tarifas(pg_temp.ocupacion(-12, -9)), '[["Sencilla", "Noche", 1, 0]]'::jsonb, 'ahí empezó');
    perform pg_temp.igual(pg_temp.fila(pg_temp.ocupacion(-4, -1), 'e111'), '[1, 4, 2, 2, 0, 1, 8, 0, 0]'::jsonb, 'donde sale');
    perform pg_temp.igual(pg_temp.fila(pg_temp.ocupacion(-2, -2), 'e111'), '[1, 1, 0, 0, 0, 1, 8, 0, 0]'::jsonb, 'el día de la salida ya no la ocupa');

    perform pg_temp.soy_dueno();
    perform pg_temp.estuvo('e141', 'e161', -20, '02:00', -20, '13:00');
    perform pg_temp.estuvo('e141', 'e161', -30, '06:00', -29, '13:00');
    perform pg_temp.soy('e1f2');
    perform pg_temp.igual(pg_temp.fila(pg_temp.ocupacion(-21, -21), 'e111'), '[1, 1, 1, 1, 0, 0, 0, 0, 0]'::jsonb, 'a las 2:00 a. m., la noche anterior');
    perform pg_temp.igual(pg_temp.fila(pg_temp.ocupacion(-20, -20), 'e111'), '[1, 1, 0, 0, 0, 1, 1, 0, 0]'::jsonb, 'y ese día solo sale');
    perform pg_temp.igual(pg_temp.fila(pg_temp.ocupacion(-31, -30), 'e111'), '[1, 2, 1, 1, 0, 0, 0, 0, 0]'::jsonb, 'a la hora del corte, la de ese día');
    perform pg_temp.soy_dueno();
    update hotel_settings set night_cutoff = '01:00' where branch_id = pg_temp.u('e1b1');
    perform pg_temp.soy('e1f2');
    perform pg_temp.igual(pg_temp.fila(pg_temp.ocupacion(-20, -20), 'e111'), '[1, 1, 1, 1, 0, 1, 1, 0, 0]'::jsonb, 'con el corte a la 1:00');

    v := pg_temp.entrar('e141', 'e161', 1);
    perform pg_temp.fechar(v, (pg_temp.hoy() - 2) + time '15:00', (pg_temp.hoy() - 1) + time '13:00');
    perform pg_temp.igual(pg_temp.fila(pg_temp.ocupacion(-1, -1), 'e111'), '[1, 1, 1, 1, 0, 0, 0, 0, 0]'::jsonb, 'debió salir y sigue en casa');
    raise exception 'deshacer';
  exception when others then
    insert into hot_resultado values ('O3 solo los días de adentro', nullif(sqlerrm, 'deshacer'));
  end;
end $$;

-- O4. Un bloqueo de dos días resta dos; el que quitaron antes de tiempo, solo los días que ya habían pasado. Una
--     habitación apagada cuenta los días que tuvo a alguien, igual que una bloqueada: nunca hay más ocupadas que
--     disponibles. Antes de crearla, una habitación no estaba disponible.
do $$
begin
  begin
    perform pg_temp.abrir('e141', 'e142');
    perform pg_temp.soy('e1f2');
    perform pg_temp.igual(pg_temp.fila(pg_temp.ocupacion(-10, -1), 'e111'), '[2, 20, 0, 0, 0, 0, 0, 0, 0]'::jsonb, 'sin nada');
    perform pg_temp.soy_dueno();
    insert into hotel_room_blocks (company_id, branch_id, room_id, starts_on, ends_on, reason) values
      (pg_temp.u('e1a0'), pg_temp.u('e1b1'), pg_temp.u('e142'), pg_temp.hoy() - 5, pg_temp.hoy() - 4, 'Pintura');
    perform pg_temp.soy('e1f2');
    perform pg_temp.igual(pg_temp.fila(pg_temp.ocupacion(-10, -1), 'e111'), '[2, 18, 0, 0, 0, 0, 0, 0, 0]'::jsonb, 'dos días bloqueada');
    perform pg_temp.soy_dueno();
    insert into hotel_room_blocks (company_id, branch_id, room_id, starts_on, ends_on, reason, removed_at) values
      (pg_temp.u('e1a0'), pg_temp.u('e1b1'), pg_temp.u('e142'), pg_temp.hoy() - 9, pg_temp.hoy() - 7, 'Avería', pg_temp.rd(pg_temp.hoy() - 8, '22:00')),
      (pg_temp.u('e1a0'), pg_temp.u('e1b1'), pg_temp.u('e141'), pg_temp.hoy() - 3, pg_temp.hoy() - 2, 'Error', pg_temp.rd(pg_temp.hoy() - 6, '10:00'));
    perform pg_temp.soy('e1f2');
    perform pg_temp.igual(pg_temp.fila(pg_temp.ocupacion(-10, -1), 'e111'), '[2, 17, 0, 0, 0, 0, 0, 0, 0]'::jsonb, 'quitado al segundo día, resta uno; antes de empezar, ninguno');

    perform pg_temp.soy_dueno();
    perform pg_temp.estuvo('e143', 'e161', -6, '15:00', -4, '13:00'); -- apagada
    perform pg_temp.estuvo('e145', 'e165', -2, '15:00', -1, '13:00'); -- apagada, y la única de su tipo
    perform pg_temp.estuvo('e142', 'e162', -5, '10:00', -5, '14:00'); -- en medio del bloqueo
    perform pg_temp.soy('e1f2');
    perform pg_temp.igual(pg_temp.fila(pg_temp.ocupacion(-10, -1), 'e111'), '[3, 20, 3, 2, 1, 1, 2, 1, 4]'::jsonb, 'la apagada y la bloqueada que tuvieron a alguien');
    perform pg_temp.igual(pg_temp.fila(pg_temp.ocupacion(-10, -1), 'e115'), '[1, 1, 1, 1, 0, 1, 1, 0, 0]'::jsonb, 'nunca más ocupadas que disponibles');
    perform pg_temp.igual(pg_temp.fila(pg_temp.ocupacion(-10, -3), 'e115'), null::jsonb, 'sin nadie, la apagada no sale');

    perform pg_temp.soy_dueno();
    update hotel_rooms set created_at = pg_temp.rd(pg_temp.hoy() - 3, '23:30') where id = pg_temp.u('e141');
    perform pg_temp.soy('e1f2');
    perform pg_temp.igual(pg_temp.fila(pg_temp.ocupacion(-10, -1), 'e111'), '[3, 13, 3, 2, 1, 1, 2, 1, 4]'::jsonb, 'la que nació hace tres días');
    raise exception 'deshacer';
  exception when others then
    insert into hot_resultado values ('O4 bloqueadas y apagadas', nullif(sqlerrm, 'deshacer'));
  end;
end $$;

-- O5. El ingreso va sin ITBIS ni 10 %: 2,560 con los dos incluidos son 2,000, y así con cada forma de cobrarlos.
--     Devuelta la mitad, 1,000; anulada, 0. El depósito cuenta el día que se cobró, y la hora extra, en su tarifa.
--     El agua y un pedido del Restaurante no entran. El período llega a ayer por si quien entra ahora, de
--     madrugada, es de la noche anterior.
do $$
declare
  v       uuid;
  v_venta uuid;
  c       record;
begin
  begin
    perform pg_temp.abrir('e141', 'e142');
    for c in select * from (values
      ('ITBIS y 10 % incluidos', 'incluida', true, 1280, true, pg_temp.con_propina(2000, 360, 200, true, 2560)),
      ('el ITBIS incluido', 'no', true, 1180, true, pg_temp.con_propina(2000, 360, 0, true, 2360)),
      ('ITBIS y 10 % aparte', 'aparte', false, 1000, true, pg_temp.con_propina(2000, 360, 200)),
      ('exenta, con el 10 % incluido', 'incluida', true, 1100, false, pg_temp.con_propina(2000, 0, 200, true, 2200) || '{"ncf_type": "regimen_especial"}'),
      ('exenta, con la línea gravada', 'no', true, 1000, true, pg_temp.con_propina(2000, 0, 0, true, 2000) || '{"ncf_type": "regimen_especial"}')
    ) x(que, diez, incluido, precio, gravada, venta) loop
      begin
        perform pg_temp.diez('no', c.diez, c.incluido);
        update hotel_rates set price = c.precio where id = pg_temp.u('e161');
        perform pg_temp.soy('e1f2');
        v := pg_temp.entrar('e141', 'e161', 2);
        v_venta := pg_temp.vender(v, jsonb_set(pg_temp.lineas(hotel_preparar_cobro(v, null)), '{0,itbis}', to_jsonb(c.gravada)), null, c.venta);
        perform pg_temp.igual(pg_temp.tarifas(pg_temp.ocupacion(-1, 0)), '[["Sencilla", "Noche", 1, 2000]]'::jsonb, 'cobrada');
        perform pg_temp.devolver(v_venta, pg_temp.cargo(v, 'lodging'), 1);
        perform pg_temp.igual(pg_temp.tarifas(pg_temp.ocupacion(-1, 0)), '[["Sencilla", "Noche", 1, 1000]]'::jsonb, 'devuelta la mitad');
        raise exception 'siguiente';
      exception when others then
        if sqlerrm <> 'siguiente' then
          raise exception '%: %', c.que, sqlerrm;
        end if;
      end;
    end loop;

    -- Con el ITBIS incluido: 1,180 son 1,000.
    perform pg_temp.diez('no', 'no', true);
    update hotel_rates set price = 1180 where id = pg_temp.u('e161');
    perform pg_temp.pide('first_night');
    perform pg_temp.soy('e1f2');
    v := pg_temp.reservar(pg_temp.u('e142'), 'e161', pg_temp.hoy() + 40, 2);
    v_venta := pg_temp.cobrar_deposito(v);
    perform pg_temp.soy_dueno();
    update sales set created_at = pg_temp.rd(pg_temp.hoy() - 4, '23:30') where id = v_venta;
    perform pg_temp.soy('e1f2');
    perform pg_temp.igual(pg_temp.tarifas(pg_temp.ocupacion(-4, -4)), '[["Sencilla", "Noche", 0, 1000]]'::jsonb, 'el depósito, el día que se cobró');
    perform pg_temp.igual(pg_temp.tarifas(pg_temp.ocupacion(-3, 0)), '[]'::jsonb, 'y ningún otro');

    v := pg_temp.entrar('e141', 'e161', 1);
    perform hotel_agregar_producto(v, pg_temp.u('e171'), 1);
    perform pg_temp.cargar(v, 'e121');
    perform pg_temp.soy('e1f2');
    v_venta := pg_temp.cobrar(v);
    perform pg_temp.igual((select jsonb_build_array(total, (select count(*) from sale_items where sale_id = v_venta)) from sales where id = v_venta),
                          '[2080, 3]'::jsonb, 'la habitación, el agua y la cena');
    perform pg_temp.igual(pg_temp.tarifas(pg_temp.ocupacion(-1, 0)), '[["Sencilla", "Noche", 1, 1000]]'::jsonb, 'solo la habitación');
    perform pg_temp.anular(v_venta);
    perform pg_temp.igual(pg_temp.tarifas(pg_temp.ocupacion(-1, 0)), '[["Sencilla", "Noche", 1, 0]]'::jsonb, 'anulada');

    -- 944 son 800, y la hora extra de 236, otros 200.
    perform pg_temp.soy_dueno();
    update hotel_rates set price = 944, extra_hour_price = 236 where id = pg_temp.u('e162');
    perform pg_temp.soy('e1f2');
    v := pg_temp.entrar('e142', 'e162');
    perform hotel_agregar_horas(v, 1);
    perform pg_temp.cobrar(v);
    perform pg_temp.igual(pg_temp.tarifas(pg_temp.ocupacion(-1, 0)), '[["Sencilla", "4 horas", 1, 1000], ["Sencilla", "Noche", 1, 0]]'::jsonb, 'con su hora extra');

    -- Una habitación exenta en la misma factura que un agua gravada: 600 son 600.
    perform pg_temp.abrir('e146');
    perform pg_temp.diez('no', 'no', true);
    update products set itbis = true where id = pg_temp.u('e171');
    perform pg_temp.soy('e1f2');
    v := pg_temp.entrar('e146', 'e16b');
    perform hotel_agregar_producto(v, pg_temp.u('e171'), 1);
    perform pg_temp.cobrar(v);
    perform pg_temp.igual(pg_temp.tarifas(pg_temp.ocupacion(-1, 0)), '[["Villa", "3 horas", 1, 600]]'::jsonb, 'exenta junto a algo gravado');

    -- A centavos cada línea: 10 / 1.18 son 8.47, y dos veces 16.94, no 16.95.
    perform pg_temp.abrir('e141', 'e142');
    perform pg_temp.diez('no', 'no', true);
    update hotel_rates set price = 10 where id = pg_temp.u('e161');
    perform pg_temp.soy('e1f2');
    perform pg_temp.cobrar(pg_temp.entrar('e141', 'e161', 1));
    perform pg_temp.cobrar(pg_temp.entrar('e142', 'e161', 1));
    perform pg_temp.igual(pg_temp.tarifas(pg_temp.ocupacion(-1, 0)), '[["Sencilla", "Noche", 2, 16.94]]'::jsonb, 'cada línea a centavos');
    raise exception 'deshacer';
  exception when others then
    insert into hot_resultado values ('O5 el ingreso', nullif(sqlerrm, 'deshacer'));
  end;
end $$;

-- O6. La ve quien ve las estadías de cada sucursal que pide: ni limpieza, ni la recepción de otra sucursal, ni otra
--     empresa. El período tiene su tope, y los días que no han llegado no cuentan.
do $$
declare
  v       uuid;
  v_quien text;
  v_sql   text;
  r       jsonb;
begin
  begin
    perform pg_temp.abrir('e141', 'e151');
    foreach v_quien in array array['e1f4', 'e1f5', 'e2f1'] loop
      perform pg_temp.soy(v_quien);
      perform pg_temp.debe_fallar('select pg_temp.ocupacion(-10, -1)', 'Tu rol no permite ver la ocupación.');
    end loop;
    perform pg_temp.soy('e1f2');
    perform pg_temp.debe_fallar('select pg_temp.ocupacion(-10, -1, ''e1b1'', ''e1b2'')', 'Tu rol no permite ver la ocupación.');
    perform pg_temp.soy('e1f1');
    perform pg_temp.debe_fallar('select pg_temp.ocupacion(-10, -1, ''e1b1'', ''e2b1'')', 'Tu rol no permite ver la ocupación.');
    perform pg_temp.debe_fallar('select pg_temp.ocupacion(-10, -1, ''e1bf'')', 'Tu rol no permite ver la ocupación.');
    perform pg_temp.debe_fallar('select hotel_ocupacion(array[null]::uuid[], pg_temp.hoy(), pg_temp.hoy())', 'Tu rol no permite ver la ocupación.');
    perform pg_temp.soy_cliente();
    perform pg_temp.debe_fallar('select pg_temp.ocupacion(-10, -1)', '%permission denied%');

    perform pg_temp.soy_dueno();
    perform pg_temp.estuvo('e151', 'e167', -5, '15:00', -3, '13:00');
    perform pg_temp.soy('e1f1');
    r := pg_temp.ocupacion(-10, -1, 'e1b2', 'e1b1');
    perform pg_temp.igual((select jsonb_agg(jsonb_build_array(t->'branchId', t->'tipo', t->'disponibles', t->'ocupadas') order by n)
                             from jsonb_array_elements(r->'tipos') with ordinality x(t, n)),
                          jsonb_build_array(jsonb_build_array(pg_temp.u('e1b1'), 'Sencilla', 10, 0), jsonb_build_array(pg_temp.u('e1b2'), 'Doble', 10, 2)),
                          'el administrador, las dos sucursales');
    perform pg_temp.igual(pg_temp.tarifas(r), '[["Doble", "Noche", 1, 0]]'::jsonb, 'y sus tarifas');

    perform pg_temp.soy('e1f2');
    foreach v_sql in array array['null, pg_temp.hoy(), pg_temp.hoy()', '''{}'', pg_temp.hoy(), pg_temp.hoy()'] loop
      perform pg_temp.debe_fallar(format('select hotel_ocupacion(%s)', v_sql), 'Escoge una sucursal.');
    end loop;
    foreach v_sql in array array['null, pg_temp.hoy()', 'pg_temp.hoy(), null', 'pg_temp.hoy(), pg_temp.hoy() - 1', 'pg_temp.hoy() - 366, pg_temp.hoy()'] loop
      perform pg_temp.debe_fallar(format('select hotel_ocupacion(array[pg_temp.u(''e1b1'')], %s)', v_sql), 'Escoge un período de hasta un año.');
    end loop;
    perform pg_temp.igual(pg_temp.ocupacion(-365, 0)->'dias', '366'::jsonb, 'un año bisiesto entero');

    v := pg_temp.entrar('e141', 'e161', 5);
    perform pg_temp.fechar(v, (pg_temp.hoy() - 2) + time '15:00', (pg_temp.hoy() + 3) + time '13:00');
    r := pg_temp.ocupacion(-3, 10);
    perform pg_temp.igual(jsonb_build_array(r->'dias', pg_temp.fila(r, 'e111')), '[4, [1, 4, 3, 3, 0, 0, 0, 0, 0]]'::jsonb, 'hasta hoy');
    perform pg_temp.igual(pg_temp.ocupacion(2, 10), '{"dias": 0, "tipos": [], "tarifas": []}'::jsonb, 'todo por venir');
    raise exception 'deshacer';
  exception when others then
    insert into hot_resultado values ('O6 quién la ve y qué días', nullif(sqlerrm, 'deshacer'));
  end;
end $$;

do $$
declare f text;
begin
  select string_agg(caso || ': ' || error, ' | ' order by caso) into f from hot_resultado where error is not null;
  if f is not null then raise exception 'FALLAN: %', f; end if;
  if (select count(*) from hot_resultado) <> 170 then
    raise exception 'corrieron % casos de 170', (select count(*) from hot_resultado);
  end if;
end $$;

select caso, 'ok' as resultado from hot_resultado order by caso;
