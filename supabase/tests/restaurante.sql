-- Pruebas del Restaurante, entrega 1.
-- NO es una migración: se corre contra producción dentro de una transacción que se
-- revierte, después del SQL de las migraciones (o sola, si ya están aplicadas):
--
--   begin; <20261201120000_restaurante_base.sql> <20261201130000_restaurante_pedidos.sql>
--          <este archivo> rollback;
--
-- B* = tablas, RLS y permisos (Task 2). P* = pedidos, cocina y anulaciones por RPC (Task 3).
--
-- Usa dos empresas de prueba propias (…f1XX y …f2XX) y usuarios de prueba que nacen
-- aquí mismo (auth.users → profiles), no la demo ni usuarios reales:
--   …f1f1 administrador de la empresa …f1a0.
--   …f1f2 cajero de la sucursal …f1b1 con un rol que tiene restaurant ver/crear/editar
--         (sin restaurant-void ni restaurant-config).
--   …f1f3 cocinero de …f1b1 con un rol que tiene restaurant-kitchen ver/editar.
--   …f1f5 cocinero de la sucursal …f1b2 (mismo rol).
--   …f2f1 administrador de la otra empresa …f2a0.
--   …f1f6 usuario de …f1b1 con un rol que solo tiene pos (nace antes de los P*).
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

create temp table rst_resultado (caso text, error text);

-- Empresas, sucursales y usuarios de prueba (todo con tablas que ya existen).
insert into companies (id, name, max_users) values
  ('00000000-0000-0000-0000-00000000f1a0', 'Prueba restaurante', null),
  ('00000000-0000-0000-0000-00000000f2a0', 'Prueba restaurante otra empresa', null);
insert into branches (id, company_id, name) values
  ('00000000-0000-0000-0000-00000000f1b1', '00000000-0000-0000-0000-00000000f1a0', 'Principal'),
  ('00000000-0000-0000-0000-00000000f1b2', '00000000-0000-0000-0000-00000000f1a0', 'Segunda'),
  ('00000000-0000-0000-0000-00000000f2b1', '00000000-0000-0000-0000-00000000f2a0', 'Principal otra');

insert into auth.users (id, instance_id, aud, role, email, raw_user_meta_data, raw_app_meta_data, created_at, updated_at) values
  ('00000000-0000-0000-0000-00000000f1f1', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
   'restaurante-admin@prueba.invalid', '{"name":"Rita Admin"}', '{}', now(), now()),
  ('00000000-0000-0000-0000-00000000f1f2', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
   'restaurante-cajero@prueba.invalid', '{"name":"Carlos Caja"}', '{}', now(), now()),
  ('00000000-0000-0000-0000-00000000f1f3', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
   'restaurante-cocina@prueba.invalid', '{"name":"Coco Cocina"}', '{}', now(), now()),
  ('00000000-0000-0000-0000-00000000f1f5', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
   'restaurante-cocina2@prueba.invalid', '{"name":"Sara Segunda"}', '{}', now(), now()),
  ('00000000-0000-0000-0000-00000000f2f1', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
   'restaurante-otra@prueba.invalid', '{"name":"Otto Otra"}', '{}', now(), now());
update profiles set company_id = '00000000-0000-0000-0000-00000000f1a0', role = 'admin'
 where id = '00000000-0000-0000-0000-00000000f1f1';
update profiles set company_id = '00000000-0000-0000-0000-00000000f1a0', role = 'cashier'
 where id in ('00000000-0000-0000-0000-00000000f1f2', '00000000-0000-0000-0000-00000000f1f3', '00000000-0000-0000-0000-00000000f1f5');
update profiles set company_id = '00000000-0000-0000-0000-00000000f2a0', role = 'admin'
 where id = '00000000-0000-0000-0000-00000000f2f1';

-- Los permisos salen del rol de la persona EN la sucursal (lo que lee restaurante_tiene_permiso).
insert into roles (id, company_id, name, is_system, permissions) values
  ('00000000-0000-0000-0000-00000000f1d1', '00000000-0000-0000-0000-00000000f1a0', 'Camarero de prueba', false,
   '{"restaurant":["view","create","edit"],"pos":["view","create"]}'),
  ('00000000-0000-0000-0000-00000000f1d2', '00000000-0000-0000-0000-00000000f1a0', 'Cocina de prueba', false,
   '{"restaurant-kitchen":["view","edit"]}');
insert into profile_branches (profile_id, branch_id, company_id, role_id) values
  ('00000000-0000-0000-0000-00000000f1f2', '00000000-0000-0000-0000-00000000f1b1', '00000000-0000-0000-0000-00000000f1a0', '00000000-0000-0000-0000-00000000f1d1'),
  ('00000000-0000-0000-0000-00000000f1f3', '00000000-0000-0000-0000-00000000f1b1', '00000000-0000-0000-0000-00000000f1a0', '00000000-0000-0000-0000-00000000f1d2'),
  ('00000000-0000-0000-0000-00000000f1f5', '00000000-0000-0000-0000-00000000f1b2', '00000000-0000-0000-0000-00000000f1a0', '00000000-0000-0000-0000-00000000f1d2');

insert into product_categories (id, company_id, branch_id, name) values
  ('00000000-0000-0000-0000-00000000f1c1', '00000000-0000-0000-0000-00000000f1a0', '00000000-0000-0000-0000-00000000f1b1', 'Platos'),
  ('00000000-0000-0000-0000-00000000f1c2', '00000000-0000-0000-0000-00000000f1a0', '00000000-0000-0000-0000-00000000f1b1', 'Bebidas'),
  ('00000000-0000-0000-0000-00000000f1c3', '00000000-0000-0000-0000-00000000f1a0', '00000000-0000-0000-0000-00000000f1b2', 'Platos de la Segunda');

insert into products (id, company_id, branch_id, category_id, name, price, cost, stock, tracks_stock) values
  ('00000000-0000-0000-0000-00000000f101', '00000000-0000-0000-0000-00000000f1a0', '00000000-0000-0000-0000-00000000f1b1',
   '00000000-0000-0000-0000-00000000f1c1', 'Plato del día', 300, 0, 0, false),
  ('00000000-0000-0000-0000-00000000f102', '00000000-0000-0000-0000-00000000f1a0', '00000000-0000-0000-0000-00000000f1b1',
   '00000000-0000-0000-0000-00000000f1c2', 'Refresco', 60, 30, 24, true);

