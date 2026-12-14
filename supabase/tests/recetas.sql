-- Pruebas de las recetas (4D). NO es una migración: se corre contra producción
-- dentro de una transacción que se revierte, después del SQL de las migraciones 4D
-- que falten:
--
--   begin; <migraciones 4D> <este archivo> do $$ begin raise exception 'SUITE_OK %', (select count(*) from rec_resultado); end $$;
--
-- Cada caso corre en su propio bloque, pone al empezar los datos que necesita y
-- anota si pasó; al final, si alguno falló, se detiene con la lista. Datos con UUID
-- fijos (…f5XX) en la empresa demo (…00aa), sucursal Principal (…0b1).
--
-- R1–R7: la receta en la base (Task 1): guardar, validaciones, opciones, protección,
-- costo al día, permisos y que no haya claves puente.
-- S1–S15: al vender bajan los ingredientes; anular y devolver los reponen (Task 2):
-- venta del POS, nunca se cae, ingrediente vendido solo, orden de las líneas, opciones y
-- cuenta por partes, anular con la receta cambiada, devolver en cocina, listo o sin
-- pedido, opción con receta en un plato sin ella, sin recetas como hoy, permisos, el
-- candado de las recetas (S12, corre antes que todo), presentación de 2, devolver en tres
-- partes y cuenta por partes devuelta en cocina.
-- T1–T10: el Restaurante pregunta si vender igual, marca lo que falta y reporta el consumo
-- (Task 3): agregar un plato, pedidos abiertos, ingrediente suelto, QR, faltantes, menú del
-- QR, reporte de consumo, firmas, recetas de opciones en los pedidos abiertos y otra empresa.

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

create temp table rec_resultado (caso text, error text);

-- Otra sucursal de la demo, el cajero y los artículos de prueba.
insert into branches (id, company_id, name) values
  ('00000000-0000-0000-0000-00000000f5b2', '00000000-0000-0000-0000-0000000000aa', 'Prueba recetas otra');
insert into profile_companies (profile_id, company_id, role)
select 'cc56c633-4b6c-4a8e-a7e8-6ee3a1934566', '00000000-0000-0000-0000-0000000000aa', 'cashier'
 where not exists (select 1 from profile_companies where profile_id = 'cc56c633-4b6c-4a8e-a7e8-6ee3a1934566' and company_id = '00000000-0000-0000-0000-0000000000aa');
update profiles set company_id = '00000000-0000-0000-0000-0000000000aa' where id = 'cc56c633-4b6c-4a8e-a7e8-6ee3a1934566';

insert into products (id, company_id, branch_id, name, price, cost, stock, unit, tracks_stock) values
  ('00000000-0000-0000-0000-00000000f501', '00000000-0000-0000-0000-0000000000aa', '00000000-0000-0000-0000-0000000000b1', 'Plato prueba 4D', 250, 0, 0, 'und', true),
  ('00000000-0000-0000-0000-00000000f502', '00000000-0000-0000-0000-0000000000aa', '00000000-0000-0000-0000-0000000000b1', 'Arroz prueba 4D', 0, 30, 10, 'lb', true),
  ('00000000-0000-0000-0000-00000000f503', '00000000-0000-0000-0000-0000000000aa', '00000000-0000-0000-0000-0000000000b1', 'Pollo prueba 4D', 0, 120, 5, 'lb', true),
  ('00000000-0000-0000-0000-00000000f504', '00000000-0000-0000-0000-0000000000aa', '00000000-0000-0000-0000-0000000000b1', 'Res prueba 4D', 0, 150, 5, 'lb', true),
  ('00000000-0000-0000-0000-00000000f505', '00000000-0000-0000-0000-0000000000aa', '00000000-0000-0000-0000-0000000000b1', 'Refresco prueba 4D', 60, 25, 1, 'und', true),
  ('00000000-0000-0000-0000-00000000f506', '00000000-0000-0000-0000-0000000000aa', '00000000-0000-0000-0000-0000000000b1', 'Combo prueba 4D', 300, 0, 0, 'und', false),
  ('00000000-0000-0000-0000-00000000f507', '00000000-0000-0000-0000-0000000000aa', '00000000-0000-0000-0000-0000000000b1', 'Normal prueba 4D', 50, 10, 0, 'und', true),
  ('00000000-0000-0000-0000-00000000f508', '00000000-0000-0000-0000-0000000000aa', '00000000-0000-0000-0000-00000000f5b2', 'Otra sucursal prueba 4D', 0, 10, 5, 'lb', true);
insert into product_option_groups (id, company_id, product_id, name, min_select, max_select, position) values
  ('00000000-0000-0000-0000-00000000f5c1', '00000000-0000-0000-0000-0000000000aa', '00000000-0000-0000-0000-00000000f501', 'Carne', 1, 1, 0);
insert into product_options (id, company_id, group_id, name, price_delta, position) values
  ('00000000-0000-0000-0000-00000000f5d1', '00000000-0000-0000-0000-0000000000aa', '00000000-0000-0000-0000-00000000f5c1', 'Pollo', 0, 0),
  ('00000000-0000-0000-0000-00000000f5d2', '00000000-0000-0000-0000-0000000000aa', '00000000-0000-0000-0000-00000000f5c1', 'Res', 0, 1);

-- Estado de partida de cada caso: sin recetas, existencias y costos de la lista, y sin los
-- pedidos que casos anteriores dejaron abiertos (nacen con el now() de esta transacción):
-- lo que usan los pedidos abiertos cuenta al preguntar y en los faltantes.
create function pg_temp.reiniciar() returns void language plpgsql as $$
begin
  perform pg_temp.como('92381752-13b2-4f43-8b09-612647754599');
  update restaurant_orders set status = 'cancelled'
   where company_id = '00000000-0000-0000-0000-0000000000aa' and status = 'open' and created_at = now();
  delete from recipe_items where company_id = '00000000-0000-0000-0000-0000000000aa';
  update products set tracks_stock = true, cost = 0, stock = 0 where id = '00000000-0000-0000-0000-00000000f501';
  update products set tracks_stock = true, cost = 30, stock = 10 where id = '00000000-0000-0000-0000-00000000f502';
  update products set tracks_stock = true, cost = 120, stock = 5 where id = '00000000-0000-0000-0000-00000000f503';
  update products set tracks_stock = true, cost = 150, stock = 5 where id = '00000000-0000-0000-0000-00000000f504';
  update products set tracks_stock = true, cost = 25, stock = 1 where id = '00000000-0000-0000-0000-00000000f505';
  update products set tracks_stock = false, cost = 0, stock = 0 where id = '00000000-0000-0000-0000-00000000f506';
  update products set tracks_stock = true, cost = 10, stock = 0 where id = '00000000-0000-0000-0000-00000000f507';
end $$;

-- Receta del plato (o de la opción) con líneas "ingrediente:cantidad".
create function pg_temp.receta(p_plato uuid, p_opcion uuid, p_lineas jsonb) returns void
language plpgsql as $$ begin perform guardar_receta(p_plato, p_opcion, p_lineas); end $$;

create function pg_temp.lin(p_ing text, p_cant numeric) returns jsonb language sql as $$
  select jsonb_build_object('ingredient_id', '00000000-0000-0000-0000-00000000' || p_ing, 'quantity', p_cant)
$$;

-- Ventas de la Principal de la demo, en efectivo y sin pedir comprobante (las usan S12, que
-- corre antes que todo, y S1–S15). Con el e-CF activo cada venta nace con su documento
-- por_enviar y así no se anula ni se devuelve: sin_comprobante lo borra (como con_ncf de
-- devoluciones.sql).
create function pg_temp.existencia(p text) returns numeric language sql as $$
  select stock from products where id = ('00000000-0000-0000-0000-00000000' || p)::uuid
$$;

-- Una línea del POS: el artículo …p, a su precio.
create function pg_temp.art(p text, p_cant numeric) returns jsonb language sql as $$
  select jsonb_build_array(jsonb_build_object('product_id', id, 'product_name', name, 'quantity', p_cant,
                                              'price', price, 'itbis', false, 'unit', unit))
    from products where id = ('00000000-0000-0000-0000-00000000' || p)::uuid
$$;

-- Una venta de la Principal con las líneas dadas (total = su suma, en efectivo); con
-- p_order, el cobro de ese pedido.
create function pg_temp.vender(p_items jsonb, p_order uuid default null) returns uuid
language plpgsql as $$
declare v_t numeric; v_id uuid;
begin
  select coalesce(sum((x ->> 'quantity')::numeric * coalesce((x ->> 'custom_price')::numeric, (x ->> 'price')::numeric)), 0)
    into v_t from jsonb_array_elements(p_items) x;
  select s.id into v_id from create_sale_with_items(
    jsonb_build_object('branch_id', '00000000-0000-0000-0000-0000000000b1', 'subtotal', v_t, 'itbis_amount', 0, 'total', v_t,
                       'itbis_included', false, 'payment_method', 'cash', 'payment_status', 'paid', 'amount_paid', v_t,
                       'ncf_requested', false, 'restaurant_order_id', p_order),
    p_items) s;
  return v_id;
end $$;

create function pg_temp.sin_comprobante(p_sale uuid) returns void language plpgsql as $$
begin
  delete from ecf_documentos where sale_id = p_sale;
  perform set_config('sellalles.reemitiendo_ecf', 'on', true);
  update sales set ncf = null where id = p_sale;
  perform set_config('sellalles.reemitiendo_ecf', '', true);
