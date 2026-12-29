-- Pruebas de los candados de ventas y Restaurante (20261216090000; 20261231100000, el de
-- agregar líneas; y 20261231110000, el de crear la venta). NO es una migración:
-- se corre contra producción dentro de una transacción que se revierte, después del SQL
-- de la migración si todavía no está aplicada:
--
--   begin; <migración> <este archivo> do $$ begin raise exception 'SUITE_OK %', (select count(*) from can_resultado); end $$;
--
-- C1 los artículos de una venta no se cambian ni se borran por fuera de la app; C2 vender,
-- devolver y anular siguen igual; C3 empresa suspendida: ninguna de las 14 tablas del
-- Restaurante deja escribir; C4 ni abrir un pedido; C5 los crons y el super admin sí;
-- C6 al reactivarla todo vuelve; C7 a una venta no se le agregan líneas por fuera de la app
-- y C8 no se crea una venta por fuera de la app (corren después de C2, con la demo activa). Empresa demo (…00aa), sucursal Principal (…0b1).

set local lock_timeout = '5s';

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

create function pg_temp.igual(p_real anyelement, p_esperado anyelement, p_que text) returns void
language plpgsql as $$
begin
  if p_real is distinct from p_esperado then
    raise exception '%: dio %, esperaba %', p_que, p_real, p_esperado;
  end if;
end $$;

create function pg_temp.como(p_user uuid) returns void language sql as $$
  select set_config('request.jwt.claims',
                    case when p_user is null then '' else json_build_object('sub', p_user, 'role', 'authenticated')::text end, true)
$$;

create function pg_temp.tablas() returns text[] language sql as $$
  select array['restaurant_settings', 'restaurant_zones', 'restaurant_places', 'restaurant_stations',
    'restaurant_station_categories', 'restaurant_staff', 'restaurant_menu_items', 'restaurant_orders',
    'restaurant_order_items', 'restaurant_kitchen_tickets', 'restaurant_qr_requests',
    'product_option_groups', 'product_options', 'recipe_items']
$$;

create temp table can_resultado (caso text, error text);

-- El usuario de las pruebas: admin de la demo y no super admin (el candado no lo alcanza).
insert into profile_companies (profile_id, company_id, role)
select 'cc56c633-4b6c-4a8e-a7e8-6ee3a1934566', '00000000-0000-0000-0000-0000000000aa', 'admin'
 where not exists (select 1 from profile_companies where profile_id = 'cc56c633-4b6c-4a8e-a7e8-6ee3a1934566' and company_id = '00000000-0000-0000-0000-0000000000aa');
update profile_companies set role = 'admin'
 where profile_id = 'cc56c633-4b6c-4a8e-a7e8-6ee3a1934566' and company_id = '00000000-0000-0000-0000-0000000000aa';
update profiles set company_id = '00000000-0000-0000-0000-0000000000aa', is_super_admin = false
 where id = 'cc56c633-4b6c-4a8e-a7e8-6ee3a1934566';
select pg_temp.como('cc56c633-4b6c-4a8e-a7e8-6ee3a1934566');

insert into products (id, company_id, branch_id, name, price, cost, stock, unit, tracks_stock) values
  ('00000000-0000-0000-0000-00000000c501', '00000000-0000-0000-0000-0000000000aa', '00000000-0000-0000-0000-0000000000b1', 'Prueba candados', 50, 10, 10, 'und', true);

-- Dos unidades en efectivo, como el POS: con el rol de la API (la función es INVOKER).
create function pg_temp.vender() returns uuid language plpgsql as $$
declare v_id uuid;
begin
  set local role authenticated;
  select s.id into v_id from create_sale_with_items(
    '{"branch_id":"00000000-0000-0000-0000-0000000000b1","subtotal":100,"itbis_amount":0,"total":100,"itbis_included":false,"payment_method":"cash","payment_status":"paid","amount_paid":100,"ncf_requested":false}'::jsonb,
    '[{"product_id":"00000000-0000-0000-0000-00000000c501","product_name":"Prueba candados","quantity":2,"price":50,"itbis":false,"unit":"und"}]'::jsonb) s;
  reset role;
  -- Sin comprobante pendiente: así se puede devolver y anular en la misma transacción.
  delete from ecf_documentos where sale_id = v_id;
  perform set_config('sellalles.reemitiendo_ecf', 'on', true);
  update sales set ncf = null where id = v_id;
  perform set_config('sellalles.reemitiendo_ecf', '', true);
  return v_id;
end $$;

