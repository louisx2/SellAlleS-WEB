-- Pruebas del Comprobante de Compras en Gastos y Cuentas por Pagar (E41 a una persona sin RNC).
-- NO es una migración: se corre contra producción dentro de una transacción que se revierte,
-- después del SQL de las migraciones que falten:
--
--   begin; <migraciones 20270102100000 … 110000> <este archivo> rollback;
--
-- Cada caso corre en su propio bloque y anota si pasó; al final, si alguno falló, se detiene con
-- la lista. Datos con UUID fijos (…c5XX) en la empresa demo, sucursal Principal (…0b1). Las
-- cédulas son inventadas (solo cumplen el dígito verificador).
--
-- G: registrar un gasto. F: registrar una factura. A: anular. R: resolver y corregir.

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

create temp table cg_resultado (caso text, error text);

update companies set is_formalized = true, rnc = '130-00000-1' where id = '00000000-0000-0000-0000-0000000000aa';
insert into company_modules (company_id, module_key, enabled) values
  ('00000000-0000-0000-0000-0000000000aa', 'payables', true), ('00000000-0000-0000-0000-0000000000aa', 'purchases', true)
on conflict (company_id, module_key) do update set enabled = true;
update ecf_config set estado = 'activa' where company_id = '00000000-0000-0000-0000-0000000000aa';

-- Un usuario que no es administrador, con un rol propio en la sucursal.
insert into profile_companies (profile_id, company_id, role)
select 'cc56c633-4b6c-4a8e-a7e8-6ee3a1934566', '00000000-0000-0000-0000-0000000000aa', 'cashier'
 where not exists (select 1 from profile_companies where profile_id = 'cc56c633-4b6c-4a8e-a7e8-6ee3a1934566' and company_id = '00000000-0000-0000-0000-0000000000aa');
update profile_companies set role = 'cashier'
 where profile_id = 'cc56c633-4b6c-4a8e-a7e8-6ee3a1934566' and company_id = '00000000-0000-0000-0000-0000000000aa';
update profiles set company_id = '00000000-0000-0000-0000-0000000000aa', is_super_admin = false, role = 'cashier'
 where id = 'cc56c633-4b6c-4a8e-a7e8-6ee3a1934566';
insert into roles (id, company_id, name, permissions) values
  ('00000000-0000-0000-0000-00000000c505', '00000000-0000-0000-0000-0000000000aa', 'Prueba compras a personas', '{}');
delete from profile_branches where profile_id = 'cc56c633-4b6c-4a8e-a7e8-6ee3a1934566' and branch_id = '00000000-0000-0000-0000-0000000000b1';
insert into profile_branches (profile_id, branch_id, company_id, role_id) values
  ('cc56c633-4b6c-4a8e-a7e8-6ee3a1934566', '00000000-0000-0000-0000-0000000000b1', '00000000-0000-0000-0000-0000000000aa', '00000000-0000-0000-0000-00000000c505');
create function pg_temp.permisos(p jsonb) returns void language sql as $$
  update roles set permissions = p where id = '00000000-0000-0000-0000-00000000c505'
$$;

create function pg_temp.dgii(p text) returns void language plpgsql as $$
begin
  delete from dgii_contribuyentes where rnc in ('00100000017', '40200000012');
  if p <> 'nada' then
    insert into dgii_contribuyentes (rnc, encontrado, consultado_at)
    values ('00100000017', p = 'si', now()), ('40200000012', p = 'si', now());
  end if;
end $$;
-- Un rango nuevo cada vez, lejos de los de otras pruebas.
create temp sequence cg_rango start 7000001 increment 1000;
create function pg_temp.secuencia(p_cuantos int) returns void language plpgsql as $$
declare n bigint := nextval('cg_rango');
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
create function pg_temp.regla(p text) returns void language plpgsql as $$
begin
  delete from purchase_tax_rules where company_id = '00000000-0000-0000-0000-0000000000aa';
  insert into purchase_tax_rules (company_id, rule) values ('00000000-0000-0000-0000-0000000000aa', p);
end $$;
-- Todo como de fábrica: no registrado en la DGII, con números, la regla «empresa» y RNC de sociedad.
create function pg_temp.empezar() returns void language plpgsql as $$
begin
  perform pg_temp.admin();
  perform pg_temp.dgii('no');
  perform pg_temp.secuencia(100);
  perform pg_temp.regla('empresa');
  update companies set is_formalized = true, rnc = '130-00000-1' where id = '00000000-0000-0000-0000-0000000000aa';
end $$;

-- La llamada de un gasto, con lo que cambie en `p`. Por defecto, un trabajo técnico de 5,000.
create function pg_temp.sql_gasto(p jsonb default '{}') returns text language sql as $$
  select format('select compra_registrar_gasto(%L::uuid, %L::date, %L, %L, %L, %L, %L, %L, %L, %L::numeric, %L::boolean, %L::boolean, %L::numeric, %L::numeric, %L::uuid)',
    d->>'sucursal', d->>'fecha', d->>'descripcion', d->>'categoria', d->>'tipo', d->>'forma', d->>'documento', d->>'nombre',
    d->>'concepto', d->>'acordado', d->>'exento', d->>'asumido', d->>'total', d->>'isr', d->>'id')
  from (select jsonb_build_object('sucursal', '00000000-0000-0000-0000-0000000000b1', 'fecha', company_today('00000000-0000-0000-0000-0000000000aa'),
    'descripcion', 'Reparación de prueba', 'categoria', 'Servicios', 'tipo', '02', 'forma', '01', 'documento', '001-0000001-7',
    'nombre', 'Persona Inventada', 'concepto', 'tecnico', 'acordado', 5000, 'exento', false, 'asumido', false,
    'total', 5900, 'isr', 150, 'id', null) || p as d) x
$$;
create function pg_temp.gasto(p jsonb default '{}') returns purchase_receipts language plpgsql as $$
declare v_id uuid; v purchase_receipts;
begin
  execute pg_temp.sql_gasto(p) into v_id;
  select * into v from purchase_receipts where id = v_id;
  return v;
end $$;
create function pg_temp.recibo(p uuid) returns purchase_receipts language sql as $$ select * from purchase_receipts where id = p $$;
-- «estado/motivo/regla base+itbis=total isr»
create function pg_temp.dice(c purchase_receipts) returns text language sql as $$
  select concat_ws('/', c.status, c.motivo, c.rule) || format(' %s+%s=%s isr %s', c.base, c.itbis, c.total, c.isr_retenido)
$$;
create function pg_temp.dice_gasto(p uuid) returns text language sql as $$
  select concat_ws(' ', trim_scale(amount), trim_scale(itbis_amount), coalesce(ncf, '-'), rnc, expense_type, payment_form, is_goods) from expenses where id = p
$$;
create function pg_temp.cuantos() returns text language sql as $$
  select (select count(*) from expenses where company_id = '00000000-0000-0000-0000-0000000000aa') || ' '
      || (select count(*) from purchase_receipts where company_id = '00000000-0000-0000-0000-0000000000aa') || ' ' || coalesce(pg_temp.gastados(), 0)
$$;
create function pg_temp.docs(p_recibo uuid) returns text language sql as $$
  select string_agg(tipo_ecf || ':' || estado, ',' order by created_at, reemplazado_por nulls last) from ecf_documentos where purchase_receipt_id = p_recibo
$$;
create function pg_temp.dgii_dice(p_recibo uuid, p_estado text) returns void language sql as $$
  update ecf_documentos set estado = p_estado, estado_at = now() where purchase_receipt_id = p_recibo and reemplazado_por is null
$$;

