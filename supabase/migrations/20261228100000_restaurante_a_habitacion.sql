set local lock_timeout = '5s';

-- =============================================================================
-- Hotel (entrega 3, parte B): un pedido del Restaurante se carga a la habitación.
-- Diseño: docs/superpowers/specs/2026-12-15-hotel-design.md (§5.3 a §5.6)
-- Plan:   docs/superpowers/plans/2026-12-23-hotel-entrega-3.md (Task B1)
--
-- Lo que hace:
--   1. `restaurant_orders` guarda la estadía (`hotel_stay_id`) y admite el estado `room_charged`
--      («Cargado a la habitación») y el tipo `room` («Habitación», servicio al cuarto).
--   2. `hotel_stays.accepts_charges`: recepción puede decir «No acepta cargos».
--   3. `restaurant_room_sales`: cuánto de una factura de la habitación es de cada pedido. Aquí solo
--      nace la tabla; la escribe el cobro (Task B2).
--   4. Cargar, regresar al Restaurante, abrir para una habitación y las consultas que ven el
--      Restaurante (habitación y nombre) y la cocina (solo la habitación).
--   5. Un pedido cargado no se cobra solo, aparta existencias mientras el huésped está en casa y en el
--      QR se ve hasta que se entregue. Uno de servicio al cuarto no se pone en una mesa. Una estadía con
--      pedidos cargados no se anula.
--
-- Con Hotel o Restaurante apagado, todo queda como antes.
--
-- Candados, siempre en este orden: mesas de la sucursal, pedido, estadía.
--
-- Las funciones se rehacen desde su definición VIVA, con huella. Dueño, grants y search_path se
-- quedan (create or replace), menos en `restaurante_abrir_pedido`: recibe un dato más, así que se
-- borra y se crea. `create_sale_with_items` y `annul_sale` no se tocan.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 0. Huellas de las funciones que se rehacen
-- -----------------------------------------------------------------------------
do $$
declare
  r record;
  v_huella text;
begin
  for r in
    select * from (values
      ('public.restaurante_abrir_pedido(uuid, text, uuid, text, text, uuid)', 'c97e8af5f7f79854b702c054a63d7e53'),
      ('public.restaurante_anular_plato(uuid, text)', '118ff5151f1c09d504814225b22bff85'),
      ('public.restaurante_enviar_a_cocina(uuid, boolean)', '39555ac50e150f38231471b60d154b38'),
      ('public.restaurante_vincular_venta(uuid)', 'b49b09797a18e29864fb6b93896aa6b7'),
      ('public.restaurante_agregar_plato(uuid, uuid, numeric, uuid[], text, boolean, boolean)', '868b833cecc203ccd800d447a31778d6'),
      ('public.restaurante_reabrir_pedido(uuid)', '63199264b2c6a745affe09299b2b68e9'),
      ('public.restaurante_qr_estado(text, text)', '8f1fc2940b283e008483dc1986e50c40'),
      ('public._restaurante_qr_platos_hoy(uuid, uuid)', '17f541aaca88207ff39f452af97a6502'),
      ('public._receta_en_pedidos(uuid)', 'd43b67b0f50edfc16f8ffa253f7741f7'),
      ('public.hotel_anular_estadia(uuid, text)', 'ca4e4c592e50b8db1f86143d40f4f072'),
      ('public.restaurante_mover_pedido(uuid, uuid)', '15f351176c53d81f4ef5ebf7d3cdd57f')
    ) f(firma, huella)
  loop
    v_huella := md5(pg_get_functiondef(r.firma::regprocedure));
    if v_huella <> r.huella then
      raise exception '% cambió desde que se escribió esta migración (md5 %). Revísala antes de aplicar.', r.firma, v_huella;
    end if;
  end loop;
end;
$$;

-- -----------------------------------------------------------------------------
-- 1. Lo que cada factura de una habitación le toca a cada pedido
-- -----------------------------------------------------------------------------
-- Va primero: su llave a `sales` toma ese candado antes que los del Restaurante, en el mismo orden
-- que una venta en curso.
--
-- Con `id` propio, y (venta, pedido) en un ÍNDICE único: con una llave o una restricción única de
-- esas dos columnas, PostgREST la tomaría por tabla puente entre `sales` y `restaurant_orders`, y
-- los pedidos que traen sus ventas responderían 300.
create table public.restaurant_room_sales (
  id                uuid primary key default gen_random_uuid(),
  company_id        uuid not null references public.companies(id) on delete cascade,
  branch_id         uuid not null references public.branches(id) on delete cascade,
  sale_id           uuid not null references public.sales(id) on delete cascade,
  order_id          uuid not null references public.restaurant_orders(id) on delete cascade,
  subtotal          numeric(12,2) not null,
  itbis_amount      numeric(12,2) not null,
  propina_legal     numeric(12,2) not null,
  total             numeric(12,2) not null,
  returned_subtotal numeric(12,2) not null default 0,
  returned_itbis    numeric(12,2) not null default 0,
  returned_propina  numeric(12,2) not null default 0,
  returned_total    numeric(12,2) not null default 0,
  created_at        timestamptz not null default now()
);
create unique index restaurant_room_sales_sale_order_uq on public.restaurant_room_sales(sale_id, order_id);
create index restaurant_room_sales_order_idx on public.restaurant_room_sales(order_id);
create index restaurant_room_sales_company_idx on public.restaurant_room_sales(company_id);
create index restaurant_room_sales_branch_idx on public.restaurant_room_sales(branch_id);