-- B1. El administrador arma la configuración de su sucursal: forma de trabajo (con
--     sus valores por defecto), zona, mesa, estación, personal, menú y opciones.
do $$
begin
  begin
    set local role authenticated;
    perform pg_temp.como('00000000-0000-0000-0000-00000000f1f1');

    insert into restaurant_settings (branch_id) values ('00000000-0000-0000-0000-00000000f1b1');
    perform pg_temp.igual((select company_id from restaurant_settings where branch_id = '00000000-0000-0000-0000-00000000f1b1'),
                          '00000000-0000-0000-0000-00000000f1a0'::uuid, 'empresa de la configuración');
    perform pg_temp.igual((select charge_mode from restaurant_settings where branch_id = '00000000-0000-0000-0000-00000000f1b1'), 'upfront', 'se cobra al pedir');
    perform pg_temp.igual((select uses_tables from restaurant_settings where branch_id = '00000000-0000-0000-0000-00000000f1b1'), false, 'sin mesas');
    perform pg_temp.igual((select order_types from restaurant_settings where branch_id = '00000000-0000-0000-0000-00000000f1b1'),
                          '{counter,takeout}'::text[], 'tipos de pedido');
    perform pg_temp.igual((select waiter_commission from restaurant_settings where branch_id = '00000000-0000-0000-0000-00000000f1b1'), false, 'sin comisión');
    perform pg_temp.igual((select warn_minutes from restaurant_settings where branch_id = '00000000-0000-0000-0000-00000000f1b1'), 10, 'amarillo');
    perform pg_temp.igual((select late_minutes from restaurant_settings where branch_id = '00000000-0000-0000-0000-00000000f1b1'), 20, 'rojo');
    update restaurant_settings set charge_mode = 'at_end', uses_tables = true, order_types = '{table,counter,takeout,delivery}'
     where branch_id = '00000000-0000-0000-0000-00000000f1b1';
    perform pg_temp.igual((select charge_mode from restaurant_settings where branch_id = '00000000-0000-0000-0000-00000000f1b1'), 'at_end', 'se cobra al final');
    perform pg_temp.debe_fallar($q$update restaurant_settings set order_types = '{mesa}' where branch_id = '00000000-0000-0000-0000-00000000f1b1'$q$,
                                '%restaurant_settings_order_types_check%');
    perform pg_temp.debe_fallar($q$update restaurant_settings set late_minutes = 5 where branch_id = '00000000-0000-0000-0000-00000000f1b1'$q$,
                                '%restaurant_settings_minutes%');

    insert into restaurant_zones (id, branch_id, name, position) values
      ('00000000-0000-0000-0000-00000000f131', '00000000-0000-0000-0000-00000000f1b1', 'Terraza', 1);
    insert into restaurant_places (id, branch_id, zone_id, name) values
      ('00000000-0000-0000-0000-00000000f141', '00000000-0000-0000-0000-00000000f1b1', '00000000-0000-0000-0000-00000000f131', 'Mesa 1');
    perform pg_temp.igual((select kind from restaurant_places where id = '00000000-0000-0000-0000-00000000f141'), 'table', 'es mesa');
    insert into restaurant_stations (id, branch_id, name, position) values
      ('00000000-0000-0000-0000-00000000f151', '00000000-0000-0000-0000-00000000f1b1', 'Cocina', 1),
      ('00000000-0000-0000-0000-00000000f152', '00000000-0000-0000-0000-00000000f1b1', 'Parrilla', 2);
    insert into restaurant_staff (id, branch_id, name, phone, commission_rate, profile_id) values
      ('00000000-0000-0000-0000-00000000f161', '00000000-0000-0000-0000-00000000f1b1', 'Juan Camarero', '8095550000', 5,
       '00000000-0000-0000-0000-00000000f1f2');
    insert into restaurant_menu_items (id, branch_id, product_id) values
      ('00000000-0000-0000-0000-00000000f1e1', '00000000-0000-0000-0000-00000000f1b1', '00000000-0000-0000-0000-00000000f101');
    perform pg_temp.igual((select is_available from restaurant_menu_items where id = '00000000-0000-0000-0000-00000000f1e1'), true, 'hay hoy');

    insert into product_option_groups (id, product_id, name, min_select, max_select) values
      ('00000000-0000-0000-0000-00000000f171', '00000000-0000-0000-0000-00000000f101', 'Carne', 1, 1);
    insert into product_options (id, group_id, name, price_delta, station_id) values
      ('00000000-0000-0000-0000-00000000f181', '00000000-0000-0000-0000-00000000f171', 'Chivo', 50, '00000000-0000-0000-0000-00000000f152'),
      ('00000000-0000-0000-0000-00000000f182', '00000000-0000-0000-0000-00000000f171', 'Pollo', 0, null);
    perform pg_temp.igual((select count(*)::int from product_options where group_id = '00000000-0000-0000-0000-00000000f171'), 2, 'dos opciones');
    perform pg_temp.igual((select company_id from product_options where id = '00000000-0000-0000-0000-00000000f181'),
                          '00000000-0000-0000-0000-00000000f1a0'::uuid, 'empresa de la opción');
    perform pg_temp.debe_fallar($q$insert into product_option_groups (product_id, name, min_select, max_select)
      values ('00000000-0000-0000-0000-00000000f101', 'Mal', 2, 1)$q$, '%product_option_groups_select_range%');
    perform pg_temp.debe_fallar($q$insert into product_option_groups (product_id, name, min_select, max_select)
      values ('00000000-0000-0000-0000-00000000f101', 'Mal', 0, 0)$q$, '%product_option_groups_select_range%');
    perform pg_temp.debe_fallar($q$insert into product_options (group_id, name, price_delta)
      values ('00000000-0000-0000-0000-00000000f171', 'Negativa', -1)$q$, '%product_options_price_delta_check%');
    reset role;
    insert into rst_resultado values ('B1 configuración del admin', null);
  exception when others then
    insert into rst_resultado values ('B1 configuración del admin', sqlerrm);
  end;
end $$;

-- B2. Sin restaurant-config no se configura: ni el cajero ni el cocinero insertan
--     una mesa ni opciones. Sí ven la mesa de su sucursal; el cocinero de la otra
--     sucursal no. El admin no configura una sucursal de otra empresa ni pone en
--     una mesa la zona de otra sucursal.
do $$
begin
  begin
    set local role authenticated;
    perform pg_temp.como('00000000-0000-0000-0000-00000000f1f2');
    perform pg_temp.debe_fallar($q$insert into restaurant_places (branch_id, name)
      values ('00000000-0000-0000-0000-00000000f1b1', 'Mesa del cajero')$q$, '%row-level security%');
    perform pg_temp.debe_fallar($q$insert into product_option_groups (product_id, name)
      values ('00000000-0000-0000-0000-00000000f101', 'Del cajero')$q$, '%row-level security%');
    perform pg_temp.igual((select count(*)::int from restaurant_places where id = '00000000-0000-0000-0000-00000000f141'), 1, 'el cajero ve la mesa');
    update restaurant_places set name = 'Cambiada' where id = '00000000-0000-0000-0000-00000000f141';
    perform pg_temp.igual((select name from restaurant_places where id = '00000000-0000-0000-0000-00000000f141'), 'Mesa 1', 'el cajero no la cambia');

    perform pg_temp.como('00000000-0000-0000-0000-00000000f1f3');
    perform pg_temp.debe_fallar($q$insert into restaurant_places (branch_id, name)
      values ('00000000-0000-0000-0000-00000000f1b1', 'Mesa del cocinero')$q$, '%row-level security%');

    perform pg_temp.como('00000000-0000-0000-0000-00000000f1f5');
    perform pg_temp.igual((select count(*)::int from restaurant_places where branch_id = '00000000-0000-0000-0000-00000000f1b1'), 0, 'otra sucursal no ve la mesa');

    perform pg_temp.como('00000000-0000-0000-0000-00000000f1f1');
    perform pg_temp.debe_fallar($q$insert into restaurant_places (branch_id, name)
      values ('00000000-0000-0000-0000-00000000f2b1', 'Mesa ajena')$q$, '%row-level security%');
    perform pg_temp.debe_fallar($q$insert into restaurant_places (branch_id, zone_id, name)
      values ('00000000-0000-0000-0000-00000000f1b2', '00000000-0000-0000-0000-00000000f131', 'Zona de otra sucursal')$q$, '%row-level security%');
    reset role;
    insert into rst_resultado values ('B2 sin restaurant-config', null);
  exception when others then
    insert into rst_resultado values ('B2 sin restaurant-config', sqlerrm);
  end;
end $$;

-- B3. Nadie con authenticated escribe pedidos, platos ni tickets por tabla (ni el admin).
do $$
begin
  begin
    set local role authenticated;
    perform pg_temp.como('00000000-0000-0000-0000-00000000f1f1');
    perform pg_temp.debe_fallar($q$insert into restaurant_orders (branch_id, number, order_type)
      values ('00000000-0000-0000-0000-00000000f1b1', 1, 'counter')$q$, '%permission denied%');
    perform pg_temp.debe_fallar($q$update restaurant_orders set status = 'paid'$q$, '%permission denied%');
    perform pg_temp.debe_fallar($q$delete from restaurant_orders$q$, '%permission denied%');
    perform pg_temp.debe_fallar($q$update restaurant_order_items set status = 'ready'$q$, '%permission denied%');
    perform pg_temp.debe_fallar($q$update restaurant_kitchen_tickets set status = 'ready'$q$, '%permission denied%');

    perform pg_temp.como('00000000-0000-0000-0000-00000000f1f2');
    perform pg_temp.debe_fallar($q$insert into restaurant_orders (branch_id, number, order_type)
      values ('00000000-0000-0000-0000-00000000f1b1', 1, 'counter')$q$, '%permission denied%');
    reset role;
    insert into rst_resultado values ('B3 pedidos sin escribir por tabla', null);
  exception when others then
    insert into rst_resultado values ('B3 pedidos sin escribir por tabla', sqlerrm);
  end;
end $$;

-- B4. Un pedido en …f1b1 (creado sin usuario, como lo haría la RPC). Lo ven el
--     cajero y el cocinero de …f1b1; no el cocinero de …f1b2 ni el admin de la otra
--     empresa, que tampoco ve mesas ni configuración. anon no tiene select en
--     ninguna tabla nueva ni ejecuta las funciones de permisos.
do $$
declare
  v_tabla text;