end $$;

-- Devolver sin dinero de vuelta; [{sale_item_id, quantity}] de la línea de la venta con …p.
create function pg_temp.devolver(p_sale uuid, p_lineas jsonb) returns jsonb language sql as $$
  select devolver_articulos(p_sale, p_lineas, 'none', 'Prueba recetas')
$$;
create function pg_temp.dev(p_sale uuid, p text, p_qty numeric) returns jsonb language sql as $$
  select jsonb_build_array(jsonb_build_object('sale_item_id', si.id, 'quantity', p_qty))
    from sale_items si
   where si.sale_id = p_sale and si.product_id = ('00000000-0000-0000-0000-00000000' || p)::uuid
$$;

-- ¿Esta transacción tiene el candado de las recetas de la demo? pg_advisory_xact_lock con
-- una llave bigint sale en pg_locks partida: classid = sus 32 bits altos, objid = los 32
-- bajos, objsubid = 1.
create function pg_temp.candado() returns boolean language sql as $$
  select exists (
    select 1 from pg_locks l
     where l.locktype = 'advisory' and l.pid = pg_backend_pid() and l.granted and l.objsubid = 1
       and l.database = (select d.oid from pg_database d where d.datname = current_database())
       and ((l.classid::text::bigint << 32) | l.objid::text::bigint)
           = hashtextextended('recetas:00000000-0000-0000-0000-0000000000aa', 0))
$$;

-- S12. El candado de las recetas de la empresa. Corre antes que todo: el candado dura hasta
--      el final de la transacción, y desde R1 (guardar_receta lo toma) ya no se podría ver
--      si un camino lo toma o no. Sin recetas en la empresa, vender no lo toma. Con una
--      receta en la empresa lo toman vender un artículo normal (no solo un plato), anular,
--      devolver y guardar_receta; cada uno en un bloque que se deshace al final, que suelta
--      el candado (así cada uno se comprueba solo). Anular y devolver, con un cliente en la
--      venta (bloquean su fila antes del candado).
do $$
declare
  s uuid;
  v_venta boolean; v_anular boolean; v_devolver boolean; v_guardar boolean;
begin
  begin
    perform pg_temp.reiniciar();
    update products set stock = 5 where id = '00000000-0000-0000-0000-00000000f507';
    perform pg_temp.igual(pg_temp.candado(), false, 'al empezar');
    s := pg_temp.vender(pg_temp.art('f507', 1));
    perform pg_temp.sin_comprobante(s);
    perform pg_temp.igual(pg_temp.candado(), false, 'venta sin recetas en la empresa');

    begin
      insert into recipe_items (company_id, product_id, ingredient_id, quantity) values
        ('00000000-0000-0000-0000-0000000000aa', '00000000-0000-0000-0000-00000000f501', '00000000-0000-0000-0000-00000000f502', 1);
      perform pg_temp.vender(pg_temp.art('f507', 1));
      v_venta := pg_temp.candado();
      raise exception 'deshacer';
    exception when others then
      if sqlerrm is distinct from 'deshacer' then raise; end if;
    end;
    perform pg_temp.igual(pg_temp.candado(), false, 'deshacer el bloque lo suelta');

    begin
      insert into recipe_items (company_id, product_id, ingredient_id, quantity) values
        ('00000000-0000-0000-0000-0000000000aa', '00000000-0000-0000-0000-00000000f501', '00000000-0000-0000-0000-00000000f502', 1);
      update sales set customer_id = (select c.id from customers c where c.company_id = '00000000-0000-0000-0000-0000000000aa' order by c.created_at limit 1) where id = s;
      perform annul_sale(s, 'Prueba recetas', 'none');
      v_anular := pg_temp.candado();
      raise exception 'deshacer';
    exception when others then
      if sqlerrm is distinct from 'deshacer' then raise; end if;
    end;

    begin
      insert into recipe_items (company_id, product_id, ingredient_id, quantity) values
        ('00000000-0000-0000-0000-0000000000aa', '00000000-0000-0000-0000-00000000f501', '00000000-0000-0000-0000-00000000f502', 1);
      update sales set customer_id = (select c.id from customers c where c.company_id = '00000000-0000-0000-0000-0000000000aa' order by c.created_at limit 1) where id = s;
      perform pg_temp.devolver(s, pg_temp.dev(s, 'f507', 1));
      v_devolver := pg_temp.candado();
      raise exception 'deshacer';
    exception when others then
      if sqlerrm is distinct from 'deshacer' then raise; end if;
    end;

    begin
      perform pg_temp.receta('00000000-0000-0000-0000-00000000f501', null, jsonb_build_array(pg_temp.lin('f502', 1)));
      v_guardar := pg_temp.candado();
      raise exception 'deshacer';
    exception when others then
      if sqlerrm is distinct from 'deshacer' then raise; end if;
    end;

    perform pg_temp.igual(v_venta, true, 'vender un artículo normal con recetas en la empresa');
    perform pg_temp.igual(v_anular, true, 'anular');
    perform pg_temp.igual(v_devolver, true, 'devolver');
    perform pg_temp.igual(v_guardar, true, 'guardar_receta');
    perform pg_temp.igual(pg_temp.candado(), false, 'al terminar');
    insert into rec_resultado values ('S12 candado de las recetas', null);
  exception when others then
    insert into rec_resultado values ('S12 candado de las recetas', sqlerrm);
  end;
end $$;

-- R1. Guardar la receta del plato.
do $$
declare v_p uuid := '00000000-0000-0000-0000-00000000f501';
begin
  begin
    perform pg_temp.reiniciar();
    perform pg_temp.receta(v_p, null, jsonb_build_array(pg_temp.lin('f502', 0.75), pg_temp.lin('f503', 0.331)));
    perform pg_temp.igual((select count(*)::int from recipe_items where product_id = v_p), 2, 'dos filas');
    perform pg_temp.igual((select string_agg(ingredient_id::text || ':' || quantity::text, ',' order by position) from recipe_items where product_id = v_p),
      '00000000-0000-0000-0000-00000000f502:0.750,00000000-0000-0000-0000-00000000f503:0.331', 'en su orden');
    perform pg_temp.igual((select tracks_stock from products where id = v_p), false, 'el plato deja las existencias');
    perform pg_temp.igual((select cost from products where id = v_p), 62.22::numeric, 'costo de la receta');
    perform pg_temp.igual(_receta_costo(v_p), 62.22::numeric, '_receta_costo');
    perform pg_temp.igual(_receta_costo('00000000-0000-0000-0000-00000000f502'), null::numeric, 'sin receta, null');
    -- Guardar de nuevo reemplaza las líneas.
    perform pg_temp.receta(v_p, null, jsonb_build_array(pg_temp.lin('f503', 1)));
    perform pg_temp.igual((select count(*)::int from recipe_items where product_id = v_p), 1, 'reemplaza');
    perform pg_temp.igual((select cost from products where id = v_p), 120::numeric, 'costo nuevo');
    insert into rec_resultado values ('R1 guardar', null);
  exception when others then
    insert into rec_resultado values ('R1 guardar', sqlerrm);
  end;
end $$;

-- R2. Validaciones.
do $$
declare v_p text := '00000000-0000-0000-0000-00000000f501';
begin
  begin
    perform pg_temp.reiniciar();
    perform pg_temp.debe_fallar(format('select pg_temp.receta(%L, null, jsonb_build_array(pg_temp.lin(''f508'', 1)))', v_p),
      '«Otra sucursal prueba 4D» no es un artículo de esta sucursal.');
    update products set tracks_stock = false where id = '00000000-0000-0000-0000-00000000f507';
    perform pg_temp.debe_fallar(format('select pg_temp.receta(%L, null, jsonb_build_array(pg_temp.lin(''f507'', 1)))', v_p),
      '«Normal prueba 4D» no maneja existencias; no puede ser ingrediente.');
    perform pg_temp.debe_fallar(format('select pg_temp.receta(%L, null, jsonb_build_array(pg_temp.lin(''f501'', 1)))', v_p),
      'Un artículo no puede ser ingrediente de sí mismo.');
    perform pg_temp.debe_fallar(format('select pg_temp.receta(%L, null, jsonb_build_array(pg_temp.lin(''f502'', 1), pg_temp.lin(''f502'', 2)))', v_p),
      '«Arroz prueba 4D» va dos veces en la receta.');
    perform pg_temp.debe_fallar(format('select pg_temp.receta(%L, null, jsonb_build_array(pg_temp.lin(''f502'', 0)))', v_p),
      'La cantidad de «Arroz prueba 4D» debe ser mayor que cero, con hasta 3 decimales.');
    perform pg_temp.debe_fallar(format('select pg_temp.receta(%L, null, jsonb_build_array(pg_temp.lin(''f502'', 0.0001)))', v_p),
      'La cantidad de «Arroz prueba 4D» debe ser mayor que cero, con hasta 3 decimales.');
    perform pg_temp.debe_fallar(format('select pg_temp.receta(%L, null, jsonb_build_array(pg_temp.lin(''f502'', 1)))', '00000000-0000-0000-0000-00000000f5ff'),
      'Artículo no encontrado.');
    perform pg_temp.igual((select count(*)::int from recipe_items where company_id = '00000000-0000-0000-0000-0000000000aa'), 0, 'nada se guardó');
    -- Arroz ya es ingrediente del plato: no puede tener receta propia.
    perform pg_temp.receta(v_p::uuid, null, jsonb_build_array(pg_temp.lin('f502', 1)));
    perform pg_temp.debe_fallar($q$select pg_temp.receta('00000000-0000-0000-0000-00000000f502', null, jsonb_build_array(pg_temp.lin('f503', 1)))$q$,
      'Este artículo es ingrediente de otra receta; no puede tener receta propia.');
    insert into rec_resultado values ('R2 validaciones', null);
  exception when others then
    insert into rec_resultado values ('R2 validaciones', sqlerrm);
  end;