-- G1. Las cuentas: las mismas de scripts/tests/compra-persona.test.mjs.
do $$
declare c record; r text; t numeric; m numeric; a boolean;
begin
  begin
    for c in select * from (values
      ('empresa',   false, 3,  false, 5000,    900,    150),
      ('descuento', false, 3,  false, 4237.29, 762.71, 127.12),
      ('sin_itbis', false, 3,  false, 5000,    0,      150),
      ('empresa',   false, 3,  true,  5154.64, 927.84, 154.64),
      ('descuento', false, 3,  true,  5154.64, 927.84, 154.64),
      ('descuento', false, 0,  true,  5000,    900,    0),
      ('sin_itbis', false, 15, true,  5882.35, 0,      882.35),
      ('descuento', true,  15, false, 5000,    0,      750)
    ) x(regla, exento, tasa, asumido, base, itbis, isr) loop
      perform pg_temp.igual((select row(p.base, p.itbis, p.isr, p.neto) = row(c.base, c.itbis, c.isr, c.base - c.isr)
        from compra_calcular_pago(5000, c.regla, c.exento, c.tasa, c.asumido) p), true, c::text);
    end loop;
    foreach m in array array[0.01, 33.33, 100.01, 7999.99] loop
      foreach r in array array['empresa', 'descuento', 'sin_itbis'] loop
        foreach t in array array[0, 3, 15] loop
          perform pg_temp.igual((select p.neto from compra_calcular_pago(m, r, false, t, true) p), m, format('asumido %s %s %s', m, r, t));
          perform pg_temp.igual((select p.neto + p.isr from compra_calcular_pago(m, r, false, t, false) p),
            (select b.base from compra_calcular(m, r, false) b), format('%s %s %s', m, r, t));
        end loop;
      end loop;
    end loop;
    perform pg_temp.igual((select string_agg(compra_tasa_isr(x)::text, ',') from unnest(array['bien', 'matricula', 'tecnico', 'profesional', 'alquiler']) x),
      '0,3,3,15,15', 'tasas');
    insert into cg_resultado values ('G1 cuentas', null);
  exception when others then insert into cg_resultado values ('G1 cuentas', sqlerrm);
  end;
end $$;

-- G2. Quién retiene ISR: de fábrica, las sociedades. Lo cambia un administrador y queda el historial.
do $$
declare v_demo uuid := '00000000-0000-0000-0000-0000000000aa';
begin
  begin
    perform pg_temp.empezar();
    perform pg_temp.igual(compra_retiene_isr(v_demo), true, 'RNC de 9');
    update companies set rnc = '001-0000001-7' where id = v_demo;
    perform pg_temp.igual(compra_retiene_isr(v_demo), false, 'cédula');
    update companies set rnc = null where id = v_demo;
    perform pg_temp.igual(compra_retiene_isr(v_demo), false, 'sin RNC');
    perform pg_temp.cajero();
    perform pg_temp.debe_fallar('select compra_guardar_isr(true)', 'Solo un administrador%');
    perform pg_temp.admin();
    perform pg_temp.debe_fallar('select compra_guardar_isr(null)', '%');
    perform compra_guardar_isr(true);
    perform compra_guardar_isr(true); -- repetirlo no ensucia el historial
    perform pg_temp.igual(compra_retiene_isr(v_demo), true, 'negocio de único dueño');
    perform pg_temp.igual(compra_regla(v_demo), 'empresa', 'la regla del ITBIS no cambia');
    perform compra_guardar_regla('descuento', false);
    perform compra_guardar_isr(false);
    perform pg_temp.igual(row(compra_regla(v_demo), compra_retiene_isr(v_demo))::text, '(descuento,f)', 'cada una por su lado');
    perform pg_temp.igual((select string_agg(coalesce(rule, retiene_isr::text), ',' order by created_at) from purchase_tax_rules where company_id = v_demo),
      'empresa,true,descuento,false', 'historial');
    insert into cg_resultado values ('G2 quién retiene', null);
  exception when others then
    perform pg_temp.admin();
    insert into cg_resultado values ('G2 quién retiene', sqlerrm);
  end;
end $$;

-- G3. Un gasto: se guarda por lo que cuesta y su comprobante sale con lo retenido.
do $$
declare c purchase_receipts; hoy date := company_today('00000000-0000-0000-0000-0000000000aa');
begin
  begin
    perform pg_temp.empezar();
    c := pg_temp.gasto();
    perform pg_temp.igual(pg_temp.dice(c), 'emitido/empresa 5000.00+900.00=5900.00 isr 150.00', 'comprobante');
    perform pg_temp.igual(row(c.sale_id, c.supplier_invoice_id, c.document, c.customer_name, c.concept, c.isr_rate, c.itbis_retenido, c.expense_type, c.payment_form, c.operated_on, c.issued_on, c.ncf ~ '^E41')::text,
      row(null, null, '00100000017', 'Persona Inventada', 'tecnico', 3.00, 900.00, '02', '01', hoy, hoy, true)::text, 'datos');
    perform pg_temp.igual(c.lines, '[{"nombre":"Reparación de prueba","acordado":5000,"base":5000,"itbis":900,"isr":150}]'::jsonb, 'línea');
    perform pg_temp.igual(pg_temp.docs(c.id), '41:por_enviar', 'a la cola');
    perform pg_temp.igual(pg_temp.dice_gasto(c.expense_id), '5900 900 - 00100000017 02 01 f', 'el gasto, sin NCF');
    perform pg_temp.igual((select row(description, category, branch_id, (date at time zone 'America/Santo_Domingo')::date, user_name is not null)::text from expenses where id = c.expense_id),
      row('Reparación de prueba', 'Servicios', '00000000-0000-0000-0000-0000000000b1'::uuid, hoy, true)::text, 'el gasto');
    -- Un vehículo: retiene, y es un bien. Una mercancía: no retiene.
    c := pg_temp.gasto('{"concepto":"matricula","tipo":"10"}');
    perform pg_temp.igual(row(c.isr_retenido, (select is_goods from expenses where id = c.expense_id))::text, '(150.00,t)', 'vehículo');
    c := pg_temp.gasto('{"concepto":"bien","tipo":"09","isr":0}');
    perform pg_temp.igual(row(c.isr_retenido, c.isr_rate)::text, '(0.00,0.00)', 'mercancía');
    -- Ya le pagó completo, con la regla de descontar: la empresa pone también el ITBIS.
    perform pg_temp.regla('descuento');
    c := pg_temp.gasto('{"asumido":true,"total":6082.48,"isr":154.64}');
    perform pg_temp.igual(pg_temp.dice(c), 'emitido/empresa 5154.64+927.84=6082.48 isr 154.64', 'asumido');
    c := pg_temp.gasto('{"total":5000,"isr":127.12}');
    perform pg_temp.igual(pg_temp.dice(c), 'emitido/descuento 4237.29+762.71=5000.00 isr 127.12', 'descontado');
    -- Una persona física no retiene ISR.
    update companies set rnc = '001-0000001-7' where id = c.company_id;
    perform pg_temp.regla('empresa');
    c := pg_temp.gasto('{"isr":0}');
    perform pg_temp.igual(row(c.isr_retenido, c.isr_rate)::text, '(0.00,0.00)', 'no retiene');
    insert into cg_resultado values ('G3 gasto', null);
  exception when others then insert into cg_resultado values ('G3 gasto', sqlerrm);
  end;
end $$;

-- G4. Si falta algo, el gasto se guarda y el comprobante queda pendiente.
do $$
declare c purchase_receipts;
begin
  begin
    perform pg_temp.empezar(); perform pg_temp.dgii('nada'); perform pg_temp.regla('descuento');
    c := pg_temp.gasto(); -- sin saber si es contribuyente no se le descuenta el ITBIS
    perform pg_temp.igual(row(pg_temp.dice(c), pg_temp.docs(c.id), pg_temp.gastados())::text,
      row('pendiente/dgii/empresa 5000.00+900.00=5900.00 isr 150.00', null, 0)::text, 'sin respuesta');
    perform pg_temp.igual(pg_temp.dice_gasto(c.expense_id), '5900 900 - 00100000017 02 01 f', 'el gasto');
    perform pg_temp.empezar(); perform pg_temp.secuencia(0);
    perform pg_temp.igual((pg_temp.gasto()).motivo, 'sin_numeros', 'sin números');
    update ecf_config set estado = 'suspendida' where company_id = c.company_id;
    perform pg_temp.igual((pg_temp.gasto()).motivo, 'sin_ecf', 'sin e-CF');
    update ecf_config set estado = 'activa' where company_id = c.company_id;
    insert into cg_resultado values ('G4 pendiente', null);
  exception when others then
    update ecf_config set estado = 'activa' where company_id = '00000000-0000-0000-0000-0000000000aa';
    insert into cg_resultado values ('G4 pendiente', sqlerrm);
  end;
