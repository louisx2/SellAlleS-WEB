-- Pruebas de «Artículo como parte de pago». NO es una migración: se corre contra
-- producción dentro de una transacción que se revierte, después del SQL de las
-- migraciones trade_in que falten:
--
--   begin; <migraciones 20261230100000 … 130000> <este archivo> rollback;
--
-- Cada caso corre en su propio bloque y anota si pasó; al final, si alguno falló, se
-- detiene con la lista. Datos con UUID fijos (…b7XX) en la empresa demo, sucursal
-- Principal (…0b1). Las ventas de la demo encolan e-CF: por eso nunca se confirma.
--
-- B: la venta, el inicial y la caja. R: revisar y poner en venta. A: anular y devolver.

select set_config('request.jwt.claims', '{"sub":"92381752-13b2-4f43-8b09-612647754599","role":"authenticated"}', true);
update profiles set company_id = '00000000-0000-0000-0000-0000000000aa' where id = '92381752-13b2-4f43-8b09-612647754599';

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
  select set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', 'authenticated')::text, true)
$$;

create temp table ti_resultado (caso text, error text);

insert into company_modules (company_id, module_key, enabled) values
  ('00000000-0000-0000-0000-0000000000aa', 'trade-in', true),
  ('00000000-0000-0000-0000-0000000000aa', 'caja', true)
on conflict (company_id, module_key) do update set enabled = true;
update branches set caja_enabled = true where id = '00000000-0000-0000-0000-0000000000b1';
update caja_sessions set status = 'closed' where branch_id = '00000000-0000-0000-0000-0000000000b1' and status = 'open';

insert into customers (id, company_id, name, rnc) values
  ('00000000-0000-0000-0000-00000000b701', '00000000-0000-0000-0000-0000000000aa', 'Prueba parte de pago', '00100000017');
insert into products (id, company_id, branch_id, name, price, cost, stock) values
  ('00000000-0000-0000-0000-00000000b702', '00000000-0000-0000-0000-0000000000aa', '00000000-0000-0000-0000-0000000000b1', 'Prueba teléfono nuevo', 25000, 18000, 500);
insert into trade_in_types (id, company_id, name, identifier_label) values
  ('00000000-0000-0000-0000-00000000b703', '00000000-0000-0000-0000-0000000000aa', 'Teléfono', 'IMEI');
insert into trade_in_types (id, company_id, name)
  select '00000000-0000-0000-0000-00000000b704', id, 'Ajeno' from companies where id <> '00000000-0000-0000-0000-0000000000aa' limit 1;

-- Un usuario que no es administrador, con un rol propio en la sucursal.
insert into profile_companies (profile_id, company_id, role)
select 'cc56c633-4b6c-4a8e-a7e8-6ee3a1934566', '00000000-0000-0000-0000-0000000000aa', 'cashier'
 where not exists (select 1 from profile_companies where profile_id = 'cc56c633-4b6c-4a8e-a7e8-6ee3a1934566' and company_id = '00000000-0000-0000-0000-0000000000aa');
update profile_companies set role = 'cashier'
 where profile_id = 'cc56c633-4b6c-4a8e-a7e8-6ee3a1934566' and company_id = '00000000-0000-0000-0000-0000000000aa';
update profiles set company_id = '00000000-0000-0000-0000-0000000000aa', is_super_admin = false, role = 'cashier'
 where id = 'cc56c633-4b6c-4a8e-a7e8-6ee3a1934566';
insert into roles (id, company_id, name, permissions) values
  ('00000000-0000-0000-0000-00000000b705', '00000000-0000-0000-0000-0000000000aa', 'Prueba parte de pago', '{"pos":["view","create"]}');
delete from profile_branches where profile_id = 'cc56c633-4b6c-4a8e-a7e8-6ee3a1934566' and branch_id = '00000000-0000-0000-0000-0000000000b1';
insert into profile_branches (profile_id, branch_id, company_id, role_id) values
  ('cc56c633-4b6c-4a8e-a7e8-6ee3a1934566', '00000000-0000-0000-0000-0000000000b1', '00000000-0000-0000-0000-0000000000aa', '00000000-0000-0000-0000-00000000b705');

create function pg_temp.permisos(p jsonb) returns void language sql as $$
  update roles set permissions = '{"pos":["view","create"]}'::jsonb || jsonb_build_object('trade-in', p)
   where id = '00000000-0000-0000-0000-00000000b705'
$$;
create function pg_temp.caja(p_abierta boolean) returns void language plpgsql as $$
begin
  update caja_sessions set status = 'closed' where branch_id = '00000000-0000-0000-0000-0000000000b1' and status = 'open';
  if p_abierta then
    insert into caja_sessions (company_id, branch_id, opening_amount, opened_at)
    values ('00000000-0000-0000-0000-0000000000aa', '00000000-0000-0000-0000-0000000000b1', 0, now() - interval '5 minutes');
  end if;
