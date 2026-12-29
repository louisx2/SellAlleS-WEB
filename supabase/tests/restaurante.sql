-- Pruebas del Restaurante, entregas 1 y 2.
-- NO es una migración: se corre contra producción dentro de una transacción que se
-- revierte, después del SQL de las migraciones que falten (o sola, si ya están aplicadas):
--
--   begin; <20261201120000_restaurante_base.sql> <20261201130000_restaurante_pedidos.sql>
--          <20261201140000_restaurante_cobro.sql> <20261202120000_restaurante_propina.sql>
--          <este archivo> rollback;
--
-- B* = tablas, RLS y permisos (Task 2). P* = pedidos, cocina y anulaciones por RPC (Task 3).
-- C* = cobro por el POS con create_sale_with_items (Task 4). Las ventas de los C* son de
-- la empresa de prueba (sin comprobante, en efectivo, sin caja ni e-CF encendidos).
-- D* = el 10 % de ley (entrega 2, migración 20261202120000), con ventas como las de los C*.
-- A* = permisos del administrador al encender el módulo; Q* = QR por mesa (entrega 3,
-- migración 20261207120000; esa migración va también en el begin, antes de este archivo):
-- Q1 a Q5 el QR público (código, menú, envío, límites, estado); Q6 a Q9 atenderlo
-- (aceptar, rechazar, atender, código nuevo). Q10 a Q12 = ajustes de la migración
-- 20261207180000 (va en el begin después de la 20261207120000): Q10 el estado en
-- «cobrar al pedir» (cobrado → en cocina → listo, varias cuentas de la mesa), Q11 una
-- solicitud de más de 12 horas no se acepta pero sí se rechaza, Q12 el formato del código.
-- Q11, Q13 y Q14 = migración 20261207200000 (va en el begin después de la 20261207180000):
-- Q11 el corte de 12 horas al aceptar, Q13 el camarero al aceptar (p_staff_id), Q14 desde
-- cuándo ve el cliente sus solicitudes (la medianoche de hoy o hace 12 horas, lo que sea antes).
-- R* = reporte de cocina (entrega 4A, migración 20261207220000; va en el begin después de la
-- 20261207200000), con datos propios en días fijos de junio de 2026: R1 tiempos por estación
-- (solo tickets listos, platos por cantidad, atrasados con el umbral de la sucursal) y el
-- resumen (un plato de dos estaciones una vez), R2 la hora de RD, R3 más vendidos y opciones
-- (venta anulada y cobrada otra vez), R4 por mesa, R5 filtros (sucursal en cada fila, día
-- sin datos, la RLS del cajero) y R6 permisos (anon, otra empresa).
-- S* = dividir la cuenta, cobrar por partes (entrega 4B, migración 20261208100000; va en el
-- begin después de la 20261207220000), con cuentas de mostrador en «cobrar al final»: S1 por
-- plato en dos partes, S2 protecciones (carrito viejo, venta que no es la parte preparada,
-- lo que preparar no acepta, «cobrar al pedir», otro cajero cobra todo, un plato de la parte
-- anulado, pendiente o en cocina), S3 partes casi iguales (0.33 + 0.33 + 0.34), S4 anular
-- una parte y reabrir, S5 anular un plato y cancelar con una parte cobrada, S6 existencias
-- (de las cuentas abiertas cuenta solo lo que falta por cobrar) y S7 permisos.
-- U* = unir mesas (entrega 4B, migración 20261208110000; va en el begin después de la
-- 20261208100000), con cuentas de las Mesas 1 a 4 de …f1b1 en «cobrar al final»: U1 unir
-- una mesa libre, soltarla y mover la cuenta a una de sus mesas unidas, U2 unir una mesa
-- con cuenta (sus platos, tickets y solicitudes del QR pasan a esta; la otra queda
-- cancelada y apunta a esta), U3 lo que no se puede (partes cobradas, la mesa ya está en
-- la cuenta, otra sucursal, sin mesa, soltar una que no está unida), U4 cobrar la cuenta
-- (la mesa unida queda libre) y reabrirla (sin mesas unidas), U5 el QR de una mesa unida
-- (aceptar y estado) y U6 permisos.
-- W* = devolver un plato cobrado (entrega 4C, migraciones 20261210100000, 20261210110000 y
-- 20261210120000; van en el begin después de la 20261208110000), con cuentas de mostrador
-- de …f1b1 en «cobrar al final» y ventas sin comprobante que el administrador devuelve con
-- «Sin devolución»: W1 el plato entero (anulado con «Devolución: <motivo>», sin tickets,
-- la cuenta sigue cobrada, pagado 0), W2 parte de un plato (baja la cantidad y nace una
-- fila anulada con lo devuelto), W3 un plato cobrado en dos facturas (solo se devuelve lo
-- de la factura escogida; lo pagado y lo que falta siguen cuadrando), W4 el reporte de
-- cocina en neto (25-jun: más vendidos, opciones y mesas) y W5 «Anular plato» sobre un
-- plato cobrado sigue fallando como antes.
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
--   …f1f7 encargado de …f1b1 con un rol que tiene restaurant y restaurant-tip editar
--         (nace antes de los D*).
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
    perform pg_temp.igual((select cancelled_by from restaurant_orders where id = pg_temp.id('o2')),
                          '00000000-0000-0000-0000-00000000f1f2'::uuid, 'quién canceló (cajero)');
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
    perform pg_temp.igual((select cancelled_by from restaurant_orders where id = v_m.id),
                          '00000000-0000-0000-0000-00000000f1f1'::uuid, 'quién canceló (admin)');
    perform pg_temp.igual((select cancelled_by from restaurant_order_items where order_id = v_m.id),
                          '00000000-0000-0000-0000-00000000f1f1'::uuid, 'quién anuló el plato');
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
      'restaurante_abrir_pedido(uuid,text,uuid,text,text,uuid,uuid)',
      'restaurante_agregar_plato(uuid,uuid,numeric,uuid[],text,boolean,boolean)',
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

-- P11. Un plato que lleva inventario no se pide sin existencia: con 0 (Pescado) no;
--      con 1 (Langosta) sí uno, pero no dos, ni otro más mientras el primero espera
--      en una cuenta abierta. Al cancelar esa cuenta, se vuelve a poder.
do $$
declare
  v_a   restaurant_orders;
  v_b   restaurant_orders;
  v_it  restaurant_order_items;
  v_sql text := 'select restaurante_agregar_plato(%L, %L, %s, ''{}''::uuid[], null, false)';
begin
  begin
    perform set_config('request.jwt.claims', '', true);
    insert into products (id, company_id, branch_id, category_id, name, price, cost, stock, tracks_stock) values
      ('00000000-0000-0000-0000-00000000f103', '00000000-0000-0000-0000-00000000f1a0', '00000000-0000-0000-0000-00000000f1b1',
       '00000000-0000-0000-0000-00000000f1c1', 'Pescado frito', 500, 200, 0, true),
      ('00000000-0000-0000-0000-00000000f104', '00000000-0000-0000-0000-00000000f1a0', '00000000-0000-0000-0000-00000000f1b1',
       '00000000-0000-0000-0000-00000000f1c1', 'Langosta', 900, 400, 1, true);
    insert into restaurant_menu_items (id, company_id, branch_id, product_id) values
      ('00000000-0000-0000-0000-00000000f1e2', '00000000-0000-0000-0000-00000000f1a0',
       '00000000-0000-0000-0000-00000000f1b1', '00000000-0000-0000-0000-00000000f103'),
      ('00000000-0000-0000-0000-00000000f1e3', '00000000-0000-0000-0000-00000000f1a0',
       '00000000-0000-0000-0000-00000000f1b1', '00000000-0000-0000-0000-00000000f104');

    set local role authenticated;
    perform pg_temp.como('00000000-0000-0000-0000-00000000f1f2');
    v_a := restaurante_abrir_pedido('00000000-0000-0000-0000-00000000f1b1', 'counter', null, 'Stock', null, null);
    perform pg_temp.debe_fallar(format(v_sql, v_a.id, '00000000-0000-0000-0000-00000000f103', 1),
      '«Pescado frito» no hay hoy (sin existencia).');
    perform pg_temp.debe_fallar(format(v_sql, v_a.id, '00000000-0000-0000-0000-00000000f104', 2),
      '«Langosta» no hay hoy (sin existencia).');
    v_it := restaurante_agregar_plato(v_a.id, '00000000-0000-0000-0000-00000000f104', 1, '{}'::uuid[], null, false);
    perform pg_temp.igual(v_it.quantity, 1::numeric, 'una sí');
    v_b := restaurante_abrir_pedido('00000000-0000-0000-0000-00000000f1b1', 'counter', null, 'Stock 2', null, null);
    perform pg_temp.debe_fallar(format(v_sql, v_b.id, '00000000-0000-0000-0000-00000000f104', 1),
      '«Langosta» no hay hoy (sin existencia).');
    perform restaurante_cancelar_pedido(v_a.id, null);
    v_it := restaurante_agregar_plato(v_b.id, '00000000-0000-0000-0000-00000000f104', 1, '{}'::uuid[], null, false);
    perform pg_temp.igual(v_it.order_id, v_b.id, 'libre al cancelar la otra cuenta');
    perform restaurante_cancelar_pedido(v_b.id, null);
    reset role;
    perform pg_temp.igual((select stock from products where id = '00000000-0000-0000-0000-00000000f104'), 1::numeric, 'pedir no descuenta');
    -- El reporte de platos anulados embebe por el nombre de estas dos FK.
    perform pg_temp.igual((select count(*)::int from pg_constraint
                            where conrelid = 'public.restaurant_order_items'::regclass and contype = 'f'
                              and conname in ('restaurant_order_items_cancelled_by_fkey', 'restaurant_order_items_order_id_fkey')),
                          2, 'FK que usa el reporte de anulados');
    insert into rst_resultado values ('P11 plato sin existencia', null);
  exception when others then
    insert into rst_resultado values ('P11 plato sin existencia', sqlerrm);
  end;
end $$;

-- =============================================================================
-- C*. Cobro por el POS con create_sale_with_items (migración 20261201140000).
-- =============================================================================

-- …f1b1 cobra al pedir y con la comisión del camarero (Juan, 5 %). Las ventas son en
-- efectivo, sin comprobante, en la empresa de prueba (sin caja ni e-CF).
select set_config('request.jwt.claims', '', true);
update restaurant_settings set charge_mode = 'upfront', waiter_commission = true
 where branch_id = '00000000-0000-0000-0000-00000000f1b1';

-- Una venta como la arma el POS: total = suma de las líneas, en efectivo y pagada.
create function pg_temp.venta(p_order uuid, p_items jsonb,
                              p_branch uuid default '00000000-0000-0000-0000-00000000f1b1') returns sales
language sql as $$
  select create_sale_with_items(
    jsonb_build_object('branch_id', p_branch, 'subtotal', s.t, 'itbis_amount', 0, 'total', s.t,
                       'payment_method', 'cash', 'payment_status', 'paid', 'amount_paid', s.t,
                       'ncf_type', 'consumer', 'ncf_requested', false, 'restaurant_order_id', p_order),
    p_items)
    from (select coalesce(sum((x ->> 'quantity')::numeric
                              * coalesce((x ->> 'custom_price')::numeric, (x ->> 'price')::numeric)), 0) as t
            from jsonb_array_elements(p_items) x) s
$$;

-- Las líneas del pedido como las arma abrirCobroDelPedido: los platos no anulados,
-- precio del producto y el del plato como precio de la línea.
create function pg_temp.lineas(p_order uuid) returns jsonb
language sql as $$
  select coalesce(jsonb_agg(jsonb_build_object(
           'product_id', it.product_id, 'product_name', it.name, 'quantity', it.quantity,
           'price', p.price, 'custom_price', it.unit_price, 'itbis', false, 'unit', 'und',
           'restaurant_item_id', it.id) order by it.created_at, it.id), '[]'::jsonb)
    from restaurant_order_items it
    join products p on p.id = it.product_id
   where it.order_id = p_order and it.status <> 'void'
$$;

-- Una línea suelta (Refresco) sin pedido.
create function pg_temp.refresco(p_qty numeric) returns jsonb
language sql as $$
  select jsonb_build_array(jsonb_build_object(
    'product_id', '00000000-0000-0000-0000-00000000f102', 'product_name', 'Refresco', 'quantity', p_qty,
    'price', 60, 'itbis', false, 'unit', 'und'))
$$;

-- C1. La venta con las líneas del pedido lo deja cobrado y enlazado, con el % del
--     camarero congelado; en «cobrar al pedir» lo cobrado va a cocina (el retenido
--     espera). Con cuenta abierta y sin comisión: no va a cocina ni congela %.
do $$
declare
  v_o restaurant_orders;
  v_x restaurant_order_items;
  v_y restaurant_order_items;
  v_s sales;
begin
  begin
    perform pg_temp.igual(is_module_enabled('00000000-0000-0000-0000-00000000f1a0', 'caja', false), false, 'sin caja');
    perform pg_temp.igual(ecf_activa('00000000-0000-0000-0000-00000000f1a0'), false, 'sin e-CF');

    set local role authenticated;
    perform pg_temp.como('00000000-0000-0000-0000-00000000f1f2');
    v_o := restaurante_abrir_pedido('00000000-0000-0000-0000-00000000f1b1', 'counter', null, 'Luis', null,
                                    '00000000-0000-0000-0000-00000000f161');
    v_x := restaurante_agregar_plato(v_o.id, '00000000-0000-0000-0000-00000000f101', 2,
      array['00000000-0000-0000-0000-00000000f183', '00000000-0000-0000-0000-00000000f182']::uuid[], null, false);
    v_y := restaurante_agregar_plato(v_o.id, '00000000-0000-0000-0000-00000000f101', 1,
      array['00000000-0000-0000-0000-00000000f183', '00000000-0000-0000-0000-00000000f181']::uuid[], null, true);
    v_s := pg_temp.venta(v_o.id, pg_temp.lineas(v_o.id));

    perform pg_temp.igual(v_s.restaurant_order_id, v_o.id, 'la venta lleva el pedido');
    perform pg_temp.igual(v_s.total, 950::numeric, 'total de la venta');
    perform pg_temp.igual((select count(*)::int from sale_items where sale_id = v_s.id and restaurant_item_id is not null), 2,
                          'dos líneas del pedido');
    perform pg_temp.igual((select restaurant_item_id from sale_items where sale_id = v_s.id and quantity = 2), v_x.id, 'la línea del plato');
    perform pg_temp.igual((select custom_price from sale_items where sale_id = v_s.id and restaurant_item_id = v_y.id), 350::numeric,
                          'precio del plato');
    perform pg_temp.igual((select status from restaurant_orders where id = v_o.id), 'paid', 'pedido cobrado');
    perform pg_temp.igual((select paid_at is not null from restaurant_orders where id = v_o.id), true, 'hora de cobro');
    perform pg_temp.igual((select commission_rate from restaurant_orders where id = v_o.id), 5::numeric, '% del camarero');
    perform pg_temp.igual((select status from restaurant_order_items where id = v_x.id), 'in_kitchen', 'cobrado al pedir: a cocina');
    perform pg_temp.igual((select count(*)::int from restaurant_kitchen_tickets where item_id = v_x.id), 1, 'su ticket');
    perform pg_temp.igual((select status from restaurant_order_items where id = v_y.id), 'pending', 'el retenido espera');
    insert into rst_ids values ('c1o', v_o.id), ('c1s', v_s.id), ('c1x', v_x.id), ('c1y', v_y.id);
    reset role;

    perform set_config('request.jwt.claims', '', true);
    update restaurant_settings set charge_mode = 'at_end', waiter_commission = false
     where branch_id = '00000000-0000-0000-0000-00000000f1b1';
    set local role authenticated;
    perform pg_temp.como('00000000-0000-0000-0000-00000000f1f2');
    v_o := restaurante_abrir_pedido('00000000-0000-0000-0000-00000000f1b1', 'counter', null, null, null,
                                    '00000000-0000-0000-0000-00000000f161');
    v_x := restaurante_agregar_plato(v_o.id, '00000000-0000-0000-0000-00000000f101', 1,
      array['00000000-0000-0000-0000-00000000f183', '00000000-0000-0000-0000-00000000f182']::uuid[], null, false);
    v_s := pg_temp.venta(v_o.id, pg_temp.lineas(v_o.id));
    perform pg_temp.igual((select status from restaurant_orders where id = v_o.id), 'paid', 'cuenta abierta cobrada');
    perform pg_temp.igual((select commission_rate from restaurant_orders where id = v_o.id), null::numeric, 'sin comisión del camarero');
    perform pg_temp.igual((select status from restaurant_order_items where id = v_x.id), 'pending', 'cuenta abierta: no va a cocina');
    perform pg_temp.igual((select count(*)::int from restaurant_kitchen_tickets where order_id = v_o.id), 0, 'sin tickets');
    reset role;

    perform set_config('request.jwt.claims', '', true);
    update restaurant_settings set charge_mode = 'upfront', waiter_commission = true
     where branch_id = '00000000-0000-0000-0000-00000000f1b1';
    insert into rst_resultado values ('C1 cobrar el pedido', null);
  exception when others then
    insert into rst_resultado values ('C1 cobrar el pedido', sqlerrm);
  end;
end $$;

-- C2. Una segunda venta del mismo pedido falla y no queda.
do $$
begin
  begin
    set local role authenticated;
    perform pg_temp.como('00000000-0000-0000-0000-00000000f1f2');
    perform pg_temp.debe_fallar(format('select pg_temp.venta(%L, %L::jsonb)', pg_temp.id('c1o'), pg_temp.lineas(pg_temp.id('c1o'))),
                                '%ya fue cobrado%');
    perform pg_temp.debe_fallar(format('select pg_temp.venta(%L, %L::jsonb)', pg_temp.id('c1o'), pg_temp.lineas(pg_temp.id('c1o'))),
                                format('El pedido #%s ya fue cobrado.', (select number from restaurant_orders where id = pg_temp.id('c1o'))));
    reset role;
    perform pg_temp.igual((select count(*)::int from sales where restaurant_order_id = pg_temp.id('c1o')), 1, 'una sola venta');
    insert into rst_resultado values ('C2 no se cobra dos veces', null);
  exception when others then
    insert into rst_resultado values ('C2 no se cobra dos veces', sqlerrm);
  end;
end $$;

-- C3. Las líneas tienen que ser exactamente los platos: falta uno, otra cantidad,
--     uno repetido, uno de otro pedido u otro producto → «cambiaron». Tampoco se
--     cobra un pedido cancelado, uno vacío, uno de otra sucursal ni de otra empresa.
do $$
declare
  v_o restaurant_orders;
  v_e restaurant_orders;
  v_u restaurant_orders;
  v_x restaurant_order_items;
  v_y restaurant_order_items;
  v_l jsonb;
  v_sql text := 'select pg_temp.venta(%L, %L::jsonb)';
  v_msg text := 'Las líneas del pedido cambiaron. Vuelve a abrir el cobro desde Pedidos.';
begin
  begin
    set local role authenticated;
    perform pg_temp.como('00000000-0000-0000-0000-00000000f1f2');
    v_o := restaurante_abrir_pedido('00000000-0000-0000-0000-00000000f1b1', 'counter', null, null, null, null);
    v_x := restaurante_agregar_plato(v_o.id, '00000000-0000-0000-0000-00000000f101', 2,
      array['00000000-0000-0000-0000-00000000f183', '00000000-0000-0000-0000-00000000f182']::uuid[], null, false);
    v_y := restaurante_agregar_plato(v_o.id, '00000000-0000-0000-0000-00000000f101', 1,
      array['00000000-0000-0000-0000-00000000f183', '00000000-0000-0000-0000-00000000f181']::uuid[], null, false);
    v_l := pg_temp.lineas(v_o.id);

    perform pg_temp.debe_fallar(format(v_sql, v_o.id,
      (select jsonb_agg(e) from jsonb_array_elements(v_l) e where e ->> 'restaurant_item_id' = v_x.id::text)), v_msg);
    perform pg_temp.debe_fallar(format(v_sql, v_o.id,
      (select jsonb_agg(case when e ->> 'restaurant_item_id' = v_x.id::text then jsonb_set(e, '{quantity}', '3') else e end)
         from jsonb_array_elements(v_l) e)), '%cambiaron%');
    perform pg_temp.debe_fallar(format(v_sql, v_o.id, v_l || jsonb_build_array(v_l -> 0)), '%cambiaron%');
    perform pg_temp.debe_fallar(format(v_sql, v_o.id, v_l || jsonb_build_array(pg_temp.lineas(pg_temp.id('c1o')) -> 0)), '%cambiaron%');
    perform pg_temp.debe_fallar(format(v_sql, v_o.id,
      (select jsonb_agg(case when e ->> 'restaurant_item_id' = v_y.id::text
                             then jsonb_set(e, '{product_id}', '"00000000-0000-0000-0000-00000000f102"') else e end)
         from jsonb_array_elements(v_l) e)), '%cambiaron%');
    perform pg_temp.igual((select status from restaurant_orders where id = v_o.id), 'open', 'sigue abierto');
    perform pg_temp.igual((select count(*)::int from restaurant_order_items where order_id = v_o.id and status = 'pending'), 2,
                          'los platos sin tocar');

    perform pg_temp.debe_fallar(format(v_sql, pg_temp.id('o2'), pg_temp.refresco(1)),
      format('El pedido #%s está cancelado.', (select number from restaurant_orders where id = pg_temp.id('o2'))));
    v_e := restaurante_abrir_pedido('00000000-0000-0000-0000-00000000f1b1', 'counter', null, null, null, null);
    perform pg_temp.debe_fallar(format(v_sql, v_e.id, pg_temp.refresco(1)),
      format('El pedido #%s no tiene nada que cobrar.', v_e.number));

    perform pg_temp.como('00000000-0000-0000-0000-00000000f1f1');
    v_u := restaurante_abrir_pedido('00000000-0000-0000-0000-00000000f1b2', 'counter', null, null, null, null);
    perform pg_temp.debe_fallar(format(v_sql, v_u.id, pg_temp.refresco(1)),
      format('El pedido #%s es de otra sucursal: cóbralo desde esa sucursal.', v_u.number));

    perform pg_temp.como('00000000-0000-0000-0000-00000000f2f1');
    perform pg_temp.debe_fallar(format('select pg_temp.venta(%L, %L::jsonb, %L)', v_o.id,
      jsonb_build_array(jsonb_build_object('product_name', 'Algo', 'quantity', 1, 'price', 10, 'is_quick', true)),
      '00000000-0000-0000-0000-00000000f2b1'), 'El pedido no existe en esta empresa.');
    reset role;

    perform pg_temp.igual((select count(*)::int from sales where restaurant_order_id in (v_o.id, v_e.id, v_u.id)), 0, 'ninguna venta quedó');
    perform pg_temp.igual((select stock from products where id = '00000000-0000-0000-0000-00000000f102'), 24::numeric, 'el refresco sin tocar');
    insert into rst_ids values ('c3o', v_o.id);
    insert into rst_resultado values ('C3 líneas que cambiaron', null);
  exception when others then
    insert into rst_resultado values ('C3 líneas que cambiaron', sqlerrm);
  end;
end $$;

-- C4. Una línea del restaurante sin pedido en la venta no pasa.
do $$
begin
  begin
    set local role authenticated;
    perform pg_temp.como('00000000-0000-0000-0000-00000000f1f2');
    perform pg_temp.debe_fallar(format('select pg_temp.venta(%L, %L::jsonb)', null, pg_temp.lineas(pg_temp.id('c3o'))),
                                'Una línea de Restaurante necesita su pedido.');
    reset role;
    perform pg_temp.igual((select status from restaurant_orders where id = pg_temp.id('c3o')), 'open', 'el pedido sigue abierto');
    insert into rst_resultado values ('C4 línea sin pedido', null);
  exception when others then
    insert into rst_resultado values ('C4 línea sin pedido', sqlerrm);
  end;
end $$;

-- C5. Con la venta viva no se reabre. Anularla no reabre el pedido solo; reabrirlo
--     lo deja abierto (sin hora de cobro ni %) y la venta anulada sigue enlazada. Se
--     vuelve a cobrar. Sin Pedidos «editar» o de otra empresa, no; con la mesa ya
--     ocupada por otra cuenta, tampoco.
do $$
declare
  v_s  sales;
  v_t  restaurant_orders;
  v_t2 restaurant_orders;
  v_ts sales;
begin
  begin
    set local role authenticated;
    perform pg_temp.como('00000000-0000-0000-0000-00000000f1f1');
    perform pg_temp.debe_fallar(format('select restaurante_reabrir_pedido(%L)', pg_temp.id('c1o')), 'Este pedido tiene una venta vigente.');
    perform pg_temp.debe_fallar(format('select restaurante_reabrir_pedido(%L)', pg_temp.id('c3o')), 'Este pedido tiene una venta vigente.');
    perform annul_sale(pg_temp.id('c1s'), 'Se acabó el chivo', 'cash');
    perform pg_temp.igual((select status from restaurant_orders where id = pg_temp.id('c1o')), 'paid', 'anular no lo reabre solo');

    perform pg_temp.como('00000000-0000-0000-0000-00000000f1f6');
    perform pg_temp.debe_fallar(format('select restaurante_reabrir_pedido(%L)', pg_temp.id('c1o')), 'Tu rol no permite cambiar pedidos.');
    perform pg_temp.como('00000000-0000-0000-0000-00000000f2f1');
    perform pg_temp.debe_fallar(format('select restaurante_reabrir_pedido(%L)', pg_temp.id('c1o')), '%no encontrad%');

    perform pg_temp.como('00000000-0000-0000-0000-00000000f1f2');
    perform restaurante_reabrir_pedido(pg_temp.id('c1o'));
    perform pg_temp.igual((select status from restaurant_orders where id = pg_temp.id('c1o')), 'open', 'reabierto');
    perform pg_temp.igual((select paid_at from restaurant_orders where id = pg_temp.id('c1o')), null::timestamptz, 'sin hora de cobro');
    perform pg_temp.igual((select commission_rate from restaurant_orders where id = pg_temp.id('c1o')), null::numeric, 'sin % congelado');
    perform pg_temp.igual((select restaurant_order_id from sales where id = pg_temp.id('c1s')), pg_temp.id('c1o'), 'la anulada sigue enlazada');
    perform pg_temp.igual((select cancelled_at is not null from sales where id = pg_temp.id('c1s')), true, 'la venta está anulada');

    v_s := pg_temp.venta(pg_temp.id('c1o'), pg_temp.lineas(pg_temp.id('c1o')));
    perform pg_temp.igual((select status from restaurant_orders where id = pg_temp.id('c1o')), 'paid', 'cobrado otra vez');
    perform pg_temp.igual((select commission_rate from restaurant_orders where id = pg_temp.id('c1o')), 5::numeric, '% otra vez');
    perform pg_temp.igual((select count(*)::int from sales where restaurant_order_id = pg_temp.id('c1o')), 2, 'dos ventas, una anulada');
    perform pg_temp.igual((select status from restaurant_order_items where id = pg_temp.id('c1x')), 'in_kitchen', 'lo enviado sigue en cocina');
    perform pg_temp.igual((select count(*)::int from restaurant_kitchen_tickets where item_id = pg_temp.id('c1x')), 1, 'sin ticket repetido');
    perform pg_temp.igual((select status from restaurant_order_items where id = pg_temp.id('c1y')), 'pending', 'el retenido sigue esperando');

    -- La Mesa 2 ocupada por otra cuenta mientras tanto.
    v_t := restaurante_abrir_pedido('00000000-0000-0000-0000-00000000f1b1', 'table', '00000000-0000-0000-0000-00000000f142',
                                    null, null, null);
    perform restaurante_agregar_plato(v_t.id, '00000000-0000-0000-0000-00000000f101', 1,
      array['00000000-0000-0000-0000-00000000f183', '00000000-0000-0000-0000-00000000f182']::uuid[], null, false);
    v_ts := pg_temp.venta(v_t.id, pg_temp.lineas(v_t.id));
    perform pg_temp.como('00000000-0000-0000-0000-00000000f1f1');
    perform annul_sale(v_ts.id, 'Prueba', 'cash');
    perform pg_temp.como('00000000-0000-0000-0000-00000000f1f2');
    v_t2 := restaurante_abrir_pedido('00000000-0000-0000-0000-00000000f1b1', 'table', '00000000-0000-0000-0000-00000000f142',
                                     null, null, null);
    perform pg_temp.debe_fallar(format('select restaurante_reabrir_pedido(%L)', v_t.id), 'La mesa Mesa 2 ya tiene una cuenta abierta.');
    perform pg_temp.igual((select status from restaurant_orders where id = v_t.id), 'paid', 'no se reabrió');
    reset role;
    insert into rst_resultado values ('C5 anular y reabrir', null);
  exception when others then
    insert into rst_resultado values ('C5 anular y reabrir', sqlerrm);
  end;
end $$;

-- C6. Una venta normal sin pedido sale igual que antes: mismas columnas, mismo total,
--     el stock baja, nada del restaurante. create_sale_with_items conserva el dueño,
--     los grants y la configuración (su huella, la de la entrega 2, se mira en D6).
do $$
declare
  v_s sales;
  v_i sale_items;
begin
  begin
    set local role authenticated;
    perform pg_temp.como('00000000-0000-0000-0000-00000000f1f2');
    v_s := pg_temp.venta(null, pg_temp.refresco(2));
    reset role;

    perform pg_temp.igual(v_s.restaurant_order_id, null::uuid, 'sin pedido');
    perform pg_temp.igual(v_s.company_id, '00000000-0000-0000-0000-00000000f1a0'::uuid, 'empresa');
    perform pg_temp.igual(v_s.branch_id, '00000000-0000-0000-0000-00000000f1b1'::uuid, 'sucursal');
    perform pg_temp.igual(v_s.subtotal, 120::numeric, 'subtotal');
    perform pg_temp.igual(v_s.itbis_amount, 0::numeric, 'ITBIS');
    perform pg_temp.igual(v_s.total, 120::numeric, 'total');
    perform pg_temp.igual(v_s.amount_paid, 120::numeric, 'pagado');
    perform pg_temp.igual(v_s.payment_method::text, 'cash', 'método');
    perform pg_temp.igual(v_s.payment_status::text, 'paid', 'estado');
    perform pg_temp.igual(v_s.ncf, null::text, 'sin comprobante');
    perform pg_temp.igual(v_s.service_id, null::uuid, 'sin orden de servicio');
    perform pg_temp.igual(v_s.cancelled_at, null::timestamptz, 'vigente');
    perform pg_temp.igual((select count(*)::int from sale_items where sale_id = v_s.id), 1, 'una línea');
    select * into v_i from sale_items where sale_id = v_s.id;
    perform pg_temp.igual(v_i.product_id, '00000000-0000-0000-0000-00000000f102'::uuid, 'producto');
    perform pg_temp.igual(v_i.product_name, 'Refresco', 'nombre');
    perform pg_temp.igual(v_i.quantity, 2::numeric, 'cantidad');
    perform pg_temp.igual(v_i.price, 60::numeric, 'precio');
    perform pg_temp.igual(v_i.custom_price, null::numeric, 'sin precio manual');
    perform pg_temp.igual(v_i.cost, 30::numeric, 'costo congelado');
    perform pg_temp.igual(v_i.units_per, 1::numeric, 'suelta');
    perform pg_temp.igual(v_i.unit, 'und', 'unidad');
    perform pg_temp.igual(v_i.is_quick, false, 'no es rápida');
    perform pg_temp.igual(v_i.service_item_id, null::uuid, 'sin línea de servicio');
    perform pg_temp.igual(v_i.vehicle_id, null::uuid, 'sin vehículo');
    perform pg_temp.igual(v_i.restaurant_item_id, null::uuid, 'sin plato');
    perform pg_temp.igual((select stock from products where id = '00000000-0000-0000-0000-00000000f102'), 22::numeric, 'el stock bajó');

    perform pg_temp.igual((select proacl::text from pg_proc where oid = 'public.create_sale_with_items(jsonb,jsonb)'::regprocedure),
                          '{=X/postgres,postgres=X/postgres,anon=X/postgres,authenticated=X/postgres,service_role=X/postgres}',
                          'grants de create_sale_with_items');
    perform pg_temp.igual((select pg_get_userbyid(proowner)::text from pg_proc where oid = 'public.create_sale_with_items(jsonb,jsonb)'::regprocedure),
                          'postgres', 'dueño de create_sale_with_items');
    perform pg_temp.igual((select prosecdef from pg_proc where oid = 'public.create_sale_with_items(jsonb,jsonb)'::regprocedure),
                          false, 'create_sale_with_items sigue como invoker');
    perform pg_temp.igual((select proconfig::text from pg_proc where oid = 'public.create_sale_with_items(jsonb,jsonb)'::regprocedure),
                          '{search_path=public}', 'search_path de create_sale_with_items');

    perform pg_temp.igual(has_function_privilege('anon', 'public.restaurante_vincular_venta(uuid)', 'execute'), false, 'anon y vincular');
    perform pg_temp.igual(has_function_privilege('authenticated', 'public.restaurante_vincular_venta(uuid)', 'execute'), true, 'authenticated y vincular');
    perform pg_temp.igual(has_function_privilege('anon', 'public.restaurante_reabrir_pedido(uuid)', 'execute'), false, 'anon y reabrir');
    perform pg_temp.igual(has_function_privilege('authenticated', 'public.restaurante_reabrir_pedido(uuid)', 'execute'), true, 'authenticated y reabrir');
    perform pg_temp.igual((select prosecdef from pg_proc where oid = 'public.restaurante_vincular_venta(uuid)'::regprocedure), true, 'vincular security definer');
    perform pg_temp.igual((select prosecdef from pg_proc where oid = 'public.restaurante_reabrir_pedido(uuid)'::regprocedure), true, 'reabrir security definer');
    insert into rst_resultado values ('C6 venta normal sin cambios', null);
  exception when others then
    insert into rst_resultado values ('C6 venta normal sin cambios', sqlerrm);
  end;