end $$;

-- R3. Receta de una opción.
do $$
declare v_p uuid := '00000000-0000-0000-0000-00000000f501'; v_o uuid := '00000000-0000-0000-0000-00000000f5d2';
begin
  begin
    perform pg_temp.reiniciar();
    perform pg_temp.receta(null, v_o, jsonb_build_array(pg_temp.lin('f504', 0.331)));
    perform pg_temp.igual((select count(*)::int from recipe_items where option_id = v_o and product_id is null), 1, 'fila de la opción');
    perform pg_temp.igual((select quantity from recipe_items where option_id = v_o), 0.331::numeric, 'cantidad');
    perform pg_temp.igual((select tracks_stock from products where id = v_p), true, 'el plato no cambia (existencias)');
    perform pg_temp.igual((select cost from products where id = v_p), 0::numeric, 'el plato no cambia (costo)');
    insert into rec_resultado values ('R3 opción', null);
  exception when others then
    insert into rec_resultado values ('R3 opción', sqlerrm);
  end;
end $$;

-- R4. Protección de tracks_stock.
do $$
declare v_p text := '00000000-0000-0000-0000-00000000f501';
begin
  begin
    perform pg_temp.reiniciar();
    perform pg_temp.receta(v_p::uuid, null, jsonb_build_array(pg_temp.lin('f502', 0.75), pg_temp.lin('f503', 0.331)));
    perform pg_temp.debe_fallar(format('update products set tracks_stock = true where id = %L', v_p),
      'Este artículo tiene receta. Quita la receta para manejar sus existencias.');
    perform pg_temp.debe_fallar($q$update products set tracks_stock = false where id = '00000000-0000-0000-0000-00000000f502'$q$,
      'Este artículo es ingrediente de una receta. Quítalo de las recetas para dejar de contar sus existencias.');
    perform pg_temp.receta(v_p::uuid, null, '[]'::jsonb);
    perform pg_temp.igual((select count(*)::int from recipe_items where product_id = v_p::uuid), 0, 'sin filas');
    update products set tracks_stock = true where id = v_p::uuid;
    perform pg_temp.igual((select tracks_stock from products where id = v_p::uuid), true, 'ya se puede encender');
    update products set tracks_stock = false where id = '00000000-0000-0000-0000-00000000f502';
    perform pg_temp.igual((select tracks_stock from products where id = '00000000-0000-0000-0000-00000000f502'), false, 'y Arroz ya no es ingrediente');
    perform pg_temp.igual((select cost from products where id = v_p::uuid), 62.22::numeric, 'quitar la receta deja el último costo');
    insert into rec_resultado values ('R4 protección', null);
  exception when others then
    insert into rec_resultado values ('R4 protección', sqlerrm);
  end;
end $$;

-- R5. El costo del plato sigue al del ingrediente.
do $$
declare v_p uuid := '00000000-0000-0000-0000-00000000f501';
begin
  begin
    perform pg_temp.reiniciar();
    perform pg_temp.receta(v_p, null, jsonb_build_array(pg_temp.lin('f502', 0.75), pg_temp.lin('f503', 0.331)));
    update products set cost = 40 where id = '00000000-0000-0000-0000-00000000f502';
    perform pg_temp.igual((select cost from products where id = v_p), 69.72::numeric, 'Arroz a 40');
    update products set cost = 100 where id = '00000000-0000-0000-0000-00000000f504';
    perform pg_temp.igual((select cost from products where id = v_p), 69.72::numeric, 'un artículo fuera de la receta no mueve el costo');
    insert into rec_resultado values ('R5 costo al día', null);
  exception when others then
    insert into rec_resultado values ('R5 costo al día', sqlerrm);
  end;
end $$;

-- R6. Permisos.
do $$
declare v_p text := '00000000-0000-0000-0000-00000000f501';
begin
  begin
    perform pg_temp.reiniciar();
    perform pg_temp.como('cc56c633-4b6c-4a8e-a7e8-6ee3a1934566');
    perform pg_temp.debe_fallar(format('select pg_temp.receta(%L, null, jsonb_build_array(pg_temp.lin(''f502'', 1)))', v_p),
      'Tu rol no permite cambiar recetas.');
    perform pg_temp.como('92381752-13b2-4f43-8b09-612647754599');
    perform pg_temp.receta(v_p::uuid, null, jsonb_build_array(pg_temp.lin('f502', 1)));
    set local role authenticated;
    perform pg_temp.debe_fallar($q$insert into recipe_items (company_id, product_id, ingredient_id, quantity)
      values ('00000000-0000-0000-0000-0000000000aa', '00000000-0000-0000-0000-00000000f501', '00000000-0000-0000-0000-00000000f503', 1)$q$,
      'permission denied for table recipe_items');
    perform pg_temp.debe_fallar($q$delete from recipe_items$q$, 'permission denied for table recipe_items');
    reset role;
    perform pg_temp.igual(has_function_privilege('anon', 'public.guardar_receta(uuid,uuid,jsonb)', 'execute'), false, 'anon no ejecuta');
    perform pg_temp.igual(has_function_privilege('authenticated', 'public.guardar_receta(uuid,uuid,jsonb)', 'execute'), true, 'authenticated sí');
    perform pg_temp.igual(has_function_privilege('authenticated', 'public._receta_costo(uuid)', 'execute'), false, 'el helper no se llama desde fuera');
    insert into rec_resultado values ('R6 permisos', null);
  exception when others then
    reset role;
    insert into rec_resultado values ('R6 permisos', sqlerrm);
  end;
end $$;

-- R7. Ninguna clave primaria o única con dos columnas (PostgREST la tomaría por tabla puente).
do $$
begin
  begin
    perform pg_temp.igual((select count(*)::int from pg_constraint
                            where conrelid = 'public.recipe_items'::regclass and contype in ('p', 'u') and array_length(conkey, 1) > 1), 0, 'claves compuestas');
    perform pg_temp.igual((select count(*)::int from pg_index
                            where indrelid = 'public.recipe_items'::regclass and indisunique and indnatts > 1), 0, 'índices únicos compuestos');
    insert into rec_resultado values ('R7 sin puentes', null);
  exception when others then
    insert into rec_resultado values ('R7 sin puentes', sqlerrm);
  end;
end $$;

-- =============================================================================
-- S1–S11: al vender bajan los ingredientes; anular y devolver los reponen (Task 2).
-- =============================================================================

-- Las ventas son las de arriba (pg_temp.vender). Los pedidos son de mostrador (la
-- Principal cobra al final; el 10 % es solo en mesa), por las RPC de restaurante.sql. El
-- Plato y el Plato B (sin receta propia, costo 80, con su opción «Con pollo») entran al
-- menú de la Principal.
insert into products (id, company_id, branch_id, name, price, cost, stock, unit, tracks_stock) values
  ('00000000-0000-0000-0000-00000000f509', '00000000-0000-0000-0000-0000000000aa', '00000000-0000-0000-0000-0000000000b1', 'Plato B prueba 4D', 200, 80, 0, 'und', false);
insert into product_option_groups (id, company_id, product_id, name, min_select, max_select, position) values
  ('00000000-0000-0000-0000-00000000f5c2', '00000000-0000-0000-0000-0000000000aa', '00000000-0000-0000-0000-00000000f509', 'Salsa', 1, 1, 0);
insert into product_options (id, company_id, group_id, name, price_delta, position) values
  ('00000000-0000-0000-0000-00000000f5d3', '00000000-0000-0000-0000-0000000000aa', '00000000-0000-0000-0000-00000000f5c2', 'Con pollo', 0, 0);
insert into restaurant_menu_items (company_id, branch_id, product_id) values
  ('00000000-0000-0000-0000-0000000000aa', '00000000-0000-0000-0000-0000000000b1', '00000000-0000-0000-0000-00000000f501'),
  ('00000000-0000-0000-0000-0000000000aa', '00000000-0000-0000-0000-0000000000b1', '00000000-0000-0000-0000-00000000f509');

-- Estado de partida de las ventas: el de reiniciar con el Plato [Arroz 0.75, Pollo 0.331],
-- su opción Res [Res 0.331] y el Combo [Refresco 1].
create function pg_temp.recetas() returns void language plpgsql as $$
begin
  perform pg_temp.reiniciar();
  perform pg_temp.receta('00000000-0000-0000-0000-00000000f501', null, jsonb_build_array(pg_temp.lin('f502', 0.75), pg_temp.lin('f503', 0.331)));
  perform pg_temp.receta(null, '00000000-0000-0000-0000-00000000f5d2', jsonb_build_array(pg_temp.lin('f504', 0.331)));
  perform pg_temp.receta('00000000-0000-0000-0000-00000000f506', null, jsonb_build_array(pg_temp.lin('f505', 1)));
end $$;

-- Un pedido de mostrador de la Principal, y un plato (…p con su opción …o).
create function pg_temp.pedido() returns uuid language sql as $$
  select (restaurante_abrir_pedido('00000000-0000-0000-0000-0000000000b1', 'counter', null, null, null, null)).id
