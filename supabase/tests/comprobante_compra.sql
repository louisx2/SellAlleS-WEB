-- Pruebas del «Comprobante de Compras» (E41). NO es una migración: se corre contra
-- producción dentro de una transacción que se revierte, después del SQL de las
-- migraciones que falten:
--
--   begin; <migraciones 20270101100000 … 120000> <este archivo> rollback;
--
-- Cada caso corre en su propio bloque y anota si pasó; al final, si alguno falló, se
-- detiene con la lista. Datos con UUID fijos (…c4XX) en la empresa demo, sucursal
-- Principal (…0b1). Las cédulas son inventadas (solo cumplen el dígito verificador).
--
-- D: tablas, regla del ITBIS y permisos. V: recibir, emitir y resolver los pendientes.

-- Un comprobante de otra empresa, para probar que no se ve. Va antes de entrar como usuario.
insert into purchase_receipts (id, company_id, branch_id, kind, sale_id, document, customer_name, rule, lines, base, itbis, itbis_retenido, total, status, operated_on)
select '00000000-0000-0000-0000-00000000c4ff', company_id, branch_id, 'compra', id, '00100000017', 'Ajeno', 'sin_itbis',
       '[]', 1, 0, 0, 1, 'no_corresponde', current_date
  from sales where company_id <> '00000000-0000-0000-0000-0000000000aa' and branch_id is not null limit 1;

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
create function pg_temp.admin() returns void language sql as $$ select pg_temp.como('92381752-13b2-4f43-8b09-612647754599') $$;
create function pg_temp.cajero() returns void language sql as $$ select pg_temp.como('cc56c633-4b6c-4a8e-a7e8-6ee3a1934566') $$;

create temp table cc_resultado (caso text, error text);

insert into company_modules (company_id, module_key, enabled) values
  ('00000000-0000-0000-0000-0000000000aa', 'trade-in', true)
on conflict (company_id, module_key) do update set enabled = true;

insert into customers (id, company_id, name, rnc) values
  ('00000000-0000-0000-0000-00000000c401', '00000000-0000-0000-0000-0000000000aa', 'Persona Inventada', '001-0000001-7');
insert into products (id, company_id, branch_id, name, price, cost, stock) values
  ('00000000-0000-0000-0000-00000000c402', '00000000-0000-0000-0000-0000000000aa', '00000000-0000-0000-0000-0000000000b1', 'Prueba artículo nuevo', 25000, 18000, 500);

-- Un usuario que no es administrador, con un rol propio en la sucursal.
insert into profile_companies (profile_id, company_id, role)
select 'cc56c633-4b6c-4a8e-a7e8-6ee3a1934566', '00000000-0000-0000-0000-0000000000aa', 'cashier'
 where not exists (select 1 from profile_companies where profile_id = 'cc56c633-4b6c-4a8e-a7e8-6ee3a1934566' and company_id = '00000000-0000-0000-0000-0000000000aa');
update profile_companies set role = 'cashier'
 where profile_id = 'cc56c633-4b6c-4a8e-a7e8-6ee3a1934566' and company_id = '00000000-0000-0000-0000-0000000000aa';
update profiles set company_id = '00000000-0000-0000-0000-0000000000aa', is_super_admin = false, role = 'cashier'
 where id = 'cc56c633-4b6c-4a8e-a7e8-6ee3a1934566';
insert into roles (id, company_id, name, permissions) values
  ('00000000-0000-0000-0000-00000000c405', '00000000-0000-0000-0000-0000000000aa', 'Prueba comprobante de compras', '{"pos":["view","create"],"trade-in":["view","create"]}');
delete from profile_branches where profile_id = 'cc56c633-4b6c-4a8e-a7e8-6ee3a1934566' and branch_id = '00000000-0000-0000-0000-0000000000b1';
insert into profile_branches (profile_id, branch_id, company_id, role_id) values
  ('cc56c633-4b6c-4a8e-a7e8-6ee3a1934566', '00000000-0000-0000-0000-0000000000b1', '00000000-0000-0000-0000-0000000000aa', '00000000-0000-0000-0000-00000000c405');

