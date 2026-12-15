-- =============================================================================
-- 4D · Recetas (Task 3): el Restaurante pregunta si vender igual, marca lo que falta y
-- reporta el consumo.
-- Diseño: docs/superpowers/specs/2026-12-14-recetas-design.md
-- Plan:   docs/superpowers/plans/2026-12-14-recetas.md (Task 3)
--
-- Lo que hace:
--   1. _receta_en_pedidos (interna, sin grant): lo que usan los pedidos abiertos de la
--      empresa, por artículo: (cantidad − pagado) × (receta del plato + recetas de sus
--      opciones), más lo que falta de los platos que son ese mismo artículo.
--   2. restaurante_agregar_plato (definición viva) con p_vender_igual: un ingrediente que
--      no alcanza no se agota, pregunta (error con hint 'vender_igual'); igual si no
--      alcanza un ingrediente de la receta del plato o de sus opciones.
--   3. restaurante_qr_aceptar (definición viva) con p_vender_igual: lo pasa a cada plato.
--   4. _restaurante_qr_platos_hoy (definición viva): un ingrediente no se esconde por
--      existencias (el cliente no puede contestar la pregunta; decide el camarero).
--   5. restaurante_faltantes: lo que no alcanza para 1 porción, para marcar «Falta …».
--   6. reporte_consumo_ingredientes: lo que se usó de cada ingrediente en un período.
--
-- Las tres funciones vivas se rehacen desde su definición viva (comprobada por huella md5
-- antes de tocar nada) y solo cambia lo que se dice arriba. agregar_plato y qr_aceptar
-- cambian de firma: la versión vieja se borra (para que no haya dos) y la nueva lleva el
-- parámetro nuevo al final con default false, así las tabletas con la versión vieja siguen
-- llamando con los mismos argumentos con nombre; sus grants se vuelven a dar como estaban
-- (authenticated y service_role; ni anon ni public). Sin comentario en la base que
-- conservar. _restaurante_qr_platos_hoy va con `create or replace` (conserva sus grants).
-- create_sale_with_items no se toca. Sin recetas todo da lo mismo que hoy.
-- =============================================================================

set local lock_timeout = '5s';

-- -----------------------------------------------------------------------------
-- 0. Huellas de las funciones vivas que se rehacen: si alguien cambió una desde que se
--    escribió esta migración, falla sin tocar nada.
-- -----------------------------------------------------------------------------
do $$
declare
  v_fn  text;
  v_md5 text;
begin
  for v_fn, v_md5 in
    select h.fn, h.md5 from (values
      ('restaurante_agregar_plato(uuid,uuid,numeric,uuid[],text,boolean)', 'c0dea587ac926dc678b4ecc13c9219b9'),
      ('restaurante_qr_aceptar(uuid,uuid)', '6378075b561dd53df6417c2fb0b6b13e'),
      ('_restaurante_qr_platos_hoy(uuid,uuid)', 'fdb80fcd89e0cb89b448621aa646e9dc')
    ) h(fn, md5)
  loop
    if (select md5(prosrc) from pg_proc where oid = to_regprocedure('public.' || v_fn)) is distinct from v_md5 then
      raise exception 'La función % cambió; vuelve a tomar su definición viva.', split_part(v_fn, '(', 1);
    end if;
  end loop;
end;
$$;