end $$;

-- G5. Lo que no vale no guarda nada.
do $$
declare antes text; f record;
begin
  begin
    perform pg_temp.empezar(); antes := pg_temp.cuantos();
    for f in select * from (values
      ('{"documento":"00100000018"}'::jsonb, 'Escribe una cédula válida.'),
      ('{"documento":null}', 'Escribe una cédula válida.'),
      ('{"documento":"AB123456"}', 'Escribe una cédula válida.'),
      ('{"documento":"130-00000-1"}', 'Esta persona está registrada en la DGII%'),
      ('{"nombre":"  "}', 'Escribe el nombre de la persona.'),
      ('{"descripcion":" "}', 'Escribe qué fue lo que pagaste.'),
      ('{"concepto":"otro"}', 'Elige qué fue lo que pagaste.'),
      ('{"concepto":null}', 'Elige qué fue lo que pagaste.'),
      ('{"acordado":0}', 'El monto tiene que ser mayor que cero%'),
      ('{"acordado":-1}', 'El monto tiene que ser mayor que cero%'),
      ('{"acordado":null}', 'El monto tiene que ser mayor que cero%'),
      ('{"acordado":10.001}', 'El monto tiene que ser mayor que cero%'),
      ('{"tipo":"99"}', 'Elige el tipo de gasto%'),
      ('{"forma":null}', 'Elige la forma de pago%'),
      ('{"fecha":null}', 'La fecha%'),
      ('{"sucursal":"00000000-0000-0000-0000-00000000c5ff"}', 'Sucursal no válida%')
    ) x(cambio, mensaje) loop
      perform pg_temp.debe_fallar(pg_temp.sql_gasto(f.cambio), f.mensaje);
    end loop;
    perform pg_temp.debe_fallar(pg_temp.sql_gasto(jsonb_build_object('fecha', company_today('00000000-0000-0000-0000-0000000000aa') + 1)), 'La fecha%');
    perform pg_temp.debe_fallar(pg_temp.sql_gasto(jsonb_build_object('sucursal',
      (select id from branches where company_id <> '00000000-0000-0000-0000-0000000000aa' limit 1))), 'Sucursal no válida%');
    perform pg_temp.dgii('si');
    perform pg_temp.debe_fallar(pg_temp.sql_gasto(), 'Esta persona está registrada en la DGII: le toca darte su factura%');
    perform pg_temp.dgii('no');
    update companies set is_formalized = false where id = '00000000-0000-0000-0000-0000000000aa';
    perform pg_temp.debe_fallar(pg_temp.sql_gasto(), 'Esta empresa no emite comprobantes fiscales.');
    update companies set is_formalized = true where id = '00000000-0000-0000-0000-0000000000aa';
    perform pg_temp.igual(pg_temp.cuantos(), antes, 'nada a medias');
    insert into cg_resultado values ('G5 inválido', null);
  exception when others then insert into cg_resultado values ('G5 inválido', sqlerrm);
  end;
end $$;

-- G6. La regla o el ISR cambiaron con el formulario abierto: no se guarda y dice qué hacer.
do $$
declare antes text;
begin
  begin
    perform pg_temp.empezar(); antes := pg_temp.cuantos();
    perform pg_temp.regla('descuento');
    perform pg_temp.debe_fallar(pg_temp.sql_gasto(), 'El cálculo cambió. Revisa el cuadro y vuelve a guardar.');
    perform pg_temp.regla('empresa');
    perform compra_guardar_isr(false);
    perform pg_temp.debe_fallar(pg_temp.sql_gasto(), 'El cálculo cambió%');
    perform pg_temp.empezar();
    perform pg_temp.debe_fallar(pg_temp.sql_gasto('{"total":null}'), 'El cálculo cambió%');
    perform pg_temp.debe_fallar(pg_temp.sql_gasto('{"isr":null}'), 'El cálculo cambió%');
    perform pg_temp.igual(split_part(pg_temp.cuantos(), ' ', 1), split_part(antes, ' ', 1), 'ningún gasto');
    insert into cg_resultado values ('G6 cálculo', null);
  exception when others then insert into cg_resultado values ('G6 cálculo', sqlerrm);
  end;
end $$;

-- G7. Completar un gasto que se guardó sin comprobante.
do $$
declare g uuid := '00000000-0000-0000-0000-00000000c510'; c purchase_receipts;
begin
  begin
    perform pg_temp.empezar();
    insert into expenses (id, company_id, branch_id, description, amount, category, ncf, rnc, date)
    values (g, '00000000-0000-0000-0000-0000000000aa', '00000000-0000-0000-0000-0000000000b1', 'Viejo', 5000, 'Otros', 'B0199999950', '130000001', now() - interval '3 days');
    c := pg_temp.gasto(jsonb_build_object('id', g));
    perform pg_temp.igual(row(c.expense_id, c.status)::text, row(g, 'emitido')::text, 'el mismo gasto');
    perform pg_temp.igual(pg_temp.dice_gasto(g), '5900 900 - 00100000017 02 01 f', 'con lo nuevo');
    perform pg_temp.igual((select description from expenses where id = g), 'Reparación de prueba', 'descripción');
    perform pg_temp.debe_fallar(pg_temp.sql_gasto(jsonb_build_object('id', g)), 'Este gasto ya tiene su comprobante%');
    perform pg_temp.debe_fallar(pg_temp.sql_gasto('{"id":"00000000-0000-0000-0000-00000000c5ff"}'), 'Gasto no encontrado.');
    perform pg_temp.igual((select count(*)::int from purchase_receipts where expense_id = g), 1, 'uno solo');
    insert into cg_resultado values ('G7 completar', null);
  exception when others then insert into cg_resultado values ('G7 completar', sqlerrm);
  end;
end $$;

-- G8. Con un comprobante vigente, desde la app el gasto no se edita ni se borra. Los demás, como siempre.
do $$
declare c purchase_receipts; l uuid := '00000000-0000-0000-0000-00000000c511'; e text[] := '{}';
begin
  begin
    perform pg_temp.empezar();
    c := pg_temp.gasto();
    insert into expenses (id, company_id, branch_id, description, amount) values (l, c.company_id, c.branch_id, 'Libre', 100);
    set local role authenticated;
    begin update expenses set amount = 1 where id = c.expense_id; e := e || 'monto'::text; exception when raise_exception then e := e || sqlerrm; end;
    begin update expenses set ncf = 'B0100000001' where id = c.expense_id; e := e || 'ncf'::text; exception when raise_exception then e := e || sqlerrm; end;
    begin update expenses set voided_at = now() where id = c.expense_id; e := e || 'anulado'::text; exception when raise_exception then e := e || sqlerrm; end;
    begin delete from expenses where id = c.expense_id; e := e || 'borrado'::text; exception when raise_exception then e := e || sqlerrm; end;
    update expenses set description = 'Otra', category = 'Otros' where id = c.expense_id;
    -- Anular es de compra_anular: a mano no, ni sin comprobante, ni al crearlo.
    perform pg_temp.debe_fallar(format('update expenses set voided_at = now() where id = %L', l), 'Se anula desde%');
    perform pg_temp.debe_fallar(format('update expenses set void_reason = ''x'' where id = %L', l), 'Se anula desde%');
    perform pg_temp.debe_fallar(format('insert into expenses (company_id, branch_id, description, amount, voided_at) values (%L, %L, ''x'', 1, now())', c.company_id, c.branch_id), 'Se anula desde%');
    -- Lo de siempre, desde la app: un gasto sin nada de esto.
    insert into expenses (company_id, branch_id, description, amount) values (c.company_id, c.branch_id, 'Normal', 10);
    update expenses set amount = 200 where id = l;
    delete from expenses where id = l;
    reset role;
    perform pg_temp.igual((select count(*)::int from unnest(e) x where x like 'Tiene un comprobante de compra%Anúlalo%'), 4, array_to_string(e, ' | '));
    perform pg_temp.igual((select row(description, amount)::text from expenses where id = c.expense_id), '(Otra,5900.00)', 'la descripción sí');
    perform pg_temp.igual((select count(*)::int from expenses where id = l), 0, 'sin comprobante se borra');
    -- Lo que hizo la empresa con sus gastos no depende de que tenga usuario: un mantenimiento sí puede.
    delete from ecf_documentos where purchase_receipt_id = c.id;
    delete from expenses where id = c.expense_id;
    perform pg_temp.igual((select count(*)::int from purchase_receipts where id = c.id), 0, 'y se lleva su comprobante');
    insert into cg_resultado values ('G8 candado', null);
  exception when others then
    reset role;
    insert into cg_resultado values ('G8 candado', sqlerrm);
  end;