-- D1. Las cuentas: las mismas de scripts/tests/comprobante-compra.test.mjs.
do $$
declare c record; r text; a numeric;
begin
  begin
    select * into c from compra_calcular(8000, 'empresa', false);
    perform pg_temp.igual((c.base, c.itbis, c.reconocido) = (8000, 1440, 8000), true, 'empresa');
    select * into c from compra_calcular(8000, 'descuento', false);
    perform pg_temp.igual((c.base, c.itbis, c.reconocido) = (6779.66, 1220.34, 6779.66), true, 'descuento');
    select * into c from compra_calcular(8000, 'sin_itbis', false);
    perform pg_temp.igual((c.base, c.itbis, c.reconocido) = (8000, 0, 8000), true, 'sin ITBIS');
    foreach r in array array['empresa', 'descuento', 'sin_itbis'] loop
      select * into c from compra_calcular(500, r, true);
      perform pg_temp.igual((c.base, c.itbis, c.reconocido) = (500, 0, 500), true, 'exento con ' || r);
    end loop;
    foreach a in array array[0.01, 0.99, 33.33, 100.01, 7999.99] loop
      select * into c from compra_calcular(a, 'descuento', false);
      perform pg_temp.igual(c.base + c.itbis, a, 'base + ITBIS');
    end loop;
    perform pg_temp.debe_fallar('select * from compra_calcular(100, ''otra'', false)', '%regla%');
    insert into cc_resultado values ('D1 cuentas', null);
  exception when others then insert into cc_resultado values ('D1 cuentas', sqlerrm);
  end;
end $$;

-- D2. Cédula o RNC con su verificador; un pasaporte no sirve.
do $$
declare d text;
begin
  begin
    foreach d in array array['00100000017', '001-0000001-7', '40200000012', '130-00000-1'] loop
      perform pg_temp.igual(documento_valido(d), true, d);
    end loop;
    foreach d in array array['00100000018', 'AB123456', 'P00100000017', '', '130000002', '001000000177', null] loop
      perform pg_temp.igual(documento_valido(d), false, coalesce(d, 'null'));
    end loop;
    insert into cc_resultado values ('D2 documento', null);
  exception when others then insert into cc_resultado values ('D2 documento', sqlerrm);
  end;
end $$;

-- D3. La regla del ITBIS: de fábrica la asume la empresa, y solo la cambia un administrador.
do $$
declare v_demo uuid := '00000000-0000-0000-0000-0000000000aa';
begin
  begin
    perform pg_temp.igual(compra_regla(v_demo), 'empresa', 'de fábrica');
    perform pg_temp.cajero();
    perform pg_temp.debe_fallar('select compra_guardar_regla(''descuento'', false)', 'Solo un administrador%');
    perform pg_temp.admin();
    perform pg_temp.debe_fallar('select compra_guardar_regla(''otra'', false)', '%no es válida%');
    perform pg_temp.debe_fallar('select compra_guardar_regla(''sin_itbis'', false)', 'Confirma que lo consultaste%');
    perform pg_temp.debe_fallar('select compra_guardar_regla(''sin_itbis'', null)', 'Confirma que lo consultaste%');
    perform compra_guardar_regla('descuento', false);
    perform compra_guardar_regla('descuento', false); -- repetir la misma no ensucia el historial
    perform compra_guardar_regla('sin_itbis', true);
    perform pg_temp.igual(compra_regla(v_demo), 'sin_itbis', 'manda la última');
    perform pg_temp.igual((select string_agg(rule, ',' order by created_at) from purchase_tax_rules where company_id = v_demo), 'descuento,sin_itbis', 'historial');
    perform pg_temp.igual((select count(*)::int from purchase_tax_rules where company_id = v_demo and created_by_name is null), 0, 'quién');
    delete from purchase_tax_rules where company_id = v_demo;
    insert into cc_resultado values ('D3 regla', null);
  exception when others then
    perform pg_temp.admin();
    insert into cc_resultado values ('D3 regla', sqlerrm);
  end;
end $$;

