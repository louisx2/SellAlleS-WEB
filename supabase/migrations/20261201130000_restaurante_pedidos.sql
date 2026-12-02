-- =============================================================================
-- Restaurante (entrega 1): pedidos, cocina y anulaciones por RPC.
-- Diseño: docs/superpowers/specs/2026-11-29-restaurante-design.md
-- Plan:   docs/superpowers/plans/2026-11-30-restaurante-entrega-1.md (Task 3)
--
-- Pedidos, platos y tickets se leen por tabla (RLS de la migración anterior) y se
-- escriben SOLO por estas funciones (security definer). Cada una:
--   1. Busca la fila y comprueba que su empresa es la activa del usuario y que la
--      sucursal es de esa empresa y suya (o es administrador): `_restaurante_alcance`.
--      Hace falta porque `restaurante_tiene_permiso` le dice que sí al administrador
--      para CUALQUIER sucursal, también de otra empresa. Si no, «… no encontrado».
--   2. Luego el permiso del recurso en esa sucursal.
--
-- Las reglas del plato armado repiten las de src/lib/restaurante.ts
-- (validarEleccion, precioDelPlato, nombreDelPlato, estacionesDelPlato) con los
-- mismos mensajes, letra por letra. Si cambias una, cambia la otra.
--
-- `_restaurante_enviar` es interna (sin grant a nadie): la usan
-- `restaurante_enviar_a_cocina` y, en la Task 4, `restaurante_vincular_venta`.
-- =============================================================================

set local lock_timeout = '5s';

-- -----------------------------------------------------------------------------
-- Ayudantes internos
-- -----------------------------------------------------------------------------