end $$;

-- G9. Permisos: los de Gastos, por sucursal. Nada para `anon`, y las internas ni para la app.
do $$
declare f record; g uuid := '00000000-0000-0000-0000-00000000c512';
begin
  begin
    perform pg_temp.empezar();
    insert into expenses (id, company_id, branch_id, description, amount)
    values (g, '00000000-0000-0000-0000-0000000000aa', '00000000-0000-0000-0000-0000000000b1', 'Viejo', 5000);
    perform pg_temp.permisos('{"expenses":["view"],"trade-in":["view","create","edit"],"payables":["create"]}');
    perform pg_temp.cajero();
    perform pg_temp.debe_fallar(pg_temp.sql_gasto(), 'Tu rol no permite registrar gastos%');
    perform pg_temp.permisos('{"expenses":["view","create"]}');
    perform pg_temp.igual((pg_temp.gasto()).status, 'emitido', 'con «crear»');
    perform pg_temp.debe_fallar(pg_temp.sql_gasto(jsonb_build_object('id', g)), 'Tu rol no permite editar gastos%');
    perform pg_temp.permisos('{"expenses":["edit"]}');
    perform pg_temp.igual((pg_temp.gasto(jsonb_build_object('id', g))).status, 'emitido', 'con «editar»');
    perform pg_temp.admin();
    for f in select oid::regprocedure::text as firma, proname, oid from pg_proc
              where pronamespace = 'public'::regnamespace and (proname like 'compra\_%' or proname like '\_compra\_%') loop
      perform pg_temp.igual(has_function_privilege('anon', f.oid, 'execute'), false, 'anon en ' || f.firma);
      if f.proname like '\_compra\_%' or f.proname in ('compra_calcular_pago', 'compra_tasa_isr', 'compra_retiene_isr', 'compra_proteger_origen') then
        perform pg_temp.igual(has_function_privilege('authenticated', f.oid, 'execute'), false, 'app en ' || f.firma);
      end if;
    end loop;
    perform pg_temp.igual((select count(*)::int from pg_proc where pronamespace = 'public'::regnamespace
      and proname in ('compra_registrar_gasto', 'compra_registrar_factura', 'compra_anular', 'compra_guardar_isr')
      and has_function_privilege('authenticated', oid, 'execute')), 4, 'las de la app');
    insert into cg_resultado values ('G9 permisos', null);
  exception when others then
    perform pg_temp.admin();
    insert into cg_resultado values ('G9 permisos', sqlerrm);
  end;
end $$;

-- G10. Un comprobante sale de un solo lugar, y cada gasto tiene uno vigente a la vez.
do $$
declare c purchase_receipts;
begin
  begin
    perform pg_temp.empezar(); perform pg_temp.dgii('nada');
    c := pg_temp.gasto();
    perform pg_temp.debe_fallar(format('update purchase_receipts set expense_id = null where id = %L', c.id), '%purchase_receipts_origen_check%');
    perform pg_temp.debe_fallar(format('update purchase_receipts set sale_id = (select id from sales limit 1) where id = %L', c.id), '%purchase_receipts_origen_check%');
    perform pg_temp.debe_fallar(format('insert into purchase_receipts (company_id, branch_id, expense_id, document, customer_name, rule, base, total, status, motivo, operated_on)
      select company_id, branch_id, expense_id, document, customer_name, rule, 1, 1, ''pendiente'', ''dgii'', operated_on from purchase_receipts where id = %L', c.id),
      '%purchase_receipts_un_gasto%');
    insert into cg_resultado values ('G10 un solo origen', null);
  exception when others then insert into cg_resultado values ('G10 un solo origen', sqlerrm);
  end;
end $$;

-- Ayudantes de las facturas.
insert into suppliers (id, company_id, name, rnc) values
  ('00000000-0000-0000-0000-00000000c501', '00000000-0000-0000-0000-0000000000aa', 'Suplidor Inventado', '402-0000001-2'),
  ('00000000-0000-0000-0000-00000000c502', '00000000-0000-0000-0000-0000000000aa', 'Suplidor Sin Cédula', null);
insert into products (id, company_id, branch_id, name, price, cost, stock) values
  ('00000000-0000-0000-0000-00000000c503', '00000000-0000-0000-0000-0000000000aa', '00000000-0000-0000-0000-0000000000b1', 'Prueba mesa', 5000, 0, 10),
  ('00000000-0000-0000-0000-00000000c504', '00000000-0000-0000-0000-0000000000aa', '00000000-0000-0000-0000-0000000000b1', 'Prueba regalía', 100, 0, 10);
-- Por defecto, un trabajo técnico de 5,000 a crédito, a pagar en 15 días.
create function pg_temp.sql_factura(p jsonb default '{}') returns text language sql as $$
  select format('select compra_registrar_factura(%L::uuid, %L::uuid, %L::date, %L, %L::date, %L, %L, %L, %L, %L, %L, %L::numeric, %L::jsonb, %L::boolean, %L::boolean, %L::numeric, %L::numeric, %L::boolean, %L, %L)',
    d->>'sucursal', d->>'suplidor', d->>'fecha', d->>'numero', d->>'vence', d->>'tipo', d->>'forma', d->>'notas', d->>'documento',
    d->>'concepto', d->>'descripcion', d->>'acordado', d->'items', d->>'exento', d->>'asumido', d->>'total', d->>'isr',
    d->>'contado', d->>'metodo', d->>'referencia')
  from (select jsonb_build_object('sucursal', '00000000-0000-0000-0000-0000000000b1', 'suplidor', '00000000-0000-0000-0000-00000000c501',
    'fecha', company_today('00000000-0000-0000-0000-0000000000aa'), 'numero', 'F-1', 'vence', company_today('00000000-0000-0000-0000-0000000000aa') + 15,
    'tipo', '02', 'forma', '04', 'notas', null, 'documento', null, 'concepto', 'tecnico', 'descripcion', 'Instalación de prueba',
    'acordado', 5000, 'items', '[]'::jsonb, 'exento', false, 'asumido', false, 'total', 5900, 'isr', 150,
    'contado', false, 'metodo', null, 'referencia', null) || p as d) x
$$;
create function pg_temp.factura(p jsonb default '{}') returns purchase_receipts language plpgsql as $$
declare v_id uuid;
begin
  execute pg_temp.sql_factura(p) into v_id;
  return pg_temp.recibo(v_id);
end $$;
-- «estado bienes+servicios+itbis=total retenido itbis/isr(tipo) pagado balance»
create function pg_temp.dice_factura(p uuid) returns text language sql as $$
  select format('%s %s+%s+%s=%s ret %s/%s(%s) pagado %s balance %s', status, subtotal_goods, subtotal_services, itbis_facturado, total,
                itbis_retenido, isr_retention_amount, coalesce(isr_retention_type, '-'), amount_paid, balance)
    from (select status, trim_scale(subtotal_goods) subtotal_goods, trim_scale(subtotal_services) subtotal_services, trim_scale(itbis_facturado) itbis_facturado,
                 trim_scale(total) total, trim_scale(itbis_retenido) itbis_retenido, trim_scale(isr_retention_amount) isr_retention_amount, isr_retention_type,
                 trim_scale(amount_paid) amount_paid, trim_scale(balance) balance from supplier_invoices where id = p) f
$$;
create function pg_temp.nota(p_recibo uuid) returns purchase_receipts language sql as $$
  select * from purchase_receipts where modifies_id = p_recibo
$$;
create function pg_temp.sql_anular(p_recibo uuid, p_motivo text default 'prueba') returns text language sql as $$
  select format('select compra_anular(%L::uuid, %L)', p_recibo, p_motivo)
$$;
create function pg_temp.sin_facturas() returns text language sql as $$
  select (select count(*) from supplier_invoices where company_id = '00000000-0000-0000-0000-0000000000aa') || ' '
      || (select count(*) from purchase_receipts where company_id = '00000000-0000-0000-0000-0000000000aa') || ' ' || pg_temp.gastados()
$$;

-- F1. A crédito: la factura queda debiendo lo que se le paga a la persona.
do $$
declare c purchase_receipts; hoy date := company_today('00000000-0000-0000-0000-0000000000aa');
begin
  begin
    perform pg_temp.empezar();
    c := pg_temp.factura();
    perform pg_temp.igual(pg_temp.dice(c), 'emitido/empresa 5000.00+900.00=5900.00 isr 150.00', 'comprobante');
    perform pg_temp.igual(row(c.expense_id, c.document, c.customer_name, c.due_on, c.payment_form, c.lines->0->>'nombre')::text,
      row(null, '40200000012', 'Suplidor Inventado', hoy + 15, '04', 'Instalación de prueba')::text, 'datos');
    perform pg_temp.igual(pg_temp.docs(c.id), '41:por_enviar', 'a la cola');
    perform pg_temp.igual(pg_temp.dice_factura(c.supplier_invoice_id),
      'pending 0+5000+900=5900 ret 900/150(04) pagado 0 balance 4850', 'la factura');
    perform pg_temp.igual((select row(ncf, invoice_number, due_date, expense_type, payment_form)::text from supplier_invoices where id = c.supplier_invoice_id),
      row(null, 'F-1', hoy + 15, '02', '04')::text, 'sin NCF suyo');
    -- Los demás conceptos, con su tipo de retención del 606. Un vehículo es un bien.
    c := pg_temp.factura('{"concepto":"matricula","tipo":"10"}');
    perform pg_temp.igual(pg_temp.dice_factura(c.supplier_invoice_id), 'pending 5000+0+900=5900 ret 900/150(04) pagado 0 balance 4850', 'vehículo');
    c := pg_temp.factura('{"concepto":"alquiler","tipo":"03","exento":true,"total":5000,"isr":750}');
    perform pg_temp.igual(pg_temp.dice_factura(c.supplier_invoice_id), 'pending 0+5000+0=5000 ret 0/750(01) pagado 0 balance 4250', 'alquiler');
    c := pg_temp.factura('{"concepto":"profesional","isr":750}');
    perform pg_temp.igual((select isr_retention_type from supplier_invoices where id = c.supplier_invoice_id), '02', 'profesional');
    c := pg_temp.factura('{"concepto":"bien","tipo":"09","isr":0}');
    perform pg_temp.igual(pg_temp.dice_factura(c.supplier_invoice_id), 'pending 5000+0+900=5900 ret 900/0(-) pagado 0 balance 5000', 'mercancía');
    -- Los abonos siguen, y no tocan el comprobante.
    perform register_supplier_payment(c.supplier_invoice_id, 5000, 'transfer', c.branch_id);
    perform pg_temp.igual((select status from supplier_invoices where id = c.supplier_invoice_id), 'paid', 'se paga');
    perform pg_temp.igual(pg_temp.dice(pg_temp.recibo(c.id)), pg_temp.dice(c), 'el comprobante no cambia');
    insert into cg_resultado values ('F1 a crédito', null);
  exception when others then insert into cg_resultado values ('F1 a crédito', sqlerrm);
  end;
end $$;

-- F2. Al contado: queda pagada con lo que recibió la persona.
do $$
declare c purchase_receipts;
begin
  begin
    perform pg_temp.empezar();
    c := pg_temp.factura('{"contado":true,"metodo":"transfer","referencia":"T-1","forma":"02","vence":null}');
    perform pg_temp.igual(pg_temp.dice_factura(c.supplier_invoice_id), 'paid 0+5000+900=5900 ret 900/150(04) pagado 4850 balance 0', 'pagada');
    perform pg_temp.igual((select row(amount, method, reference)::text from supplier_payments where invoice_id = c.supplier_invoice_id), '(4850.00,transfer,T-1)', 'el pago');
    perform pg_temp.igual(row(c.due_on, c.payment_form)::text, row(null, '02')::text, 'sin vencimiento');
    c := pg_temp.factura('{"contado":true,"metodo":"transfer","forma":"02","asumido":true,"total":6082.48,"isr":154.64}');
    perform pg_temp.igual((select amount_paid from supplier_invoices where id = c.supplier_invoice_id), 5000.00, 'ya le pagó completo');
    insert into cg_resultado values ('F2 al contado', null);
  exception when others then insert into cg_resultado values ('F2 al contado', sqlerrm);
  end;
end $$;

-- F3. Con productos: una línea por producto, y entran al inventario. La regalía entra, pero no va
-- en el comprobante, que no admite montos en cero.
do $$
declare c purchase_receipts;
        i jsonb := '[{"product_id":"00000000-0000-0000-0000-00000000c503","description":"Prueba mesa","quantity":3,"unit_cost":33.33,"itbis_amount":0},
                     {"product_id":"00000000-0000-0000-0000-00000000c504","description":"","quantity":2,"unit_cost":0,"itbis_amount":0},
                     {"description":"Flete","quantity":1,"unit_cost":100,"itbis_amount":0}]';
