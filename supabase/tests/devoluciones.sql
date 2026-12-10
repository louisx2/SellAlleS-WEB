-- Pruebas de la devolución parcial (4C). NO es una migración: se corre contra
-- producción dentro de una transacción que se revierte, después del SQL de las
-- migraciones de la 4C que falten:
--
--   begin; <migraciones 4C> <este archivo> rollback;
--
-- Cada caso corre en su propio bloque y anota si pasó; al final, si alguno falló, se
-- detiene con la lista. Datos con UUID fijos (…f4XX) en la empresa demo (e-CF activo
-- en TesteCF), sucursal Principal (…0b1).

select set_config('request.jwt.claims', '{"sub":"92381752-13b2-4f43-8b09-612647754599","role":"authenticated"}', true);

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

-- Venta de contado de una línea (producto de prueba, 2 unidades a 100, sin ITBIS).
create function pg_temp.venta() returns uuid
language plpgsql as $$
declare v_id uuid;
begin
  select s.id into v_id from create_sale_with_items(
    jsonb_build_object(
      'branch_id', '00000000-0000-0000-0000-0000000000b1', 'customer_id', '00000000-0000-0000-0000-00000000f4a1',
      'subtotal', 200, 'itbis_amount', 0, 'total', 200, 'itbis_included', false,
      'payment_method', 'cash', 'payment_status', 'paid',
      'amount_paid', 200, 'ncf_requested', false),
    jsonb_build_array(jsonb_build_object(
      'product_id', '00000000-0000-0000-0000-00000000f4a3', 'product_name', 'Prueba devolución', 'quantity', 2,
      'price', 100, 'itbis', false, 'unit', 'und'))) s;
  return v_id;
end $$;

-- Pone a mano el NCF de la venta (el e-NCF necesita la marca de reemisión). Con e-CF
-- activo toda venta de la demo sale con su documento por_enviar: se borra.
create function pg_temp.con_ncf(p_sale uuid, p_ncf text) returns void
language plpgsql as $$
begin
  delete from ecf_documentos where sale_id = p_sale;
  perform set_config('sellalles.reemitiendo_ecf', 'on', true);
  update sales set ncf = p_ncf where id = p_sale;
  perform set_config('sellalles.reemitiendo_ecf', '', true);
end $$;

-- Documento e-CF de la venta en el estado dado.
create function pg_temp.ecf_de(p_sale uuid, p_encf text, p_estado text) returns void
language sql as $$
  insert into ecf_documentos (company_id, branch_id, sale_id, tipo_ecf, encf, ambiente, estado)
  values ('00000000-0000-0000-0000-0000000000aa', '00000000-0000-0000-0000-0000000000b1', p_sale, 32, p_encf, 'TesteCF', p_estado)
$$;

-- Nota de crédito mínima de la venta, del tipo dado (sin NCF, para no encolar e-CF).
create function pg_temp.nota(p_sale uuid, p_kind text, p_items jsonb default null, p_propina numeric default null)
returns void language plpgsql as $$
begin
  insert into credit_notes (company_id, branch_id, sale_id, subtotal, itbis_amount, total, refund_method, reason, kind, items, propina_legal)
  values ('00000000-0000-0000-0000-0000000000aa', '00000000-0000-0000-0000-0000000000b1', p_sale, 1, 0, 1, 'cash', 'prueba', p_kind, p_items, p_propina);
end $$;

create temp table dev_resultado (caso text, error text);

insert into customers (id, company_id, name) values
  ('00000000-0000-0000-0000-00000000f4a1', '00000000-0000-0000-0000-0000000000aa', 'Prueba devolución');
insert into products (id, company_id, branch_id, name, price, cost, stock) values
  ('00000000-0000-0000-0000-00000000f4a3', '00000000-0000-0000-0000-0000000000aa', '00000000-0000-0000-0000-0000000000b1', 'Prueba devolución', 100, 60, 50);

-- (subtotal, itbis, propina, total) de _totales_nota como texto, para comparar.
create function pg_temp.tot(p_lineas jsonb, p_incluido boolean, p_propina boolean, p_prop_incluida boolean)
returns text language sql as $$
  select concat_ws(', ', t.subtotal::numeric(12,2), t.itbis::numeric(12,2), t.propina::numeric(12,2), t.total::numeric(12,2))
    from _totales_nota(p_lineas, p_incluido, p_propina, p_prop_incluida) t
$$;