end $$;

-- =============================================================================
-- D*. El 10 % de ley (migración 20261202120000).
-- =============================================================================

-- Datos de los D*, como dueño de las tablas (solo columnas que ya existían): la
-- Mesa 3, libre (la 1 y la 2 tienen cuentas abiertas), y …f1f7, encargado de …f1b1
-- con un rol que tiene Pedidos y «Quitar el 10 %» (restaurant-tip editar).
select set_config('request.jwt.claims', '', true);
insert into restaurant_places (id, company_id, branch_id, zone_id, name) values
  ('00000000-0000-0000-0000-00000000f143', '00000000-0000-0000-0000-00000000f1a0', '00000000-0000-0000-0000-00000000f1b1',
   '00000000-0000-0000-0000-00000000f131', 'Mesa 3');

insert into auth.users (id, instance_id, aud, role, email, raw_user_meta_data, raw_app_meta_data, created_at, updated_at) values
  ('00000000-0000-0000-0000-00000000f1f7', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
   'restaurante-encargado@prueba.invalid', '{"name":"Elena Encargada"}', '{}', now(), now());
update profiles set company_id = '00000000-0000-0000-0000-00000000f1a0', role = 'cashier'
 where id = '00000000-0000-0000-0000-00000000f1f7';
insert into roles (id, company_id, name, is_system, permissions) values
  ('00000000-0000-0000-0000-00000000f1d4', '00000000-0000-0000-0000-00000000f1a0', 'Encargado de prueba', false,
   '{"restaurant":["view","create","edit"],"restaurant-tip":["edit"],"pos":["view","create"]}');
insert into profile_branches (profile_id, branch_id, company_id, role_id) values
  ('00000000-0000-0000-0000-00000000f1f7', '00000000-0000-0000-0000-00000000f1b1', '00000000-0000-0000-0000-00000000f1a0', '00000000-0000-0000-0000-00000000f1d4');

-- Un Plato del día con Moro y Chivo: 300 + 50 = 350.
create function pg_temp.plato_350(p_order uuid) returns restaurant_order_items
language sql as $$
  select restaurante_agregar_plato(p_order, '00000000-0000-0000-0000-00000000f101', 1,
    array['00000000-0000-0000-0000-00000000f183', '00000000-0000-0000-0000-00000000f181']::uuid[], null, false)
$$;

-- Una venta de …f1b1 con los totales que se le pasen (en efectivo y pagada), como la
-- arma el POS con el 10 %: la propina va en `propina_legal`, aparte del subtotal.
create function pg_temp.venta_con_propina(p_order uuid, p_items jsonb, p_subtotal numeric, p_itbis numeric,
                                          p_propina numeric, p_total numeric) returns sales
language sql as $$
  select create_sale_with_items(
    jsonb_build_object('branch_id', '00000000-0000-0000-0000-00000000f1b1', 'subtotal', p_subtotal,
                       'itbis_amount', p_itbis, 'propina_legal', p_propina, 'total', p_total,
                       'payment_method', 'cash', 'payment_status', 'paid', 'amount_paid', p_total,
                       'ncf_type', 'consumer', 'ncf_requested', false, 'restaurant_order_id', p_order),
    p_items)
$$;

-- D1. El administrador enciende el 10 % (por defecto: apagado, solo en Mesa y aparte
--     del precio); el cajero no lo cambia. Un pedido de mesa con un plato de 350 se
--     cobra con subtotal 350, ITBIS 63, propina 35 y total 448: queda cobrado y la
--     venta guarda la propina aparte.
do $$
declare
  v_o restaurant_orders;
  v_s sales;
begin
  begin
    set local role authenticated;
    perform pg_temp.como('00000000-0000-0000-0000-00000000f1f1');
    perform pg_temp.igual((select tip_enabled from restaurant_settings where branch_id = '00000000-0000-0000-0000-00000000f1b1'), false, '10 % apagado');
    perform pg_temp.igual((select tip_order_types from restaurant_settings where branch_id = '00000000-0000-0000-0000-00000000f1b1'),
                          '{table}'::text[], 'solo en mesa');
    perform pg_temp.igual((select tip_included from restaurant_settings where branch_id = '00000000-0000-0000-0000-00000000f1b1'), false, 'aparte del precio');
    update restaurant_settings set tip_enabled = true where branch_id = '00000000-0000-0000-0000-00000000f1b1';
    perform pg_temp.igual((select tip_enabled from restaurant_settings where branch_id = '00000000-0000-0000-0000-00000000f1b1'), true, '10 % encendido');
    perform pg_temp.debe_fallar($q$update restaurant_settings set tip_order_types = '{mesa}' where branch_id = '00000000-0000-0000-0000-00000000f1b1'$q$,
                                '%restaurant_settings_tip_order_types_check%');
    perform pg_temp.debe_fallar($q$update restaurant_settings set tip_order_types = '{}' where branch_id = '00000000-0000-0000-0000-00000000f1b1'$q$,
                                '%restaurant_settings_tip_order_types_check%');

    perform pg_temp.como('00000000-0000-0000-0000-00000000f1f2');
    update restaurant_settings set tip_enabled = false where branch_id = '00000000-0000-0000-0000-00000000f1b1';
    perform pg_temp.igual((select tip_enabled from restaurant_settings where branch_id = '00000000-0000-0000-0000-00000000f1b1'), true, 'el cajero no lo apaga');

    v_o := restaurante_abrir_pedido('00000000-0000-0000-0000-00000000f1b1', 'table', '00000000-0000-0000-0000-00000000f143',
                                    null, null, null);
    perform pg_temp.igual(v_o.tip_waived, false, 'el pedido nace con el 10 %');
    perform pg_temp.plato_350(v_o.id);
    v_s := pg_temp.venta_con_propina(v_o.id, pg_temp.lineas(v_o.id), 350, 63, 35, 448);
    perform pg_temp.igual(v_s.propina_legal, 35::numeric, 'la venta guarda la propina');
    perform pg_temp.igual(v_s.subtotal, 350::numeric, 'subtotal sin propina');
    perform pg_temp.igual(v_s.itbis_amount, 63::numeric, 'ITBIS');
    perform pg_temp.igual(v_s.total, 448::numeric, 'total con propina');
    perform pg_temp.igual((select propina_legal from sales where id = v_s.id), 35::numeric, 'la propina en la tabla');
    perform pg_temp.igual((select status from restaurant_orders where id = v_o.id), 'paid', 'pedido cobrado');
    perform pg_temp.igual(v_s.restaurant_order_id, v_o.id, 'la venta lleva el pedido');
    reset role;
    insert into rst_resultado values ('D1 cobrar con el 10 %', null);
  exception when others then
    insert into rst_resultado values ('D1 cobrar con el 10 %', sqlerrm);
  end;
end $$;

-- D2. La misma venta con una propina que no cuadra no se cobra: 0, 40 o 35.03 (más
--     de 2 centavos), ni con un total que no es subtotal + ITBIS + propina (aunque
--     sea por 2 centavos). Con 35.02 sí: en «10 % incluido» el subtotal se deriva y
--     el redondeo mueve 1 o 2 centavos.
do $$
declare
  v_o   restaurant_orders;
  v_l   jsonb;
  v_s   sales;
  v_sql text := 'select pg_temp.venta_con_propina(%L, %L::jsonb, %s, %s, %s, %s)';
begin
  begin
    set local role authenticated;
    perform pg_temp.como('00000000-0000-0000-0000-00000000f1f2');
    v_o := restaurante_abrir_pedido('00000000-0000-0000-0000-00000000f1b1', 'table', '00000000-0000-0000-0000-00000000f143',
                                    null, null, null);
    perform pg_temp.plato_350(v_o.id);
    v_l := pg_temp.lineas(v_o.id);

    perform pg_temp.debe_fallar(format(v_sql, v_o.id, v_l, 350, 63, 0, 413),
      format('El 10 %% de ley del pedido #%s no cuadra. Vuelve a abrir el cobro desde Pedidos.', v_o.number));
    perform pg_temp.debe_fallar(format(v_sql, v_o.id, v_l, 350, 63, 0, 448), '%no cuadra%');
    perform pg_temp.debe_fallar(format(v_sql, v_o.id, v_l, 350, 63, 40, 453), '%no cuadra%');
    perform pg_temp.debe_fallar(format(v_sql, v_o.id, v_l, 350, 63, 35.03, 448.03), '%no cuadra%');
    perform pg_temp.debe_fallar(format(v_sql, v_o.id, v_l, 350, 63, 35, 413), '%no cuadra%');
    perform pg_temp.debe_fallar(format(v_sql, v_o.id, v_l, 350, 63, 35, 448.02), '%no cuadra%');
    perform pg_temp.igual((select status from restaurant_orders where id = v_o.id), 'open', 'sigue abierto');
    perform pg_temp.igual((select count(*)::int from sales where restaurant_order_id = v_o.id), 0, 'ninguna venta quedó');

    v_s := pg_temp.venta_con_propina(v_o.id, v_l, 350, 63, 35.02, 448.02);
    perform pg_temp.igual(v_s.propina_legal, 35.02::numeric, '2 centavos de holgura');
    perform pg_temp.igual((select status from restaurant_orders where id = v_o.id), 'paid', 'cobrado');
    reset role;
    insert into rst_resultado values ('D2 la propina no cuadra', null);
  exception when others then
    insert into rst_resultado values ('D2 la propina no cuadra', sqlerrm);
  end;
end $$;

-- D3. En Mostrador (fuera de los tipos del 10 %) la propina va en cero: con 35 no
--     se cobra; con 0, sí.
do $$
declare
  v_o restaurant_orders;
  v_l jsonb;
  v_s sales;
begin
  begin
    set local role authenticated;
    perform pg_temp.como('00000000-0000-0000-0000-00000000f1f2');
    v_o := restaurante_abrir_pedido('00000000-0000-0000-0000-00000000f1b1', 'counter', null, null, null, null);
    perform pg_temp.plato_350(v_o.id);
    v_l := pg_temp.lineas(v_o.id);
    perform pg_temp.debe_fallar(format('select pg_temp.venta_con_propina(%L, %L::jsonb, 350, 63, 35, 448)', v_o.id, v_l),
      format('El 10 %% de ley del pedido #%s no cuadra. Vuelve a abrir el cobro desde Pedidos.', v_o.number));
    perform pg_temp.igual((select status from restaurant_orders where id = v_o.id), 'open', 'sigue abierto');

    v_s := pg_temp.venta_con_propina(v_o.id, v_l, 350, 63, 0, 413);
    perform pg_temp.igual(v_s.propina_legal, 0::numeric, 'sin propina');
    perform pg_temp.igual(v_s.total, 413::numeric, 'total sin propina');
    perform pg_temp.igual((select status from restaurant_orders where id = v_o.id), 'paid', 'cobrado sin el 10 %');
    reset role;
    insert into rst_resultado values ('D3 mostrador sin el 10 %', null);
  exception when others then
    insert into rst_resultado values ('D3 mostrador sin el 10 %', sqlerrm);
  end;
end $$;

-- D4. Una venta normal (sin pedido) con propina no pasa, ni una propina negativa.
--     Sin la clave sale igual que en C6, con la propina en cero; con la clave en 0
--     también. Y no le llega el cuadre del total, que es solo de los pedidos (hoy
--     tampoco lo tiene).
do $$
declare
  v_s sales;
  v_i sale_items;
begin
  begin
    set local role authenticated;
    perform pg_temp.como('00000000-0000-0000-0000-00000000f1f2');
    perform pg_temp.debe_fallar(format('select pg_temp.venta_con_propina(null, %L::jsonb, 120, 0, 10, 130)', pg_temp.refresco(2)),
                                'La propina legal solo va en pedidos del restaurante.');
    perform pg_temp.debe_fallar(format('select pg_temp.venta_con_propina(null, %L::jsonb, 120, 0, -1, 119)', pg_temp.refresco(2)),
                                '%sales_propina_legal_check%');
    v_s := pg_temp.venta(null, pg_temp.refresco(2));
    reset role;

    perform pg_temp.igual(v_s.propina_legal, 0::numeric, 'propina en cero');
    perform pg_temp.igual(v_s.restaurant_order_id, null::uuid, 'sin pedido');
    perform pg_temp.igual(v_s.company_id, '00000000-0000-0000-0000-00000000f1a0'::uuid, 'empresa');
    perform pg_temp.igual(v_s.branch_id, '00000000-0000-0000-0000-00000000f1b1'::uuid, 'sucursal');
    perform pg_temp.igual(v_s.subtotal, 120::numeric, 'subtotal');
    perform pg_temp.igual(v_s.itbis_amount, 0::numeric, 'ITBIS');
    perform pg_temp.igual(v_s.total, 120::numeric, 'total');
    perform pg_temp.igual(v_s.amount_paid, 120::numeric, 'pagado');
    perform pg_temp.igual(v_s.payment_method::text, 'cash', 'método');
    perform pg_temp.igual(v_s.payment_status::text, 'paid', 'estado');
    perform pg_temp.igual(v_s.ncf, null::text, 'sin comprobante');
    perform pg_temp.igual(v_s.cancelled_at, null::timestamptz, 'vigente');
    perform pg_temp.igual((select count(*)::int from sale_items where sale_id = v_s.id), 1, 'una línea');
    select * into v_i from sale_items where sale_id = v_s.id;
    perform pg_temp.igual(v_i.quantity, 2::numeric, 'cantidad');
    perform pg_temp.igual(v_i.price, 60::numeric, 'precio');
    perform pg_temp.igual(v_i.cost, 30::numeric, 'costo congelado');
    perform pg_temp.igual(v_i.restaurant_item_id, null::uuid, 'sin plato');
    perform pg_temp.igual((select stock from products where id = '00000000-0000-0000-0000-00000000f102'), 20::numeric, 'el stock bajó');

    set local role authenticated;
    perform pg_temp.como('00000000-0000-0000-0000-00000000f1f2');
    v_s := pg_temp.venta_con_propina(null, pg_temp.refresco(1), 60, 0, 0, 60);
    perform pg_temp.igual(v_s.propina_legal, 0::numeric, 'con la clave en 0');
    v_s := pg_temp.venta_con_propina(null, pg_temp.refresco(1), 60, 0, 0, 50);
    perform pg_temp.igual(v_s.total, 50::numeric, 'una venta normal no se cuadra');
    reset role;
    insert into rst_resultado values ('D4 venta normal con propina', null);
  exception when others then
    insert into rst_resultado values ('D4 venta normal con propina', sqlerrm);
  end;
end $$;

-- D5. Quitar el 10 %: el cajero (sin restaurant-tip) no lo quita ni lo pone, ni lo
--     cambia por tabla; la cocina de otra sucursal y el admin de otra empresa no lo
--     encuentran. El encargado: ponerlo sin haberlo quitado no anota nada; sin
--     motivo no; con motivo queda quitado (quién, cuándo, por qué); lo pone y lo
--     vuelve a quitar. Quitado, la venta con propina no cuadra y sin propina se
--     cobra. Cobrado, ya no se quita ni se pone.
do $$
declare
  v_o   restaurant_orders;
  v_l   jsonb;
  v_s   sales;
  v_q   text := 'select restaurante_quitar_propina(%L, %L)';
  v_p   text := 'select restaurante_poner_propina(%L)';
begin
  begin
    set local role authenticated;
    perform pg_temp.como('00000000-0000-0000-0000-00000000f1f2');
    v_o := restaurante_abrir_pedido('00000000-0000-0000-0000-00000000f1b1', 'table', '00000000-0000-0000-0000-00000000f143',
                                    null, null, null);
    perform pg_temp.plato_350(v_o.id);
    v_l := pg_temp.lineas(v_o.id);
    perform pg_temp.debe_fallar(format(v_q, v_o.id, 'No quiso'), 'Tu rol no permite quitar el 10 % de ley.');
    perform pg_temp.debe_fallar(format(v_p, v_o.id), 'Tu rol no permite poner el 10 % de ley.');
    perform pg_temp.debe_fallar(format('update restaurant_orders set tip_waived = true where id = %L', v_o.id), '%permission denied%');

    perform pg_temp.como('00000000-0000-0000-0000-00000000f1f5');
    perform pg_temp.debe_fallar(format(v_q, v_o.id, 'Ajeno'), 'Pedido no encontrado.');
    perform pg_temp.como('00000000-0000-0000-0000-00000000f2f1');
    perform pg_temp.debe_fallar(format(v_q, v_o.id, 'Ajeno'), 'Pedido no encontrado.');
    perform pg_temp.debe_fallar(format(v_p, v_o.id), 'Pedido no encontrado.');
    reset role;
    perform pg_temp.igual((select tip_waived from restaurant_orders where id = v_o.id), false, 'nadie lo quitó');

    set local role authenticated;
    perform pg_temp.como('00000000-0000-0000-0000-00000000f1f7');
    perform restaurante_poner_propina(v_o.id);
    perform pg_temp.igual((select tip_waived_by from restaurant_orders where id = v_o.id), null::uuid, 'poner sin quitar no anota quién');
    perform pg_temp.igual((select tip_waived_at from restaurant_orders where id = v_o.id), null::timestamptz, 'ni cuándo');
    perform pg_temp.debe_fallar(format(v_q, v_o.id, '   '), 'Escribe el motivo.');
    perform pg_temp.debe_fallar(format('select restaurante_quitar_propina(%L, null)', v_o.id), 'Escribe el motivo.');
    perform restaurante_quitar_propina(v_o.id, ' El cliente no quiso ');
    perform pg_temp.igual((select tip_waived from restaurant_orders where id = v_o.id), true, 'quitado');
    perform pg_temp.igual((select tip_waived_reason from restaurant_orders where id = v_o.id), 'El cliente no quiso', 'motivo');
    perform pg_temp.igual((select tip_waived_by from restaurant_orders where id = v_o.id),
                          '00000000-0000-0000-0000-00000000f1f7'::uuid, 'quién lo quitó');
    perform pg_temp.igual((select tip_waived_at is not null from restaurant_orders where id = v_o.id), true, 'cuándo');
    perform restaurante_poner_propina(v_o.id);
    perform pg_temp.igual((select tip_waived from restaurant_orders where id = v_o.id), false, 'puesto otra vez');
    perform pg_temp.igual((select tip_waived_reason from restaurant_orders where id = v_o.id), null::text, 'sin motivo');
    perform pg_temp.igual((select tip_waived_by from restaurant_orders where id = v_o.id),
                          '00000000-0000-0000-0000-00000000f1f7'::uuid, 'quién lo puso');
    perform restaurante_quitar_propina(v_o.id, 'Cortesía de la casa');

    perform pg_temp.como('00000000-0000-0000-0000-00000000f1f2');
    perform pg_temp.debe_fallar(format('select pg_temp.venta_con_propina(%L, %L::jsonb, 350, 63, 35, 448)', v_o.id, v_l),
      format('El 10 %% de ley del pedido #%s no cuadra. Vuelve a abrir el cobro desde Pedidos.', v_o.number));
    v_s := pg_temp.venta_con_propina(v_o.id, v_l, 350, 63, 0, 413);
    perform pg_temp.igual(v_s.propina_legal, 0::numeric, 'cobrado sin propina');
    perform pg_temp.igual((select status from restaurant_orders where id = v_o.id), 'paid', 'cobrado');

    perform pg_temp.como('00000000-0000-0000-0000-00000000f1f7');
    perform pg_temp.debe_fallar(format(v_q, v_o.id, 'Tarde'), 'Este pedido ya está cerrado.');
    perform pg_temp.debe_fallar(format(v_p, v_o.id), 'Este pedido ya está cerrado.');
    reset role;
    perform pg_temp.igual((select tip_waived from restaurant_orders where id = v_o.id), true, 'sigue quitado');
    perform pg_temp.igual((select tip_waived_reason from restaurant_orders where id = v_o.id), 'Cortesía de la casa', 'el último motivo');
    insert into rst_resultado values ('D5 quitar el 10 %', null);
  exception when others then
    insert into rst_resultado values ('D5 quitar el 10 %', sqlerrm);
  end;
end $$;

-- D6. Huellas y permisos: create_sale_with_items es la viva más la propina, y después la
--     parte que le sumó Hotel (20261216120000_hotel_cobro, que pone esta huella), con el
--     mismo dueño, grants y configuración; restaurante_vincular_venta
--     conserva los suyos; las RPC nuevas son security definer, las ejecuta
--     authenticated y no anon. La columna de la venta, y una sola FK del pedido a
--     profiles (opened_by): tip_waived_by no tiene.
do $$
declare
  v_fn text;
begin
  begin
    -- Huella al día con «Artículo como parte de pago» (29-dic-2026): la función cambió solo por sus
    -- parches (20261230110000). Deshechos sobre la versión viva, dan la de antes (242383f3…).
    perform pg_temp.igual(md5(pg_get_functiondef('public.create_sale_with_items(jsonb,jsonb)'::regprocedure)),
                          '4a27bd67220956f6d51e4447e464c26c', 'huella de create_sale_with_items');
    perform pg_temp.igual((select proacl::text from pg_proc where oid = 'public.create_sale_with_items(jsonb,jsonb)'::regprocedure),
                          '{=X/postgres,postgres=X/postgres,anon=X/postgres,authenticated=X/postgres,service_role=X/postgres}',
                          'grants de create_sale_with_items');
    perform pg_temp.igual((select pg_get_userbyid(proowner)::text from pg_proc where oid = 'public.create_sale_with_items(jsonb,jsonb)'::regprocedure),
                          'postgres', 'dueño de create_sale_with_items');
    perform pg_temp.igual((select prosecdef from pg_proc where oid = 'public.create_sale_with_items(jsonb,jsonb)'::regprocedure),
                          false, 'create_sale_with_items sigue como invoker');
    perform pg_temp.igual((select proconfig::text from pg_proc where oid = 'public.create_sale_with_items(jsonb,jsonb)'::regprocedure),
                          '{search_path=public}', 'search_path de create_sale_with_items');

    perform pg_temp.igual((select proacl::text from pg_proc where oid = 'public.restaurante_vincular_venta(uuid)'::regprocedure),
                          '{postgres=X/postgres,service_role=X/postgres,authenticated=X/postgres}', 'grants de vincular');
    perform pg_temp.igual((select prosecdef from pg_proc where oid = 'public.restaurante_vincular_venta(uuid)'::regprocedure), true, 'vincular security definer');
    perform pg_temp.igual((select proconfig::text from pg_proc where oid = 'public.restaurante_vincular_venta(uuid)'::regprocedure),
                          '{search_path=public}', 'search_path de vincular');

    foreach v_fn in array array['restaurante_quitar_propina(uuid,text)', 'restaurante_poner_propina(uuid)'] loop
      perform pg_temp.igual(has_function_privilege('anon', 'public.' || v_fn, 'execute'), false, 'anon y ' || v_fn);
      perform pg_temp.igual(has_function_privilege('authenticated', 'public.' || v_fn, 'execute'), true, 'authenticated y ' || v_fn);
      perform pg_temp.igual((select prosecdef from pg_proc where oid = ('public.' || v_fn)::regprocedure), true, 'security definer ' || v_fn);
      perform pg_temp.igual((select proconfig::text from pg_proc where oid = ('public.' || v_fn)::regprocedure),
                            '{search_path=public}', 'search_path de ' || v_fn);
    end loop;

    perform pg_temp.igual((select format_type(atttypid, atttypmod) from pg_attribute
                            where attrelid = 'public.sales'::regclass and attname = 'propina_legal'), 'numeric(12,2)', 'tipo de la propina');
    perform pg_temp.igual((select attnotnull from pg_attribute
                            where attrelid = 'public.sales'::regclass and attname = 'propina_legal'), true, 'propina no nula');
    perform pg_temp.igual((select count(*)::int from pg_constraint
                            where conrelid = 'public.restaurant_orders'::regclass and contype = 'f'
                              and confrelid = 'public.profiles'::regclass), 1, 'una sola FK del pedido a profiles');
    perform pg_temp.igual(has_table_privilege('authenticated', 'public.restaurant_orders', 'update'), false, 'el pedido no se escribe por tabla');
    insert into rst_resultado values ('D6 huellas y permisos', null);
  exception when others then
    insert into rst_resultado values ('D6 huellas y permisos', sqlerrm);
  end;
end $$;

-- =============================================================================
-- A*, Q*. QR por mesa y permisos del administrador (migración 20261207120000).
-- =============================================================================

-- A1. Al encender el módulo, el rol admin recibe las cinco claves que le falten;
--     una clave que ya tenía se queda como estaba.
do $$
declare
  v_perm jsonb;
begin
  begin
    perform set_config('request.jwt.claims', '', true);
    insert into companies (id, name, max_users) values
      ('00000000-0000-0000-0000-00000000f3a0', 'Prueba admin sin restaurante', null),
      ('00000000-0000-0000-0000-00000000f4a0', 'Prueba admin con restaurante ver', null);
    insert into roles (company_id, name, key, is_system, permissions) values
      ('00000000-0000-0000-0000-00000000f3a0', 'Admin', 'admin', true, '{"pos":["view","create"]}')
    on conflict (company_id, key) where key is not null do update set permissions = excluded.permissions;
    insert into roles (company_id, name, key, is_system, permissions) values
      ('00000000-0000-0000-0000-00000000f4a0', 'Admin', 'admin', true, '{"pos":["view"],"restaurant":["view"]}')
    on conflict (company_id, key) where key is not null do update set permissions = excluded.permissions;

    insert into company_modules (company_id, module_key, enabled) values
      ('00000000-0000-0000-0000-00000000f3a0', 'restaurant', true),
      ('00000000-0000-0000-0000-00000000f4a0', 'restaurant', true);

    select permissions into v_perm from roles where company_id = '00000000-0000-0000-0000-00000000f3a0' and key = 'admin';
    perform pg_temp.igual(v_perm -> 'restaurant', '["view","create","edit"]'::jsonb, 'restaurant del admin');
    perform pg_temp.igual(v_perm -> 'restaurant-void', '["edit"]'::jsonb, 'restaurant-void del admin');
    perform pg_temp.igual(v_perm -> 'restaurant-tip', '["edit"]'::jsonb, 'restaurant-tip del admin');
    perform pg_temp.igual(v_perm -> 'restaurant-kitchen', '["view","edit"]'::jsonb, 'restaurant-kitchen del admin');
    perform pg_temp.igual(v_perm -> 'restaurant-config', '["view","edit"]'::jsonb, 'restaurant-config del admin');
    perform pg_temp.igual(v_perm -> 'pos', '["view","create"]'::jsonb, 'lo que tenía no se toca');

    select permissions into v_perm from roles where company_id = '00000000-0000-0000-0000-00000000f4a0' and key = 'admin';
    perform pg_temp.igual(v_perm -> 'restaurant', '["view"]'::jsonb, 'restaurant que ya tenía no se pisa');
    perform pg_temp.igual(v_perm -> 'restaurant-config', '["view","edit"]'::jsonb, 'le faltaba restaurant-config');
    insert into rst_resultado values ('A1 admin recibe las claves del restaurante', null);
  exception when others then
    insert into rst_resultado values ('A1 admin recibe las claves del restaurante', sqlerrm);
  end;
end $$;

-- Q1. Cada mesa nace con su código de 12 caracteres (distinto en cada una); el QR
--     nace apagado; las solicitudes las ve quien ve pedidos de esa sucursal y no se
--     escriben por tabla (ni el administrador).
do $$
declare
  v_a text;
  v_b text;
begin
  begin
    perform set_config('request.jwt.claims', '', true);
    insert into restaurant_places (id, company_id, branch_id, name) values
      ('00000000-0000-0000-0000-00000000f1a1', '00000000-0000-0000-0000-00000000f1a0', '00000000-0000-0000-0000-00000000f1b1', 'Mesa QR A'),
      ('00000000-0000-0000-0000-00000000f1a2', '00000000-0000-0000-0000-00000000f1a0', '00000000-0000-0000-0000-00000000f1b2', 'Mesa QR B');
    select qr_code into v_a from restaurant_places where id = '00000000-0000-0000-0000-00000000f1a1';
    select qr_code into v_b from restaurant_places where id = '00000000-0000-0000-0000-00000000f1a2';
    perform pg_temp.igual(v_a ~ '^[23456789abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ]{12}$', true, 'formato del código A');
    perform pg_temp.igual(v_b ~ '^[23456789abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ]{12}$', true, 'formato del código B');
    perform pg_temp.igual(v_a <> v_b, true, 'códigos distintos');
    perform pg_temp.igual((select count(*)::int from restaurant_places where qr_code is null or length(qr_code) <> 12), 0, 'todas con código');
    perform pg_temp.igual((select qr_enabled from restaurant_settings where branch_id = '00000000-0000-0000-0000-00000000f1b1'),
                          false, 'el QR nace apagado');

    insert into restaurant_qr_requests (id, company_id, branch_id, place_id, kind, device) values
      ('00000000-0000-0000-0000-00000000f1a3', '00000000-0000-0000-0000-00000000f1a0', '00000000-0000-0000-0000-00000000f1b1',
       '00000000-0000-0000-0000-00000000f1a1', 'waiter', 'dispositivo-1'),
      ('00000000-0000-0000-0000-00000000f1a4', '00000000-0000-0000-0000-00000000f1a0', '00000000-0000-0000-0000-00000000f1b2',
       '00000000-0000-0000-0000-00000000f1a2', 'bill', 'dispositivo-2');
    perform pg_temp.igual((select status from restaurant_qr_requests where id = '00000000-0000-0000-0000-00000000f1a3'), 'pending', 'nace pendiente');
    perform pg_temp.debe_fallar($q$insert into restaurant_qr_requests (company_id, branch_id, place_id, kind, device) values
      ('00000000-0000-0000-0000-00000000f1a0', '00000000-0000-0000-0000-00000000f1b1', '00000000-0000-0000-0000-00000000f1a1', 'pay', 'x')$q$,
      '%restaurant_qr_requests_kind_check%');

    set local role authenticated;
    perform pg_temp.como('00000000-0000-0000-0000-00000000f1f2');
    perform pg_temp.igual((select count(*)::int from restaurant_qr_requests where branch_id = '00000000-0000-0000-0000-00000000f1b1'), 1, 'el cajero ve las de su sucursal');
    perform pg_temp.igual((select count(*)::int from restaurant_qr_requests where branch_id = '00000000-0000-0000-0000-00000000f1b2'), 0, 'no ve las de la otra sucursal');
    perform pg_temp.debe_fallar($q$insert into restaurant_qr_requests (company_id, branch_id, place_id, kind, device) values
      ('00000000-0000-0000-0000-00000000f1a0', '00000000-0000-0000-0000-00000000f1b1', '00000000-0000-0000-0000-00000000f1a1', 'waiter', 'x')$q$,
      '%permission denied%');
    perform pg_temp.debe_fallar($q$update restaurant_qr_requests set status = 'done'$q$, '%permission denied%');
    perform pg_temp.debe_fallar($q$delete from restaurant_qr_requests$q$, '%permission denied%');

    perform pg_temp.como('00000000-0000-0000-0000-00000000f1f1');
    perform pg_temp.igual((select count(*)::int from restaurant_qr_requests where company_id = '00000000-0000-0000-0000-00000000f1a0'), 2, 'el admin ve las dos');
    perform pg_temp.debe_fallar($q$insert into restaurant_qr_requests (company_id, branch_id, place_id, kind, device) values
      ('00000000-0000-0000-0000-00000000f1a0', '00000000-0000-0000-0000-00000000f1b1', '00000000-0000-0000-0000-00000000f1a1', 'waiter', 'x')$q$,
      '%permission denied%');
    perform pg_temp.debe_fallar($q$update restaurant_qr_requests set status = 'done'$q$, '%permission denied%');
    perform pg_temp.debe_fallar($q$delete from restaurant_qr_requests$q$, '%permission denied%');

    perform pg_temp.como('00000000-0000-0000-0000-00000000f2f1');
    perform pg_temp.igual((select count(*)::int from restaurant_qr_requests), 0, 'otra empresa no ve nada');
    reset role;
    perform pg_temp.igual(has_table_privilege('anon', 'public.restaurant_qr_requests', 'select'), false, 'anon no lee solicitudes');
    insert into rst_resultado values ('Q1 código por mesa y solicitudes', null);
  exception when others then
    insert into rst_resultado values ('Q1 código por mesa y solicitudes', sqlerrm);
  end;