begin
  begin
    perform set_config('request.jwt.claims', '', true);
    insert into restaurant_orders (id, company_id, branch_id, number, order_type, place_id) values
      ('00000000-0000-0000-0000-00000000f191', '00000000-0000-0000-0000-00000000f1a0', '00000000-0000-0000-0000-00000000f1b1',
       1, 'table', '00000000-0000-0000-0000-00000000f141');
    insert into restaurant_order_items (id, company_id, order_id, branch_id, product_id, name, quantity, unit_price, status) values
      ('00000000-0000-0000-0000-00000000f192', '00000000-0000-0000-0000-00000000f1a0', '00000000-0000-0000-0000-00000000f191',
       '00000000-0000-0000-0000-00000000f1b1', '00000000-0000-0000-0000-00000000f101', 'Plato del día (Chivo)', 1, 350, 'in_kitchen');
    insert into restaurant_kitchen_tickets (id, company_id, item_id, order_id, branch_id, station_id, parts) values
      ('00000000-0000-0000-0000-00000000f193', '00000000-0000-0000-0000-00000000f1a0', '00000000-0000-0000-0000-00000000f192',
       '00000000-0000-0000-0000-00000000f191', '00000000-0000-0000-0000-00000000f1b1', '00000000-0000-0000-0000-00000000f152', '{Chivo}');
    perform pg_temp.igual((select business_date from restaurant_orders where id = '00000000-0000-0000-0000-00000000f191'),
                          (now() at time zone 'America/Santo_Domingo')::date, 'día de negocio');
    perform pg_temp.debe_fallar($q$insert into restaurant_orders (company_id, branch_id, number, order_type, place_id) values
      ('00000000-0000-0000-0000-00000000f1a0', '00000000-0000-0000-0000-00000000f1b1', 2, 'table', '00000000-0000-0000-0000-00000000f141')$q$,
      '%restaurant_orders_open_place_uq%');
    perform pg_temp.debe_fallar($q$insert into restaurant_orders (company_id, branch_id, number, order_type) values
      ('00000000-0000-0000-0000-00000000f1a0', '00000000-0000-0000-0000-00000000f1b1', 1, 'counter')$q$,
      '%restaurant_orders_branch_day_number_uq%');

    set local role authenticated;
    perform pg_temp.como('00000000-0000-0000-0000-00000000f1f2');
    perform pg_temp.igual((select count(*)::int from restaurant_orders where id = '00000000-0000-0000-0000-00000000f191'), 1, 'el cajero ve el pedido');
    perform pg_temp.igual((select count(*)::int from restaurant_order_items where order_id = '00000000-0000-0000-0000-00000000f191'), 1, 'el cajero ve el plato');

    perform pg_temp.como('00000000-0000-0000-0000-00000000f1f3');
    perform pg_temp.igual((select count(*)::int from restaurant_orders where id = '00000000-0000-0000-0000-00000000f191'), 1, 'el cocinero ve el pedido');
    perform pg_temp.igual((select count(*)::int from restaurant_kitchen_tickets where order_id = '00000000-0000-0000-0000-00000000f191'), 1, 'el cocinero ve el ticket');

    perform pg_temp.como('00000000-0000-0000-0000-00000000f1f5');
    perform pg_temp.igual((select count(*)::int from restaurant_orders where branch_id = '00000000-0000-0000-0000-00000000f1b1'), 0, 'cocinero de otra sucursal');
    perform pg_temp.igual((select count(*)::int from restaurant_kitchen_tickets where branch_id = '00000000-0000-0000-0000-00000000f1b1'), 0, 'tickets de otra sucursal');

    perform pg_temp.como('00000000-0000-0000-0000-00000000f2f1');
    perform pg_temp.igual((select count(*)::int from restaurant_places where branch_id = '00000000-0000-0000-0000-00000000f1b1'), 0, 'mesas de otra empresa');
    perform pg_temp.igual((select count(*)::int from restaurant_orders where branch_id = '00000000-0000-0000-0000-00000000f1b1'), 0, 'pedidos de otra empresa');
    perform pg_temp.igual((select count(*)::int from restaurant_order_items where branch_id = '00000000-0000-0000-0000-00000000f1b1'), 0, 'platos de otra empresa');
    perform pg_temp.igual((select count(*)::int from restaurant_kitchen_tickets where branch_id = '00000000-0000-0000-0000-00000000f1b1'), 0, 'tickets de otra empresa');
    perform pg_temp.igual((select count(*)::int from restaurant_settings where branch_id = '00000000-0000-0000-0000-00000000f1b1'), 0, 'configuración de otra empresa');
    perform pg_temp.igual((select count(*)::int from product_option_groups where product_id = '00000000-0000-0000-0000-00000000f101'), 0, 'opciones de otra empresa');
    reset role;

    foreach v_tabla in array array['restaurant_settings', 'restaurant_zones', 'restaurant_places', 'restaurant_stations',
                                   'restaurant_station_categories', 'restaurant_staff', 'restaurant_menu_items',
                                   'product_option_groups', 'product_options', 'restaurant_orders',
                                   'restaurant_order_items', 'restaurant_kitchen_tickets']
    loop
      perform pg_temp.igual(has_table_privilege('anon', 'public.' || v_tabla, 'select'), false, 'anon y ' || v_tabla);
      perform pg_temp.igual(has_table_privilege('authenticated', 'public.' || v_tabla, 'select'), true, 'authenticated ve ' || v_tabla);
    end loop;
    perform pg_temp.igual(has_function_privilege('anon', 'public.restaurante_tiene_permiso(uuid,text,text)', 'execute'), false, 'anon y restaurante_tiene_permiso');
    perform pg_temp.igual(has_function_privilege('anon', 'public.restaurante_puede_configurar(uuid,uuid)', 'execute'), false, 'anon y restaurante_puede_configurar');
    perform pg_temp.igual(has_function_privilege('anon', 'public.restaurante_ve_pedidos(uuid,uuid)', 'execute'), false, 'anon y restaurante_ve_pedidos');
    perform pg_temp.igual(has_function_privilege('anon', 'public.restaurante_puede_editar_producto(uuid)', 'execute'), false, 'anon y restaurante_puede_editar_producto');
    perform pg_temp.igual(has_function_privilege('authenticated', 'public.restaurante_tiene_permiso(uuid,text,text)', 'execute'), true, 'las políticas usan restaurante_tiene_permiso');
    perform pg_temp.igual(has_function_privilege('authenticated', 'public.restaurante_settings_updated_at()', 'execute'), false, 'el trigger no se llama por la API');
    insert into rst_resultado values ('B4 otra empresa y anon', null);
  exception when others then
    insert into rst_resultado values ('B4 otra empresa y anon', sqlerrm);
  end;
end $$;

-- B5. Dos categorías a la misma estación sí; la misma categoría a dos estaciones de
--     la misma sucursal no. Una categoría de otra sucursal tampoco.
do $$
begin
  begin
    set local role authenticated;
    perform pg_temp.como('00000000-0000-0000-0000-00000000f1f1');
    insert into restaurant_station_categories (branch_id, station_id, category_id) values
      ('00000000-0000-0000-0000-00000000f1b1', '00000000-0000-0000-0000-00000000f151', '00000000-0000-0000-0000-00000000f1c1'),
      ('00000000-0000-0000-0000-00000000f1b1', '00000000-0000-0000-0000-00000000f151', '00000000-0000-0000-0000-00000000f1c2');
    perform pg_temp.igual((select count(*)::int from restaurant_station_categories
                            where station_id = '00000000-0000-0000-0000-00000000f151'), 2, 'dos categorías en Cocina');
    perform pg_temp.debe_fallar($q$insert into restaurant_station_categories (branch_id, station_id, category_id) values
      ('00000000-0000-0000-0000-00000000f1b1', '00000000-0000-0000-0000-00000000f152', '00000000-0000-0000-0000-00000000f1c1')$q$,
      '%restaurant_station_categories_branch_category_uq%');
    perform pg_temp.debe_fallar($q$insert into restaurant_station_categories (branch_id, station_id, category_id) values
      ('00000000-0000-0000-0000-00000000f1b1', '00000000-0000-0000-0000-00000000f152', '00000000-0000-0000-0000-00000000f1c3')$q$,
      '%row-level security%');
    reset role;
    insert into rst_resultado values ('B5 categorías por estación', null);
  exception when others then
    insert into rst_resultado values ('B5 categorías por estación', sqlerrm);
  end;
