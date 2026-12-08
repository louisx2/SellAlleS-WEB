-- =============================================================================
-- Restaurante, entrega 4B (Task 2): unir y soltar mesas.
-- Diseño: docs/superpowers/specs/2026-12-07-restaurante-dividir-unir-design.md §5.5, §5.7
-- Plan:   docs/superpowers/plans/2026-12-08-restaurante-entrega-4b.md (Task 2)
--
-- Una cuenta puede tener varias mesas: la principal (place_id) y las unidas
-- (joined_place_ids). Una mesa está en una sola cuenta abierta a la vez, como principal o
-- como unida. Todo lo que buscaba «la cuenta abierta de esta mesa» la busca también entre
-- las unidas (_restaurante_cuenta_de_mesa). Cuando la cuenta se cobra o se cancela, sus
-- mesas unidas quedan libres solas: solo cuentan las cuentas abiertas.
--
-- Lo que hace:
--   1. restaurant_orders.joined_place_ids (las mesas unidas) y merged_into (la cuenta que
--      absorbió a esta al unir).
--   2. _restaurante_cuenta_de_mesa: interna, sin grant.
--   3. restaurante_unir_mesa y restaurante_soltar_mesa (RPC nuevas). Unir una mesa libre
--      la suma a la cuenta; unir una mesa con cuenta pasa a esta cuenta sus platos, sus
--      tickets de cocina, sus solicitudes del QR y sus mesas, y cancela la otra con
--      «Unida al pedido #N». No con partes cobradas en ninguna de las dos.
--   4. Abrir pedido, mover, reabrir y aceptar del QR buscan la cuenta de la mesa con la
--      interna. Mover a una mesa unida a la misma cuenta la hace la principal y la saca de
--      las unidas. Reabrir deja la cuenta sin mesas unidas (quedaron libres al cobrarla).
--   5. El estado del QR: el cliente de una mesa unida ve la cuenta a la que está unida.
--
-- Va después de la 20261208100000 (Task 1): restaurante_reabrir_pedido se rehace desde la
-- versión de esa migración, y su huella es la de después de aplicarla (si la de Task 1 no
-- está, esta falla sin tocar nada). Las demás se rehacen desde su definición viva y solo
-- cambia lo que se dice arriba. `create or replace` conserva sus dueños y sus grants (no
-- se tocan). create_sale_with_items no se toca.
-- =============================================================================

set local lock_timeout = '5s';

-- -----------------------------------------------------------------------------
-- 0. Huellas de las funciones que se rehacen: si alguien las cambió desde que se
--    escribió esta migración, falla sin tocar nada.
-- -----------------------------------------------------------------------------
do $$
declare
  v record;
begin
  for v in
    select * from (values
      ('public.restaurante_abrir_pedido(uuid,text,uuid,text,text,uuid)', '2eda552663d0a5c00065f713314b8177'),
      ('public.restaurante_mover_pedido(uuid,uuid)', '6c4af3715f9d330110775e2056cc695d'),
      -- La de la migración 20261208100000 (Task 1), no la viva de antes.
      ('public.restaurante_reabrir_pedido(uuid)', '18daf90a858b878865a675842e0bfe33'),
      ('public.restaurante_qr_aceptar(uuid,uuid)', '091ab7f607bba44720dd9f2514b61a0e'),
      ('public.restaurante_qr_estado(text,text)', '9fe26845d338f24e90b78b1aef107af7')
    ) h(fn, huella)
  loop
    if md5(pg_get_functiondef(v.fn::regprocedure)) <> v.huella then
      raise exception '% cambió desde que se escribió esta migración (md5 %). Revísala antes de aplicar.',
        v.fn, md5(pg_get_functiondef(v.fn::regprocedure));
    end if;
  end loop;
end;
$$;

-- -----------------------------------------------------------------------------
-- 1. Las mesas unidas y la cuenta que absorbió a otra
-- -----------------------------------------------------------------------------

-- Las mesas unidas a la cuenta, además de la principal (place_id). Las suma y las quita
-- restaurante_unir_mesa / restaurante_soltar_mesa; mover a una de ellas la saca de aquí y
-- reabrir las vacía. Sin FK (un arreglo no la admite): unir comprueba que cada mesa es
-- activa y de la sucursal de la cuenta.
alter table public.restaurant_orders add column joined_place_ids uuid[] not null default '{}';