end $$;

-- Datos propios de los Q2 a Q5 (no dependen de los demás casos): empresa …f5a0 con
-- el Restaurante encendido y el QR prendido en la sucursal …f5b1 (mesas, platos y
-- opciones); la sucursal …f5b2 tiene el QR apagado.
select set_config('request.jwt.claims', '', true);
insert into companies (id, name, max_users, logo_url) values
  ('00000000-0000-0000-0000-00000000f5a0', 'Prueba QR', null, 'https://prueba.invalid/logo.png');
insert into company_modules (company_id, module_key, enabled) values
  ('00000000-0000-0000-0000-00000000f5a0', 'restaurant', true);
insert into branches (id, company_id, name) values
  ('00000000-0000-0000-0000-00000000f5b1', '00000000-0000-0000-0000-00000000f5a0', 'Sucursal QR'),
  ('00000000-0000-0000-0000-00000000f5b2', '00000000-0000-0000-0000-00000000f5a0', 'Sucursal sin QR');
insert into restaurant_settings (branch_id, company_id, charge_mode, uses_tables, order_types, qr_enabled,
                                 tip_enabled, tip_order_types, tip_included) values
  ('00000000-0000-0000-0000-00000000f5b1', '00000000-0000-0000-0000-00000000f5a0', 'at_end', true,
   '{table,counter}', true, true, '{table}', false),
  ('00000000-0000-0000-0000-00000000f5b2', '00000000-0000-0000-0000-00000000f5a0', 'at_end', true,
   '{table,counter}', false, false, '{table}', false);
insert into restaurant_places (id, company_id, branch_id, name, is_active) values
  ('00000000-0000-0000-0000-00000000f5a1', '00000000-0000-0000-0000-00000000f5a0', '00000000-0000-0000-0000-00000000f5b1', 'Mesa 1', true),
  ('00000000-0000-0000-0000-00000000f5a2', '00000000-0000-0000-0000-00000000f5a0', '00000000-0000-0000-0000-00000000f5b1', 'Mesa inactiva', false),
  ('00000000-0000-0000-0000-00000000f5a3', '00000000-0000-0000-0000-00000000f5a0', '00000000-0000-0000-0000-00000000f5b2', 'Mesa sin QR', true),
  ('00000000-0000-0000-0000-00000000f5a5', '00000000-0000-0000-0000-00000000f5a0', '00000000-0000-0000-0000-00000000f5b1', 'Mesa cuentas', true),
  ('00000000-0000-0000-0000-00000000f5a6', '00000000-0000-0000-0000-00000000f5a0', '00000000-0000-0000-0000-00000000f5b1', 'Mesa ritmo', true),
  ('00000000-0000-0000-0000-00000000f5a7', '00000000-0000-0000-0000-00000000f5a0', '00000000-0000-0000-0000-00000000f5b1', 'Mesa llena', true),
  ('00000000-0000-0000-0000-00000000f5a8', '00000000-0000-0000-0000-00000000f5a0', '00000000-0000-0000-0000-00000000f5b1', 'Mesa estado', true);
insert into product_categories (id, company_id, branch_id, name) values
  ('00000000-0000-0000-0000-00000000f5c1', '00000000-0000-0000-0000-00000000f5a0', '00000000-0000-0000-0000-00000000f5b1', 'Platos');
insert into products (id, company_id, branch_id, category_id, name, price, cost, stock, tracks_stock, image, archived_at) values
  ('00000000-0000-0000-0000-00000000f5d1', '00000000-0000-0000-0000-00000000f5a0', '00000000-0000-0000-0000-00000000f5b1',
   '00000000-0000-0000-0000-00000000f5c1', 'Plato', 300, 0, 0, false, 'plato.png', null),
  ('00000000-0000-0000-0000-00000000f5d2', '00000000-0000-0000-0000-00000000f5a0', '00000000-0000-0000-0000-00000000f5b1',
   null, 'Plato 2', 100, 0, 0, false, null, null),
  ('00000000-0000-0000-0000-00000000f5d3', '00000000-0000-0000-0000-00000000f5a0', '00000000-0000-0000-0000-00000000f5b1',
   null, 'Plato agotado', 100, 0, 0, false, null, null),
  ('00000000-0000-0000-0000-00000000f5d4', '00000000-0000-0000-0000-00000000f5a0', '00000000-0000-0000-0000-00000000f5b1',
   null, 'Plato archivado', 100, 0, 0, false, null, now()),
  ('00000000-0000-0000-0000-00000000f5d5', '00000000-0000-0000-0000-00000000f5a0', '00000000-0000-0000-0000-00000000f5b2',
   null, 'Plato de la otra', 100, 0, 0, false, null, null),
  ('00000000-0000-0000-0000-00000000f5d6', '00000000-0000-0000-0000-00000000f5a0', '00000000-0000-0000-0000-00000000f5b1',
   null, 'Plato sin existencia', 100, 0, 0, true, null, null);
insert into restaurant_menu_items (branch_id, company_id, product_id, position, sold_out_on) values
  ('00000000-0000-0000-0000-00000000f5b1', '00000000-0000-0000-0000-00000000f5a0', '00000000-0000-0000-0000-00000000f5d1', 1, null),
  ('00000000-0000-0000-0000-00000000f5b1', '00000000-0000-0000-0000-00000000f5a0', '00000000-0000-0000-0000-00000000f5d2', 2, null),
  ('00000000-0000-0000-0000-00000000f5b1', '00000000-0000-0000-0000-00000000f5a0', '00000000-0000-0000-0000-00000000f5d3', 3,
   (now() at time zone 'America/Santo_Domingo')::date),
  ('00000000-0000-0000-0000-00000000f5b1', '00000000-0000-0000-0000-00000000f5a0', '00000000-0000-0000-0000-00000000f5d4', 4, null),
  ('00000000-0000-0000-0000-00000000f5b2', '00000000-0000-0000-0000-00000000f5a0', '00000000-0000-0000-0000-00000000f5d5', 1, null),
  ('00000000-0000-0000-0000-00000000f5b1', '00000000-0000-0000-0000-00000000f5a0', '00000000-0000-0000-0000-00000000f5d6', 5, null);
insert into product_option_groups (id, company_id, product_id, name, min_select, max_select, position) values
  ('00000000-0000-0000-0000-00000000f5e1', '00000000-0000-0000-0000-00000000f5a0', '00000000-0000-0000-0000-00000000f5d1', 'Arroz', 1, 1, 1),
  ('00000000-0000-0000-0000-00000000f5e2', '00000000-0000-0000-0000-00000000f5a0', '00000000-0000-0000-0000-00000000f5d1', 'Carne', 1, 1, 2),
  ('00000000-0000-0000-0000-00000000f5e3', '00000000-0000-0000-0000-00000000f5a0', '00000000-0000-0000-0000-00000000f5d2', 'Salsa', 0, 1, 1);
insert into product_options (id, company_id, group_id, name, price_delta, position, sold_out_on) values
  ('00000000-0000-0000-0000-00000000f5f1', '00000000-0000-0000-0000-00000000f5a0', '00000000-0000-0000-0000-00000000f5e1', 'Moro', 0, 1, null),
  ('00000000-0000-0000-0000-00000000f5f2', '00000000-0000-0000-0000-00000000f5a0', '00000000-0000-0000-0000-00000000f5e1', 'Blanco', 0, 2,
   (now() at time zone 'America/Santo_Domingo')::date),
  ('00000000-0000-0000-0000-00000000f5f3', '00000000-0000-0000-0000-00000000f5a0', '00000000-0000-0000-0000-00000000f5e2', 'Pollo', 0, 1, null),
  ('00000000-0000-0000-0000-00000000f5f4', '00000000-0000-0000-0000-00000000f5a0', '00000000-0000-0000-0000-00000000f5e3', 'Ajo', 20, 1, null);

-- Una empresa aparte con el QR prendido, para apagarle una cosa a la vez: devuelve
-- el código de su mesa. p_que: 'modulo' (Restaurante apagado), 'suspendida' o
-- 'sucursal' (desactivada, con la empresa y el módulo activos).
create function pg_temp.qr_aparte(p_que text) returns text
language plpgsql as $$
declare
  v_c uuid := gen_random_uuid();
  v_b uuid := gen_random_uuid();
  v_codigo text;
begin
  insert into companies (id, name, max_users) values (v_c, 'Prueba QR aparte ' || p_que, null);
  insert into branches (id, company_id, name) values (v_b, v_c, 'Aparte');
  insert into company_modules (company_id, module_key, enabled) values (v_c, 'restaurant', p_que <> 'modulo');
  insert into restaurant_settings (branch_id, company_id, charge_mode, uses_tables, order_types, qr_enabled)
    values (v_b, v_c, 'at_end', true, '{table}', true);
  insert into restaurant_places (company_id, branch_id, name) values (v_c, v_b, 'Mesa aparte')
    returning qr_code into v_codigo;
  if p_que = 'suspendida' then
    update companies set status = 'suspended' where id = v_c;
  elsif p_que = 'sucursal' then
    update branches set is_active = false where id = v_b;
  end if;
  return v_codigo;
end $$;

-- Q2. QR apagado, mesa inactiva, módulo apagado, empresa suspendida, sucursal
--     desactivada (migración 20261228120000) o un código que no existe: las tres RPC
--     fallan con «Este QR no está activo.» y no se guarda nada.
do $$
declare
  v_codigos text[];
  v_c text;
begin
  begin
    perform set_config('request.jwt.claims', '', true);
    v_codigos := array[
      (select qr_code from restaurant_places where id = '00000000-0000-0000-0000-00000000f5a3'),
      (select qr_code from restaurant_places where id = '00000000-0000-0000-0000-00000000f5a2'),
      pg_temp.qr_aparte('modulo'),
      pg_temp.qr_aparte('suspendida'),
      pg_temp.qr_aparte('sucursal'),
      'noExisteNada'];
    set local role anon;
    foreach v_c in array v_codigos loop
      perform pg_temp.debe_fallar(format('select restaurante_qr_menu(%L)', v_c), 'Este QR no está activo.');
      perform pg_temp.debe_fallar(format('select restaurante_qr_enviar(%L, %L, %L, null, null, null)',
        v_c, 'dispositivo-aaaaaaaa', 'waiter'), 'Este QR no está activo.');
      perform pg_temp.debe_fallar(format('select restaurante_qr_enviar(%L, %L, %L, %L::jsonb, null, null)',
        v_c, 'dispositivo-aaaaaaaa', 'order',
        '[{"productId":"00000000-0000-0000-0000-00000000f5d1","cantidad":1,"opciones":[]}]'), 'Este QR no está activo.');
      perform pg_temp.debe_fallar(format('select restaurante_qr_estado(%L, %L)', v_c, 'dispositivo-aaaaaaaa'), 'Este QR no está activo.');
    end loop;
    reset role;
    perform pg_temp.igual((select count(*)::int from restaurant_qr_requests
                            where company_id = '00000000-0000-0000-0000-00000000f5a0'
                               or company_id in (select id from companies where name like 'Prueba QR aparte%')), 0, 'no se guardó nada');
    insert into rst_resultado values ('Q2 QR inactivo', null);
  exception when others then
    insert into rst_resultado values ('Q2 QR inactivo', sqlerrm);
  end;
end $$;

-- Q3. Sin sesión (anon) el menú trae solo lo disponible hoy: ni el agotado, ni el
--     archivado, ni el que no tiene existencia, ni el de otra sucursal; sin la opción
--     agotada. La tabla de solicitudes no se lee.
do $$
declare
  v_codigo text;
  v_menu jsonb;
  v_plato jsonb;
begin
  begin
    perform set_config('request.jwt.claims', '', true);
    select qr_code into v_codigo from restaurant_places where id = '00000000-0000-0000-0000-00000000f5a1';
    set local role anon;
    v_menu := restaurante_qr_menu(v_codigo);
    perform pg_temp.igual((select array_agg(x ->> 'nombre' order by x ->> 'nombre') from jsonb_array_elements(v_menu -> 'platos') x),
                          array['Plato', 'Plato 2'], 'solo los disponibles');
    perform pg_temp.igual(v_menu ->> 'negocio', 'Prueba QR', 'negocio');
    perform pg_temp.igual(v_menu ->> 'logo', 'https://prueba.invalid/logo.png', 'logo de la empresa');
    perform pg_temp.igual(v_menu ->> 'sucursal', 'Sucursal QR', 'sucursal');
    perform pg_temp.igual(v_menu ->> 'mesa', 'Mesa 1', 'mesa');
    perform pg_temp.igual((v_menu ->> 'hoy')::date, (now() at time zone 'America/Santo_Domingo')::date, 'hoy');
    perform pg_temp.igual((v_menu ->> 'itbisIncluido')::boolean, false, 'itbis incluido');
    perform pg_temp.igual((v_menu -> 'propina' ->> 'aplica')::boolean, true, 'propina aplica');
    perform pg_temp.igual((v_menu -> 'propina' ->> 'incluida')::boolean, false, 'propina incluida');
    select x into v_plato from jsonb_array_elements(v_menu -> 'platos') x where x ->> 'nombre' = 'Plato';
    perform pg_temp.igual(v_plato ->> 'categoria', 'Platos', 'categoría');
    perform pg_temp.igual(v_plato ->> 'imagen', 'plato.png', 'imagen');
    perform pg_temp.igual((v_plato ->> 'precio')::numeric, 300::numeric, 'precio');
    perform pg_temp.igual(jsonb_array_length(v_plato -> 'grupos'), 2, 'dos grupos');
    perform pg_temp.igual((select array_agg(o ->> 'nombre') from jsonb_array_elements(v_plato -> 'grupos' -> 0 -> 'opciones') o),
                          array['Moro'], 'sin la opción agotada');
    perform pg_temp.igual((select x ->> 'categoria' from jsonb_array_elements(v_menu -> 'platos') x where x ->> 'nombre' = 'Plato 2'),
                          'Otros', 'sin categoría');
    perform pg_temp.debe_fallar('select count(*) from restaurant_qr_requests', '%permission denied%');
    perform pg_temp.debe_fallar(format('select _restaurante_qr_mesa(%L)', v_codigo), '%permission denied%');
    reset role;
    insert into rst_resultado values ('Q3 menú público', null);
  exception when others then
    insert into rst_resultado values ('Q3 menú público', sqlerrm);
  end;
end $$;

-- Q4. Un pedido válido queda pendiente con el nombre armado en el servidor; los
--     inválidos fallan y no dejan nada.
do $$
declare
  v_codigo text;
  v_id uuid;
  v_fila restaurant_qr_requests;
  v_sql text := 'select restaurante_qr_enviar(%L, %L, ''order'', %L::jsonb, null, null)';
  v_dev text := 'dispositivo-aaaaaaaa';
  v_31 jsonb;
begin
  begin
    perform set_config('request.jwt.claims', '', true);
    select qr_code into v_codigo from restaurant_places where id = '00000000-0000-0000-0000-00000000f5a1';
    select jsonb_agg('{"productId":"00000000-0000-0000-0000-00000000f5d2","cantidad":1}'::jsonb) into v_31
      from generate_series(1, 31);
    set local role anon;
    v_id := restaurante_qr_enviar(v_codigo, v_dev, 'order',
      '[{"productId":"00000000-0000-0000-0000-00000000f5d1","cantidad":2,
         "opciones":["00000000-0000-0000-0000-00000000f5f3","00000000-0000-0000-0000-00000000f5f1"],"nota":" sin sal "}]'::jsonb,
      '  Ana ', ' para llevar ');
    reset role;
    select * into v_fila from restaurant_qr_requests where id = v_id;
    perform pg_temp.igual(v_fila.status, 'pending', 'pendiente');
    perform pg_temp.igual(v_fila.kind, 'order', 'tipo');
    perform pg_temp.igual(v_fila.device, v_dev, 'dispositivo');
    perform pg_temp.igual(v_fila.customer_name, 'Ana', 'nombre del cliente');
    perform pg_temp.igual(v_fila.note, 'para llevar', 'nota del pedido');
    perform pg_temp.igual(v_fila.place_id, '00000000-0000-0000-0000-00000000f5a1'::uuid, 'mesa');
    perform pg_temp.igual(v_fila.lines -> 0 ->> 'nombre', 'Plato (Moro, Pollo)', 'nombre armado');
    perform pg_temp.igual((v_fila.lines -> 0 ->> 'cantidad')::int, 2, 'cantidad');
    perform pg_temp.igual(v_fila.lines -> 0 ->> 'nota', 'sin sal', 'nota del plato');

    set local role anon;
    perform pg_temp.debe_fallar(format(v_sql, v_codigo, v_dev,
      '[{"productId":"00000000-0000-0000-0000-00000000f5d5","cantidad":1,"opciones":[]}]'), '«Plato de la otra» no hay hoy.');
    perform pg_temp.debe_fallar(format(v_sql, v_codigo, v_dev,
      '[{"productId":"00000000-0000-0000-0000-00000000f5d1","cantidad":1,"opciones":["00000000-0000-0000-0000-00000000f5f4"]}]'),
      'Esa opción no es de este plato.');
    perform pg_temp.debe_fallar(format(v_sql, v_codigo, v_dev,
      '[{"productId":"00000000-0000-0000-0000-00000000f5d1","cantidad":1,"opciones":["00000000-0000-0000-0000-00000000f5f2"]}]'),
      '«Blanco» no hay hoy.');
    perform pg_temp.debe_fallar(format(v_sql, v_codigo, v_dev,
      '[{"productId":"00000000-0000-0000-0000-00000000f5d3","cantidad":1}]'), '«Plato agotado» no hay hoy.');
    perform pg_temp.debe_fallar(format(v_sql, v_codigo, v_dev,
      '[{"productId":"00000000-0000-0000-0000-00000000f5d2","cantidad":0}]'), 'La cantidad debe ser%');
    perform pg_temp.debe_fallar(format(v_sql, v_codigo, v_dev,
      '[{"productId":"00000000-0000-0000-0000-00000000f5d2","cantidad":21}]'), 'La cantidad debe ser%');
    perform pg_temp.debe_fallar(format(v_sql, v_codigo, v_dev,
      '[{"productId":"00000000-0000-0000-0000-00000000f5d2","cantidad":1.5}]'), 'La cantidad debe ser%');
    perform pg_temp.debe_fallar(format(v_sql, v_codigo, v_dev, v_31::text), 'Son demasiados platos%');
    perform pg_temp.debe_fallar(format(v_sql, v_codigo, v_dev, '[]'), 'Agrega al menos un plato.');
    perform pg_temp.debe_fallar(format(v_sql, v_codigo, 'corto-1234',
      '[{"productId":"00000000-0000-0000-0000-00000000f5d2","cantidad":1}]'), 'No se pudo identificar%');
    perform pg_temp.debe_fallar(format('select restaurante_qr_enviar(%L, %L, ''order'', %L::jsonb, %L, null)', v_codigo, v_dev,
      '[{"productId":"00000000-0000-0000-0000-00000000f5d2","cantidad":1}]', repeat('x', 41)), 'El nombre es muy largo.');
    perform pg_temp.debe_fallar(format('select restaurante_qr_enviar(%L, %L, ''order'', %L::jsonb, null, %L)', v_codigo, v_dev,
      '[{"productId":"00000000-0000-0000-0000-00000000f5d2","cantidad":1}]', repeat('x', 201)), 'La nota es muy larga.');
    perform pg_temp.debe_fallar(format(v_sql, v_codigo, v_dev,
      format('[{"productId":"00000000-0000-0000-0000-00000000f5d2","cantidad":1,"nota":%s}]', to_jsonb(repeat('x', 141))::text)),
      'La nota del plato es muy larga.');
    reset role;
    perform pg_temp.igual((select count(*)::int from restaurant_qr_requests where place_id = '00000000-0000-0000-0000-00000000f5a1'),
                          1, 'los inválidos no dejaron nada');
    insert into rst_resultado values ('Q4 enviar un pedido', null);
  exception when others then
    insert into rst_resultado values ('Q4 enviar un pedido', sqlerrm);
  end;
end $$;

-- Q5. Diez «pedir la cuenta» dejan una sola pendiente; el sexto envío en el mismo
--     minuto se corta; con 10 pendientes ya no entran pedidos pero sí se llama al
--     camarero; el estado solo trae lo de ese dispositivo y la cuenta abierta.
do $$
declare
  v_a text;
  v_ids uuid[] := '{}';
  v_est jsonb;
  v_ord uuid := gen_random_uuid();
begin
  begin
    perform set_config('request.jwt.claims', '', true);
    select qr_code into v_a from restaurant_places where id = '00000000-0000-0000-0000-00000000f5a5';
    set local role anon;
    for i in 1..10 loop
      v_ids := v_ids || restaurante_qr_enviar(v_a, 'dispositivo-aaaaaaaa', 'bill', null, null, null);
    end loop;
    reset role;
    perform pg_temp.igual((select count(distinct x)::int from unnest(v_ids) x), 1, 'el mismo id las diez veces');
    perform pg_temp.igual((select count(*)::int from restaurant_qr_requests where place_id = '00000000-0000-0000-0000-00000000f5a5'), 1, 'una sola fila');

    -- Cinco pedidos pasan; el sexto, no.
    select qr_code into v_a from restaurant_places where id = '00000000-0000-0000-0000-00000000f5a6';
    set local role anon;
    for i in 1..5 loop
      perform restaurante_qr_enviar(v_a, 'dispositivo-aaaaaaaa', 'order',
        '[{"productId":"00000000-0000-0000-0000-00000000f5d2","cantidad":1}]'::jsonb, null, null);
    end loop;
    perform pg_temp.debe_fallar(format('select restaurante_qr_enviar(%L, ''dispositivo-aaaaaaaa'', ''order'', %L::jsonb, null, null)', v_a,
      '[{"productId":"00000000-0000-0000-0000-00000000f5d2","cantidad":1}]'), 'Espera un momento antes de enviar otra vez.');
    reset role;
    perform pg_temp.igual((select count(*)::int from restaurant_qr_requests where place_id = '00000000-0000-0000-0000-00000000f5a6'), 5, 'cinco filas');

    -- Diez pendientes (viejas): el pedido ya no entra, el camarero sí.
    insert into restaurant_qr_requests (company_id, branch_id, place_id, kind, device, created_at)
      select '00000000-0000-0000-0000-00000000f5a0', '00000000-0000-0000-0000-00000000f5b1',
             '00000000-0000-0000-0000-00000000f5a7', 'order', 'dispositivo-viejo-aaaa', now() - interval '1 hour'
        from generate_series(1, 10);
    select qr_code into v_a from restaurant_places where id = '00000000-0000-0000-0000-00000000f5a7';
    set local role anon;
    perform pg_temp.debe_fallar(format('select restaurante_qr_enviar(%L, ''dispositivo-aaaaaaaa'', ''order'', %L::jsonb, null, null)', v_a,
      '[{"productId":"00000000-0000-0000-0000-00000000f5d2","cantidad":1}]'),
      'Hay muchas solicitudes sin atender en esta mesa. Llama al camarero.');
    perform restaurante_qr_enviar(v_a, 'dispositivo-aaaaaaaa', 'waiter', null, null, null);
    reset role;

    -- Estado: dos dispositivos en la misma mesa y una cuenta abierta con un plato anulado.
    select qr_code into v_a from restaurant_places where id = '00000000-0000-0000-0000-00000000f5a8';
    set local role anon;
    perform restaurante_qr_enviar(v_a, 'dispositivo-aaaaaaaa', 'waiter', null, null, null);
    perform restaurante_qr_enviar(v_a, 'dispositivo-bbbbbbbb', 'bill', null, null, null);
    v_est := restaurante_qr_estado(v_a, 'dispositivo-aaaaaaaa');
    perform pg_temp.igual(jsonb_array_length(v_est -> 'solicitudes'), 1, 'solo las de ese dispositivo');
    perform pg_temp.igual(v_est -> 'solicitudes' -> 0 ->> 'tipo', 'waiter', 'tipo de la solicitud');
    perform pg_temp.igual(v_est -> 'solicitudes' -> 0 ->> 'estado', 'pending', 'estado de la solicitud');
    perform pg_temp.igual(v_est -> 'pedido', 'null'::jsonb, 'sin cuenta todavía');
    reset role;

    insert into restaurant_orders (id, company_id, branch_id, number, business_date, place_id, order_type, status) values
      (v_ord, '00000000-0000-0000-0000-00000000f5a0', '00000000-0000-0000-0000-00000000f5b1', 1,
       (now() at time zone 'America/Santo_Domingo')::date, '00000000-0000-0000-0000-00000000f5a8', 'table', 'open');
    insert into restaurant_order_items (company_id, order_id, branch_id, product_id, name, quantity, unit_price, status) values
      ('00000000-0000-0000-0000-00000000f5a0', v_ord, '00000000-0000-0000-0000-00000000f5b1', '00000000-0000-0000-0000-00000000f5d2', 'Plato 2', 2, 100, 'in_kitchen'),
      ('00000000-0000-0000-0000-00000000f5a0', v_ord, '00000000-0000-0000-0000-00000000f5b1', '00000000-0000-0000-0000-00000000f5d2', 'Plato anulado', 1, 100, 'void');
    set local role anon;
    v_est := restaurante_qr_estado(v_a, 'dispositivo-bbbbbbbb');
    perform pg_temp.igual((v_est -> 'pedido' ->> 'numero')::int, 1, 'número de la cuenta');
    perform pg_temp.igual(jsonb_array_length(v_est -> 'pedido' -> 'platos'), 1, 'sin anulados');
    perform pg_temp.igual(v_est -> 'pedido' -> 'platos' -> 0 ->> 'nombre', 'Plato 2', 'nombre del plato');
    perform pg_temp.igual((v_est -> 'pedido' -> 'platos' -> 0 ->> 'cantidad')::numeric, 2::numeric, 'cantidad del plato');
    perform pg_temp.igual(v_est -> 'solicitudes' -> 0 ->> 'tipo', 'bill', 'la del otro dispositivo');
    reset role;
    insert into rst_resultado values ('Q5 límites y estado', null);
  exception when others then
    insert into rst_resultado values ('Q5 límites y estado', sqlerrm);
  end;
end $$;

-- Datos propios de los Q6 a Q9 (en la empresa …f1a0, con sus usuarios): sucursal …f6b1
-- (cobrar al final, QR prendido) y …f6b2 (cobrar al pedir). …f1f2 es camarero en las
-- dos (restaurant ver/crear/editar, sin restaurant-config) y …f1f6 solo tiene pos en …f6b1.
select set_config('request.jwt.claims', '', true);
insert into branches (id, company_id, name) values
  ('00000000-0000-0000-0000-00000000f6b1', '00000000-0000-0000-0000-00000000f1a0', 'QR al final'),
  ('00000000-0000-0000-0000-00000000f6b2', '00000000-0000-0000-0000-00000000f1a0', 'QR al pedir');
insert into company_modules (company_id, module_key, enabled)
  select '00000000-0000-0000-0000-00000000f1a0', 'restaurant', true
   where not exists (select 1 from company_modules
                      where company_id = '00000000-0000-0000-0000-00000000f1a0' and module_key = 'restaurant');
update company_modules set enabled = true
 where company_id = '00000000-0000-0000-0000-00000000f1a0' and module_key = 'restaurant';
insert into restaurant_settings (branch_id, company_id, charge_mode, uses_tables, order_types, qr_enabled) values
  ('00000000-0000-0000-0000-00000000f6b1', '00000000-0000-0000-0000-00000000f1a0', 'at_end', true, '{table,counter}', true),
  ('00000000-0000-0000-0000-00000000f6b2', '00000000-0000-0000-0000-00000000f1a0', 'upfront', true, '{table,counter}', false);
insert into profile_branches (profile_id, branch_id, company_id, role_id) values
  ('00000000-0000-0000-0000-00000000f1f2', '00000000-0000-0000-0000-00000000f6b1', '00000000-0000-0000-0000-00000000f1a0', '00000000-0000-0000-0000-00000000f1d1'),
  ('00000000-0000-0000-0000-00000000f1f2', '00000000-0000-0000-0000-00000000f6b2', '00000000-0000-0000-0000-00000000f1a0', '00000000-0000-0000-0000-00000000f1d1'),
  ('00000000-0000-0000-0000-00000000f1f6', '00000000-0000-0000-0000-00000000f6b1', '00000000-0000-0000-0000-00000000f1a0', '00000000-0000-0000-0000-00000000f1d3');
insert into restaurant_places (id, company_id, branch_id, name) values
  ('00000000-0000-0000-0000-00000000f6a1', '00000000-0000-0000-0000-00000000f1a0', '00000000-0000-0000-0000-00000000f6b1', 'Mesa Q6 1'),
  ('00000000-0000-0000-0000-00000000f6a2', '00000000-0000-0000-0000-00000000f1a0', '00000000-0000-0000-0000-00000000f6b2', 'Mesa Q6 2'),
  ('00000000-0000-0000-0000-00000000f6a3', '00000000-0000-0000-0000-00000000f1a0', '00000000-0000-0000-0000-00000000f6b1', 'Mesa Q7'),
  ('00000000-0000-0000-0000-00000000f6a4', '00000000-0000-0000-0000-00000000f1a0', '00000000-0000-0000-0000-00000000f6b1', 'Mesa Q8 a'),
  ('00000000-0000-0000-0000-00000000f6a5', '00000000-0000-0000-0000-00000000f1a0', '00000000-0000-0000-0000-00000000f6b1', 'Mesa Q8 b');
insert into products (id, company_id, branch_id, name, price, cost, stock, tracks_stock) values
  ('00000000-0000-0000-0000-00000000f6d1', '00000000-0000-0000-0000-00000000f1a0', '00000000-0000-0000-0000-00000000f6b1', 'Plato A', 100, 0, 0, false),
  ('00000000-0000-0000-0000-00000000f6d2', '00000000-0000-0000-0000-00000000f1a0', '00000000-0000-0000-0000-00000000f6b1', 'Plato B', 200, 0, 0, false),
  ('00000000-0000-0000-0000-00000000f6d3', '00000000-0000-0000-0000-00000000f1a0', '00000000-0000-0000-0000-00000000f6b1', 'Plato C', 50, 0, 0, false);
insert into restaurant_menu_items (branch_id, company_id, product_id, position) values
  ('00000000-0000-0000-0000-00000000f6b1', '00000000-0000-0000-0000-00000000f1a0', '00000000-0000-0000-0000-00000000f6d1', 1),
  ('00000000-0000-0000-0000-00000000f6b1', '00000000-0000-0000-0000-00000000f1a0', '00000000-0000-0000-0000-00000000f6d2', 2),
  ('00000000-0000-0000-0000-00000000f6b1', '00000000-0000-0000-0000-00000000f1a0', '00000000-0000-0000-0000-00000000f6d3', 3),
  ('00000000-0000-0000-0000-00000000f6b2', '00000000-0000-0000-0000-00000000f1a0', '00000000-0000-0000-0000-00000000f6d1', 1),
  ('00000000-0000-0000-0000-00000000f6b2', '00000000-0000-0000-0000-00000000f1a0', '00000000-0000-0000-0000-00000000f6d2', 2);
insert into product_option_groups (id, company_id, product_id, name, min_select, max_select, position) values
  ('00000000-0000-0000-0000-00000000f6e1', '00000000-0000-0000-0000-00000000f1a0', '00000000-0000-0000-0000-00000000f6d1', 'Salsa', 0, 1, 1);
insert into product_options (id, company_id, group_id, name, price_delta, position) values
  ('00000000-0000-0000-0000-00000000f6f1', '00000000-0000-0000-0000-00000000f1a0', '00000000-0000-0000-0000-00000000f6e1', 'Ajo', 20, 1);