end $$;

-- =============================================================================
-- P*. Pedidos, cocina y anulaciones por RPC (migración 20261201130000).
-- =============================================================================

-- Datos de los P*, como dueño de las tablas. El pedido de B4 se quita: los P*
-- arman los suyos (y la Mesa 1 queda libre).
--   Plato del día (f101, categoría Platos → Cocina): Arroz (pos 1, 1..1: Moro,
--   Blanco agotado hoy), Granos (pos 2, 0..1: Habichuela), Carne (pos 3, 1..1:
--   Chivo +50 en Parrilla, Pollo). Refresco (f102, fuera del menú): Tamaño (Grande).
--   …f1f6: usuario de …f1b1 con un rol que solo tiene pos.
select set_config('request.jwt.claims', '', true);
delete from restaurant_orders where id = '00000000-0000-0000-0000-00000000f191';
update product_option_groups set position = 3 where id = '00000000-0000-0000-0000-00000000f171';
insert into product_option_groups (id, company_id, product_id, name, min_select, max_select, position) values
  ('00000000-0000-0000-0000-00000000f172', '00000000-0000-0000-0000-00000000f1a0', '00000000-0000-0000-0000-00000000f101', 'Arroz', 1, 1, 1),
  ('00000000-0000-0000-0000-00000000f173', '00000000-0000-0000-0000-00000000f1a0', '00000000-0000-0000-0000-00000000f101', 'Granos', 0, 1, 2),
  ('00000000-0000-0000-0000-00000000f174', '00000000-0000-0000-0000-00000000f1a0', '00000000-0000-0000-0000-00000000f102', 'Tamaño', 0, 1, 0);
insert into product_options (id, company_id, group_id, name, price_delta, sold_out_on, position) values
  ('00000000-0000-0000-0000-00000000f183', '00000000-0000-0000-0000-00000000f1a0', '00000000-0000-0000-0000-00000000f172', 'Moro', 0, null, 1),
  ('00000000-0000-0000-0000-00000000f184', '00000000-0000-0000-0000-00000000f1a0', '00000000-0000-0000-0000-00000000f172', 'Blanco', 0,
   (now() at time zone 'America/Santo_Domingo')::date, 2),
  ('00000000-0000-0000-0000-00000000f185', '00000000-0000-0000-0000-00000000f1a0', '00000000-0000-0000-0000-00000000f173', 'Habichuela', 0, null, 1),
  ('00000000-0000-0000-0000-00000000f186', '00000000-0000-0000-0000-00000000f1a0', '00000000-0000-0000-0000-00000000f174', 'Grande', 10, null, 1);
insert into restaurant_places (id, company_id, branch_id, zone_id, name) values
  ('00000000-0000-0000-0000-00000000f142', '00000000-0000-0000-0000-00000000f1a0', '00000000-0000-0000-0000-00000000f1b1',
   '00000000-0000-0000-0000-00000000f131', 'Mesa 2');
insert into restaurant_staff (id, company_id, branch_id, name) values
  ('00000000-0000-0000-0000-00000000f162', '00000000-0000-0000-0000-00000000f1a0', '00000000-0000-0000-0000-00000000f1b2', 'Pedro Segunda');

insert into auth.users (id, instance_id, aud, role, email, raw_user_meta_data, raw_app_meta_data, created_at, updated_at) values
  ('00000000-0000-0000-0000-00000000f1f6', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
   'restaurante-pos@prueba.invalid', '{"name":"Paco Pos"}', '{}', now(), now());
update profiles set company_id = '00000000-0000-0000-0000-00000000f1a0', role = 'cashier'
 where id = '00000000-0000-0000-0000-00000000f1f6';
insert into roles (id, company_id, name, is_system, permissions) values
  ('00000000-0000-0000-0000-00000000f1d3', '00000000-0000-0000-0000-00000000f1a0', 'Solo POS de prueba', false,
   '{"pos":["view","create"]}');
insert into profile_branches (profile_id, branch_id, company_id, role_id) values
  ('00000000-0000-0000-0000-00000000f1f6', '00000000-0000-0000-0000-00000000f1b1', '00000000-0000-0000-0000-00000000f1a0', '00000000-0000-0000-0000-00000000f1d3');

-- Ids que nacen en un caso y usan los siguientes.
create temp table rst_ids (k text primary key, id uuid not null);
grant all on rst_ids to authenticated;
create function pg_temp.id(p_k text) returns uuid language sql as $$
  select id from rst_ids where k = p_k
$$;

-- P1. Dos pedidos de hoy salen 1 y 2; un pedido de ayer con el 7 no cambia la
--     cuenta de hoy (el siguiente es 3). El día es el de RD.
do $$
declare
  v1 restaurant_orders;
  v2 restaurant_orders;
  v3 restaurant_orders;
begin
  begin
    set local role authenticated;
    perform pg_temp.como('00000000-0000-0000-0000-00000000f1f2');
    v1 := restaurante_abrir_pedido('00000000-0000-0000-0000-00000000f1b1', 'counter', null, 'Ana', null, null);
    v2 := restaurante_abrir_pedido('00000000-0000-0000-0000-00000000f1b1', 'takeout', null, '  ', null, null);
    perform pg_temp.igual(v1.number, 1, 'primer pedido');
    perform pg_temp.igual(v2.number, 2, 'segundo pedido');
    perform pg_temp.igual(v1.business_date, (now() at time zone 'America/Santo_Domingo')::date, 'día de negocio');
    perform pg_temp.igual(v1.company_id, '00000000-0000-0000-0000-00000000f1a0'::uuid, 'empresa del pedido');
    perform pg_temp.igual(v1.status, 'open', 'pedido abierto');
    perform pg_temp.igual(v1.customer_name, 'Ana', 'cliente');
    perform pg_temp.igual(v2.customer_name, null::text, 'cliente en blanco');
    reset role;

    perform set_config('request.jwt.claims', '', true);
    insert into restaurant_orders (company_id, branch_id, number, business_date, order_type, status) values
      ('00000000-0000-0000-0000-00000000f1a0', '00000000-0000-0000-0000-00000000f1b1', 7,
       (now() at time zone 'America/Santo_Domingo')::date - 1, 'counter', 'paid');

    set local role authenticated;
    perform pg_temp.como('00000000-0000-0000-0000-00000000f1f2');
    v3 := restaurante_abrir_pedido('00000000-0000-0000-0000-00000000f1b1', 'counter', null, null, null, null);
    perform pg_temp.igual(v3.number, 3, 'sigue la cuenta de hoy');
    perform pg_temp.igual(v3.business_date, (now() at time zone 'America/Santo_Domingo')::date, 'día de negocio del tercero');
    perform pg_temp.igual(v3.opened_by, '00000000-0000-0000-0000-00000000f1f2'::uuid, 'quién lo abrió');
    insert into rst_ids values ('o1', v1.id), ('o2', v2.id), ('o3', v3.id);
    reset role;
    insert into rst_resultado values ('P1 número del día', null);
  exception when others then
    insert into rst_resultado values ('P1 número del día', sqlerrm);
  end;
end $$;

-- P2. Plato del día con Moro + Habichuela + Chivo: 300 + 50 = 350 y el nombre en el
--     orden de los grupos (aunque lleguen en otro orden y con un id repetido).
do $$
declare
  v_it restaurant_order_items;
begin
  begin
    set local role authenticated;
    perform pg_temp.como('00000000-0000-0000-0000-00000000f1f2');
    v_it := restaurante_agregar_plato(pg_temp.id('o1'), '00000000-0000-0000-0000-00000000f101', 1,
      array['00000000-0000-0000-0000-00000000f181', '00000000-0000-0000-0000-00000000f183',
            '00000000-0000-0000-0000-00000000f185', '00000000-0000-0000-0000-00000000f183']::uuid[],
      ' sin cebolla ', false);
    perform pg_temp.igual(v_it.unit_price, 350::numeric, 'precio');
    perform pg_temp.igual(v_it.name, 'Plato del día (Moro, Habichuela, Chivo)', 'nombre');
    perform pg_temp.igual(jsonb_array_length(v_it.options), 3, 'tres opciones (el id repetido cuenta una vez)');
    perform pg_temp.igual(v_it.options -> 0 ->> 'groupName', 'Arroz', 'grupo de la primera');
    perform pg_temp.igual(v_it.options -> 2 ->> 'optionId', '00000000-0000-0000-0000-00000000f181', 'id del Chivo');
    perform pg_temp.igual(v_it.options -> 2 ->> 'stationId', '00000000-0000-0000-0000-00000000f152', 'estación del Chivo');
    perform pg_temp.igual((v_it.options -> 2 ->> 'priceDelta')::numeric, 50::numeric, 'lo que suma el Chivo');
    perform pg_temp.igual(v_it.note, 'sin cebolla', 'nota');
    perform pg_temp.igual(v_it.status, 'pending', 'por enviar');
    perform pg_temp.igual(v_it.branch_id, '00000000-0000-0000-0000-00000000f1b1'::uuid, 'sucursal del plato');
    insert into rst_ids values ('a', v_it.id);
    reset role;
    insert into rst_resultado values ('P2 plato armado', null);
  exception when others then
    insert into rst_resultado values ('P2 plato armado', sqlerrm);
  end;