comment on table public.restaurant_room_sales is
  'Lo que una factura de Hotel cobró de cada pedido del Restaurante, y lo devuelto. Lo escribe la base al cobrar y al devolver.';

alter table public.restaurant_room_sales enable row level security;

-- La ve la empresa, y ahí el administrador o quien es de la sucursal. Es la regla de `sales` sin su
-- excepción: una venta a crédito o financiada también la ve otra sucursal que los comparte.
create policy restaurant_room_sales_select on public.restaurant_room_sales
  for select using (
    (company_id = (select public.current_company_id())
     and ((select public.is_company_admin()) or branch_id in (select public.user_branch_ids())))
    or (select public.is_super_admin()));

revoke all on table public.restaurant_room_sales from public, anon, authenticated;
grant select on public.restaurant_room_sales to authenticated;
grant select, insert, update, delete on public.restaurant_room_sales to service_role;

create trigger trg_bloquear_empresa_suspendida before insert or update or delete on public.restaurant_room_sales
  for each row execute function public.bloquear_si_empresa_suspendida();

-- -----------------------------------------------------------------------------
-- 2. El pedido con habitación, y la habitación que no acepta cargos
-- -----------------------------------------------------------------------------
-- `room_charged_by` sin llave a propósito, como `tip_waived_by`: `opened_by` ya apunta a profiles, y
-- una segunda haría ambiguo el embed de PostgREST.
alter table public.restaurant_orders
  add column hotel_stay_id   uuid references public.hotel_stays(id),
  add column room_charged_at timestamptz,
  add column room_charged_by uuid;

alter table public.restaurant_orders
  drop constraint restaurant_orders_order_type_check,
  drop constraint restaurant_orders_status_check,
  add constraint restaurant_orders_order_type_check check (order_type in ('table', 'counter', 'takeout', 'delivery', 'room')),
  add constraint restaurant_orders_status_check check (status in ('open', 'room_charged', 'paid', 'cancelled')),
  add constraint restaurant_orders_habitacion_check
    check (hotel_stay_id is not null or (status <> 'room_charged' and order_type <> 'room')),
  -- En una mesa, quien pida por su QR o le una otra cuenta le pondría platos ajenos.
  add constraint restaurant_orders_habitacion_mesa_check check (order_type <> 'room' or place_id is null);

create index restaurant_orders_hotel_stay_idx on public.restaurant_orders(hotel_stay_id) where hotel_stay_id is not null;

comment on column public.restaurant_orders.hotel_stay_id is
  'La estadía a la que se cargó, o para la que se abrió (tipo room). Con ella se cobra.';
comment on column public.restaurant_orders.room_charged_at is 'Cuándo se cargó a la habitación.';
comment on column public.restaurant_orders.room_charged_by is 'Quién lo cargó (auth.uid(), sin llave a propósito).';

alter table public.restaurant_settings
  drop constraint restaurant_settings_order_types_check,
  drop constraint restaurant_settings_tip_order_types_check,
  add constraint restaurant_settings_order_types_check
    check (cardinality(order_types) > 0 and order_types <@ array['table', 'counter', 'takeout', 'delivery', 'room']),
  add constraint restaurant_settings_tip_order_types_check
    check (cardinality(tip_order_types) > 0 and tip_order_types <@ array['table', 'counter', 'takeout', 'delivery', 'room']);

alter table public.hotel_stays
  add column accepts_charges boolean not null default true;

comment on column public.hotel_stays.accepts_charges is
  'Si el Restaurante puede cargarle pedidos. Lo cambia recepción con hotel_acepta_cargos.';

-- -----------------------------------------------------------------------------
-- 3. Ayudantes
-- -----------------------------------------------------------------------------
-- El 10 % de un pedido, como lo dice una línea: no, aparte o incluida.
create function public._restaurante_propina(p_order_id uuid)
returns text
language sql
stable
security definer
set search_path = public
as $$
  select coalesce((
    select case when s.tip_included then 'incluida' else 'aparte' end
      from public.restaurant_orders o
      join public.restaurant_settings s on s.branch_id = o.branch_id
     where o.id = p_order_id
       and s.tip_enabled and o.order_type = any (s.tip_order_types) and not o.tip_waived), 'no')