-- Q6. El camarero acepta un pedido del QR: en una mesa libre (cobrar al final) se abre
--     la cuenta y los platos salen a cocina con su precio y opciones; cobrando al pedir
--     quedan por enviar; con la mesa ya abierta se suman a esa cuenta.
do $$
declare
  v_o uuid;
  v_o2 uuid;
  v_o3 uuid;
  v_it restaurant_order_items;
begin
  begin
    perform set_config('request.jwt.claims', '', true);
    insert into restaurant_qr_requests (id, company_id, branch_id, place_id, kind, lines, customer_name, device) values
      ('00000000-0000-0000-0000-00000000f6c1', '00000000-0000-0000-0000-00000000f1a0', '00000000-0000-0000-0000-00000000f6b1',
       '00000000-0000-0000-0000-00000000f6a1', 'order',
       '[{"productId":"00000000-0000-0000-0000-00000000f6d1","cantidad":2,"opciones":["00000000-0000-0000-0000-00000000f6f1"],"nota":"sin sal","nombre":"Plato A (Ajo)"},
         {"productId":"00000000-0000-0000-0000-00000000f6d2","cantidad":1,"opciones":[],"nota":null,"nombre":"Plato B"}]'::jsonb,
       'Ana', 'dispositivo-aaaaaaaa'),
      ('00000000-0000-0000-0000-00000000f6c2', '00000000-0000-0000-0000-00000000f1a0', '00000000-0000-0000-0000-00000000f6b2',
       '00000000-0000-0000-0000-00000000f6a2', 'order',
       '[{"productId":"00000000-0000-0000-0000-00000000f6d2","cantidad":1,"opciones":[],"nota":null,"nombre":"Plato B"}]'::jsonb,
       null, 'dispositivo-aaaaaaaa'),
      ('00000000-0000-0000-0000-00000000f6c3', '00000000-0000-0000-0000-00000000f1a0', '00000000-0000-0000-0000-00000000f6b1',
       '00000000-0000-0000-0000-00000000f6a1', 'order',
       '[{"productId":"00000000-0000-0000-0000-00000000f6d2","cantidad":3,"opciones":[],"nota":null,"nombre":"Plato B"}]'::jsonb,
       null, 'dispositivo-bbbbbbbb');

    set local role authenticated;
    perform pg_temp.como('00000000-0000-0000-0000-00000000f1f2');
    v_o := restaurante_qr_aceptar('00000000-0000-0000-0000-00000000f6c1');
    v_o2 := restaurante_qr_aceptar('00000000-0000-0000-0000-00000000f6c2');
    reset role;

    perform pg_temp.igual((select place_id from restaurant_orders where id = v_o), '00000000-0000-0000-0000-00000000f6a1'::uuid, 'cuenta de la mesa');
    perform pg_temp.igual((select order_type from restaurant_orders where id = v_o), 'table', 'cuenta de mesa');
    perform pg_temp.igual((select customer_name from restaurant_orders where id = v_o), 'Ana', 'nombre en la cuenta');
    perform pg_temp.igual((select count(*)::int from restaurant_order_items where order_id = v_o), 2, 'dos platos');
    perform pg_temp.igual((select count(*)::int from restaurant_order_items where order_id = v_o and status = 'in_kitchen'), 2, 'los dos en cocina');
    select * into v_it from restaurant_order_items where order_id = v_o and product_id = '00000000-0000-0000-0000-00000000f6d1';
    perform pg_temp.igual(v_it.unit_price, 120::numeric, 'precio con la opción');
    perform pg_temp.igual(v_it.quantity, 2::numeric, 'cantidad');
    perform pg_temp.igual(v_it.note, 'sin sal', 'nota del plato');
    perform pg_temp.igual(v_it.name, 'Plato A (Ajo)', 'nombre del plato');
    perform pg_temp.igual(jsonb_array_length(v_it.options), 1, 'la opción quedó');
    perform pg_temp.igual((select status from restaurant_qr_requests where id = '00000000-0000-0000-0000-00000000f6c1'), 'accepted', 'aceptada');
    perform pg_temp.igual((select order_id from restaurant_qr_requests where id = '00000000-0000-0000-0000-00000000f6c1'), v_o, 'su cuenta');
    perform pg_temp.igual((select handled_by from restaurant_qr_requests where id = '00000000-0000-0000-0000-00000000f6c1'),
                          '00000000-0000-0000-0000-00000000f1f2'::uuid, 'quién la atendió');
    perform pg_temp.igual((select handled_at is not null from restaurant_qr_requests where id = '00000000-0000-0000-0000-00000000f6c1'), true, 'cuándo');

    -- Cobrar al pedir: los platos esperan.
    perform pg_temp.igual((select count(*)::int from restaurant_order_items where order_id = v_o2 and status = 'pending'), 1, 'por enviar');
    perform pg_temp.igual((select status from restaurant_qr_requests where id = '00000000-0000-0000-0000-00000000f6c2'), 'accepted', 'aceptada al pedir');

    -- Con la mesa ya abierta se suma a la misma cuenta.
    set local role authenticated;
    perform pg_temp.como('00000000-0000-0000-0000-00000000f1f2');
    v_o3 := restaurante_qr_aceptar('00000000-0000-0000-0000-00000000f6c3');
    reset role;
    perform pg_temp.igual(v_o3, v_o, 'la misma cuenta');
    perform pg_temp.igual((select count(*)::int from restaurant_order_items where order_id = v_o), 3, 'tres platos en la cuenta');
    perform pg_temp.igual((select count(*)::int from restaurant_order_items where order_id = v_o and status = 'in_kitchen'), 3, 'todos en cocina');
    perform pg_temp.igual((select count(*)::int from restaurant_orders where place_id = '00000000-0000-0000-0000-00000000f6a1'), 1, 'una sola cuenta');
    insert into rst_resultado values ('Q6 aceptar un pedido', null);
  exception when others then
    insert into rst_resultado values ('Q6 aceptar un pedido', sqlerrm);
  end;
end $$;

-- Q7. Un plato que se agotó entre el pedido y el camarero: aceptar falla entero, no
--     queda cuenta ni platos, la solicitud sigue pendiente y se puede rechazar.
do $$
begin
  begin
    perform set_config('request.jwt.claims', '', true);
    insert into restaurant_qr_requests (id, company_id, branch_id, place_id, kind, lines, device) values
      ('00000000-0000-0000-0000-00000000f6c4', '00000000-0000-0000-0000-00000000f1a0', '00000000-0000-0000-0000-00000000f6b1',
       '00000000-0000-0000-0000-00000000f6a3', 'order',
       '[{"productId":"00000000-0000-0000-0000-00000000f6d2","cantidad":1,"opciones":[],"nota":null,"nombre":"Plato B"},
         {"productId":"00000000-0000-0000-0000-00000000f6d3","cantidad":1,"opciones":[],"nota":null,"nombre":"Plato C"}]'::jsonb,
       'dispositivo-aaaaaaaa');
    update restaurant_menu_items set sold_out_on = (now() at time zone 'America/Santo_Domingo')::date
     where branch_id = '00000000-0000-0000-0000-00000000f6b1' and product_id = '00000000-0000-0000-0000-00000000f6d3';

    set local role authenticated;
    perform pg_temp.como('00000000-0000-0000-0000-00000000f1f2');
    perform pg_temp.debe_fallar($q$select restaurante_qr_aceptar('00000000-0000-0000-0000-00000000f6c4')$q$, '«Plato C» no hay hoy.');
    reset role;
    perform pg_temp.igual((select count(*)::int from restaurant_orders where place_id = '00000000-0000-0000-0000-00000000f6a3'), 0, 'no quedó cuenta');
    perform pg_temp.igual((select count(*)::int from restaurant_order_items
                            where branch_id = '00000000-0000-0000-0000-00000000f6b1' and name = 'Plato C'), 0, 'no quedó el plato agotado');
    perform pg_temp.igual((select count(*)::int from restaurant_order_items i join restaurant_orders o on o.id = i.order_id
                            where o.place_id = '00000000-0000-0000-0000-00000000f6a3'), 0, 'no quedó ningún plato');
    perform pg_temp.igual((select status from restaurant_qr_requests where id = '00000000-0000-0000-0000-00000000f6c4'), 'pending', 'sigue pendiente');
    perform pg_temp.igual((select order_id from restaurant_qr_requests where id = '00000000-0000-0000-0000-00000000f6c4'), null::uuid, 'sin cuenta');

    set local role authenticated;
    perform pg_temp.como('00000000-0000-0000-0000-00000000f1f2');
    perform restaurante_qr_rechazar('00000000-0000-0000-0000-00000000f6c4', '  Se acabó  ');
    reset role;
    perform pg_temp.igual((select status from restaurant_qr_requests where id = '00000000-0000-0000-0000-00000000f6c4'), 'rejected', 'rechazada');
    perform pg_temp.igual((select reject_reason from restaurant_qr_requests where id = '00000000-0000-0000-0000-00000000f6c4'), 'Se acabó', 'motivo recortado');
    perform pg_temp.igual((select handled_by from restaurant_qr_requests where id = '00000000-0000-0000-0000-00000000f6c4'),
                          '00000000-0000-0000-0000-00000000f1f2'::uuid, 'quién la rechazó');
    insert into rst_resultado values ('Q7 plato agotado al aceptar', null);
  exception when others then
    insert into rst_resultado values ('Q7 plato agotado al aceptar', sqlerrm);
  end;
end $$;

-- Q8. Atender dos veces la misma no duplica; quien solo tiene pos y otra empresa no
--     pueden; cada tipo de solicitud tiene su acción; el motivo tiene tope.
do $$
declare
  v uuid;
begin
  begin
    perform set_config('request.jwt.claims', '', true);
    insert into restaurant_qr_requests (id, company_id, branch_id, place_id, kind, lines, device) values
      ('00000000-0000-0000-0000-00000000f6c5', '00000000-0000-0000-0000-00000000f1a0', '00000000-0000-0000-0000-00000000f6b1',
       '00000000-0000-0000-0000-00000000f6a4', 'order',
       '[{"productId":"00000000-0000-0000-0000-00000000f6d2","cantidad":1,"opciones":[],"nota":null,"nombre":"Plato B"}]'::jsonb,
       'dispositivo-aaaaaaaa'),
      ('00000000-0000-0000-0000-00000000f6c6', '00000000-0000-0000-0000-00000000f1a0', '00000000-0000-0000-0000-00000000f6b1',
       '00000000-0000-0000-0000-00000000f6a5', 'order',
       '[{"productId":"00000000-0000-0000-0000-00000000f6d2","cantidad":1,"opciones":[],"nota":null,"nombre":"Plato B"}]'::jsonb,
       'dispositivo-aaaaaaaa'),
      ('00000000-0000-0000-0000-00000000f6c7', '00000000-0000-0000-0000-00000000f1a0', '00000000-0000-0000-0000-00000000f6b1',
       '00000000-0000-0000-0000-00000000f6a5', 'waiter', '[]'::jsonb, 'dispositivo-aaaaaaaa'),
      ('00000000-0000-0000-0000-00000000f6c8', '00000000-0000-0000-0000-00000000f1a0', '00000000-0000-0000-0000-00000000f6b1',
       '00000000-0000-0000-0000-00000000f6a5', 'bill', '[]'::jsonb, 'dispositivo-aaaaaaaa');

    set local role authenticated;
    perform pg_temp.como('00000000-0000-0000-0000-00000000f1f2');
    v := restaurante_qr_aceptar('00000000-0000-0000-0000-00000000f6c5');
    perform pg_temp.debe_fallar($q$select restaurante_qr_aceptar('00000000-0000-0000-0000-00000000f6c5')$q$, 'Esa solicitud ya se atendió.');
    perform pg_temp.igual((select count(*)::int from restaurant_order_items where order_id = v), 1, 'los platos una sola vez');

    -- Solo pos, y otra empresa: no la ven.
    perform pg_temp.como('00000000-0000-0000-0000-00000000f1f6');
    perform pg_temp.debe_fallar($q$select restaurante_qr_aceptar('00000000-0000-0000-0000-00000000f6c6')$q$, 'Solicitud no encontrada.');
    perform pg_temp.debe_fallar($q$select restaurante_qr_rechazar('00000000-0000-0000-0000-00000000f6c6', 'no')$q$, 'Solicitud no encontrada.');
    perform pg_temp.debe_fallar($q$select restaurante_qr_atender('00000000-0000-0000-0000-00000000f6c7')$q$, 'Solicitud no encontrada.');
    perform pg_temp.como('00000000-0000-0000-0000-00000000f2f1');
    perform pg_temp.debe_fallar($q$select restaurante_qr_aceptar('00000000-0000-0000-0000-00000000f6c6')$q$, 'Solicitud no encontrada.');
    perform pg_temp.debe_fallar($q$select restaurante_qr_rechazar('00000000-0000-0000-0000-00000000f6c6', 'no')$q$, 'Solicitud no encontrada.');
    perform pg_temp.debe_fallar($q$select restaurante_qr_atender('00000000-0000-0000-0000-00000000f6c7')$q$, 'Solicitud no encontrada.');

    -- Cada tipo con su acción.
    perform pg_temp.como('00000000-0000-0000-0000-00000000f1f2');
    perform pg_temp.debe_fallar($q$select restaurante_qr_aceptar('00000000-0000-0000-0000-00000000f6c7')$q$, 'Esa solicitud no es un pedido.');
    perform pg_temp.debe_fallar($q$select restaurante_qr_atender('00000000-0000-0000-0000-00000000f6c6')$q$, 'Los pedidos se aceptan o se rechazan.');
    perform pg_temp.debe_fallar(format('select restaurante_qr_rechazar(%L, %L)', '00000000-0000-0000-0000-00000000f6c6', repeat('x', 201)),
                                'El motivo es muy largo.');
    perform restaurante_qr_atender('00000000-0000-0000-0000-00000000f6c7');
    perform pg_temp.debe_fallar($q$select restaurante_qr_atender('00000000-0000-0000-0000-00000000f6c7')$q$, 'Esa solicitud ya se atendió.');
    perform pg_temp.debe_fallar($q$select restaurante_qr_rechazar('00000000-0000-0000-0000-00000000f6c7', null)$q$, 'Esa solicitud ya se atendió.');
    perform restaurante_qr_rechazar('00000000-0000-0000-0000-00000000f6c8', '   ');
    reset role;

    perform pg_temp.igual((select status from restaurant_qr_requests where id = '00000000-0000-0000-0000-00000000f6c6'), 'pending', 'la de pos y la ajena no se tocaron');
    perform pg_temp.igual((select status from restaurant_qr_requests where id = '00000000-0000-0000-0000-00000000f6c7'), 'done', 'atendida');
    perform pg_temp.igual((select handled_by from restaurant_qr_requests where id = '00000000-0000-0000-0000-00000000f6c7'),
                          '00000000-0000-0000-0000-00000000f1f2'::uuid, 'quién la atendió');
    perform pg_temp.igual((select status from restaurant_qr_requests where id = '00000000-0000-0000-0000-00000000f6c8'), 'rejected', 'rechazada');
    perform pg_temp.igual((select reject_reason from restaurant_qr_requests where id = '00000000-0000-0000-0000-00000000f6c8'), null::text, 'sin motivo');
    insert into rst_resultado values ('Q8 atender una vez y con permiso', null);
  exception when others then
    insert into rst_resultado values ('Q8 atender una vez y con permiso', sqlerrm);
  end;
end $$;

-- Q9. Un código nuevo para la mesa: el viejo deja de servir y el nuevo sí; las
--     solicitudes viejas se quedan; sin restaurant-config, otra empresa o anon, no.
do $$
declare
  v_viejo text;
  v_nuevo text;
  v_antes int;
begin
  begin
    perform set_config('request.jwt.claims', '', true);
    select qr_code into v_viejo from restaurant_places where id = '00000000-0000-0000-0000-00000000f6a1';
    select count(*)::int into v_antes from restaurant_qr_requests where place_id = '00000000-0000-0000-0000-00000000f6a1';

    set local role authenticated;
    perform pg_temp.como('00000000-0000-0000-0000-00000000f1f2');
    perform pg_temp.debe_fallar($q$select restaurante_qr_nuevo_codigo('00000000-0000-0000-0000-00000000f6a1')$q$,
                                'Tu rol no permite configurar el restaurante.');
    perform pg_temp.como('00000000-0000-0000-0000-00000000f2f1');
    perform pg_temp.debe_fallar($q$select restaurante_qr_nuevo_codigo('00000000-0000-0000-0000-00000000f6a1')$q$,
                                'Tu rol no permite configurar el restaurante.');
    perform pg_temp.como('00000000-0000-0000-0000-00000000f1f1');
    perform pg_temp.debe_fallar($q$select restaurante_qr_nuevo_codigo('00000000-0000-0000-0000-0000000000ff')$q$, 'Mesa no encontrada.');
    v_nuevo := restaurante_qr_nuevo_codigo('00000000-0000-0000-0000-00000000f6a1');
    reset role;

    perform pg_temp.igual(v_nuevo <> v_viejo, true, 'otro código');
    perform pg_temp.igual(v_nuevo ~ '^[23456789abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ]{12}$', true, 'formato');
    perform pg_temp.igual((select qr_code from restaurant_places where id = '00000000-0000-0000-0000-00000000f6a1'), v_nuevo, 'quedó en la mesa');
    perform pg_temp.igual((select count(*)::int from restaurant_qr_requests where place_id = '00000000-0000-0000-0000-00000000f6a1'), v_antes,
                          'las solicitudes viejas se quedan');

    set local role anon;
    perform pg_temp.debe_fallar(format('select restaurante_qr_menu(%L)', v_viejo), 'Este QR no está activo.');
    perform pg_temp.igual(restaurante_qr_menu(v_nuevo) ->> 'mesa', 'Mesa Q6 1', 'el nuevo sirve');
    perform pg_temp.debe_fallar($q$select restaurante_qr_nuevo_codigo('00000000-0000-0000-0000-00000000f6a1')$q$, '%permission denied%');
    perform pg_temp.debe_fallar($q$select restaurante_qr_aceptar('00000000-0000-0000-0000-00000000f6c6')$q$, '%permission denied%');
    reset role;
    insert into rst_resultado values ('Q9 código nuevo de la mesa', null);
  exception when others then
    insert into rst_resultado values ('Q9 código nuevo de la mesa', sqlerrm);
  end;
end $$;

-- Datos propios de los Q10 a Q12 (solo usan lo de arriba del B1): sucursal …f7b1 de la
-- empresa …f1a0, que cobra al pedir y tiene el QR prendido; …f1f2 es camarero y …f1f3
-- cocinero en ella. Mesa Q10 (…f7a1) y Mesa Q11 (…f7a2); dos platos sin inventario.
select set_config('request.jwt.claims', '', true);
insert into company_modules (company_id, module_key, enabled)
  select '00000000-0000-0000-0000-00000000f1a0', 'restaurant', true
   where not exists (select 1 from company_modules
                      where company_id = '00000000-0000-0000-0000-00000000f1a0' and module_key = 'restaurant');
update company_modules set enabled = true
 where company_id = '00000000-0000-0000-0000-00000000f1a0' and module_key = 'restaurant';
insert into branches (id, company_id, name) values
  ('00000000-0000-0000-0000-00000000f7b1', '00000000-0000-0000-0000-00000000f1a0', 'QR cobrar al pedir');
insert into restaurant_settings (branch_id, company_id, charge_mode, uses_tables, order_types, qr_enabled) values
  ('00000000-0000-0000-0000-00000000f7b1', '00000000-0000-0000-0000-00000000f1a0', 'upfront', true, '{table,counter}', true);
insert into profile_branches (profile_id, branch_id, company_id, role_id) values
  ('00000000-0000-0000-0000-00000000f1f2', '00000000-0000-0000-0000-00000000f7b1', '00000000-0000-0000-0000-00000000f1a0', '00000000-0000-0000-0000-00000000f1d1'),
  ('00000000-0000-0000-0000-00000000f1f3', '00000000-0000-0000-0000-00000000f7b1', '00000000-0000-0000-0000-00000000f1a0', '00000000-0000-0000-0000-00000000f1d2');
insert into restaurant_places (id, company_id, branch_id, name) values
  ('00000000-0000-0000-0000-00000000f7a1', '00000000-0000-0000-0000-00000000f1a0', '00000000-0000-0000-0000-00000000f7b1', 'Mesa Q10'),
  ('00000000-0000-0000-0000-00000000f7a2', '00000000-0000-0000-0000-00000000f1a0', '00000000-0000-0000-0000-00000000f7b1', 'Mesa Q11');
insert into products (id, company_id, branch_id, name, price, cost, stock, tracks_stock) values
  ('00000000-0000-0000-0000-00000000f7d1', '00000000-0000-0000-0000-00000000f1a0', '00000000-0000-0000-0000-00000000f7b1', 'Plato Q10', 150, 0, 0, false),
  ('00000000-0000-0000-0000-00000000f7d2', '00000000-0000-0000-0000-00000000f1a0', '00000000-0000-0000-0000-00000000f7b1', 'Postre Q10', 80, 0, 0, false);
insert into restaurant_menu_items (branch_id, company_id, product_id, position) values
  ('00000000-0000-0000-0000-00000000f7b1', '00000000-0000-0000-0000-00000000f1a0', '00000000-0000-0000-0000-00000000f7d1', 1),
  ('00000000-0000-0000-0000-00000000f7b1', '00000000-0000-0000-0000-00000000f1a0', '00000000-0000-0000-0000-00000000f7d2', 2);

-- Q10. Cobrar al pedir: el cliente pide por el QR y el camarero acepta (queda
--      «Confirmado»); al cobrar, la cuenta pasa a cobrada y va a cocina (lo mismo que
--      hace restaurante_vincular_venta) y el cliente la sigue viendo: en cocina y luego
--      listo. Una segunda ronda abre otra cuenta y el estado junta las activas de la
--      mesa en orden (también una cobrada de ayer); la de anteayer y la ya entregada no.
do $$
declare
  v_codigo text;
  v_dev text := 'dispositivo-q10-aaaa';
  v_req uuid;
  v_o uuid;
  v_o2 uuid;
  v_est jsonb;
  v_tickets uuid[];
  v_t uuid;
  v_item uuid;
  v_hoy date := (now() at time zone 'America/Santo_Domingo')::date;
begin
  begin
    perform set_config('request.jwt.claims', '', true);
    select qr_code into v_codigo from restaurant_places where id = '00000000-0000-0000-0000-00000000f7a1';
    set local role anon;
    v_req := restaurante_qr_enviar(v_codigo, v_dev, 'order',
      '[{"productId":"00000000-0000-0000-0000-00000000f7d1","cantidad":2}]'::jsonb, 'Luis', null);
    reset role;

    set local role authenticated;
    perform pg_temp.como('00000000-0000-0000-0000-00000000f1f2');
    v_o := restaurante_qr_aceptar(v_req);
    reset role;
    perform pg_temp.igual((select status from restaurant_order_items where order_id = v_o), 'pending', 'al aceptar espera el cobro');
    set local role anon;
    v_est := restaurante_qr_estado(v_codigo, v_dev);
    reset role;
    perform pg_temp.igual(v_est -> 'pedido' -> 'platos' -> 0 ->> 'estado', 'pending', 'confirmado antes de cobrar');

    -- El cobro, como lo deja restaurante_vincular_venta en «cobrar al pedir».
    perform set_config('request.jwt.claims', '', true);
    update restaurant_orders set status = 'paid', paid_at = now() where id = v_o;
    perform _restaurante_enviar(v_o, false);
    perform pg_temp.igual((select status from restaurant_order_items where order_id = v_o), 'in_kitchen', 'cobrado y en cocina');

    set local role anon;
    v_est := restaurante_qr_estado(v_codigo, v_dev);
    reset role;
    perform pg_temp.igual((v_est -> 'pedido' ->> 'numero')::int, (select number from restaurant_orders where id = v_o), 'número de la cuenta cobrada');
    perform pg_temp.igual(jsonb_array_length(v_est -> 'pedido' -> 'platos'), 1, 'un plato');
    perform pg_temp.igual(v_est -> 'pedido' -> 'platos' -> 0 ->> 'nombre', 'Plato Q10', 'nombre del plato');
    perform pg_temp.igual(v_est -> 'pedido' -> 'platos' -> 0 ->> 'estado', 'in_kitchen', 'el cliente lo ve en cocina');
    perform pg_temp.igual(v_est -> 'solicitudes' -> 0 ->> 'estado', 'accepted', 'su solicitud confirmada');

    -- La cocina lo marca listo.
    select array_agg(id) into v_tickets from restaurant_kitchen_tickets where order_id = v_o;
    perform pg_temp.igual(coalesce(cardinality(v_tickets), 0) > 0, true, 'tiene ticket de cocina');
    set local role authenticated;
    perform pg_temp.como('00000000-0000-0000-0000-00000000f1f3');
    foreach v_t in array v_tickets loop
      perform restaurante_marcar_listo(v_t);
    end loop;
    reset role;
    perform pg_temp.igual((select status from restaurant_order_items where order_id = v_o), 'ready', 'listo en la cuenta');
    set local role anon;
    v_est := restaurante_qr_estado(v_codigo, v_dev);
    reset role;
    perform pg_temp.igual(v_est -> 'pedido' -> 'platos' -> 0 ->> 'estado', 'ready', 'el cliente lo ve listo');

    -- La primera ronda fue hace 10 minutos. Una cobrada de ayer con un plato en cocina
    -- cuenta; una de anteayer, no.
    perform set_config('request.jwt.claims', '', true);
    update restaurant_orders set created_at = now() - interval '10 minutes' where id = v_o;
    update restaurant_order_items set created_at = now() - interval '10 minutes' where order_id = v_o;
    insert into restaurant_orders (id, company_id, branch_id, number, business_date, place_id, order_type, status, created_at) values
      ('00000000-0000-0000-0000-00000000f7e1', '00000000-0000-0000-0000-00000000f1a0', '00000000-0000-0000-0000-00000000f7b1', 50,
       v_hoy - 1, '00000000-0000-0000-0000-00000000f7a1', 'table', 'paid', now() - interval '1 day'),
      ('00000000-0000-0000-0000-00000000f7e2', '00000000-0000-0000-0000-00000000f1a0', '00000000-0000-0000-0000-00000000f7b1', 60,
       v_hoy - 2, '00000000-0000-0000-0000-00000000f7a1', 'table', 'paid', now() - interval '2 days');
    insert into restaurant_order_items (company_id, order_id, branch_id, product_id, name, quantity, unit_price, status, created_at) values
      ('00000000-0000-0000-0000-00000000f1a0', '00000000-0000-0000-0000-00000000f7e1', '00000000-0000-0000-0000-00000000f7b1',
       '00000000-0000-0000-0000-00000000f7d1', 'Plato de ayer', 1, 150, 'in_kitchen', now() - interval '1 day'),
      ('00000000-0000-0000-0000-00000000f1a0', '00000000-0000-0000-0000-00000000f7e2', '00000000-0000-0000-0000-00000000f7b1',
       '00000000-0000-0000-0000-00000000f7d1', 'Plato de anteayer', 1, 150, 'in_kitchen', now() - interval '2 days');

    -- Segunda ronda: la cobrada ya no está abierta, así que se abre otra cuenta.
    set local role anon;
    v_req := restaurante_qr_enviar(v_codigo, v_dev, 'order',
      '[{"productId":"00000000-0000-0000-0000-00000000f7d2","cantidad":1}]'::jsonb, null, null);
    reset role;
    set local role authenticated;
    perform pg_temp.como('00000000-0000-0000-0000-00000000f1f2');
    v_o2 := restaurante_qr_aceptar(v_req);
    reset role;
    perform pg_temp.igual(v_o2 <> v_o, true, 'otra cuenta');
    set local role anon;
    v_est := restaurante_qr_estado(v_codigo, v_dev);
    reset role;
    perform pg_temp.igual((v_est -> 'pedido' ->> 'numero')::int, (select number from restaurant_orders where id = v_o2), 'el número de la más reciente');
    perform pg_temp.igual((select array_agg((p ->> 'nombre') || ' ' || (p ->> 'estado') order by n)
                             from jsonb_array_elements(v_est -> 'pedido' -> 'platos') with ordinality x(p, n)),
                          array['Plato de ayer in_kitchen', 'Plato Q10 ready', 'Postre Q10 pending'], 'las cuentas activas en orden');

    -- Entregado lo de la primera ronda, esa cuenta ya no está activa.
    select id into v_item from restaurant_order_items where order_id = v_o;
    set local role authenticated;
    perform pg_temp.como('00000000-0000-0000-0000-00000000f1f2');
    perform restaurante_entregar(array[v_item]);
    reset role;
    set local role anon;
    v_est := restaurante_qr_estado(v_codigo, v_dev);
    reset role;
    perform pg_temp.igual((select array_agg(p ->> 'nombre' order by n)
                             from jsonb_array_elements(v_est -> 'pedido' -> 'platos') with ordinality x(p, n)),
                          array['Plato de ayer', 'Postre Q10'], 'sin la cuenta ya entregada');
    insert into rst_resultado values ('Q10 estado al cobrar al pedir', null);
  exception when others then
    insert into rst_resultado values ('Q10 estado al cobrar al pedir', sqlerrm);
  end;
end $$;

-- Q11. Una solicitud de hace 13 horas: aceptarla falla y no abre cuenta; rechazarla sí,
--      y atender una llamada de hace 13 horas también. Una de hace 11 horas sí se acepta
--      (aunque haya llegado antes de la medianoche). Sin depender de la hora de la corrida.
do $$
declare
  v_o uuid;
begin
  begin
    perform set_config('request.jwt.claims', '', true);
    insert into restaurant_qr_requests (id, company_id, branch_id, place_id, kind, lines, device, created_at) values
      ('00000000-0000-0000-0000-00000000f7c1', '00000000-0000-0000-0000-00000000f1a0', '00000000-0000-0000-0000-00000000f7b1',
       '00000000-0000-0000-0000-00000000f7a2', 'order',
       '[{"productId":"00000000-0000-0000-0000-00000000f7d1","cantidad":1,"opciones":[],"nota":null,"nombre":"Plato Q10"}]'::jsonb,
       'dispositivo-q11-aaaa', now() - interval '13 hours'),
      ('00000000-0000-0000-0000-00000000f7c2', '00000000-0000-0000-0000-00000000f1a0', '00000000-0000-0000-0000-00000000f7b1',
       '00000000-0000-0000-0000-00000000f7a2', 'waiter', '[]'::jsonb, 'dispositivo-q11-aaaa', now() - interval '13 hours'),
      ('00000000-0000-0000-0000-00000000f7c3', '00000000-0000-0000-0000-00000000f1a0', '00000000-0000-0000-0000-00000000f7b1',
       '00000000-0000-0000-0000-00000000f7a2', 'order',
       '[{"productId":"00000000-0000-0000-0000-00000000f7d2","cantidad":1,"opciones":[],"nota":null,"nombre":"Postre Q10"}]'::jsonb,
       'dispositivo-q11-aaaa', now() - interval '11 hours');

    set local role authenticated;
    perform pg_temp.como('00000000-0000-0000-0000-00000000f1f2');
    perform pg_temp.debe_fallar($q$select restaurante_qr_aceptar('00000000-0000-0000-0000-00000000f7c1')$q$,
                                'Esta solicitud tiene más de 12 horas. Recházala.');
    reset role;
    perform pg_temp.igual((select count(*)::int from restaurant_orders where place_id = '00000000-0000-0000-0000-00000000f7a2'), 0, 'no se abrió cuenta');
    perform pg_temp.igual((select status from restaurant_qr_requests where id = '00000000-0000-0000-0000-00000000f7c1'), 'pending', 'sigue pendiente');

    set local role authenticated;
    perform pg_temp.como('00000000-0000-0000-0000-00000000f1f2');
    perform restaurante_qr_rechazar('00000000-0000-0000-0000-00000000f7c1', 'Muy vieja');
    perform restaurante_qr_atender('00000000-0000-0000-0000-00000000f7c2');
    v_o := restaurante_qr_aceptar('00000000-0000-0000-0000-00000000f7c3');
    reset role;
    perform pg_temp.igual((select status from restaurant_qr_requests where id = '00000000-0000-0000-0000-00000000f7c1'), 'rejected', 'la de 13 horas rechazada');
    perform pg_temp.igual((select reject_reason from restaurant_qr_requests where id = '00000000-0000-0000-0000-00000000f7c1'), 'Muy vieja', 'con su motivo');
    perform pg_temp.igual((select status from restaurant_qr_requests where id = '00000000-0000-0000-0000-00000000f7c2'), 'done', 'la llamada de 13 horas atendida');
    perform pg_temp.igual((select status from restaurant_qr_requests where id = '00000000-0000-0000-0000-00000000f7c3'), 'accepted', 'la de 11 horas aceptada');
    perform pg_temp.igual((select place_id from restaurant_orders where id = v_o), '00000000-0000-0000-0000-00000000f7a2'::uuid, 'en la cuenta de la mesa');
    perform pg_temp.igual((select array_agg(name) from restaurant_order_items where order_id = v_o), array['Postre Q10'], 'solo sus platos');
    insert into rst_resultado values ('Q11 solicitud de más de 12 horas', null);
  exception when others then
    insert into rst_resultado values ('Q11 solicitud de más de 12 horas', sqlerrm);
  end;