end $$;
create function pg_temp.sesion() returns uuid language sql as $$
  select id from caja_sessions where branch_id = '00000000-0000-0000-0000-0000000000b1' and status = 'open'
$$;
create function pg_temp.usado(p_valor numeric default 8000, p_mas jsonb default '{}') returns jsonb language sql as $$
  select jsonb_build_array(jsonb_build_object('type_id', '00000000-0000-0000-0000-00000000b703', 'name', 'iPhone 11',
    'identifier', 'IMEI-B7', 'condition', 'Bueno', 'data', '{"color":"Negro"}'::jsonb, 'value', p_valor) || p_mas)
$$;
-- Un teléfono de 25,000 en efectivo; `p` pisa lo que haga falta. Sin comprobante pendiente.
create function pg_temp.vende(p jsonb default '{}', p_item jsonb default '{}') returns uuid language plpgsql as $$
declare v_id uuid;
begin
  select s.id into v_id from create_sale_with_items(
    '{"branch_id":"00000000-0000-0000-0000-0000000000b1","customer_id":"00000000-0000-0000-0000-00000000b701","subtotal":25000,"itbis_amount":0,"total":25000,"itbis_included":false,"payment_method":"cash","payment_status":"paid","amount_paid":25000,"ncf_requested":false}'::jsonb || p,
    jsonb_build_array('{"product_id":"00000000-0000-0000-0000-00000000b702","product_name":"Prueba teléfono nuevo","quantity":1,"price":25000,"itbis":false,"unit":"und"}'::jsonb || p_item)) s;
  update ecf_documentos set estado = 'rechazado' where sale_id = v_id;
  return v_id;
end $$;
create function pg_temp.con(p_usado jsonb, p jsonb default '{}') returns jsonb language sql as $$
  select jsonb_build_object('trade_ins', p_usado) || p
$$;
create function pg_temp.a_plazo(p_metodo text, p_inicial numeric, p_via text default 'transfer') returns jsonb language sql as $$
  select jsonb_build_object('payment_method', p_metodo, 'amount_paid', p_inicial, 'down_payment_method', p_via,
    'payment_status', case p_metodo when 'credit' then 'credit' else 'in_financing' end)
    || case p_metodo when 'credit' then '{}'::jsonb
       else '{"financing_details":{"interestRate":0,"installments":10,"frequency":"monthly","interestMode":"monthly_prorated"}}'::jsonb end
$$;

-- B1. Efectivo con la diferencia.
do $$
declare s uuid; n int;
begin
  begin
    perform pg_temp.caja(true);
    n := (select count(*) from products where company_id = '00000000-0000-0000-0000-0000000000aa');
    s := pg_temp.vende(pg_temp.con(pg_temp.usado()));
    perform pg_temp.igual((select row(trade_in_total, amount_paid, total)::text from sales where id = s), '(8000,25000.00,25000.00)', 'montos');
    perform pg_temp.igual((select row(status, value, type_name, name, identifier, condition, data->>'color', customer_id, branch_id)::text from trade_ins where sale_id = s),
      row('received', 8000.00, 'Teléfono', 'iPhone 11', 'IMEI-B7', 'Bueno', 'Negro', '00000000-0000-0000-0000-00000000b701', '00000000-0000-0000-0000-0000000000b1')::text, 'artículo');
    perform pg_temp.igual((select count(*)::int from products where company_id = '00000000-0000-0000-0000-0000000000aa'), n, 'sin producto nuevo');
    -- B2. El cierre cuenta 17,000.
    update sales set created_at = now() - interval '1 minute' where id = s;
    perform pg_temp.igual((close_caja_session(pg_temp.sesion(), 17000)->>'expected')::numeric, 17000::numeric, 'esperado en caja');
    insert into ti_resultado values ('B1-B2 efectivo y cierre', null);
  exception when others then insert into ti_resultado values ('B1-B2 efectivo y cierre', sqlerrm);
  end;
end $$;