-- C1
do $$
declare s uuid; r text; p text;
begin
  begin
    s := pg_temp.vender();
    set local role authenticated;
    perform pg_temp.igual((select count(*)::int from sale_items where sale_id = s), 1, 'el usuario ve la línea');
    perform pg_temp.debe_fallar(format('update sale_items set product_name = ''Otra cosa'' where sale_id = %L', s), 'permission denied%');
    perform pg_temp.debe_fallar(format('delete from sale_items where sale_id = %L', s), 'permission denied%');
    reset role;
    foreach r in array array['anon', 'authenticated'] loop
      foreach p in array array['UPDATE', 'DELETE', 'TRUNCATE'] loop
        perform pg_temp.igual(has_table_privilege(r, 'public.sale_items', p), false, r || ' ' || p);
      end loop;
    end loop;
    perform pg_temp.igual(has_table_privilege('authenticated', 'public.sale_items', 'INSERT'), true, 'vender necesita INSERT');
    perform pg_temp.igual(has_table_privilege('service_role', 'public.sale_items', 'UPDATE'), true, 'service_role sigue igual');
    insert into can_resultado values ('C1 artículos', null);
  exception when others then
    insert into can_resultado values ('C1 artículos', sqlerrm);
  end;
end $$;

-- C2
do $$
declare s uuid; s2 uuid; v_antes numeric;
begin
  begin
    select stock into v_antes from products where id = '00000000-0000-0000-0000-00000000c501';
    s := pg_temp.vender();
    s2 := pg_temp.vender();
    perform pg_temp.igual((select stock from products where id = '00000000-0000-0000-0000-00000000c501'), v_antes - 4, 'al vender');
    set local role authenticated;
    perform devolver_articulos(s, (select jsonb_build_array(jsonb_build_object('sale_item_id', id, 'quantity', 1)) from sale_items where sale_id = s), 'none', 'Prueba candados');
    perform annul_sale(s2, 'Prueba candados', 'none');
    reset role;
    perform pg_temp.igual((select returned_quantity from sale_items where sale_id = s), 1::numeric, 'devuelto');
    perform pg_temp.igual((select cancelled_at is not null from sales where id = s2), true, 'anulada');
    perform pg_temp.igual((select stock from products where id = '00000000-0000-0000-0000-00000000c501'), v_antes - 1, 'al devolver 1 y anular 2');
    insert into can_resultado values ('C2 vender, devolver y anular', null);
  exception when others then
    insert into can_resultado values ('C2 vender, devolver y anular', sqlerrm);
  end;
end $$;