end $$;

-- Q12. El código del QR solo tiene el formato del generador (12 caracteres del
--      alfabeto): ni al crear la mesa ni al cambiarlo directo en la tabla.
do $$
begin
  begin
    perform set_config('request.jwt.claims', '', true);
    perform pg_temp.debe_fallar($q$insert into restaurant_places (company_id, branch_id, name, qr_code) values
      ('00000000-0000-0000-0000-00000000f1a0', '00000000-0000-0000-0000-00000000f7b1', 'Mesa fácil', 'mesa1')$q$,
      '%restaurant_places_qr_code_formato%');
    perform pg_temp.debe_fallar($q$update restaurant_places set qr_code = 'mesa1'
      where id = '00000000-0000-0000-0000-00000000f7a2'$q$, '%restaurant_places_qr_code_formato%');
    perform pg_temp.debe_fallar($q$update restaurant_places set qr_code = 'abcdefghijkl'
      where id = '00000000-0000-0000-0000-00000000f7a2'$q$, '%restaurant_places_qr_code_formato%');
    perform pg_temp.debe_fallar($q$update restaurant_places set qr_code = 'abcdefghijkmn'
      where id = '00000000-0000-0000-0000-00000000f7a2'$q$, '%restaurant_places_qr_code_formato%');
    update restaurant_places set qr_code = restaurante_codigo_qr() where id = '00000000-0000-0000-0000-00000000f7a2';
    insert into rst_resultado values ('Q12 formato del código', null);
  exception when others then
    insert into rst_resultado values ('Q12 formato del código', sqlerrm);
  end;
end $$;

-- Datos propios de los Q13 y Q14 (en la sucursal …f7b1 de los Q10 a Q12, que cobra al
-- pedir): dos camareros activos de …f7b1, uno de la Principal (…f1b1) y uno de la otra
-- empresa; Mesa Q13 a (libre), Mesa Q13 b (con cuenta abierta), Mesa Q13 c y Mesa Q14.
select set_config('request.jwt.claims', '', true);
insert into restaurant_staff (id, company_id, branch_id, name) values
  ('00000000-0000-0000-0000-00000000f7f1', '00000000-0000-0000-0000-00000000f1a0', '00000000-0000-0000-0000-00000000f7b1', 'Ana Q13'),
  ('00000000-0000-0000-0000-00000000f7f2', '00000000-0000-0000-0000-00000000f1a0', '00000000-0000-0000-0000-00000000f7b1', 'Beto Q13'),
  ('00000000-0000-0000-0000-00000000f7f3', '00000000-0000-0000-0000-00000000f1a0', '00000000-0000-0000-0000-00000000f1b1', 'De la Principal'),
  ('00000000-0000-0000-0000-00000000f7f4', '00000000-0000-0000-0000-00000000f2a0', '00000000-0000-0000-0000-00000000f2b1', 'De la otra empresa');
insert into restaurant_places (id, company_id, branch_id, name) values
  ('00000000-0000-0000-0000-00000000f7a3', '00000000-0000-0000-0000-00000000f1a0', '00000000-0000-0000-0000-00000000f7b1', 'Mesa Q13 a'),
  ('00000000-0000-0000-0000-00000000f7a4', '00000000-0000-0000-0000-00000000f1a0', '00000000-0000-0000-0000-00000000f7b1', 'Mesa Q13 b'),
  ('00000000-0000-0000-0000-00000000f7a5', '00000000-0000-0000-0000-00000000f1a0', '00000000-0000-0000-0000-00000000f7b1', 'Mesa Q13 c'),
  ('00000000-0000-0000-0000-00000000f7a6', '00000000-0000-0000-0000-00000000f1a0', '00000000-0000-0000-0000-00000000f7b1', 'Mesa Q14');

-- Q13. El camarero al aceptar: en una mesa libre la cuenta nueva queda con el camarero
--      elegido; en una mesa con cuenta abierta se ignora y la cuenta sigue con el suyo;
--      un camarero de otra sucursal o de otra empresa falla con el mensaje de
--      restaurante_abrir_pedido, sin abrir cuenta y con la solicitud pendiente.
do $$
declare
  v_o uuid;
  v_abierta restaurant_orders;
  v_lineas jsonb := '[{"productId":"00000000-0000-0000-0000-00000000f7d1","cantidad":1,"opciones":[],"nota":null,"nombre":"Plato Q10"}]';
begin
  begin
    perform set_config('request.jwt.claims', '', true);
    insert into restaurant_qr_requests (id, company_id, branch_id, place_id, kind, lines, device) values
      ('00000000-0000-0000-0000-00000000f7c4', '00000000-0000-0000-0000-00000000f1a0', '00000000-0000-0000-0000-00000000f7b1',
       '00000000-0000-0000-0000-00000000f7a3', 'order', v_lineas, 'dispositivo-q13-aaaa'),
      ('00000000-0000-0000-0000-00000000f7c5', '00000000-0000-0000-0000-00000000f1a0', '00000000-0000-0000-0000-00000000f7b1',
       '00000000-0000-0000-0000-00000000f7a4', 'order', v_lineas, 'dispositivo-q13-aaaa'),
      ('00000000-0000-0000-0000-00000000f7c6', '00000000-0000-0000-0000-00000000f1a0', '00000000-0000-0000-0000-00000000f7b1',
       '00000000-0000-0000-0000-00000000f7a5', 'order', v_lineas, 'dispositivo-q13-aaaa');

    set local role authenticated;
    perform pg_temp.como('00000000-0000-0000-0000-00000000f1f2');
    -- Mesa libre: la cuenta nueva con el camarero elegido.
    v_o := restaurante_qr_aceptar('00000000-0000-0000-0000-00000000f7c4', '00000000-0000-0000-0000-00000000f7f1');
    -- Mesa con cuenta abierta (de Ana): Beto se ignora.
    v_abierta := restaurante_abrir_pedido('00000000-0000-0000-0000-00000000f7b1', 'table', '00000000-0000-0000-0000-00000000f7a4',
                                          null, null, '00000000-0000-0000-0000-00000000f7f1');
    perform pg_temp.igual(restaurante_qr_aceptar('00000000-0000-0000-0000-00000000f7c5', '00000000-0000-0000-0000-00000000f7f2'),
                          v_abierta.id, 'a la cuenta abierta');
    -- Camarero de otra sucursal o de otra empresa.
    perform pg_temp.debe_fallar($q$select restaurante_qr_aceptar('00000000-0000-0000-0000-00000000f7c6', '00000000-0000-0000-0000-00000000f7f3')$q$,
                                'Ese camarero no es de esta sucursal.');
    perform pg_temp.debe_fallar($q$select restaurante_qr_aceptar('00000000-0000-0000-0000-00000000f7c6', '00000000-0000-0000-0000-00000000f7f4')$q$,
                                'Ese camarero no es de esta sucursal.');
    reset role;

    perform pg_temp.igual((select place_id from restaurant_orders where id = v_o), '00000000-0000-0000-0000-00000000f7a3'::uuid, 'cuenta de la mesa libre');
    perform pg_temp.igual((select staff_id from restaurant_orders where id = v_o), '00000000-0000-0000-0000-00000000f7f1'::uuid, 'con el camarero elegido');
    perform pg_temp.igual((select status from restaurant_qr_requests where id = '00000000-0000-0000-0000-00000000f7c4'), 'accepted', 'aceptada');
    perform pg_temp.igual((select staff_id from restaurant_orders where id = v_abierta.id), '00000000-0000-0000-0000-00000000f7f1'::uuid,
                          'la cuenta abierta sigue con su camarero');
    perform pg_temp.igual((select count(*)::int from restaurant_order_items where order_id = v_abierta.id), 1, 'el plato en la cuenta abierta');
    perform pg_temp.igual((select count(*)::int from restaurant_orders where place_id = '00000000-0000-0000-0000-00000000f7a5'), 0, 'no se abrió cuenta');
    perform pg_temp.igual((select status from restaurant_qr_requests where id = '00000000-0000-0000-0000-00000000f7c6'), 'pending', 'sigue pendiente');
    insert into rst_resultado values ('Q13 camarero al aceptar', null);
  exception when others then
    insert into rst_resultado values ('Q13 camarero al aceptar', sqlerrm);
  end;
end $$;

-- Q14. El cliente ve sus solicitudes desde la medianoche de hoy o desde hace 12 horas,
--      lo que sea antes: la de hace 11 horas y la del corte salen; la de un minuto antes
--      del corte, no. Sin depender de la hora a la que corra la suite.
do $$
declare
  v_corte timestamptz := least(((now() at time zone 'America/Santo_Domingo')::date)::timestamp at time zone 'America/Santo_Domingo',
                               now() - interval '12 hours');
  v_codigo text;
  v_est jsonb;
begin
  begin
    perform set_config('request.jwt.claims', '', true);
    insert into restaurant_qr_requests (id, company_id, branch_id, place_id, kind, lines, device, created_at) values
      ('00000000-0000-0000-0000-00000000f7c7', '00000000-0000-0000-0000-00000000f1a0', '00000000-0000-0000-0000-00000000f7b1',
       '00000000-0000-0000-0000-00000000f7a6', 'waiter', '[]'::jsonb, 'dispositivo-q14-aaaa', now() - interval '11 hours'),
      ('00000000-0000-0000-0000-00000000f7c8', '00000000-0000-0000-0000-00000000f1a0', '00000000-0000-0000-0000-00000000f7b1',
       '00000000-0000-0000-0000-00000000f7a6', 'bill', '[]'::jsonb, 'dispositivo-q14-aaaa', v_corte),
      ('00000000-0000-0000-0000-00000000f7c9', '00000000-0000-0000-0000-00000000f1a0', '00000000-0000-0000-0000-00000000f7b1',
       '00000000-0000-0000-0000-00000000f7a6', 'order',
       '[{"productId":"00000000-0000-0000-0000-00000000f7d1","cantidad":1,"opciones":[],"nota":null,"nombre":"Plato Q10"}]'::jsonb,
       'dispositivo-q14-aaaa', v_corte - interval '1 minute');

    select qr_code into v_codigo from restaurant_places where id = '00000000-0000-0000-0000-00000000f7a6';
    set local role anon;
    v_est := restaurante_qr_estado(v_codigo, 'dispositivo-q14-aaaa');
    reset role;
    perform pg_temp.igual((select array_agg(s ->> 'tipo' order by n) from jsonb_array_elements(v_est -> 'solicitudes') with ordinality x(s, n)),
                          array['waiter', 'bill'], 'desde el corte, la más nueva primero');
    perform pg_temp.igual(v_est -> 'pedido', 'null'::jsonb, 'sin cuenta');
    insert into rst_resultado values ('Q14 estado desde el corte', null);
  exception when others then
    insert into rst_resultado values ('Q14 estado desde el corte', sqlerrm);
  end;
end $$;

-- =============================================================================
-- R*. Reporte de cocina (entrega 4A, migración 20261207220000).
-- =============================================================================

-- Datos de los R*, como dueño de las tablas y en días fijos de junio de 2026 (ningún otro
-- caso tiene nada en esas fechas); cada caso pide el día de RD que le toca. El admin va en
-- los claims solo para que el trigger de inventario sepa la empresa (el Refresco descuenta).
-- …f1b1 pone la tarjeta en rojo a los 10 min (no a los 20 del default) para todos los R*.
--   15-jun (R1) …f1b1: tickets de Cocina de 5, 10 y 25 min y uno sin listo; el plato de
--     5 min es 2× y lleva Chivo, que va a Parrilla (enviado 2 min después, 6 min): dos
--     tickets de un plato, que va del primer envío (12:10) al último listo (12:18).
--   16-jun (R2) …f1b1: un ticket enviado a las 11:30 p. m. de RD (03:30 UTC del 17).
--   18-jun (R3) …f1b1: el pedido #1 con una venta anulada y otra viva (Plato del día con
--     Moro y Res a 350 × 1; con Moro y Chivo a 400 × 2, en Cocina y Parrilla; Refresco a
--     60 × 2) y el #2 con su única venta anulada (Plato del día con Moro y Res).
--   20-jun (R4) …f1b1: dos cuentas de la Mesa 1 (30 y 50 min; la segunda con un plato
--     entregado después de cobrar, un plato anulado y una venta anulada antes de la viva),
--     una de la Barra R (sin zona, 20 min) y una de mostrador. Esas ventas van sin líneas:
--     Por mesa no las mira.
--   22-jun (R5) …f1b1: un Refresco de 6 min en Cocina, cobrado. …f1b2 (sin estaciones ni
--     configuración: el umbral es el de la columna, 20): un Sancocho R de 20 min sin
--     estación, cobrado. Cada sucursal cobra además un Plato del día (sin ticket).
select set_config('request.jwt.claims', '', true);
select pg_temp.como('00000000-0000-0000-0000-00000000f1f1');

update restaurant_settings set warn_minutes = 5, late_minutes = 10
 where branch_id = '00000000-0000-0000-0000-00000000f1b1';

-- Una opción como la guarda restaurante_agregar_plato en restaurant_order_items.options.
create function pg_temp.opcion(p_id uuid, p_grupo text, p_nombre text, p_delta numeric, p_estacion uuid default null)
returns jsonb language sql as $$
  select jsonb_build_object('name', p_nombre, 'optionId', p_id, 'groupName', p_grupo,
                            'stationId', p_estacion, 'priceDelta', p_delta)
$$;

insert into restaurant_places (id, company_id, branch_id, name) values
  ('00000000-0000-0000-0000-00000000f8a1', '00000000-0000-0000-0000-00000000f1a0', '00000000-0000-0000-0000-00000000f1b1', 'Barra R');
insert into products (id, company_id, branch_id, category_id, name, price, cost, stock, tracks_stock) values
  ('00000000-0000-0000-0000-00000000f8f1', '00000000-0000-0000-0000-00000000f1a0', '00000000-0000-0000-0000-00000000f1b2',
   '00000000-0000-0000-0000-00000000f1c3', 'Sancocho R', 400, 0, 0, false);

insert into restaurant_orders (id, company_id, branch_id, number, business_date, order_type, place_id, status, created_at, paid_at) values
  ('00000000-0000-0000-0000-00000000f801', '00000000-0000-0000-0000-00000000f1a0', '00000000-0000-0000-0000-00000000f1b1',
   1, '2026-06-15', 'counter', null, 'open', '2026-06-15 12:00-04', null),
  ('00000000-0000-0000-0000-00000000f802', '00000000-0000-0000-0000-00000000f1a0', '00000000-0000-0000-0000-00000000f1b1',
   1, '2026-06-16', 'counter', null, 'open', '2026-06-16 23:25-04', null),
  ('00000000-0000-0000-0000-00000000f803', '00000000-0000-0000-0000-00000000f1a0', '00000000-0000-0000-0000-00000000f1b1',
   1, '2026-06-18', 'counter', null, 'paid', '2026-06-18 13:00-04', '2026-06-18 13:40-04'),
  ('00000000-0000-0000-0000-00000000f804', '00000000-0000-0000-0000-00000000f1a0', '00000000-0000-0000-0000-00000000f1b1',
   2, '2026-06-18', 'counter', null, 'paid', '2026-06-18 14:00-04', '2026-06-18 14:10-04'),
  ('00000000-0000-0000-0000-00000000f805', '00000000-0000-0000-0000-00000000f1a0', '00000000-0000-0000-0000-00000000f1b1',
   1, '2026-06-20', 'table', '00000000-0000-0000-0000-00000000f141', 'paid', '2026-06-20 12:00-04', '2026-06-20 12:30-04'),
  ('00000000-0000-0000-0000-00000000f806', '00000000-0000-0000-0000-00000000f1a0', '00000000-0000-0000-0000-00000000f1b1',
   2, '2026-06-20', 'table', '00000000-0000-0000-0000-00000000f141', 'paid', '2026-06-20 14:00-04', '2026-06-20 14:30-04'),
  ('00000000-0000-0000-0000-00000000f807', '00000000-0000-0000-0000-00000000f1a0', '00000000-0000-0000-0000-00000000f1b1',
   3, '2026-06-20', 'table', '00000000-0000-0000-0000-00000000f8a1', 'paid', '2026-06-20 16:00-04', '2026-06-20 16:20-04'),
  ('00000000-0000-0000-0000-00000000f808', '00000000-0000-0000-0000-00000000f1a0', '00000000-0000-0000-0000-00000000f1b1',
   4, '2026-06-20', 'counter', null, 'paid', '2026-06-20 17:00-04', '2026-06-20 17:05-04'),
  ('00000000-0000-0000-0000-00000000f809', '00000000-0000-0000-0000-00000000f1a0', '00000000-0000-0000-0000-00000000f1b1',
   1, '2026-06-22', 'counter', null, 'paid', '2026-06-22 12:00-04', '2026-06-22 12:10-04'),
  ('00000000-0000-0000-0000-00000000f80a', '00000000-0000-0000-0000-00000000f1a0', '00000000-0000-0000-0000-00000000f1b2',
   1, '2026-06-22', 'counter', null, 'paid', '2026-06-22 12:00-04', '2026-06-22 12:05-04');

insert into restaurant_order_items (id, company_id, order_id, branch_id, product_id, name, quantity, unit_price, options,
                                    status, created_at, sent_at, ready_at, delivered_at, cancelled_at) values
  -- R1
  ('00000000-0000-0000-0000-00000000f8b1', '00000000-0000-0000-0000-00000000f1a0', '00000000-0000-0000-0000-00000000f801',
   '00000000-0000-0000-0000-00000000f1b1', '00000000-0000-0000-0000-00000000f101', 'Plato del día (Moro, Chivo)', 2, 350,
   jsonb_build_array(pg_temp.opcion('00000000-0000-0000-0000-00000000f183', 'Arroz', 'Moro', 0),
                     pg_temp.opcion('00000000-0000-0000-0000-00000000f181', 'Carne', 'Chivo', 50, '00000000-0000-0000-0000-00000000f152')),
   'ready', '2026-06-15 12:05-04', '2026-06-15 12:10-04', '2026-06-15 12:18-04', null, null),
  ('00000000-0000-0000-0000-00000000f8b2', '00000000-0000-0000-0000-00000000f1a0', '00000000-0000-0000-0000-00000000f801',
   '00000000-0000-0000-0000-00000000f1b1', '00000000-0000-0000-0000-00000000f101', 'Plato del día (Moro, Pollo)', 1, 300,
   jsonb_build_array(pg_temp.opcion('00000000-0000-0000-0000-00000000f183', 'Arroz', 'Moro', 0),
                     pg_temp.opcion('00000000-0000-0000-0000-00000000f182', 'Carne', 'Pollo', 0)),
   'ready', '2026-06-15 12:35-04', '2026-06-15 12:40-04', '2026-06-15 12:50-04', null, null),
  ('00000000-0000-0000-0000-00000000f8b3', '00000000-0000-0000-0000-00000000f1a0', '00000000-0000-0000-0000-00000000f801',
   '00000000-0000-0000-0000-00000000f1b1', '00000000-0000-0000-0000-00000000f101', 'Plato del día (Moro, Pollo)', 1, 300,
   jsonb_build_array(pg_temp.opcion('00000000-0000-0000-0000-00000000f183', 'Arroz', 'Moro', 0),
                     pg_temp.opcion('00000000-0000-0000-0000-00000000f182', 'Carne', 'Pollo', 0)),
   'ready', '2026-06-15 13:00-04', '2026-06-15 13:05-04', '2026-06-15 13:30-04', null, null),
  ('00000000-0000-0000-0000-00000000f8b4', '00000000-0000-0000-0000-00000000f1a0', '00000000-0000-0000-0000-00000000f801',
   '00000000-0000-0000-0000-00000000f1b1', '00000000-0000-0000-0000-00000000f101', 'Plato del día (Moro, Pollo)', 1, 300,
   jsonb_build_array(pg_temp.opcion('00000000-0000-0000-0000-00000000f183', 'Arroz', 'Moro', 0),
                     pg_temp.opcion('00000000-0000-0000-0000-00000000f182', 'Carne', 'Pollo', 0)),
   'in_kitchen', '2026-06-15 13:25-04', '2026-06-15 13:30-04', null, null, null),
  -- R2
  ('00000000-0000-0000-0000-00000000f8b5', '00000000-0000-0000-0000-00000000f1a0', '00000000-0000-0000-0000-00000000f802',
   '00000000-0000-0000-0000-00000000f1b1', '00000000-0000-0000-0000-00000000f101', 'Plato del día (Moro, Pollo)', 1, 300,
   jsonb_build_array(pg_temp.opcion('00000000-0000-0000-0000-00000000f183', 'Arroz', 'Moro', 0),
                     pg_temp.opcion('00000000-0000-0000-0000-00000000f182', 'Carne', 'Pollo', 0)),
   'ready', '2026-06-16 23:25-04', '2026-06-16 23:30-04', '2026-06-16 23:42-04', null, null),
  -- R3
  ('00000000-0000-0000-0000-00000000f8b6', '00000000-0000-0000-0000-00000000f1a0', '00000000-0000-0000-0000-00000000f803',
   '00000000-0000-0000-0000-00000000f1b1', '00000000-0000-0000-0000-00000000f101', 'Plato del día (Moro, Res)', 1, 350,
   jsonb_build_array(pg_temp.opcion('00000000-0000-0000-0000-00000000f183', 'Arroz', 'Moro', 0),
                     pg_temp.opcion('00000000-0000-0000-0000-00000000f8f2', 'Carne', 'Res', 50)),
   'delivered', '2026-06-18 13:02-04', '2026-06-18 13:05-04', '2026-06-18 13:20-04', '2026-06-18 13:25-04', null),
  ('00000000-0000-0000-0000-00000000f8b7', '00000000-0000-0000-0000-00000000f1a0', '00000000-0000-0000-0000-00000000f803',
   '00000000-0000-0000-0000-00000000f1b1', '00000000-0000-0000-0000-00000000f101', 'Plato del día (Moro, Chivo)', 2, 400,
   jsonb_build_array(pg_temp.opcion('00000000-0000-0000-0000-00000000f183', 'Arroz', 'Moro', 0),
                     pg_temp.opcion('00000000-0000-0000-0000-00000000f181', 'Carne', 'Chivo', 100, '00000000-0000-0000-0000-00000000f152')),
   'delivered', '2026-06-18 13:02-04', '2026-06-18 13:05-04', '2026-06-18 13:25-04', '2026-06-18 13:30-04', null),
  ('00000000-0000-0000-0000-00000000f8b8', '00000000-0000-0000-0000-00000000f1a0', '00000000-0000-0000-0000-00000000f803',
   '00000000-0000-0000-0000-00000000f1b1', '00000000-0000-0000-0000-00000000f102', 'Refresco', 2, 60, '[]'::jsonb,
   'delivered', '2026-06-18 13:02-04', null, null, '2026-06-18 13:10-04', null),
  ('00000000-0000-0000-0000-00000000f8b9', '00000000-0000-0000-0000-00000000f1a0', '00000000-0000-0000-0000-00000000f804',
   '00000000-0000-0000-0000-00000000f1b1', '00000000-0000-0000-0000-00000000f101', 'Plato del día (Moro, Res)', 1, 350,
   jsonb_build_array(pg_temp.opcion('00000000-0000-0000-0000-00000000f183', 'Arroz', 'Moro', 0),
                     pg_temp.opcion('00000000-0000-0000-0000-00000000f8f2', 'Carne', 'Res', 50)),
   'delivered', '2026-06-18 14:01-04', null, null, '2026-06-18 14:05-04', null),
  -- R4
  ('00000000-0000-0000-0000-00000000f8e1', '00000000-0000-0000-0000-00000000f1a0', '00000000-0000-0000-0000-00000000f805',
   '00000000-0000-0000-0000-00000000f1b1', '00000000-0000-0000-0000-00000000f101', 'Plato del día (Moro, Pollo)', 1, 300, '[]'::jsonb,
   'delivered', '2026-06-20 12:02-04', '2026-06-20 12:03-04', '2026-06-20 12:15-04', '2026-06-20 12:20-04', null),
  ('00000000-0000-0000-0000-00000000f8e2', '00000000-0000-0000-0000-00000000f1a0', '00000000-0000-0000-0000-00000000f806',
   '00000000-0000-0000-0000-00000000f1b1', '00000000-0000-0000-0000-00000000f101', 'Plato del día (Moro, Res)', 2, 350, '[]'::jsonb,
   'delivered', '2026-06-20 14:02-04', '2026-06-20 14:03-04', '2026-06-20 14:45-04', '2026-06-20 14:50-04', null),
  ('00000000-0000-0000-0000-00000000f8e3', '00000000-0000-0000-0000-00000000f1a0', '00000000-0000-0000-0000-00000000f806',
   '00000000-0000-0000-0000-00000000f1b1', '00000000-0000-0000-0000-00000000f102', 'Refresco', 1, 60, '[]'::jsonb,
   'void', '2026-06-20 14:02-04', null, null, null, '2026-06-20 14:05-04'),
  ('00000000-0000-0000-0000-00000000f8e4', '00000000-0000-0000-0000-00000000f1a0', '00000000-0000-0000-0000-00000000f807',
   '00000000-0000-0000-0000-00000000f1b1', '00000000-0000-0000-0000-00000000f101', 'Plato del día (Moro, Chivo)', 3, 350, '[]'::jsonb,
   'delivered', '2026-06-20 16:02-04', '2026-06-20 16:03-04', '2026-06-20 16:08-04', '2026-06-20 16:10-04', null),
  ('00000000-0000-0000-0000-00000000f8e5', '00000000-0000-0000-0000-00000000f1a0', '00000000-0000-0000-0000-00000000f808',
   '00000000-0000-0000-0000-00000000f1b1', '00000000-0000-0000-0000-00000000f102', 'Refresco', 1, 60, '[]'::jsonb,
   'delivered', '2026-06-20 17:00-04', null, null, '2026-06-20 17:03-04', null),
  -- R5
  ('00000000-0000-0000-0000-00000000f8e6', '00000000-0000-0000-0000-00000000f1a0', '00000000-0000-0000-0000-00000000f809',
   '00000000-0000-0000-0000-00000000f1b1', '00000000-0000-0000-0000-00000000f102', 'Refresco', 1, 60, '[]'::jsonb,
   'delivered', '2026-06-22 12:00-04', '2026-06-22 12:00-04', '2026-06-22 12:06-04', '2026-06-22 12:08-04', null),
  ('00000000-0000-0000-0000-00000000f8e7', '00000000-0000-0000-0000-00000000f1a0', '00000000-0000-0000-0000-00000000f80a',
   '00000000-0000-0000-0000-00000000f1b2', '00000000-0000-0000-0000-00000000f8f1', 'Sancocho R', 1, 400, '[]'::jsonb,
   'delivered', '2026-06-22 12:00-04', '2026-06-22 12:00-04', '2026-06-22 12:20-04', '2026-06-22 12:22-04', null),
  ('00000000-0000-0000-0000-00000000f8e8', '00000000-0000-0000-0000-00000000f1a0', '00000000-0000-0000-0000-00000000f809',
   '00000000-0000-0000-0000-00000000f1b1', '00000000-0000-0000-0000-00000000f101', 'Plato del día', 1, 300, '[]'::jsonb,
   'delivered', '2026-06-22 12:00-04', null, null, '2026-06-22 12:08-04', null),
  ('00000000-0000-0000-0000-00000000f8e9', '00000000-0000-0000-0000-00000000f1a0', '00000000-0000-0000-0000-00000000f80a',
   '00000000-0000-0000-0000-00000000f1b2', '00000000-0000-0000-0000-00000000f101', 'Plato del día', 1, 300, '[]'::jsonb,
   'delivered', '2026-06-22 12:00-04', null, null, '2026-06-22 12:04-04', null);

insert into restaurant_kitchen_tickets (id, company_id, item_id, order_id, branch_id, station_id, parts, status, sent_at, ready_at) values
  -- R1: Cocina 5 (el plato 2×), 10, 25 y uno sin listo; Parrilla 6 (el mismo plato 2×,
  --     enviado a las 12:12 y listo a las 12:18).
  ('00000000-0000-0000-0000-00000000f8c1', '00000000-0000-0000-0000-00000000f1a0', '00000000-0000-0000-0000-00000000f8b1',
   '00000000-0000-0000-0000-00000000f801', '00000000-0000-0000-0000-00000000f1b1', '00000000-0000-0000-0000-00000000f151',
   '{Plato del día,Moro}', 'ready', '2026-06-15 12:10-04', '2026-06-15 12:15-04'),
  ('00000000-0000-0000-0000-00000000f8c2', '00000000-0000-0000-0000-00000000f1a0', '00000000-0000-0000-0000-00000000f8b1',
   '00000000-0000-0000-0000-00000000f801', '00000000-0000-0000-0000-00000000f1b1', '00000000-0000-0000-0000-00000000f152',
   '{Chivo}', 'ready', '2026-06-15 12:12-04', '2026-06-15 12:18-04'),
  ('00000000-0000-0000-0000-00000000f8c3', '00000000-0000-0000-0000-00000000f1a0', '00000000-0000-0000-0000-00000000f8b2',
   '00000000-0000-0000-0000-00000000f801', '00000000-0000-0000-0000-00000000f1b1', '00000000-0000-0000-0000-00000000f151',
   '{Plato del día,Moro,Pollo}', 'ready', '2026-06-15 12:40-04', '2026-06-15 12:50-04'),
  ('00000000-0000-0000-0000-00000000f8c4', '00000000-0000-0000-0000-00000000f1a0', '00000000-0000-0000-0000-00000000f8b3',
   '00000000-0000-0000-0000-00000000f801', '00000000-0000-0000-0000-00000000f1b1', '00000000-0000-0000-0000-00000000f151',
   '{Plato del día,Moro,Pollo}', 'ready', '2026-06-15 13:05-04', '2026-06-15 13:30-04'),
  ('00000000-0000-0000-0000-00000000f8c5', '00000000-0000-0000-0000-00000000f1a0', '00000000-0000-0000-0000-00000000f8b4',
   '00000000-0000-0000-0000-00000000f801', '00000000-0000-0000-0000-00000000f1b1', '00000000-0000-0000-0000-00000000f151',
   '{Plato del día,Moro,Pollo}', 'in_kitchen', '2026-06-15 13:30-04', null),
  -- R2: 11:30 p. m. de RD, 12 min.
  ('00000000-0000-0000-0000-00000000f8c6', '00000000-0000-0000-0000-00000000f1a0', '00000000-0000-0000-0000-00000000f8b5',
   '00000000-0000-0000-0000-00000000f802', '00000000-0000-0000-0000-00000000f1b1', '00000000-0000-0000-0000-00000000f151',
   '{Plato del día,Moro,Pollo}', 'ready', '2026-06-16 23:30-04', '2026-06-16 23:42-04'),
  -- R3: el de Res en Cocina; el de Chivo en Cocina y Parrilla.
  ('00000000-0000-0000-0000-00000000f8c7', '00000000-0000-0000-0000-00000000f1a0', '00000000-0000-0000-0000-00000000f8b6',
   '00000000-0000-0000-0000-00000000f803', '00000000-0000-0000-0000-00000000f1b1', '00000000-0000-0000-0000-00000000f151',
   '{Plato del día,Moro,Res}', 'ready', '2026-06-18 13:05-04', '2026-06-18 13:20-04'),
  ('00000000-0000-0000-0000-00000000f8c8', '00000000-0000-0000-0000-00000000f1a0', '00000000-0000-0000-0000-00000000f8b7',
   '00000000-0000-0000-0000-00000000f803', '00000000-0000-0000-0000-00000000f1b1', '00000000-0000-0000-0000-00000000f151',
   '{Plato del día,Moro}', 'ready', '2026-06-18 13:05-04', '2026-06-18 13:20-04'),
  ('00000000-0000-0000-0000-00000000f8c9', '00000000-0000-0000-0000-00000000f1a0', '00000000-0000-0000-0000-00000000f8b7',
   '00000000-0000-0000-0000-00000000f803', '00000000-0000-0000-0000-00000000f1b1', '00000000-0000-0000-0000-00000000f152',
   '{Chivo}', 'ready', '2026-06-18 13:05-04', '2026-06-18 13:25-04'),
  -- R5: Cocina de …f1b1, 6 min; …f1b2 sin estación, 20 min.
  ('00000000-0000-0000-0000-00000000f8ca', '00000000-0000-0000-0000-00000000f1a0', '00000000-0000-0000-0000-00000000f8e6',
   '00000000-0000-0000-0000-00000000f809', '00000000-0000-0000-0000-00000000f1b1', '00000000-0000-0000-0000-00000000f151',
   '{Refresco}', 'ready', '2026-06-22 12:00-04', '2026-06-22 12:06-04'),
  ('00000000-0000-0000-0000-00000000f8cb', '00000000-0000-0000-0000-00000000f1a0', '00000000-0000-0000-0000-00000000f8e7',
   '00000000-0000-0000-0000-00000000f80a', '00000000-0000-0000-0000-00000000f1b2', null,
   '{Sancocho R}', 'ready', '2026-06-22 12:00-04', '2026-06-22 12:20-04');