$$;
revoke all on function public._restaurante_propina(uuid) from public, anon, authenticated, service_role;

-- ¿A algún plato vigente del pedido le falta algo por cobrar?
create function public._restaurante_le_falta(p_order_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
      from public.restaurant_order_items it
      join public._restaurante_pagado(p_order_id) p on p.item_id = it.id
     where it.order_id = p_order_id and it.status <> 'void' and p.pagado < it.quantity)
$$;
revoke all on function public._restaurante_le_falta(uuid) from public, anon, authenticated, service_role;

-- Cargar a una habitación pide los dos módulos.
create function public._restaurante_exigir_hotel(p_company_id uuid)
returns void
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  if not public.is_module_enabled(p_company_id, 'restaurant', false) then
    raise exception 'El módulo de Restaurante está apagado.';
  end if;
  if not public.is_module_enabled(p_company_id, 'hotel', false) then
    raise exception 'El módulo de Hotel está apagado.';
  end if;
end;
$$;
revoke all on function public._restaurante_exigir_hotel(uuid) from public, anon, authenticated, service_role;

-- Toma la estadía que va a recibir un pedido: de esta sucursal, en casa y que acepte cargos. Si
-- otro la tenía, se lee como la dejó. Se llama con el pedido ya tomado, nunca al revés.
create function public._restaurante_tomar_estadia(p_stay_id uuid, p_branch_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_stay public.hotel_stays%rowtype;
begin
  select * into v_stay from public.hotel_stays
   where id = p_stay_id and branch_id = p_branch_id
   for no key update;
  if not found then
    raise exception 'Esa habitación no es de esta sucursal.';
  end if;
  perform public._restaurante_exigir_hotel(v_stay.company_id);
  if v_stay.status = 'void' then
    raise exception 'Esta estadía está anulada.';
  end if;
  if v_stay.status <> 'in_house' then
    raise exception 'Este huésped ya salió.';
  end if;
  if not v_stay.accepts_charges then
    raise exception 'Esta habitación no acepta cargos.';
  end if;
end;
$$;
revoke all on function public._restaurante_tomar_estadia(uuid, uuid) from public, anon, authenticated, service_role;

-- -----------------------------------------------------------------------------
-- 4. Cargar y regresar
-- -----------------------------------------------------------------------------
-- «Cargar a habitación»: la cuenta del pedido pasa a la de la estadía. Lo pendiente va a cocina en
-- los dos modos de cobro (los retenidos esperan) y la mesa queda libre.
create function public.restaurante_cargar_a_habitacion(p_order_id uuid, p_stay_id uuid)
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

  -- El mismo candado que abrir y mover: la mesa se libera aquí.
  perform pg_advisory_xact_lock(hashtextextended('restaurant_orders:' || v_order.branch_id::text, 0));
  select * into v_order from public.restaurant_orders where id = p_order_id for update;
  if v_order.status = 'room_charged' then
    raise exception 'El pedido #% ya está cargado a una habitación.', v_order.number;
  end if;
  if v_order.status = 'paid' then
    raise exception 'El pedido #% ya fue cobrado.', v_order.number;
  end if;
  if v_order.status = 'cancelled' then
    raise exception 'El pedido #% está cancelado.', v_order.number;
  end if;

  perform public._restaurante_tomar_estadia(p_stay_id, v_order.branch_id);

  -- Lo que suma RD$0 tampoco se carga: la cuenta de la habitación no pide nada en cero, y el pedido
  -- se quedaría cargado. Redondeado por plato, como en _hotel_pendiente.
  if coalesce((
    select sum(round((it.quantity - p.pagado) * it.unit_price, 2))
      from public.restaurant_order_items it
      join public._restaurante_pagado(p_order_id) p on p.item_id = it.id
     where it.order_id = p_order_id and it.status <> 'void' and p.pagado < it.quantity
  ), 0) <= 0 then
    raise exception 'El pedido no tiene nada que cargar.';
  end if;

  perform public._restaurante_enviar(p_order_id, false);

  update public.restaurant_orders
     set status = 'room_charged', hotel_stay_id = p_stay_id,
         room_charged_at = now(), room_charged_by = auth.uid(), charging_part = null
   where id = p_order_id;

  -- La cuenta de la habitación cambió: el cobro que recepción tuviera abierto ya no vale. Se escribe
  -- aunque no haya ninguno, para que su pantalla se entere (tiempo real).
  update public.hotel_stays set charging = null where id = p_stay_id;
end;
$$;
revoke all on function public.restaurante_cargar_a_habitacion(uuid, uuid) from public, anon, authenticated;
grant execute on function public.restaurante_cargar_a_habitacion(uuid, uuid) to authenticated, service_role;

-- «Regresar al Restaurante»: abierto otra vez en su mesa, o sin mesa (y devuelve false) si ya tiene
-- otra cuenta, se apagó o se borró. No mira los módulos ni si el huésped sigue en casa: con Hotel
-- apagado es la única salida de un pedido cargado.
create function public.restaurante_regresar_pedido(p_order_id uuid)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_order public.restaurant_orders%rowtype;
  v_mesa  uuid;
begin
  select * into v_order from public.restaurant_orders where id = p_order_id;
  if not found or not public._restaurante_alcance(v_order.branch_id, v_order.company_id) then
    raise exception 'Pedido no encontrado.';
  end if;
  if not public.restaurante_tiene_permiso(v_order.branch_id, 'restaurant', 'edit') then
    raise exception 'Tu rol no permite cambiar pedidos.';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('restaurant_orders:' || v_order.branch_id::text, 0));
  select * into v_order from public.restaurant_orders where id = p_order_id for update;
  if v_order.status <> 'room_charged' then
    raise exception 'El pedido #% no está cargado a una habitación.', v_order.number;
  end if;

  select id into v_mesa from public.restaurant_places
   where id = v_order.place_id and is_active and public._restaurante_cuenta_de_mesa(id) is null;

  -- El de servicio al cuarto sigue siendo de su habitación.
  update public.restaurant_orders
     set status = 'open',
         place_id = v_mesa,
         hotel_stay_id = case when order_type = 'room' then hotel_stay_id end,
         room_charged_at = null, room_charged_by = null, charging_part = null, joined_place_ids = '{}'
   where id = p_order_id;

  -- Como al cargar: el cobro abierto en recepción ya no vale, y su pantalla se entera.
  update public.hotel_stays set charging = null where id = v_order.hotel_stay_id;
  -- Volvió sin la mesa que tenía. Si la borraron, ya no la dice: se sabe por el tipo.
  return v_mesa is not null or (v_order.place_id is null and v_order.order_type <> 'table');
