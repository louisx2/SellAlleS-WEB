-- Pruebas de la devolución parcial (4C). NO es una migración: se corre contra
-- producción dentro de una transacción que se revierte, después del SQL de las
-- migraciones de la 4C que falten:
--
--   begin; <migraciones 4C> <este archivo> rollback;
--
-- Cada caso corre en su propio bloque y anota si pasó; al final, si alguno falló, se
-- detiene con la lista. Datos con UUID fijos (…f4XX) en la empresa demo (e-CF activo
-- en TesteCF), sucursal Principal (…0b1).
--
-- V18–V21: el 10 % por línea (Hotel, entrega 3, Task A3, 20261226110000).
-- E1–E4: la estructura (Task 1). V1–V17: devolver artículos (Task 2): la nota, lo
-- que queda, los centavos entre notas (V6, V15, V16), los decimales (V5, V17), el
-- comprobante, el dinero y el inventario. K1–K2: los reportes de la base en neto (Task 3): el consolidado de hoy y
-- su ganancia.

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

-- ============================================================================
-- V1–V17: devolver artículos (Task 2)
-- ============================================================================

-- Productos de prueba: Camisa 500 con ITBIS (stock 10), Libra 120 exenta (stock 20),
-- Plato 99.99 con ITBIS (sin existencias), Galletas con su Paquete de 12 (stock 30).
insert into products (id, company_id, branch_id, name, price, cost, stock, itbis, unit, tracks_stock) values
  ('00000000-0000-0000-0000-00000000f4b1', '00000000-0000-0000-0000-0000000000aa', '00000000-0000-0000-0000-0000000000b1', 'Camisa prueba', 500, 300, 10, true, 'und', true),
  ('00000000-0000-0000-0000-00000000f4b2', '00000000-0000-0000-0000-0000000000aa', '00000000-0000-0000-0000-0000000000b1', 'Libra prueba', 120, 80, 20, false, 'lb', true),
  ('00000000-0000-0000-0000-00000000f4b3', '00000000-0000-0000-0000-0000000000aa', '00000000-0000-0000-0000-0000000000b1', 'Plato prueba', 99.99, 40, 0, true, 'und', false),
  ('00000000-0000-0000-0000-00000000f4b4', '00000000-0000-0000-0000-0000000000aa', '00000000-0000-0000-0000-0000000000b1', 'Galletas prueba', 15, 10, 30, false, 'und', true);
insert into product_presentations (id, product_id, name, units, price) values
  ('00000000-0000-0000-0000-00000000f4b5', '00000000-0000-0000-0000-00000000f4b4', 'Paquete', 12, 160);
-- Serie B: una secuencia B04 propia de la prueba (la demo solo tiene las electrónicas).
insert into ncf_sequences (company_id, tipo, prefix, range_from, range_to, current_val, active, electronica)
values ('00000000-0000-0000-0000-0000000000aa', 'nota_credito', 'B04', 1, 100, 1, true, false);
-- El cajero cc56c633 entra a la demo (sin permiso de administrador).
insert into profile_companies (profile_id, company_id, role)
select 'cc56c633-4b6c-4a8e-a7e8-6ee3a1934566', '00000000-0000-0000-0000-0000000000aa', 'cashier'
 where not exists (select 1 from profile_companies where profile_id = 'cc56c633-4b6c-4a8e-a7e8-6ee3a1934566' and company_id = '00000000-0000-0000-0000-0000000000aa');
update profiles set company_id = '00000000-0000-0000-0000-0000000000aa' where id = 'cc56c633-4b6c-4a8e-a7e8-6ee3a1934566';

-- Ventas que un caso deja para otro (V1 → V2 y V4).
create temp table dev_venta (caso text primary key, id uuid);

-- Una línea de venta.
create function pg_temp.art(p_product uuid, p_nombre text, p_cant numeric, p_precio numeric, p_itbis boolean,
                            p_custom numeric default null) returns jsonb
language sql as $$
  select jsonb_build_object('product_id', p_product, 'product_name', p_nombre, 'quantity', p_cant,
                            'price', p_precio, 'custom_price', p_custom, 'itbis', p_itbis, 'unit', 'und')
$$;

-- Venta de la sucursal demo con las líneas y los montos dados. p_metodo 'credit' = a crédito.
create function pg_temp.vender(p_items jsonb, p_subtotal numeric, p_itbis numeric, p_total numeric,
                               p_metodo text default 'cash') returns uuid
language plpgsql as $$
declare v_id uuid;
begin
  select s.id into v_id from create_sale_with_items(
    jsonb_build_object(
      'branch_id', '00000000-0000-0000-0000-0000000000b1', 'customer_id', '00000000-0000-0000-0000-00000000f4a1',
      'subtotal', p_subtotal, 'itbis_amount', p_itbis, 'total', p_total, 'itbis_included', false,
      'payment_method', p_metodo,
      'payment_status', case when p_metodo = 'credit' then 'credit' else 'paid' end,
      'amount_paid', case when p_metodo = 'credit' then 0 else p_total end, 'ncf_requested', false),
    p_items) s;
  return v_id;
end $$;

-- Deja la E32 que la venta recibió sola en el estado dado (aceptado si no se dice).
create function pg_temp.e32(p_sale uuid, p_estado text default 'aceptado') returns text
language plpgsql as $$
declare v_ncf text;
begin
  select ncf into v_ncf from sales where id = p_sale;
  delete from ecf_documentos where sale_id = p_sale;
  perform pg_temp.ecf_de(p_sale, v_ncf, p_estado);
  return v_ncf;
end $$;

-- [{sale_item_id, quantity}] con la línea n de la venta (por id) y la cantidad dada.
create function pg_temp.linea_de(p_sale uuid, p_cant numeric, p_n int default 1) returns jsonb
language sql as $$
  select jsonb_build_array(jsonb_build_object('sale_item_id', id, 'quantity', p_cant))
    from sale_items where sale_id = p_sale order by id offset p_n - 1 limit 1
$$;

-- Devolver con motivo de prueba.
create function pg_temp.devolver(p_sale uuid, p_lineas jsonb, p_metodo text default null, p_motivo text default 'Prueba')
returns jsonb language plpgsql as $$
begin
  return devolver_articulos(p_sale, p_lineas, p_metodo, p_motivo);
end $$;

create function pg_temp.stock(p_product uuid) returns numeric
language sql as $$ select stock from products where id = p_product $$;

-- La nota cuadra con sus propias líneas (lo que revisa el e-CF): sus totales de
-- _totales_nota, con la regla de la venta, quedan a ±1 centavo de lo guardado.
create function pg_temp.nota_cuadra(p_note uuid) returns void
language plpgsql as $$
declare n credit_notes%rowtype; s sales%rowtype; v_suma numeric; t record;
begin
  select * into n from credit_notes where id = p_note;
  select * into s from sales where id = n.sale_id;
  select coalesce(sum(quantity * coalesce(custom_price, price)), 0) into v_suma from sale_items where sale_id = s.id;
  select * into t from _totales_nota(
    (select jsonb_agg(jsonb_build_object('bruto', (i->>'precio')::numeric * (i->>'cantidad')::numeric,
                                         'itbis', (i->>'itbis')::boolean))
       from jsonb_array_elements(n.items) i),
    s.itbis_included, s.propina_legal > 0,
    s.itbis_included and s.propina_legal > 0 and abs(v_suma - s.total) <= 0.01);
  if abs(t.itbis - n.itbis_amount) > 0.01 or abs(t.propina - coalesce(n.propina_legal, 0)) > 0.01
     or abs(t.total - n.total) > 0.01 then
    raise exception 'la nota % no cuadra con sus líneas: dan ITBIS %, propina %, total %; guarda %, %, %',
      n.ncf, t.itbis, t.propina, t.total, n.itbis_amount, n.propina_legal, n.total;
  end if;
