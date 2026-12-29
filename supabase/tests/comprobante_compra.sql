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
-- D: tablas, regla del ITBIS y permisos.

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
    foreach d in array array['00100000017', '001-0000001-7', '40200000012', '101-00157-7'] loop
      perform pg_temp.igual(documento_valido(d), true, d);
    end loop;
    foreach d in array array['00100000018', 'AB123456', 'P00100000017', '', '101001578', '001000000177', null] loop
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

-- FIN: el conteo cambia al agregar casos.
do $$
declare f text;
begin
  select string_agg(caso || ': ' || error, ' | ' order by caso) into f from cc_resultado where error is not null;
  if f is not null then raise exception 'FALLAN: %', f; end if;
  if (select count(*) from cc_resultado) <> 5 then raise exception 'corrieron % casos de 5', (select count(*) from cc_resultado); end if;
end $$;

select 'ok';