end;
$$;
revoke all on function public.restaurante_regresar_pedido(uuid) from public, anon, authenticated;
grant execute on function public.restaurante_regresar_pedido(uuid) to authenticated, service_role;

-- -----------------------------------------------------------------------------
-- 5. Abrir para una habitación
-- -----------------------------------------------------------------------------
-- La firma de antes se borra: con las dos, la llamada de hoy (por nombre, sin la estadía) sería
-- ambigua.
drop function public.restaurante_abrir_pedido(uuid, text, uuid, text, text, uuid);

CREATE FUNCTION public.restaurante_abrir_pedido(p_branch_id uuid, p_order_type text, p_place_id uuid, p_customer_name text, p_customer_phone text, p_staff_id uuid, p_hotel_stay_id uuid DEFAULT NULL::uuid)
 RETURNS restaurant_orders
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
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
  if p_order_type = 'room' and p_hotel_stay_id is null then
    raise exception 'Elige la habitación.';
  end if;
  if p_order_type = 'room' and p_place_id is not null then
    raise exception 'Un pedido para una habitación no lleva mesa.';
  end if;
  if p_order_type <> 'room' and p_hotel_stay_id is not null then
    raise exception 'Solo un pedido de tipo «Habitación» lleva habitación.';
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

  if p_hotel_stay_id is not null then
    perform public._restaurante_tomar_estadia(p_hotel_stay_id, p_branch_id);
  end if;

  select coalesce(max(number), 0) + 1 into v_number
    from public.restaurant_orders
   where branch_id = p_branch_id and business_date = v_hoy;

  insert into public.restaurant_orders
    (company_id, branch_id, number, business_date, place_id, order_type,
     customer_name, customer_phone, staff_id, opened_by, hotel_stay_id)
  values
    (v_company, p_branch_id, v_number, v_hoy, p_place_id, p_order_type,
     nullif(btrim(p_customer_name), ''), nullif(btrim(p_customer_phone), ''), p_staff_id, auth.uid(), p_hotel_stay_id)
  returning * into v_order;

  return v_order;
end;
$function$;
revoke all on function public.restaurante_abrir_pedido(uuid, text, uuid, text, text, uuid, uuid) from public, anon, authenticated;
grant execute on function public.restaurante_abrir_pedido(uuid, text, uuid, text, text, uuid, uuid) to authenticated, service_role;

