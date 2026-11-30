-- Pruebas del Restaurante, entrega 1.
-- NO es una migración: se corre contra producción dentro de una transacción que se
-- revierte, después del SQL de las migraciones (o sola, si ya están aplicadas):
--
--   begin; <20261201120000_restaurante_base.sql> <este archivo> rollback;
--
-- Usa dos empresas de prueba propias (…f1XX y …f2XX) y usuarios de prueba que nacen
-- aquí mismo (auth.users → profiles), no la demo ni usuarios reales:
--   …f1f1 administrador de la empresa …f1a0.
--   …f1f2 cajero de la sucursal …f1b1 con un rol que tiene restaurant ver/crear/editar
--         (sin restaurant-void ni restaurant-config).
--   …f1f3 cocinero de …f1b1 con un rol que tiene restaurant-kitchen ver/editar.
--   …f1f5 cocinero de la sucursal …f1b2 (mismo rol).
--   …f2f1 administrador de la otra empresa …f2a0.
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

do $$
declare f text;
begin
  select string_agg(caso || ': ' || error, ' | ' order by caso) into f from rst_resultado where error is not null;
  if f is not null then raise exception 'FALLAN: %', f; end if;
  if (select count(*) from rst_resultado) <> 5 then
    raise exception 'corrieron % casos de 5', (select count(*) from rst_resultado);
  end if;
end $$;

select caso, 'ok' as resultado from rst_resultado order by caso;