-- D4. Desde la app no se escribe, y no se ve lo de otra empresa. `anon`, nada.
do $$
declare v_ajenos int; v_reglas int; v_error text; t text; f record;
begin
  begin
    insert into purchase_tax_rules (company_id, rule)
      select company_id, 'descuento' from purchase_receipts where id = '00000000-0000-0000-0000-00000000c4ff';
    perform pg_temp.igual((select count(*)::int from purchase_receipts where id = '00000000-0000-0000-0000-00000000c4ff'), 1, 'hay uno ajeno');
    perform pg_temp.cajero();
    set local role authenticated;
    select count(*) into v_ajenos from purchase_receipts where id = '00000000-0000-0000-0000-00000000c4ff';
    select count(*) into v_reglas from purchase_tax_rules;
    begin
      update purchase_receipts set status = 'cancelado';
      v_error := 'dejó editar';
    exception when insufficient_privilege then null;
    end;
    begin
      insert into purchase_tax_rules (company_id, rule) values ('00000000-0000-0000-0000-0000000000aa', 'descuento');
      v_error := concat_ws(', ', v_error, 'dejó escribir la regla');
    exception when insufficient_privilege then null;
    end;
    reset role;
    perform pg_temp.admin();
    perform pg_temp.igual(v_ajenos, 0, 'comprobantes de otra empresa');
    perform pg_temp.igual(v_reglas, 0, 'reglas de otra empresa');
    perform pg_temp.igual(v_error, null::text, 'escribir desde la app');
    foreach t in array array['purchase_receipts', 'purchase_tax_rules'] loop
      perform pg_temp.igual(has_table_privilege('anon', 'public.' || t, 'select, insert, update, delete'), false, 'anon en ' || t);
      perform pg_temp.igual(has_table_privilege('authenticated', 'public.' || t, 'insert, update, delete'), false, 'app en ' || t);
      perform pg_temp.igual((select relrowsecurity from pg_class where oid = ('public.' || t)::regclass), true, 'RLS en ' || t);
    end loop;
    -- Ninguna función nueva para `anon`; las internas, tampoco para la app.
    for f in select oid::regprocedure::text as firma, proname, oid from pg_proc
              where pronamespace = 'public'::regnamespace and (proname like 'compra\_%' or proname like '\_compra\_%' or proname = 'documento_valido') loop
      perform pg_temp.igual(has_function_privilege('anon', f.oid, 'execute'), false, 'anon en ' || f.firma);
      if f.proname like '\_compra\_%' then
        perform pg_temp.igual(has_function_privilege('authenticated', f.oid, 'execute'), false, 'app en ' || f.firma);
      end if;
    end loop;
    insert into cc_resultado values ('D4 permisos', null);
  exception when others then
    reset role;
    perform pg_temp.admin();
    insert into cc_resultado values ('D4 permisos', sqlerrm);
  end;
end $$;

-- D5. La secuencia E41 y la cola: el tipo, el prefijo, el vencimiento y un solo origen.
do $$
begin
  begin
    delete from ncf_sequences where company_id = '00000000-0000-0000-0000-0000000000aa' and tipo = 'compras';
    perform pg_temp.debe_fallar($q$insert into ncf_sequences (company_id, tipo, prefix, range_from, range_to, current_val, electronica)
      values ('00000000-0000-0000-0000-0000000000aa', 'compras', 'E41', 1, 100, 1, true)$q$, '%vencimiento_e_check%');
    perform pg_temp.debe_fallar($q$insert into ncf_sequences (company_id, tipo, prefix, range_from, range_to, current_val, electronica, expires_at)
      values ('00000000-0000-0000-0000-0000000000aa', 'compras', 'E32', 1, 100, 1, true, '2099-12-31')$q$, '%prefijo_e_check%');
    insert into ncf_sequences (company_id, tipo, prefix, range_from, range_to, current_val, electronica, expires_at)
      values ('00000000-0000-0000-0000-0000000000aa', 'compras', 'E41', 1, 100, 1, true, '2099-12-31');
    perform pg_temp.debe_fallar($q$insert into ecf_documentos (company_id, tipo_ecf, encf, ambiente)
      values ('00000000-0000-0000-0000-0000000000aa', 41, 'E419999999999', 'TesteCF')$q$, '%origen_check%');
    perform pg_temp.igual((select itbis_exempt from trade_in_types limit 1), false, 'un tipo no nace exento');
    insert into cc_resultado values ('D5 secuencia y cola', null);
  exception when others then insert into cc_resultado values ('D5 secuencia y cola', sqlerrm);
  end;
end $$;