-- La cuenta que absorbió a esta al unir su mesa (esta queda cancelada con «Unida al pedido
-- #N»). La leen los reportes para no contar una cuenta unida como una cancelación. Sin FK a
-- propósito: una segunda relación de restaurant_orders consigo misma vuelve ambiguos los
-- embeds de PostgREST de la tabla.
alter table public.restaurant_orders add column merged_into uuid;

comment on column public.restaurant_orders.joined_place_ids is
  'Mesas unidas a la cuenta, además de la principal (place_id). Las escriben restaurante_unir_mesa, restaurante_soltar_mesa, restaurante_mover_pedido y restaurante_reabrir_pedido.';
comment on column public.restaurant_orders.merged_into is
  'La cuenta que absorbió a esta al unir su mesa (esta queda cancelada, «Unida al pedido #N»). Sin FK a propósito: una segunda relación consigo misma vuelve ambiguos los embeds de PostgREST.';

-- -----------------------------------------------------------------------------
-- 2. Interna: la cuenta abierta de una mesa
-- -----------------------------------------------------------------------------

-- La cuenta abierta en la que está la mesa, como principal o como unida; null si está
-- libre. Las unidas se buscan entre las cuentas abiertas de la sucursal de la mesa (unir
-- solo une mesas de la misma sucursal), así la consulta usa los índices por mesa y por
-- sucursal y estado en vez de recorrer todos los pedidos.
create or replace function public._restaurante_cuenta_de_mesa(p_place_id uuid)
returns uuid
language sql
stable
security definer
set search_path = public
as $$
  select o.id
    from public.restaurant_orders o
   where o.status = 'open'
     and (o.place_id = p_place_id
          or (o.branch_id = (select pl.branch_id from public.restaurant_places pl where pl.id = p_place_id)
              and p_place_id = any(o.joined_place_ids)))
   order by o.created_at, o.id
   limit 1
$$;

revoke all on function public._restaurante_cuenta_de_mesa(uuid) from public, anon, authenticated, service_role;

-- -----------------------------------------------------------------------------
-- 3. Unir y soltar una mesa
-- -----------------------------------------------------------------------------

-- «Unir mesa»: suma otra mesa de la sucursal a una cuenta abierta que ya está en una mesa.
-- Si esa mesa tiene una cuenta abierta (B), sus platos, sus tickets de cocina (con su
-- estado y su hora de envío) y sus solicitudes del QR pasan a esta cuenta, junto con sus
-- mesas; esta se queda con su camarero, o con el de B si no tenía; B queda cancelada con
-- «Unida al pedido #N» y apuntando a esta. Si la mesa está libre, solo se suma. Ninguna de
-- las dos puede tener partes cobradas (lo cobrado se queda en su cuenta). La parte en
-- cobro de esta cuenta se borra: sus platos cambiaron.
create or replace function public.restaurante_unir_mesa(p_order_id uuid, p_place_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_order   public.restaurant_orders%rowtype;
  v_place   public.restaurant_places%rowtype;
  v_otra_id uuid;
  v_otra    public.restaurant_orders%rowtype;
begin
  select * into v_order from public.restaurant_orders where id = p_order_id;
  if not found or not public._restaurante_alcance(v_order.branch_id, v_order.company_id) then
    raise exception 'Pedido no encontrado.';
  end if;
  if not public.restaurante_tiene_permiso(v_order.branch_id, 'restaurant', 'edit') then
    raise exception 'Tu rol no permite cambiar pedidos.';
  end if;

  -- El mismo candado que abrir y mover: nadie ocupa ni suelta mesas mientras tanto.
  perform pg_advisory_xact_lock(hashtextextended('restaurant_orders:' || v_order.branch_id::text, 0));
  select * into v_order from public.restaurant_orders where id = p_order_id for update;

  if v_order.status <> 'open' then
    raise exception 'Este pedido ya no está abierto.';
  end if;
  if v_order.place_id is null then
    raise exception 'Pon primero esta cuenta en una mesa.';
  end if;
  select * into v_place from public.restaurant_places
   where id = p_place_id and branch_id = v_order.branch_id and is_active;
  if not found then
    raise exception 'Esa mesa no es de esta sucursal.';
  end if;
  if p_place_id = v_order.place_id or p_place_id = any(v_order.joined_place_ids) then
    raise exception 'Esa mesa ya está en esta cuenta.';
  end if;

  -- La cuenta de la mesa, bloqueada como esta. Si mientras se esperaba se cobró o se
  -- canceló (eso no pasa por el candado de la sucursal), la mesa quedó libre.
  v_otra_id := public._restaurante_cuenta_de_mesa(p_place_id);
  if v_otra_id is not null then
    select * into v_otra from public.restaurant_orders where id = v_otra_id for update;
    if v_otra.status <> 'open' then
      v_otra_id := null;
    end if;
  end if;

  if exists (
    select 1 from public.sales s
     where s.restaurant_order_id in (p_order_id, v_otra_id) and s.cancelled_at is null
  ) then
    raise exception 'No se puede unir: una de las cuentas ya tiene partes cobradas.';
  end if;

  if v_otra_id is not null then
    -- Platos antes que tickets, en el mismo orden que la cocina y _restaurante_enviar.
    perform 1 from public.restaurant_order_items where order_id = v_otra_id order by id for update;
    update public.restaurant_order_items set order_id = p_order_id where order_id = v_otra_id;
    update public.restaurant_kitchen_tickets set order_id = p_order_id where order_id = v_otra_id;
    update public.restaurant_qr_requests set order_id = p_order_id where order_id = v_otra_id;

    update public.restaurant_orders
       set joined_place_ids = joined_place_ids || array_remove(v_otra.place_id || v_otra.joined_place_ids, null),
           staff_id = coalesce(staff_id, v_otra.staff_id),
           charging_part = null
     where id = p_order_id;

    update public.restaurant_orders
       set status = 'cancelled', cancelled_at = now(), cancelled_by = auth.uid(),
           cancel_reason = 'Unida al pedido #' || v_order.number,
           merged_into = p_order_id, joined_place_ids = '{}'
     where id = v_otra_id;
  else
    update public.restaurant_orders
       set joined_place_ids = joined_place_ids || p_place_id,
           charging_part = null
     where id = p_order_id;
  end if;
end;
$$;

-- «Soltar <mesa>»: quita una mesa unida de la cuenta. Los platos se quedan donde están.
create or replace function public.restaurante_soltar_mesa(p_order_id uuid, p_place_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_order public.restaurant_orders%rowtype;
begin
  select * into v_order from public.restaurant_orders where id = p_order_id;
  if not found or not public._restaurante_alcance(v_order.branch_id, v_order.company_id) then
    raise exception 'Pedido no encontrado.';
  end if;
  if not public.restaurante_tiene_permiso(v_order.branch_id, 'restaurant', 'edit') then
    raise exception 'Tu rol no permite cambiar pedidos.';
  end if;

  -- El mismo candado que abrir, mover y unir.
  perform pg_advisory_xact_lock(hashtextextended('restaurant_orders:' || v_order.branch_id::text, 0));
  select * into v_order from public.restaurant_orders where id = p_order_id for update;

  if not coalesce(p_place_id = any(v_order.joined_place_ids), false) then
    raise exception 'Esa mesa no está unida a esta cuenta.';
  end if;

  update public.restaurant_orders
     set joined_place_ids = array_remove(joined_place_ids, p_place_id)
   where id = p_order_id;
end;
$$;

revoke all on function public.restaurante_unir_mesa(uuid, uuid) from public, anon, authenticated;
grant execute on function public.restaurante_unir_mesa(uuid, uuid) to authenticated, service_role;
revoke all on function public.restaurante_soltar_mesa(uuid, uuid) from public, anon, authenticated;
grant execute on function public.restaurante_soltar_mesa(uuid, uuid) to authenticated, service_role;

-- -----------------------------------------------------------------------------
-- 4. Abrir, mover, reabrir y aceptar del QR: la cuenta de la mesa, también como unida
-- -----------------------------------------------------------------------------

-- Abrir en una mesa: libre si no está en ninguna cuenta abierta, ni como principal ni
-- como unida.
create or replace function public.restaurante_abrir_pedido(p_branch_id uuid, p_order_type text, p_place_id uuid,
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
    -- Ocupada: es la principal o una unida de una cuenta abierta.
    if public._restaurante_cuenta_de_mesa(p_place_id) is not null then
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

-- Mover de mesa cambia la principal; las unidas se quedan unidas. La mesa nueva está
-- ocupada si es de otra cuenta abierta (principal o unida). Si es una de las unidas de
-- esta misma cuenta, pasa a ser la principal y sale de las unidas.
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
    -- Ocupada por otra cuenta abierta (la mesa es suya, como principal o unida).
    if v_order.status = 'open'
       and coalesce(public._restaurante_cuenta_de_mesa(p_place_id), p_order_id) <> p_order_id then
      raise exception 'La mesa % ya tiene una cuenta abierta.', v_place.name;
    end if;
  end if;

  update public.restaurant_orders
     set place_id = p_place_id, joined_place_ids = array_remove(joined_place_ids, p_place_id)
   where id = p_order_id;
end;
$$;

-- Reabrir (la versión de la migración 20261208100000): la mesa principal tiene que estar
-- libre, también como unida de otra cuenta. La cuenta vuelve sin mesas unidas: quedaron
-- libres al cobrarla y otra cuenta pudo ocuparlas.
create or replace function public.restaurante_reabrir_pedido(p_order_id uuid)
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

  -- El mismo candado que abrir y mover: nadie ocupa la mesa mientras tanto.
  perform pg_advisory_xact_lock(hashtextextended('restaurant_orders:' || v_order.branch_id::text, 0));
  select * into v_order from public.restaurant_orders where id = p_order_id for update;

  if v_order.status <> 'paid'
     or not exists (
       select 1
         from public.restaurant_order_items it
         join public._restaurante_pagado(p_order_id) p on p.item_id = it.id
        where it.order_id = p_order_id and it.status <> 'void' and p.pagado < it.quantity
     ) then
    raise exception 'Este pedido tiene una venta vigente.';
  end if;

  if v_order.place_id is not null
     and coalesce(public._restaurante_cuenta_de_mesa(v_order.place_id), p_order_id) <> p_order_id then
    select * into v_place from public.restaurant_places where id = v_order.place_id;
    raise exception 'La mesa % ya tiene una cuenta abierta.', v_place.name;
  end if;

  update public.restaurant_orders
     set status = 'open', paid_at = null, commission_rate = null, charging_part = null, joined_place_ids = '{}'
   where id = p_order_id;
end;
$$;

-- Aceptar un pedido del QR: cae en la cuenta abierta de su mesa, también si la mesa está
-- unida a otra cuenta.
create or replace function public.restaurante_qr_aceptar(p_request_id uuid, p_staff_id uuid default null)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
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

  for v_el in select * from jsonb_array_elements(v_req.lines) loop
    v_ops := array(select x::uuid from jsonb_array_elements_text(coalesce(v_el -> 'opciones', '[]'::jsonb)) x);
    perform public.restaurante_agregar_plato(
      v_order.id, (v_el ->> 'productId')::uuid, (v_el ->> 'cantidad')::numeric, v_ops, v_el ->> 'nota', false);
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
$$;

-- -----------------------------------------------------------------------------
-- 5. El estado del QR: también las cuentas a las que está unida la mesa
-- -----------------------------------------------------------------------------

-- Una mesa unida ve la cuenta a la que está unida (sus platos y su número). Las unidas se
-- buscan entre las cuentas de la sucursal de la mesa, para que la consulta siga usando
-- índices (por mesa, y por sucursal y estado).
create or replace function public.restaurante_qr_estado(p_codigo text, p_dispositivo text)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_place  public.restaurant_places%rowtype;
  v_hoy    date := (now() at time zone 'America/Santo_Domingo')::date;
  -- La medianoche de hoy en RD o hace 12 horas, lo que sea antes: lo que se pidió
  -- poco antes de la medianoche se sigue viendo. Es un rango sobre created_at, así
  -- que usa el índice (place_id, created_at).
  v_desde  timestamptz := least(v_hoy::timestamp at time zone 'America/Santo_Domingo',
                                now() - interval '12 hours');
  v_ids    uuid[];
  v_numero integer;
  v_sol    jsonb;
  v_ped    jsonb;
begin
  v_place := public._restaurante_qr_mesa(p_codigo);

  select coalesce(jsonb_agg(jsonb_build_object(
           'id', r.id, 'tipo', r.kind, 'estado', r.status, 'motivo', r.reject_reason, 'creada', r.created_at)
           order by r.created_at desc), '[]'::jsonb)
    into v_sol
    from (select * from public.restaurant_qr_requests
           where place_id = v_place.id and device = p_dispositivo
             and created_at >= v_desde
           order by created_at desc limit 20) r;

  -- Las cuentas activas de la mesa (como principal o como unida), la más reciente
  -- primero. Misma regla que pedidoActivo/usePedidos: la abierta y las cobradas de hoy o
  -- de ayer que tengan algún plato sin entregar ni anular.
  select array_agg(o.id order by o.created_at desc, o.business_date desc, o.number desc)
    into v_ids
    from public.restaurant_orders o
   where (o.place_id = v_place.id
          or (o.branch_id = v_place.branch_id and v_place.id = any(o.joined_place_ids)))
     and (o.status = 'open'
          or (o.status = 'paid'
              and o.business_date >= v_hoy - 1
              and exists (select 1 from public.restaurant_order_items i
                           where i.order_id = o.id and i.status not in ('delivered', 'void'))));

  if v_ids is not null then
    select number into v_numero from public.restaurant_orders where id = v_ids[1];
    select jsonb_build_object('numero', v_numero, 'platos', coalesce((
             select jsonb_agg(jsonb_build_object('nombre', i.name, 'cantidad', i.quantity, 'estado', i.status)
                    order by i.created_at, i.id)
               from public.restaurant_order_items i
              where i.order_id = any(v_ids) and i.status <> 'void'), '[]'::jsonb))
      into v_ped;
  end if;

  return jsonb_build_object('solicitudes', v_sol, 'pedido', v_ped);
end;
$$;