end $$;

-- P3. Elección inválida: sin arroz, opción agotada hoy, opción de otro plato, más
--     del máximo, plato fuera del menú y cantidad cero.
do $$
declare
  v_sql text := 'select restaurante_agregar_plato(%L, %L, %s, %L::uuid[], null, false)';
begin
  begin
    set local role authenticated;
    perform pg_temp.como('00000000-0000-0000-0000-00000000f1f2');
    perform pg_temp.debe_fallar(format(v_sql, pg_temp.id('o1'), '00000000-0000-0000-0000-00000000f101', 1,
      array['00000000-0000-0000-0000-00000000f185', '00000000-0000-0000-0000-00000000f181']), 'Elige Arroz.');
    perform pg_temp.debe_fallar(format(v_sql, pg_temp.id('o1'), '00000000-0000-0000-0000-00000000f101', 1,
      array['00000000-0000-0000-0000-00000000f184', '00000000-0000-0000-0000-00000000f181']), '%no hay hoy%');
    perform pg_temp.debe_fallar(format(v_sql, pg_temp.id('o1'), '00000000-0000-0000-0000-00000000f101', 1,
      array['00000000-0000-0000-0000-00000000f184', '00000000-0000-0000-0000-00000000f181']), '«Blanco» no hay hoy.');
    perform pg_temp.debe_fallar(format(v_sql, pg_temp.id('o1'), '00000000-0000-0000-0000-00000000f101', 1,
      array['00000000-0000-0000-0000-00000000f183', '00000000-0000-0000-0000-00000000f181', '00000000-0000-0000-0000-00000000f186']),
      'Esa opción no es de este plato.');
    perform pg_temp.debe_fallar(format(v_sql, pg_temp.id('o1'), '00000000-0000-0000-0000-00000000f101', 1,
      array['00000000-0000-0000-0000-00000000f183', '00000000-0000-0000-0000-00000000f181', '00000000-0000-0000-0000-00000000f182']),
      'En Carne van como máximo 1.');
    perform pg_temp.debe_fallar(format(v_sql, pg_temp.id('o1'), '00000000-0000-0000-0000-00000000f102', 1, '{}'::uuid[]),
      '«Refresco» no hay hoy.');
    perform pg_temp.debe_fallar(format(v_sql, pg_temp.id('o1'), '00000000-0000-0000-0000-00000000f101', 0,
      array['00000000-0000-0000-0000-00000000f183', '00000000-0000-0000-0000-00000000f181']), 'La cantidad debe ser mayor que cero.');
    perform pg_temp.igual((select count(*)::int from restaurant_order_items where order_id = pg_temp.id('o1')), 1, 'no se agregó nada');
    reset role;
    insert into rst_resultado values ('P3 elección inválida', null);
  exception when others then
    insert into rst_resultado values ('P3 elección inválida', sqlerrm);
  end;
end $$;

-- P4. Enviar a cocina: el plato con Chivo (Parrilla) y la categoría en Cocina crea
--     dos tickets; el retenido no sale hasta pedirlo. En «cobrar al pedir», sin
--     cobrar no se envía.
do $$
declare
  v_b restaurant_order_items;
  v_u restaurant_orders;
begin
  begin
    set local role authenticated;
    perform pg_temp.como('00000000-0000-0000-0000-00000000f1f2');
    v_b := restaurante_agregar_plato(pg_temp.id('o1'), '00000000-0000-0000-0000-00000000f101', 2,
      array['00000000-0000-0000-0000-00000000f183', '00000000-0000-0000-0000-00000000f182']::uuid[], null, true);
    perform pg_temp.igual(v_b.name, 'Plato del día (Moro, Pollo)', 'nombre del retenido');
    perform pg_temp.igual(v_b.unit_price, 300::numeric, 'precio del retenido');
    insert into rst_ids values ('b', v_b.id);

    perform pg_temp.igual(restaurante_enviar_a_cocina(pg_temp.id('o1')), 1, 'envió uno');
    perform pg_temp.igual((select status from restaurant_order_items where id = pg_temp.id('a')), 'in_kitchen', 'el plato en cocina');
    perform pg_temp.igual((select sent_at is not null from restaurant_order_items where id = pg_temp.id('a')), true, 'hora de envío');
    perform pg_temp.igual((select status from restaurant_order_items where id = v_b.id), 'pending', 'el retenido espera');
    perform pg_temp.igual((select count(*)::int from restaurant_kitchen_tickets where item_id = pg_temp.id('a')), 2, 'dos tickets');
    perform pg_temp.igual((select parts from restaurant_kitchen_tickets where item_id = pg_temp.id('a')
                             and station_id = '00000000-0000-0000-0000-00000000f152'), '{Chivo}'::text[], 'Parrilla');
    perform pg_temp.igual((select parts from restaurant_kitchen_tickets where item_id = pg_temp.id('a')
                             and station_id = '00000000-0000-0000-0000-00000000f151'),
                          array['Plato del día', 'Moro', 'Habichuela'], 'Cocina');
    perform pg_temp.igual((select count(*)::int from restaurant_kitchen_tickets where item_id = v_b.id), 0, 'el retenido sin tickets');

    perform pg_temp.igual(restaurante_enviar_a_cocina(pg_temp.id('o1'), true), 1, 'envió el retenido');
    perform pg_temp.igual((select status from restaurant_order_items where id = v_b.id), 'in_kitchen', 'el retenido en cocina');
    perform pg_temp.igual((select parts from restaurant_kitchen_tickets where item_id = v_b.id
                             and station_id = '00000000-0000-0000-0000-00000000f151'),
                          array['Plato del día', 'Moro', 'Pollo'], 'el retenido en Cocina');
    perform pg_temp.igual((select count(*)::int from restaurant_kitchen_tickets where item_id = v_b.id), 1, 'un ticket del retenido');
    perform pg_temp.igual(restaurante_enviar_a_cocina(pg_temp.id('o1')), 0, 'nada más que enviar');

    perform pg_temp.como('00000000-0000-0000-0000-00000000f1f3');
    perform pg_temp.debe_fallar(format('select restaurante_enviar_a_cocina(%L)', pg_temp.id('o1')), 'Tu rol no permite cambiar pedidos.');

    perform pg_temp.como('00000000-0000-0000-0000-00000000f1f1');
    v_u := restaurante_abrir_pedido('00000000-0000-0000-0000-00000000f1b2', 'counter', null, null, null, null);
    perform pg_temp.igual(v_u.number, 1, 'la otra sucursal cuenta aparte');
    perform pg_temp.debe_fallar(format('select restaurante_enviar_a_cocina(%L)', v_u.id), 'Cobra el pedido para enviarlo a cocina.');
    reset role;
    insert into rst_resultado values ('P4 enviar a cocina', null);
  exception when others then
    insert into rst_resultado values ('P4 enviar a cocina', sqlerrm);
  end;
end $$;

-- P5. Cocina: un ticket listo deja el plato en cocina; los dos, listo; deshacer
--     uno lo devuelve. Solo se entrega lo listo, y lo entregado no se deshace.
do $$
declare
  v_tp uuid;
  v_tc uuid;