end $$;

-- V1. Parcial con e-CF aceptado: 1 de 3 camisas, ITBIS aparte, por transferencia.
do $$
declare s uuid; e32 text; r jsonb; n credit_notes%rowtype; v_stock numeric;
begin
  begin
    s := pg_temp.vender(jsonb_build_array(pg_temp.art('00000000-0000-0000-0000-00000000f4b1', 'Camisa prueba', 3, 500, true)), 1500, 270, 1770);
    e32 := pg_temp.e32(s);
    v_stock := pg_temp.stock('00000000-0000-0000-0000-00000000f4b1');
    r := pg_temp.devolver(s, pg_temp.linea_de(s, 1), 'transfer');
    select * into n from credit_notes where id = (r->>'credit_note_id')::uuid;
    perform pg_temp.igual(n.kind, 'devolucion', 'tipo de la nota');
    perform pg_temp.igual(n.total, 590::numeric, 'total de la nota');
    perform pg_temp.igual(n.itbis_amount, 90::numeric, 'ITBIS de la nota');
    perform pg_temp.igual(n.subtotal, 500::numeric, 'subtotal de la nota');
    perform pg_temp.igual(n.propina_legal, 0::numeric, 'propina de la nota');
    perform pg_temp.igual(n.ncf like 'E34%', true, 'E34 asignada');
    perform pg_temp.igual(n.ncf_modified, e32, 'NCF que modifica');
    perform pg_temp.igual(n.refund_method, 'transfer', 'método');
    perform pg_temp.igual(n.reason, 'Prueba', 'motivo');
    perform pg_temp.igual(jsonb_array_length(n.items), 1, 'una línea');
    perform pg_temp.igual((n.items->0->>'precio')::numeric, 500::numeric, 'precio de la línea');
    perform pg_temp.igual(n.items->0->>'nombre', 'Camisa prueba × 1', 'nombre de la línea');
    perform pg_temp.igual((n.items->0->>'cantidad')::numeric, 1::numeric, 'cantidad de la línea');
    perform pg_temp.igual((n.items->0->>'itbis')::boolean, true, 'línea gravada');
    perform pg_temp.igual((select row(tipo_ecf, estado)::text from ecf_documentos where credit_note_id = n.id),
                          row(34, 'por_enviar')::text, 'E34 encolada');
    perform pg_temp.igual((select returned_quantity from sale_items where sale_id = s), 1::numeric, 'devuelto de la línea');
    perform pg_temp.igual((select returned_total from sales where id = s), 590::numeric, 'devuelto de la venta');
    perform pg_temp.igual((select cancelled_at from sales where id = s), null::timestamptz, 'la venta sigue viva');
    perform pg_temp.igual(pg_temp.stock('00000000-0000-0000-0000-00000000f4b1'), v_stock + 1, 'stock');
    perform pg_temp.igual((r->>'venta_en_cero')::boolean, false, 'no queda en cero');
    perform pg_temp.igual((r->>'total')::numeric, 590::numeric, 'total devuelto por la RPC');
    insert into dev_venta values ('V1', s);
    insert into dev_resultado values ('V1 parcial con e-CF', null);
  exception when others then
    insert into dev_resultado values ('V1 parcial con e-CF', sqlerrm);
  end;
end $$;

-- V2. Lo que queda: las otras 2 camisas de V1 dejan la venta en cero.
do $$
declare s uuid; r jsonb;
begin
  begin
    s := (select id from dev_venta where caso = 'V1');
    r := pg_temp.devolver(s, pg_temp.linea_de(s, 2), 'card');
    perform pg_temp.igual((r->>'total')::numeric, 1180::numeric, 'total de la segunda nota');
    perform pg_temp.igual((r->>'venta_en_cero')::boolean, true, 'queda en cero');
    perform pg_temp.igual((select sum(total) from credit_notes where sale_id = s), 1770::numeric, 'suma de las notas');
    perform pg_temp.igual((select returned_quantity from sale_items where sale_id = s), 3::numeric, 'devuelto de la línea');
    perform pg_temp.igual((select row(returned_total, returned_subtotal, returned_itbis, returned_propina)::text from sales where id = s),
                          row(1770.00, 1500.00, 270.00, 0.00)::text, 'devuelto de la venta');
    perform pg_temp.debe_fallar(format('select pg_temp.devolver(%L, pg_temp.linea_de(%L, 0.01))', s, s),
                                '%pasa de lo que queda por devolver%');
    insert into dev_resultado values ('V2 lo que queda', null);
  exception when others then
    insert into dev_resultado values ('V2 lo que queda', sqlerrm);
  end;
end $$;

-- V3. Todo de una vez: la nota es la factura entera y la venta sigue viva.
do $$
declare s uuid; r jsonb;
begin
  begin
    s := pg_temp.vender(jsonb_build_array(pg_temp.art('00000000-0000-0000-0000-00000000f4b1', 'Camisa prueba', 1, 500, true)), 500, 90, 590);
    perform pg_temp.e32(s);
    r := pg_temp.devolver(s, pg_temp.linea_de(s, 1), 'card');
    perform pg_temp.igual((r->>'total')::numeric, 590::numeric, 'total de la nota');
    perform pg_temp.igual((r->>'venta_en_cero')::boolean, true, 'queda en cero');
    perform pg_temp.igual((select cancelled_at from sales where id = s), null::timestamptz, 'la venta sigue viva');
    insert into dev_resultado values ('V3 todo de una vez', null);
  exception when others then
    insert into dev_resultado values ('V3 todo de una vez', sqlerrm);
  end;
end $$;

-- V4. Anular: no con devoluciones; sin ellas, como hoy; y lo anulado no se devuelve.
do $$
declare s uuid; r jsonb;
begin
  begin
    s := (select id from dev_venta where caso = 'V1');
    perform pg_temp.debe_fallar(format('select annul_sale(%L, ''prueba'', ''card'')', s), '%Esta venta tiene devoluciones%');
    s := pg_temp.vender(jsonb_build_array(pg_temp.art('00000000-0000-0000-0000-00000000f4b1', 'Camisa prueba', 1, 500, true)), 500, 90, 590);
    perform pg_temp.e32(s);
    r := annul_sale(s, 'prueba', 'card');
    perform pg_temp.igual((r->>'total')::numeric, 590::numeric, 'total de la anulación');
    perform pg_temp.igual((select kind from credit_notes where sale_id = s), 'anulacion', 'nota de anulación');
    perform pg_temp.igual((select cancelled_at is not null from sales where id = s), true, 'venta anulada');
    perform pg_temp.debe_fallar(format('select pg_temp.devolver(%L, pg_temp.linea_de(%L, 1))', s, s), '%está anulada%');
    insert into dev_resultado values ('V4 anular', null);
  exception when others then
    insert into dev_resultado values ('V4 anular', sqlerrm);
  end;