begin
  begin
    perform pg_temp.empezar();
    c := pg_temp.factura(jsonb_build_object('concepto', 'bien', 'tipo', '09', 'items', i, 'acordado', null, 'descripcion', null, 'total', 235.99, 'isr', 0));
    perform pg_temp.igual((select string_agg(concat_ws('|', l->>'nombre', l->>'base', l->>'itbis'), ' ; ' order by n) from jsonb_array_elements(c.lines) with ordinality x(l, n)),
      '3 × Prueba mesa|99.99|18.00 ; Flete|100.00|18.00', 'líneas');
    perform pg_temp.igual((select string_agg(description || ' ' || itbis_amount, ' ; ' order by unit_cost) from supplier_invoice_items where invoice_id = c.supplier_invoice_id),
      'Prueba regalía 0 ; Prueba mesa 18.00 ; Flete 18.00', 'los productos');
    perform pg_temp.igual((select string_agg(stock::int::text, ',' order by id) from products where id in ('00000000-0000-0000-0000-00000000c503', '00000000-0000-0000-0000-00000000c504')), '13,12', 'inventario');
    perform pg_temp.debe_fallar(pg_temp.sql_factura(jsonb_build_object('concepto', 'bien', 'tipo', '09', 'acordado', null, 'total', 0, 'isr', 0,
      'items', jsonb_build_array(i->1))), 'El monto tiene que ser mayor que cero%');
    perform pg_temp.debe_fallar(pg_temp.sql_factura(jsonb_build_object('items', i)), 'Un servicio no lleva productos%');
    insert into cg_resultado values ('F3 productos', null);
  exception when others then insert into cg_resultado values ('F3 productos', sqlerrm);
  end;
end $$;

-- F4. La cédula sale de la ficha del suplidor; si no la tiene, la escrita se guarda ahí.
do $$
declare c purchase_receipts; s uuid := '00000000-0000-0000-0000-00000000c502';
begin
  begin
    perform pg_temp.empezar();
    c := pg_temp.factura('{"documento":"001-0000001-7"}');
    perform pg_temp.igual(c.document, '40200000012', 'manda la ficha');
    perform pg_temp.debe_fallar(pg_temp.sql_factura(jsonb_build_object('suplidor', s)), 'Escribe una cédula válida.');
    perform pg_temp.debe_fallar(pg_temp.sql_factura(jsonb_build_object('suplidor', s, 'documento', '123')), 'Escribe una cédula válida.');
    perform pg_temp.igual((select rnc from suppliers where id = s), null::text, 'no se guarda una mala');
    c := pg_temp.factura(jsonb_build_object('suplidor', s, 'documento', '001-0000001-7'));
    perform pg_temp.igual(row(c.document, c.customer_name, (select rnc from suppliers where id = s))::text, '(00100000017,"Suplidor Sin Cédula",001-0000001-7)', 'queda en la ficha');
    update suppliers set rnc = null where id = s;
    insert into cg_resultado values ('F4 cédula del suplidor', null);
  exception when others then insert into cg_resultado values ('F4 cédula del suplidor', sqlerrm);
  end;