-- -----------------------------------------------------------------------------
-- 6. Lo que ve cada quien
-- -----------------------------------------------------------------------------
-- Las habitaciones a las que se puede cargar. El Restaurante ve el número y el nombre: ni documento,
-- ni teléfono, ni cuánto debe.
create function public.restaurante_habitaciones(p_branch_id uuid)
returns table(stay_id uuid, room_name text, guest_name text)
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_company uuid;
begin
  select company_id into v_company from public.branches where id = p_branch_id;
  if v_company is null or not public._restaurante_alcance(p_branch_id, v_company) then
    raise exception 'Sucursal no encontrada.';
  end if;
  if not (public.restaurante_tiene_permiso(p_branch_id, 'restaurant', 'edit')
          or public.restaurante_tiene_permiso(p_branch_id, 'restaurant', 'create')) then
    raise exception 'Tu rol no permite cargar pedidos a una habitación.';
  end if;
  perform public._restaurante_exigir_hotel(v_company);

  return query
    select s.id, r.name, s.guest_name
      from public.hotel_stays s
      join public.hotel_rooms r on r.id = s.room_id
     where s.branch_id = p_branch_id and s.status = 'in_house' and s.accepts_charges
     order by r.name;
end;
$$;
revoke all on function public.restaurante_habitaciones(uuid) from public, anon, authenticated;
grant execute on function public.restaurante_habitaciones(uuid) to authenticated, service_role;

-- La habitación de cada pedido que el usuario ve (la de ahora, si la cambiaron). Sin el nombre del
-- huésped: esto también lo lee la cocina. Vale con Hotel apagado: el pedido sigue diciendo de quién es.
create function public.restaurante_habitacion_de_pedidos(p_order_ids uuid[])
returns table(order_id uuid, room_name text)
language sql
stable
security definer
set search_path = public
as $$
  select o.id, r.name
    from public.restaurant_orders o
    join public.hotel_stays s on s.id = o.hotel_stay_id
    join public.hotel_rooms r on r.id = s.room_id
   where o.id = any (p_order_ids)
     and public.restaurante_ve_pedidos(o.branch_id, o.company_id)
$$;
revoke all on function public.restaurante_habitacion_de_pedidos(uuid[]) from public, anon, authenticated;
grant execute on function public.restaurante_habitacion_de_pedidos(uuid[]) to authenticated, service_role;

-- «No acepta cargos», de recepción. Lo ya cargado se queda en la cuenta.
create function public.hotel_acepta_cargos(p_stay_id uuid, p_acepta boolean)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  perform public._hotel_tomar(p_stay_id, 'hotel', true);
  if p_acepta is null then
    raise exception 'Di si la habitación acepta cargos.';
  end if;
  update public.hotel_stays set accepts_charges = p_acepta where id = p_stay_id;
end;
$$;
revoke all on function public.hotel_acepta_cargos(uuid, boolean) from public, anon, authenticated;
grant execute on function public.hotel_acepta_cargos(uuid, boolean) to authenticated, service_role;

-- -----------------------------------------------------------------------------
-- 7. Un pedido cargado en lo que ya existe
-- -----------------------------------------------------------------------------
-- Cocina: con «cobrar al pedir», cargarlo vale como cobrarlo para mandar lo retenido.
CREATE OR REPLACE FUNCTION public.restaurante_enviar_a_cocina(p_order_id uuid, p_incluir_retenidos boolean DEFAULT false)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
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
  if coalesce(v_mode, 'upfront') = 'upfront' and v_order.status not in ('paid', 'room_charged') then
    raise exception 'Cobra el pedido para enviarlo a cocina.';
  end if;

  return public._restaurante_enviar(p_order_id, coalesce(p_incluir_retenidos, false));
end;
$function$;