-- -----------------------------------------------------------------------------
-- 1. Lo que usan los pedidos abiertos de la empresa, por artículo. Por cada plato vivo
--    (no anulado) de un pedido abierto, lo que le falta por cobrar (sus partes cobradas
--    ya bajaron) × (receta del plato + recetas de las opciones elegidas, de su copia
--    congelada), a 3 decimales por plato e ingrediente como al vender; más lo que falta
--    del plato mismo (un ingrediente pedido solo). Interna: sin grant.
-- -----------------------------------------------------------------------------
create function public._receta_en_pedidos(p_company_id uuid)
returns table (ingredient_id uuid, cantidad numeric)
language sql stable security definer set search_path = public as $$
  with falta as (
    select i.id, i.product_id, i.options, i.quantity - p.pagado as falta
      from public.restaurant_orders o
      cross join lateral public._restaurante_pagado(o.id) p
      join public.restaurant_order_items i on i.id = p.item_id
     where o.company_id = p_company_id and o.status = 'open' and i.status <> 'void'
  ),
  lineas as (
    select f.id, f.falta, r.ingredient_id, r.quantity
      from falta f
      join public.recipe_items r on r.product_id = f.product_id
    union all
    select f.id, f.falta, r.ingredient_id, r.quantity
      from falta f
      cross join lateral jsonb_array_elements(f.options) e
      join public.recipe_items r on r.option_id = nullif(e ->> 'optionId', '')::uuid
    union all
    select f.id, f.falta, f.product_id, 1
      from falta f
  )
  select x.ingredient_id, sum(x.cantidad)
    from (select l.ingredient_id, round(sum(l.quantity) * l.falta, 3) as cantidad
            from lineas l
           group by l.id, l.falta, l.ingredient_id) x
   group by x.ingredient_id
$$;
revoke all on function public._receta_en_pedidos(uuid) from public, anon, authenticated;

-- -----------------------------------------------------------------------------
-- 2. restaurante_agregar_plato (definición viva) con p_vender_igual. Cambia:
--    - un artículo que es ingrediente de alguna receta: en vez de «no hay hoy (sin
--      existencia)», si lo que queda (existencia − lo que usan los pedidos abiertos, solo
--      y dentro de recetas) no alcanza para la cantidad, pregunta;
--    - después de validar las opciones: lo que lleva el plato (su receta + las de las
--      opciones elegidas) × la cantidad, por ingrediente; si alguno no alcanza, pregunta
--      (el primero por nombre).
--    Preguntar = fallar con «Se acabó …» y hint 'vender_igual'; la app enseña la pregunta
--    y repite con p_vender_igual = true. Un artículo que no es ingrediente sigue igual.
-- -----------------------------------------------------------------------------
drop function public.restaurante_agregar_plato(uuid, uuid, numeric, uuid[], text, boolean);

CREATE FUNCTION public.restaurante_agregar_plato(p_order_id uuid, p_product_id uuid, p_quantity numeric, p_option_ids uuid[], p_note text, p_hold boolean, p_vender_igual boolean DEFAULT false)
 RETURNS restaurant_order_items
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_order    public.restaurant_orders%rowtype;
  v_product  public.products%rowtype;
  v_hoy      date := (now() at time zone 'America/Santo_Domingo')::date;
  v_ids      uuid[];
  v_msg      text;
  v_grupo    record;
  v_options  jsonb;
  v_names    text;
  v_delta    numeric;
  v_item     public.restaurant_order_items%rowtype;
  v_queda    numeric;
  v_falta    record;