end $$;

-- F5. Lo que no vale no deja factura.
do $$
declare antes text; v_otro uuid;
begin
  begin
    perform pg_temp.empezar(); antes := pg_temp.sin_facturas();
    select id into v_otro from suppliers where company_id <> '00000000-0000-0000-0000-0000000000aa' limit 1;
    perform pg_temp.debe_fallar(pg_temp.sql_factura(jsonb_build_object('suplidor', v_otro)), 'Suplidor no encontrado.');
    perform pg_temp.debe_fallar(pg_temp.sql_factura('{"descripcion":null}'), 'Escribe qué fue lo que pagaste.');
    perform pg_temp.debe_fallar(pg_temp.sql_factura('{"total":5000}'), 'El cálculo cambió%');
    perform pg_temp.debe_fallar(pg_temp.sql_factura('{"contado":true,"metodo":"trueque"}'), 'Método de pago no válido.');
    perform pg_temp.dgii('si');
    perform pg_temp.debe_fallar(pg_temp.sql_factura(), 'Esta persona está registrada en la DGII%');
    perform pg_temp.dgii('no');
    perform pg_temp.permisos('{"payables":["view"],"expenses":["create"]}');
    perform pg_temp.cajero();
    perform pg_temp.debe_fallar(pg_temp.sql_factura(), 'Tu rol no permite registrar facturas%');
    perform pg_temp.permisos('{"payables":["create"]}');
    perform pg_temp.debe_fallar(pg_temp.sql_factura('{"sucursal":"169fe6bb-91fa-4633-8e43-5a45e410e2b0"}'), 'Tu rol no permite registrar facturas%');
    perform pg_temp.admin();
    update company_modules set enabled = false where company_id = '00000000-0000-0000-0000-0000000000aa' and module_key = 'payables';
    perform pg_temp.debe_fallar(pg_temp.sql_factura(), 'Cuentas por Pagar está desactivado%');
    update company_modules set enabled = true where company_id = '00000000-0000-0000-0000-0000000000aa' and module_key = 'payables';
    perform pg_temp.igual(pg_temp.sin_facturas(), antes, 'nada a medias');
    perform pg_temp.cajero();
    perform pg_temp.igual((pg_temp.factura()).status, 'emitido', 'con «crear»');
    perform pg_temp.admin();
    insert into cg_resultado values ('F5 inválido', null);
  exception when others then
    perform pg_temp.admin();
    update company_modules set enabled = true where company_id = '00000000-0000-0000-0000-0000000000aa' and module_key = 'payables';
    insert into cg_resultado values ('F5 inválido', sqlerrm);
  end;
end $$;

-- A1. Anular lo que la DGII no tiene (pendiente, rechazado o que no llegó a salir): se cancela, sin nota.
do $$
declare c purchase_receipts; e text;
begin
  begin
    perform pg_temp.empezar(); perform pg_temp.dgii('nada');
    c := pg_temp.gasto();
    perform compra_anular(c.id, '  Se registró dos veces ');
    perform pg_temp.igual(row((pg_temp.recibo(c.id)).status, (pg_temp.nota(c.id)).id)::text, row('cancelado', null)::text, 'pendiente');
    perform pg_temp.igual((select row(voided_at is not null, voided_by, voided_by_name is not null, void_reason)::text from expenses where id = c.expense_id),
      row(true, '92381752-13b2-4f43-8b09-612647754599'::uuid, true, 'Se registró dos veces')::text, 'el gasto');
    perform pg_temp.dgii('no');
    foreach e in array array['rechazado', 'error_datos', 'sin_cupo'] loop
      c := pg_temp.factura(); perform pg_temp.dgii_dice(c.id, e);
      perform compra_anular(c.id, 'prueba');
      perform pg_temp.igual(row((pg_temp.recibo(c.id)).status, (pg_temp.nota(c.id)).id)::text, row('cancelado', null)::text, e);
      perform pg_temp.igual((select void_reason from supplier_invoices where id = c.supplier_invoice_id), 'prueba', e || ', la factura');
      perform pg_temp.debe_fallar(format('select %s(%L)', case e when 'rechazado' then 'compra_reemitir' else 'compra_reintentar' end, c.id), 'Este comprobante está cancelado%');
    end loop;
    insert into cg_resultado values ('A1 sin nota', null);
  exception when others then insert into cg_resultado values ('A1 sin nota', sqlerrm);
  end;
end $$;

-- A2. Aceptado: la nota sale enseguida, por todo y con lo mismo retenido.
do $$
declare c purchase_receipts; n purchase_receipts;
begin
  begin
    perform pg_temp.empezar();
    c := pg_temp.gasto(); perform pg_temp.dgii_dice(c.id, 'aceptado');
    perform compra_anular(c.id, 'prueba');
    n := pg_temp.nota(c.id);
    perform pg_temp.igual(pg_temp.dice(n), 'emitido/empresa 5000.00+900.00=5900.00 isr 150.00', 'nota');
    perform pg_temp.igual(row(n.expense_id, n.sale_id, n.lines, n.concept, n.isr_rate, n.itbis_retenido, n.expense_type, n.payment_form, n.ncf ~ '^E34')::text,
      row(c.expense_id, null, c.lines, c.concept, c.isr_rate, c.itbis_retenido, c.expense_type, c.payment_form, true)::text, 'como el comprobante');
    perform pg_temp.igual(pg_temp.docs(n.id), '34:por_enviar', 'a la cola');
    perform pg_temp.igual((pg_temp.recibo(c.id)).status, 'emitido', 'el comprobante no cambia');
    c := pg_temp.factura(); perform pg_temp.dgii_dice(c.id, 'aceptado_condicional');
    perform compra_anular(c.id, 'prueba');
    perform pg_temp.igual(row((pg_temp.nota(c.id)).supplier_invoice_id, (pg_temp.nota(c.id)).status)::text, row(c.supplier_invoice_id, 'emitido')::text, 'de una factura');
    insert into cg_resultado values ('A2 aceptado', null);
  exception when others then insert into cg_resultado values ('A2 aceptado', sqlerrm);
  end;
end $$;

-- A3. En espera de la DGII: la nota espera; con el rechazo se cancelan los dos y nada queda vivo.
do $$
declare c purchase_receipts;
begin
  begin
    perform pg_temp.empezar();
    c := pg_temp.gasto(); perform compra_anular(c.id, 'prueba');
    perform pg_temp.igual((pg_temp.nota(c.id)).motivo, 'espera_original', 'espera');
    perform pg_temp.dgii_dice(c.id, 'aceptado');
    perform pg_temp.igual((pg_temp.nota(c.id)).status, 'emitido', 'aceptado');
    c := pg_temp.factura(); perform compra_anular(c.id, 'prueba');
    perform pg_temp.dgii_dice(c.id, 'rechazado');
    perform pg_temp.igual(row((pg_temp.recibo(c.id)).status, (pg_temp.nota(c.id)).status, (pg_temp.nota(c.id)).ncf)::text, row('cancelado', 'cancelado', null)::text, 'rechazado');
    perform pg_temp.igual((select void_reason from supplier_invoices where id = c.supplier_invoice_id), 'prueba', 'sigue anulada');
    insert into cg_resultado values ('A3 en espera', null);
  exception when others then insert into cg_resultado values ('A3 en espera', sqlerrm);
  end;
end $$;

-- A4. Emitido fuera: la nota también se hace fuera y se anota.
do $$
declare c purchase_receipts; hoy date := company_today('00000000-0000-0000-0000-0000000000aa');
begin
  begin
    perform pg_temp.empezar(); perform pg_temp.dgii('nada');
    c := pg_temp.gasto(); perform compra_anotar(c.id, 'E410000970001', hoy);
    perform compra_anular(c.id, 'prueba');
    perform pg_temp.igual((pg_temp.nota(c.id)).motivo, 'externo', 'por anotar');
    perform compra_anotar((pg_temp.nota(c.id)).id, 'E340000970001', hoy);
    perform pg_temp.igual((pg_temp.nota(c.id)).status, 'externo', 'anotada');
    insert into cg_resultado values ('A4 emitido fuera', null);
  exception when others then insert into cg_resultado values ('A4 emitido fuera', sqlerrm);
  end;