end $$;

-- V5. Precio puesto a mano y decimales: 2.5 libras a 100.
do $$
declare s uuid; r jsonb; v_stock numeric;
begin
  begin
    s := pg_temp.vender(jsonb_build_array(pg_temp.art('00000000-0000-0000-0000-00000000f4b2', 'Libra prueba', 2.5, 120, false, 100)), 250, 0, 250);
    perform pg_temp.e32(s);
    v_stock := pg_temp.stock('00000000-0000-0000-0000-00000000f4b2');
    r := pg_temp.devolver(s, pg_temp.linea_de(s, 1.25), 'card');
    perform pg_temp.igual((r->>'total')::numeric, 125::numeric, 'total de la nota');
    perform pg_temp.igual((select items->0->>'nombre' from credit_notes where id = (r->>'credit_note_id')::uuid),
                          'Libra prueba × 1.25', 'nombre de la línea');
    perform pg_temp.igual(pg_temp.stock('00000000-0000-0000-0000-00000000f4b2'), v_stock + 1.25, 'stock');
    -- Hasta 3 decimales (la escala de la cantidad); con 4 no.
    perform pg_temp.debe_fallar(format('select pg_temp.devolver(%L, pg_temp.linea_de(%L, 0.3333))', s, s), 'La cantidad lleva hasta 3 decimales.');
    insert into dev_resultado values ('V5 precio a mano', null);
  exception when others then
    insert into dev_resultado values ('V5 precio a mano', sqlerrm);
  end;
end $$;

-- V6. Tres devoluciones con 10 % aparte: la última hereda los centavos sueltos.
do $$
declare s uuid; r1 jsonb; r2 jsonb; r3 jsonb;
begin
  begin
    s := pg_temp.vender(jsonb_build_array(
           pg_temp.art('00000000-0000-0000-0000-00000000f4b3', 'Plato prueba', 1, 99.99, true),
           pg_temp.art('00000000-0000-0000-0000-00000000f4b3', 'Plato prueba', 1, 99.99, true),
           pg_temp.art('00000000-0000-0000-0000-00000000f4b3', 'Plato prueba', 1, 99.99, true)),
         299.97, 53.99, 383.96, 'card');
    -- create_sale_with_items solo acepta el 10 % en ventas de un pedido del restaurante.
    update sales set propina_legal = 30 where id = s;
    perform pg_temp.igual((select row(subtotal, itbis_amount, propina_legal, total)::text from sales where id = s),
                          row(299.97, 53.99, 30.00, 383.96)::text, 'la venta');
    perform pg_temp.e32(s);
    r1 := pg_temp.devolver(s, pg_temp.linea_de(s, 1, 1), 'card');
    r2 := pg_temp.devolver(s, pg_temp.linea_de(s, 1, 2), 'card');
    r3 := pg_temp.devolver(s, pg_temp.linea_de(s, 1, 3), 'card');
    perform pg_temp.igual((select row(total, itbis_amount, propina_legal)::text from credit_notes where id = (r1->>'credit_note_id')::uuid),
                          row(127.99, 18.00, 10.00)::text, 'nota 1');
    perform pg_temp.igual((select row(total, itbis_amount, propina_legal)::text from credit_notes where id = (r2->>'credit_note_id')::uuid),
                          row(127.99, 18.00, 10.00)::text, 'nota 2');
    perform pg_temp.igual((select row(total, itbis_amount, propina_legal)::text from credit_notes where id = (r3->>'credit_note_id')::uuid),
                          row(127.98, 17.99, 10.00)::text, 'nota 3');
    perform pg_temp.igual((select sum(total) from credit_notes where sale_id = s), 383.96::numeric, 'suma de las notas');
    perform pg_temp.nota_cuadra((r1->>'credit_note_id')::uuid);
    perform pg_temp.nota_cuadra((r2->>'credit_note_id')::uuid);
    perform pg_temp.nota_cuadra((r3->>'credit_note_id')::uuid);
    perform pg_temp.igual((r3->>'venta_en_cero')::boolean, true, 'queda en cero');
    perform pg_temp.igual((select row(returned_total, returned_subtotal, returned_itbis, returned_propina)::text from sales where id = s),
                          row(383.96, 299.97, 53.99, 30.00)::text, 'devuelto de la venta');
    insert into dev_resultado values ('V6 tres notas con 10 %', null);
  exception when others then
    insert into dev_resultado values ('V6 tres notas con 10 %', sqlerrm);
  end;
end $$;

-- V7. Serie B: la nota sale de la secuencia B04 y no va a la DGII.
do $$
declare s uuid; r jsonb; n credit_notes%rowtype;
begin
  begin
    s := pg_temp.vender(jsonb_build_array(pg_temp.art('00000000-0000-0000-0000-00000000f4b2', 'Libra prueba', 1, 120, false)), 120, 0, 120);
    perform pg_temp.con_ncf(s, 'B0200000901');
    r := pg_temp.devolver(s, pg_temp.linea_de(s, 1), 'card');
    select * into n from credit_notes where id = (r->>'credit_note_id')::uuid;
    perform pg_temp.igual(n.ncf, 'B0400000001', 'B04 asignado');
    perform pg_temp.igual(n.ncf_modified, 'B0200000901', 'NCF que modifica');
    perform pg_temp.igual((select count(*)::int from ecf_documentos where credit_note_id = n.id), 0, 'sin e-CF');
    insert into dev_resultado values ('V7 serie B', null);
  exception when others then
    insert into dev_resultado values ('V7 serie B', sqlerrm);
  end;
end $$;

-- V8. Sin comprobante: la nota va sin número y lo devuelto queda anotado igual.
do $$
declare s uuid; r jsonb; n credit_notes%rowtype;
begin
  begin
    s := pg_temp.vender(jsonb_build_array(pg_temp.art('00000000-0000-0000-0000-00000000f4b2', 'Libra prueba', 1, 120, false)), 120, 0, 120);
    perform pg_temp.con_ncf(s, null);
    r := pg_temp.devolver(s, pg_temp.linea_de(s, 1), 'card');
    select * into n from credit_notes where id = (r->>'credit_note_id')::uuid;
    perform pg_temp.igual(n.ncf, null::text, 'sin número');
    perform pg_temp.igual(n.ncf_modified, null::text, 'sin NCF que modifica');
    perform pg_temp.igual(n.total, 120::numeric, 'total de la nota');
    perform pg_temp.igual((select returned_quantity from sale_items where sale_id = s), 1::numeric, 'devuelto de la línea');
    perform pg_temp.igual((select returned_total from sales where id = s), 120::numeric, 'devuelto de la venta');
    insert into dev_resultado values ('V8 sin comprobante', null);
  exception when others then
    insert into dev_resultado values ('V8 sin comprobante', sqlerrm);
  end;
end $$;