begin
  select * into v_order from public.restaurant_orders where id = p_order_id for update;
  if not found or not public._restaurante_alcance(v_order.branch_id, v_order.company_id) then
    raise exception 'Pedido no encontrado.';
  end if;
  if not public.restaurante_tiene_permiso(v_order.branch_id, 'restaurant', 'edit') then
    raise exception 'Tu rol no permite cambiar pedidos.';
  end if;
  if v_order.status <> 'open' then
    raise exception 'Este pedido ya está cerrado.';
  end if;
  if p_quantity is null or p_quantity <= 0 then
    raise exception 'La cantidad debe ser mayor que cero.';
  end if;

  select * into v_product from public.products
   where id = p_product_id and company_id = v_order.company_id;
  if not found then
    raise exception 'Plato no encontrado.';
  end if;
  if not exists (
    select 1 from public.restaurant_menu_items m
     where m.branch_id = v_order.branch_id and m.product_id = p_product_id
       and m.is_available and m.sold_out_on is distinct from v_hoy
  ) or not coalesce(v_product.is_active, true) or v_product.archived_at is not null then
    raise exception '«%» no hay hoy.', v_product.name;
  end if;

  -- 4D: un artículo que es ingrediente de alguna receta no se agota: si lo que queda
  -- (existencia menos lo que usan los pedidos abiertos, solo y dentro de recetas) no
  -- alcanza, se pregunta si vender igual.
  if exists (select 1 from public.recipe_items r where r.ingredient_id = p_product_id) then
    if not coalesce(p_vender_igual, false) then
      v_queda := coalesce(v_product.stock, 0) - coalesce((
        select u.cantidad from public._receta_en_pedidos(v_order.company_id) u
         where u.ingredient_id = p_product_id), 0);
      if v_queda < p_quantity then
        raise exception 'Se acabó «%»: quedan % % y se necesitan % %.',
          v_product.name, trim_scale(round(greatest(v_queda, 0), 3)), v_product.unit,
          trim_scale(round(p_quantity, 3)), v_product.unit
          using hint = 'vender_igual';
      end if;
    end if;
  -- Un plato que lleva inventario se descuenta al cobrar, y la venta falla si no
  -- alcanza. Para no cocinar algo que luego no se puede cobrar, se compara la
  -- existencia con lo ya pedido en cuentas abiertas y todavía sin cobrar (lo que le
  -- falta a cada plato: sus partes cobradas ya se descontaron) más lo que se pide
  -- ahora. (Sin dato, lleva inventario: como el trigger de la venta.)
  elsif coalesce(v_product.tracks_stock, true) and coalesce(v_product.stock, 0) < p_quantity + coalesce((
    select sum(i.quantity - p.pagado)
      from public.restaurant_order_items i
      join public.restaurant_orders o on o.id = i.order_id
      join lateral public._restaurante_pagado(o.id) p on p.item_id = i.id
     where i.product_id = p_product_id and i.status <> 'void'
       and o.company_id = v_order.company_id and o.status = 'open'
  ), 0) then
    raise exception '«%» no hay hoy (sin existencia).', v_product.name;
  end if;

  -- Ids repetidos cuentan una vez (como en el TS).
  v_ids := array(select distinct x from unnest(coalesce(p_option_ids, '{}'::uuid[])) x);

  -- 1. Cada id es una opción de algún grupo de este plato.
  if exists (
    select 1 from unnest(v_ids) x
     where x is null or not exists (
       select 1 from public.product_options o
         join public.product_option_groups g on g.id = o.group_id
        where o.id = x and g.product_id = p_product_id)
  ) then
    raise exception 'Esa opción no es de este plato.';
  end if;

  -- 2. La primera elegida (en el orden en que llegó) que no hay hoy.
  select o.name into v_msg
    from unnest(p_option_ids) with ordinality u(id, n)
    join public.product_options o on o.id = u.id
   where not o.is_available or o.sold_out_on is not distinct from v_hoy
   order by u.n
   limit 1;
  if v_msg is not null then
    raise exception '«%» no hay hoy.', v_msg;
  end if;

  -- 3. Mínimo por grupo, y 4. máximo por grupo (grupos por posición).
  for v_grupo in
    select g.name, g.min_select, g.max_select,
           (select count(*) from public.product_options o where o.group_id = g.id and o.id = any(v_ids)) as n
      from public.product_option_groups g
     where g.product_id = p_product_id
     order by g.position, g.created_at, g.id
  loop
    if v_grupo.n < v_grupo.min_select then
      if v_grupo.min_select = 1 then
        raise exception 'Elige %.', v_grupo.name;
      end if;
      raise exception 'Elige al menos % en %.', v_grupo.min_select, v_grupo.name;
    end if;
  end loop;
  for v_grupo in
    select g.name, g.max_select,
           (select count(*) from public.product_options o where o.group_id = g.id and o.id = any(v_ids)) as n
      from public.product_option_groups g
     where g.product_id = p_product_id
     order by g.position, g.created_at, g.id
  loop
    if v_grupo.n > v_grupo.max_select then
      raise exception 'En % van como máximo %.', v_grupo.name, v_grupo.max_select;
    end if;
  end loop;

  -- 4D: lo que lleva el plato (su receta + las de las opciones elegidas) × la cantidad,
  -- por ingrediente a 3 decimales, contra lo que queda (existencia menos lo que usan los
  -- pedidos abiertos). Si alguno no alcanza, se pregunta si vender igual (el primero por
  -- nombre). Sin recetas no se calcula nada.
  if not coalesce(p_vender_igual, false) and exists (
    select 1 from public.recipe_items r
     where r.product_id = p_product_id or r.option_id = any (v_ids)
  ) then
    select i.name, i.unit, greatest(i.stock - coalesce(u.cantidad, 0), 0) as queda, n.necesita
      into v_falta
      from (select r.ingredient_id, round(sum(r.quantity) * p_quantity, 3) as necesita
              from public.recipe_items r
             where r.product_id = p_product_id or r.option_id = any (v_ids)
             group by r.ingredient_id) n
      join public.products i on i.id = n.ingredient_id
      left join public._receta_en_pedidos(v_order.company_id) u on u.ingredient_id = n.ingredient_id
     where i.stock - coalesce(u.cantidad, 0) < n.necesita
     order by i.name, i.id
     limit 1;
    if found then
      raise exception 'Se acabó «%»: quedan % % y se necesitan % %.',
        v_falta.name, trim_scale(round(v_falta.queda, 3)), v_falta.unit,
        trim_scale(v_falta.necesita), v_falta.unit
        using hint = 'vender_igual';
    end if;
  end if;

  -- Copia congelada de lo elegido, por grupo y opción en su orden.
  select coalesce(jsonb_agg(jsonb_build_object(
           'groupName', g.name, 'optionId', o.id, 'name', o.name,
           'priceDelta', o.price_delta, 'stationId', o.station_id)
           order by g.position, g.created_at, g.id, o.position, o.created_at, o.id), '[]'::jsonb),
         string_agg(o.name, ', ' order by g.position, g.created_at, g.id, o.position, o.created_at, o.id),
         coalesce(sum(o.price_delta), 0)
    into v_options, v_names, v_delta
    from public.product_options o
    join public.product_option_groups g on g.id = o.group_id
   where o.id = any(v_ids);

  insert into public.restaurant_order_items
    (company_id, order_id, branch_id, product_id, name, quantity, unit_price, options, note, hold)
  values
    (v_order.company_id, v_order.id, v_order.branch_id, p_product_id,
     case when v_names is null then v_product.name else v_product.name || ' (' || v_names || ')' end,
     p_quantity,
     round(coalesce(v_product.price, 0) + v_delta, 2),
     v_options,
     nullif(btrim(p_note), ''),
     coalesce(p_hold, false))
  returning * into v_item;

  return v_item;