end $$;

-- A5. Una factura con pagos: primero se anulan los pagos.
do $$
declare c purchase_receipts;
begin
  begin
    perform pg_temp.empezar();
    c := pg_temp.factura('{"contado":true,"metodo":"transfer","forma":"02"}');
    perform pg_temp.debe_fallar(pg_temp.sql_anular(c.id), 'Esta factura tiene pagos: anúlalos primero.');
    perform pg_temp.igual((pg_temp.recibo(c.id)).status, 'emitido', 'no cambia');
    perform void_supplier_payment((select id from supplier_payments where invoice_id = c.supplier_invoice_id), 'prueba');
    perform compra_anular(c.id, 'prueba');
    perform pg_temp.igual((select voided_at is not null from supplier_invoices where id = c.supplier_invoice_id), true, 'sin pagos, sí');
    perform pg_temp.debe_fallar(format('select register_supplier_payment(%L, 100, ''transfer'', %L)', c.supplier_invoice_id, c.branch_id), 'Esta factura está anulada%');
    insert into cg_resultado values ('A5 con pagos', null);
  exception when others then insert into cg_resultado values ('A5 con pagos', sqlerrm);
  end;
end $$;

-- A6. Quién y qué se puede anular.
do $$
declare c purchase_receipts; s uuid;
begin
  begin
    perform pg_temp.empezar();
    c := pg_temp.gasto();
    perform pg_temp.debe_fallar(pg_temp.sql_anular(c.id, '  '), 'Escribe el motivo%');
    perform pg_temp.debe_fallar(pg_temp.sql_anular(c.id, null), 'Escribe el motivo%');
    perform pg_temp.permisos('{"expenses":["view","create","edit"],"payables":["delete"],"trade-in":["view","create","edit"]}');
    perform pg_temp.cajero();
    perform pg_temp.debe_fallar(pg_temp.sql_anular(c.id), 'Tu rol no permite anular%');
    perform pg_temp.permisos('{"expenses":["delete"]}');
    perform compra_anular(c.id, 'prueba');
    perform pg_temp.debe_fallar(pg_temp.sql_anular(c.id), 'Ya está anulado.');
    perform pg_temp.admin();
    perform pg_temp.debe_fallar(pg_temp.sql_anular('00000000-0000-0000-0000-00000000c5ff'), 'Comprobante no encontrado.');
    -- El de una venta se anula con la venta.
    c := pg_temp.gasto();
    select id into s from sales where company_id = c.company_id limit 1;
    update purchase_receipts set expense_id = null, sale_id = s where id = c.id;
    perform pg_temp.debe_fallar(pg_temp.sql_anular(c.id), '%se anula con la venta%');
    insert into cg_resultado values ('A6 quién anula', null);
  exception when others then
    perform pg_temp.admin();
    insert into cg_resultado values ('A6 quién anula', sqlerrm);
  end;
end $$;

-- A7. Lo anulado no se cambia, no se borra y no cuenta como gasto.
do $$
declare c purchase_receipts; f purchase_receipts; antes numeric; e text[] := '{}';
        hoy date := company_today('00000000-0000-0000-0000-0000000000aa');
begin
  begin
    perform pg_temp.empezar();
    -- El tablero del dueño mira a quien es administrador de la empresa.
    insert into profile_companies (profile_id, company_id, role)
    select '92381752-13b2-4f43-8b09-612647754599', '00000000-0000-0000-0000-0000000000aa', 'admin'
     where not exists (select 1 from profile_companies where profile_id = '92381752-13b2-4f43-8b09-612647754599' and company_id = '00000000-0000-0000-0000-0000000000aa');
    select d.expenses into antes from get_consolidated_dashboard() d where d.branch_id = '00000000-0000-0000-0000-0000000000b1';
    perform pg_temp.dgii('nada');
    c := pg_temp.gasto(); f := pg_temp.factura();
    perform pg_temp.igual((select d.expenses from get_consolidated_dashboard() d where d.branch_id = c.branch_id), antes + 5900, 'vigente cuenta');
    perform compra_anular(c.id, 'prueba'); perform compra_anular(f.id, 'prueba');
    perform pg_temp.igual((select d.expenses from get_consolidated_dashboard() d where d.branch_id = c.branch_id), antes, 'anulado no cuenta');
    set local role authenticated;
    begin update expenses set description = 'x' where id = c.expense_id; e := e || 'cambió'::text; exception when raise_exception then e := e || sqlerrm; end;
    begin delete from expenses where id = c.expense_id; e := e || 'borró'::text; exception when raise_exception then e := e || sqlerrm; end;
    begin delete from supplier_invoices where id = f.supplier_invoice_id; e := e || 'borró'::text; exception when raise_exception then e := e || sqlerrm; end;
    reset role;
    perform pg_temp.igual(e, array['Este gasto está anulado: ya no se puede cambiar.', 'Lo anulado queda como constancia: no se elimina.', 'Lo anulado queda como constancia: no se elimina.'], 'candado');
    perform pg_temp.debe_fallar(pg_temp.sql_gasto(jsonb_build_object('id', c.expense_id)), 'Este gasto está anulado.');
    insert into cg_resultado values ('A7 anulado', null);
  exception when others then
    reset role;
    insert into cg_resultado values ('A7 anulado', sqlerrm);
  end;
end $$;

-- R1. Pendiente que resultó contribuyente: vuelve a lo acordado y se puede editar para anotar su factura.
do $$
declare c purchase_receipts;
begin
  begin
    perform pg_temp.empezar(); perform pg_temp.dgii('nada');
    c := pg_temp.gasto('{"asumido":true,"total":6082.48,"isr":154.64}');
    perform pg_temp.igual(compra_resolver(c.id), 'pendiente', 'sigue sin responder');
    perform pg_temp.dgii('si');
    perform pg_temp.igual(compra_resolver(c.id), 'no_corresponde', 'contribuyente');
    c := pg_temp.recibo(c.id);
    perform pg_temp.igual(pg_temp.dice(c), 'no_corresponde 5000.00+0.00=5000.00 isr 0.00', 'comprobante');
    perform pg_temp.igual(c.lines->0, '{"nombre":"Reparación de prueba","acordado":5000,"base":5000,"itbis":0,"isr":0}'::jsonb, 'línea');
    perform pg_temp.igual(pg_temp.dice_gasto(c.expense_id), '5000 0 - 00100000017 02 01 f', 'el gasto');
    set local role authenticated;
    update expenses set ncf = 'B0199999951', amount = 5000 where id = c.expense_id;
    reset role;
    perform pg_temp.igual((select ncf from expenses where id = c.expense_id), 'B0199999951', 'editable');
    perform pg_temp.dgii('nada');
    c := pg_temp.factura('{"contado":true,"metodo":"transfer","forma":"02"}');
    perform pg_temp.dgii('si');
    perform compra_resolver(c.id);
    perform pg_temp.igual(pg_temp.dice_factura(c.supplier_invoice_id), 'partial 0+5000+0=5000 ret 0/0(-) pagado 4850 balance 150', 'falta lo que se le retuvo');
    perform pg_temp.dgii('nada');
    c := pg_temp.factura('{"concepto":"bien","tipo":"09","isr":0}');
    perform pg_temp.dgii('si');
    perform compra_resolver(c.id);
    perform pg_temp.igual(pg_temp.dice_factura(c.supplier_invoice_id), 'pending 5000+0+0=5000 ret 0/0(-) pagado 0 balance 5000', 'bienes');
    insert into cg_resultado values ('R1 contribuyente', null);
  exception when others then
    reset role;
    insert into cg_resultado values ('R1 contribuyente', sqlerrm);
  end;
end $$;