-- Ayudantes de las ventas. La demo tiene el e-CF encendido en el ambiente de pruebas.
create function pg_temp.dgii(p text) returns void language plpgsql as $$
begin
  delete from dgii_contribuyentes where rnc = '00100000017';
  if p <> 'nada' then
    insert into dgii_contribuyentes (rnc, encontrado, consultado_at)
    values ('00100000017', p in ('si', 'si vencido'),
            now() - case p when 'no vencido' then interval '26 hours' when 'si vencido' then interval '31 days' else interval '0' end);
  end if;
end $$;
-- Un rango nuevo cada vez: 1,000 números después del anterior.
create temp sequence cc_rango start 5001 increment 1000;
create function pg_temp.secuencia(p_cuantos int) returns void language plpgsql as $$
declare n bigint := nextval('cc_rango');
begin
  delete from ncf_sequences where company_id = '00000000-0000-0000-0000-0000000000aa' and tipo = 'compras';
  if p_cuantos > 0 then
    insert into ncf_sequences (company_id, tipo, prefix, range_from, range_to, current_val, electronica, expires_at)
    values ('00000000-0000-0000-0000-0000000000aa', 'compras', 'E41', n, n + p_cuantos - 1, n, true, '2099-12-31');
  end if;
end $$;
create function pg_temp.gastados() returns int language sql as $$
  select (current_val - range_from)::int from ncf_sequences where company_id = '00000000-0000-0000-0000-0000000000aa' and tipo = 'compras'
$$;
create function pg_temp.numero(p_n int) returns text language sql as $$
  select 'E41' || lpad((range_from + p_n - 1)::text, 10, '0') from ncf_sequences where company_id = '00000000-0000-0000-0000-0000000000aa' and tipo = 'compras'
$$;
create function pg_temp.regla(p text) returns void language plpgsql as $$
begin
  delete from purchase_tax_rules where company_id = '00000000-0000-0000-0000-0000000000aa';
  insert into purchase_tax_rules (company_id, rule) values ('00000000-0000-0000-0000-0000000000aa', p);
end $$;
create function pg_temp.cedula(p text) returns void language sql as $$
  update customers set rnc = p where id = '00000000-0000-0000-0000-00000000c401'
$$;
-- Todo como de fábrica: no registrado en la DGII, con números y la regla «empresa».
create function pg_temp.empezar() returns void language plpgsql as $$
begin
  perform pg_temp.admin();
  perform pg_temp.cedula('001-0000001-7');
  perform pg_temp.dgii('no');
  perform pg_temp.secuencia(100);
  perform pg_temp.regla('empresa');
end $$;
create function pg_temp.usado(p_valor numeric, p_acordado numeric default null, p_mas jsonb default '{}') returns jsonb language sql as $$
  select jsonb_strip_nulls(jsonb_build_object('name', 'iPhone 11', 'identifier', 'IMEI-C4', 'value', p_valor, 'agreed_value', p_acordado)) || p_mas
$$;
-- Una venta de 25,000 por transferencia, con uno o más artículos recibidos.
create function pg_temp.vende(variadic p_items jsonb[]) returns uuid language plpgsql as $$
declare v_id uuid;
begin
  select s.id into v_id from create_sale_with_items(
    '{"branch_id":"00000000-0000-0000-0000-0000000000b1","customer_id":"00000000-0000-0000-0000-00000000c401","subtotal":25000,"itbis_amount":0,"total":25000,"itbis_included":false,"payment_method":"transfer","payment_status":"paid","amount_paid":25000,"ncf_requested":false,"ncf_type":"consumer"}'::jsonb
      || jsonb_build_object('trade_ins', to_jsonb(p_items)),
    '[{"product_id":"00000000-0000-0000-0000-00000000c402","product_name":"Prueba artículo nuevo","quantity":1,"price":25000,"itbis":false,"unit":"und"}]'::jsonb) s;
  update ecf_documentos set estado = 'rechazado' where sale_id = v_id;
  return v_id;
end $$;
create function pg_temp.cc(p_sale uuid) returns purchase_receipts language sql as $$
  select * from purchase_receipts where sale_id = p_sale and kind = 'compra'