-- V9. Estado del e-CF de la factura: sin enviar o rechazada, no se devuelve.
do $$
declare s uuid;
begin
  begin
    s := pg_temp.vender(jsonb_build_array(pg_temp.art('00000000-0000-0000-0000-00000000f4b1', 'Camisa prueba', 1, 500, true)), 500, 90, 590);
    perform pg_temp.e32(s, 'por_enviar');
    perform pg_temp.debe_fallar(format('select pg_temp.devolver(%L, pg_temp.linea_de(%L, 1))', s, s), '%todavía sin enviar%');
    s := pg_temp.vender(jsonb_build_array(pg_temp.art('00000000-0000-0000-0000-00000000f4b1', 'Camisa prueba', 1, 500, true)), 500, 90, 590);
    perform pg_temp.e32(s, 'rechazado');
    perform pg_temp.debe_fallar(format('select pg_temp.devolver(%L, pg_temp.linea_de(%L, 1))', s, s),
                                '%La DGII rechazó la factura de esta venta%');
    insert into dev_resultado values ('V9 estado del e-CF', null);
  exception when others then
    insert into dev_resultado values ('V9 estado del e-CF', sqlerrm);
  end;
end $$;

-- V10. Lo que no se devuelve por aquí.
do $$
declare s uuid; c uuid; m uuid;
begin
  begin
    c := pg_temp.vender(jsonb_build_array(pg_temp.art('00000000-0000-0000-0000-00000000f4b2', 'Libra prueba', 1, 120, false)), 120, 0, 120, 'credit');
    perform pg_temp.debe_fallar(format('select pg_temp.devolver(%L, pg_temp.linea_de(%L, 1))', c, c), '%ventas de contado%');

    -- Una moto vendida de contado.
    update company_modules set enabled = true
     where company_id = '00000000-0000-0000-0000-0000000000aa' and module_key = 'motoprestamos';
    insert into products (id, company_id, branch_id, name, price, cost, stock, is_vehicle) values
      ('00000000-0000-0000-0000-00000000f4b6', '00000000-0000-0000-0000-0000000000aa', '00000000-0000-0000-0000-0000000000b1', 'Moto prueba devolución', 95000, 70000, 0, true);
    insert into vehicles (id, company_id, branch_id, origin, product_id, brand, model, chassis, cost) values
      ('00000000-0000-0000-0000-00000000f4b7', '00000000-0000-0000-0000-0000000000aa', '00000000-0000-0000-0000-0000000000b1',
       'inventario', '00000000-0000-0000-0000-00000000f4b6', 'Honda', 'XR', 'DEV-1', 70000);
    m := pg_temp.vender(jsonb_build_array(pg_temp.art('00000000-0000-0000-0000-00000000f4b6', 'Moto prueba devolución', 1, 95000, false)
                                          || jsonb_build_object('vehicle_id', '00000000-0000-0000-0000-00000000f4b7')),
                        95000, 0, 95000, 'card');
    perform pg_temp.debe_fallar(format('select pg_temp.devolver(%L, pg_temp.linea_de(%L, 1))', m, m), '%vehículos%');
    update company_modules set enabled = false
     where company_id = '00000000-0000-0000-0000-0000000000aa' and module_key = 'motoprestamos';

    s := pg_temp.vender(jsonb_build_array(pg_temp.art('00000000-0000-0000-0000-00000000f4b2', 'Libra prueba', 1, 120, false)), 120, 0, 120, 'card');
    perform pg_temp.debe_fallar(format('select pg_temp.devolver(%L, pg_temp.linea_de(%L, 1))', s, m), '%no encontrado en esta venta%');
    perform pg_temp.debe_fallar(format('select pg_temp.devolver(%L, ''[]''::jsonb)', s), '%al menos un artículo%');
    perform pg_temp.debe_fallar(format('select pg_temp.devolver(%L, pg_temp.linea_de(%L, 1), ''card'', ''  '')', s, s),
                                '%motivo de la devolución%');
    perform pg_temp.debe_fallar(format('select pg_temp.devolver(%L, pg_temp.linea_de(%L, 1), ''bitcoin'')', s, s),
                                'Método de devolución no válido.');
    insert into dev_resultado values ('V10 lo que no se devuelve', null);
  exception when others then
    insert into dev_resultado values ('V10 lo que no se devuelve', sqlerrm);
  end;
end $$;

-- V11. Permisos.
do $$
declare s uuid; v_msg text; v_rol text := current_user;
begin
  begin
    s := pg_temp.vender(jsonb_build_array(pg_temp.art('00000000-0000-0000-0000-00000000f4b2', 'Libra prueba', 1, 120, false)), 120, 0, 120, 'card');
    perform pg_temp.como('cc56c633-4b6c-4a8e-a7e8-6ee3a1934566');
    perform pg_temp.debe_fallar(format('select pg_temp.devolver(%L, pg_temp.linea_de(%L, 1))', s, s), '%Solo un administrador%');
    perform pg_temp.debe_fallar(format('select devolucion_vista_previa(%L, pg_temp.linea_de(%L, 1))', s, s), '%Solo un administrador%');
    perform pg_temp.como('92381752-13b2-4f43-8b09-612647754599');

    -- Como anon (y de vuelta al rol de la corrida).
    execute 'set local role anon';
    begin
      perform devolver_articulos(s, '[]'::jsonb, null, 'Prueba');
      v_msg := 'anon pudo llamarla';
    exception when others then
      v_msg := sqlerrm;
    end;
    execute format('set local role %I', v_rol);
    perform pg_temp.igual(v_msg like '%permission denied for function%', true, 'anon: ' || v_msg);

    perform pg_temp.igual((select proacl::text not like '%anon=%' and prosecdef and proconfig = array['search_path=public']
                             from pg_proc where oid = 'public.devolver_articulos(uuid,jsonb,text,text)'::regprocedure),
                          true, 'devolver_articulos: acl, security definer y search_path');
    perform pg_temp.igual((select proacl::text not like '%anon=%' and prosecdef and proconfig = array['search_path=public']
                             from pg_proc where oid = 'public.devolucion_vista_previa(uuid,jsonb)'::regprocedure),
                          true, 'devolucion_vista_previa: acl, security definer y search_path');
    perform pg_temp.igual(has_function_privilege('authenticated', 'public.devolver_articulos(uuid,jsonb,text,text)', 'execute'), true, 'authenticated devuelve');
    perform pg_temp.igual(has_function_privilege('authenticated', 'public.devolucion_vista_previa(uuid,jsonb)', 'execute'), true, 'authenticated mira');
    perform pg_temp.igual(has_function_privilege('authenticated', 'public._devolucion_calcular(public.sales,jsonb)', 'execute'), false, 'authenticated y el cálculo');
    perform pg_temp.igual(has_function_privilege('anon', 'public._devolucion_calcular(public.sales,jsonb)', 'execute'), false, 'anon y el cálculo');
    insert into dev_resultado values ('V11 permisos', null);
  exception when others then
    insert into dev_resultado values ('V11 permisos', sqlerrm);
  end;
end $$;