-- R4. La factura que dio el contribuyente se anota en la misma, con sus pagos y sus productos.
do $$
declare c purchase_receipts; otra uuid;
begin
  begin
    perform pg_temp.empezar(); perform pg_temp.dgii('nada');
    c := pg_temp.factura('{"contado":true,"metodo":"transfer","forma":"02"}');
    perform pg_temp.debe_fallar(format('select compra_anotar_factura(%L, ''B0100000951'', 5900, 900)', c.id), 'Solo se anota%');
    perform pg_temp.dgii('si');
    perform compra_resolver(c.id);
    perform pg_temp.debe_fallar(format('select compra_anotar_factura(%L, ''123'', 5900, 900)', c.id), 'El NCF no tiene un formato válido%');
    perform pg_temp.debe_fallar(format('select compra_anotar_factura(%L, null, 5900, 900)', c.id), 'El NCF no tiene un formato válido%');
    perform pg_temp.debe_fallar(format('select compra_anotar_factura(%L, ''B0100000951'', 4800, 0)', c.id), 'Ya le pagaste%');
    perform pg_temp.debe_fallar(format('select compra_anotar_factura(%L, ''B0100000951'', 5900, 5900)', c.id), 'Revisa el total%');
    perform pg_temp.debe_fallar(format('select compra_anotar_factura(%L, ''B0100000951'', 5900, -1)', c.id), 'Revisa el total%');
    perform pg_temp.debe_fallar(format('select compra_anotar_factura(%L, ''B0100000951'', null, 0)', c.id), 'Revisa el total%');
    perform compra_anotar_factura(c.id, ' b0100000951 ', 5900, 900);
    perform pg_temp.igual(pg_temp.dice_factura(c.supplier_invoice_id), 'partial 0+5000+900=5900 ret 0/0(-) pagado 4850 balance 1050', 'con su factura');
    perform pg_temp.igual((select ncf from supplier_invoices where id = c.supplier_invoice_id), 'B0100000951', 'NCF');
    -- Se corrige, y la que ya estaba pagada queda pagada.
    perform compra_anotar_factura(c.id, 'B0100000952', 4850, 0);
    perform pg_temp.igual(pg_temp.dice_factura(c.supplier_invoice_id), 'paid 0+4850+0=4850 ret 0/0(-) pagado 4850 balance 0', 'corregida');
    -- El mismo NCF dos veces, no; y los bienes siguen siendo bienes.
    perform pg_temp.dgii('nada');
    c := pg_temp.factura('{"concepto":"bien","tipo":"09","isr":0}');
    perform pg_temp.dgii('si'); perform compra_resolver(c.id);
    perform pg_temp.debe_fallar(format('select compra_anotar_factura(%L, ''B0100000952'', 5900, 900)', c.id), 'Ya existe una factura con ese NCF%');
    perform compra_anotar_factura(c.id, 'B0100000953', 5900, 900);
    perform pg_temp.igual(pg_temp.dice_factura(c.supplier_invoice_id), 'pending 5000+0+900=5900 ret 0/0(-) pagado 0 balance 5900', 'bienes');
    perform pg_temp.permisos('{"payables":["view","create"]}'); perform pg_temp.cajero();
    perform pg_temp.debe_fallar(format('select compra_anotar_factura(%L, ''B0100000954'', 5900, 900)', c.id), 'Tu rol no permite%');
    perform pg_temp.admin();
    -- Un gasto se edita: por aquí no.
    perform pg_temp.dgii('nada'); c := pg_temp.gasto(); perform pg_temp.dgii('si'); perform compra_resolver(c.id);
    perform pg_temp.debe_fallar(format('select compra_anotar_factura(%L, ''B0100000955'', 5900, 900)', c.id), 'Solo se anota%');
    insert into cg_resultado values ('R4 anotar su factura', null);
  exception when others then
    perform pg_temp.admin();
    insert into cg_resultado values ('R4 anotar su factura', sqlerrm);
  end;
end $$;

-- R5. Con un comprobante vigente, a mano tampoco se toca lo pagado: así no se salta «anula primero sus pagos».
do $$
declare c purchase_receipts;
begin
  begin
    perform pg_temp.empezar();
    c := pg_temp.factura('{"contado":true,"metodo":"transfer","forma":"02"}');
    set local role authenticated;
    perform pg_temp.debe_fallar(format('update supplier_invoices set amount_paid = 0 where id = %L', c.supplier_invoice_id), 'Tiene un comprobante de compra%');
    perform pg_temp.debe_fallar(format('update supplier_invoices set status = ''pending'' where id = %L', c.supplier_invoice_id), 'Tiene un comprobante de compra%');
    update supplier_invoices set notes = 'Otra nota' where id = c.supplier_invoice_id;
    -- La factura de siempre, sin comprobante de compra, sigue igual.
    perform create_supplier_invoice(p_supplier_id => '00000000-0000-0000-0000-00000000c501', p_issue_date => company_today(c.company_id),
      p_branch_id => c.branch_id, p_subtotal_goods => 100, p_initial_payment => 40, p_initial_method => 'transfer', p_initial_reference => 'T-9');
    reset role;
    perform pg_temp.igual((select notes from supplier_invoices where id = c.supplier_invoice_id), 'Otra nota', 'las notas sí');
    perform pg_temp.igual((select row(total, amount_paid, status)::text from supplier_invoices where supplier_id = '00000000-0000-0000-0000-00000000c501' and total = 100),
      '(100,40,partial)', 'la factura de siempre');
    insert into cg_resultado values ('R5 lo pagado', null);
  exception when others then
    reset role;
    insert into cg_resultado values ('R5 lo pagado', sqlerrm);
  end;
end $$;

-- R2. Al reemitir, la factura toma la ficha del suplidor. El gasto no tiene ficha: no cambia.
do $$
declare c purchase_receipts; s uuid := '00000000-0000-0000-0000-00000000c501';
begin
  begin
    perform pg_temp.empezar();
    c := pg_temp.factura(); perform pg_temp.dgii_dice(c.id, 'rechazado');
    update suppliers set name = 'Suplidor Corregido', rnc = '001-0000001-7' where id = s;
    perform compra_reemitir(c.id);
    perform pg_temp.igual((select row(document, customer_name)::text from purchase_receipts where id = c.id), '(00100000017,"Suplidor Corregido")', 'factura');
    update suppliers set name = 'Suplidor Inventado', rnc = '402-0000001-2' where id = s;
    c := pg_temp.gasto(); perform pg_temp.dgii_dice(c.id, 'rechazado');
    perform compra_reemitir(c.id);
    perform pg_temp.igual((select row(document, customer_name)::text from purchase_receipts where id = c.id), '(00100000017,"Persona Inventada")', 'gasto');
    insert into cg_resultado values ('R2 reemitir', null);
  exception when others then insert into cg_resultado values ('R2 reemitir', sqlerrm);
  end;
end $$;

-- R3. Cada quien resuelve lo de su sección.
do $$
declare g purchase_receipts; f purchase_receipts; hoy date := company_today('00000000-0000-0000-0000-0000000000aa');
begin
  begin
    perform pg_temp.empezar(); perform pg_temp.dgii('nada');
    g := pg_temp.gasto(); f := pg_temp.factura();
    perform pg_temp.dgii('no');
    perform pg_temp.permisos('{"trade-in":["view","create","edit"]}');
    perform pg_temp.cajero();
    perform pg_temp.debe_fallar(format('select compra_resolver(%L)', g.id), 'Tu rol no permite resolver%');
    perform pg_temp.debe_fallar(format('select compra_anotar(%L, ''E410000970009'', %L)', f.id, hoy), 'Tu rol no permite resolver%');
    perform pg_temp.permisos('{"expenses":["edit"]}');
    perform pg_temp.igual(compra_resolver(g.id), 'emitido', 'gasto');
    perform pg_temp.debe_fallar(format('select compra_resolver(%L)', f.id), 'Tu rol no permite resolver%');
    perform pg_temp.permisos('{"payables":["edit"]}');
    perform pg_temp.igual(compra_resolver(f.id), 'emitido', 'factura');
    perform pg_temp.admin();
    insert into cg_resultado values ('R3 permisos', null);
  exception when others then
    perform pg_temp.admin();
    insert into cg_resultado values ('R3 permisos', sqlerrm);
  end;
end $$;

-- FIN: el conteo cambia al agregar casos.
do $$
declare f text;
begin
  select string_agg(caso || ': ' || error, ' | ' order by caso) into f from cg_resultado where error is not null;
  if f is not null then raise exception 'FALLAN: %', f; end if;
  if (select count(*) from cg_resultado) <> 27 then raise exception 'corrieron % casos de 27', (select count(*) from cg_resultado); end if;
end $$;

select 'ok';