$$;
-- «estado/motivo/regla base+itbis=total»
create function pg_temp.dice(c purchase_receipts) returns text language sql as $$
  select concat_ws('/', c.status, c.motivo, c.rule) || format(' %s+%s=%s', c.base, c.itbis, c.total)
$$;
create function pg_temp.ventas() returns int language sql as $$
  select count(*)::int from sales where customer_id = '00000000-0000-0000-0000-00000000c401'
$$;

-- V1. Sin cédula no se recibe, emita o no comprobantes la empresa.
do $$
declare n int; s uuid; d text;
begin
  begin
    perform pg_temp.empezar(); n := pg_temp.ventas();
    foreach d in array array[null, '', 'AB123456', '00100000018'] loop
      perform pg_temp.cedula(d);
      perform pg_temp.debe_fallar('select pg_temp.vende(pg_temp.usado(8000))', 'Falta la cédula de quien entrega el artículo%');
    end loop;
    update companies set is_formalized = false where id = '00000000-0000-0000-0000-0000000000aa';
    perform pg_temp.debe_fallar('select pg_temp.vende(pg_temp.usado(8000))', 'Falta la cédula de quien entrega el artículo%');
    perform pg_temp.igual(pg_temp.ventas(), n, 'no queda venta');
    perform pg_temp.cedula('001-0000001-7');
    s := pg_temp.vende(pg_temp.usado(8000));
    perform pg_temp.igual((select count(*)::int from purchase_receipts where sale_id = s), 0, 'no formalizada, sin comprobante');
    perform pg_temp.igual((select row(customer_document, customer_name, value, agreed_value)::text from trade_ins where sale_id = s),
      '(00100000017,"Persona Inventada",8000.00,8000.00)', 'la constancia');
    update companies set is_formalized = true where id = '00000000-0000-0000-0000-0000000000aa';
    insert into cc_resultado values ('V1 cédula', null);
  exception when others then
    insert into cc_resultado values ('V1 cédula', sqlerrm);
  end;
end $$;

-- V2. La empresa asume el ITBIS: el comprobante sale con la venta.
do $$
declare s uuid; c purchase_receipts;
begin
  begin
    perform pg_temp.empezar();
    s := pg_temp.vende(pg_temp.usado(8000));
    c := pg_temp.cc(s);
    perform pg_temp.igual(pg_temp.dice(c), 'emitido/empresa 8000.00+1440.00=9440.00', 'comprobante');
    perform pg_temp.igual(row(c.ncf, c.itbis_retenido, c.document, c.customer_name, c.issued_on, c.operated_on)::text,
      row(pg_temp.numero(1), 1440.00, '00100000017', 'Persona Inventada', company_today(c.company_id), company_today(c.company_id))::text, 'datos');
    perform pg_temp.igual(c.lines - 0, '[]'::jsonb, 'una línea');
    perform pg_temp.igual((c.lines->0) - 'trade_in_id', '{"nombre":"iPhone 11 - IMEI-C4","acordado":8000.00,"base":8000.00,"itbis":1440.00}'::jsonb, 'línea');
    perform pg_temp.igual((select row(tipo_ecf, encf, estado, branch_id, ambiente)::text from ecf_documentos where purchase_receipt_id = c.id),
      row(41, pg_temp.numero(1), 'por_enviar', c.branch_id, 'TesteCF')::text, 'a la cola');
    perform pg_temp.igual((select row(trade_in_total, amount_paid)::text from sales where id = s), '(8000,25000.00)', 'la venta');
    perform pg_temp.igual((select row(purchase_receipt_id, value, agreed_value)::text from trade_ins where sale_id = s), row(c.id, 8000.00, 8000.00)::text, 'artículo');
    insert into cc_resultado values ('V2 empresa', null);
  exception when others then insert into cc_resultado values ('V2 empresa', sqlerrm);
  end;
end $$;