insert into sales (id, company_id, branch_id, restaurant_order_id, subtotal, itbis_amount, propina_legal, total,
                   payment_method, payment_status, amount_paid, ncf_type, ncf_requested, created_at, cancelled_at) values
  -- R3: el #1 anulado y cobrado otra vez; el #2 solo anulado.
  ('00000000-0000-0000-0000-00000000f8d1', '00000000-0000-0000-0000-00000000f1a0', '00000000-0000-0000-0000-00000000f1b1',
   '00000000-0000-0000-0000-00000000f803', 1270, 0, 0, 1270, 'cash', 'paid', 1270, 'consumer', false,
   '2026-06-18 13:30-04', '2026-06-18 13:35-04'),
  ('00000000-0000-0000-0000-00000000f8d2', '00000000-0000-0000-0000-00000000f1a0', '00000000-0000-0000-0000-00000000f1b1',
   '00000000-0000-0000-0000-00000000f803', 1270, 0, 0, 1270, 'cash', 'paid', 1270, 'consumer', false,
   '2026-06-18 13:40-04', null),
  ('00000000-0000-0000-0000-00000000f8d3', '00000000-0000-0000-0000-00000000f1a0', '00000000-0000-0000-0000-00000000f1b1',
   '00000000-0000-0000-0000-00000000f804', 350, 0, 0, 350, 'cash', 'paid', 350, 'consumer', false,
   '2026-06-18 14:10-04', '2026-06-18 14:20-04'),
  -- R4: Mesa 1 (300 + ITBIS 54 + propina 30; 700 + 126 + 70, anulada y cobrada otra vez),
  --     Barra R 1050 y mostrador 60.
  ('00000000-0000-0000-0000-00000000f8d4', '00000000-0000-0000-0000-00000000f1a0', '00000000-0000-0000-0000-00000000f1b1',
   '00000000-0000-0000-0000-00000000f805', 300, 54, 30, 384, 'cash', 'paid', 384, 'consumer', false,
   '2026-06-20 12:30-04', null),
  ('00000000-0000-0000-0000-00000000f8d5', '00000000-0000-0000-0000-00000000f1a0', '00000000-0000-0000-0000-00000000f1b1',
   '00000000-0000-0000-0000-00000000f806', 700, 126, 70, 896, 'cash', 'paid', 896, 'consumer', false,
   '2026-06-20 14:20-04', '2026-06-20 14:25-04'),
  ('00000000-0000-0000-0000-00000000f8d6', '00000000-0000-0000-0000-00000000f1a0', '00000000-0000-0000-0000-00000000f1b1',
   '00000000-0000-0000-0000-00000000f806', 700, 126, 70, 896, 'cash', 'paid', 896, 'consumer', false,
   '2026-06-20 14:30-04', null),
  ('00000000-0000-0000-0000-00000000f8d7', '00000000-0000-0000-0000-00000000f1a0', '00000000-0000-0000-0000-00000000f1b1',
   '00000000-0000-0000-0000-00000000f807', 1050, 0, 0, 1050, 'cash', 'paid', 1050, 'consumer', false,
   '2026-06-20 16:20-04', null),
  ('00000000-0000-0000-0000-00000000f8d8', '00000000-0000-0000-0000-00000000f1a0', '00000000-0000-0000-0000-00000000f1b1',
   '00000000-0000-0000-0000-00000000f808', 60, 0, 0, 60, 'cash', 'paid', 60, 'consumer', false,
   '2026-06-20 17:05-04', null),
  -- R5
  ('00000000-0000-0000-0000-00000000f8d9', '00000000-0000-0000-0000-00000000f1a0', '00000000-0000-0000-0000-00000000f1b1',
   '00000000-0000-0000-0000-00000000f809', 60, 0, 0, 60, 'cash', 'paid', 60, 'consumer', false,
   '2026-06-22 12:10-04', null),
  ('00000000-0000-0000-0000-00000000f8da', '00000000-0000-0000-0000-00000000f1a0', '00000000-0000-0000-0000-00000000f1b2',
   '00000000-0000-0000-0000-00000000f80a', 400, 0, 0, 400, 'cash', 'paid', 400, 'consumer', false,
   '2026-06-22 12:05-04', null);

-- Las líneas como las arma abrirCobroDelPedido: precio del producto y el del plato como
-- precio de la línea.
insert into sale_items (sale_id, company_id, product_id, product_name, quantity, price, custom_price, itbis, unit, restaurant_item_id)
select v.sale_id, '00000000-0000-0000-0000-00000000f1a0', it.product_id, it.name, it.quantity, p.price, it.unit_price, false, 'und', it.id
  from (values ('00000000-0000-0000-0000-00000000f8d1'::uuid, '00000000-0000-0000-0000-00000000f8b6'::uuid),
               ('00000000-0000-0000-0000-00000000f8d1', '00000000-0000-0000-0000-00000000f8b7'),
               ('00000000-0000-0000-0000-00000000f8d1', '00000000-0000-0000-0000-00000000f8b8'),
               ('00000000-0000-0000-0000-00000000f8d2', '00000000-0000-0000-0000-00000000f8b6'),
               ('00000000-0000-0000-0000-00000000f8d2', '00000000-0000-0000-0000-00000000f8b7'),
               ('00000000-0000-0000-0000-00000000f8d2', '00000000-0000-0000-0000-00000000f8b8'),
               ('00000000-0000-0000-0000-00000000f8d3', '00000000-0000-0000-0000-00000000f8b9'),
               ('00000000-0000-0000-0000-00000000f8d9', '00000000-0000-0000-0000-00000000f8e6'),
               ('00000000-0000-0000-0000-00000000f8d9', '00000000-0000-0000-0000-00000000f8e8'),
               ('00000000-0000-0000-0000-00000000f8da', '00000000-0000-0000-0000-00000000f8e7'),
               ('00000000-0000-0000-0000-00000000f8da', '00000000-0000-0000-0000-00000000f8e9')) v(sale_id, item_id)
  join restaurant_order_items it on it.id = v.item_id
  join products p on p.id = it.product_id;
select set_config('request.jwt.claims', '', true);

-- El reporte de un día de RD, con los límites que manda el front (inicio y fin del día).
create function pg_temp.reporte(p_branch uuid, p_dia date) returns jsonb language plpgsql as $$
begin
  return restaurante_reporte_cocina(p_branch, p_dia::timestamp at time zone 'America/Santo_Domingo',
                                    (p_dia + 1)::timestamp at time zone 'America/Santo_Domingo' - interval '1 millisecond');
end $$;

-- R1. Tiempos por estación (15-jun), con el umbral de …f1b1 en 10: Cocina cuenta los platos
--     de sus tres tickets listos (5 min el 2×, 10 y 25: 4 platos, promedio pesado por
--     cantidad (5×2 + 10 + 25) / 4 = 11.3, el más lento 25 y 2 atrasados, el de 10 y el de
--     25) y no el que sigue en cocina, ni como 0 min; Parrilla, el 2× de 6 min (el plato con
--     Chivo cuenta en las dos). Por hora: las 12 con 5 platos ((5×2 + 6×2 + 10) / 5 = 6.4)
--     y las 13 con 1. El resumen cuenta el plato 2× una vez, del primer envío (12:10) al
--     último listo (12:18): 8 min; 4 platos, (8×2 + 10 + 25) / 4 = 12.8 y 2 atrasados.
--     Todas las filas traen su sucursal.
do $$
declare
  v jsonb;
begin
  begin
    perform pg_temp.igual((select late_minutes from restaurant_settings where branch_id = '00000000-0000-0000-0000-00000000f1b1'), 10, 'umbral de …f1b1');
    set local role authenticated;
    perform pg_temp.como('00000000-0000-0000-0000-00000000f1f1');
    v := pg_temp.reporte(null, '2026-06-15');
    reset role;
    perform pg_temp.igual(v -> 'estaciones', '[
      {"stationId": "00000000-0000-0000-0000-00000000f151", "nombre": "Cocina", "sucursal": "Principal",
       "platos": 4, "promedioMin": 11.3, "maxMin": 25, "atrasados": 2},
      {"stationId": "00000000-0000-0000-0000-00000000f152", "nombre": "Parrilla", "sucursal": "Principal",
       "platos": 2, "promedioMin": 6, "maxMin": 6, "atrasados": 0}
    ]'::jsonb, 'estaciones');
    perform pg_temp.igual(v -> 'horas', '[
      {"hora": 12, "platos": 5, "promedioMin": 6.4},
      {"hora": 13, "platos": 1, "promedioMin": 25}
    ]'::jsonb, 'por hora');
    perform pg_temp.igual(v -> 'resumen', '{"platos": 4, "promedioMin": 12.8, "atrasados": 2}'::jsonb,
                          'resumen: el plato de dos estaciones una vez');
    insert into rst_resultado values ('R1 tiempos por estación', null);
  exception when others then
    insert into rst_resultado values ('R1 tiempos por estación', sqlerrm);
  end;
end $$;

-- R2. La hora es la de RD: el ticket enviado a las 11:30 p. m. del 16-jun (03:30 UTC del
--     17) entra en el día 16 y sale en la hora 23, no en la 3. Sus 12 min pasan del umbral
--     de 10: atrasado.
do $$
declare
  v jsonb;
begin
  begin
    perform pg_temp.igual((select sent_at from restaurant_kitchen_tickets where id = '00000000-0000-0000-0000-00000000f8c6'),
                          '2026-06-17 03:30+00'::timestamptz, 'enviado a las 03:30 UTC');
    set local role authenticated;
    perform pg_temp.como('00000000-0000-0000-0000-00000000f1f1');
    v := pg_temp.reporte(null, '2026-06-16');
    reset role;
    perform pg_temp.igual(v -> 'horas', '[{"hora": 23, "platos": 1, "promedioMin": 12}]'::jsonb, 'hora de RD');
    perform pg_temp.igual(v -> 'estaciones', '[
      {"stationId": "00000000-0000-0000-0000-00000000f151", "nombre": "Cocina", "sucursal": "Principal",
       "platos": 1, "promedioMin": 12, "maxMin": 12, "atrasados": 1}
    ]'::jsonb, 'en Cocina');
    perform pg_temp.igual(v -> 'resumen', '{"platos": 1, "promedioMin": 12, "atrasados": 1}'::jsonb, 'resumen');
    insert into rst_resultado values ('R2 hora de RD', null);
  exception when others then
    insert into rst_resultado values ('R2 hora de RD', sqlerrm);
  end;
end $$;

-- R3. Más vendidos y opciones (18-jun): el pedido anulado y cobrado otra vez cuenta una
--     vez (la venta viva) y el que solo tiene su venta anulada no cuenta. «Vendido» es el
--     precio de la línea (no el del producto) por la cantidad. El plato con Chivo (2×)
--     tiene dos tickets (Cocina y Parrilla) y cuenta una sola vez en Más vendidos y en el
--     resumen (15 min el de Res y 20 el de Chivo: (15 + 20×2) / 3 = 18.3); en Tiempos
--     cuenta en cada estación con sus 2 platos. Las cuentas de mostrador no salen por mesa.
do $$
declare
  v jsonb;
begin
  begin
    perform pg_temp.igual((select count(*)::int from sales where restaurant_order_id = '00000000-0000-0000-0000-00000000f803'),
                          2, 'el #1 con dos ventas');
    set local role authenticated;
    perform pg_temp.como('00000000-0000-0000-0000-00000000f1f1');
    v := pg_temp.reporte(null, '2026-06-18');
    reset role;
    perform pg_temp.igual(v -> 'platos', '[
      {"productId": "00000000-0000-0000-0000-00000000f101", "nombre": "Plato del día", "sucursal": "Principal", "cantidad": 3, "vendido": 1150},
      {"productId": "00000000-0000-0000-0000-00000000f102", "nombre": "Refresco", "sucursal": "Principal", "cantidad": 2, "vendido": 120}
    ]'::jsonb, 'más vendidos');
    perform pg_temp.igual(v -> 'opciones', '[
      {"grupo": "Arroz", "nombre": "Moro", "cantidad": 3, "extra": 0},
      {"grupo": "Carne", "nombre": "Chivo", "cantidad": 2, "extra": 200},
      {"grupo": "Carne", "nombre": "Res", "cantidad": 1, "extra": 50}
    ]'::jsonb, 'opciones');
    perform pg_temp.igual((select jsonb_object_agg(e ->> 'nombre', e -> 'platos') from jsonb_array_elements(v -> 'estaciones') e),
                          '{"Cocina": 3, "Parrilla": 2}'::jsonb, 'platos por estación');
    perform pg_temp.igual(v -> 'resumen', '{"platos": 3, "promedioMin": 18.3, "atrasados": 3}'::jsonb,
                          'resumen: el plato con Chivo una vez');
    perform pg_temp.igual(v -> 'mesas', '[]'::jsonb, 'sin mesas');
    insert into rst_resultado values ('R3 más vendidos y opciones', null);
  exception when others then
    insert into rst_resultado values ('R3 más vendidos y opciones', sqlerrm);
  end;
end $$;

-- R4. Por mesa (20-jun): la Mesa 1 con dos cuentas de 30 y 50 min (la segunda cuenta hasta
--     la entrega, después de cobrar), 3 platos (sin el anulado) y «vendido» sin ITBIS ni
--     propina de las ventas vivas (300 + 700, la anulada no). La Barra R, sin zona, va
--     primero (1050). La cuenta de mostrador no sale.
do $$
declare
  v jsonb;
begin
  begin
    set local role authenticated;
    perform pg_temp.como('00000000-0000-0000-0000-00000000f1f1');
    v := pg_temp.reporte(null, '2026-06-20');
    reset role;
    perform pg_temp.igual(v -> 'mesas', '[
      {"placeId": "00000000-0000-0000-0000-00000000f8a1", "nombre": "Barra R", "zona": null, "sucursal": "Principal",
       "cuentas": 1, "platos": 3, "vendido": 1050, "minutosPromedio": 20},
      {"placeId": "00000000-0000-0000-0000-00000000f141", "nombre": "Mesa 1", "zona": "Terraza", "sucursal": "Principal",
       "cuentas": 2, "platos": 3, "vendido": 1000, "minutosPromedio": 40}
    ]'::jsonb, 'por mesa');
    insert into rst_resultado values ('R4 por mesa', null);
  exception when others then
    insert into rst_resultado values ('R4 por mesa', sqlerrm);
  end;
end $$;

-- R5. Filtros (22-jun): el admin ve las dos sucursales (…f1b2 sin estación y con el umbral
--     de la columna: 20 min es atrasado; …f1b1 con el suyo de 10: 6 min no lo es), cada
--     fila con su sucursal, y el Plato del día de cada sucursal en su propia fila; con
--     p_branch_id solo esa. El cajero de …f1b1 ve solo lo suyo (RLS), y con …f1b2 nada.
--     Otra sucursal en el día del R1 y un día sin datos dan los cinco arreglos vacíos y
--     el resumen en ceros.
do $$
declare
  v_vacio jsonb := '{"estaciones": [], "horas": [], "resumen": {"platos": 0, "promedioMin": 0, "atrasados": 0},
                     "platos": [], "opciones": [], "mesas": []}';
  v jsonb;
  v_b2 jsonb;
  v_cajero jsonb;
  v_cajero_b2 jsonb;
  v_otra jsonb;
  v_sin_datos jsonb;
begin
  begin
    perform pg_temp.igual((select count(*)::int from restaurant_settings where branch_id = '00000000-0000-0000-0000-00000000f1b2'),
                          0, '…f1b2 sin configuración');
    set local role authenticated;
    perform pg_temp.como('00000000-0000-0000-0000-00000000f1f1');
    v := pg_temp.reporte(null, '2026-06-22');
    v_b2 := pg_temp.reporte('00000000-0000-0000-0000-00000000f1b2', '2026-06-22');
    v_otra := pg_temp.reporte('00000000-0000-0000-0000-00000000f1b2', '2026-06-15');
    v_sin_datos := pg_temp.reporte(null, '2026-06-10');
    perform pg_temp.como('00000000-0000-0000-0000-00000000f1f2');
    v_cajero := pg_temp.reporte(null, '2026-06-22');
    v_cajero_b2 := pg_temp.reporte('00000000-0000-0000-0000-00000000f1b2', '2026-06-22');
    reset role;

    perform pg_temp.igual(v -> 'estaciones', '[
      {"stationId": "00000000-0000-0000-0000-00000000f151", "nombre": "Cocina", "sucursal": "Principal",
       "platos": 1, "promedioMin": 6, "maxMin": 6, "atrasados": 0},
      {"stationId": null, "nombre": "Sin estación", "sucursal": "Segunda",
       "platos": 1, "promedioMin": 20, "maxMin": 20, "atrasados": 1}
    ]'::jsonb, 'el admin: las dos sucursales');
    perform pg_temp.igual(v -> 'resumen', '{"platos": 2, "promedioMin": 13, "atrasados": 1}'::jsonb,
                          'el admin: resumen con el umbral de cada sucursal');
    perform pg_temp.igual(v -> 'platos', '[
      {"productId": "00000000-0000-0000-0000-00000000f8f1", "nombre": "Sancocho R", "sucursal": "Segunda", "cantidad": 1, "vendido": 400},
      {"productId": "00000000-0000-0000-0000-00000000f101", "nombre": "Plato del día", "sucursal": "Principal", "cantidad": 1, "vendido": 300},
      {"productId": "00000000-0000-0000-0000-00000000f101", "nombre": "Plato del día", "sucursal": "Segunda", "cantidad": 1, "vendido": 300},
      {"productId": "00000000-0000-0000-0000-00000000f102", "nombre": "Refresco", "sucursal": "Principal", "cantidad": 1, "vendido": 60}
    ]'::jsonb, 'el admin: lo vendido en las dos, por sucursal');
    perform pg_temp.igual(v_b2 -> 'estaciones', '[
      {"stationId": null, "nombre": "Sin estación", "sucursal": "Segunda", "platos": 1, "promedioMin": 20, "maxMin": 20, "atrasados": 1}
    ]'::jsonb, 'solo …f1b2');
    perform pg_temp.igual(v_b2 -> 'platos', '[
      {"productId": "00000000-0000-0000-0000-00000000f8f1", "nombre": "Sancocho R", "sucursal": "Segunda", "cantidad": 1, "vendido": 400},
      {"productId": "00000000-0000-0000-0000-00000000f101", "nombre": "Plato del día", "sucursal": "Segunda", "cantidad": 1, "vendido": 300}
    ]'::jsonb, 'lo vendido en …f1b2');
    perform pg_temp.igual(v_cajero, '{"estaciones": [
      {"stationId": "00000000-0000-0000-0000-00000000f151", "nombre": "Cocina", "sucursal": "Principal",
       "platos": 1, "promedioMin": 6, "maxMin": 6, "atrasados": 0}],
      "horas": [{"hora": 12, "platos": 1, "promedioMin": 6}],
      "resumen": {"platos": 1, "promedioMin": 6, "atrasados": 0},
      "platos": [
        {"productId": "00000000-0000-0000-0000-00000000f101", "nombre": "Plato del día", "sucursal": "Principal", "cantidad": 1, "vendido": 300},
        {"productId": "00000000-0000-0000-0000-00000000f102", "nombre": "Refresco", "sucursal": "Principal", "cantidad": 1, "vendido": 60}],
      "opciones": [], "mesas": []}'::jsonb, 'el cajero: solo …f1b1');
    perform pg_temp.igual(v_cajero_b2, v_vacio, 'el cajero con …f1b2');
    perform pg_temp.igual(v_otra, v_vacio, 'otra sucursal');
    perform pg_temp.igual(v_sin_datos, v_vacio, 'día sin datos');
    insert into rst_resultado values ('R5 filtros y sucursales', null);
  exception when others then
    insert into rst_resultado values ('R5 filtros y sucursales', sqlerrm);
  end;
end $$;

-- R6. Permisos: anon no la ejecuta; authenticated sí, y es security invoker (la RLS de
--     cada tabla filtra). El admin de la otra empresa no ve nada de …f1a0, ni pidiendo
--     …f1b1.
do $$
declare
  v_vacio jsonb := '{"estaciones": [], "horas": [], "resumen": {"platos": 0, "promedioMin": 0, "atrasados": 0},
                     "platos": [], "opciones": [], "mesas": []}';
  v_todo jsonb;
  v_b1 jsonb;
begin
  begin
    perform pg_temp.igual(has_function_privilege('anon', 'public.restaurante_reporte_cocina(uuid,timestamptz,timestamptz)', 'execute'),
                          false, 'anon');
    perform pg_temp.igual(has_function_privilege('authenticated', 'public.restaurante_reporte_cocina(uuid,timestamptz,timestamptz)', 'execute'),
                          true, 'authenticated');
    perform pg_temp.igual((select prosecdef from pg_proc where oid = 'public.restaurante_reporte_cocina(uuid,timestamptz,timestamptz)'::regprocedure),
                          false, 'security invoker');
    set local role anon;
    perform pg_temp.debe_fallar($q$select restaurante_reporte_cocina(null, '2026-06-01', '2026-07-01')$q$, '%permission denied for function%');
    reset role;

    set local role authenticated;
    perform pg_temp.como('00000000-0000-0000-0000-00000000f2f1');
    v_todo := restaurante_reporte_cocina(null, '2026-06-01 00:00-04', '2026-06-30 23:59:59-04');
    v_b1 := restaurante_reporte_cocina('00000000-0000-0000-0000-00000000f1b1', '2026-06-01 00:00-04', '2026-06-30 23:59:59-04');
    reset role;
    perform pg_temp.igual(v_todo, v_vacio, 'otra empresa');
    perform pg_temp.igual(v_b1, v_vacio, 'otra empresa pidiendo …f1b1');
    insert into rst_resultado values ('R6 permisos', null);
  exception when others then
    insert into rst_resultado values ('R6 permisos', sqlerrm);
  end;
end $$;

-- =============================================================================
-- S*. Dividir la cuenta: cobrar por partes (entrega 4B, migración 20261208100000).
-- =============================================================================

-- …f1b1 cobra al final, con la comisión del camarero (Juan, 5 %) y sin el 10 %, y así
-- se queda (S2 pasa un momento a «cobrar al pedir» y lo devuelve). El Refresco entra al
-- menú de …f1b1 para pedirlo por RPC. Las cuentas son de mostrador, del cajero con Juan,
-- y las ventas como las de los C* (sin ITBIS). Cada caso deja sus cuentas cobradas o
-- canceladas.
select set_config('request.jwt.claims', '', true);
update restaurant_settings set charge_mode = 'at_end', waiter_commission = true, tip_enabled = false
 where branch_id = '00000000-0000-0000-0000-00000000f1b1';
insert into restaurant_menu_items (company_id, branch_id, product_id) values
  ('00000000-0000-0000-0000-00000000f1a0', '00000000-0000-0000-0000-00000000f1b1', '00000000-0000-0000-0000-00000000f102');

-- Una cuenta de mostrador del cajero con Juan, y sus platos: el Plato del día con Moro
-- y Pollo (300) y el Refresco (60).
create function pg_temp.cuenta() returns restaurant_orders
language sql as $$
  select restaurante_abrir_pedido('00000000-0000-0000-0000-00000000f1b1', 'counter', null, null, null,
                                  '00000000-0000-0000-0000-00000000f161')
$$;
create function pg_temp.plato(p_order uuid, p_qty numeric) returns restaurant_order_items
language sql as $$
  select restaurante_agregar_plato(p_order, '00000000-0000-0000-0000-00000000f101', p_qty,
    array['00000000-0000-0000-0000-00000000f183', '00000000-0000-0000-0000-00000000f182']::uuid[], null, false)
$$;
create function pg_temp.refresco_en(p_order uuid, p_qty numeric) returns restaurant_order_items
language sql as $$
  select restaurante_agregar_plato(p_order, '00000000-0000-0000-0000-00000000f102', p_qty, '{}'::uuid[], null, false)
$$;

-- Una línea de una parte, como la manda «Dividir» ([{item_id, quantity}]); se juntan con ||.
create function pg_temp.parte(p_item uuid, p_qty numeric) returns jsonb
language sql as $$
  select jsonb_build_array(jsonb_build_object('item_id', p_item, 'quantity', p_qty))
$$;

-- Las líneas de la venta de una parte, como las arma «Cobrar esta parte»: como
-- pg_temp.lineas, pero solo los platos de la parte y con su cantidad. Un plato que ya
-- no existe (uno pendiente se borra al anularlo) no sale.
create function pg_temp.lineas_parte(p_parte jsonb) returns jsonb
language sql as $$
  select coalesce(jsonb_agg(jsonb_build_object(
           'product_id', it.product_id, 'product_name', it.name, 'quantity', (e ->> 'quantity')::numeric,
           'price', p.price, 'custom_price', it.unit_price, 'itbis', false, 'unit', 'und',
           'restaurant_item_id', it.id) order by it.created_at, it.id), '[]'::jsonb)
    from jsonb_array_elements(p_parte) e
    join restaurant_order_items it on it.id = (e ->> 'item_id')::uuid
    join products p on p.id = it.product_id
$$;

-- S1. Por plato en dos partes: de un Plato ×2 y un Refresco, la primera parte (un
--     plato) se prepara y se cobra (300): la cuenta sigue abierta, sin parte en cobro,
--     sin % ni hora de cobro. La segunda, con lo que falta y sin preparar, la cierra con
--     el % del camarero. Las dos ventas vivas suman la cuenta (660).
do $$
declare
  v_o  restaurant_orders;
  v_x  restaurant_order_items;
  v_y  restaurant_order_items;
  v_s  sales;
begin
  begin
    set local role authenticated;
    perform pg_temp.como('00000000-0000-0000-0000-00000000f1f2');
    v_o := pg_temp.cuenta();
    v_x := pg_temp.plato(v_o.id, 2);
    v_y := pg_temp.refresco_en(v_o.id, 1);

    perform restaurante_preparar_parte(v_o.id, pg_temp.parte(v_x.id, 1));
    perform pg_temp.igual((select charging_part from restaurant_orders where id = v_o.id), pg_temp.parte(v_x.id, 1),
                          'la parte en cobro');
    v_s := pg_temp.venta(v_o.id, pg_temp.lineas_parte(pg_temp.parte(v_x.id, 1)));
    perform pg_temp.igual(v_s.total, 300::numeric, 'total de la primera parte');
    perform pg_temp.igual((select status from restaurant_orders where id = v_o.id), 'open', 'la cuenta sigue abierta');
    perform pg_temp.igual((select charging_part from restaurant_orders where id = v_o.id), null::jsonb, 'sin parte en cobro');
    perform pg_temp.igual((select commission_rate from restaurant_orders where id = v_o.id), null::numeric, 'sin % todavía');
    perform pg_temp.igual((select paid_at from restaurant_orders where id = v_o.id), null::timestamptz, 'sin hora de cobro');

    v_s := pg_temp.venta(v_o.id, pg_temp.lineas_parte(pg_temp.parte(v_x.id, 1) || pg_temp.parte(v_y.id, 1)));
    perform pg_temp.igual(v_s.total, 360::numeric, 'total de lo que faltaba');
    perform pg_temp.igual((select status from restaurant_orders where id = v_o.id), 'paid', 'cobrada con lo que falta');
    perform pg_temp.igual((select paid_at is not null from restaurant_orders where id = v_o.id), true, 'hora de cobro');
    perform pg_temp.igual((select commission_rate from restaurant_orders where id = v_o.id), 5::numeric, '% del camarero');
    perform pg_temp.igual((select sum(total) from sales where restaurant_order_id = v_o.id and cancelled_at is null),
                          660::numeric, 'las dos partes suman la cuenta');
    reset role;
    insert into rst_resultado values ('S1 por plato en dos partes', null);
  exception when others then
    insert into rst_resultado values ('S1 por plato en dos partes', sqlerrm);
  end;
end $$;

-- S2. Protecciones. (a) Un carrito de «Cobrar» que se quedó viejo (entró un Refresco)
--     se rechaza como hoy; (b) una venta que no es la parte preparada, también.
--     Preparar no acepta (c) más de lo que falta, (d) más de 2 decimales, (e) ningún
--     plato (vacío o solo ceros), un plato repetido ni (f) «cobrar al pedir». (g) Otro
--     cajero cobra todo lo que falta sin preparar mientras hay una parte preparada: la
--     cuenta queda cobrada una vez, sin parte en cobro, y el carrito de la parte ya no
--     entra (la cuenta ya está cobrada); y un carrito de todo armado antes de cobrar
--     una parte pasa de lo que falta y se rechaza. (h) Un plato de la parte preparada
--     se anula antes de cobrarla (pendiente: se borra): la venta ya no es la parte y se
--     rechaza, y esa parte no se vuelve a preparar. (i) Lo mismo con el plato en cocina
--     (queda «void», con su motivo): la venta armada antes de anularlo se rechaza y la
--     cuenta sigue abierta, sin venta.
do $$
declare
  v_o   restaurant_orders;
  v_x   restaurant_order_items;
  v_y   restaurant_order_items;
  v_l   jsonb;
  v_lv  jsonb;
  v_sql text := 'select restaurante_preparar_parte(%L, %L::jsonb)';
  v_ven text := 'select pg_temp.venta(%L, %L::jsonb)';
  v_msg text := 'Las líneas del pedido cambiaron. Vuelve a abrir el cobro desde Pedidos.';