-- E1. Totales de la nota (mismos números que totalesConPropina en Node).
do $$
declare l1 jsonb := '[{"bruto":300,"itbis":true},{"bruto":60,"itbis":false}]';
begin
  begin
    perform pg_temp.igual(pg_temp.tot(l1, false, false, false), '360.00, 54.00, 0.00, 414.00', 'sin propina');
    perform pg_temp.igual(pg_temp.tot(l1, false, true, false), '360.00, 54.00, 36.00, 450.00', 'propina encima');
    perform pg_temp.igual(pg_temp.tot('[{"bruto":354,"itbis":true}]', true, true, false), '300.00, 54.00, 30.00, 384.00', 'ITBIS incluido y propina encima');
    perform pg_temp.igual(pg_temp.tot('[{"bruto":384,"itbis":true},{"bruto":55,"itbis":false}]', true, true, true), '350.00, 54.00, 35.00, 439.00', 'propina incluida');
    perform pg_temp.igual(pg_temp.tot('[{"bruto":99.99,"itbis":true}]', false, true, false), '99.99, 18.00, 10.00, 127.99', 'centavos');
    perform pg_temp.igual(pg_temp.tot('[{"bruto":354,"itbis":true}]', true, false, false), '300.00, 54.00, 0.00, 354.00', 'ITBIS incluido sin propina');
    insert into dev_resultado values ('E1 totales', null);
  exception when others then
    insert into dev_resultado values ('E1 totales', sqlerrm);
  end;
end $$;

-- E2. Restricciones de credit_notes.
do $$
declare s uuid; s2 uuid;
begin
  begin
    s := pg_temp.venta();
    perform pg_temp.nota(s, 'anulacion');
    perform pg_temp.debe_fallar(format('select pg_temp.nota(%L, ''anulacion'')', s), '%credit_notes_una_entera_por_venta%');
    s2 := pg_temp.venta();
    perform pg_temp.nota(s2, 'devolucion', '[]'::jsonb);
    perform pg_temp.nota(s2, 'devolucion', '[]'::jsonb);
    perform pg_temp.igual((select count(*)::int from credit_notes where sale_id = s2), 2, 'dos devoluciones de la misma venta');
    perform pg_temp.debe_fallar(format('select pg_temp.nota(%L, ''devolucion'', null)', s2), '%credit_notes_devolucion_con_items%');
    perform pg_temp.debe_fallar(format('select pg_temp.nota(%L, ''anulacion'', null, 1)', pg_temp.venta()), '%credit_notes_propina_solo_devolucion%');
    insert into dev_resultado values ('E2 restricciones', null);
  exception when others then
    insert into dev_resultado values ('E2 restricciones', sqlerrm);
  end;
end $$;

-- E3. Protección de lo devuelto.
do $$
declare s uuid;
begin
  begin
    s := pg_temp.venta();
    perform pg_temp.igual((select returned_quantity from sale_items where sale_id = s), 0::numeric, 'línea nace en 0');
    perform pg_temp.igual((select returned_total + returned_subtotal + returned_itbis + returned_propina from sales where id = s), 0::numeric, 'venta nace en 0');
    perform pg_temp.debe_fallar(format('update sale_items set returned_quantity = 1 where sale_id = %L', s), '%solo lo cambia «Devolver artículos»%');
    perform pg_temp.debe_fallar(format('update sales set returned_total = 1 where id = %L', s), '%solo lo cambia «Devolver artículos»%');
    perform pg_temp.debe_fallar(format(
      'insert into sale_items (sale_id, product_id, product_name, quantity, price, returned_quantity) select %L, product_id, product_name, quantity, price, 1 from sale_items where sale_id = %L limit 1', s, s),
      '%solo lo cambia «Devolver artículos»%');
    perform set_config('sellalles.devolviendo', 'on', true);
    update sale_items set returned_quantity = 1 where sale_id = s;
    update sales set returned_total = 100 where id = s;
    perform set_config('sellalles.devolviendo', '', true);
    perform pg_temp.igual((select returned_quantity from sale_items where sale_id = s), 1::numeric, 'cambio con la marca');
    insert into dev_resultado values ('E3 protección', null);
  exception when others then
    insert into dev_resultado values ('E3 protección', sqlerrm);
  end;
end $$;

-- E4. Permisos: el helper no lo llama nadie desde la API.
do $$
begin
  begin
    perform pg_temp.igual(has_function_privilege('authenticated', 'public._totales_nota(jsonb,boolean,boolean,boolean)', 'execute'), false, 'authenticated');
    perform pg_temp.igual(has_function_privilege('anon', 'public._totales_nota(jsonb,boolean,boolean,boolean)', 'execute'), false, 'anon');
    insert into dev_resultado values ('E4 permisos', null);
  exception when others then
    insert into dev_resultado values ('E4 permisos', sqlerrm);
  end;
end $$;

do $$
declare f text;
begin
  select string_agg(caso || ': ' || error, ' | ' order by caso) into f from dev_resultado where error is not null;
  if f is not null then raise exception 'FALLAN: %', f; end if;
  if (select count(*) from dev_resultado) <> 4 then raise exception 'corrieron % casos de 4', (select count(*) from dev_resultado); end if;
end $$;

select 'ok';
