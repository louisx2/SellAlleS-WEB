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
  select concat_ws(' ', amount, itbis_amount, coalesce(ncf, '-'), rnc, expense_type, payment_form, is_goods) from expenses where id = p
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
    perform pg_temp.igual(pg_temp.dice_gasto(c.expense_id), '5900.00 900.00 - 00100000017 02 01 f', 'el gasto, sin NCF');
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
    perform pg_temp.igual(pg_temp.dice_gasto(c.expense_id), '5900.00 900.00 - 00100000017 02 01 f', 'el gasto');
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
    perform pg_temp.igual(pg_temp.dice_gasto(g), '5900.00 900.00 - 00100000017 02 01 f', 'con lo nuevo');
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
      and proname in ('compra_registrar_gasto', 'compra_guardar_isr') and has_function_privilege('authenticated', oid, 'execute')), 2, 'las de la app');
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

-- FIN: el conteo cambia al agregar casos.
do $$
declare f text;
begin
  select string_agg(caso || ': ' || error, ' | ' order by caso) into f from cg_resultado where error is not null;
  if f is not null then raise exception 'FALLAN: %', f; end if;
  if (select count(*) from cg_resultado) <> 10 then raise exception 'corrieron % casos de 10', (select count(*) from cg_resultado); end if;
end $$;

select 'ok';