-- C7: a una venta hecha no se le agregan líneas por la API, ni siquiera justo después de
-- cobrarla (la marca «vendiendo» se apaga al terminar). El servidor (importar) sí puede.
do $$
declare s uuid; v_antes numeric; v_sql text;
begin
  begin
    s := pg_temp.vender();
    select stock into v_antes from products where id = '00000000-0000-0000-0000-00000000c501';
    v_sql := format('insert into sale_items (sale_id, company_id, product_id, product_name, quantity, price)
      values (%L, ''00000000-0000-0000-0000-0000000000aa'', ''00000000-0000-0000-0000-00000000c501'', ''De más'', 1, 50)', s);
    set local role authenticated;
    perform pg_temp.debe_fallar(v_sql, 'Las líneas de una venta solo se agregan al vender.');
    -- Tampoco una línea sin producto, que no pasa por el inventario.
    perform pg_temp.debe_fallar(format('insert into sale_items (sale_id, company_id, product_name, quantity, price)
      values (%L, ''00000000-0000-0000-0000-0000000000aa'', ''De más'', 1, 50)', s), 'Las líneas de una venta solo se agregan al vender.');
    reset role;
    perform pg_temp.igual((select count(*)::int from sale_items where sale_id = s), 1, 'líneas de la venta');
    perform pg_temp.igual((select stock from products where id = '00000000-0000-0000-0000-00000000c501'), v_antes, 'existencia');

    set local role service_role;
    execute v_sql;
    reset role;
    perform pg_temp.igual((select count(*)::int from sale_items where sale_id = s), 2, 'el servidor sí agrega');
    insert into can_resultado values ('C7 agregar líneas', null);
  exception when others then
    insert into can_resultado values ('C7 agregar líneas', sqlerrm);
  end;
end $$;

-- C8: una venta no se crea por la API, que quedaría sin artículos y con comprobante. El
-- servidor (importar) sí puede, y vender desde la app sigue igual.
do $$
declare
  v_sql constant text := $q$insert into sales (company_id, branch_id, subtotal, total, payment_method, payment_status, amount_paid, notes)
    values ('00000000-0000-0000-0000-0000000000aa', '00000000-0000-0000-0000-0000000000b1', 100, 100, 'cash', 'paid', 100, 'Prueba C8')$q$;
  s uuid;
begin
  begin
    s := pg_temp.vender();
    set local role authenticated;
    perform pg_temp.debe_fallar(v_sql, 'Una venta solo se crea al cobrar en la app.');
    reset role;
    perform pg_temp.igual((select count(*)::int from sales where notes = 'Prueba C8'), 0, 'ventas por fuera');

    set local role service_role;
    execute v_sql;
    reset role;
    perform pg_temp.igual((select count(*)::int from sales where notes = 'Prueba C8'), 1, 'el servidor sí crea');
    insert into can_resultado values ('C8 crear ventas', null);
  exception when others then
    insert into can_resultado values ('C8 crear ventas', sqlerrm);
  end;
end $$;

-- C3 a C6: la demo suspendida (solo dentro de esta transacción).
select pg_temp.como(null);
update companies set status = 'suspended' where id = '00000000-0000-0000-0000-0000000000aa';

-- C3: el candado salta antes de validar la fila, así que basta con company_id.
do $$
declare t text; v_mal text := '';
begin
  begin
    perform pg_temp.como('cc56c633-4b6c-4a8e-a7e8-6ee3a1934566');
    foreach t in array pg_temp.tablas() loop
      begin
        perform pg_temp.debe_fallar(format('insert into public.%I (company_id) values (''00000000-0000-0000-0000-0000000000aa'')', t), '%está suspendida%');
        if exists (select 1 from pg_trigger g where g.tgrelid = ('public.' || t)::regclass
                    and g.tgname = 'trg_bloquear_empresa_suspendida' and g.tgenabled = 'O'
                    and (g.tgtype & 31) = 31) then continue; end if;
        v_mal := v_mal || t || ' (no cubre crear, cambiar y borrar) ';
      exception when others then
        v_mal := v_mal || t || ' ';
      end;
    end loop;
    perform pg_temp.igual(v_mal, '', 'tablas sin candado');
    insert into can_resultado values ('C3 las 14 tablas', null);
  exception when others then
    insert into can_resultado values ('C3 las 14 tablas', sqlerrm);
  end;
end $$;

-- C4
do $$
begin
  begin
    perform pg_temp.como('cc56c633-4b6c-4a8e-a7e8-6ee3a1934566');
    set local role authenticated;
    perform pg_temp.debe_fallar($q$select restaurante_abrir_pedido('00000000-0000-0000-0000-0000000000b1', 'counter', null, null, null, null)$q$, '%está suspendida%');
    reset role;
    insert into can_resultado values ('C4 abrir pedido suspendida', null);
  exception when others then
    reset role;
    insert into can_resultado values ('C4 abrir pedido suspendida', sqlerrm);
  end;
end $$;

-- C5
do $$
declare v_super uuid;
begin
  begin
    perform pg_temp.como(null);
    insert into restaurant_zones (company_id, branch_id, name)
    values ('00000000-0000-0000-0000-0000000000aa', '00000000-0000-0000-0000-0000000000b1', 'Candado cron');
    select id into strict v_super from profiles where is_super_admin order by created_at limit 1;
    perform pg_temp.como(v_super);
    update restaurant_zones set name = 'Candado super' where name = 'Candado cron';
    delete from restaurant_zones where name = 'Candado super';
    perform pg_temp.igual((select count(*)::int from restaurant_zones where name like 'Candado %'), 0, 'zona de prueba borrada');
    insert into can_resultado values ('C5 cron y super admin', null);
  exception when others then
    insert into can_resultado values ('C5 cron y super admin', sqlerrm);
  end;
end $$;

-- C6
do $$
declare o uuid;
begin
  begin
    perform pg_temp.como(null);
    update companies set status = 'active' where id = '00000000-0000-0000-0000-0000000000aa';
    perform pg_temp.como('cc56c633-4b6c-4a8e-a7e8-6ee3a1934566');
    set local role authenticated;
    o := (restaurante_abrir_pedido('00000000-0000-0000-0000-0000000000b1', 'counter', null, null, null, null)).id;
    reset role;
    perform pg_temp.igual((select status from restaurant_orders where id = o), 'open', 'pedido abierto');
    update restaurant_orders set customer_name = 'Prueba' where id = o;
    perform pg_temp.igual((select customer_name from restaurant_orders where id = o), 'Prueba', 'pedido cambiado');
    delete from restaurant_orders where id = o;
    perform pg_temp.igual((select count(*)::int from restaurant_orders where id = o), 0, 'pedido borrado');
    insert into can_resultado values ('C6 reactivada', null);
  exception when others then
    reset role;
    insert into can_resultado values ('C6 reactivada', sqlerrm);
  end;
end $$;

do $$
declare f text;
begin
  select string_agg(caso || ': ' || error, ' | ' order by caso) into f from can_resultado where error is not null;
  if f is not null then raise exception 'FALLAN: %', f; end if;
  if (select count(*) from can_resultado) <> 8 then raise exception 'corrieron % casos de 8', (select count(*) from can_resultado); end if;
end $$;