end;
$function$;

revoke all on function public.restaurante_agregar_plato(uuid, uuid, numeric, uuid[], text, boolean, boolean) from public, anon, authenticated;
grant execute on function public.restaurante_agregar_plato(uuid, uuid, numeric, uuid[], text, boolean, boolean) to authenticated, service_role;

-- -----------------------------------------------------------------------------
-- 3. restaurante_qr_aceptar (definición viva) con p_vender_igual. Cambia: lo pasa a cada
--    restaurante_agregar_plato. Si un plato pregunta, aceptar falla entero (no queda
--    cuenta ni platos) y la solicitud sigue pendiente, como cuando un plato no hay hoy.
-- -----------------------------------------------------------------------------
drop function public.restaurante_qr_aceptar(uuid, uuid);

CREATE FUNCTION public.restaurante_qr_aceptar(p_request_id uuid, p_staff_id uuid DEFAULT NULL::uuid, p_vender_igual boolean DEFAULT false)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_req   public.restaurant_qr_requests%rowtype;
  v_mode  text;
  v_order public.restaurant_orders%rowtype;
  v_el    jsonb;
  v_ops   uuid[];
begin
  select * into v_req from public.restaurant_qr_requests where id = p_request_id for update;
  if not found or not public.restaurante_ve_pedidos(v_req.branch_id, v_req.company_id) then
    raise exception 'Solicitud no encontrada.';
  end if;
  if v_req.status <> 'pending' then
    raise exception 'Esa solicitud ya se atendió.';
  end if;
  if v_req.kind <> 'order' then
    raise exception 'Esa solicitud no es un pedido.';
  end if;
  if not public.restaurante_tiene_permiso(v_req.branch_id, 'restaurant', 'edit') then
    raise exception 'Tu rol no permite cambiar pedidos.';
  end if;
  -- De hace más de 12 horas: quien la mandó ya no está en la mesa.
  if v_req.created_at < now() - interval '12 hours' then
    raise exception 'Esta solicitud tiene más de 12 horas. Recházala.';
  end if;
  if jsonb_array_length(v_req.lines) = 0 then
    raise exception 'Esa solicitud no tiene platos.';
  end if;

  -- El mismo candado que restaurante_abrir_pedido (por sucursal), antes de buscar la
  -- cuenta abierta: dos aceptaciones a la vez en una mesa libre van una detrás de otra
  -- y la segunda encuentra la cuenta que abrió la primera.
  perform pg_advisory_xact_lock(hashtextextended('restaurant_orders:' || v_req.branch_id::text, 0));

  -- La cuenta abierta de la mesa, o la cuenta a la que está unida (sigue con su
  -- camarero: p_staff_id no se usa), o una nueva con el camarero elegido
  -- (restaurante_abrir_pedido lo valida).
  select * into v_order from public.restaurant_orders
   where id = public._restaurante_cuenta_de_mesa(v_req.place_id);
  if not found then
    v_order := public.restaurante_abrir_pedido(
      v_req.branch_id, 'table', v_req.place_id, v_req.customer_name, null, p_staff_id);
  end if;

  -- 4D: «Vender igual» de quien acepta vale para todos los platos de la solicitud.
  for v_el in select * from jsonb_array_elements(v_req.lines) loop
    v_ops := array(select x::uuid from jsonb_array_elements_text(coalesce(v_el -> 'opciones', '[]'::jsonb)) x);
    perform public.restaurante_agregar_plato(
      v_order.id, (v_el ->> 'productId')::uuid, (v_el ->> 'cantidad')::numeric, v_ops, v_el ->> 'nota', false,
      p_vender_igual);
  end loop;

  select charge_mode into v_mode from public.restaurant_settings where branch_id = v_req.branch_id;
  if coalesce(v_mode, 'upfront') = 'at_end' then
    perform public.restaurante_enviar_a_cocina(v_order.id, false);
  end if;

  update public.restaurant_qr_requests
     set status = 'accepted', order_id = v_order.id, handled_by = auth.uid(), handled_at = now()
   where id = v_req.id;
  return v_order.id;