begin
  begin
    set local role authenticated;
    perform pg_temp.como('00000000-0000-0000-0000-00000000f1f2');
    -- (a) y (b): Plato ×1, y el Refresco entra después de armar el carrito.
    v_o := pg_temp.cuenta();
    v_x := pg_temp.plato(v_o.id, 1);
    v_l := pg_temp.lineas(v_o.id);
    v_y := pg_temp.refresco_en(v_o.id, 1);
    perform pg_temp.debe_fallar(format(v_ven, v_o.id, v_l), v_msg);
    perform restaurante_preparar_parte(v_o.id, pg_temp.parte(v_x.id, 1));
    perform pg_temp.debe_fallar(format(v_ven, v_o.id, pg_temp.lineas_parte(pg_temp.parte(v_y.id, 1))), v_msg);

    -- (c), (d), (e)
    perform pg_temp.debe_fallar(format(v_sql, v_o.id, pg_temp.parte(v_x.id, 2)),
                                format('La cantidad de «%s» pasa de lo que falta.', v_x.name));
    perform pg_temp.debe_fallar(format(v_sql, v_o.id, pg_temp.parte(v_x.id, 0.333)), 'La DGII acepta 2 decimales en la cantidad.');
    perform pg_temp.debe_fallar(format(v_sql, v_o.id, '[]'), 'Elige al menos un plato.');
    perform pg_temp.debe_fallar(format(v_sql, v_o.id, pg_temp.parte(v_x.id, 0)), 'Elige al menos un plato.');
    perform pg_temp.debe_fallar(format(v_sql, v_o.id, pg_temp.parte(v_x.id, 0.5) || pg_temp.parte(v_x.id, 0.5)), '%una sola vez%');
    perform pg_temp.igual((select charging_part from restaurant_orders where id = v_o.id), pg_temp.parte(v_x.id, 1),
                          'sigue la parte de (b)');
    perform pg_temp.igual((select count(*)::int from sales where restaurant_order_id = v_o.id), 0, 'ninguna venta quedó');

    -- (f) «Cobrar al pedir» un momento, y de vuelta a «cobrar al final».
    reset role;
    perform set_config('request.jwt.claims', '', true);
    update restaurant_settings set charge_mode = 'upfront' where branch_id = '00000000-0000-0000-0000-00000000f1b1';
    set local role authenticated;
    perform pg_temp.como('00000000-0000-0000-0000-00000000f1f2');
    perform pg_temp.debe_fallar(format(v_sql, v_o.id, pg_temp.parte(v_x.id, 1)), 'Dividir la cuenta es solo con «Cobrar al final».');
    reset role;
    perform set_config('request.jwt.claims', '', true);
    update restaurant_settings set charge_mode = 'at_end' where branch_id = '00000000-0000-0000-0000-00000000f1b1';
    set local role authenticated;
    perform pg_temp.como('00000000-0000-0000-0000-00000000f1f2');
    perform restaurante_cancelar_pedido(v_o.id, null);

    -- (g) Plato ×2: parte de un plato preparada, y la venta de todo lo que falta entra.
    v_o := pg_temp.cuenta();
    v_x := pg_temp.plato(v_o.id, 2);
    perform restaurante_preparar_parte(v_o.id, pg_temp.parte(v_x.id, 1));
    perform pg_temp.venta(v_o.id, pg_temp.lineas(v_o.id));
    perform pg_temp.igual((select status from restaurant_orders where id = v_o.id), 'paid', 'cobrada entera');
    perform pg_temp.igual((select charging_part from restaurant_orders where id = v_o.id), null::jsonb, 'la parte se borró');
    perform pg_temp.igual((select commission_rate from restaurant_orders where id = v_o.id), 5::numeric, '% del camarero');
    perform pg_temp.debe_fallar(format(v_ven, v_o.id, pg_temp.lineas_parte(pg_temp.parte(v_x.id, 1))),
                                format('El pedido #%s ya fue cobrado.', v_o.number));
    perform pg_temp.igual((select count(*)::int from sales where restaurant_order_id = v_o.id), 1, 'cobrada una sola vez');
    -- Y al revés: el carrito de «Cobrar» (todo) armado antes de cobrar una parte pasa de
    -- lo que falta y se rechaza; lo que falta sí entra.
    v_o := pg_temp.cuenta();
    v_x := pg_temp.plato(v_o.id, 2);
    v_l := pg_temp.lineas(v_o.id);
    perform restaurante_preparar_parte(v_o.id, pg_temp.parte(v_x.id, 1));
    perform pg_temp.venta(v_o.id, pg_temp.lineas_parte(pg_temp.parte(v_x.id, 1)));
    perform pg_temp.debe_fallar(format(v_ven, v_o.id, v_l), v_msg);
    perform pg_temp.venta(v_o.id, pg_temp.lineas_parte(pg_temp.parte(v_x.id, 1)));
    perform pg_temp.igual((select status from restaurant_orders where id = v_o.id), 'paid', 'cobrada con lo que faltaba');

    -- (h) Plato ×2 y Refresco: parte de un plato y el Refresco; el Refresco se anula.
    v_o := pg_temp.cuenta();
    v_x := pg_temp.plato(v_o.id, 2);
    v_y := pg_temp.refresco_en(v_o.id, 1);
    v_l := pg_temp.parte(v_x.id, 1) || pg_temp.parte(v_y.id, 1);
    perform restaurante_preparar_parte(v_o.id, v_l);
    perform restaurante_anular_plato(v_y.id, '');
    perform pg_temp.debe_fallar(format(v_ven, v_o.id, pg_temp.lineas_parte(v_l)), v_msg);
    perform pg_temp.debe_fallar(format(v_sql, v_o.id, v_l), 'Ese plato no está en este pedido.');
    perform pg_temp.igual((select count(*)::int from sales where restaurant_order_id = v_o.id), 0, 'no se cobró');
    perform restaurante_cancelar_pedido(v_o.id, null);

    -- (i) Plato ×1 y Refresco ×1 en cocina; las líneas de la venta se arman antes de
    --     preparar la parte de los dos, y el administrador anula el Refresco con motivo.
    v_o := pg_temp.cuenta();
    v_x := pg_temp.plato(v_o.id, 1);
    v_y := pg_temp.refresco_en(v_o.id, 1);
    perform pg_temp.igual(restaurante_enviar_a_cocina(v_o.id), 2, 'los dos a cocina');
    v_l := pg_temp.parte(v_x.id, 1) || pg_temp.parte(v_y.id, 1);
    v_lv := pg_temp.lineas_parte(v_l);
    perform restaurante_preparar_parte(v_o.id, v_l);
    perform pg_temp.como('00000000-0000-0000-0000-00000000f1f1');
    perform restaurante_anular_plato(v_y.id, 'Se derramó');
    perform pg_temp.igual((select status from restaurant_order_items where id = v_y.id), 'void', 'el Refresco queda anulado');
    perform pg_temp.como('00000000-0000-0000-0000-00000000f1f2');
    perform pg_temp.debe_fallar(format(v_ven, v_o.id, v_lv), '%Las líneas del pedido cambiaron%');
    perform pg_temp.igual((select status from restaurant_orders where id = v_o.id), 'open', 'sigue abierta');
    perform pg_temp.igual((select count(*)::int from sales where restaurant_order_id = v_o.id and cancelled_at is null), 0,
                          'sin venta viva');
    perform pg_temp.como('00000000-0000-0000-0000-00000000f1f1');
    perform restaurante_cancelar_pedido(v_o.id, 'Prueba');
    reset role;
    insert into rst_resultado values ('S2 protecciones', null);
  exception when others then
    insert into rst_resultado values ('S2 protecciones', sqlerrm);
  end;
end $$;

-- S3. Partes casi iguales: un Plato entre tres, con 2 decimales. 0.33 y 0.33 (99 cada
--     una) dejan la cuenta abierta; la última se lleva lo que falta (0.34, sin preparar)
--     y la cierra. Las tres ventas suman el plato (300).
do $$
declare
  v_o  restaurant_orders;
  v_x  restaurant_order_items;
  v_s1 sales;
  v_s2 sales;
  v_s3 sales;
begin
  begin
    set local role authenticated;
    perform pg_temp.como('00000000-0000-0000-0000-00000000f1f2');
    v_o := pg_temp.cuenta();
    v_x := pg_temp.plato(v_o.id, 1);

    perform restaurante_preparar_parte(v_o.id, pg_temp.parte(v_x.id, 0.33));
    v_s1 := pg_temp.venta(v_o.id, pg_temp.lineas_parte(pg_temp.parte(v_x.id, 0.33)));
    perform pg_temp.igual(v_s1.total, 99::numeric, 'primera parte');
    perform pg_temp.igual((select status from restaurant_orders where id = v_o.id), 'open', 'abierta tras la primera');
    perform restaurante_preparar_parte(v_o.id, pg_temp.parte(v_x.id, 0.33));
    v_s2 := pg_temp.venta(v_o.id, pg_temp.lineas_parte(pg_temp.parte(v_x.id, 0.33)));
    perform pg_temp.igual(v_s2.total, 99::numeric, 'segunda parte');
    perform pg_temp.igual((select status from restaurant_orders where id = v_o.id), 'open', 'abierta tras la segunda');
    v_s3 := pg_temp.venta(v_o.id, pg_temp.lineas_parte(pg_temp.parte(v_x.id, 0.34)));
    perform pg_temp.igual((select status from restaurant_orders where id = v_o.id), 'paid', 'la última la cierra');

    perform pg_temp.igual((select quantity from sale_items where sale_id = v_s1.id), 0.33::numeric, 'cantidad de la primera');
    perform pg_temp.igual((select quantity from sale_items where sale_id = v_s2.id), 0.33::numeric, 'cantidad de la segunda');
    perform pg_temp.igual((select quantity from sale_items where sale_id = v_s3.id), 0.34::numeric, 'cantidad de la última');
    perform pg_temp.igual((select sum(total) from sales where restaurant_order_id = v_o.id and cancelled_at is null),
                          300::numeric, 'las tres suman el plato');
    reset role;
    insert into rst_resultado values ('S3 partes casi iguales', null);
  exception when others then
    insert into rst_resultado values ('S3 partes casi iguales', sqlerrm);
  end;
end $$;

-- S4. Anular una parte y reabrir: una cuenta cobrada en dos partes (un plato y un
--     plato). Anular la segunda no la reabre sola; reabrirla la deja abierta, sin % ni
--     hora de cobro, y lo que falta se cobra sin preparar. Pagada y sin nada que falte
--     no se reabre (el mensaje de siempre).
do $$
declare
  v_o restaurant_orders;
  v_x restaurant_order_items;
  v_s sales;
begin
  begin
    set local role authenticated;
    perform pg_temp.como('00000000-0000-0000-0000-00000000f1f2');
    v_o := pg_temp.cuenta();
    v_x := pg_temp.plato(v_o.id, 2);
    perform restaurante_preparar_parte(v_o.id, pg_temp.parte(v_x.id, 1));
    perform pg_temp.venta(v_o.id, pg_temp.lineas_parte(pg_temp.parte(v_x.id, 1)));
    v_s := pg_temp.venta(v_o.id, pg_temp.lineas_parte(pg_temp.parte(v_x.id, 1)));
    perform pg_temp.igual((select status from restaurant_orders where id = v_o.id), 'paid', 'cobrada en dos partes');

    perform pg_temp.como('00000000-0000-0000-0000-00000000f1f1');
    perform annul_sale(v_s.id, 'Prueba', 'cash');
    perform pg_temp.igual((select status from restaurant_orders where id = v_o.id), 'paid', 'anular una parte no la reabre sola');

    perform pg_temp.como('00000000-0000-0000-0000-00000000f1f2');
    perform restaurante_reabrir_pedido(v_o.id);
    perform pg_temp.igual((select status from restaurant_orders where id = v_o.id), 'open', 'reabierta');
    perform pg_temp.igual((select commission_rate from restaurant_orders where id = v_o.id), null::numeric, 'sin % congelado');
    perform pg_temp.igual((select paid_at from restaurant_orders where id = v_o.id), null::timestamptz, 'sin hora de cobro');

    perform pg_temp.venta(v_o.id, pg_temp.lineas_parte(pg_temp.parte(v_x.id, 1)));
    perform pg_temp.igual((select status from restaurant_orders where id = v_o.id), 'paid', 'cobrada otra vez');
    perform pg_temp.igual((select commission_rate from restaurant_orders where id = v_o.id), 5::numeric, '% otra vez');
    perform pg_temp.debe_fallar(format('select restaurante_reabrir_pedido(%L)', v_o.id), 'Este pedido tiene una venta vigente.');
    reset role;
    insert into rst_resultado values ('S4 anular una parte y reabrir', null);
  exception when others then
    insert into rst_resultado values ('S4 anular una parte y reabrir', sqlerrm);
  end;
end $$;

-- S5. Con una parte cobrada (el Plato de un Plato y un Refresco): el plato con algo
--     pagado no se anula y la cuenta no se cancela. Anular el Refresco que faltaba
--     (pendiente) la cierra sola, con el % del camarero.
do $$
declare
  v_o restaurant_orders;
  v_x restaurant_order_items;
  v_y restaurant_order_items;
begin
  begin
    set local role authenticated;
    perform pg_temp.como('00000000-0000-0000-0000-00000000f1f2');
    v_o := pg_temp.cuenta();
    v_x := pg_temp.plato(v_o.id, 1);
    v_y := pg_temp.refresco_en(v_o.id, 1);
    perform restaurante_preparar_parte(v_o.id, pg_temp.parte(v_x.id, 1));
    perform pg_temp.venta(v_o.id, pg_temp.lineas_parte(pg_temp.parte(v_x.id, 1)));
    perform pg_temp.igual((select status from restaurant_orders where id = v_o.id), 'open', 'falta el Refresco');

    perform pg_temp.debe_fallar(format('select restaurante_anular_plato(%L, %L)', v_x.id, 'x'),
                                'Ya se cobró una parte de este plato. Anula primero la factura de esa parte.');
    perform pg_temp.debe_fallar(format('select restaurante_cancelar_pedido(%L, %L)', v_o.id, 'x'),
                                'Este pedido tiene partes cobradas. Anula sus facturas primero.');
    perform pg_temp.igual((select status from restaurant_order_items where id = v_x.id), 'pending', 'el plato sigue');

    perform restaurante_anular_plato(v_y.id, '');
    perform pg_temp.igual((select status from restaurant_orders where id = v_o.id), 'paid', 'se cerró sola');
    perform pg_temp.igual((select paid_at is not null from restaurant_orders where id = v_o.id), true, 'hora de cobro');
    perform pg_temp.igual((select commission_rate from restaurant_orders where id = v_o.id), 5::numeric, '% del camarero');
    reset role;
    insert into rst_resultado values ('S5 anular plato y cancelar con partes', null);
  exception when others then
    insert into rst_resultado values ('S5 anular plato y cancelar con partes', sqlerrm);
  end;
end $$;

-- S6. Existencias: de lo pedido en cuentas abiertas cuenta solo lo que falta por cobrar
--     (lo cobrado ya bajó el stock). Otros casos dejan Refrescos en cuentas abiertas, así
--     que P = lo que falta de ellos; el Refresco queda en P + 3. La cuenta A pide 2 y
--     cobra uno (queda P + 2); la B pide uno y entra, otro más ya no. El menú del QR
--     cuenta igual: lo ofrece antes del Refresco de B y ya no después. Luego A se cobra entera, B
--     se cancela y el Refresco vuelve a su existencia.
do $$
declare
  v_antes numeric;
  v_p     numeric;
  v_a     restaurant_orders;
  v_b     restaurant_orders;
  v_x     restaurant_order_items;
begin
  begin
    perform set_config('request.jwt.claims', '', true);
    select stock into v_antes from products where id = '00000000-0000-0000-0000-00000000f102';
    select coalesce(sum(i.quantity - coalesce((
             select sum(si.quantity)
               from sale_items si
               join sales s on s.id = si.sale_id
              where si.restaurant_item_id = i.id and s.restaurant_order_id = i.order_id and s.cancelled_at is null), 0)), 0)
      into v_p
      from restaurant_order_items i
      join restaurant_orders o on o.id = i.order_id
     where i.product_id = '00000000-0000-0000-0000-00000000f102' and i.status <> 'void'
       and o.company_id = '00000000-0000-0000-0000-00000000f1a0' and o.status = 'open';
    update products set stock = v_p + 3 where id = '00000000-0000-0000-0000-00000000f102';

    set local role authenticated;
    perform pg_temp.como('00000000-0000-0000-0000-00000000f1f2');
    v_a := pg_temp.cuenta();
    v_x := pg_temp.refresco_en(v_a.id, 2);
    perform restaurante_preparar_parte(v_a.id, pg_temp.parte(v_x.id, 1));
    perform pg_temp.venta(v_a.id, pg_temp.lineas_parte(pg_temp.parte(v_x.id, 1)));
    perform pg_temp.igual((select stock from products where id = '00000000-0000-0000-0000-00000000f102'), v_p + 2, 'la parte bajó el stock');
    reset role;
    perform pg_temp.igual(exists (select 1 from _restaurante_qr_platos_hoy('00000000-0000-0000-0000-00000000f1b1',
                                    '00000000-0000-0000-0000-00000000f1a0') where pid = '00000000-0000-0000-0000-00000000f102'),
                          true, 'el menú del QR lo ofrece');

    set local role authenticated;
    perform pg_temp.como('00000000-0000-0000-0000-00000000f1f2');
    v_b := pg_temp.cuenta();
    perform pg_temp.refresco_en(v_b.id, 1);
    perform pg_temp.debe_fallar(format('select pg_temp.refresco_en(%L, 1)', v_b.id), '«Refresco» no hay hoy (sin existencia).');
    reset role;
    perform pg_temp.igual(exists (select 1 from _restaurante_qr_platos_hoy('00000000-0000-0000-0000-00000000f1b1',
                                    '00000000-0000-0000-0000-00000000f1a0') where pid = '00000000-0000-0000-0000-00000000f102'),
                          false, 'el menú del QR ya no lo ofrece');

    set local role authenticated;
    perform pg_temp.como('00000000-0000-0000-0000-00000000f1f2');
    perform pg_temp.venta(v_a.id, pg_temp.lineas_parte(pg_temp.parte(v_x.id, 1)));
    perform pg_temp.igual((select status from restaurant_orders where id = v_a.id), 'paid', 'A cobrada');
    perform restaurante_cancelar_pedido(v_b.id, null);
    reset role;
    perform set_config('request.jwt.claims', '', true);
    update products set stock = v_antes where id = '00000000-0000-0000-0000-00000000f102';
    insert into rst_resultado values ('S6 existencias con partes', null);
  exception when others then
    insert into rst_resultado values ('S6 existencias con partes', sqlerrm);
  end;
end $$;

-- S7. Permisos: anon no ejecuta restaurante_preparar_parte; la cocina de otra sucursal
--     no encuentra el pedido. Es security definer, la ejecuta authenticated y no anon;
--     las internas (_restaurante_pagado, _restaurante_cerrar_cuenta) no las ejecuta
--     authenticated.
do $$
declare
  v_o restaurant_orders;
  v_x restaurant_order_items;
  v_sql text := 'select restaurante_preparar_parte(%L, %L::jsonb)';
begin
  begin
    set local role authenticated;
    perform pg_temp.como('00000000-0000-0000-0000-00000000f1f2');
    v_o := pg_temp.cuenta();
    v_x := pg_temp.plato(v_o.id, 1);
    reset role;

    set local role anon;
    perform pg_temp.debe_fallar(format(v_sql, v_o.id, pg_temp.parte(v_x.id, 1)), '%permission denied for function%');
    reset role;
    set local role authenticated;
    perform pg_temp.como('00000000-0000-0000-0000-00000000f1f5');
    perform pg_temp.debe_fallar(format(v_sql, v_o.id, pg_temp.parte(v_x.id, 1)), 'Pedido no encontrado.');
    perform pg_temp.como('00000000-0000-0000-0000-00000000f1f2');
    perform restaurante_cancelar_pedido(v_o.id, null);
    reset role;

    perform pg_temp.igual((select proacl::text from pg_proc
                            where oid = 'public.restaurante_preparar_parte(uuid,jsonb)'::regprocedure) like '%anon%',
                          false, 'proacl sin anon');
    perform pg_temp.igual(has_function_privilege('authenticated', 'public.restaurante_preparar_parte(uuid,jsonb)', 'execute'),
                          true, 'authenticated la ejecuta');
    perform pg_temp.igual((select prosecdef from pg_proc where oid = 'public.restaurante_preparar_parte(uuid,jsonb)'::regprocedure),
                          true, 'security definer');
    perform pg_temp.igual((select proconfig::text from pg_proc where oid = 'public.restaurante_preparar_parte(uuid,jsonb)'::regprocedure),
                          '{search_path=public}', 'search_path');
    perform pg_temp.igual(has_function_privilege('authenticated', 'public._restaurante_pagado(uuid)', 'execute'), false,
                          'authenticated y _restaurante_pagado');
    perform pg_temp.igual(has_function_privilege('authenticated', 'public._restaurante_cerrar_cuenta(uuid)', 'execute'), false,
                          'authenticated y _restaurante_cerrar_cuenta');
    insert into rst_resultado values ('S7 permisos de dividir', null);
  exception when others then
    insert into rst_resultado values ('S7 permisos de dividir', sqlerrm);
  end;
end $$;

-- =============================================================================
-- U*. Unir mesas (entrega 4B, migración 20261208110000).
-- =============================================================================

-- Datos de los U*, como dueño de las tablas: la Mesa 4 (…f144) en la zona de las otras
-- (la Mesa 2 y la Mesa 3 nacieron en los P* y los D*) y una mesa de la Segunda (…f145).
-- …f1b1 cobra al final, como la dejan los S*. Las cuentas que otros casos dejaron
-- abiertas en las Mesas 1 a 4 se cancelan (el admin, con motivo): cada U* empieza con
-- las cuatro libres y las deja libres (cobra o cancela lo que abre).
select set_config('request.jwt.claims', '', true);
insert into restaurant_places (id, company_id, branch_id, zone_id, name) values
  ('00000000-0000-0000-0000-00000000f144', '00000000-0000-0000-0000-00000000f1a0', '00000000-0000-0000-0000-00000000f1b1',
   '00000000-0000-0000-0000-00000000f131', 'Mesa 4'),
  ('00000000-0000-0000-0000-00000000f145', '00000000-0000-0000-0000-00000000f1a0', '00000000-0000-0000-0000-00000000f1b2',
   null, 'Mesa de la Segunda');
update restaurant_settings set charge_mode = 'at_end' where branch_id = '00000000-0000-0000-0000-00000000f1b1';
do $$
declare
  v_id uuid;
begin
  perform pg_temp.como('00000000-0000-0000-0000-00000000f1f1');
  for v_id in
    select id from restaurant_orders
     where status = 'open'
       and place_id in ('00000000-0000-0000-0000-00000000f141', '00000000-0000-0000-0000-00000000f142',
                        '00000000-0000-0000-0000-00000000f143', '00000000-0000-0000-0000-00000000f144')
  loop
    perform restaurante_cancelar_pedido(v_id, 'Prueba: mesa libre para los U*');
  end loop;
  perform set_config('request.jwt.claims', '', true);
end $$;

-- U1. Unir una mesa libre: la Mesa 2 entra en la cuenta de la Mesa 1 y ya no abre otra
--     cuenta; soltarla la deja libre. Otra cuenta no se mueve a una mesa unida. Mover la
--     cuenta a una de sus mesas unidas la hace la principal y la saca de las unidas; las
--     otras unidas se quedan y la mesa de antes queda libre.
do $$
declare
  v_o restaurant_orders;
  v_b restaurant_orders;
begin
  begin
    set local role authenticated;
    perform pg_temp.como('00000000-0000-0000-0000-00000000f1f2');
    v_o := restaurante_abrir_pedido('00000000-0000-0000-0000-00000000f1b1', 'table', '00000000-0000-0000-0000-00000000f141',
                                    null, null, null);
    perform restaurante_unir_mesa(v_o.id, '00000000-0000-0000-0000-00000000f142');
    perform pg_temp.igual((select joined_place_ids from restaurant_orders where id = v_o.id),
                          array['00000000-0000-0000-0000-00000000f142']::uuid[], 'la Mesa 2 unida');
    perform pg_temp.debe_fallar($q$select restaurante_abrir_pedido('00000000-0000-0000-0000-00000000f1b1', 'table',
      '00000000-0000-0000-0000-00000000f142', null, null, null)$q$, '%ya tiene una cuenta abierta%');
    perform pg_temp.debe_fallar($q$select restaurante_abrir_pedido('00000000-0000-0000-0000-00000000f1b1', 'table',
      '00000000-0000-0000-0000-00000000f142', null, null, null)$q$, 'La mesa Mesa 2 ya tiene una cuenta abierta.');

    perform restaurante_soltar_mesa(v_o.id, '00000000-0000-0000-0000-00000000f142');
    perform pg_temp.igual((select joined_place_ids from restaurant_orders where id = v_o.id), '{}'::uuid[], 'la Mesa 2 suelta');
    v_b := restaurante_abrir_pedido('00000000-0000-0000-0000-00000000f1b1', 'table', '00000000-0000-0000-0000-00000000f142',
                                    null, null, null);
    perform pg_temp.igual(v_b.place_id, '00000000-0000-0000-0000-00000000f142'::uuid, 'la Mesa 2 libre otra vez');

    -- La Mesa 3 unida a la cuenta de la Mesa 1: la de la Mesa 2 no se mueve ahí.
    perform restaurante_unir_mesa(v_o.id, '00000000-0000-0000-0000-00000000f143');
    perform pg_temp.debe_fallar(format('select restaurante_mover_pedido(%L, %L)', v_b.id, '00000000-0000-0000-0000-00000000f143'),
                                'La mesa Mesa 3 ya tiene una cuenta abierta.');
    perform restaurante_cancelar_pedido(v_b.id, null);

    -- Mover la cuenta a la Mesa 2, unida a ella.
    perform restaurante_unir_mesa(v_o.id, '00000000-0000-0000-0000-00000000f142');
    perform restaurante_mover_pedido(v_o.id, '00000000-0000-0000-0000-00000000f142');
    perform pg_temp.igual((select place_id from restaurant_orders where id = v_o.id),
                          '00000000-0000-0000-0000-00000000f142'::uuid, 'la Mesa 2 es la principal');
    perform pg_temp.igual((select joined_place_ids from restaurant_orders where id = v_o.id),
                          array['00000000-0000-0000-0000-00000000f143']::uuid[], 'la Mesa 2 salió de las unidas y la Mesa 3 sigue');
    v_b := restaurante_abrir_pedido('00000000-0000-0000-0000-00000000f1b1', 'table', '00000000-0000-0000-0000-00000000f141',
                                    null, null, null);
    perform pg_temp.igual(v_b.place_id, '00000000-0000-0000-0000-00000000f141'::uuid, 'la Mesa 1 quedó libre');

    perform restaurante_cancelar_pedido(v_b.id, null);
    perform restaurante_cancelar_pedido(v_o.id, null);
    reset role;
    insert into rst_resultado values ('U1 unir mesa libre', null);
  exception when others then
    insert into rst_resultado values ('U1 unir mesa libre', sqlerrm);
  end;
end $$;

-- U2. Unir una mesa con cuenta: la cuenta B de la Mesa 3 (con su camarero, la Mesa 4
--     unida, un plato en cocina desde hace 7 minutos y una solicitud del QR aceptada) pasa
--     a la cuenta A de la Mesa 1 (sin camarero y con una parte preparada). El plato, su
--     ticket (con su estado y su hora de envío) y la solicitud quedan en A; B queda
--     cancelada «Unida al pedido #<A>», apuntando a A y sin mesas; A se queda con la
--     Mesa 3 y la Mesa 4, con el camarero de B y sin parte en cobro. La Mesa 4 no abre
--     otra cuenta.
do $$
declare
  v_a  restaurant_orders;
  v_b  restaurant_orders;
  v_ax restaurant_order_items;
  v_x  restaurant_order_items;
  v_t  restaurant_kitchen_tickets;
  v_r  uuid := gen_random_uuid();
begin
  begin
    set local role authenticated;
    perform pg_temp.como('00000000-0000-0000-0000-00000000f1f2');
    v_a := restaurante_abrir_pedido('00000000-0000-0000-0000-00000000f1b1', 'table', '00000000-0000-0000-0000-00000000f141',
                                    null, null, null);
    v_ax := pg_temp.plato(v_a.id, 1);
    perform restaurante_preparar_parte(v_a.id, pg_temp.parte(v_ax.id, 1));
    v_b := restaurante_abrir_pedido('00000000-0000-0000-0000-00000000f1b1', 'table', '00000000-0000-0000-0000-00000000f143',
                                    null, null, '00000000-0000-0000-0000-00000000f161');
    perform restaurante_unir_mesa(v_b.id, '00000000-0000-0000-0000-00000000f144');
    v_x := pg_temp.plato(v_b.id, 1);
    perform pg_temp.igual(restaurante_enviar_a_cocina(v_b.id), 1, 'el plato de B a cocina');
    reset role;

    -- Como dueño: el ticket salió hace 7 minutos y B tiene una solicitud del QR aceptada.
    perform set_config('request.jwt.claims', '', true);
    update restaurant_kitchen_tickets set sent_at = now() - interval '7 minutes' where order_id = v_b.id;
    perform pg_temp.igual((select count(*)::int from restaurant_kitchen_tickets where item_id = v_x.id), 1, 'un ticket');
    select * into v_t from restaurant_kitchen_tickets where item_id = v_x.id;
    insert into restaurant_qr_requests (id, company_id, branch_id, place_id, kind, lines, device, status, order_id) values
      (v_r, '00000000-0000-0000-0000-00000000f1a0', '00000000-0000-0000-0000-00000000f1b1', '00000000-0000-0000-0000-00000000f143',
       'order', '[]'::jsonb, 'dispositivo-u2-aaaa', 'accepted', v_b.id);

    set local role authenticated;
    perform pg_temp.como('00000000-0000-0000-0000-00000000f1f2');
    perform restaurante_unir_mesa(v_a.id, '00000000-0000-0000-0000-00000000f143');
    reset role;

    perform pg_temp.igual((select order_id from restaurant_order_items where id = v_x.id), v_a.id, 'el plato pasó a A');
    perform pg_temp.igual((select status from restaurant_order_items where id = v_x.id), 'in_kitchen', 'el plato sigue en cocina');
    perform pg_temp.igual((select order_id from restaurant_kitchen_tickets where id = v_t.id), v_a.id, 'el ticket pasó a A');
    perform pg_temp.igual((select status from restaurant_kitchen_tickets where id = v_t.id), v_t.status, 'el ticket conserva su estado');
    perform pg_temp.igual((select sent_at from restaurant_kitchen_tickets where id = v_t.id), v_t.sent_at, 'el ticket conserva su hora');
    perform pg_temp.igual((select order_id from restaurant_qr_requests where id = v_r), v_a.id, 'la solicitud pasó a A');
    perform pg_temp.igual((select count(*)::int from restaurant_order_items where order_id = v_b.id), 0, 'B sin platos');
    perform pg_temp.igual((select count(*)::int from restaurant_order_items where order_id = v_a.id), 2, 'A con los dos platos');

    select * into v_b from restaurant_orders where id = v_b.id;
    perform pg_temp.igual(v_b.status, 'cancelled', 'B cancelada');
    perform pg_temp.igual(v_b.cancel_reason, format('Unida al pedido #%s', v_a.number), 'motivo de B');
    perform pg_temp.igual(v_b.merged_into, v_a.id, 'B apunta a A');
    perform pg_temp.igual(v_b.cancelled_by, '00000000-0000-0000-0000-00000000f1f2'::uuid, 'quién unió');
    perform pg_temp.igual(v_b.cancelled_at is not null, true, 'cuándo');
    perform pg_temp.igual(v_b.joined_place_ids, '{}'::uuid[], 'B sin mesas unidas');

    select * into v_a from restaurant_orders where id = v_a.id;
    perform pg_temp.igual(v_a.status, 'open', 'A sigue abierta');
    perform pg_temp.igual(v_a.place_id, '00000000-0000-0000-0000-00000000f141'::uuid, 'A sigue en la Mesa 1');
    perform pg_temp.igual((select array_agg(x order by x) from unnest(v_a.joined_place_ids) x),
                          array['00000000-0000-0000-0000-00000000f143', '00000000-0000-0000-0000-00000000f144']::uuid[],
                          'A con la Mesa 3 y la Mesa 4');
    perform pg_temp.igual(v_a.staff_id, '00000000-0000-0000-0000-00000000f161'::uuid, 'el camarero de B');
    perform pg_temp.igual(v_a.charging_part, null::jsonb, 'sin parte en cobro');

    set local role authenticated;
    perform pg_temp.como('00000000-0000-0000-0000-00000000f1f2');
    perform pg_temp.debe_fallar($q$select restaurante_abrir_pedido('00000000-0000-0000-0000-00000000f1b1', 'table',
      '00000000-0000-0000-0000-00000000f144', null, null, null)$q$, 'La mesa Mesa 4 ya tiene una cuenta abierta.');

    -- A tiene un plato en cocina: la cancela el admin, con motivo.
    perform pg_temp.como('00000000-0000-0000-0000-00000000f1f1');
    perform restaurante_cancelar_pedido(v_a.id, 'Prueba');
    reset role;
    insert into rst_resultado values ('U2 unir con cuenta', null);
  exception when others then
    insert into rst_resultado values ('U2 unir con cuenta', sqlerrm);
  end;
end $$;

-- U3. Lo que no se puede: unir con una parte cobrada en esta cuenta o en la de la otra
--     mesa; unir la mesa principal o una ya unida; una mesa de otra sucursal; una cuenta
--     de mostrador sin mesa o una ya cerrada; soltar una mesa que no está unida (tampoco
--     la principal). Nada cambia.
do $$
declare
  v_p   restaurant_orders;
  v_q   restaurant_orders;
  v_k   restaurant_orders;
  v_x   restaurant_order_items;
  v_sql text := 'select restaurante_unir_mesa(%L, %L)';
  v_sol text := 'select restaurante_soltar_mesa(%L, %L)';