-- B3. La caja solo hace falta si entra efectivo.
do $$
declare s uuid;
begin
  begin
    perform pg_temp.caja(false);
    s := pg_temp.vende(pg_temp.con(pg_temp.usado(25000)));
    perform pg_temp.igual((select trade_in_total from sales where id = s), 25000::numeric, 'cubierta entera');
    perform pg_temp.debe_fallar('select pg_temp.vende(pg_temp.con(pg_temp.usado()))', '%caja abierta%');
    perform pg_temp.debe_fallar('select pg_temp.vende()', '%caja abierta%');
    -- B5. Crédito solo con artículo.
    s := pg_temp.vende(pg_temp.con(pg_temp.usado(), pg_temp.a_plazo('credit', 8000, 'cash')));
    perform pg_temp.igual((select string_agg(method || amount, ',') from credit_payments where sale_id = s), 'trade_in8000.00', 'solo el artículo');
    perform pg_temp.debe_fallar($q$select pg_temp.vende(pg_temp.con(pg_temp.usado(), pg_temp.a_plazo('credit', 10000, 'cash')))$q$, '%caja abierta%');
    insert into ti_resultado values ('B3-B5 sin caja', null);
  exception when others then insert into ti_resultado values ('B3-B5 sin caja', sqlerrm);
  end;
end $$;

-- B4 y B6. A plazo: el inicial en dos filas y la deuda sobre lo que falta.
do $$
declare s uuid; d numeric;
begin
  begin
    d := (select credit_balance from customers where id = '00000000-0000-0000-0000-00000000b701');
    s := pg_temp.vende(pg_temp.con(pg_temp.usado(), pg_temp.a_plazo('credit', 10000)));
    perform pg_temp.igual((select string_agg(method || ' ' || amount || ' ' || kind, ', ' order by amount) from credit_payments where sale_id = s),
      'transfer 2000.00 down_payment, trade_in 8000.00 down_payment', 'inicial');
    perform pg_temp.igual((select credit_balance - d from customers where id = '00000000-0000-0000-0000-00000000b701'), 15000::numeric, 'deuda');
    s := pg_temp.vende(pg_temp.con(pg_temp.usado(), pg_temp.a_plazo('financing', 8000)));
    perform pg_temp.igual((select sum(amount) from financing_installments where sale_id = s), 17000::numeric, 'cuotas');
    perform pg_temp.igual((select financing_details->>'downPayment' from sales where id = s)::numeric, 8000::numeric, 'inicial del plan');
    insert into ti_resultado values ('B4-B6 a plazo', null);
  exception when others then insert into ti_resultado values ('B4-B6 a plazo', sqlerrm);
  end;
end $$;

-- B7. Lo que no entra.
do $$
begin
  begin
    perform pg_temp.caja(true);
    perform pg_temp.debe_fallar('select pg_temp.vende(pg_temp.con(pg_temp.usado(), ''{"customer_id":null}''))', '%Elige el cliente%');
    perform pg_temp.debe_fallar('select pg_temp.vende(pg_temp.con(pg_temp.usado(0)))', '%mayor que cero%');
    perform pg_temp.debe_fallar('select pg_temp.vende(pg_temp.con(pg_temp.usado(''NaN'')))', '%mayor que cero%');
    perform pg_temp.debe_fallar('select pg_temp.vende(pg_temp.con(pg_temp.usado(8000.005)))', '%dos decimales%');
    perform pg_temp.debe_fallar('select pg_temp.vende(pg_temp.con(pg_temp.usado(20000) || pg_temp.usado(5000.01)))', '%no puede pasar del total%');
    perform pg_temp.debe_fallar('select pg_temp.vende(pg_temp.con(pg_temp.usado(), ''{"amount_paid":7999}''))', '%no puede ser menor%');
    perform pg_temp.debe_fallar('select pg_temp.vende(pg_temp.con(pg_temp.usado(8000, ''{"name":" "}'')))', '%descripción%');
    perform pg_temp.debe_fallar('select pg_temp.vende(pg_temp.con(pg_temp.usado(8000, ''{"type_id":"00000000-0000-0000-0000-00000000b704"}'')))', '%tipo del artículo%');
    perform pg_temp.debe_fallar($q$select pg_temp.vende(pg_temp.con(pg_temp.usado(25000), pg_temp.a_plazo('credit', 25000)))$q$, '%de contado%');
    perform pg_temp.debe_fallar($q$select pg_temp.vende(pg_temp.con(pg_temp.usado(), pg_temp.a_plazo('financing', 25000)))$q$, '%de contado%');
    update company_modules set enabled = false where company_id = '00000000-0000-0000-0000-0000000000aa' and module_key = 'trade-in';
    perform pg_temp.debe_fallar('select pg_temp.vende(pg_temp.con(pg_temp.usado()))', '%desactivado para esta empresa%');
    update company_modules set enabled = true where company_id = '00000000-0000-0000-0000-0000000000aa' and module_key = 'trade-in';
    -- Sin permiso de recibir; con él, como el rol de la API.
    perform pg_temp.como('cc56c633-4b6c-4a8e-a7e8-6ee3a1934566');
    perform pg_temp.permisos('["view"]');
    perform pg_temp.debe_fallar('select pg_temp.vende(pg_temp.con(pg_temp.usado()))', '%Tu rol no permite%');
    perform pg_temp.permisos('["view","create"]');
    set local role authenticated;
    perform create_sale_with_items(
      '{"branch_id":"00000000-0000-0000-0000-0000000000b1","customer_id":"00000000-0000-0000-0000-00000000b701","subtotal":25000,"itbis_amount":0,"total":25000,"payment_method":"cash","payment_status":"paid","amount_paid":25000,"trade_ins":[{"name":"Con el rol de la API","value":8000}]}',
      '[{"product_id":"00000000-0000-0000-0000-00000000b702","product_name":"x","quantity":1,"price":25000,"itbis":false,"unit":"und"}]');
    perform pg_temp.igual((select type_name from trade_ins where name = 'Con el rol de la API'), 'General', 'la ve quien la recibió');
    reset role;
    perform pg_temp.como('92381752-13b2-4f43-8b09-612647754599');
    insert into ti_resultado values ('B7 rechazos y permiso', null);
  exception when others then
    insert into ti_resultado values ('B7 rechazos y permiso', sqlerrm);
  end;