$$;
create function pg_temp.plato(p_order uuid, p text, p_qty numeric, p_opcion text) returns uuid language sql as $$
  select (restaurante_agregar_plato(p_order, ('00000000-0000-0000-0000-00000000' || p)::uuid, p_qty,
          array[('00000000-0000-0000-0000-00000000' || p_opcion)::uuid], null, false)).id
$$;

-- La línea de la venta de un plato del pedido, con la cantidad dada, como la arma el cobro.
create function pg_temp.linea_plato(p_item uuid, p_qty numeric) returns jsonb language sql as $$
  select jsonb_build_array(jsonb_build_object(
           'product_id', it.product_id, 'product_name', it.name, 'quantity', p_qty,
           'price', p.price, 'custom_price', it.unit_price, 'itbis', false, 'unit', 'und',
           'restaurant_item_id', it.id))
    from restaurant_order_items it
    join products p on p.id = it.product_id
   where it.id = p_item
$$;

create function pg_temp.costo(p_sale uuid, p text) returns numeric language sql as $$
  select cost from sale_items where sale_id = p_sale and product_id = ('00000000-0000-0000-0000-00000000' || p)::uuid
$$;

-- Las copias de lo que bajó en la venta («Arroz 1.5 a 30 (volvió 0)», por ingrediente);
-- null si no hay. Por SQL dinámico: sin la migración de la Task 2 no hay tabla ni copias,
-- y S10 (como hoy) pasa igual.
create function pg_temp.copias(p_sale uuid) returns text language plpgsql as $$
declare v text;
begin
  if to_regclass('public.sale_item_ingredients') is null then
    return null;
  end if;
  execute $q$
    select string_agg(format('%s %s a %s (volvió %s)', replace(p.name, ' prueba 4D', ''), trim_scale(c.quantity),
                             trim_scale(c.cost), trim_scale(c.returned_quantity)), ', ' order by p.name, c.quantity)
      from sale_item_ingredients c
      join sale_items si on si.id = c.sale_item_id
      join products p on p.id = c.ingredient_id
     where si.sale_id = $1$q$ into v using p_sale;
  return v;
end $$;

-- S1. Venta del POS de 2 platos, por la API: bajan 1.5 de Arroz y 0.662 de Pollo, la
--     línea cuesta 62.22 y quedan 2 copias con el costo de cada ingrediente. La FK
--     diferida de las copias se comprueba en el acto: apuntan a la línea grabada.
do $$
declare s uuid;
begin
  begin
    perform pg_temp.recetas();
    set local role authenticated;
    s := pg_temp.vender(pg_temp.art('f501', 2));
    reset role;
    perform pg_temp.igual(pg_temp.existencia('f502'), 8.5::numeric, 'Arroz');
    perform pg_temp.igual(pg_temp.existencia('f503'), 4.338::numeric, 'Pollo');
    perform pg_temp.igual(pg_temp.costo(s, 'f501'), 62.22::numeric, 'costo de la línea');
    perform pg_temp.igual(pg_temp.copias(s), 'Arroz 1.5 a 30 (volvió 0), Pollo 0.662 a 120 (volvió 0)', 'copias');
    set constraints sale_item_ingredients_sale_item_id_fkey immediate;
    set constraints sale_item_ingredients_sale_item_id_fkey deferred;
    insert into rec_resultado values ('S1 venta del POS', null);
  exception when others then
    reset role;
    insert into rec_resultado values ('S1 venta del POS', sqlerrm);
  end;
end $$;

-- S2. Nunca se cae: con 0.5 de Arroz, 1 plato entra y el Arroz queda en −0.25.
do $$
declare s uuid;
begin
  begin
    perform pg_temp.recetas();
    update products set stock = 0.5 where id = '00000000-0000-0000-0000-00000000f502';
    s := pg_temp.vender(pg_temp.art('f501', 1));
    perform pg_temp.igual(pg_temp.existencia('f502'), -0.25::numeric, 'Arroz');
    perform pg_temp.igual(pg_temp.existencia('f503'), 4.669::numeric, 'Pollo');
    perform pg_temp.igual(pg_temp.copias(s), 'Arroz 0.75 a 30 (volvió 0), Pollo 0.331 a 120 (volvió 0)', 'copias');
    insert into rec_resultado values ('S2 nunca se cae', null);
  exception when others then
    insert into rec_resultado values ('S2 nunca se cae', sqlerrm);
  end;
end $$;

-- S3. El Refresco es ingrediente del Combo: vendido solo, con 0 en existencia, entra y
--     queda en −1 (sin copias: no tiene receta). El artículo normal en 0 falla como hoy.
do $$
declare s uuid;
begin
  begin
    perform pg_temp.recetas();
    update products set stock = 0 where id = '00000000-0000-0000-0000-00000000f505';
    set local role authenticated;
    s := pg_temp.vender(pg_temp.art('f505', 1));
    perform pg_temp.debe_fallar($q$select pg_temp.vender(pg_temp.art('f507', 1))$q$, 'Stock insuficiente para completar la venta.');
    reset role;
    perform pg_temp.igual(pg_temp.existencia('f505'), -1::numeric, 'Refresco');
    perform pg_temp.igual(pg_temp.copias(s), null::text, 'sin copias');
    perform pg_temp.igual(pg_temp.existencia('f507'), 0::numeric, 'el normal no baja');
    insert into rec_resultado values ('S3 ingrediente vendido solo', null);
  exception when others then
    reset role;
    insert into rec_resultado values ('S3 ingrediente vendido solo', sqlerrm);
  end;
end $$;

-- S4. Combo y Refresco en la misma venta, con 1 Refresco: entra en los dos órdenes y el
--     Refresco queda en −1.
do $$
declare s uuid;
begin
  begin
    perform pg_temp.recetas();
    set local role authenticated;
    s := pg_temp.vender(pg_temp.art('f506', 1) || pg_temp.art('f505', 1));
    reset role;
    perform pg_temp.igual(pg_temp.existencia('f505'), -1::numeric, 'Combo primero');
    perform pg_temp.igual(pg_temp.copias(s), 'Refresco 1 a 25 (volvió 0)', 'copia del Combo');
    perform pg_temp.igual(pg_temp.costo(s, 'f506'), 25::numeric, 'costo del Combo');
    update products set stock = 1 where id = '00000000-0000-0000-0000-00000000f505';
    set local role authenticated;
    s := pg_temp.vender(pg_temp.art('f505', 1) || pg_temp.art('f506', 1));
    reset role;
    perform pg_temp.igual(pg_temp.existencia('f505'), -1::numeric, 'Refresco primero');
    insert into rec_resultado values ('S4 orden de las líneas', null);
  exception when others then
    reset role;
    insert into rec_resultado values ('S4 orden de las líneas', sqlerrm);
  end;
end $$;

-- S5. Plato del pedido ×2 con la opción Res, cobrado en dos partes: cada venta baja lo de
--     un plato (Arroz 0.75, Pollo 0.331, Res 0.331) y la línea cuesta 62.22 + 49.65.
do $$
declare o uuid; x uuid; s1 uuid; s2 uuid;
begin
  begin
    perform pg_temp.recetas();
    set local role authenticated;
    o := pg_temp.pedido();
    x := pg_temp.plato(o, 'f501', 2, 'f5d2');
    perform restaurante_preparar_parte(o, jsonb_build_array(jsonb_build_object('item_id', x, 'quantity', 1)));
    s1 := pg_temp.vender(pg_temp.linea_plato(x, 1), o);
    reset role;
    perform pg_temp.igual(pg_temp.existencia('f502'), 9.25::numeric, 'Arroz, primera parte');
    perform pg_temp.igual(pg_temp.existencia('f503'), 4.669::numeric, 'Pollo, primera parte');
    perform pg_temp.igual(pg_temp.existencia('f504'), 4.669::numeric, 'Res, primera parte');
    perform pg_temp.igual(pg_temp.costo(s1, 'f501'), 111.87::numeric, 'costo de la línea');
    perform pg_temp.igual(pg_temp.copias(s1), 'Arroz 0.75 a 30 (volvió 0), Pollo 0.331 a 120 (volvió 0), Res 0.331 a 150 (volvió 0)',
                          'copias de la primera parte');
    set local role authenticated;
    s2 := pg_temp.vender(pg_temp.linea_plato(x, 1), o);
    reset role;
    perform pg_temp.igual(pg_temp.existencia('f502'), 8.5::numeric, 'Arroz, segunda parte');
    perform pg_temp.igual(pg_temp.existencia('f503'), 4.338::numeric, 'Pollo, segunda parte');
    perform pg_temp.igual(pg_temp.existencia('f504'), 4.338::numeric, 'Res, segunda parte');
    perform pg_temp.igual(pg_temp.copias(s2), pg_temp.copias(s1), 'copias de la segunda parte');
    perform pg_temp.igual((select status from restaurant_orders where id = o), 'paid', 'cuenta cobrada');
    insert into rec_resultado values ('S5 opciones y partes', null);
  exception when others then
    reset role;
    insert into rec_resultado values ('S5 opciones y partes', sqlerrm);
  end;
end $$;