-- ¿La fila (empresa, sucursal) está al alcance del usuario? Super admin; o la
-- empresa es la activa, la sucursal es de esa empresa y (es administrador o la
-- sucursal es suya). El permiso del recurso se mira aparte.
create or replace function public._restaurante_alcance(p_branch_id uuid, p_company_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select public.is_super_admin() or coalesce(
    p_company_id = public.current_company_id()
    and exists (select 1 from public.branches b where b.id = p_branch_id and b.company_id = p_company_id)
    and (public.is_company_admin() or p_branch_id in (select public.user_branch_ids())),
    false);
$$;

-- Envía a cocina los platos por enviar del pedido (y los retenidos, si se pide):
-- pasan a `in_kitchen` y se crean sus tickets según estacionesDelPlato. No mira
-- permisos ni la forma de cobro: eso lo hace quien la llama. Devuelve cuántos
-- platos envió.
create or replace function public._restaurante_enviar(p_order_id uuid, p_incluir_retenidos boolean)
returns int
language plpgsql
security definer
set search_path = public
as $$
declare
  v_order      public.restaurant_orders%rowtype;
  v_item       public.restaurant_order_items%rowtype;
  v_category   uuid;
  v_station    uuid;
  v_opt        record;
  v_sid        uuid;
  v_names      text;
  v_base       text;
  v_sueltas    text[];
  v_propias    uuid[];
  v_partes     jsonb;
  v_prop       uuid;
  v_enviados   int := 0;
begin
  select * into v_order from public.restaurant_orders where id = p_order_id for update;
  if not found then
    raise exception 'Pedido no encontrado.';
  end if;

  for v_item in
    select * from public.restaurant_order_items
     where order_id = p_order_id
       and status = 'pending'
       and (not hold or coalesce(p_incluir_retenidos, false))
     order by created_at, id
     for update
  loop
    -- Estación del producto: la de su categoría (si está activa); si no, la
    -- primera estación activa de la sucursal; sin estaciones, null.
    v_station := null;
    select p.category_id into v_category from public.products p where p.id = v_item.product_id;
    if v_category is not null then
      select s.id into v_station
        from public.restaurant_station_categories sc
        join public.restaurant_stations s on s.id = sc.station_id
       where sc.branch_id = v_order.branch_id
         and sc.category_id = v_category
         and s.is_active;
    end if;
    if v_station is null then
      select s.id into v_station
        from public.restaurant_stations s
       where s.branch_id = v_order.branch_id and s.is_active
       order by s.position, s.created_at, s.id
       limit 1;
    end if;

    -- El nombre del plato sin las opciones: el item guarda «Plato (A, B)».
    select string_agg(e.value ->> 'name', ', ' order by e.n) into v_names
      from jsonb_array_elements(v_item.options) with ordinality e(value, n);
    v_base := v_item.name;
    if v_names is not null and right(v_item.name, length(' (' || v_names || ')')) = ' (' || v_names || ')' then
      v_base := left(v_item.name, length(v_item.name) - length(' (' || v_names || ')'));
    end if;

    -- estacionesDelPlato: las opciones con estación propia (activa, de la sucursal
    -- y distinta de la del producto) van a la suya; el resto, con el producto.
    v_sueltas := '{}';
    v_propias := '{}';
    v_partes  := '{}'::jsonb;
    for v_opt in
      select e.value ->> 'name' as name, nullif(e.value ->> 'stationId', '')::uuid as station_id
        from jsonb_array_elements(v_item.options) with ordinality e(value, n)
       order by e.n
    loop
      v_sid := null;
      if v_opt.station_id is not null then
        select s.id into v_sid
          from public.restaurant_stations s
         where s.id = v_opt.station_id and s.branch_id = v_order.branch_id and s.is_active;
      end if;
      if v_sid is not null and v_sid is distinct from v_station then
        if not (v_sid = any(v_propias)) then
          v_propias := v_propias || v_sid;
        end if;
        v_partes := jsonb_set(v_partes, array[v_sid::text],
                              coalesce(v_partes -> v_sid::text, '[]'::jsonb) || to_jsonb(v_opt.name));
      else
        v_sueltas := v_sueltas || v_opt.name;
      end if;
    end loop;

    if v_station is not null or cardinality(v_sueltas) > 0 or cardinality(v_propias) = 0 then
      insert into public.restaurant_kitchen_tickets (company_id, item_id, order_id, branch_id, station_id, parts)
      values (v_item.company_id, v_item.id, v_item.order_id, v_item.branch_id, v_station,
              array[v_base] || v_sueltas);
    end if;
    foreach v_prop in array v_propias loop
      insert into public.restaurant_kitchen_tickets (company_id, item_id, order_id, branch_id, station_id, parts)
      values (v_item.company_id, v_item.id, v_item.order_id, v_item.branch_id, v_prop,
              array(select jsonb_array_elements_text(v_partes -> v_prop::text)));
    end loop;

    update public.restaurant_order_items
       set status = 'in_kitchen', sent_at = now()
     where id = v_item.id;
    v_enviados := v_enviados + 1;
  end loop;

  return v_enviados;
end;
$$;

-- -----------------------------------------------------------------------------
-- Abrir pedido
-- -----------------------------------------------------------------------------

create or replace function public.restaurante_abrir_pedido(
  p_branch_id uuid, p_order_type text, p_place_id uuid,
  p_customer_name text, p_customer_phone text, p_staff_id uuid)
returns public.restaurant_orders
language plpgsql
security definer
set search_path = public
as $$
declare
  v_company uuid;
  v_types   text[];
  v_place   public.restaurant_places%rowtype;
  v_hoy     date := (now() at time zone 'America/Santo_Domingo')::date;
  v_number  integer;
  v_order   public.restaurant_orders%rowtype;
begin
  select company_id into v_company from public.branches where id = p_branch_id;
  if v_company is null or not public._restaurante_alcance(p_branch_id, v_company) then
    raise exception 'Sucursal no encontrada.';
  end if;
  if not public.restaurante_tiene_permiso(p_branch_id, 'restaurant', 'create') then
    raise exception 'Tu rol no permite abrir pedidos.';
  end if;

  select order_types into v_types from public.restaurant_settings where branch_id = p_branch_id;
  v_types := coalesce(v_types, '{counter,takeout}'::text[]);
  if p_order_type is null or not (p_order_type = any(v_types)) then
    raise exception 'Ese tipo de pedido no está activo en esta sucursal.';
  end if;
  if p_order_type = 'table' and p_place_id is null then
    raise exception 'Elige la mesa.';
  end if;

  if p_staff_id is not null and not exists (
    select 1 from public.restaurant_staff
     where id = p_staff_id and branch_id = p_branch_id and is_active
  ) then
    raise exception 'Ese camarero no es de esta sucursal.';
  end if;

  -- Un pedido a la vez por sucursal: el número del día y la mesa libre.
  perform pg_advisory_xact_lock(hashtextextended('restaurant_orders:' || p_branch_id::text, 0));

  if p_place_id is not null then
    select * into v_place from public.restaurant_places
     where id = p_place_id and branch_id = p_branch_id and is_active;
    if not found then
      raise exception 'Esa mesa no es de esta sucursal.';
    end if;
    if exists (select 1 from public.restaurant_orders where place_id = p_place_id and status = 'open') then
      raise exception 'La mesa % ya tiene una cuenta abierta.', v_place.name;
    end if;
  end if;

  select coalesce(max(number), 0) + 1 into v_number
    from public.restaurant_orders
   where branch_id = p_branch_id and business_date = v_hoy;

  insert into public.restaurant_orders
    (company_id, branch_id, number, business_date, place_id, order_type,
     customer_name, customer_phone, staff_id, opened_by)
  values
    (v_company, p_branch_id, v_number, v_hoy, p_place_id, p_order_type,
     nullif(btrim(p_customer_name), ''), nullif(btrim(p_customer_phone), ''), p_staff_id, auth.uid())
  returning * into v_order;

  return v_order;
end;
$$;

-- -----------------------------------------------------------------------------
-- Agregar plato (con las reglas de validarEleccion / precioDelPlato / nombreDelPlato)
-- -----------------------------------------------------------------------------

create or replace function public.restaurante_agregar_plato(
  p_order_id uuid, p_product_id uuid, p_quantity numeric,
  p_option_ids uuid[], p_note text, p_hold boolean)
returns public.restaurant_order_items
language plpgsql
security definer
set search_path = public
as $$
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

  -- Un plato que lleva inventario se descuenta al cobrar, y la venta falla si no
  -- alcanza. Para no cocinar algo que luego no se puede cobrar, se compara la
  -- existencia con lo ya pedido en cuentas abiertas (todavía sin descontar) más
  -- lo que se pide ahora. (Sin dato, lleva inventario: como el trigger de la venta.)
  if coalesce(v_product.tracks_stock, true) and coalesce(v_product.stock, 0) < p_quantity + coalesce((
    select sum(i.quantity)
      from public.restaurant_order_items i
      join public.restaurant_orders o on o.id = i.order_id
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
$$;

-- -----------------------------------------------------------------------------
-- Enviar a cocina
-- -----------------------------------------------------------------------------

create or replace function public.restaurante_enviar_a_cocina(p_order_id uuid, p_incluir_retenidos boolean default false)
returns int
language plpgsql
security definer
set search_path = public
as $$
declare
  v_order public.restaurant_orders%rowtype;
  v_mode  text;
begin
  select * into v_order from public.restaurant_orders where id = p_order_id for update;
  if not found or not public._restaurante_alcance(v_order.branch_id, v_order.company_id) then
    raise exception 'Pedido no encontrado.';
  end if;
  if not public.restaurante_tiene_permiso(v_order.branch_id, 'restaurant', 'edit') then
    raise exception 'Tu rol no permite cambiar pedidos.';
  end if;
  if v_order.status = 'cancelled' then
    raise exception 'Este pedido está cancelado.';
  end if;

  select charge_mode into v_mode from public.restaurant_settings where branch_id = v_order.branch_id;
  if coalesce(v_mode, 'upfront') = 'upfront' and v_order.status <> 'paid' then
    raise exception 'Cobra el pedido para enviarlo a cocina.';
  end if;

  return public._restaurante_enviar(p_order_id, coalesce(p_incluir_retenidos, false));
end;
$$;

-- -----------------------------------------------------------------------------
-- Cocina: marcar listo y deshacer
-- -----------------------------------------------------------------------------

-- Se bloquea primero el plato (y luego el ticket): si dos estaciones marcan a la
-- vez los dos tickets del mismo plato, la segunda ve el ticket de la primera.
create or replace function public.restaurante_marcar_listo(p_ticket_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_ticket public.restaurant_kitchen_tickets%rowtype;
  v_item   public.restaurant_order_items%rowtype;
begin
  select * into v_ticket from public.restaurant_kitchen_tickets where id = p_ticket_id;
  if not found or not public._restaurante_alcance(v_ticket.branch_id, v_ticket.company_id) then
    raise exception 'Ticket no encontrado.';
  end if;
  if not public.restaurante_tiene_permiso(v_ticket.branch_id, 'restaurant-kitchen', 'edit') then
    raise exception 'Tu rol no permite usar la pantalla de cocina.';
  end if;

  select * into v_item from public.restaurant_order_items where id = v_ticket.item_id for update;
  select * into v_ticket from public.restaurant_kitchen_tickets where id = p_ticket_id for update;
  if not found then
    raise exception 'Ticket no encontrado.';
  end if;
  if v_ticket.status = 'ready' then
    return;
  end if;

  update public.restaurant_kitchen_tickets set status = 'ready', ready_at = now() where id = p_ticket_id;

  if v_item.status = 'in_kitchen' and not exists (
    select 1 from public.restaurant_kitchen_tickets
     where item_id = v_item.id and status <> 'ready'
  ) then
    update public.restaurant_order_items set status = 'ready', ready_at = now() where id = v_item.id;
  end if;
end;
$$;

create or replace function public.restaurante_deshacer_listo(p_ticket_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_ticket public.restaurant_kitchen_tickets%rowtype;
  v_item   public.restaurant_order_items%rowtype;
begin
  select * into v_ticket from public.restaurant_kitchen_tickets where id = p_ticket_id;
  if not found or not public._restaurante_alcance(v_ticket.branch_id, v_ticket.company_id) then
    raise exception 'Ticket no encontrado.';
  end if;
  if not public.restaurante_tiene_permiso(v_ticket.branch_id, 'restaurant-kitchen', 'edit') then
    raise exception 'Tu rol no permite usar la pantalla de cocina.';
  end if;

  select * into v_item from public.restaurant_order_items where id = v_ticket.item_id for update;
  select * into v_ticket from public.restaurant_kitchen_tickets where id = p_ticket_id for update;
  if not found then
    raise exception 'Ticket no encontrado.';
  end if;
  if v_item.status = 'delivered' then
    raise exception 'Este plato ya se entregó.';
  end if;
  if v_ticket.status = 'in_kitchen' then
    return;
  end if;

  update public.restaurant_kitchen_tickets set status = 'in_kitchen', ready_at = null where id = p_ticket_id;
  if v_item.status = 'ready' then
    update public.restaurant_order_items set status = 'in_kitchen', ready_at = null where id = v_item.id;
  end if;
end;
$$;

-- -----------------------------------------------------------------------------
-- Entregar platos listos
-- -----------------------------------------------------------------------------

create or replace function public.restaurante_entregar(p_item_ids uuid[])
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id   uuid;
  v_item public.restaurant_order_items%rowtype;
begin
  for v_id in select distinct x from unnest(coalesce(p_item_ids, '{}'::uuid[])) x order by 1 loop
    select * into v_item from public.restaurant_order_items where id = v_id for update;
    if not found or not public._restaurante_alcance(v_item.branch_id, v_item.company_id) then
      raise exception 'Plato no encontrado.';
    end if;
    if not public.restaurante_tiene_permiso(v_item.branch_id, 'restaurant', 'edit') then
      raise exception 'Tu rol no permite cambiar pedidos.';
    end if;
    if v_item.status <> 'ready' then
      raise exception '«%» todavía no está listo.', v_item.name;
    end if;
    update public.restaurant_order_items set status = 'delivered', delivered_at = now() where id = v_id;
  end loop;
end;
$$;

-- -----------------------------------------------------------------------------
-- Anular un plato
-- -----------------------------------------------------------------------------

-- Por enviar: se borra (con Pedidos «editar»). Enviado: queda anulado, con quién,
-- cuándo y por qué, y sus tickets salen de la cocina (exige «Anular plato enviado»).
create or replace function public.restaurante_anular_plato(p_item_id uuid, p_reason text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_item  public.restaurant_order_items%rowtype;
  v_order public.restaurant_orders%rowtype;
begin
  select * into v_item from public.restaurant_order_items where id = p_item_id;
  if not found or not public._restaurante_alcance(v_item.branch_id, v_item.company_id) then
    raise exception 'Plato no encontrado.';
  end if;
  if not public.restaurante_tiene_permiso(v_item.branch_id, 'restaurant', 'edit') then
    raise exception 'Tu rol no permite cambiar pedidos.';
  end if;

  select * into v_order from public.restaurant_orders where id = v_item.order_id for update;
  select * into v_item from public.restaurant_order_items where id = p_item_id for update;
  if not found then
    raise exception 'Plato no encontrado.';
  end if;
  if v_order.status = 'paid' then
    raise exception 'El pedido ya está cobrado. Anula la venta en Movimientos y vuelve a abrirlo.';
  end if;
  if v_order.status = 'cancelled' then
    raise exception 'Este pedido está cancelado.';
  end if;
  if v_item.status = 'void' then
    raise exception 'Este plato ya está anulado.';
  end if;

  if v_item.status = 'pending' then
    delete from public.restaurant_order_items where id = p_item_id;
    return;
  end if;

  if not public.restaurante_tiene_permiso(v_item.branch_id, 'restaurant-void', 'edit') then
    raise exception 'Tu rol no permite anular platos enviados a cocina.';
  end if;
  if nullif(btrim(p_reason), '') is null then
    raise exception 'Escribe el motivo de la anulación.';
  end if;

  delete from public.restaurant_kitchen_tickets where item_id = p_item_id;
  update public.restaurant_order_items
     set status = 'void', cancelled_by = auth.uid(), cancelled_at = now(), cancel_reason = btrim(p_reason)
   where id = p_item_id;
end;
$$;

-- -----------------------------------------------------------------------------
-- Mover de mesa y cambiar de camarero
-- -----------------------------------------------------------------------------

create or replace function public.restaurante_mover_pedido(p_order_id uuid, p_place_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_order public.restaurant_orders%rowtype;
  v_place public.restaurant_places%rowtype;
begin
  select * into v_order from public.restaurant_orders where id = p_order_id;
  if not found or not public._restaurante_alcance(v_order.branch_id, v_order.company_id) then
    raise exception 'Pedido no encontrado.';
  end if;
  if not public.restaurante_tiene_permiso(v_order.branch_id, 'restaurant', 'edit') then
    raise exception 'Tu rol no permite cambiar pedidos.';
  end if;

  -- El mismo candado que abrir pedido: nadie ocupa la mesa mientras tanto.
  perform pg_advisory_xact_lock(hashtextextended('restaurant_orders:' || v_order.branch_id::text, 0));
  select * into v_order from public.restaurant_orders where id = p_order_id for update;

  if v_order.status = 'cancelled' then
    raise exception 'Este pedido está cancelado.';
  end if;
  if p_place_id is null then
    if v_order.order_type = 'table' then
      raise exception 'Elige la mesa.';
    end if;
  else
    select * into v_place from public.restaurant_places
     where id = p_place_id and branch_id = v_order.branch_id and is_active;
    if not found then
      raise exception 'Esa mesa no es de esta sucursal.';
    end if;
    if v_order.status = 'open' and exists (
      select 1 from public.restaurant_orders
       where place_id = p_place_id and status = 'open' and id <> p_order_id
    ) then
      raise exception 'La mesa % ya tiene una cuenta abierta.', v_place.name;
    end if;
  end if;

  update public.restaurant_orders set place_id = p_place_id where id = p_order_id;
end;
$$;

-- Solo con la cuenta abierta: al cobrar se congela el % del camarero.
create or replace function public.restaurante_cambiar_camarero(p_order_id uuid, p_staff_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_order public.restaurant_orders%rowtype;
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
  if p_staff_id is not null and not exists (
    select 1 from public.restaurant_staff
     where id = p_staff_id and branch_id = v_order.branch_id and is_active
  ) then
    raise exception 'Ese camarero no es de esta sucursal.';
  end if;

  update public.restaurant_orders set staff_id = p_staff_id where id = p_order_id;
end;
$$;

-- -----------------------------------------------------------------------------
-- Cancelar el pedido
-- -----------------------------------------------------------------------------

-- Solo abierto. Lo que no se envió se borra; lo enviado queda anulado con el
-- mismo motivo (y entonces hace falta «Anular plato enviado» y el motivo).
create or replace function public.restaurante_cancelar_pedido(p_order_id uuid, p_reason text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_order   public.restaurant_orders%rowtype;
  v_reason  text := nullif(btrim(p_reason), '');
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

  -- Platos antes que tickets, en el mismo orden que la cocina (marcar listo).
  perform 1 from public.restaurant_order_items where order_id = p_order_id order by id for update;

  if exists (
    select 1 from public.restaurant_order_items
     where order_id = p_order_id and status in ('in_kitchen', 'ready', 'delivered')
  ) then
    if not public.restaurante_tiene_permiso(v_order.branch_id, 'restaurant-void', 'edit') then
      raise exception 'Tu rol no permite anular platos enviados a cocina.';
    end if;
    if v_reason is null then
      raise exception 'Escribe el motivo de la anulación.';
    end if;
  end if;

  delete from public.restaurant_kitchen_tickets where order_id = p_order_id;
  delete from public.restaurant_order_items where order_id = p_order_id and status = 'pending';
  update public.restaurant_order_items
     set status = 'void', cancelled_by = auth.uid(), cancelled_at = now(), cancel_reason = v_reason
   where order_id = p_order_id and status in ('in_kitchen', 'ready', 'delivered');
  update public.restaurant_orders
     set status = 'cancelled', cancelled_at = now(), cancelled_by = auth.uid(), cancel_reason = v_reason
   where id = p_order_id;
end;
$$;

-- -----------------------------------------------------------------------------
-- Agotado hoy (plato del menú u opción)
-- -----------------------------------------------------------------------------

-- La opción es del producto (vale en todas las sucursales); se exige que el
-- producto esté en el menú de esta sucursal.
create or replace function public.restaurante_agotado(
  p_branch_id uuid, p_product_id uuid, p_option_id uuid, p_agotado boolean)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_company uuid;
  v_hoy     date := (now() at time zone 'America/Santo_Domingo')::date;
  v_valor   date;
begin
  select company_id into v_company from public.branches where id = p_branch_id;
  if v_company is null or not public._restaurante_alcance(p_branch_id, v_company) then
    raise exception 'Sucursal no encontrada.';
  end if;
  if not (public.restaurante_tiene_permiso(p_branch_id, 'restaurant', 'edit')
          or public.restaurante_tiene_permiso(p_branch_id, 'restaurant-kitchen', 'edit')) then
    raise exception 'Tu rol no permite marcar platos agotados.';
  end if;
  if not exists (
    select 1 from public.restaurant_menu_items
     where branch_id = p_branch_id and product_id = p_product_id and company_id = v_company
  ) then
    raise exception 'Ese plato no está en el menú de esta sucursal.';
  end if;

  v_valor := case when coalesce(p_agotado, false) then v_hoy end;

  if p_option_id is null then
    update public.restaurant_menu_items set sold_out_on = v_valor
     where branch_id = p_branch_id and product_id = p_product_id;
  else
    update public.product_options o set sold_out_on = v_valor
      from public.product_option_groups g
     where o.id = p_option_id and g.id = o.group_id
       and g.product_id = p_product_id and o.company_id = v_company;
    if not found then
      raise exception 'Esa opción no es de este plato.';
    end if;
  end if;
end;
$$;

-- -----------------------------------------------------------------------------
-- Permisos de ejecución
-- -----------------------------------------------------------------------------

-- Internas: nadie las llama por la API (las usan las funciones de arriba, que
-- corren como su dueño).
revoke all on function public._restaurante_alcance(uuid, uuid) from public, anon, authenticated, service_role;
revoke all on function public._restaurante_enviar(uuid, boolean) from public, anon, authenticated, service_role;

revoke all on function public.restaurante_abrir_pedido(uuid, text, uuid, text, text, uuid) from public, anon, authenticated;
revoke all on function public.restaurante_agregar_plato(uuid, uuid, numeric, uuid[], text, boolean) from public, anon, authenticated;
revoke all on function public.restaurante_enviar_a_cocina(uuid, boolean) from public, anon, authenticated;
revoke all on function public.restaurante_marcar_listo(uuid) from public, anon, authenticated;
revoke all on function public.restaurante_deshacer_listo(uuid) from public, anon, authenticated;
revoke all on function public.restaurante_entregar(uuid[]) from public, anon, authenticated;
revoke all on function public.restaurante_anular_plato(uuid, text) from public, anon, authenticated;
revoke all on function public.restaurante_mover_pedido(uuid, uuid) from public, anon, authenticated;
revoke all on function public.restaurante_cambiar_camarero(uuid, uuid) from public, anon, authenticated;
revoke all on function public.restaurante_cancelar_pedido(uuid, text) from public, anon, authenticated;
revoke all on function public.restaurante_agotado(uuid, uuid, uuid, boolean) from public, anon, authenticated;

grant execute on function public.restaurante_abrir_pedido(uuid, text, uuid, text, text, uuid) to authenticated, service_role;
grant execute on function public.restaurante_agregar_plato(uuid, uuid, numeric, uuid[], text, boolean) to authenticated, service_role;
grant execute on function public.restaurante_enviar_a_cocina(uuid, boolean) to authenticated, service_role;
grant execute on function public.restaurante_marcar_listo(uuid) to authenticated, service_role;
grant execute on function public.restaurante_deshacer_listo(uuid) to authenticated, service_role;
grant execute on function public.restaurante_entregar(uuid[]) to authenticated, service_role;
grant execute on function public.restaurante_anular_plato(uuid, text) to authenticated, service_role;
grant execute on function public.restaurante_mover_pedido(uuid, uuid) to authenticated, service_role;
grant execute on function public.restaurante_cambiar_camarero(uuid, uuid) to authenticated, service_role;
grant execute on function public.restaurante_cancelar_pedido(uuid, text) to authenticated, service_role;
grant execute on function public.restaurante_agotado(uuid, uuid, uuid, boolean) to authenticated, service_role;