end $$;
select pg_temp.como('92381752-13b2-4f43-8b09-612647754599');

-- B8. Nada se escribe por fuera, y quien no tiene permiso no lo ve.
do $$
declare s uuid;
begin
  begin
    s := pg_temp.vende(pg_temp.con(pg_temp.usado()));
    perform pg_temp.debe_fallar(format('update sales set trade_in_total = 1 where id = %L', s), '%no se cambia%');
    perform pg_temp.debe_fallar('insert into sales (company_id, branch_id, total, amount_paid, payment_method, payment_status, trade_in_total) values (''00000000-0000-0000-0000-0000000000aa'', ''00000000-0000-0000-0000-0000000000b1'', 10, 10, ''cash'', ''paid'', 5)', '%al cobrar la venta%');
    perform pg_temp.debe_fallar(format('select trade_in_registrar(%L, pg_temp.usado())', s), '%al cobrar la venta%');
    perform pg_temp.debe_fallar(format('insert into credit_payments (company_id, sale_id, customer_id, amount, method, kind) values (''00000000-0000-0000-0000-0000000000aa'', %L, ''00000000-0000-0000-0000-00000000b701'', 1, ''trade_in'', ''sale'')', s), '%credit_payments_method_check%');
    perform pg_temp.igual(has_table_privilege('authenticated', 'trade_ins', 'insert,update,delete'), false, 'trade_ins sin escritura');
    perform pg_temp.igual(has_table_privilege('anon', 'trade_ins', 'select') or has_table_privilege('anon', 'trade_in_types', 'select') or has_table_privilege('anon', 'trade_in_photos', 'select'), false, 'anon no lee');
    perform pg_temp.igual((select bool_or(has_function_privilege('anon', oid, 'execute')) from pg_proc where pronamespace = 'public'::regnamespace and proname like '%trade_in%'), false, 'anon no ejecuta');
    perform pg_temp.como('cc56c633-4b6c-4a8e-a7e8-6ee3a1934566');
    perform pg_temp.permisos('[]');
    set local role authenticated;
    perform pg_temp.igual((select count(*)::int from trade_ins where sale_id = s), 0, 'sin permiso no la ve');
    perform pg_temp.igual((select count(*)::int from trade_in_types where id = '00000000-0000-0000-0000-00000000b704'), 0, 'tipos ajenos');
    perform pg_temp.debe_fallar('insert into trade_in_types (name) values (''x'')', '%row-level security%');
    reset role;
    perform pg_temp.permisos('["view","create"]');
    -- Como súper admin: la otra empresa puede estar suspendida.
    perform pg_temp.como('92381752-13b2-4f43-8b09-612647754599');
    update trade_ins set company_id = (select id from companies where id <> '00000000-0000-0000-0000-0000000000aa' limit 1) where sale_id = s;
    perform pg_temp.como('cc56c633-4b6c-4a8e-a7e8-6ee3a1934566');
    set local role authenticated;
    perform pg_temp.igual((select count(*)::int from trade_ins where sale_id = s), 0, 'de otra empresa no la ve');
    reset role;
    insert into ti_resultado values ('B8 candados', null);
  exception when others then insert into ti_resultado values ('B8 candados', sqlerrm);
  end;
end $$;
select pg_temp.como('92381752-13b2-4f43-8b09-612647754599');