-- V12. Vista previa: los mismos números, sin escribir nada.
do $$
declare s uuid; r jsonb; v_notas int;
begin
  begin
    s := pg_temp.vender(jsonb_build_array(pg_temp.art('00000000-0000-0000-0000-00000000f4b1', 'Camisa prueba', 3, 500, true)), 1500, 270, 1770);
    perform pg_temp.e32(s);
    v_notas := (select count(*)::int from credit_notes);
    r := devolucion_vista_previa(s, pg_temp.linea_de(s, 1));
    perform pg_temp.igual((r->>'total')::numeric, 590::numeric, 'total');
    perform pg_temp.igual((r->>'itbis_amount')::numeric, 90::numeric, 'ITBIS');
    perform pg_temp.igual(r->'items'->0->>'nombre', 'Camisa prueba × 1', 'nombre de la línea');
    perform pg_temp.igual((select count(*)::int from credit_notes), v_notas, 'no crea notas');
    perform pg_temp.igual((select returned_quantity from sale_items where sale_id = s), 0::numeric, 'no anota lo devuelto');
    perform pg_temp.igual((select returned_total from sales where id = s), 0::numeric, 'no anota el dinero');
    insert into dev_resultado values ('V12 vista previa', null);
  exception when others then
    insert into dev_resultado values ('V12 vista previa', sqlerrm);
  end;
end $$;

-- V13. El dinero: en efectivo sale de la caja abierta; «Sin devolución» no la toca.
-- La caja de la sucursal demo está apagada: se enciende aquí, con una sesión de prueba.
do $$
declare s uuid; r jsonb; v_mov int;
begin
  begin
    update branches set caja_enabled = true where id = '00000000-0000-0000-0000-0000000000b1';
    update caja_sessions set status = 'closed'
     where branch_id = '00000000-0000-0000-0000-0000000000b1' and status = 'open';
    insert into caja_sessions (id, company_id, branch_id, opening_amount)
    values ('00000000-0000-0000-0000-00000000f4c1', '00000000-0000-0000-0000-0000000000aa', '00000000-0000-0000-0000-0000000000b1', 1000);

    -- Efectivo (el método de la venta, sin decirlo).
    s := pg_temp.vender(jsonb_build_array(pg_temp.art('00000000-0000-0000-0000-00000000f4b1', 'Camisa prueba', 1, 500, true)), 500, 90, 590);
    perform pg_temp.e32(s);
    r := pg_temp.devolver(s, pg_temp.linea_de(s, 1));
    perform pg_temp.igual(r->>'refund_method', 'cash', 'método por omisión');
    perform pg_temp.igual((select row(type, amount, reason)::text from caja_movements where session_id = '00000000-0000-0000-0000-00000000f4c1'),
                          row('out', 590.00, 'Devolución · NC ' || (r->>'ncf'))::text, 'salida de la caja');
    perform pg_temp.igual((r->>'ncf') like 'E34%', true, 'NC con E34');

    -- Efectivo sin comprobante.
    s := pg_temp.vender(jsonb_build_array(pg_temp.art('00000000-0000-0000-0000-00000000f4b2', 'Libra prueba', 1, 120, false)), 120, 0, 120);
    perform pg_temp.con_ncf(s, null);
    perform pg_temp.devolver(s, pg_temp.linea_de(s, 1), 'cash');
    perform pg_temp.igual((select reason from caja_movements where session_id = '00000000-0000-0000-0000-00000000f4c1' and amount = 120),
                          'Devolución de artículos', 'salida sin número');

    -- Sin devolución.
    v_mov := (select count(*)::int from caja_movements where session_id = '00000000-0000-0000-0000-00000000f4c1');
    s := pg_temp.vender(jsonb_build_array(pg_temp.art('00000000-0000-0000-0000-00000000f4b1', 'Camisa prueba', 1, 500, true)), 500, 90, 590);
    perform pg_temp.e32(s);
    r := pg_temp.devolver(s, pg_temp.linea_de(s, 1), 'none');
    perform pg_temp.igual((select refund_method from credit_notes where id = (r->>'credit_note_id')::uuid), 'none', 'nota sin devolución');
    perform pg_temp.igual((select count(*)::int from caja_movements where session_id = '00000000-0000-0000-0000-00000000f4c1'), v_mov, 'sin movimiento');

    -- Caja cerrada: el efectivo no sale.
    s := pg_temp.vender(jsonb_build_array(pg_temp.art('00000000-0000-0000-0000-00000000f4b2', 'Libra prueba', 1, 120, false)), 120, 0, 120);
    perform pg_temp.con_ncf(s, null);
    update caja_sessions set status = 'closed' where id = '00000000-0000-0000-0000-00000000f4c1';
    perform pg_temp.debe_fallar(format('select pg_temp.devolver(%L, pg_temp.linea_de(%L, 1), ''cash'')', s, s),
                                '%Abre caja antes de devolver efectivo%');

    update branches set caja_enabled = false where id = '00000000-0000-0000-0000-0000000000b1';
    insert into dev_resultado values ('V13 dinero', null);
  exception when others then
    insert into dev_resultado values ('V13 dinero', sqlerrm);
  end;
end $$;

-- V14. Presentación: devolver 1 paquete repone 12 unidades.
do $$
declare s uuid; r jsonb; v_stock numeric;
begin
  begin
    s := pg_temp.vender(jsonb_build_array(pg_temp.art('00000000-0000-0000-0000-00000000f4b4', 'Galletas prueba', 2, 160, false)
                                          || jsonb_build_object('presentation_id', '00000000-0000-0000-0000-00000000f4b5', 'units_per', 12)),
                        320, 0, 320, 'card');
    perform pg_temp.igual((select units_per from sale_items where sale_id = s), 12::numeric, 'línea por paquete');
    perform pg_temp.e32(s);
    v_stock := pg_temp.stock('00000000-0000-0000-0000-00000000f4b4');
    r := pg_temp.devolver(s, pg_temp.linea_de(s, 1), 'card');
    perform pg_temp.igual(pg_temp.stock('00000000-0000-0000-0000-00000000f4b4'), v_stock + 12, 'stock');
    perform pg_temp.igual((r->>'total')::numeric, 160::numeric, 'total de la nota');
    insert into dev_resultado values ('V14 presentación', null);
  exception when others then
    insert into dev_resultado values ('V14 presentación', sqlerrm);
  end;
end $$;

-- V15. Siete devoluciones de una en una (7 × 102.75 con ITBIS aparte): los centavos
-- no se arrastran, cada nota cuadra con sus líneas y todas suman la factura exacta.
do $$
declare s uuid; r jsonb; i int;
begin
  begin
    s := pg_temp.vender(jsonb_build_array(pg_temp.art('00000000-0000-0000-0000-00000000f4b3', 'Plato prueba', 7, 102.75, true)),
                        719.25, 129.47, 848.72, 'card');
    perform pg_temp.e32(s);
    for i in 1..7 loop
      r := pg_temp.devolver(s, pg_temp.linea_de(s, 1), 'card');
      perform pg_temp.nota_cuadra((r->>'credit_note_id')::uuid);
    end loop;
    perform pg_temp.igual((r->>'venta_en_cero')::boolean, true, 'queda en cero');
    perform pg_temp.igual((select count(*)::int from credit_notes where sale_id = s), 7, 'siete notas');
    perform pg_temp.igual((select sum(total) from credit_notes where sale_id = s), 848.72::numeric, 'suma de los totales');
    perform pg_temp.igual((select sum(itbis_amount) from credit_notes where sale_id = s), 129.47::numeric, 'suma del ITBIS');
    insert into dev_resultado values ('V15 siete de una en una', null);
  exception when others then
    insert into dev_resultado values ('V15 siete de una en una', sqlerrm);
  end;