-- S6. Anular devuelve lo que se descontó aunque la receta haya cambiado a [Arroz 2].
do $$
declare s uuid;
begin
  begin
    perform pg_temp.recetas();
    s := pg_temp.vender(pg_temp.art('f501', 1));
    perform pg_temp.igual(pg_temp.existencia('f502'), 9.25::numeric, 'Arroz al vender');
    perform pg_temp.receta('00000000-0000-0000-0000-00000000f501', null, jsonb_build_array(pg_temp.lin('f502', 2)));
    perform pg_temp.sin_comprobante(s);
    perform annul_sale(s, 'Prueba recetas', 'none');
    perform pg_temp.igual(pg_temp.existencia('f502'), 10::numeric, 'Arroz');
    perform pg_temp.igual(pg_temp.existencia('f503'), 5::numeric, 'Pollo');
    perform pg_temp.igual(pg_temp.copias(s), 'Arroz 0.75 a 30 (volvió 0.75), Pollo 0.331 a 120 (volvió 0.331)', 'copias');
    insert into rec_resultado values ('S6 anular con receta cambiada', null);
  exception when others then
    insert into rec_resultado values ('S6 anular con receta cambiada', sqlerrm);
  end;
end $$;

-- S7. Plato del pedido ×2 en cocina, cobrado en una venta: devolver 1 devuelve la mitad
--     de cada copia; devolver el otro, lo que falta, y las copias quedan exactas.
do $$
declare o uuid; x uuid; s uuid;
begin
  begin
    perform pg_temp.recetas();
    o := pg_temp.pedido();
    x := pg_temp.plato(o, 'f501', 2, 'f5d2');
    perform restaurante_enviar_a_cocina(o, false);
    perform pg_temp.igual((select status from restaurant_order_items where id = x), 'in_kitchen', 'en cocina');
    s := pg_temp.vender(pg_temp.linea_plato(x, 2), o);
    perform pg_temp.sin_comprobante(s);
    perform pg_temp.igual(pg_temp.existencia('f502'), 8.5::numeric, 'Arroz al vender');
    perform pg_temp.devolver(s, pg_temp.dev(s, 'f501', 1));
    perform pg_temp.igual(pg_temp.existencia('f502'), 9.25::numeric, 'Arroz, primera');
    perform pg_temp.igual(pg_temp.existencia('f503'), 4.669::numeric, 'Pollo, primera');
    perform pg_temp.igual(pg_temp.existencia('f504'), 4.669::numeric, 'Res, primera');
    perform pg_temp.igual(pg_temp.copias(s), 'Arroz 1.5 a 30 (volvió 0.75), Pollo 0.662 a 120 (volvió 0.331), Res 0.662 a 150 (volvió 0.331)',
                          'copias, primera');
    perform pg_temp.devolver(s, pg_temp.dev(s, 'f501', 1));
    perform pg_temp.igual(pg_temp.existencia('f502'), 10::numeric, 'Arroz, segunda');
    perform pg_temp.igual(pg_temp.existencia('f503'), 5::numeric, 'Pollo, segunda');
    perform pg_temp.igual(pg_temp.existencia('f504'), 5::numeric, 'Res, segunda');
    perform pg_temp.igual(pg_temp.copias(s), 'Arroz 1.5 a 30 (volvió 1.5), Pollo 0.662 a 120 (volvió 0.662), Res 0.662 a 150 (volvió 0.662)',
                          'copias, segunda');
    insert into rec_resultado values ('S7 devolver en cocina', null);
  exception when others then
    insert into rec_resultado values ('S7 devolver en cocina', sqlerrm);
  end;
end $$;

-- S8. Lo que no vuelve: un plato del pedido ya listo, y el plato de una venta del POS. El
--     artículo normal de esa venta vuelve como hoy.
do $$
declare o uuid; x uuid; s uuid;
begin
  begin
    perform pg_temp.recetas();
    o := pg_temp.pedido();
    x := pg_temp.plato(o, 'f501', 1, 'f5d1');
    perform restaurante_enviar_a_cocina(o, false);
    perform restaurante_marcar_listo(t.id) from restaurant_kitchen_tickets t where t.item_id = x;
    perform pg_temp.igual((select status from restaurant_order_items where id = x), 'ready', 'listo');
    s := pg_temp.vender(pg_temp.linea_plato(x, 1), o);
    perform pg_temp.sin_comprobante(s);
    perform pg_temp.devolver(s, pg_temp.dev(s, 'f501', 1));
    perform pg_temp.igual(pg_temp.existencia('f502'), 9.25::numeric, 'Arroz, listo');
    perform pg_temp.igual(pg_temp.existencia('f503'), 4.669::numeric, 'Pollo, listo');
    perform pg_temp.igual(pg_temp.copias(s), 'Arroz 0.75 a 30 (volvió 0), Pollo 0.331 a 120 (volvió 0)', 'copias, listo');

    update products set stock = 5 where id = '00000000-0000-0000-0000-00000000f507';
    s := pg_temp.vender(pg_temp.art('f501', 1) || pg_temp.art('f507', 1));
    perform pg_temp.sin_comprobante(s);
    perform pg_temp.igual(pg_temp.existencia('f507'), 4::numeric, 'el normal baja');
    perform pg_temp.devolver(s, pg_temp.dev(s, 'f501', 1) || pg_temp.dev(s, 'f507', 1));
    perform pg_temp.igual(pg_temp.existencia('f502'), 8.5::numeric, 'Arroz, sin pedido');
    perform pg_temp.igual(pg_temp.existencia('f503'), 4.338::numeric, 'Pollo, sin pedido');
    perform pg_temp.igual(pg_temp.copias(s), 'Arroz 0.75 a 30 (volvió 0), Pollo 0.331 a 120 (volvió 0)', 'copias, sin pedido');
    perform pg_temp.igual(pg_temp.existencia('f507'), 5::numeric, 'el normal vuelve');
    insert into rec_resultado values ('S8 devolver listo o sin pedido', null);
  exception when others then
    insert into rec_resultado values ('S8 devolver listo o sin pedido', sqlerrm);
  end;
end $$;

-- S9. Plato B sin receta propia (costo 80) con la opción «Con pollo» [Pollo 0.5]: la
--     línea cuesta 80 + 60 y baja solo el Pollo.
do $$
declare o uuid; x uuid; s uuid;
begin
  begin
    perform pg_temp.recetas();
    perform pg_temp.receta(null, '00000000-0000-0000-0000-00000000f5d3', jsonb_build_array(pg_temp.lin('f503', 0.5)));
    o := pg_temp.pedido();
    x := pg_temp.plato(o, 'f509', 1, 'f5d3');
    s := pg_temp.vender(pg_temp.linea_plato(x, 1), o);
    perform pg_temp.igual(pg_temp.costo(s, 'f509'), 140::numeric, 'costo de la línea');
    perform pg_temp.igual(pg_temp.existencia('f503'), 4.5::numeric, 'Pollo');
    perform pg_temp.igual(pg_temp.existencia('f502'), 10::numeric, 'Arroz no baja');
    perform pg_temp.igual(pg_temp.copias(s), 'Pollo 0.5 a 120 (volvió 0)', 'copias');
    insert into rec_resultado values ('S9 opción sin receta del plato', null);
  exception when others then
    insert into rec_resultado values ('S9 opción sin receta del plato', sqlerrm);
  end;
end $$;

-- S10. Sin recetas, como hoy: el artículo normal baja, con su costo y sin copias.
do $$
declare s uuid;
begin
  begin
    perform pg_temp.reiniciar();
    update products set stock = 5 where id = '00000000-0000-0000-0000-00000000f507';
    s := pg_temp.vender(pg_temp.art('f507', 2));
    perform pg_temp.igual(pg_temp.existencia('f507'), 3::numeric, 'existencia');
    perform pg_temp.igual(pg_temp.costo(s, 'f507'), 10::numeric, 'costo de la línea');
    perform pg_temp.igual(pg_temp.copias(s), null::text, 'sin copias');
    insert into rec_resultado values ('S10 sin recetas', null);
  exception when others then
    insert into rec_resultado values ('S10 sin recetas', sqlerrm);
  end;
end $$;

-- S11. Ninguna clave primaria o única con dos columnas en las copias, y _receta_descontar
--      no se llama suelta por la API (aunque authenticated la ejecute, para el trigger).
do $$
declare s uuid;
begin
  begin
    perform pg_temp.recetas();
    s := pg_temp.vender(pg_temp.art('f501', 1));
    perform pg_temp.igual((select count(*)::int from pg_constraint
                            where conrelid = 'public.sale_item_ingredients'::regclass and contype in ('p', 'u') and array_length(conkey, 1) > 1), 0, 'claves compuestas');
    perform pg_temp.igual((select count(*)::int from pg_index
                            where indrelid = 'public.sale_item_ingredients'::regclass and indisunique and indnatts > 1), 0, 'índices únicos compuestos');
    set local role authenticated;
    perform pg_temp.debe_fallar(format('select _receta_descontar(si) from sale_items si where si.sale_id = %L', s),
      'Solo se usa al grabar una venta.');
    reset role;
    perform pg_temp.igual(pg_temp.existencia('f502'), 9.25::numeric, 'la llamada no bajó nada');
    perform pg_temp.igual(has_function_privilege('anon', 'public._receta_descontar(public.sale_items)', 'execute'), false, 'anon no ejecuta');
    insert into rec_resultado values ('S11 sin puentes ni llamadas sueltas', null);
  exception when others then
    reset role;
    insert into rec_resultado values ('S11 sin puentes ni llamadas sueltas', sqlerrm);
  end;
end $$;

-- (S12, el candado de las recetas, está arriba: corre antes que todo.)