-- B9. Sin artículos, como siempre.
do $$
declare s uuid;
begin
  begin
    perform pg_temp.caja(true);
    -- Las ventas de otros casos no entran en este cierre.
    update sales set created_at = now() - interval '1 hour' where customer_id = '00000000-0000-0000-0000-00000000b701';
    s := pg_temp.vende('{"trade_ins":[]}');
    perform pg_temp.igual((select trade_in_total from sales where id = s), 0::numeric, 'cero');
    update sales set created_at = now() - interval '1 minute' where id = s;
    perform pg_temp.igual((close_caja_session(pg_temp.sesion(), 0)->>'expected')::numeric, 25000::numeric, 'esperado');
    s := pg_temp.vende(pg_temp.a_plazo('credit', 10000));
    perform pg_temp.igual((select string_agg(method || amount, ',') from credit_payments where sale_id = s), 'transfer10000.00', 'un solo abono');
    insert into ti_resultado values ('B9 sin artículos', null);
  exception when others then insert into ti_resultado values ('B9 sin artículos', sqlerrm);
  end;
end $$;

-- Lo de abajo: el artículo recibido de una venta, y anularla.
create function pg_temp.ti(p_sale uuid) returns uuid language sql as $$ select id from trade_ins where sale_id = p_sale order by position limit 1 $$;
create function pg_temp.en_venta(p_sale uuid, p_codigo text default null, p_precio numeric default 11000) returns uuid language sql as $$
  select (trade_in_poner_en_venta(pg_temp.ti(p_sale), jsonb_build_object('name', 'iPhone 11 usado', 'code', p_codigo, 'price', p_precio))->>'product_id')::uuid
$$;
create function pg_temp.revende(p_producto uuid) returns uuid language sql as $$
  select pg_temp.vende('{"subtotal":11000,"total":11000,"amount_paid":11000}', jsonb_build_object('product_id', p_producto, 'price', 11000))
$$;
create function pg_temp.salidas() returns numeric language sql as $$
  select coalesce(sum(amount), 0) from caja_movements where session_id = pg_temp.sesion() and type = 'out'
$$;

-- R1-R4, R7. Revisar.
do $$
declare s uuid; s2 uuid; t uuid; p uuid;
begin
  begin
    perform pg_temp.caja(true);
    s := pg_temp.vende(pg_temp.con(pg_temp.usado())); t := pg_temp.ti(s);
    perform trade_in_editar(t, '{"name":" iPhone 11 negro ","identifier":"356","value":1,"data":{"gb":64}}');
    perform pg_temp.igual((select row(name, identifier, value, type_name, data->>'gb')::text from trade_ins where id = t),
      row('iPhone 11 negro', '356', 8000.00, 'General', '64')::text, 'editado sin tocar el valor');
    perform pg_temp.debe_fallar(format('select trade_in_poner_en_venta(%L, ''{"name":"x","price":""}'')', t), '%precio%');
    p := pg_temp.en_venta(s, 'IMEI-B7X');
    perform pg_temp.igual((select row(branch_id, stock, cost, price, code, is_active, tracks_stock)::text from products where id = p),
      row('00000000-0000-0000-0000-0000000000b1'::uuid, 1.000, 8000.00, 11000.00, 'IMEI-B7X', true, true)::text, 'producto');
    perform pg_temp.igual((select status from trade_ins where id = t), 'for_sale', 'estado');
    perform pg_temp.igual(trade_in_disponible(t), true, 'disponible');
    perform pg_temp.debe_fallar(format('select pg_temp.en_venta(%L)', s), '%ya no está por revisar%');
    perform pg_temp.debe_fallar(format('select trade_in_editar(%L, ''{"name":"x"}'')', t), '%ya no está por revisar%');
    -- Código repetido, activo y archivado.
    s2 := pg_temp.vende(pg_temp.con(pg_temp.usado()));
    perform pg_temp.debe_fallar(format('select pg_temp.en_venta(%L, ''imei-b7x'')', s2), 'Ya existe un artículo con el código%');
    perform pg_temp.revende(p);
    perform pg_temp.igual(trade_in_disponible(t), false, 'vendido');
    update products set is_active = false where id = p;
    perform pg_temp.debe_fallar(format('select pg_temp.en_venta(%L, ''IMEI-B7X'')', s2), '%artículo archivado%');
    perform pg_temp.igual((select status from trade_ins where sale_id = s2), 'received', 'sigue por revisar');
    perform pg_temp.debe_fallar(format('select trade_in_descartar(%L, '' '')', pg_temp.ti(s2)), '%motivo%');
    perform trade_in_descartar(pg_temp.ti(s2), 'No enciende');
    perform pg_temp.igual((select status || discard_reason from trade_ins where sale_id = s2), 'discardedNo enciende', 'descartado');
    insert into ti_resultado values ('R1-R4 y R7 revisar', null);
  exception when others then insert into ti_resultado values ('R1-R4 y R7 revisar', sqlerrm);
  end;
end $$;