begin
  begin
    set local role authenticated;
    perform pg_temp.como('00000000-0000-0000-0000-00000000f1f3');
    select id into v_tp from restaurant_kitchen_tickets
     where item_id = pg_temp.id('a') and station_id = '00000000-0000-0000-0000-00000000f152';
    select id into v_tc from restaurant_kitchen_tickets
     where item_id = pg_temp.id('a') and station_id = '00000000-0000-0000-0000-00000000f151';
    insert into rst_ids values ('tp', v_tp), ('tc', v_tc);

    perform restaurante_marcar_listo(v_tp);
    perform pg_temp.igual((select status from restaurant_kitchen_tickets where id = v_tp), 'ready', 'ticket de Parrilla listo');
    perform pg_temp.igual((select status from restaurant_order_items where id = pg_temp.id('a')), 'in_kitchen', 'falta Cocina');
    perform restaurante_marcar_listo(v_tc);
    perform pg_temp.igual((select status from restaurant_order_items where id = pg_temp.id('a')), 'ready', 'los dos listos');
    perform pg_temp.igual((select ready_at is not null from restaurant_order_items where id = pg_temp.id('a')), true, 'hora de listo');
    perform restaurante_marcar_listo(v_tc);
    perform pg_temp.igual((select status from restaurant_order_items where id = pg_temp.id('a')), 'ready', 'marcar dos veces no cambia nada');
    perform restaurante_deshacer_listo(v_tp);
    perform pg_temp.igual((select status from restaurant_kitchen_tickets where id = v_tp), 'in_kitchen', 'ticket deshecho');
    perform pg_temp.igual((select status from restaurant_order_items where id = pg_temp.id('a')), 'in_kitchen', 'vuelve a cocina');
    perform pg_temp.igual((select ready_at from restaurant_order_items where id = pg_temp.id('a')), null::timestamptz, 'sin hora de listo');
    perform restaurante_marcar_listo(v_tp);
    perform pg_temp.igual((select status from restaurant_order_items where id = pg_temp.id('a')), 'ready', 'listo otra vez');

    perform pg_temp.como('00000000-0000-0000-0000-00000000f1f2');
    perform pg_temp.debe_fallar(format('select restaurante_marcar_listo(%L)', v_tc), 'Tu rol no permite usar la pantalla de cocina.');
    perform pg_temp.debe_fallar(format('select restaurante_entregar(%L::uuid[])', array[pg_temp.id('b')]),
                                '«Plato del día (Moro, Pollo)» todavía no está listo.');
    perform restaurante_entregar(array[pg_temp.id('a')]);
    perform pg_temp.igual((select status from restaurant_order_items where id = pg_temp.id('a')), 'delivered', 'entregado');
    perform pg_temp.igual((select delivered_at is not null from restaurant_order_items where id = pg_temp.id('a')), true, 'hora de entrega');

    perform pg_temp.como('00000000-0000-0000-0000-00000000f1f3');
    perform pg_temp.debe_fallar(format('select restaurante_deshacer_listo(%L)', v_tc), 'Este plato ya se entregó.');
    perform pg_temp.debe_fallar(format('select restaurante_entregar(%L::uuid[])', array[pg_temp.id('a')]), 'Tu rol no permite cambiar pedidos.');
    reset role;
    insert into rst_resultado values ('P5 listo y deshacer', null);
  exception when others then
    insert into rst_resultado values ('P5 listo y deshacer', sqlerrm);
  end;
end $$;

-- P6. Anular: lo enviado exige restaurant-void y motivo; queda anulado y sin
--     tickets. Lo no enviado se borra. Con el pedido cobrado, no.
do $$
declare
  v_c restaurant_order_items;
begin
  begin
    set local role authenticated;
    perform pg_temp.como('00000000-0000-0000-0000-00000000f1f2');
    perform pg_temp.debe_fallar(format('select restaurante_anular_plato(%L, %L)', pg_temp.id('b'), 'Se quemó'),
                                'Tu rol no permite anular platos enviados a cocina.');
    perform pg_temp.igual((select status from restaurant_order_items where id = pg_temp.id('b')), 'in_kitchen', 'sigue en cocina');

    v_c := restaurante_agregar_plato(pg_temp.id('o1'), '00000000-0000-0000-0000-00000000f101', 1,
      array['00000000-0000-0000-0000-00000000f183', '00000000-0000-0000-0000-00000000f182']::uuid[], null, false);
    perform restaurante_anular_plato(v_c.id, null);
    perform pg_temp.igual((select count(*)::int from restaurant_order_items where id = v_c.id), 0, 'el no enviado se borra');

    perform pg_temp.como('00000000-0000-0000-0000-00000000f1f1');
    perform pg_temp.debe_fallar(format('select restaurante_anular_plato(%L, %L)', pg_temp.id('b'), '   '),
                                'Escribe el motivo de la anulación.');
    perform restaurante_anular_plato(pg_temp.id('b'), ' Se quemó ');
    perform pg_temp.igual((select status from restaurant_order_items where id = pg_temp.id('b')), 'void', 'anulado');
    perform pg_temp.igual((select cancel_reason from restaurant_order_items where id = pg_temp.id('b')), 'Se quemó', 'motivo');
    perform pg_temp.igual((select cancelled_by from restaurant_order_items where id = pg_temp.id('b')),
                          '00000000-0000-0000-0000-00000000f1f1'::uuid, 'quién anuló');
    perform pg_temp.igual((select cancelled_at is not null from restaurant_order_items where id = pg_temp.id('b')), true, 'cuándo');
    perform pg_temp.igual((select count(*)::int from restaurant_kitchen_tickets where item_id = pg_temp.id('b')), 0, 'sin tickets');
    perform pg_temp.debe_fallar(format('select restaurante_anular_plato(%L, %L)', pg_temp.id('b'), 'Otra vez'),
                                'Este plato ya está anulado.');

    perform pg_temp.como('00000000-0000-0000-0000-00000000f1f2');
    v_c := restaurante_agregar_plato(pg_temp.id('o3'), '00000000-0000-0000-0000-00000000f101', 1,
      array['00000000-0000-0000-0000-00000000f183', '00000000-0000-0000-0000-00000000f182']::uuid[], null, false);
    reset role;
    perform set_config('request.jwt.claims', '', true);
    update restaurant_orders set status = 'paid', paid_at = now() where id = pg_temp.id('o3');
    set local role authenticated;
    perform pg_temp.como('00000000-0000-0000-0000-00000000f1f1');
    perform pg_temp.debe_fallar(format('select restaurante_anular_plato(%L, %L)', v_c.id, 'No lo quiso'),
                                'El pedido ya está cobrado. Anula la venta en Movimientos y vuelve a abrirlo.');
    perform pg_temp.debe_fallar(format('select restaurante_agregar_plato(%L, %L, 1, %L::uuid[], null, false)', pg_temp.id('o3'),
      '00000000-0000-0000-0000-00000000f101', array['00000000-0000-0000-0000-00000000f183', '00000000-0000-0000-0000-00000000f182']),
      'Este pedido ya está cerrado.');
    reset role;
    insert into rst_resultado values ('P6 anular plato', null);
  exception when others then
    insert into rst_resultado values ('P6 anular plato', sqlerrm);
  end;
end $$;

-- P7. Una mesa, una cuenta abierta: ni al abrir ni al mover. Mover, cambiar de
--     camarero y cancelar (con platos enviados exige restaurant-void y motivo).
do $$
declare
  v_m  restaurant_orders;
  v_m2 restaurant_orders;