end $$;

-- V16. ITBIS y 10 % incluidos en el precio, devueltos en dos veces.
do $$
declare s uuid; r1 jsonb; r2 jsonb;
begin
  begin
    s := pg_temp.vender(jsonb_build_array(pg_temp.art('00000000-0000-0000-0000-00000000f4b3', 'Plato prueba', 2, 128, true)),
                        200, 36, 256, 'card');
    -- create_sale_with_items solo acepta el 10 % en ventas de un pedido del restaurante.
    update sales set itbis_included = true, propina_legal = 20 where id = s;
    perform pg_temp.e32(s);
    r1 := pg_temp.devolver(s, pg_temp.linea_de(s, 1), 'card');
    r2 := pg_temp.devolver(s, pg_temp.linea_de(s, 1), 'card');
    perform pg_temp.igual((select row(total, itbis_amount, propina_legal)::text from credit_notes where id = (r1->>'credit_note_id')::uuid),
                          row(128.00, 18.00, 10.00)::text, 'nota 1');
    perform pg_temp.nota_cuadra((r1->>'credit_note_id')::uuid);
    perform pg_temp.nota_cuadra((r2->>'credit_note_id')::uuid);
    perform pg_temp.igual((r2->>'venta_en_cero')::boolean, true, 'queda en cero');
    perform pg_temp.igual((select row(sum(total), sum(itbis_amount), sum(propina_legal))::text from credit_notes where sale_id = s),
                          row(256.00, 36.00, 20.00)::text, 'suma de las notas');
    insert into dev_resultado values ('V16 10 % incluido en dos veces', null);
  exception when others then
    insert into dev_resultado values ('V16 10 % incluido en dos veces', sqlerrm);
  end;
end $$;

-- V17. Tres decimales: 1.125 libras se devuelven de una vez y la línea queda en cero
-- (la DGII no ve la cantidad: la línea de la nota va con cantidad 1). Con 4 decimales no.
do $$
declare s uuid; r jsonb; n credit_notes%rowtype; v_stock numeric;
begin
  begin
    s := pg_temp.vender(jsonb_build_array(pg_temp.art('00000000-0000-0000-0000-00000000f4b2', 'Libra prueba', 1.125, 120, false)), 135, 0, 135, 'card');
    perform pg_temp.e32(s);
    v_stock := pg_temp.stock('00000000-0000-0000-0000-00000000f4b2');
    perform pg_temp.debe_fallar(format('select pg_temp.devolver(%L, pg_temp.linea_de(%L, 0.5625))', s, s), 'La cantidad lleva hasta 3 decimales.');
    perform pg_temp.debe_fallar(format('select devolucion_vista_previa(%L, pg_temp.linea_de(%L, 0.5625))', s, s), 'La cantidad lleva hasta 3 decimales.');
    perform pg_temp.igual((devolucion_vista_previa(s, pg_temp.linea_de(s, 1.125))->>'total')::numeric, 135::numeric, 'vista previa');
    r := pg_temp.devolver(s, pg_temp.linea_de(s, 1.125), 'card');
    select * into n from credit_notes where id = (r->>'credit_note_id')::uuid;
    perform pg_temp.igual(n.total, 135::numeric, 'total de la nota');
    perform pg_temp.igual(n.items->0->>'nombre', 'Libra prueba × 1.125', 'nombre de la línea');
    perform pg_temp.igual((n.items->0->>'cantidad')::numeric, 1::numeric, 'cantidad de la línea');
    perform pg_temp.igual((n.items->0->>'devuelto')::numeric, 1.125::numeric, 'devuelto en la nota');
    perform pg_temp.igual((select quantity - returned_quantity from sale_items where sale_id = s), 0::numeric, 'la línea queda en cero');
    perform pg_temp.igual((r->>'venta_en_cero')::boolean, true, 'queda en cero');
    perform pg_temp.igual((select returned_total from sales where id = s), 135::numeric, 'devuelto de la venta');
    perform pg_temp.igual(pg_temp.stock('00000000-0000-0000-0000-00000000f4b2'), v_stock + 1.125, 'stock');
    perform pg_temp.nota_cuadra(n.id);
    insert into dev_resultado values ('V17 tres decimales', null);
  exception when others then
    insert into dev_resultado values ('V17 tres decimales', sqlerrm);
  end;
end $$;

-- ============================================================================
-- K1–K2: reportes de la base en neto (Task 3)
-- ============================================================================

-- Lo de hoy de la sucursal demo (…0b1) en el consolidado, como lo ve el admin de la demo.
create function pg_temp.tablero() returns table (revenue numeric, subtotal_revenue numeric, cogs numeric, sales_count bigint)
language sql as $$
  select d.revenue, d.subtotal_revenue, d.cogs, d.sales_count
    from get_consolidated_dashboard(current_date, current_date) d
   where d.branch_id = '00000000-0000-0000-0000-0000000000b1'
$$;

-- K1. Consolidado: devolver 1 de 3 camisas (590) baja las ventas de hoy exactamente el
-- total de la nota. La venta sigue contando como venta.
do $$
declare s uuid; r jsonb; a record; d record;
begin
  begin
    perform pg_temp.como('92381752-13b2-4f43-8b09-612647754599');
    s := pg_temp.vender(jsonb_build_array(pg_temp.art('00000000-0000-0000-0000-00000000f4b1', 'Camisa prueba', 3, 500, true)), 1500, 270, 1770);
    perform pg_temp.e32(s);
    select * into a from pg_temp.tablero();
    r := pg_temp.devolver(s, pg_temp.linea_de(s, 1), 'transfer');
    select * into d from pg_temp.tablero();
    perform pg_temp.igual((r->>'total')::numeric, 590::numeric, 'total de la nota');
    perform pg_temp.igual(a.revenue - d.revenue, (r->>'total')::numeric, 'las ventas bajan el total de la nota');
    perform pg_temp.igual(d.sales_count, a.sales_count, 'la venta sigue contando');
    insert into dev_resultado values ('K1 consolidado en neto', null);
  exception when others then
    insert into dev_resultado values ('K1 consolidado en neto', sqlerrm);
  end;
end $$;