end;
$function$;

revoke all on function public.restaurante_qr_aceptar(uuid, uuid, boolean) from public, anon, authenticated;
grant execute on function public.restaurante_qr_aceptar(uuid, uuid, boolean) to authenticated, service_role;

-- -----------------------------------------------------------------------------
-- 4. _restaurante_qr_platos_hoy (definición viva). Cambia: un artículo que es
--    ingrediente de alguna receta no se esconde por existencias.
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public._restaurante_qr_platos_hoy(p_branch_id uuid, p_company_id uuid)
 RETURNS TABLE(pid uuid, nombre text, precio numeric, imagen text, categoria text, posicion integer)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select pr.id, pr.name, coalesce(pr.price, 0), pr.image, coalesce(c.name, 'Otros'), m.position
    from public.restaurant_menu_items m
    join public.products pr on pr.id = m.product_id and pr.company_id = p_company_id
    left join public.product_categories c on c.id = pr.category_id
   where m.branch_id = p_branch_id
     and m.is_available
     and m.sold_out_on is distinct from (now() at time zone 'America/Santo_Domingo')::date
     and coalesce(pr.is_active, true) and pr.archived_at is null
     and not (
       coalesce(pr.tracks_stock, true)
       -- 4D: un ingrediente no se agota: el camarero decide al aceptar.
       and not exists (select 1 from public.recipe_items r where r.ingredient_id = pr.id)
       and coalesce(pr.stock, 0) < 1 + coalesce((
         select sum(i.quantity - p.pagado)
           from public.restaurant_order_items i
           join public.restaurant_orders o on o.id = i.order_id
           join lateral public._restaurante_pagado(o.id) p on p.item_id = i.id
          where i.product_id = pr.id and i.status <> 'void'
            and o.company_id = p_company_id and o.status = 'open'
       ), 0));
$function$;