-- R5. Vehículo, con Motopréstamos encendido y apagado. Sin retener ISR: el costo con ISR está en
-- comprobante_compra.sql (I6).
insert into purchase_tax_rules (company_id, retiene_isr) values ('00000000-0000-0000-0000-0000000000aa', false);
insert into trade_in_types (id, company_id, name, identifier_label, is_vehicle) values
  ('00000000-0000-0000-0000-00000000b706', '00000000-0000-0000-0000-0000000000aa', 'Motor', 'Chasis', true);
insert into products (id, company_id, branch_id, name, price, stock, is_vehicle) values
  ('00000000-0000-0000-0000-00000000b707', '00000000-0000-0000-0000-0000000000aa', '00000000-0000-0000-0000-0000000000b1', 'Prueba motor usado', 60000, 0, true);
create function pg_temp.motor() returns jsonb language sql as $$
  select pg_temp.usado(8000, '{"type_id":"00000000-0000-0000-0000-00000000b706","name":"Motor usado"}')
$$;
create function pg_temp.motor_en_venta(p_sale uuid, p_chasis text) returns uuid language sql as $$
  select (trade_in_poner_en_venta(pg_temp.ti(p_sale), jsonb_build_object('product_id', '00000000-0000-0000-0000-00000000b707',
    'chassis', p_chasis, 'price', 12000, 'brand', 'Honda', 'year', '2020', 'registration_received', true))->>'vehicle_id')::uuid
$$;
do $$
declare s uuid; s2 uuid; s3 uuid; v uuid; v2 uuid;
begin
  begin
    perform pg_temp.caja(true);
    insert into company_modules (company_id, module_key, enabled) values ('00000000-0000-0000-0000-0000000000aa', 'motoprestamos', true)
      on conflict (company_id, module_key) do update set enabled = true;
    s := pg_temp.vende(pg_temp.con(pg_temp.motor()));
    perform pg_temp.debe_fallar(format('select pg_temp.motor_en_venta(%L, '' '')', s), '%chasis%');
    v := pg_temp.motor_en_venta(s, 'CH-B7-1');
    perform pg_temp.igual((select row(condition, status, cost, price, origin, brand, year)::text from vehicles where id = v),
      row('usado', 'disponible', 8000.00, 12000.00, 'inventario', 'Honda', 2020)::text, 'unidad');
    perform pg_temp.igual((select notes like '%Matrícula recibida: sí%' from vehicles where id = v), true, 'matrícula');
    perform pg_temp.igual((select stock from products where id = '00000000-0000-0000-0000-00000000b707'), 1::numeric, 'existencia');
    perform pg_temp.igual(trade_in_disponible(pg_temp.ti(s)), true, 'disponible');
    s2 := pg_temp.vende(pg_temp.con(pg_temp.motor()));
    perform pg_temp.debe_fallar(format('select pg_temp.motor_en_venta(%L, ''ch-b7-1'')', s2), '%otro vehículo con ese chasis%');
    -- A2 con vehículo: de baja, y la existencia vuelve a 0.
    perform annul_sale(s, 'prueba', 'cash');
    perform pg_temp.igual((select status from vehicles where id = v), 'baja', 'baja');
    perform pg_temp.igual((select stock from products where id = '00000000-0000-0000-0000-00000000b707'), 0::numeric, 'sin existencia');
    -- La que vendió la tienda y vuelve: con la venta debiéndose no entra; saldada, la ficha vieja queda de baja.
    v := pg_temp.motor_en_venta(s2, 'CH-B7-2');
    perform set_config('motos.sistema', 'si', true);
    update vehicles set status = 'vendido', customer_id = '00000000-0000-0000-0000-00000000b701',
           sale_id = pg_temp.vende('{"payment_method":"credit","amount_paid":0,"payment_status":"credit"}') where id = v;
    perform set_config('motos.sistema', '', true);
    s3 := pg_temp.vende(pg_temp.con(pg_temp.motor()));
    perform pg_temp.debe_fallar(format('select pg_temp.motor_en_venta(%L, ''ch-b7 -2'')', s3), '%todavía se debe%');
    update sales set payment_status = 'paid', amount_paid = total where id = (select sale_id from vehicles where id = v);
    -- Saldada a mano: la deuda del cliente se recalcula aquí, como haría un abono; si no, A4 parte de un balance falso.
    perform recompute_customer_balance('00000000-0000-0000-0000-00000000b701');
    v2 := pg_temp.motor_en_venta(s3, 'ch-b7 -2');
    perform pg_temp.igual((select status || (sale_id is not null) from vehicles where id = v), 'bajatrue', 'ficha vieja');
    perform pg_temp.igual((select note from vehicle_events where vehicle_id = v and kind = 'baja'), 'Volvió como parte de pago de otra venta.', 'historial');
    perform pg_temp.igual((select status from vehicles where id = v2), 'disponible', 'ficha nueva');
    perform pg_temp.igual((select stock from products where id = '00000000-0000-0000-0000-00000000b707'), 1::numeric, 'existencia de la que vuelve');
    s2 := pg_temp.vende(pg_temp.con(pg_temp.motor()));
    update company_modules set enabled = false where company_id = '00000000-0000-0000-0000-0000000000aa' and module_key = 'motoprestamos';
    v := pg_temp.en_venta(s2); -- fuera del where: ahí se llamaría una vez por producto
    perform pg_temp.igual((select is_vehicle from products where id = v), false, 'apagado: artículo normal');
    insert into ti_resultado values ('R5 vehículo', null);
  exception when others then insert into ti_resultado values ('R5 vehículo', sqlerrm);
  end;