-- K2. Ganancia: la misma devolución baja el ingreso (subtotal_revenue) el subtotal de la
-- nota y el costo (cogs) el costo guardado en la línea × lo devuelto. Una línea rápida
-- sin costo no cuenta en la ganancia: devolverla no la mueve.
do $$
declare s uuid; r jsonb; a record; d record; v_costo numeric;
begin
  begin
    perform pg_temp.como('92381752-13b2-4f43-8b09-612647754599');
    s := pg_temp.vender(jsonb_build_array(pg_temp.art('00000000-0000-0000-0000-00000000f4b1', 'Camisa prueba', 3, 500, true)), 1500, 270, 1770);
    perform pg_temp.e32(s);
    v_costo := (select cost from sale_items where sale_id = s);
    perform pg_temp.igual(v_costo > 0, true, 'la línea guarda su costo');
    select * into a from pg_temp.tablero();
    r := pg_temp.devolver(s, pg_temp.linea_de(s, 1), 'transfer');
    select * into d from pg_temp.tablero();
    perform pg_temp.igual(a.subtotal_revenue - d.subtotal_revenue,
                          (select subtotal from credit_notes where id = (r->>'credit_note_id')::uuid), 'ingreso: el subtotal de la nota');
    perform pg_temp.igual(a.cogs - d.cogs, v_costo * 1, 'costo: el de la línea × 1');

    -- Línea rápida sin costo: 2 × 100, se devuelve 1.
    s := pg_temp.vender(jsonb_build_array(jsonb_build_object('product_name', 'Varios prueba', 'quantity', 2, 'price', 100,
                                                             'itbis', false, 'is_quick', true, 'unit', 'und')),
                        200, 0, 200, 'card');
    perform pg_temp.e32(s);
    select * into a from pg_temp.tablero();
    r := pg_temp.devolver(s, pg_temp.linea_de(s, 1), 'card');
    select * into d from pg_temp.tablero();
    perform pg_temp.igual((r->>'total')::numeric, 100::numeric, 'nota de la línea rápida');
    perform pg_temp.igual(d.subtotal_revenue, a.subtotal_revenue, 'la línea rápida sin costo no mueve el ingreso');
    perform pg_temp.igual(d.cogs, a.cogs, 'ni el costo');
    insert into dev_resultado values ('K2 ganancia en neto', null);
  exception when others then
    insert into dev_resultado values ('K2 ganancia en neto', sqlerrm);
  end;
end $$;

-- ============================================================================
-- V18–V19: devolver de una factura con el 10 % por línea (Hotel, entrega 3, Task A3)
-- ============================================================================

-- «Diseño §5.7», ITBIS aparte: habitación 3,600 sin 10 %, platos de 850 y 400 con él. La demo no
-- tiene Hotel, así que el dato de las líneas se pone a mano, como lo haría la venta.
create function pg_temp.mixta() returns uuid
language plpgsql as $$
declare v_id uuid;
begin
  v_id := pg_temp.vender(jsonb_build_array(
            pg_temp.art('00000000-0000-0000-0000-00000000f4b3', 'Habitación prueba', 1, 3600, true),
            pg_temp.art('00000000-0000-0000-0000-00000000f4b3', 'Plato de 850', 1, 850, true),
            pg_temp.art('00000000-0000-0000-0000-00000000f4b3', 'Plato de 400', 1, 400, true)), 4850, 873, 5723, 'card');
  perform set_config('sellalles.vendiendo', 'on', true);
  update sale_items set propina = case when product_name = 'Habitación prueba' then 'no' else 'aparte' end where sale_id = v_id;
  perform set_config('sellalles.vendiendo', '', true);
  update sales set propina_legal = 125, total = 5848, amount_paid = 5848 where id = v_id;
  perform pg_temp.e32(v_id);
  return v_id;
end $$;

create function pg_temp.linea_llamada(p_sale uuid, p_nombre text) returns jsonb
language sql as $$
  select jsonb_build_array(jsonb_build_object('sale_item_id', id, 'quantity', 1))
    from sale_items where sale_id = p_sale and product_name = p_nombre
$$;

-- Los montos de la nota, y que cuadren con sus propias líneas (lo que revisa el e-CF).
create function pg_temp.nota_mixta(p_note uuid, p_total numeric, p_itbis numeric, p_propina numeric, p_modo text) returns void
language plpgsql as $$
declare n credit_notes%rowtype; t record;
begin
  select * into n from credit_notes where id = p_note;
  perform pg_temp.igual(row(n.total, n.itbis_amount, n.propina_legal)::text,
                        row(p_total::numeric(12,2), p_itbis::numeric(12,2), p_propina::numeric(12,2))::text, 'montos de la nota');
  perform pg_temp.igual((select jsonb_agg(i->'propina') from jsonb_array_elements(n.items) i), jsonb_build_array(p_modo), 'su línea dice su 10 %');
  select * into t from _totales_nota(
    (select jsonb_agg(jsonb_build_object('bruto', (i->>'precio')::numeric, 'itbis', (i->>'itbis')::boolean, 'propina', i->>'propina'))
       from jsonb_array_elements(n.items) i), false, false, false);
  perform pg_temp.igual(row(t.total::numeric(12,2), t.itbis::numeric(12,2), t.propina::numeric(12,2))::text, row(p_total::numeric(12,2), p_itbis::numeric(12,2), p_propina::numeric(12,2))::text,
                        'cuadra con sus líneas');
end $$;

-- V18. Todo en tres notas, empezando por el plato de 850: las sumas son la factura, exacta.
do $$
declare s uuid; r jsonb;
begin
  begin
    perform pg_temp.como('92381752-13b2-4f43-8b09-612647754599');
    s := pg_temp.mixta();
    perform pg_temp.igual((devolucion_vista_previa(s, pg_temp.linea_llamada(s, 'Plato de 850'))->>'total')::numeric, 1088::numeric, 'vista previa');
    r := pg_temp.devolver(s, pg_temp.linea_llamada(s, 'Plato de 850'), 'card');
    perform pg_temp.nota_mixta((r->>'credit_note_id')::uuid, 1088, 153, 85, 'aparte');
    perform pg_temp.igual((select subtotal from credit_notes where id = (r->>'credit_note_id')::uuid), 850::numeric, 'subtotal');
    r := pg_temp.devolver(s, pg_temp.linea_llamada(s, 'Habitación prueba'), 'card');
    perform pg_temp.nota_mixta((r->>'credit_note_id')::uuid, 4248, 648, 0, 'no');
    r := pg_temp.devolver(s, pg_temp.linea_llamada(s, 'Plato de 400'), 'card');
    perform pg_temp.nota_mixta((r->>'credit_note_id')::uuid, 512, 72, 40, 'aparte');
    perform pg_temp.igual((r->>'venta_en_cero')::boolean, true, 'queda en cero');
    perform pg_temp.igual((select row(sum(subtotal), sum(itbis_amount), sum(propina_legal), sum(total))::text from credit_notes where sale_id = s),
                          row(4850.00, 873.00, 125.00, 5848.00)::text, 'suma de las notas');
    perform pg_temp.igual((select row(returned_subtotal, returned_itbis, returned_propina, returned_total)::text from sales where id = s),
                          row(4850.00, 873.00, 125.00, 5848.00)::text, 'devuelto de la venta');
    insert into dev_resultado values ('V18 10 % por línea en tres notas', null);
  exception when others then
    insert into dev_resultado values ('V18 10 % por línea en tres notas', sqlerrm);
  end;
end $$;