begin
  begin
    set local role authenticated;
    perform pg_temp.como('00000000-0000-0000-0000-00000000f1f2');
    -- P (Mesa 1) con una parte cobrada; Q (Mesa 2) sin nada cobrado.
    v_p := restaurante_abrir_pedido('00000000-0000-0000-0000-00000000f1b1', 'table', '00000000-0000-0000-0000-00000000f141',
                                    null, null, null);
    v_x := pg_temp.plato(v_p.id, 2);
    perform restaurante_preparar_parte(v_p.id, pg_temp.parte(v_x.id, 1));
    perform pg_temp.venta(v_p.id, pg_temp.lineas_parte(pg_temp.parte(v_x.id, 1)));
    v_q := restaurante_abrir_pedido('00000000-0000-0000-0000-00000000f1b1', 'table', '00000000-0000-0000-0000-00000000f142',
                                    null, null, null);
    perform pg_temp.plato(v_q.id, 1);

    perform pg_temp.debe_fallar(format(v_sql, v_p.id, '00000000-0000-0000-0000-00000000f143'),
                                'No se puede unir: una de las cuentas ya tiene partes cobradas.');
    perform pg_temp.debe_fallar(format(v_sql, v_q.id, '00000000-0000-0000-0000-00000000f141'), '%partes cobradas%');
    perform pg_temp.debe_fallar(format(v_sql, v_q.id, '00000000-0000-0000-0000-00000000f142'), 'Esa mesa ya está en esta cuenta.');
    perform restaurante_unir_mesa(v_q.id, '00000000-0000-0000-0000-00000000f144');
    perform pg_temp.debe_fallar(format(v_sql, v_q.id, '00000000-0000-0000-0000-00000000f144'), '%ya está en esta cuenta%');
    perform pg_temp.debe_fallar(format(v_sql, v_q.id, '00000000-0000-0000-0000-00000000f145'), 'Esa mesa no es de esta sucursal.');
    v_k := pg_temp.cuenta();
    perform pg_temp.debe_fallar(format(v_sql, v_k.id, '00000000-0000-0000-0000-00000000f143'), 'Pon primero esta cuenta en una mesa.');
    perform restaurante_cancelar_pedido(v_k.id, null);
    perform pg_temp.debe_fallar(format(v_sql, v_k.id, '00000000-0000-0000-0000-00000000f143'), 'Este pedido ya no está abierto.');
    perform pg_temp.debe_fallar(format(v_sol, v_q.id, '00000000-0000-0000-0000-00000000f143'), 'Esa mesa no está unida a esta cuenta.');
    perform pg_temp.debe_fallar(format(v_sol, v_q.id, '00000000-0000-0000-0000-00000000f142'), '%no está unida%');

    perform pg_temp.igual((select joined_place_ids from restaurant_orders where id = v_p.id), '{}'::uuid[], 'P sin mesas unidas');
    perform pg_temp.igual((select joined_place_ids from restaurant_orders where id = v_q.id),
                          array['00000000-0000-0000-0000-00000000f144']::uuid[], 'Q solo con la Mesa 4');
    perform pg_temp.igual((select status from restaurant_orders where id = v_p.id), 'open', 'P sigue abierta');
    perform pg_temp.igual((select status from restaurant_orders where id = v_q.id), 'open', 'Q sigue abierta');
    perform pg_temp.igual((select count(*)::int from restaurant_order_items where order_id = v_q.id), 1, 'Q con su plato');

    -- P se cobra entera (lo que falta) y Q se cancela.
    perform pg_temp.venta(v_p.id, pg_temp.lineas_parte(pg_temp.parte(v_x.id, 1)));
    perform pg_temp.igual((select status from restaurant_orders where id = v_p.id), 'paid', 'P cobrada');
    perform restaurante_cancelar_pedido(v_q.id, null);
    reset role;
    insert into rst_resultado values ('U3 lo que no se puede unir', null);
  exception when others then
    insert into rst_resultado values ('U3 lo que no se puede unir', sqlerrm);
  end;
end $$;

-- U4. Cobrar y reabrir: la cuenta de la Mesa 1 con la Mesa 3 unida se cobra entera y la
--     Mesa 3 queda libre (abre otra cuenta). Anulada la venta, la cuenta se reabre en la
--     Mesa 1 sin mesas unidas.
do $$
declare
  v_a restaurant_orders;
  v_c restaurant_orders;
  v_s sales;
begin
  begin
    set local role authenticated;
    perform pg_temp.como('00000000-0000-0000-0000-00000000f1f2');
    v_a := restaurante_abrir_pedido('00000000-0000-0000-0000-00000000f1b1', 'table', '00000000-0000-0000-0000-00000000f141',
                                    null, null, null);
    perform pg_temp.plato(v_a.id, 1);
    perform restaurante_unir_mesa(v_a.id, '00000000-0000-0000-0000-00000000f143');
    v_s := pg_temp.venta(v_a.id, pg_temp.lineas(v_a.id));
    perform pg_temp.igual((select status from restaurant_orders where id = v_a.id), 'paid', 'cobrada entera');
    v_c := restaurante_abrir_pedido('00000000-0000-0000-0000-00000000f1b1', 'table', '00000000-0000-0000-0000-00000000f143',
                                    null, null, null);
    perform pg_temp.igual(v_c.place_id, '00000000-0000-0000-0000-00000000f143'::uuid, 'la Mesa 3 quedó libre');

    perform pg_temp.como('00000000-0000-0000-0000-00000000f1f1');
    perform annul_sale(v_s.id, 'Prueba', 'cash');
    perform pg_temp.como('00000000-0000-0000-0000-00000000f1f2');
    perform restaurante_reabrir_pedido(v_a.id);
    perform pg_temp.igual((select status from restaurant_orders where id = v_a.id), 'open', 'reabierta');
    perform pg_temp.igual((select place_id from restaurant_orders where id = v_a.id),
                          '00000000-0000-0000-0000-00000000f141'::uuid, 'en la Mesa 1');
    perform pg_temp.igual((select joined_place_ids from restaurant_orders where id = v_a.id), '{}'::uuid[], 'sin mesas unidas');

    perform restaurante_cancelar_pedido(v_c.id, null);
    perform restaurante_cancelar_pedido(v_a.id, null);
    reset role;
    insert into rst_resultado values ('U4 cobrar y reabrir', null);
  exception when others then
    insert into rst_resultado values ('U4 cobrar y reabrir', sqlerrm);
  end;
end $$;

-- U5. El QR de una mesa unida (con el QR de …f1b1 encendido mientras dura el caso): un
--     pedido desde la Mesa 2, unida a la cuenta de la Mesa 1, se acepta en esa cuenta sin
--     abrir otra, y el cliente de la Mesa 2 ve el número de esa cuenta.
do $$
declare
  v_a      restaurant_orders;
  v_codigo text;
  v_dev    text := 'dispositivo-u5-aaaa';
  v_req    uuid;
  v_est    jsonb;
begin
  begin
    perform set_config('request.jwt.claims', '', true);
    update restaurant_settings set qr_enabled = true where branch_id = '00000000-0000-0000-0000-00000000f1b1';
    select qr_code into v_codigo from restaurant_places where id = '00000000-0000-0000-0000-00000000f142';

    set local role authenticated;
    perform pg_temp.como('00000000-0000-0000-0000-00000000f1f2');
    v_a := restaurante_abrir_pedido('00000000-0000-0000-0000-00000000f1b1', 'table', '00000000-0000-0000-0000-00000000f141',
                                    null, null, null);
    perform pg_temp.plato(v_a.id, 1);
    perform restaurante_unir_mesa(v_a.id, '00000000-0000-0000-0000-00000000f142');
    reset role;

    perform set_config('request.jwt.claims', '', true);
    set local role anon;
    v_req := restaurante_qr_enviar(v_codigo, v_dev, 'order',
      '[{"productId":"00000000-0000-0000-0000-00000000f101","cantidad":1,
         "opciones":["00000000-0000-0000-0000-00000000f183","00000000-0000-0000-0000-00000000f182"]}]'::jsonb, 'Lucía', null);
    reset role;

    set local role authenticated;
    perform pg_temp.como('00000000-0000-0000-0000-00000000f1f2');
    perform pg_temp.igual(restaurante_qr_aceptar(v_req), v_a.id, 'aceptada en la cuenta de la Mesa 1');
    reset role;
    perform pg_temp.igual((select count(*)::int from restaurant_order_items where order_id = v_a.id), 2, 'el plato del QR en la cuenta');
    perform pg_temp.igual((select order_id from restaurant_qr_requests where id = v_req), v_a.id, 'la solicitud apunta a la cuenta');
    perform pg_temp.igual((select count(*)::int from restaurant_orders
                            where place_id = '00000000-0000-0000-0000-00000000f142' and status = 'open'), 0, 'la Mesa 2 no abrió cuenta');

    perform set_config('request.jwt.claims', '', true);
    set local role anon;
    v_est := restaurante_qr_estado(v_codigo, v_dev);
    reset role;
    perform pg_temp.igual((v_est -> 'pedido' ->> 'numero')::int, v_a.number, 'el cliente de la Mesa 2 ve la cuenta de la Mesa 1');

    -- La cuenta tiene platos en cocina: la cancela el admin, con motivo. El QR se apaga.
    set local role authenticated;
    perform pg_temp.como('00000000-0000-0000-0000-00000000f1f1');
    perform restaurante_cancelar_pedido(v_a.id, 'Prueba');
    reset role;
    perform set_config('request.jwt.claims', '', true);
    update restaurant_settings set qr_enabled = false where branch_id = '00000000-0000-0000-0000-00000000f1b1';
    insert into rst_resultado values ('U5 QR de una mesa unida', null);
  exception when others then
    insert into rst_resultado values ('U5 QR de una mesa unida', sqlerrm);
  end;
end $$;

-- U6. Permisos: anon no ejecuta unir ni soltar; la cocina de otra sucursal no encuentra
--     el pedido y un rol sin Pedidos «editar» no lo cambia. Las dos son security definer,
--     las ejecuta authenticated y no anon; la interna _restaurante_cuenta_de_mesa no la
--     ejecuta authenticated.
do $$
declare
  v_o   restaurant_orders;
  v_fn  text;
  v_sql text := 'select restaurante_unir_mesa(%L, %L)';
  v_sol text := 'select restaurante_soltar_mesa(%L, %L)';
begin
  begin
    set local role authenticated;
    perform pg_temp.como('00000000-0000-0000-0000-00000000f1f2');
    v_o := restaurante_abrir_pedido('00000000-0000-0000-0000-00000000f1b1', 'table', '00000000-0000-0000-0000-00000000f141',
                                    null, null, null);
    perform restaurante_unir_mesa(v_o.id, '00000000-0000-0000-0000-00000000f143');
    reset role;

    set local role anon;
    perform pg_temp.debe_fallar(format(v_sql, v_o.id, '00000000-0000-0000-0000-00000000f142'), '%permission denied for function%');
    perform pg_temp.debe_fallar(format(v_sol, v_o.id, '00000000-0000-0000-0000-00000000f143'), '%permission denied for function%');
    reset role;
    set local role authenticated;
    perform pg_temp.como('00000000-0000-0000-0000-00000000f1f5');
    perform pg_temp.debe_fallar(format(v_sql, v_o.id, '00000000-0000-0000-0000-00000000f142'), '%no encontrado%');
    perform pg_temp.debe_fallar(format(v_sol, v_o.id, '00000000-0000-0000-0000-00000000f143'), '%no encontrado%');
    perform pg_temp.como('00000000-0000-0000-0000-00000000f1f6');
    perform pg_temp.debe_fallar(format(v_sql, v_o.id, '00000000-0000-0000-0000-00000000f142'), 'Tu rol no permite cambiar pedidos.');
    perform pg_temp.debe_fallar(format(v_sol, v_o.id, '00000000-0000-0000-0000-00000000f143'), 'Tu rol no permite cambiar pedidos.');
    perform pg_temp.como('00000000-0000-0000-0000-00000000f1f2');
    perform pg_temp.igual((select joined_place_ids from restaurant_orders where id = v_o.id),
                          array['00000000-0000-0000-0000-00000000f143']::uuid[], 'nada cambió');
    perform restaurante_cancelar_pedido(v_o.id, null);
    reset role;

    foreach v_fn in array array['public.restaurante_unir_mesa(uuid,uuid)', 'public.restaurante_soltar_mesa(uuid,uuid)'] loop
      perform pg_temp.igual((select proacl::text from pg_proc where oid = v_fn::regprocedure) like '%anon%', false,
                            v_fn || ': proacl sin anon');
      perform pg_temp.igual(has_function_privilege('authenticated', v_fn, 'execute'), true, v_fn || ': authenticated la ejecuta');
      perform pg_temp.igual((select prosecdef from pg_proc where oid = v_fn::regprocedure), true, v_fn || ': security definer');
      perform pg_temp.igual((select proconfig::text from pg_proc where oid = v_fn::regprocedure), '{search_path=public}',
                            v_fn || ': search_path');
    end loop;
    perform pg_temp.igual(has_function_privilege('authenticated', 'public._restaurante_cuenta_de_mesa(uuid)', 'execute'), false,
                          'authenticated y _restaurante_cuenta_de_mesa');
    insert into rst_resultado values ('U6 permisos de unir', null);
  exception when others then
    insert into rst_resultado values ('U6 permisos de unir', sqlerrm);
  end;
end $$;

-- =============================================================================
-- W*. Devolver un plato cobrado (entrega 4C, migraciones 20261210100000, 20261210110000
-- y 20261210120000).
-- =============================================================================

-- …f1b1 cobra al final, como la dejan los U*. Las cuentas son de mostrador, del cajero
-- con Juan, y las ventas como las de los C* (sin comprobante, en efectivo, sin caja ni
-- e-CF): el administrador devuelve con «Sin devolución» (none) y la nota queda sin número.
select set_config('request.jwt.claims', '', true);
update restaurant_settings set charge_mode = 'at_end' where branch_id = '00000000-0000-0000-0000-00000000f1b1';

-- Lo que se devuelve ([{sale_item_id, quantity}]): la línea de la venta que lleva el plato.
create function pg_temp.devolucion(p_sale uuid, p_item uuid, p_qty numeric) returns jsonb
language sql as $$
  select jsonb_build_array(jsonb_build_object('sale_item_id', si.id, 'quantity', p_qty))
    from sale_items si
   where si.sale_id = p_sale and si.restaurant_item_id = p_item
$$;

-- Lo pagado de un plato y lo que le falta a la cuenta (sus platos vigentes), como los
-- cuenta la base. Se llaman como dueño: _restaurante_pagado no tiene grant.
create function pg_temp.pagado(p_order uuid, p_item uuid) returns numeric
language sql as $$
  select p.pagado from _restaurante_pagado(p_order) p where p.item_id = p_item
$$;
create function pg_temp.falta(p_order uuid) returns numeric
language sql as $$
  select coalesce(sum(it.quantity - p.pagado), 0)
    from restaurant_order_items it
    join _restaurante_pagado(p_order) p on p.item_id = it.id
   where it.order_id = p_order and it.status <> 'void'
$$;

-- W1. Plato entero: un Plato ×1 enviado a cocina y cobrado. El administrador lo devuelve
--     con el motivo «Se acabó»: el plato queda anulado («Devolución: Se acabó», quién y
--     cuándo), sin tickets de cocina y sin fila aparte; la cuenta sigue cobrada y lo
--     pagado del plato queda en 0. La función interna no la ejecutan authenticated ni anon.
do $$
declare
  v_o restaurant_orders;
  v_x restaurant_order_items;
  v_s sales;
  v_r jsonb;
begin
  begin
    set local role authenticated;
    perform pg_temp.como('00000000-0000-0000-0000-00000000f1f2');
    v_o := pg_temp.cuenta();
    v_x := pg_temp.plato(v_o.id, 1);
    perform restaurante_enviar_a_cocina(v_o.id);
    v_s := pg_temp.venta(v_o.id, pg_temp.lineas(v_o.id));
    reset role;
    perform pg_temp.igual((select status from restaurant_orders where id = v_o.id), 'paid', 'cobrada');
    perform pg_temp.igual((select count(*)::int from restaurant_kitchen_tickets where item_id = v_x.id), 1, 'su ticket');

    set local role authenticated;
    perform pg_temp.como('00000000-0000-0000-0000-00000000f1f1');
    v_r := devolver_articulos(v_s.id, pg_temp.devolucion(v_s.id, v_x.id, 1), 'none', 'Se acabó');
    reset role;

    perform pg_temp.igual((v_r ->> 'total')::numeric, 300::numeric, 'total de la nota');
    perform pg_temp.igual(v_r ->> 'ncf', null::text, 'nota sin número');
    perform pg_temp.igual((select status from restaurant_order_items where id = v_x.id), 'void', 'plato anulado');
    perform pg_temp.igual((select cancel_reason from restaurant_order_items where id = v_x.id), 'Devolución: Se acabó', 'motivo');
    perform pg_temp.igual((select cancelled_by from restaurant_order_items where id = v_x.id),
                          '00000000-0000-0000-0000-00000000f1f1'::uuid, 'quién lo devolvió');
    perform pg_temp.igual((select cancelled_at is not null from restaurant_order_items where id = v_x.id), true, 'cuándo');
    perform pg_temp.igual((select quantity from restaurant_order_items where id = v_x.id), 1::numeric, 'la cantidad no cambia');
    perform pg_temp.igual((select count(*)::int from restaurant_order_items where order_id = v_o.id), 1, 'sin fila aparte');
    perform pg_temp.igual((select count(*)::int from restaurant_kitchen_tickets where item_id = v_x.id), 0, 'sin tickets de cocina');
    perform pg_temp.igual((select status from restaurant_orders where id = v_o.id), 'paid', 'la cuenta sigue cobrada');
    perform pg_temp.igual(pg_temp.pagado(v_o.id, v_x.id), 0::numeric, 'pagado del plato');
    perform pg_temp.igual(has_function_privilege('authenticated', 'public._restaurante_devolver_plato(uuid,numeric,text)', 'execute'),
                          false, 'authenticated y _restaurante_devolver_plato');
    perform pg_temp.igual(has_function_privilege('anon', 'public._restaurante_devolver_plato(uuid,numeric,text)', 'execute'),
                          false, 'anon y _restaurante_devolver_plato');
    insert into rst_resultado values ('W1 devolver el plato entero', null);
  exception when others then
    insert into rst_resultado values ('W1 devolver el plato entero', sqlerrm);
  end;
end $$;

-- W2. Parte de un plato: un Plato ×2 cobrado en una venta. Devolver 1 deja el plato en 1,
--     vigente, y una fila nueva anulada de 1 en el mismo pedido (copia del plato: producto,
--     nombre, precio, opciones, nota y fechas) con el motivo. Lo pagado del plato es 1, a la
--     cuenta no le falta nada y sigue cobrada.
do $$
declare
  v_o restaurant_orders;
  v_x restaurant_order_items;
  v_v restaurant_order_items;
  v_s sales;
begin
  begin
    set local role authenticated;
    perform pg_temp.como('00000000-0000-0000-0000-00000000f1f2');
    v_o := pg_temp.cuenta();
    v_x := pg_temp.plato(v_o.id, 2);
    v_s := pg_temp.venta(v_o.id, pg_temp.lineas(v_o.id));
    perform pg_temp.como('00000000-0000-0000-0000-00000000f1f1');
    perform devolver_articulos(v_s.id, pg_temp.devolucion(v_s.id, v_x.id, 1), 'none', 'Se quemó');
    reset role;

    select * into v_x from restaurant_order_items where id = v_x.id;
    perform pg_temp.igual(v_x.quantity, 1::numeric, 'el plato queda en 1');
    perform pg_temp.igual(v_x.status, 'pending', 'el plato sigue vigente');
    perform pg_temp.igual(v_x.cancel_reason, null::text, 'el plato sin motivo');
    perform pg_temp.igual((select count(*)::int from restaurant_order_items where order_id = v_o.id), 2, 'una fila nueva');
    select * into v_v from restaurant_order_items where order_id = v_o.id and id <> v_x.id;
    perform pg_temp.igual(v_v.status, 'void', 'la nueva, anulada');
    perform pg_temp.igual(v_v.quantity, 1::numeric, 'la nueva, de 1');
    perform pg_temp.igual(v_v.cancel_reason, 'Devolución: Se quemó', 'la nueva, con el motivo');
    perform pg_temp.igual(v_v.cancelled_by, '00000000-0000-0000-0000-00000000f1f1'::uuid, 'la nueva, quién');
    perform pg_temp.igual(v_v.cancelled_at is not null, true, 'la nueva, cuándo');
    perform pg_temp.igual(row(v_v.company_id, v_v.branch_id, v_v.product_id, v_v.name, v_v.unit_price, v_v.options, v_v.note,
                              v_v.created_at, v_v.sent_at, v_v.ready_at, v_v.delivered_at)::text,
                          row(v_x.company_id, v_x.branch_id, v_x.product_id, v_x.name, v_x.unit_price, v_x.options, v_x.note,
                              v_x.created_at, v_x.sent_at, v_x.ready_at, v_x.delivered_at)::text, 'la nueva copia el plato');
    perform pg_temp.igual(pg_temp.pagado(v_o.id, v_x.id), 1::numeric, 'pagado del plato');
    perform pg_temp.igual(pg_temp.falta(v_o.id), 0::numeric, 'no falta nada');
    perform pg_temp.igual((select status from restaurant_orders where id = v_o.id), 'paid', 'la cuenta sigue cobrada');
    insert into rst_resultado values ('W2 devolver parte de un plato', null);
  exception when others then
    insert into rst_resultado values ('W2 devolver parte de un plato', sqlerrm);
  end;
end $$;

-- W3. Plato en dos facturas: un Plato ×2 cobrado en dos partes (1 + 1, como S1). Devolver
--     1 de la primera factura deja el plato en 1 y su fila anulada de 1; lo devuelto queda
--     solo en la línea de esa factura, lo pagado del plato es 1 (el de la segunda) y no
--     falta nada. Devolver después lo de la segunda deja el plato anulado entero: pagado 0
--     y 2 anulados en total.
do $$
declare
  v_o restaurant_orders;
  v_x restaurant_order_items;
  v_a sales;
  v_b sales;
begin
  begin
    set local role authenticated;
    perform pg_temp.como('00000000-0000-0000-0000-00000000f1f2');
    v_o := pg_temp.cuenta();
    v_x := pg_temp.plato(v_o.id, 2);
    perform restaurante_preparar_parte(v_o.id, pg_temp.parte(v_x.id, 1));
    v_a := pg_temp.venta(v_o.id, pg_temp.lineas_parte(pg_temp.parte(v_x.id, 1)));
    v_b := pg_temp.venta(v_o.id, pg_temp.lineas_parte(pg_temp.parte(v_x.id, 1)));
    perform pg_temp.igual((select status from restaurant_orders where id = v_o.id), 'paid', 'cobrada en dos partes');
    perform pg_temp.como('00000000-0000-0000-0000-00000000f1f1');
    perform devolver_articulos(v_a.id, pg_temp.devolucion(v_a.id, v_x.id, 1), 'none', 'Prueba');
    reset role;

    perform pg_temp.igual((select quantity from restaurant_order_items where id = v_x.id), 1::numeric, 'el plato queda en 1');
    perform pg_temp.igual((select status from restaurant_order_items where id = v_x.id), 'pending', 'el plato sigue vigente');
    perform pg_temp.igual((select count(*)::int from restaurant_order_items where order_id = v_o.id and status = 'void'),
                          1, 'una fila anulada');
    perform pg_temp.igual((select sum(quantity) from restaurant_order_items where order_id = v_o.id and status = 'void'),
                          1::numeric, 'anulada de 1');
    perform pg_temp.igual((select returned_quantity from sale_items where sale_id = v_a.id), 1::numeric, 'devuelto en la primera');
    perform pg_temp.igual((select returned_quantity from sale_items where sale_id = v_b.id), 0::numeric, 'nada en la segunda');
    perform pg_temp.igual(pg_temp.pagado(v_o.id, v_x.id), 1::numeric, 'pagado del plato: el de la segunda');
    perform pg_temp.igual(pg_temp.falta(v_o.id), 0::numeric, 'no falta nada');
    perform pg_temp.igual((select status from restaurant_orders where id = v_o.id), 'paid', 'la cuenta sigue cobrada');

    set local role authenticated;
    perform pg_temp.como('00000000-0000-0000-0000-00000000f1f1');
    perform devolver_articulos(v_b.id, pg_temp.devolucion(v_b.id, v_x.id, 1), 'none', 'Prueba');
    reset role;
    perform pg_temp.igual((select status from restaurant_order_items where id = v_x.id), 'void', 'el plato, anulado entero');
    perform pg_temp.igual((select count(*)::int from restaurant_order_items where order_id = v_o.id and status = 'void'),
                          2, 'dos anulados');
    perform pg_temp.igual((select sum(quantity) from restaurant_order_items where order_id = v_o.id and status = 'void'),
                          2::numeric, 'anulados por 2');
    perform pg_temp.igual(pg_temp.pagado(v_o.id, v_x.id), 0::numeric, 'pagado del plato al final');
    insert into rst_resultado values ('W3 plato en dos facturas', null);
  exception when others then
    insert into rst_resultado values ('W3 plato en dos facturas', sqlerrm);
  end;
end $$;

-- W4. Reporte de cocina (25-jun, sin otros datos ese día; como los R*, como dueño de las
--     tablas): en la Barra R, una cuenta con un Plato del día (Moro, Res) ×2 a 350 y un
--     Jugo W ×1 a 100, cobrada en una venta de 800. El administrador devuelve 1 plato y el
--     jugo. Más vendidos da el plato con cantidad 1 y vendido 350 (el precio de 1); el jugo,
--     en 0, no sale. Las opciones cuentan 1 plato y la mesa vende lo neto (800 − 450) con
--     1 plato.
select pg_temp.como('00000000-0000-0000-0000-00000000f1f1');
insert into products (id, company_id, branch_id, category_id, name, price, cost, stock, tracks_stock) values
  ('00000000-0000-0000-0000-00000000f9f1', '00000000-0000-0000-0000-00000000f1a0', '00000000-0000-0000-0000-00000000f1b1',
   '00000000-0000-0000-0000-00000000f1c2', 'Jugo W', 100, 0, 0, false);
insert into restaurant_orders (id, company_id, branch_id, number, business_date, order_type, place_id, status, created_at, paid_at) values
  ('00000000-0000-0000-0000-00000000f901', '00000000-0000-0000-0000-00000000f1a0', '00000000-0000-0000-0000-00000000f1b1',
   1, '2026-06-25', 'table', '00000000-0000-0000-0000-00000000f8a1', 'paid', '2026-06-25 12:00-04', '2026-06-25 12:30-04');
insert into restaurant_order_items (id, company_id, order_id, branch_id, product_id, name, quantity, unit_price, options,
                                    status, created_at, sent_at, ready_at, delivered_at, cancelled_at) values
  ('00000000-0000-0000-0000-00000000f9b1', '00000000-0000-0000-0000-00000000f1a0', '00000000-0000-0000-0000-00000000f901',
   '00000000-0000-0000-0000-00000000f1b1', '00000000-0000-0000-0000-00000000f101', 'Plato del día (Moro, Res)', 2, 350,
   jsonb_build_array(pg_temp.opcion('00000000-0000-0000-0000-00000000f183', 'Arroz', 'Moro', 0),
                     pg_temp.opcion('00000000-0000-0000-0000-00000000f8f2', 'Carne', 'Res', 50)),
   'delivered', '2026-06-25 12:02-04', null, null, '2026-06-25 12:20-04', null),
  ('00000000-0000-0000-0000-00000000f9b2', '00000000-0000-0000-0000-00000000f1a0', '00000000-0000-0000-0000-00000000f901',
   '00000000-0000-0000-0000-00000000f1b1', '00000000-0000-0000-0000-00000000f9f1', 'Jugo W', 1, 100, '[]'::jsonb,
   'delivered', '2026-06-25 12:02-04', null, null, '2026-06-25 12:20-04', null);
insert into sales (id, company_id, branch_id, restaurant_order_id, subtotal, itbis_amount, propina_legal, total,
                   payment_method, payment_status, amount_paid, ncf_type, ncf_requested, created_at, cancelled_at) values
  ('00000000-0000-0000-0000-00000000f9d1', '00000000-0000-0000-0000-00000000f1a0', '00000000-0000-0000-0000-00000000f1b1',
   '00000000-0000-0000-0000-00000000f901', 800, 0, 0, 800, 'cash', 'paid', 800, 'consumer', false,
   '2026-06-25 12:30-04', null);
insert into sale_items (sale_id, company_id, product_id, product_name, quantity, price, custom_price, itbis, unit, restaurant_item_id)
select '00000000-0000-0000-0000-00000000f9d1', '00000000-0000-0000-0000-00000000f1a0', it.product_id, it.name, it.quantity,
       p.price, it.unit_price, false, 'und', it.id
  from restaurant_order_items it
  join products p on p.id = it.product_id
 where it.order_id = '00000000-0000-0000-0000-00000000f901';
select set_config('request.jwt.claims', '', true);

do $$
declare
  v jsonb;
begin
  begin
    set local role authenticated;
    perform pg_temp.como('00000000-0000-0000-0000-00000000f1f1');
    perform devolver_articulos('00000000-0000-0000-0000-00000000f9d1',
      pg_temp.devolucion('00000000-0000-0000-0000-00000000f9d1', '00000000-0000-0000-0000-00000000f9b1', 1)
      || pg_temp.devolucion('00000000-0000-0000-0000-00000000f9d1', '00000000-0000-0000-0000-00000000f9b2', 1),
      'none', 'Prueba');
    v := pg_temp.reporte(null, '2026-06-25');
    reset role;
    perform pg_temp.igual((select returned_subtotal from sales where id = '00000000-0000-0000-0000-00000000f9d1'),
                          450::numeric, 'lo devuelto de la venta');
    perform pg_temp.igual(v -> 'platos', '[
      {"productId": "00000000-0000-0000-0000-00000000f101", "nombre": "Plato del día", "sucursal": "Principal", "cantidad": 1, "vendido": 350}
    ]'::jsonb, 'más vendidos');
    perform pg_temp.igual(v -> 'opciones', '[
      {"grupo": "Carne", "nombre": "Res", "cantidad": 1, "extra": 50},
      {"grupo": "Arroz", "nombre": "Moro", "cantidad": 1, "extra": 0}
    ]'::jsonb, 'opciones');
    perform pg_temp.igual(v -> 'mesas', '[
      {"placeId": "00000000-0000-0000-0000-00000000f8a1", "nombre": "Barra R", "zona": null, "sucursal": "Principal",
       "cuentas": 1, "platos": 1, "vendido": 350, "minutosPromedio": 30}
    ]'::jsonb, 'por mesa');
    insert into rst_resultado values ('W4 cocina en neto', null);
  exception when others then
    insert into rst_resultado values ('W4 cocina en neto', sqlerrm);
  end;
end $$;

-- W5. Anular sigue igual: con una parte cobrada (un Plato de un Plato y otro Plato), el
--     plato cobrado no se anula, ni siquiera el administrador (que tiene restaurant-void):
--     el mensaje de siempre. Anular el otro (pendiente) cierra la cuenta.
do $$
declare
  v_o restaurant_orders;
  v_x restaurant_order_items;
  v_y restaurant_order_items;
begin
  begin
    set local role authenticated;
    perform pg_temp.como('00000000-0000-0000-0000-00000000f1f2');
    v_o := pg_temp.cuenta();
    v_x := pg_temp.plato(v_o.id, 1);
    v_y := pg_temp.plato(v_o.id, 1);
    perform restaurante_preparar_parte(v_o.id, pg_temp.parte(v_x.id, 1));
    perform pg_temp.venta(v_o.id, pg_temp.lineas_parte(pg_temp.parte(v_x.id, 1)));
    perform pg_temp.igual((select status from restaurant_orders where id = v_o.id), 'open', 'falta el otro plato');

    perform pg_temp.como('00000000-0000-0000-0000-00000000f1f1');
    perform pg_temp.debe_fallar(format('select restaurante_anular_plato(%L, %L)', v_x.id, 'Se acabó'),
                                '%Ya se cobró una parte de este plato%');
    perform pg_temp.igual((select status from restaurant_order_items where id = v_x.id), 'pending', 'el plato sigue');

    perform pg_temp.como('00000000-0000-0000-0000-00000000f1f2');
    perform restaurante_anular_plato(v_y.id, '');
    perform pg_temp.igual((select status from restaurant_orders where id = v_o.id), 'paid', 'se cerró sola');
    reset role;
    insert into rst_resultado values ('W5 anular sigue igual', null);
  exception when others then
    insert into rst_resultado values ('W5 anular sigue igual', sqlerrm);
  end;
end $$;

do $$
declare f text;
begin
  select string_agg(caso || ': ' || error, ' | ' order by caso) into f from rst_resultado where error is not null;
  if f is not null then raise exception 'FALLAN: %', f; end if;
  if (select count(*) from rst_resultado) <> 67 then
    raise exception 'corrieron % casos de 67', (select count(*) from rst_resultado);
  end if;
end $$;

select caso, 'ok' as resultado from rst_resultado order by caso;
