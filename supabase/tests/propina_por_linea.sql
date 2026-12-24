-- Pruebas del 10 % de ley por línea (Hotel, entrega 3, Task A1).
-- NO es una migración: se corre contra producción dentro de una transacción que se
-- revierte siempre, después del SQL de la migración (o sola, si ya está):
--
--   begin; <20261226100000_propina_por_linea.sql> <este archivo> rollback;
--
-- P1–P4: `_totales_nota`. P5–P6: la columna, su candado y los permisos. Los números de P1 son
-- los de scripts/tests/fixtures/propina-por-linea.json (app y e-CF): si cambias uno, cambia el otro.

create temp table propina_resultado (caso text, error text);

create function pg_temp.igual(p_real anyelement, p_esperado anyelement, p_que text) returns void
language plpgsql as $$
begin
  if p_real is distinct from p_esperado then
    raise exception '%: dio %, esperaba %', p_que, p_real, p_esperado;
  end if;
end $$;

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

-- (subtotal, itbis, propina, total) de _totales_nota como texto, para comparar.
create function pg_temp.tot(p_lineas jsonb, p_incluido boolean, p_propina boolean default false,
  p_prop_incluida boolean default false)
returns text language sql as $$
  select concat_ws(', ', t.subtotal::numeric(12,2), t.itbis::numeric(12,2), t.propina::numeric(12,2), t.total::numeric(12,2))
    from _totales_nota(p_lineas, p_incluido, p_propina, p_prop_incluida) t
$$;

-- Las mismas líneas, todas en un modo (o con `propina` en null de JSON).
create function pg_temp.en_modo(p_lineas jsonb, p_modo text) returns jsonb language sql as $$
  select jsonb_agg(l || jsonb_build_object('propina', p_modo)) from jsonb_array_elements(p_lineas) l
$$;

-- P1. La tabla de casos. Los dos últimos parámetros no se miran cuando las líneas dicen su modo.
do $$
declare
  r record;
begin
  begin
    for r in
      select * from (values
        ('Diseño §5.7', false,
         '[{"bruto":3600,"itbis":true,"propina":"no"},{"bruto":850,"itbis":true,"propina":"aparte"},{"bruto":400,"itbis":true,"propina":"aparte"}]'::jsonb,
         '4850.00, 873.00, 125.00, 5848.00'),
        ('Plato incluido', true,
         '[{"bruto":3600,"itbis":true,"propina":"no"},{"bruto":500,"itbis":true,"propina":"incluida"}]'::jsonb,
         '3441.47, 619.47, 39.06, 4100.00'),
        ('Los tres modos', true,
         '[{"bruto":3600,"itbis":true,"propina":"aparte"},{"bruto":500,"itbis":true,"propina":"incluida"},{"bruto":100,"itbis":true,"propina":"no"}]'::jsonb,
         '3526.22, 634.72, 344.15, 4505.09'),
        ('Con exento', true,
         '[{"bruto":3600,"itbis":true,"propina":"no"},{"bruto":850,"itbis":true,"propina":"aparte"},{"bruto":220,"itbis":false,"propina":"incluida"}]'::jsonb,
         '3971.19, 678.81, 92.03, 4742.03'),
        ('E44', false,
         '[{"bruto":3600,"itbis":false,"propina":"no"},{"bruto":850,"itbis":false,"propina":"aparte"}]'::jsonb,
         '4450.00, 0.00, 85.00, 4535.00')
      ) t(nombre, incluido, lineas, esperado)
    loop
      perform pg_temp.igual(pg_temp.tot(r.lineas, r.incluido), r.esperado, r.nombre);
      perform pg_temp.igual(pg_temp.tot(r.lineas, r.incluido, true, true), r.esperado, r.nombre || ' (parámetros ignorados)');
    end loop;
    insert into propina_resultado values ('P1 casos', null);
  exception when others then
    insert into propina_resultado values ('P1 casos', sqlerrm);
  end;
end $$;

-- P2. Sin modo en las líneas, lo de antes (los números de E1 de devoluciones.sql); y con todas en
-- un mismo modo, lo mismo que la llamada de siempre.
do $$
declare
  l1 jsonb := '[{"bruto":300,"itbis":true},{"bruto":60,"itbis":false}]';
  l2 jsonb := '[{"bruto":384,"itbis":true},{"bruto":55,"itbis":false}]';
  l3 jsonb := '[{"bruto":99.99,"itbis":true}]';
begin
  begin
    perform pg_temp.igual(pg_temp.tot(l1, false), '360.00, 54.00, 0.00, 414.00', 'sin propina');
    perform pg_temp.igual(pg_temp.tot(l1, false, true), '360.00, 54.00, 36.00, 450.00', 'propina encima');
    perform pg_temp.igual(pg_temp.tot('[{"bruto":354,"itbis":true}]', true, true), '300.00, 54.00, 30.00, 384.00', 'ITBIS incluido y propina encima');
    perform pg_temp.igual(pg_temp.tot(l2, true, true, true), '350.00, 54.00, 35.00, 439.00', 'propina incluida');
    perform pg_temp.igual(pg_temp.tot(l3, false, true), '99.99, 18.00, 10.00, 127.99', 'centavos');
    perform pg_temp.igual(pg_temp.tot('[{"bruto":354,"itbis":true}]', true), '300.00, 54.00, 0.00, 354.00', 'ITBIS incluido sin propina');

    perform pg_temp.igual(pg_temp.tot(pg_temp.en_modo(l1, 'no'), false, true, true), pg_temp.tot(l1, false), 'todas no');
    perform pg_temp.igual(pg_temp.tot(pg_temp.en_modo(l1, 'aparte'), false), pg_temp.tot(l1, false, true), 'todas aparte');
    perform pg_temp.igual(pg_temp.tot(pg_temp.en_modo(l3, 'aparte'), false), pg_temp.tot(l3, false, true), 'todas aparte, centavos');
    perform pg_temp.igual(pg_temp.tot(pg_temp.en_modo(l2, 'aparte'), true), pg_temp.tot(l2, true, true), 'todas aparte, ITBIS incluido');
    perform pg_temp.igual(pg_temp.tot(pg_temp.en_modo(l2, 'incluida'), true), pg_temp.tot(l2, true, true, true), 'todas incluida');
    -- `propina: null` es no traerla: mandan los parámetros.
    perform pg_temp.igual(pg_temp.tot(pg_temp.en_modo(l1, null), false, true), pg_temp.tot(l1, false, true), 'propina null');
    insert into propina_resultado values ('P2 como antes', null);
  exception when others then
    insert into propina_resultado values ('P2 como antes', sqlerrm);
  end;