-- S13. El Plato vendido en una presentación de 2 (units_per 2): baja lo de 2 platos (Arroz
--      1.5, Pollo 0.662) y la línea cuesta 2 × 62.22 = 124.44.
do $$
declare s uuid;
begin
  begin
    perform pg_temp.recetas();
    insert into product_presentations (id, company_id, branch_id, product_id, name, units, price) values
      ('00000000-0000-0000-0000-00000000f5f1', '00000000-0000-0000-0000-0000000000aa', '00000000-0000-0000-0000-0000000000b1',
       '00000000-0000-0000-0000-00000000f501', 'Doble prueba 4D', 2, 480);
    s := pg_temp.vender(jsonb_build_array(jsonb_build_object(
           'product_id', '00000000-0000-0000-0000-00000000f501', 'product_name', 'Plato prueba 4D', 'quantity', 1,
           'price', 480, 'itbis', false, 'unit', 'und',
           'presentation_id', '00000000-0000-0000-0000-00000000f5f1', 'units_per', 2)));
    perform pg_temp.igual((select units_per from sale_items where sale_id = s), 2::numeric, 'units_per de la línea');
    perform pg_temp.igual(pg_temp.existencia('f502'), 8.5::numeric, 'Arroz');
    perform pg_temp.igual(pg_temp.existencia('f503'), 4.338::numeric, 'Pollo');
    perform pg_temp.igual(pg_temp.costo(s, 'f501'), 124.44::numeric, 'costo de la línea');
    perform pg_temp.igual(pg_temp.copias(s), 'Arroz 1.5 a 30 (volvió 0), Pollo 0.662 a 120 (volvió 0)', 'copias');
    insert into rec_resultado values ('S13 presentación de 2', null);
  exception when others then
    insert into rec_resultado values ('S13 presentación de 2', sqlerrm);
  end;
end $$;

-- S14. Plato del pedido ×1.5 en cocina, cobrado en una venta y devuelto en tres partes de
--      0.5. Las copias: Arroz 1.125 (0.75 × 1.5) y Pollo 0.497 (0.4965 a 3 decimales). El
--      Pollo vuelve 0.166 + 0.166 + 0.165 (la última, lo que falta: la copia queda exacta)
--      y el Arroz 0.375 tres veces.
do $$
declare o uuid; x uuid; s uuid;
begin
  begin
    perform pg_temp.recetas();
    o := pg_temp.pedido();
    x := pg_temp.plato(o, 'f501', 1.5, 'f5d1');
    perform restaurante_enviar_a_cocina(o, false);
    s := pg_temp.vender(pg_temp.linea_plato(x, 1.5), o);
    perform pg_temp.sin_comprobante(s);
    perform pg_temp.igual(pg_temp.copias(s), 'Arroz 1.125 a 30 (volvió 0), Pollo 0.497 a 120 (volvió 0)', 'copias al vender');
    perform pg_temp.igual(pg_temp.existencia('f502'), 8.875::numeric, 'Arroz al vender');
    perform pg_temp.igual(pg_temp.existencia('f503'), 4.503::numeric, 'Pollo al vender');
    perform pg_temp.devolver(s, pg_temp.dev(s, 'f501', 0.5));
    perform pg_temp.igual(pg_temp.existencia('f503'), 4.669::numeric, 'Pollo, primera (0.166)');
    perform pg_temp.igual(pg_temp.existencia('f502'), 9.25::numeric, 'Arroz, primera (0.375)');
    perform pg_temp.devolver(s, pg_temp.dev(s, 'f501', 0.5));
    perform pg_temp.igual(pg_temp.existencia('f503'), 4.835::numeric, 'Pollo, segunda (0.166)');
    perform pg_temp.igual(pg_temp.existencia('f502'), 9.625::numeric, 'Arroz, segunda (0.375)');
    perform pg_temp.igual(pg_temp.copias(s), 'Arroz 1.125 a 30 (volvió 0.75), Pollo 0.497 a 120 (volvió 0.332)', 'copias, segunda');
    perform pg_temp.devolver(s, pg_temp.dev(s, 'f501', 0.5));
    perform pg_temp.igual(pg_temp.existencia('f503'), 5::numeric, 'Pollo, tercera (0.165)');
    perform pg_temp.igual(pg_temp.existencia('f502'), 10::numeric, 'Arroz, tercera (0.375)');
    perform pg_temp.igual(pg_temp.copias(s), 'Arroz 1.125 a 30 (volvió 1.125), Pollo 0.497 a 120 (volvió 0.497)', 'copias exactas');
    insert into rec_resultado values ('S14 devolver en tres partes', null);
  exception when others then
    insert into rec_resultado values ('S14 devolver en tres partes', sqlerrm);
  end;
end $$;

-- S15. Plato del pedido ×2 con Res, en cocina, cobrado en dos partes (4B): devolver la
--      primera venta devuelve solo lo que bajó esa venta (un plato) y deja la segunda como
--      estaba; devolver la segunda devuelve el resto, y las copias de las dos quedan exactas.
do $$
declare o uuid; x uuid; s1 uuid; s2 uuid;
begin
  begin
    perform pg_temp.recetas();
    o := pg_temp.pedido();
    x := pg_temp.plato(o, 'f501', 2, 'f5d2');
    perform restaurante_enviar_a_cocina(o, false);
    perform restaurante_preparar_parte(o, jsonb_build_array(jsonb_build_object('item_id', x, 'quantity', 1)));
    s1 := pg_temp.vender(pg_temp.linea_plato(x, 1), o);
    s2 := pg_temp.vender(pg_temp.linea_plato(x, 1), o);
    perform pg_temp.sin_comprobante(s1);
    perform pg_temp.sin_comprobante(s2);
    perform pg_temp.igual((select status from restaurant_orders where id = o), 'paid', 'cuenta cobrada');
    perform pg_temp.igual((select status from restaurant_order_items where id = x), 'in_kitchen', 'en cocina');
    perform pg_temp.igual(pg_temp.existencia('f502'), 8.5::numeric, 'Arroz al cobrar');
    perform pg_temp.devolver(s1, pg_temp.dev(s1, 'f501', 1));
    perform pg_temp.igual(pg_temp.existencia('f502'), 9.25::numeric, 'Arroz, primera parte');
    perform pg_temp.igual(pg_temp.existencia('f503'), 4.669::numeric, 'Pollo, primera parte');
    perform pg_temp.igual(pg_temp.existencia('f504'), 4.669::numeric, 'Res, primera parte');
    perform pg_temp.igual(pg_temp.copias(s1), 'Arroz 0.75 a 30 (volvió 0.75), Pollo 0.331 a 120 (volvió 0.331), Res 0.331 a 150 (volvió 0.331)',
                          'copias de la primera parte');
    perform pg_temp.igual(pg_temp.copias(s2), 'Arroz 0.75 a 30 (volvió 0), Pollo 0.331 a 120 (volvió 0), Res 0.331 a 150 (volvió 0)',
                          'la segunda parte no se toca');
    perform pg_temp.igual((select status from restaurant_order_items where id = x), 'in_kitchen', 'el plato que queda sigue en cocina');
    perform pg_temp.devolver(s2, pg_temp.dev(s2, 'f501', 1));
    perform pg_temp.igual(pg_temp.existencia('f502'), 10::numeric, 'Arroz, segunda parte');
    perform pg_temp.igual(pg_temp.existencia('f503'), 5::numeric, 'Pollo, segunda parte');
    perform pg_temp.igual(pg_temp.existencia('f504'), 5::numeric, 'Res, segunda parte');
    perform pg_temp.igual(pg_temp.copias(s2), 'Arroz 0.75 a 30 (volvió 0.75), Pollo 0.331 a 120 (volvió 0.331), Res 0.331 a 150 (volvió 0.331)',
                          'copias de la segunda parte');
    insert into rec_resultado values ('S15 partes devueltas en cocina', null);
  exception when others then
    insert into rec_resultado values ('S15 partes devueltas en cocina', sqlerrm);
  end;
end $$;

-- =============================================================================
-- T1–T8: el Restaurante pregunta si vender igual, marca lo que falta y reporta (Task 3).
-- =============================================================================

-- El Refresco (ingrediente del Combo) y el artículo normal entran al menú de la Principal,
-- y una mesa para el QR.
insert into restaurant_menu_items (company_id, branch_id, product_id) values
  ('00000000-0000-0000-0000-0000000000aa', '00000000-0000-0000-0000-0000000000b1', '00000000-0000-0000-0000-00000000f505'),
  ('00000000-0000-0000-0000-0000000000aa', '00000000-0000-0000-0000-0000000000b1', '00000000-0000-0000-0000-00000000f507');
insert into restaurant_places (id, company_id, branch_id, name) values
  ('00000000-0000-0000-0000-00000000f5e1', '00000000-0000-0000-0000-0000000000aa', '00000000-0000-0000-0000-0000000000b1', 'Mesa prueba 4D');

-- Debe fallar con el mensaje exacto y la pista 'vender_igual' (la que lee la app para
-- preguntar «¿Vender igual?»).
create function pg_temp.pregunta(p_sql text, p_msg text) returns void
language plpgsql as $$
declare v_hint text;
begin
  begin
    execute p_sql;
  exception when others then
    get stacked diagnostics v_hint = pg_exception_hint;
    if sqlerrm is distinct from p_msg or v_hint is distinct from 'vender_igual' then
      raise exception 'falló con otro mensaje: % [pista %] (esperaba % [pista vender_igual])', sqlerrm, v_hint, p_msg;
    end if;
    return;
  end;
  raise exception 'no preguntó: %', p_sql;