begin
  begin
    set local role authenticated;
    perform pg_temp.como('00000000-0000-0000-0000-00000000f1f2');
    v_m := restaurante_abrir_pedido('00000000-0000-0000-0000-00000000f1b1', 'table', '00000000-0000-0000-0000-00000000f141',
                                    null, null, '00000000-0000-0000-0000-00000000f161');
    perform pg_temp.igual(v_m.place_id, '00000000-0000-0000-0000-00000000f141'::uuid, 'en la Mesa 1');
    perform pg_temp.igual(v_m.staff_id, '00000000-0000-0000-0000-00000000f161'::uuid, 'con su camarero');
    perform pg_temp.debe_fallar($q$select restaurante_abrir_pedido('00000000-0000-0000-0000-00000000f1b1', 'table',
      '00000000-0000-0000-0000-00000000f141', null, null, null)$q$, '%ya tiene una cuenta abierta%');
    perform pg_temp.debe_fallar($q$select restaurante_abrir_pedido('00000000-0000-0000-0000-00000000f1b1', 'table',
      '00000000-0000-0000-0000-00000000f141', null, null, null)$q$, 'La mesa Mesa 1 ya tiene una cuenta abierta.');
    perform pg_temp.debe_fallar($q$select restaurante_abrir_pedido('00000000-0000-0000-0000-00000000f1b1', 'table',
      null, null, null, null)$q$, 'Elige la mesa.');
    perform pg_temp.debe_fallar($q$select restaurante_abrir_pedido('00000000-0000-0000-0000-00000000f1b1', 'counter',
      null, null, null, '00000000-0000-0000-0000-00000000f162')$q$, 'Ese camarero no es de esta sucursal.');
    perform pg_temp.debe_fallar(format('select restaurante_mover_pedido(%L, %L)', pg_temp.id('o2'), '00000000-0000-0000-0000-00000000f141'),
                                'La mesa Mesa 1 ya tiene una cuenta abierta.');

    perform restaurante_mover_pedido(v_m.id, '00000000-0000-0000-0000-00000000f142');
    perform pg_temp.igual((select place_id from restaurant_orders where id = v_m.id), '00000000-0000-0000-0000-00000000f142'::uuid, 'movido a la Mesa 2');
    perform pg_temp.debe_fallar(format('select restaurante_mover_pedido(%L, null)', v_m.id), 'Elige la mesa.');
    v_m2 := restaurante_abrir_pedido('00000000-0000-0000-0000-00000000f1b1', 'table', '00000000-0000-0000-0000-00000000f141',
                                     null, null, null);
    insert into rst_ids values ('m2', v_m2.id);

    perform pg_temp.debe_fallar(format('select restaurante_cambiar_camarero(%L, %L)', pg_temp.id('o2'), '00000000-0000-0000-0000-00000000f162'),
                                'Ese camarero no es de esta sucursal.');
    perform restaurante_cambiar_camarero(pg_temp.id('o2'), '00000000-0000-0000-0000-00000000f161');
    perform pg_temp.igual((select staff_id from restaurant_orders where id = pg_temp.id('o2')),
                          '00000000-0000-0000-0000-00000000f161'::uuid, 'camarero cambiado');

    -- Sin nada enviado, el cajero cancela sin motivo.
    perform restaurante_cancelar_pedido(pg_temp.id('o2'), null);
    perform pg_temp.igual((select status from restaurant_orders where id = pg_temp.id('o2')), 'cancelled', 'cancelado');
    perform pg_temp.debe_fallar(format('select restaurante_cancelar_pedido(%L, null)', pg_temp.id('o2')), 'Este pedido ya está cerrado.');
    perform pg_temp.debe_fallar(format('select restaurante_agregar_plato(%L, %L, 1, %L::uuid[], null, false)', pg_temp.id('o2'),
      '00000000-0000-0000-0000-00000000f101', array['00000000-0000-0000-0000-00000000f183', '00000000-0000-0000-0000-00000000f182']),
      'Este pedido ya está cerrado.');

    -- Con platos enviados: el cajero no; el admin, con motivo.
    perform restaurante_agregar_plato(v_m.id, '00000000-0000-0000-0000-00000000f101', 1,
      array['00000000-0000-0000-0000-00000000f183', '00000000-0000-0000-0000-00000000f182']::uuid[], null, false);
    perform restaurante_agregar_plato(v_m.id, '00000000-0000-0000-0000-00000000f101', 1,
      array['00000000-0000-0000-0000-00000000f183', '00000000-0000-0000-0000-00000000f182']::uuid[], null, true);
    perform pg_temp.igual(restaurante_enviar_a_cocina(v_m.id), 1, 'enviado en la Mesa 2');
    perform pg_temp.debe_fallar(format('select restaurante_cancelar_pedido(%L, %L)', v_m.id, 'Se fue'),
                                'Tu rol no permite anular platos enviados a cocina.');
    perform pg_temp.como('00000000-0000-0000-0000-00000000f1f1');
    perform pg_temp.debe_fallar(format('select restaurante_cancelar_pedido(%L, %L)', v_m.id, ''), 'Escribe el motivo de la anulación.');
    perform pg_temp.debe_fallar($q$select restaurante_abrir_pedido('00000000-0000-0000-0000-00000000f1b2', 'counter',
      '00000000-0000-0000-0000-00000000f141', null, null, null)$q$, 'Esa mesa no es de esta sucursal.');
    perform pg_temp.debe_fallar($q$select restaurante_abrir_pedido('00000000-0000-0000-0000-00000000f1b2', 'table',
      null, null, null, null)$q$, 'Ese tipo de pedido no está activo en esta sucursal.');
    perform restaurante_cancelar_pedido(v_m.id, 'El cliente se fue');
    perform pg_temp.igual((select status from restaurant_orders where id = v_m.id), 'cancelled', 'mesa cancelada');
    perform pg_temp.igual((select cancel_reason from restaurant_orders where id = v_m.id), 'El cliente se fue', 'motivo del pedido');
    perform pg_temp.igual((select count(*)::int from restaurant_order_items where order_id = v_m.id), 1, 'el retenido se borró');
    perform pg_temp.igual((select status from restaurant_order_items where order_id = v_m.id), 'void', 'el enviado quedó anulado');
    perform pg_temp.igual((select count(*)::int from restaurant_kitchen_tickets where order_id = v_m.id), 0, 'sin tickets');
    reset role;
    insert into rst_resultado values ('P7 una cuenta por mesa', null);
  exception when others then
    insert into rst_resultado values ('P7 una cuenta por mesa', sqlerrm);
  end;
end $$;

-- P8. La cocina de otra sucursal no toca tickets ni agotados de …f1b1. La cocina
--     de …f1b1 marca agotado el plato (o una opción) y Pedidos ya no lo ofrece.
do $$
begin
  begin
    set local role authenticated;
    perform pg_temp.como('00000000-0000-0000-0000-00000000f1f5');
    perform pg_temp.debe_fallar(format('select restaurante_marcar_listo(%L)', pg_temp.id('tc')), 'Ticket no encontrado.');
    perform pg_temp.debe_fallar(format('select restaurante_deshacer_listo(%L)', pg_temp.id('tc')), 'Ticket no encontrado.');
    perform pg_temp.debe_fallar($q$select restaurante_agotado('00000000-0000-0000-0000-00000000f1b1',
      '00000000-0000-0000-0000-00000000f101', null, true)$q$, 'Sucursal no encontrada.');

    perform pg_temp.como('00000000-0000-0000-0000-00000000f1f3');
    perform restaurante_agotado('00000000-0000-0000-0000-00000000f1b1', '00000000-0000-0000-0000-00000000f101', null, true);
    perform pg_temp.igual((select sold_out_on from restaurant_menu_items where id = '00000000-0000-0000-0000-00000000f1e1'),
                          (now() at time zone 'America/Santo_Domingo')::date, 'agotado hoy');
    perform pg_temp.como('00000000-0000-0000-0000-00000000f1f2');
    perform pg_temp.debe_fallar(format('select restaurante_agregar_plato(%L, %L, 1, %L::uuid[], null, false)', pg_temp.id('m2'),
      '00000000-0000-0000-0000-00000000f101', array['00000000-0000-0000-0000-00000000f183', '00000000-0000-0000-0000-00000000f182']),
      '«Plato del día» no hay hoy.');

    perform pg_temp.como('00000000-0000-0000-0000-00000000f1f3');
    perform restaurante_agotado('00000000-0000-0000-0000-00000000f1b1', '00000000-0000-0000-0000-00000000f101', null, false);
    perform restaurante_agotado('00000000-0000-0000-0000-00000000f1b1', '00000000-0000-0000-0000-00000000f101',
                                '00000000-0000-0000-0000-00000000f185', true);
    perform pg_temp.debe_fallar($q$select restaurante_agotado('00000000-0000-0000-0000-00000000f1b1',
      '00000000-0000-0000-0000-00000000f101', '00000000-0000-0000-0000-00000000f186', true)$q$, 'Esa opción no es de este plato.');
    perform pg_temp.debe_fallar($q$select restaurante_agotado('00000000-0000-0000-0000-00000000f1b1',
      '00000000-0000-0000-0000-00000000f102', null, true)$q$, 'Ese plato no está en el menú de esta sucursal.');

    perform pg_temp.como('00000000-0000-0000-0000-00000000f1f2');
    perform pg_temp.debe_fallar(format('select restaurante_agregar_plato(%L, %L, 1, %L::uuid[], null, false)', pg_temp.id('m2'),
      '00000000-0000-0000-0000-00000000f101', array['00000000-0000-0000-0000-00000000f183', '00000000-0000-0000-0000-00000000f182',
      '00000000-0000-0000-0000-00000000f185']), '«Habichuela» no hay hoy.');
    perform restaurante_agregar_plato(pg_temp.id('m2'), '00000000-0000-0000-0000-00000000f101', 1,
      array['00000000-0000-0000-0000-00000000f183', '00000000-0000-0000-0000-00000000f182']::uuid[], null, false);
    reset role;
    insert into rst_resultado values ('P8 cocina de otra sucursal y agotados', null);
  exception when others then
    insert into rst_resultado values ('P8 cocina de otra sucursal y agotados', sqlerrm);
  end;
