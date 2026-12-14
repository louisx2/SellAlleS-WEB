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

-- Estado de partida de cada caso: sin recetas, existencias y costos de la lista.
create function pg_temp.reiniciar() returns void language plpgsql as $$
begin
  perform pg_temp.como('92381752-13b2-4f43-8b09-612647754599');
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
      values ('00000000-0000-0000-0000-0000000000aa', '00000000-0000-0000-0000-00000000f501', '00000000-0000-0000-0000-00000000f503', 1)$q$, '%');
    perform pg_temp.debe_fallar($q$delete from recipe_items$q$, '%');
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

do $$
declare f text;
begin
  select string_agg(caso || ': ' || error, ' | ' order by caso) into f from rec_resultado where error is not null;
  if f is not null then raise exception 'FALLAN: %', f; end if;
  if (select count(*) from rec_resultado) <> 7 then raise exception 'corrieron % casos de 7', (select count(*) from rec_resultado); end if;
end $$;