-- -----------------------------------------------------------------------------
-- 5. Lo que falta en el menú de una sucursal, para marcar «Falta …» (plato) y «falta …»
--    (opción) en ámbar en vez de «Agotado». «Alcanza» = existencia − lo que usan los
--    pedidos abiertos ≥ lo que lleva 1 porción. Por plato del menú con receta, el primer
--    ingrediente (por nombre) que no alcanza → (plato, null, ingrediente); por opción con
--    receta de un plato del menú → (plato, opción, ingrediente); por artículo del menú que
--    es ingrediente y no alcanza para 1 → (artículo, null, su nombre).
-- -----------------------------------------------------------------------------
create function public.restaurante_faltantes(p_branch_id uuid)
returns table (product_id uuid, option_id uuid, ingrediente text)
language plpgsql stable security definer set search_path = public as $$
declare
  v_company uuid;
begin
  -- Quien ve los pedidos de la sucursal. v_company sale de la sucursal;
  -- restaurante_ve_pedidos exige que sea la empresa del usuario, salvo el super admin.
  select b.company_id into v_company from public.branches b where b.id = p_branch_id;
  if v_company is null or not public.restaurante_ve_pedidos(p_branch_id, v_company) then
    raise exception 'Sucursal no encontrada.';
  end if;

  -- Sin recetas en la empresa no falta nada (y no se calcula nada).
  if not exists (select 1 from public.recipe_items r where r.company_id = v_company) then
    return;
  end if;

  return query
  with menu as (
    select distinct m.product_id as pid
      from public.restaurant_menu_items m
     where m.branch_id = p_branch_id and m.company_id = v_company
  ),
  ing as (
    select i.id, i.name, i.stock - coalesce(u.cantidad, 0) as libre
      from public.products i
      left join public._receta_en_pedidos(v_company) u on u.ingredient_id = i.id
     where i.company_id = v_company
       and exists (select 1 from public.recipe_items r where r.ingredient_id = i.id)
  )
  (select distinct on (mn.pid) mn.pid, null::uuid, g.name
     from menu mn
     join public.recipe_items r on r.product_id = mn.pid
     join ing g on g.id = r.ingredient_id
    where g.libre < r.quantity
    order by mn.pid, g.name, g.id)
  union all
  (select distinct on (o.id) mn.pid, o.id, g.name
     from menu mn
     join public.product_option_groups og on og.product_id = mn.pid
     join public.product_options o on o.group_id = og.id
     join public.recipe_items r on r.option_id = o.id
     join ing g on g.id = r.ingredient_id
    where g.libre < r.quantity
    order by o.id, g.name, g.id)
  union all
  (select mn.pid, null::uuid, g.name
     from menu mn
     join ing g on g.id = mn.pid
    where g.libre < 1);
end $$;

revoke all on function public.restaurante_faltantes(uuid) from public, anon, authenticated;
grant execute on function public.restaurante_faltantes(uuid) to authenticated, service_role;

-- -----------------------------------------------------------------------------
-- 6. Reporte «Consumo de ingredientes»: de las copias de las ventas no anuladas de la
--    sucursal en el período, lo usado (bajó − volvió), su costo con el de cada venta y la
--    existencia de hoy. Corre como el usuario (security invoker): ve lo que su RLS deja.
-- -----------------------------------------------------------------------------
create function public.reporte_consumo_ingredientes(p_branch_id uuid, p_desde timestamptz, p_hasta timestamptz)
returns table (ingredient_id uuid, nombre text, unidad text, usado numeric, costo numeric, existencia numeric)
language sql stable security invoker set search_path = public as $$
  select c.ingredient_id, p.name, p.unit,
         sum(c.quantity - c.returned_quantity),
         round(sum((c.quantity - c.returned_quantity) * c.cost), 2),
         p.stock
    from public.sale_item_ingredients c
    join public.sale_items si on si.id = c.sale_item_id
    join public.sales s on s.id = si.sale_id
    join public.products p on p.id = c.ingredient_id
   where s.branch_id = p_branch_id
     and s.created_at >= p_desde and s.created_at < p_hasta
     and s.cancelled_at is null
   group by c.ingredient_id, p.name, p.unit, p.stock
   order by p.name, c.ingredient_id
$$;

revoke all on function public.reporte_consumo_ingredientes(uuid, timestamptz, timestamptz) from public, anon, authenticated;
grant execute on function public.reporte_consumo_ingredientes(uuid, timestamptz, timestamptz) to authenticated, service_role;