end $$;

-- Lo que falta según restaurante_faltantes en la Principal, solo de los artículos de prueba
-- («plato|opción|ingrediente», sin « prueba 4D»). En plpgsql: sin la migración de la Task 3
-- la función no existe y el archivo tiene que cargar igual.
create function pg_temp.faltantes() returns text language plpgsql as $$
begin
  return (
    select string_agg(format('%s|%s|%s', replace(p.name, ' prueba 4D', ''), coalesce(o.name, '-'),
                             replace(f.ingrediente, ' prueba 4D', '')), ', ' order by p.name, o.name nulls first)
      from restaurante_faltantes('00000000-0000-0000-0000-0000000000b1') f
      join products p on p.id = f.product_id
      left join product_options o on o.id = f.option_id
     where p.name like '% prueba 4D');
end $$;

-- T1. Con 1 de Arroz, 2 platos (1.5) preguntan y no queda el plato; con vender igual entra
--     y el Arroz no baja (baja al cobrar).
do $$
declare o uuid;
begin
  begin
    perform pg_temp.recetas();
    update products set stock = 1 where id = '00000000-0000-0000-0000-00000000f502';
    o := pg_temp.pedido();
    perform pg_temp.pregunta(format('select pg_temp.plato(%L, ''f501'', 2, ''f5d1'')', o),
      'Se acabó «Arroz prueba 4D»: quedan 1 lb y se necesitan 1.5 lb.');
    perform pg_temp.igual((select count(*)::int from restaurant_order_items where order_id = o), 0, 'no quedó el plato');
    perform restaurante_agregar_plato(o, '00000000-0000-0000-0000-00000000f501', 2, array['00000000-0000-0000-0000-00000000f5d1'::uuid],
                                      null, false, p_vender_igual => true);
    perform pg_temp.igual((select count(*)::int from restaurant_order_items where order_id = o), 1, 'con vender igual entra');
    perform pg_temp.igual(pg_temp.existencia('f502'), 1::numeric, 'el Arroz no baja al pedir');
    insert into rec_resultado values ('T1 pregunta', null);
  exception when others then
    insert into rec_resultado values ('T1 pregunta', sqlerrm);
  end;
end $$;

-- T2. Con 2 de Arroz y un pedido abierto con 2 platos sin cobrar (1.5), 1 plato en otro
--     pedido pregunta con lo que queda (0.5).
do $$
declare o1 uuid; o2 uuid;
begin
  begin
    perform pg_temp.recetas();
    update products set stock = 2 where id = '00000000-0000-0000-0000-00000000f502';
    o1 := pg_temp.pedido();
    perform pg_temp.plato(o1, 'f501', 2, 'f5d1');
    o2 := pg_temp.pedido();
    perform pg_temp.pregunta(format('select pg_temp.plato(%L, ''f501'', 1, ''f5d1'')', o2),
      'Se acabó «Arroz prueba 4D»: quedan 0.5 lb y se necesitan 0.75 lb.');
    insert into rec_resultado values ('T2 pedidos abiertos', null);
  exception when others then
    insert into rec_resultado values ('T2 pedidos abiertos', sqlerrm);
  end;
end $$;

-- T3. El Refresco (ingrediente) en 0 se pide solo: pregunta, no «no hay hoy»; con vender
--     igual entra. El artículo normal en 0 falla como hoy.
do $$
declare o uuid;
begin
  begin
    perform pg_temp.recetas();
    update products set stock = 0 where id = '00000000-0000-0000-0000-00000000f505';
    o := pg_temp.pedido();
    perform pg_temp.pregunta(format('select restaurante_agregar_plato(%L, ''00000000-0000-0000-0000-00000000f505'', 1, ''{}'', null, false)', o),
      'Se acabó «Refresco prueba 4D»: quedan 0 und y se necesitan 1 und.');
    perform pg_temp.debe_fallar(format('select restaurante_agregar_plato(%L, ''00000000-0000-0000-0000-00000000f507'', 1, ''{}'', null, false)', o),
      '«Normal prueba 4D» no hay hoy (sin existencia).');
    perform pg_temp.debe_fallar(format('select restaurante_agregar_plato(%L, ''00000000-0000-0000-0000-00000000f507'', 1, ''{}'', null, false, true)', o),
      '«Normal prueba 4D» no hay hoy (sin existencia).');
    perform restaurante_agregar_plato(o, '00000000-0000-0000-0000-00000000f505', 1, '{}', null, false, p_vender_igual => true);
    perform pg_temp.igual((select count(*)::int from restaurant_order_items where order_id = o), 1, 'el Refresco entra');
    insert into rec_resultado values ('T3 ingrediente suelto', null);
  exception when others then
    insert into rec_resultado values ('T3 ingrediente suelto', sqlerrm);
  end;
end $$;

-- T4. Una solicitud del QR con 2 platos (uno con Pollo, otro con Res) y 1 de Arroz: el
--     primero entra y el segundo ya no alcanza (quedan 0.25), así que aceptar pregunta, no
--     queda cuenta y la solicitud sigue pendiente; con vender igual queda aceptada.
do $$
declare o uuid;
begin
  begin
    perform pg_temp.recetas();
    update products set stock = 1 where id = '00000000-0000-0000-0000-00000000f502';
    insert into restaurant_qr_requests (id, company_id, branch_id, place_id, kind, lines, device) values
      ('00000000-0000-0000-0000-00000000f5e2', '00000000-0000-0000-0000-0000000000aa', '00000000-0000-0000-0000-0000000000b1',
       '00000000-0000-0000-0000-00000000f5e1', 'order',
       '[{"productId":"00000000-0000-0000-0000-00000000f501","cantidad":1,"opciones":["00000000-0000-0000-0000-00000000f5d1"],"nota":null,"nombre":"Plato prueba 4D (Pollo)"},
         {"productId":"00000000-0000-0000-0000-00000000f501","cantidad":1,"opciones":["00000000-0000-0000-0000-00000000f5d2"],"nota":null,"nombre":"Plato prueba 4D (Res)"}]'::jsonb,
       'dispositivo-prueba-4d');
    set local role authenticated;
    perform pg_temp.pregunta($q$select restaurante_qr_aceptar('00000000-0000-0000-0000-00000000f5e2')$q$,
      'Se acabó «Arroz prueba 4D»: quedan 0.25 lb y se necesitan 0.75 lb.');
    reset role;
    perform pg_temp.igual((select status from restaurant_qr_requests where id = '00000000-0000-0000-0000-00000000f5e2'), 'pending', 'sigue pendiente');
    perform pg_temp.igual((select count(*)::int from restaurant_orders where place_id = '00000000-0000-0000-0000-00000000f5e1'), 0, 'no quedó cuenta');
    set local role authenticated;
    o := restaurante_qr_aceptar('00000000-0000-0000-0000-00000000f5e2', p_vender_igual => true);
    reset role;
    perform pg_temp.igual((select status from restaurant_qr_requests where id = '00000000-0000-0000-0000-00000000f5e2'), 'accepted', 'aceptada');
    perform pg_temp.igual((select count(*)::int from restaurant_order_items where order_id = o), 2, 'los dos platos');
    insert into rec_resultado values ('T4 QR', null);
  exception when others then
    reset role;
    insert into rec_resultado values ('T4 QR', sqlerrm);
  end;
end $$;

-- T5. Faltantes con Arroz en 0.5, Res en 0.1 y Refresco en 0: el plato (Arroz), su opción
--     Res (Res) y el Refresco suelto. Con todo en existencia, nada.
do $$
begin
  begin
    perform pg_temp.recetas();
    set local role authenticated;
    perform pg_temp.igual(pg_temp.faltantes(), null::text, 'con existencia no falta nada');
    reset role;
    update products set stock = 0.5 where id = '00000000-0000-0000-0000-00000000f502';
    update products set stock = 0.1 where id = '00000000-0000-0000-0000-00000000f504';
    update products set stock = 0 where id = '00000000-0000-0000-0000-00000000f505';
    set local role authenticated;
    perform pg_temp.igual(pg_temp.faltantes(), 'Plato|-|Arroz, Plato|Res|Res, Refresco|-|Refresco', 'faltantes');
    reset role;
    insert into rec_resultado values ('T5 faltantes', null);
  exception when others then
    reset role;
    insert into rec_resultado values ('T5 faltantes', sqlerrm);
  end;
end $$;

-- T6. El menú del QR sigue mostrando el Refresco (ingrediente) en 0; el artículo normal en
--     0 no sale, como hoy.
do $$
begin
  begin
    perform pg_temp.recetas();
    update products set stock = 0 where id in ('00000000-0000-0000-0000-00000000f505', '00000000-0000-0000-0000-00000000f507');
    perform pg_temp.igual((select count(*)::int from _restaurante_qr_platos_hoy('00000000-0000-0000-0000-0000000000b1', '00000000-0000-0000-0000-0000000000aa')
                            where pid = '00000000-0000-0000-0000-00000000f505'), 1, 'el Refresco sigue');
    perform pg_temp.igual((select count(*)::int from _restaurante_qr_platos_hoy('00000000-0000-0000-0000-0000000000b1', '00000000-0000-0000-0000-0000000000aa')
                            where pid = '00000000-0000-0000-0000-00000000f507'), 0, 'el normal no sale');
    insert into rec_resultado values ('T6 menú del QR', null);
  exception when others then
    insert into rec_resultado values ('T6 menú del QR', sqlerrm);
  end;