-- V3. Se descuenta de lo acordado; si la regla cambió con el cobro abierto, no se guarda nada.
do $$
declare s uuid; n int;
begin
  begin
    perform pg_temp.empezar(); perform pg_temp.regla('descuento'); n := pg_temp.ventas();
    perform pg_temp.debe_fallar('select pg_temp.vende(pg_temp.usado(8000))', '%ITBIS cambió. Cierra el cobro%');
    perform pg_temp.debe_fallar('select pg_temp.vende(pg_temp.usado(8000, 8000))', '%ITBIS cambió. Cierra el cobro%');
    perform pg_temp.regla('empresa');
    perform pg_temp.debe_fallar('select pg_temp.vende(pg_temp.usado(6779.66, 8000))', '%ITBIS cambió. Cierra el cobro%');
    perform pg_temp.debe_fallar('select pg_temp.vende(pg_temp.usado(8000, 8000.001))', '%dos decimales%');
    perform pg_temp.igual(row(pg_temp.ventas(), pg_temp.gastados())::text, row(n, 0)::text, 'nada a medias');
    perform pg_temp.regla('descuento');
    s := pg_temp.vende(pg_temp.usado(6779.66, 8000));
    perform pg_temp.igual(pg_temp.dice(pg_temp.cc(s)), 'emitido/descuento 6779.66+1220.34=8000.00', 'comprobante');
    perform pg_temp.igual((select trade_in_total from sales where id = s), 6779.66, 'lo reconocido');
    perform pg_temp.igual((select agreed_value from trade_ins where sale_id = s), 8000.00, 'lo acordado');
    perform pg_temp.regla('sin_itbis');
    perform pg_temp.igual(pg_temp.dice(pg_temp.cc(pg_temp.vende(pg_temp.usado(8000, 8000)))), 'emitido/sin_itbis 8000.00+0.00=8000.00', 'sin ITBIS');
    insert into cc_resultado values ('V3 descuento', null);
  exception when others then insert into cc_resultado values ('V3 descuento', sqlerrm);
  end;
end $$;

-- V4. Según lo que diga la DGII. Nunca se descuenta a quien no toca o no se sabe.
do $$
declare s uuid; c purchase_receipts;
begin
  begin
    perform pg_temp.empezar(); perform pg_temp.regla('descuento');
    perform pg_temp.dgii('si');
    s := pg_temp.vende(pg_temp.usado(8000, 8000)); c := pg_temp.cc(s);
    perform pg_temp.igual(pg_temp.dice(c), 'no_corresponde 8000.00+0.00=8000.00', 'contribuyente');
    perform pg_temp.igual((select purchase_receipt_id from trade_ins where sale_id = s), c.id, 'queda la constancia');
    perform pg_temp.cedula('130-00000-1');
    perform pg_temp.igual(pg_temp.dice(pg_temp.cc(pg_temp.vende(pg_temp.usado(8000)))), 'no_corresponde 8000.00+0.00=8000.00', 'empresa con RNC');
    perform pg_temp.cedula('00100000017');
    perform pg_temp.dgii('nada');
    perform pg_temp.igual(pg_temp.dice(pg_temp.cc(pg_temp.vende(pg_temp.usado(8000)))), 'pendiente/dgii/empresa 8000.00+1440.00=9440.00', 'sin dato');
    perform pg_temp.dgii('no vencido');
    perform pg_temp.igual(pg_temp.dice(pg_temp.cc(pg_temp.vende(pg_temp.usado(8000)))), 'pendiente/dgii/empresa 8000.00+1440.00=9440.00', 'no registrado de ayer');
    perform pg_temp.dgii('si vencido');
    perform pg_temp.regla('sin_itbis');
    perform pg_temp.igual(pg_temp.dice(pg_temp.cc(pg_temp.vende(pg_temp.usado(8000)))), 'pendiente/dgii/sin_itbis 8000.00+0.00=8000.00', 'registrado de hace un mes');
    perform pg_temp.igual(pg_temp.gastados(), 0, 'números');
    perform pg_temp.igual((select count(*)::int from ecf_documentos d join purchase_receipts p on p.id = d.purchase_receipt_id
                             where p.customer_id = '00000000-0000-0000-0000-00000000c401' and p.status <> 'emitido'), 0, 'cola');
    insert into cc_resultado values ('V4 DGII', null);
  exception when others then insert into cc_resultado values ('V4 DGII', sqlerrm);
  end;
end $$;