-- V19. La habitación primero: 3,600 + 648 y 10 % en 0. Y la nota de una venta sin ese dato no lo trae.
do $$
declare s uuid; r jsonb;
begin
  begin
    perform pg_temp.como('92381752-13b2-4f43-8b09-612647754599');
    s := pg_temp.mixta();
    r := pg_temp.devolver(s, pg_temp.linea_llamada(s, 'Habitación prueba'), 'card');
    perform pg_temp.nota_mixta((r->>'credit_note_id')::uuid, 4248, 648, 0, 'no');
    perform pg_temp.igual((select subtotal from credit_notes where id = (r->>'credit_note_id')::uuid), 3600::numeric, 'subtotal');

    s := pg_temp.vender(jsonb_build_array(pg_temp.art('00000000-0000-0000-0000-00000000f4b3', 'Plato prueba', 2, 100, true)), 200, 36, 236, 'card');
    perform pg_temp.e32(s);
    r := pg_temp.devolver(s, pg_temp.linea_de(s, 1), 'card');
    perform pg_temp.igual((select (items->0) ? 'propina' from credit_notes where id = (r->>'credit_note_id')::uuid), false, 'sin el dato, como antes');
    insert into dev_resultado values ('V19 la habitación sola', null);
  exception when others then
    insert into dev_resultado values ('V19 la habitación sola', sqlerrm);
  end;
end $$;

-- Una venta con ITBIS incluido y el 10 % por línea, a mano como en V18. `p_modos`: el de cada
-- artículo, por su nombre.
create function pg_temp.con_incluidas(p_items jsonb, p_modos jsonb, p_subtotal numeric, p_itbis numeric,
                                      p_propina numeric, p_total numeric) returns uuid
language plpgsql as $$
declare v_id uuid;
begin
  v_id := pg_temp.vender(p_items, p_total, 0, p_total, 'card');
  perform set_config('sellalles.vendiendo', 'on', true);
  update sale_items set propina = p_modos->>product_name where sale_id = v_id;
  perform set_config('sellalles.vendiendo', '', true);
  update sales set itbis_included = true, subtotal = p_subtotal, itbis_amount = p_itbis, propina_legal = p_propina where id = v_id;
  perform pg_temp.e32(v_id);
  return v_id;
end $$;

-- [{sale_item_id, quantity}] de {"nombre del artículo": cantidad}.
create function pg_temp.lineas_de(p_sale uuid, p_cuanto jsonb) returns jsonb
language sql as $$
  select jsonb_agg(jsonb_build_object('sale_item_id', id, 'quantity', (p_cuanto->>product_name)::numeric))
    from sale_items where sale_id = p_sale and p_cuanto ? product_name
$$;

-- V20. «aparte» e «incluida» se redondean cada una por su lado: hay repartos que juntos no
-- cuadran. El aviso dice cómo seguir, y por separado se llega a cero.
do $$
declare
  s uuid; r jsonb; v_juntas jsonb;
  v_error text := 'Devuelve por separado lo que lleva el 10 % aparte y lo que ya lo trae en el precio.';
begin
  begin
    perform pg_temp.como('92381752-13b2-4f43-8b09-612647754599');
    s := pg_temp.con_incluidas(jsonb_build_array(
           pg_temp.art('00000000-0000-0000-0000-00000000f4b3', 'Plato aparte', 2, 2922, true),
           pg_temp.art('00000000-0000-0000-0000-00000000f4b3', 'Plato incluido', 2, 338, true)),
         '{"Plato aparte": "aparte", "Plato incluido": "incluida"}', 5480.67, 986.52, 548.06, 7015.25);
    r := pg_temp.devolver(s, pg_temp.lineas_de(s, '{"Plato aparte": 1, "Plato incluido": 1}'), 'card');
    perform pg_temp.igual((r->>'total')::numeric, 3507.63::numeric, 'una de cada una');
    v_juntas := pg_temp.lineas_de(s, '{"Plato aparte": 1, "Plato incluido": 1}');
    perform pg_temp.debe_fallar(format('select devolucion_vista_previa(%L, %L)', s, v_juntas), v_error);
    perform pg_temp.debe_fallar(format('select pg_temp.devolver(%L, %L, ''card'')', s, v_juntas), v_error);
    perform pg_temp.devolver(s, pg_temp.lineas_de(s, '{"Plato aparte": 1}'), 'card');
    r := pg_temp.devolver(s, pg_temp.lineas_de(s, '{"Plato incluido": 1}'), 'card');
    perform pg_temp.igual((r->>'venta_en_cero')::boolean, true, 'queda en cero');
    perform pg_temp.igual((select row(sum(subtotal), sum(itbis_amount), sum(propina_legal), sum(total))::text from credit_notes where sale_id = s),
                          row(5480.67, 986.52, 548.06, 7015.25)::text, 'suma de las notas');
    insert into dev_resultado values ('V20 aparte e incluida juntas', null);
  exception when others then
    insert into dev_resultado values ('V20 aparte e incluida juntas', sqlerrm);
  end;
end $$;

-- V21. Centavos, cantidades partidas y líneas «incluida», en cuatro notas: cero exacto.
do $$
declare s uuid; r jsonb; v_paso text;
begin
  begin
    perform pg_temp.como('92381752-13b2-4f43-8b09-612647754599');
    s := pg_temp.con_incluidas(jsonb_build_array(
           pg_temp.art('00000000-0000-0000-0000-00000000f4b3', 'Habitación con centavos', 1, 1999.99, true),
           pg_temp.art('00000000-0000-0000-0000-00000000f4b3', 'Plato por peso', 1.5, 345.75, true),
           pg_temp.art('00000000-0000-0000-0000-00000000f4b3', 'Plato suelto', 3, 99.99, true)),
         '{"Habitación con centavos": "no", "Plato por peso": "incluida", "Plato suelto": "incluida"}',
         2334.44, 420.20, 63.95, 2818.59);
    foreach v_paso in array array['{"Plato por peso": 0.5, "Plato suelto": 1}', '{"Habitación con centavos": 1}',
                                  '{"Plato por peso": 0.625, "Plato suelto": 1}', '{"Plato por peso": 0.375, "Plato suelto": 1}'] loop
      r := pg_temp.devolver(s, pg_temp.lineas_de(s, v_paso::jsonb), 'card');
    end loop;
    perform pg_temp.igual((r->>'venta_en_cero')::boolean, true, 'queda en cero');
    perform pg_temp.igual((select row(count(*), sum(subtotal), sum(itbis_amount), sum(propina_legal), sum(total))::text from credit_notes where sale_id = s),
                          row(4, 2334.44, 420.20, 63.95, 2818.59)::text, 'suma de las notas');
    perform pg_temp.igual((select row(returned_subtotal, returned_itbis, returned_propina, returned_total)::text from sales where id = s),
                          row(2334.44, 420.20, 63.95, 2818.59)::text, 'devuelto de la venta');
    insert into dev_resultado values ('V21 incluida partida en cuatro notas', null);
  exception when others then
    insert into dev_resultado values ('V21 incluida partida en cuatro notas', sqlerrm);
  end;
end $$;

do $$
declare f text;
begin
  select string_agg(caso || ': ' || error, ' | ' order by caso) into f from dev_resultado where error is not null;
  if f is not null then raise exception 'FALLAN: %', f; end if;
  if (select count(*) from dev_resultado) <> 27 then raise exception 'corrieron % casos de 27', (select count(*) from dev_resultado); end if;
end $$;

select 'ok';