end $$;

-- T7. Reporte de consumo en un rango con solo las ventas del caso: tres ventas de 1 plato;
--     una se queda, otra se anula y la tercera (plato del pedido en cocina) se devuelve
--     entera. Arroz: usado 0.75, costo 22.5 y la existencia de products.
do $$
declare s1 uuid; s2 uuid; s3 uuid; o uuid; x uuid; v_r record; v_n int;
begin
  begin
    perform pg_temp.recetas();
    s1 := pg_temp.vender(pg_temp.art('f501', 1));
    s2 := pg_temp.vender(pg_temp.art('f501', 1));
    perform pg_temp.sin_comprobante(s2);
    perform annul_sale(s2, 'Prueba recetas', 'none');
    o := pg_temp.pedido();
    x := pg_temp.plato(o, 'f501', 1, 'f5d1');
    perform restaurante_enviar_a_cocina(o, false);
    s3 := pg_temp.vender(pg_temp.linea_plato(x, 1), o);
    perform pg_temp.sin_comprobante(s3);
    perform pg_temp.devolver(s3, pg_temp.dev(s3, 'f501', 1));
    update sales set created_at = '2001-01-01 12:00:00-04' where id in (s1, s2, s3);
    set local role authenticated;
    select count(*)::int into v_n
      from reporte_consumo_ingredientes('00000000-0000-0000-0000-0000000000b1', '2001-01-01 00:00:00-04', '2001-01-02 00:00:00-04');
    select * into v_r
      from reporte_consumo_ingredientes('00000000-0000-0000-0000-0000000000b1', '2001-01-01 00:00:00-04', '2001-01-02 00:00:00-04')
     where ingredient_id = '00000000-0000-0000-0000-00000000f502';
    reset role;
    perform pg_temp.igual(v_n, 2, 'Arroz y Pollo');
    perform pg_temp.igual(v_r.nombre, 'Arroz prueba 4D', 'nombre');
    perform pg_temp.igual(v_r.unidad, 'lb', 'unidad');
    perform pg_temp.igual(v_r.usado, 0.75::numeric, 'usado');
    perform pg_temp.igual(v_r.costo, 22.5::numeric, 'costo');
    perform pg_temp.igual(v_r.existencia, pg_temp.existencia('f502'), 'existencia');
    perform pg_temp.igual(v_r.existencia, 9.25::numeric, 'existencia (9.25)');
    insert into rec_resultado values ('T7 reporte de consumo', null);
  exception when others then
    reset role;
    insert into rec_resultado values ('T7 reporte de consumo', sqlerrm);
  end;
end $$;

-- T8. Una sola versión de cada función; la llamada vieja (6 argumentos con nombre) entra; y
--     los permisos de las RPC.
do $$
declare o uuid;
begin
  begin
    perform pg_temp.recetas();
    perform pg_temp.igual((select count(*)::int from pg_proc where proname = 'restaurante_agregar_plato' and pronamespace = 'public'::regnamespace), 1, 'una agregar_plato');
    perform pg_temp.igual((select count(*)::int from pg_proc where proname = 'restaurante_qr_aceptar' and pronamespace = 'public'::regnamespace), 1, 'una qr_aceptar');
    o := pg_temp.pedido();
    set local role authenticated;
    perform restaurante_agregar_plato(p_order_id => o, p_product_id => '00000000-0000-0000-0000-00000000f501', p_quantity => 1,
                                      p_option_ids => array['00000000-0000-0000-0000-00000000f5d1'::uuid], p_note => null, p_hold => false);
    reset role;
    perform pg_temp.igual((select count(*)::int from restaurant_order_items where order_id = o), 1, 'la llamada vieja entra');
    perform pg_temp.igual(has_function_privilege('authenticated', 'public.restaurante_agregar_plato(uuid,uuid,numeric,uuid[],text,boolean,boolean)', 'execute'), true, 'agregar: authenticated');
    perform pg_temp.igual(has_function_privilege('anon', 'public.restaurante_agregar_plato(uuid,uuid,numeric,uuid[],text,boolean,boolean)', 'execute'), false, 'agregar: anon');
    perform pg_temp.igual(has_function_privilege('authenticated', 'public.restaurante_qr_aceptar(uuid,uuid,boolean)', 'execute'), true, 'qr_aceptar: authenticated');
    perform pg_temp.igual(has_function_privilege('anon', 'public.restaurante_qr_aceptar(uuid,uuid,boolean)', 'execute'), false, 'qr_aceptar: anon');
    perform pg_temp.igual(has_function_privilege('authenticated', 'public.restaurante_faltantes(uuid)', 'execute'), true, 'faltantes: authenticated');
    perform pg_temp.igual(has_function_privilege('anon', 'public.restaurante_faltantes(uuid)', 'execute'), false, 'faltantes: anon');
    perform pg_temp.igual(has_function_privilege('authenticated', 'public.reporte_consumo_ingredientes(uuid,timestamptz,timestamptz)', 'execute'), true, 'reporte: authenticated');
    perform pg_temp.igual(has_function_privilege('anon', 'public.reporte_consumo_ingredientes(uuid,timestamptz,timestamptz)', 'execute'), false, 'reporte: anon');
    perform pg_temp.igual(has_function_privilege('authenticated', 'public._receta_en_pedidos(uuid)', 'execute'), false, 'el helper no se llama desde fuera');
    insert into rec_resultado values ('T8 firmas y permisos', null);
  exception when others then
    reset role;
    insert into rec_resultado values ('T8 firmas y permisos', sqlerrm);
  end;
end $$;

-- T9. Las recetas de las opciones cuentan en los pedidos abiertos: con 0.5 de Res y un
--     pedido abierto con un plato con Res (0.331), otro plato con Res pregunta con lo que
--     queda (0.169), y los faltantes marcan la opción Res del plato (solo eso: Arroz y
--     Pollo alcanzan). Sin la rama de opciones de _receta_en_pedidos quedarían 0.5 y no
--     preguntaría ni faltaría nada.
do $$
declare o uuid;
begin
  begin
    perform pg_temp.recetas();
    update products set stock = 0.5 where id = '00000000-0000-0000-0000-00000000f504';
    o := pg_temp.pedido();
    perform pg_temp.plato(o, 'f501', 1, 'f5d2');
    perform pg_temp.pregunta(format('select pg_temp.plato(%L, ''f501'', 1, ''f5d2'')', o),
      'Se acabó «Res prueba 4D»: quedan 0.169 lb y se necesitan 0.331 lb.');
    set local role authenticated;
    perform pg_temp.igual(pg_temp.faltantes(), 'Plato|Res|Res', 'faltantes');
    reset role;
    insert into rec_resultado values ('T9 opciones en pedidos abiertos', null);
  exception when others then
    reset role;
    insert into rec_resultado values ('T9 opciones en pedidos abiertos', sqlerrm);
  end;
end $$;

-- T10. Otra empresa: restaurante_faltantes con una sucursal de otra empresa dice «Sucursal
--      no encontrada.», y el reporte de consumo de esa sucursal no da nada aunque tenga
--      copias (una de prueba sobre una línea vendida suya: el dueño de la base sí la ve).
--      Como el cajero de la demo: el admin de las pruebas es super admin y ve todas las
--      empresas (por diseño).
do $$
declare v_si uuid; v_b uuid; v_c uuid; v_n int;
begin
  begin
    perform pg_temp.recetas();
    select si.id, s.branch_id, s.company_id into v_si, v_b, v_c
      from sales s
      join sale_items si on si.sale_id = s.id
     where s.company_id <> '00000000-0000-0000-0000-0000000000aa' and s.cancelled_at is null
       and s.branch_id is not null and si.product_id is not null
     limit 1;
    if v_si is null then
      raise exception 'no hay una venta de otra empresa para probar';
    end if;
    insert into sale_item_ingredients (company_id, sale_item_id, ingredient_id, quantity, cost)
    select v_c, si.id, si.product_id, 1, 0 from sale_items si where si.id = v_si;
    select count(*)::int into v_n from reporte_consumo_ingredientes(v_b, '-infinity', 'infinity');
    perform pg_temp.igual(v_n > 0, true, 'el dueño de la base ve la copia');
    perform pg_temp.como('cc56c633-4b6c-4a8e-a7e8-6ee3a1934566');
    set local role authenticated;
    perform pg_temp.debe_fallar(format('select * from restaurante_faltantes(%L)', v_b), 'Sucursal no encontrada.');
    select count(*)::int into v_n from reporte_consumo_ingredientes(v_b, '-infinity', 'infinity');
    reset role;
    perform pg_temp.como('92381752-13b2-4f43-8b09-612647754599');
    perform pg_temp.igual(v_n, 0, 'reporte de otra empresa');
    insert into rec_resultado values ('T10 otra empresa', null);
  exception when others then
    reset role;
    perform pg_temp.como('92381752-13b2-4f43-8b09-612647754599');
    insert into rec_resultado values ('T10 otra empresa', sqlerrm);
  end;
end $$;

do $$
declare f text;
begin
  select string_agg(caso || ': ' || error, ' | ' order by caso) into f from rec_resultado where error is not null;
  if f is not null then raise exception 'FALLAN: %', f; end if;
  if (select count(*) from rec_resultado) <> 32 then raise exception 'corrieron % casos de 32', (select count(*) from rec_resultado); end if;
end $$;