end $$;

-- P9. El administrador de la otra empresa no abre, agrega, envía, marca, entrega,
--     anula, mueve, cambia camarero, cancela ni marca agotado nada de …f1b1.
do $$
declare
  v_item uuid;
begin
  begin
    select id into v_item from restaurant_order_items where order_id = pg_temp.id('m2') limit 1;
    set local role authenticated;
    perform pg_temp.como('00000000-0000-0000-0000-00000000f2f1');
    perform pg_temp.debe_fallar($q$select restaurante_abrir_pedido('00000000-0000-0000-0000-00000000f1b1', 'counter',
      null, null, null, null)$q$, '%no encontrad%');
    perform pg_temp.debe_fallar(format('select restaurante_agregar_plato(%L, %L, 1, %L::uuid[], null, false)', pg_temp.id('m2'),
      '00000000-0000-0000-0000-00000000f101', array['00000000-0000-0000-0000-00000000f183', '00000000-0000-0000-0000-00000000f182']),
      '%no encontrad%');
    perform pg_temp.debe_fallar(format('select restaurante_enviar_a_cocina(%L, true)', pg_temp.id('m2')), '%no encontrad%');
    perform pg_temp.debe_fallar(format('select restaurante_marcar_listo(%L)', pg_temp.id('tc')), '%no encontrad%');
    perform pg_temp.debe_fallar(format('select restaurante_deshacer_listo(%L)', pg_temp.id('tc')), '%no encontrad%');
    perform pg_temp.debe_fallar(format('select restaurante_entregar(%L::uuid[])', array[pg_temp.id('a')]), '%no encontrad%');
    perform pg_temp.debe_fallar(format('select restaurante_anular_plato(%L, %L)', v_item, 'Ajeno'), '%no encontrad%');
    perform pg_temp.debe_fallar(format('select restaurante_mover_pedido(%L, %L)', pg_temp.id('m2'), '00000000-0000-0000-0000-00000000f142'),
                                '%no encontrad%');
    perform pg_temp.debe_fallar(format('select restaurante_cambiar_camarero(%L, null)', pg_temp.id('m2')), '%no encontrad%');
    perform pg_temp.debe_fallar(format('select restaurante_cancelar_pedido(%L, %L)', pg_temp.id('m2'), 'Ajeno'), '%no encontrad%');
    perform pg_temp.debe_fallar($q$select restaurante_agotado('00000000-0000-0000-0000-00000000f1b1',
      '00000000-0000-0000-0000-00000000f101', null, true)$q$, '%no encontrad%');
    reset role;

    perform pg_temp.igual((select status from restaurant_orders where id = pg_temp.id('m2')), 'open', 'la cuenta sigue abierta');
    perform pg_temp.igual((select place_id from restaurant_orders where id = pg_temp.id('m2')),
                          '00000000-0000-0000-0000-00000000f141'::uuid, 'sigue en la Mesa 1');
    perform pg_temp.igual((select count(*)::int from restaurant_order_items where order_id = pg_temp.id('m2')), 1, 'un plato');
    perform pg_temp.igual((select status from restaurant_order_items where id = v_item), 'pending', 'el plato sin tocar');
    perform pg_temp.igual((select status from restaurant_kitchen_tickets where id = pg_temp.id('tc')), 'ready', 'el ticket sin tocar');
    perform pg_temp.igual((select sold_out_on from restaurant_menu_items where id = '00000000-0000-0000-0000-00000000f1e1'),
                          null::date, 'el menú sin tocar');
    insert into rst_resultado values ('P9 admin de otra empresa', null);
  exception when others then
    insert into rst_resultado values ('P9 admin de otra empresa', sqlerrm);
  end;
end $$;

-- P10. Un usuario de …f1b1 con un rol que solo tiene pos no ve pedidos, platos ni
--      tickets, ni puede usar las RPC. Grants: anon no ejecuta nada; las internas,
--      ni authenticated.
do $$
declare
  v_fn text;
begin
  begin
    perform pg_temp.igual((select count(*) > 0 from restaurant_orders where branch_id = '00000000-0000-0000-0000-00000000f1b1'), true, 'hay pedidos');
    perform pg_temp.igual((select count(*) > 0 from restaurant_kitchen_tickets where branch_id = '00000000-0000-0000-0000-00000000f1b1'), true, 'hay tickets');
    set local role authenticated;
    perform pg_temp.como('00000000-0000-0000-0000-00000000f1f6');
    perform pg_temp.igual((select count(*)::int from restaurant_orders), 0, 'pedidos con solo pos');
    perform pg_temp.igual((select count(*)::int from restaurant_order_items), 0, 'platos con solo pos');
    perform pg_temp.igual((select count(*)::int from restaurant_kitchen_tickets), 0, 'tickets con solo pos');
    perform pg_temp.debe_fallar($q$select restaurante_abrir_pedido('00000000-0000-0000-0000-00000000f1b1', 'counter',
      null, null, null, null)$q$, 'Tu rol no permite abrir pedidos.');
    perform pg_temp.debe_fallar(format('select restaurante_marcar_listo(%L)', pg_temp.id('tc')), 'Tu rol no permite usar la pantalla de cocina.');
    perform pg_temp.debe_fallar($q$select restaurante_agotado('00000000-0000-0000-0000-00000000f1b1',
      '00000000-0000-0000-0000-00000000f101', null, true)$q$, 'Tu rol no permite marcar platos agotados.');
    perform pg_temp.debe_fallar(format('select _restaurante_enviar(%L, true)', pg_temp.id('m2')), '%permission denied%');
    reset role;

    foreach v_fn in array array[
      'restaurante_abrir_pedido(uuid,text,uuid,text,text,uuid)',
      'restaurante_agregar_plato(uuid,uuid,numeric,uuid[],text,boolean)',
      'restaurante_enviar_a_cocina(uuid,boolean)',
      'restaurante_marcar_listo(uuid)',
      'restaurante_deshacer_listo(uuid)',
      'restaurante_entregar(uuid[])',
      'restaurante_anular_plato(uuid,text)',
      'restaurante_mover_pedido(uuid,uuid)',
      'restaurante_cambiar_camarero(uuid,uuid)',
      'restaurante_cancelar_pedido(uuid,text)',
      'restaurante_agotado(uuid,uuid,uuid,boolean)']
    loop
      perform pg_temp.igual(has_function_privilege('anon', 'public.' || v_fn, 'execute'), false, 'anon y ' || v_fn);
      perform pg_temp.igual(has_function_privilege('authenticated', 'public.' || v_fn, 'execute'), true, 'authenticated y ' || v_fn);
      perform pg_temp.igual((select prosecdef from pg_proc where oid = ('public.' || v_fn)::regprocedure), true, 'security definer ' || v_fn);
    end loop;
    foreach v_fn in array array['_restaurante_enviar(uuid,boolean)', '_restaurante_alcance(uuid,uuid)'] loop
      perform pg_temp.igual(has_function_privilege('anon', 'public.' || v_fn, 'execute'), false, 'anon y ' || v_fn);
      perform pg_temp.igual(has_function_privilege('authenticated', 'public.' || v_fn, 'execute'), false, 'authenticated y ' || v_fn);
    end loop;
    insert into rst_resultado values ('P10 sin permiso del restaurante', null);
  exception when others then
    insert into rst_resultado values ('P10 sin permiso del restaurante', sqlerrm);
  end;
end $$;

do $$
declare f text;
begin
  select string_agg(caso || ': ' || error, ' | ' order by caso) into f from rst_resultado where error is not null;
  if f is not null then raise exception 'FALLAN: %', f; end if;
  if (select count(*) from rst_resultado) <> 15 then
    raise exception 'corrieron % casos de 15', (select count(*) from rst_resultado);
  end if;
end $$;

select caso, 'ok' as resultado from rst_resultado order by caso;