end $$;

-- R6. Sin permiso de editar.
do $$
declare t uuid;
begin
  begin
    perform pg_temp.caja(true);
    t := pg_temp.ti(pg_temp.vende(pg_temp.con(pg_temp.usado())));
    perform pg_temp.permisos('["view","create"]');
    perform pg_temp.como('cc56c633-4b6c-4a8e-a7e8-6ee3a1934566');
    perform pg_temp.debe_fallar(format('select trade_in_editar(%L, ''{"name":"x"}'')', t), '%Tu rol no permite%');
    perform pg_temp.debe_fallar(format('select trade_in_descartar(%L, ''x'')', t), '%Tu rol no permite%');
    perform pg_temp.debe_fallar(format('select trade_in_poner_en_venta(%L, ''{"name":"x","price":1}'')', t), '%Tu rol no permite%');
    perform pg_temp.permisos('["view","edit"]');
    set local role authenticated;
    perform trade_in_descartar(t, 'con permiso');
    perform pg_temp.debe_fallar(format('select _trade_in_para_revisar(%L)', t), '%permission denied%');
    perform pg_temp.debe_fallar('select _trade_in_devolver(''{}'')', '%permission denied%');
    reset role;
    insert into ti_resultado values ('R6 permiso', null);
  exception when others then insert into ti_resultado values ('R6 permiso', sqlerrm);
  end;
end $$;
select pg_temp.como('92381752-13b2-4f43-8b09-612647754599');

-- A1-A3. De contado: vuelve el artículo, o su valor.
do $$
declare s uuid; p uuid; r jsonb; antes numeric;
begin
  begin
    perform pg_temp.caja(true);
    s := pg_temp.vende(pg_temp.con(pg_temp.usado()));
    perform pg_temp.igual((select vuelve_articulo from trade_in_vista_anulacion(s)), true, 'vista');
    r := annul_sale(s, 'prueba');
    perform pg_temp.igual(pg_temp.salidas(), 17000::numeric, 'A1 salida');
    perform pg_temp.igual((select status from trade_ins where sale_id = s), 'returned', 'A1 estado');
    perform pg_temp.igual((select row(total, trade_in_returned)::text from credit_notes where sale_id = s), '(25000.00,8000.00)', 'A1 nota');
    perform pg_temp.igual((r->>'money_returned')::numeric, 17000::numeric, 'A1 respuesta');
    -- A2 en venta y disponible: sale del inventario.
    s := pg_temp.vende(pg_temp.con(pg_temp.usado())); p := pg_temp.en_venta(s); antes := pg_temp.salidas();
    perform annul_sale(s, 'prueba');
    perform pg_temp.igual(pg_temp.salidas() - antes, 17000::numeric, 'A2 salida');
    perform pg_temp.igual((select row(stock, is_active)::text from products where id = p), '(0.000,f)', 'A2 archivado');
    -- A3 vendido: su valor en dinero.
    s := pg_temp.vende(pg_temp.con(pg_temp.usado())); p := pg_temp.en_venta(s);
    perform pg_temp.revende(p); antes := pg_temp.salidas();
    perform pg_temp.igual((select vuelve_articulo from trade_in_vista_anulacion(s)), false, 'A3 vista');
    perform annul_sale(s, 'prueba');
    perform pg_temp.igual(pg_temp.salidas() - antes, 25000::numeric, 'A3 salida');
    perform pg_temp.igual((select trade_in_returned from credit_notes where sale_id = s), 0::numeric, 'A3 nota');
    perform pg_temp.igual((select stock from products where id = p), 0::numeric, 'A3 sin negativos');
    -- Descartado, y puesto en otra sucursal.
    s := pg_temp.vende(pg_temp.con(pg_temp.usado())); perform trade_in_descartar(pg_temp.ti(s), 'x'); antes := pg_temp.salidas();
    perform annul_sale(s, 'prueba');
    perform pg_temp.igual(pg_temp.salidas() - antes, 25000::numeric, 'A3 descartado');
    perform pg_temp.igual((select status from trade_ins where sale_id = s), 'discarded', 'A3 sigue descartado');
    s := pg_temp.vende(pg_temp.con(pg_temp.usado())); p := pg_temp.en_venta(s); antes := pg_temp.salidas();
    update products set stock = 0, is_active = false where id = p; -- como lo deja transfer_products
    perform annul_sale(s, 'prueba');
    perform pg_temp.igual(pg_temp.salidas() - antes, 25000::numeric, 'A3 transferido');
    insert into ti_resultado values ('A1-A3 contado', null);
  exception when others then insert into ti_resultado values ('A1-A3 contado', sqlerrm);
  end;