-- V5. Sin números o sin e-CF la venta se cobra igual.
do $$
begin
  begin
    perform pg_temp.empezar();
    perform pg_temp.secuencia(0);
    perform pg_temp.igual(pg_temp.dice(pg_temp.cc(pg_temp.vende(pg_temp.usado(8000)))), 'pendiente/sin_numeros/empresa 8000.00+1440.00=9440.00', 'sin secuencia');
    perform pg_temp.secuencia(1);
    perform pg_temp.vende(pg_temp.usado(8000));
    perform pg_temp.igual(pg_temp.dice(pg_temp.cc(pg_temp.vende(pg_temp.usado(8000)))), 'pendiente/sin_numeros/empresa 8000.00+1440.00=9440.00', 'secuencia agotada');
    update ecf_config set estado = 'suspendida' where company_id = '00000000-0000-0000-0000-0000000000aa';
    perform pg_temp.igual(pg_temp.dice(pg_temp.cc(pg_temp.vende(pg_temp.usado(8000)))), 'pendiente/sin_ecf/empresa 8000.00+1440.00=9440.00', 'sin e-CF');
    update ecf_config set estado = 'activa' where company_id = '00000000-0000-0000-0000-0000000000aa';
    insert into cc_resultado values ('V5 sin números', null);
  exception when others then insert into cc_resultado values ('V5 sin números', sqlerrm);
  end;
end $$;

-- V6. Dos artículos, uno exento: un comprobante con dos líneas.
do $$
declare s uuid; c purchase_receipts;
begin
  begin
    perform pg_temp.empezar(); perform pg_temp.regla('descuento');
    insert into trade_in_types (id, company_id, name, itbis_exempt) values
      ('00000000-0000-0000-0000-00000000c403', '00000000-0000-0000-0000-0000000000aa', 'Exento', true);
    s := pg_temp.vende(pg_temp.usado(6779.66, 8000), pg_temp.usado(500, 500, '{"name":"Libro","type_id":"00000000-0000-0000-0000-00000000c403"}'));
    c := pg_temp.cc(s);
    perform pg_temp.igual(pg_temp.dice(c), 'emitido/descuento 7279.66+1220.34=8500.00', 'totales');
    perform pg_temp.igual((select string_agg(l->>'itbis', ',' order by n) from jsonb_array_elements(c.lines) with ordinality x(l, n)), '1220.34,0', 'líneas');
    perform pg_temp.igual((select count(*)::int from trade_ins where purchase_receipt_id = c.id), 2, 'artículos');
    perform pg_temp.igual((select count(*)::int from purchase_receipts where sale_id = s), 1, 'uno solo');
    insert into cc_resultado values ('V6 dos artículos', null);
  exception when others then insert into cc_resultado values ('V6 dos artículos', sqlerrm);
  end;
end $$;

-- V7. Resolver un pendiente: gasta un solo número, aunque lo pidan dos veces.
do $$
declare c purchase_receipts; q text;
begin
  begin
    perform pg_temp.empezar(); perform pg_temp.dgii('nada');
    c := pg_temp.cc(pg_temp.vende(pg_temp.usado(8000)));
    q := format('select compra_resolver(%L)', c.id);
    perform pg_temp.cajero();
    perform pg_temp.debe_fallar(q, 'Tu rol no permite%');
    perform pg_temp.admin();
    perform pg_temp.igual(compra_resolver(c.id), 'pendiente', 'la DGII sigue sin responder');
    perform pg_temp.dgii('no');
    perform pg_temp.igual(compra_resolver(c.id), 'emitido', 'ya respondió');
    perform pg_temp.debe_fallar(q, 'Este comprobante ya no está pendiente.');
    perform pg_temp.igual(pg_temp.gastados(), 1, 'un solo número');
    perform pg_temp.igual((select count(*)::int from ecf_documentos where purchase_receipt_id = c.id), 1, 'un documento');
    -- Resultó contribuyente: no lleva comprobante ni ITBIS.
    perform pg_temp.dgii('nada');
    c := pg_temp.cc(pg_temp.vende(pg_temp.usado(8000)));
    perform pg_temp.dgii('si');
    perform pg_temp.igual(compra_resolver(c.id), 'no_corresponde', 'contribuyente');
    c := pg_temp.cc(c.sale_id);
    perform pg_temp.igual(pg_temp.dice(c), 'no_corresponde 8000.00+0.00=8000.00', 'sin ITBIS');
    perform pg_temp.igual((c.lines->0->>'itbis')::numeric, 0::numeric, 'la línea tampoco');
    -- Llegaron los números.
    perform pg_temp.dgii('no'); perform pg_temp.secuencia(0);
    c := pg_temp.cc(pg_temp.vende(pg_temp.usado(8000)));
    perform pg_temp.igual(compra_resolver(c.id), 'pendiente', 'sigue sin números');
    perform pg_temp.secuencia(1);
    perform pg_temp.igual(compra_resolver(c.id), 'emitido', 'con números');
    perform pg_temp.cajero(); -- el administrador de la prueba es también superadministrador
    perform pg_temp.debe_fallar('select compra_resolver(''00000000-0000-0000-0000-00000000c4ff'')', 'Comprobante no encontrado.');
    perform pg_temp.admin();
    insert into cc_resultado values ('V7 resolver', null);
  exception when others then
    perform pg_temp.admin();
    insert into cc_resultado values ('V7 resolver', sqlerrm);
  end;
