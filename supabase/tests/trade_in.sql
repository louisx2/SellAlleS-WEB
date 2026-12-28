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
-- B: la venta, el inicial y la caja.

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

insert into customers (id, company_id, name) values
  ('00000000-0000-0000-0000-00000000b701', '00000000-0000-0000-0000-0000000000aa', 'Prueba parte de pago');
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
    perform pg_temp.igual((select row(trade_in_total, amount_paid, total)::text from sales where id = s), '(8000,25000,25000)', 'montos');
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
    perform pg_temp.igual((select string_agg(method || amount, ',') from credit_payments where sale_id = s), 'trade_in8000', 'solo el artículo');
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
      'transfer 2000 down_payment, trade_in 8000 down_payment', 'inicial');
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
    update trade_ins set company_id = (select id from companies where id <> '00000000-0000-0000-0000-0000000000aa' limit 1) where sale_id = s;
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
    s := pg_temp.vende('{"trade_ins":[]}');
    perform pg_temp.igual((select trade_in_total from sales where id = s), 0::numeric, 'cero');
    update sales set created_at = now() - interval '1 minute' where id = s;
    perform pg_temp.igual((close_caja_session(pg_temp.sesion(), 0)->>'expected')::numeric, 25000::numeric, 'esperado');
    s := pg_temp.vende(pg_temp.a_plazo('credit', 10000));
    perform pg_temp.igual((select string_agg(method || amount, ',') from credit_payments where sale_id = s), 'transfer10000', 'un solo abono');
    insert into ti_resultado values ('B9 sin artículos', null);
  exception when others then insert into ti_resultado values ('B9 sin artículos', sqlerrm);
  end;
end $$;

-- FIN: el conteo cambia al agregar casos.
do $$
declare f text;
begin
  select string_agg(caso || ': ' || error, ' | ' order by caso) into f from ti_resultado where error is not null;
  if f is not null then raise exception 'FALLAN: %', f; end if;
  if (select count(*) from ti_resultado) <> 6 then raise exception 'corrieron % casos de 6', (select count(*) from ti_resultado); end if;
end $$;

select 'ok';