end $$;

-- P3. La línea sin modo, junto a otra que lo trae, es «no».
do $$
begin
  begin
    perform pg_temp.igual(
      pg_temp.tot('[{"bruto":3600,"itbis":true},{"bruto":850,"itbis":true,"propina":"aparte"}]', false, true),
      '4450.00, 801.00, 85.00, 5336.00', 'sin ella = no');
    insert into propina_resultado values ('P3 sin modo', null);
  exception when others then
    insert into propina_resultado values ('P3 sin modo', sqlerrm);
  end;
end $$;

-- P4. «incluida» exige ITBIS incluido, sola o mezclada.
do $$
begin
  begin
    perform pg_temp.debe_fallar(
      $q$ select pg_temp.tot('[{"bruto":500,"itbis":true,"propina":"incluida"}]', false) $q$, '%exige precios con ITBIS incluido%');
    perform pg_temp.debe_fallar(
      $q$ select pg_temp.tot('[{"bruto":500,"itbis":true,"propina":"incluida"},{"bruto":100,"itbis":true,"propina":"no"}]', false) $q$,
      '%exige precios con ITBIS incluido%');
    insert into propina_resultado values ('P4 incluida sin ITBIS', null);
  exception when others then
    insert into propina_resultado values ('P4 incluida sin ITBIS', sqlerrm);
  end;
end $$;

-- P5. El dato de la línea solo lo pone la venta. Las líneas van a una venta de la demo.
do $$
declare
  v_venta uuid;
  v_linea uuid;
  v_insert text;
begin
  begin
    select id into strict v_venta from sales
     where company_id = '00000000-0000-0000-0000-0000000000aa' limit 1;
    v_insert := format(
      'insert into sale_items (company_id, sale_id, product_name, quantity, price, propina) values (%L, %L, ''Prueba 10 %%'', 1, 100, ',
      '00000000-0000-0000-0000-0000000000aa', v_venta);

    perform pg_temp.debe_fallar(v_insert || '''aparte'')', 'El 10 \% de cada línea lo pone la venta.');
    perform pg_temp.debe_fallar(v_insert || '''no'')', 'El 10 \% de cada línea lo pone la venta.');

    insert into sale_items (company_id, sale_id, product_name, quantity, price)
    values ('00000000-0000-0000-0000-0000000000aa', v_venta, 'Prueba sin 10', 1, 100)
    returning id into v_linea;
    perform pg_temp.igual((select s.propina from sale_items s where s.id = v_linea), null::text, 'la línea sin dato entra');
    perform pg_temp.debe_fallar(format('update sale_items set propina = ''aparte'' where id = %L', v_linea),
      'El 10 \% de cada línea lo pone la venta.');

    perform set_config('sellalles.vendiendo', 'on', true); -- la marca de la venta
    execute v_insert || '''incluida'')';
    update sale_items set propina = 'aparte' where id = v_linea;
    perform pg_temp.debe_fallar(v_insert || '''otra'')', '%sale_items_propina_check%');
    perform set_config('sellalles.vendiendo', '', true);
    perform pg_temp.igual((select s.propina from sale_items s where s.id = v_linea), 'aparte', 'con la marca');
    insert into propina_resultado values ('P5 candado', null);
  exception when others then
    insert into propina_resultado values ('P5 candado', sqlerrm);
  end;
end $$;

-- P6. Permisos: ni el helper ni la función del candado se llaman desde la API.
do $$
declare
  r record;
begin
  begin
    for r in
      select rol, firma
        from unnest(array['anon', 'authenticated']) rol,
             unnest(array['public._totales_nota(jsonb,boolean,boolean,boolean)', 'public.sale_items_proteger_propina()']) firma
    loop
      perform pg_temp.igual(has_function_privilege(r.rol, r.firma, 'execute'), false, r.rol || ' ' || r.firma);
    end loop;
    -- La del candado no la ejecuta nadie; `_totales_nota` conserva el grant de service_role.
    perform pg_temp.igual(has_function_privilege('service_role', 'public.sale_items_proteger_propina()', 'execute'),
      false, 'service_role public.sale_items_proteger_propina()');
    insert into propina_resultado values ('P6 permisos', null);
  exception when others then
    insert into propina_resultado values ('P6 permisos', sqlerrm);
  end;
end $$;

do $$
declare
  v_fallos text;
begin
  select string_agg(caso || ': ' || error, E'\n' order by caso) into v_fallos from propina_resultado where error is not null;
  if v_fallos is not null then
    raise exception E'Fallaron:\n%', v_fallos;
  end if;
  perform pg_temp.igual((select count(*)::int from propina_resultado), 6, 'casos corridos');
end $$;

select 'ok' as resultado, string_agg(caso, ', ' order by caso) as casos from propina_resultado;