end $$;

-- V8. «Ya lo emití fuera»: se anota el E41, una sola vez y con una fecha posible.
do $$
declare c purchase_receipts; o purchase_receipts; hoy date := company_today('00000000-0000-0000-0000-0000000000aa'); q text;
begin
  begin
    perform pg_temp.empezar();
    o := pg_temp.cc(pg_temp.vende(pg_temp.usado(100)));
    perform pg_temp.dgii('nada');
    c := pg_temp.cc(pg_temp.vende(pg_temp.usado(8000)));
    q := format('select compra_anotar(%L, %%L, %%L)', c.id);
    perform pg_temp.debe_fallar(format(q, 'B1100000001', hoy), '%E41 y 10 dígitos%');
    perform pg_temp.debe_fallar(format(q, 'E310000000005', hoy), '%E41 y 10 dígitos%');
    perform pg_temp.debe_fallar(format(q, null, hoy), '%E41 y 10 dígitos%');
    perform pg_temp.debe_fallar(format(q, o.ncf, hoy), 'Ese número ya está%');
    perform pg_temp.debe_fallar(format(q, 'E410000000005', hoy + 1), '%fecha%');
    perform pg_temp.debe_fallar(format(q, 'E410000000005', hoy - 1), '%fecha%');
    perform pg_temp.debe_fallar(format(q, 'E410000000005', null), '%fecha%');
    perform pg_temp.cajero();
    perform pg_temp.debe_fallar(format(q, 'E410000000005', hoy), 'Tu rol no permite%');
    perform pg_temp.admin();
    perform compra_anotar(c.id, ' e410000000005 ', hoy);
    c := pg_temp.cc(c.sale_id);
    perform pg_temp.igual(row(c.status, c.motivo, c.ncf, c.issued_on)::text, row('externo', null, 'E410000000005', hoy)::text, 'anotado');
    perform pg_temp.debe_fallar(format(q, 'E410000000006', hoy), 'Este comprobante ya no está pendiente.');
    perform pg_temp.igual((select count(*)::int from ecf_documentos where purchase_receipt_id = c.id), 0, 'no se envía');
    -- Si el rango de la empresa llega a un número ya usado fuera, se lo salta.
    perform pg_temp.dgii('nada');
    c := pg_temp.cc(pg_temp.vende(pg_temp.usado(8000)));
    perform compra_anotar(c.id, pg_temp.numero(2), hoy);
    perform pg_temp.dgii('no');
    c := pg_temp.cc(pg_temp.vende(pg_temp.usado(8000)));
    perform pg_temp.igual(row(c.status, c.ncf)::text, row('emitido', pg_temp.numero(3))::text, 'se salta el usado');
    insert into cc_resultado values ('V8 anotar', null);
  exception when others then
    perform pg_temp.admin();
    insert into cc_resultado values ('V8 anotar', sqlerrm);
  end;
end $$;

-- FIN: el conteo cambia al agregar casos.
do $$
declare f text;
begin
  select string_agg(caso || ': ' || error, ' | ' order by caso) into f from cc_resultado where error is not null;
  if f is not null then raise exception 'FALLAN: %', f; end if;
  if (select count(*) from cc_resultado) <> 13 then raise exception 'corrieron % casos de 13', (select count(*) from cc_resultado); end if;
end $$;

select 'ok';