-- Anular un plato: también de un pedido cargado. Si era lo último, el pedido queda cancelado, o
-- cobrado si ya tenía partes cobradas.
CREATE OR REPLACE FUNCTION public.restaurante_anular_plato(p_item_id uuid, p_reason text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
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
  if exists (select 1 from public._restaurante_pagado(v_order.id) p where p.item_id = p_item_id and p.pagado > 0) then
    raise exception 'Ya se cobró una parte de este plato. Anula primero la factura de esa parte.';
  end if;

  if v_item.status = 'pending' then
    delete from public.restaurant_order_items where id = p_item_id;
  else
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
  end if;

  -- Era lo último que faltaba. Con partes cobradas, la cuenta queda pagada. Sin nada cobrado, una
  -- cargada a una habitación queda cancelada (a la abierta se le puede seguir pidiendo).
  if not public._restaurante_le_falta(v_order.id) then
    if exists (select 1 from public.sales s where s.restaurant_order_id = v_order.id and s.cancelled_at is null) then
      perform public._restaurante_cerrar_cuenta(v_order.id);
    elsif v_order.status = 'room_charged' then
      update public.restaurant_orders
         set status = 'cancelled', cancelled_at = now(), cancelled_by = auth.uid(), cancel_reason = nullif(btrim(p_reason), '')
       where id = v_order.id;
    end if;
  end if;

  -- La cuenta de la habitación cambió: el cobro abierto en recepción ya no vale, y su pantalla se
  -- entera (tiempo real).
  if v_order.status = 'room_charged' then
    update public.hotel_stays set charging = null where id = v_order.hotel_stay_id;
  end if;
end;
$function$;

-- Mover de mesa: uno de servicio al cuarto no lleva mesa. Uno cargado desde su mesa sí se mueve, como
-- uno cobrado: sus platos se siguen llevando.
CREATE OR REPLACE FUNCTION public.restaurante_mover_pedido(p_order_id uuid, p_place_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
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
  if v_order.order_type = 'room' and p_place_id is not null then
    raise exception 'Un pedido para una habitación no lleva mesa.';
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
$function$;

-- Volver a abrir uno cobrado: queda en el Restaurante. El de servicio al cuarto sigue siendo de su
-- habitación.
CREATE OR REPLACE FUNCTION public.restaurante_reabrir_pedido(p_order_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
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

  if v_order.status = 'room_charged' then
    raise exception 'El pedido #% ya está cargado a una habitación.', v_order.number;
  end if;
  if v_order.status <> 'paid' or not public._restaurante_le_falta(p_order_id) then
    raise exception 'Este pedido tiene una venta vigente.';
  end if;

  if v_order.place_id is not null
     and coalesce(public._restaurante_cuenta_de_mesa(v_order.place_id), p_order_id) <> p_order_id then
    select * into v_place from public.restaurant_places where id = v_order.place_id;
    raise exception 'La mesa % ya tiene una cuenta abierta.', v_place.name;
  end if;

  update public.restaurant_orders
     set status = 'open', paid_at = null, commission_rate = null, charging_part = null, joined_place_ids = '{}',
         hotel_stay_id = case when order_type = 'room' then hotel_stay_id end, room_charged_at = null, room_charged_by = null
   where id = p_order_id;
end;
$function$;

-- Cobrar en el Restaurante: uno cargado no. El 10 % sale de `_restaurante_propina`.
CREATE OR REPLACE FUNCTION public.restaurante_vincular_venta(p_sale_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_sale     public.sales%rowtype;
  v_order    public.restaurant_orders%rowtype;
  v_settings public.restaurant_settings%rowtype;
  v_propina  boolean;
  v_todo     boolean;
  v_de_hotel boolean;
begin
  select * into v_sale from public.sales where id = p_sale_id;
  if not found then
    return;
  end if;

  -- De una habitación: con estadía, o con líneas de un cargo (el depósito de una reserva).
  v_de_hotel := v_sale.hotel_stay_id is not null
    or exists (select 1 from public.sale_items where sale_id = p_sale_id and hotel_charge_id is not null);

  if v_sale.restaurant_order_id is null then
    if exists (select 1 from public.sale_items where sale_id = p_sale_id and restaurant_item_id is not null) then
      raise exception 'Una línea de Restaurante necesita su pedido.';
    end if;
    -- El 10 % de una venta de Hotel lo mira hotel_vincular_venta.
    if v_sale.propina_legal > 0 and not v_de_hotel then
      raise exception 'La propina legal solo va en pedidos del restaurante.';
    end if;
    return;
  end if;

  if v_de_hotel then
    raise exception 'Una venta no puede ser de un pedido y de una habitación.';
  end if;

  if v_sale.company_id <> public.current_company_id() and not public.is_super_admin() then
    raise exception 'Venta no encontrada.';
  end if;
  if v_sale.cancelled_at is not null then
    raise exception 'Esta venta ya fue anulada.';
  end if;

  select * into v_order from public.restaurant_orders
   where id = v_sale.restaurant_order_id and company_id = v_sale.company_id
   for update;
  if not found then
    raise exception 'El pedido no existe en esta empresa.';
  end if;
  if v_order.status = 'paid' then
    raise exception 'El pedido #% ya fue cobrado.', v_order.number;
  end if;
  if v_order.status = 'room_charged' then
    raise exception 'El pedido #% está cargado a una habitación: se cobra con la cuenta de la habitación.', v_order.number;
  end if;
  if v_order.status = 'cancelled' then
    raise exception 'El pedido #% está cancelado.', v_order.number;
  end if;
  if v_order.branch_id <> v_sale.branch_id then
    raise exception 'El pedido #% es de otra sucursal: cóbralo desde esa sucursal.', v_order.number;
  end if;

  -- Platos antes que tickets, en el mismo orden que la cocina y _restaurante_enviar.
  perform 1 from public.restaurant_order_items where order_id = v_order.id order by id for update;

  if not exists (select 1 from public.restaurant_order_items where order_id = v_order.id and status <> 'void') then
    raise exception 'El pedido #% no tiene nada que cobrar.', v_order.number;
  end if;

  select * into v_settings from public.restaurant_settings where branch_id = v_order.branch_id;

  -- Las líneas del pedido en la venta: cada línea con restaurant_item_id es un plato no
  -- anulado de este pedido, con su producto y una cantidad mayor que 0 que no pasa de
  -- lo que le faltaba sin esta venta (la venta ya está guardada y viva, así que
  -- _restaurante_pagado la cuenta: lo que faltaba = cantidad − (pagado − esta línea)).
  -- Cada plato va una sola vez, y la venta lleva al menos uno.
  if exists (
    select 1
      from public.sale_items x
      left join public.restaurant_order_items it
        on it.id = x.restaurant_item_id and it.order_id = v_order.id and it.status <> 'void'
      left join public._restaurante_pagado(v_order.id) p on p.item_id = it.id
     where x.sale_id = p_sale_id
       and x.restaurant_item_id is not null
       and (it.id is null or it.product_id is distinct from x.product_id
            or x.quantity <= 0 or x.quantity > it.quantity - (p.pagado - x.quantity))
  ) or exists (
    select 1
      from public.sale_items x
     where x.sale_id = p_sale_id and x.restaurant_item_id is not null
     group by x.restaurant_item_id
    having count(*) > 1
  ) or not exists (
    select 1 from public.sale_items x where x.sale_id = p_sale_id and x.restaurant_item_id is not null
  ) then
    raise exception 'Las líneas del pedido cambiaron. Vuelve a abrir el cobro desde Pedidos.';
  end if;

  -- Cubre todo: con esta venta, a ningún plato vigente le falta nada (cada plato al que
  -- le faltaba algo trae una línea con todo lo que le faltaba).
  v_todo := not public._restaurante_le_falta(v_order.id);

  -- Una venta que no cubre todo solo entra con «cobrar al final» y si es la parte que se
  -- preparó en «Dividir»: los mismos platos con las mismas cantidades. Así un carrito de
  -- «Cobrar» que se quedó viejo (entró un plato) se sigue rechazando como antes.
  if not v_todo and (
       coalesce(v_settings.charge_mode, 'upfront') <> 'at_end'
       or v_order.charging_part is null
       or exists (
         select x.restaurant_item_id, x.quantity
           from public.sale_items x
          where x.sale_id = p_sale_id and x.restaurant_item_id is not null
         except
         select (e ->> 'item_id')::uuid, (e ->> 'quantity')::numeric
           from jsonb_array_elements(v_order.charging_part) e)
       or exists (
         select (e ->> 'item_id')::uuid, (e ->> 'quantity')::numeric
           from jsonb_array_elements(v_order.charging_part) e
         except
         select x.restaurant_item_id, x.quantity
           from public.sale_items x
          where x.sale_id = p_sale_id and x.restaurant_item_id is not null)) then
    raise exception 'Las líneas del pedido cambiaron. Vuelve a abrir el cobro desde Pedidos.';
  end if;

  -- El 10 % de ley aplica con el ajuste encendido, el tipo de pedido entre los suyos
  -- y sin quitar en este pedido. Entonces es el 10 % del subtotal (sin ITBIS), con 2
  -- centavos de holgura: con el 10 % incluido en el precio el subtotal se deriva
  -- (total − ITBIS − propina) y el redondeo lo mueve. Si no aplica, va en cero. En
  -- los dos casos el total cuadra al centavo con subtotal + ITBIS + propina.
  v_propina := public._restaurante_propina(v_order.id) <> 'no';
  if (v_propina and abs(v_sale.propina_legal - round(v_sale.subtotal * 0.10, 2)) > 0.02)
     or (not v_propina and v_sale.propina_legal <> 0)
     or abs(v_sale.total - (v_sale.subtotal + v_sale.itbis_amount + v_sale.propina_legal)) > 0.01 then
    raise exception 'El 10 %% de ley del pedido #% no cuadra. Vuelve a abrir el cobro desde Pedidos.', v_order.number;
  end if;

  -- La parte en cobro ya se cobró (o la dejó vieja un cobro de todo lo que faltaba).
  update public.restaurant_orders set charging_part = null
   where id = v_order.id and charging_part is not null;

  -- Pagada completa: cobrada, con el % del camarero congelado (con la comisión del
  -- camarero encendida). Si todavía falta algo, la cuenta sigue abierta.
  if v_todo then
    perform public._restaurante_cerrar_cuenta(v_order.id);

    -- Cobrar al pedir: lo cobrado va a cocina en el mismo acto (los retenidos esperan).
    if coalesce(v_settings.charge_mode, 'upfront') = 'upfront' then
      perform public._restaurante_enviar(v_order.id, false);
    end if;
  end if;
end;
$function$;

-- Las existencias, aquí y en las dos que siguen: lo cargado y sin cobrar aparta como lo de un pedido
-- abierto, pero solo con el huésped en casa, igual que los productos de Hotel (hotel_agregar_producto).
-- Si salió sin pagar, el pedido se queda cargado: apartaría para siempre algo que ya se consumió.
CREATE OR REPLACE FUNCTION public.restaurante_agregar_plato(p_order_id uuid, p_product_id uuid, p_quantity numeric, p_option_ids uuid[], p_note text, p_hold boolean, p_vender_igual boolean DEFAULT false)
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
  -- existencia con lo ya pedido en cuentas abiertas o cargadas a una habitación ocupada (lo que
  -- le falta a cada plato: sus partes cobradas ya se descontaron) más lo que se pide
  -- ahora. (Sin dato, lleva inventario: como el trigger de la venta.)
  elsif coalesce(v_product.tracks_stock, true) and coalesce(v_product.stock, 0) < p_quantity + coalesce((
    select sum(i.quantity - p.pagado)
      from public.restaurant_order_items i
      join public.restaurant_orders o on o.id = i.order_id
      join lateral public._restaurante_pagado(o.id) p on p.item_id = i.id
     where i.product_id = p_product_id and i.status <> 'void'
       and o.company_id = v_order.company_id
       and (o.status = 'open' or (o.status = 'room_charged' and exists (
         select 1 from public.hotel_stays e where e.id = o.hotel_stay_id and e.status = 'in_house')))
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
            and o.company_id = p_company_id
            and (o.status = 'open' or (o.status = 'room_charged' and exists (
              select 1 from public.hotel_stays e where e.id = o.hotel_stay_id and e.status = 'in_house')))
       ), 0));
$function$;

CREATE OR REPLACE FUNCTION public._receta_en_pedidos(p_company_id uuid)
 RETURNS TABLE(ingredient_id uuid, cantidad numeric)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  with falta as (
    select i.id, i.product_id, i.options, i.quantity - p.pagado as falta
      from public.restaurant_orders o
      cross join lateral public._restaurante_pagado(o.id) p
      join public.restaurant_order_items i on i.id = p.item_id
     where o.company_id = p_company_id and i.status <> 'void'
       and (o.status = 'open' or (o.status = 'room_charged' and exists (
         select 1 from public.hotel_stays e where e.id = o.hotel_stay_id and e.status = 'in_house')))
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
$function$;

-- El QR de la mesa: uno cargado se ve como uno cobrado, hasta que se entregue todo.
CREATE OR REPLACE FUNCTION public.restaurante_qr_estado(p_codigo text, p_dispositivo text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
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
  -- primero. Misma regla que pedidoActivo/usePedidos: la abierta, y las cobradas o cargadas a
  -- una habitación, de hoy o de ayer, que tengan algún plato sin entregar ni anular.
  select array_agg(o.id order by o.created_at desc, o.business_date desc, o.number desc)
    into v_ids
    from public.restaurant_orders o
   where (o.place_id = v_place.id
          or (o.branch_id = v_place.branch_id and v_place.id = any(o.joined_place_ids)))
     and (o.status = 'open'
          or (o.status in ('paid', 'room_charged')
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
$function$;

-- Una estadía con pedidos cargados no se anula: se quedarían sin quién los pague.
CREATE OR REPLACE FUNCTION public.hotel_anular_estadia(p_stay_id uuid, p_reason text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_stay  public.hotel_stays%rowtype;
  v_antes numeric;
begin
  v_stay := public._hotel_tomar(p_stay_id, 'hotel-void', false);
  if nullif(btrim(p_reason), '') is null then
    raise exception 'Escribe el motivo.';
  end if;
  if exists (
    select 1
      from public.hotel_charges c
      join public.sale_items si on si.hotel_charge_id = c.id
      join public.sales s on s.id = si.sale_id
     where c.stay_id = p_stay_id and s.cancelled_at is null and si.quantity > si.returned_quantity
  ) then
    raise exception 'Esta estadía tiene ventas. Anúlalas o devuélvelas primero.';
  end if;
  if exists (select 1 from public.restaurant_orders o where o.hotel_stay_id = p_stay_id and o.status = 'room_charged') then
    raise exception 'Esta estadía tiene pedidos del Restaurante. Regrésalos primero.';
  end if;

  v_antes := public._hotel_valor(p_stay_id);
  update public.hotel_charges set status = 'void' where stay_id = p_stay_id and status = 'active';
  update public.hotel_stays set status = 'void', hold_at = null, hold_until = null where id = p_stay_id;
  if v_stay.status = 'in_house' then
    perform public._hotel_liberar_habitacion(v_stay.room_id);
  end if;
  perform public._hotel_registrar(p_stay_id, 'void_stay', v_antes, p_reason, '{}'::jsonb);
end;
$function$;