end $$;

-- A4-A8.
do $$
declare s uuid; s2 uuid; p uuid; d numeric; antes numeric;
begin
  begin
    perform pg_temp.caja(true);
    d := (select credit_balance from customers where id = '00000000-0000-0000-0000-00000000b701');
    s := pg_temp.vende(pg_temp.con(pg_temp.usado(), pg_temp.a_plazo('credit', 10000)));
    perform pg_temp.debe_fallar(format('select annul_sale(%L, null, ''cash'')', s), '%transferencia%');
    perform pg_temp.igual((annul_sale(s, 'prueba')->>'money_returned')::numeric, 2000::numeric, 'A4 dinero');
    perform pg_temp.igual((select count(*)::int from credit_payments where sale_id = s and voided_at is null), 0, 'A4 abonos');
    perform pg_temp.igual((select amount_paid from sales where id = s), 0::numeric, 'A4 pagado');
    perform pg_temp.igual((select credit_balance from customers where id = '00000000-0000-0000-0000-00000000b701'), d, 'A4 deuda');
    perform pg_temp.igual(pg_temp.salidas(), 0::numeric, 'A4 caja');
    perform pg_temp.igual((select status from trade_ins where sale_id = s), 'returned', 'A4 artículo');
    -- Inicial solo con artículo que ya no está: su valor sale de la caja.
    s := pg_temp.vende(pg_temp.con(pg_temp.usado(), pg_temp.a_plazo('credit', 8000)));
    perform trade_in_descartar(pg_temp.ti(s), 'x');
    perform annul_sale(s, 'prueba', 'cash');
    perform pg_temp.igual(pg_temp.salidas(), 8000::numeric, 'A4 valor en efectivo');
    -- A6 sin devolución.
    s := pg_temp.vende(pg_temp.con(pg_temp.usado())); antes := pg_temp.salidas();
    perform annul_sale(s, 'prueba', 'none');
    perform pg_temp.igual(pg_temp.salidas() - antes, 0::numeric, 'A6 salida');
    perform pg_temp.igual((select t.status || n.trade_in_returned from trade_ins t join credit_notes n using (sale_id) where t.sale_id = s), 'received0', 'A6 se queda');
    -- A7 devolver una parte.
    s := pg_temp.vende(pg_temp.con(pg_temp.usado()));
    perform pg_temp.debe_fallar(format('select devolver_articulos(%L, ''[]'', ''cash'', ''x'')', s), '%anula la venta completa%');
    -- A8 anular la reventa: la unidad vuelve a estar disponible.
    p := pg_temp.en_venta(s); s2 := pg_temp.revende(p);
    perform annul_sale(s2, 'prueba');
    perform pg_temp.igual(trade_in_disponible(pg_temp.ti(s)), true, 'A8');
    -- A5 cubierta entera: sin caja abierta. Y una venta normal sigue saliendo por el total.
    s := pg_temp.vende(); antes := pg_temp.salidas(); perform annul_sale(s, 'prueba');
    perform pg_temp.igual(pg_temp.salidas() - antes, 25000::numeric, 'sin artículo');
    s := pg_temp.vende(pg_temp.con(pg_temp.usado(25000)));
    perform pg_temp.caja(false);
    perform annul_sale(s, 'prueba');
    perform pg_temp.igual((select status from trade_ins where sale_id = s), 'returned', 'A5');
    insert into ti_resultado values ('A4-A8 crédito y demás', null);
  exception when others then insert into ti_resultado values ('A4-A8 crédito y demás', sqlerrm);
  end;
end $$;

-- FIN: el conteo cambia al agregar casos.
do $$
declare f text;
begin
  select string_agg(caso || ': ' || error, ' | ' order by caso) into f from ti_resultado where error is not null;
  if f is not null then raise exception 'FALLAN: %', f; end if;
  if (select count(*) from ti_resultado) <> 11 then raise exception 'corrieron % casos de 11', (select count(*) from ti_resultado); end if;
end $$;

select 'ok';
