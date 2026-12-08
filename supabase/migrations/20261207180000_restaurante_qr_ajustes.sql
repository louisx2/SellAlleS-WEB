-- =============================================================================
-- Restaurante, entrega 3: ajustes del QR por mesa tras la revisión final.
-- (La 20261207120000_restaurante_qr ya está aplicada: no se toca.)
--
--   1. restaurante_qr_estado: el cliente ve los platos de TODAS las cuentas activas
--      de su mesa (la abierta y las cobradas de hoy o de ayer con algo por entregar,
--      la misma regla que Pedidos). En «cobrar al pedir» la cuenta pasa a cobrada al
--      mandarse a cocina, y antes el cliente dejaba de ver sus platos justo ahí.
--      Las solicitudes del día se buscan por rango de created_at (usa el índice).
--   2. restaurante_qr_aceptar: una solicitud de un día de negocio anterior no se
--      acepta (sus platos irían a la cuenta de quien esté hoy en la mesa); y toma el
--      mismo candado que restaurante_abrir_pedido antes de buscar la cuenta abierta,
--      así dos pedidos aceptados a la vez en una mesa libre no chocan.
--   3. Índice parcial para contar las pendientes de una mesa (límite de 10).
--   4. El código del QR solo puede tener el formato del generador.
-- Misma firma y misma forma de respuesta: el front no cambia.
-- =============================================================================

set local lock_timeout = '5s';

-- -----------------------------------------------------------------------------
-- 1. Estado para el cliente
-- -----------------------------------------------------------------------------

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
  -- La medianoche de hoy en RD, para buscar por rango (el índice es (place_id, created_at)).
  v_desde  timestamptz := v_hoy::timestamp at time zone 'America/Santo_Domingo';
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

  -- Las cuentas activas de la mesa, la más reciente primero. Misma regla que
  -- pedidoActivo/usePedidos: la abierta y las cobradas de hoy o de ayer que tengan
  -- algún plato sin entregar ni anular.
  select array_agg(o.id order by o.created_at desc, o.business_date desc, o.number desc)
    into v_ids
    from public.restaurant_orders o
   where o.place_id = v_place.id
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
revoke all on function public.restaurante_qr_estado(text, text) from public, anon, authenticated;
grant execute on function public.restaurante_qr_estado(text, text) to anon, authenticated, service_role;

-- -----------------------------------------------------------------------------
-- 2. Aceptar: no lo de otro día, y con el candado de abrir_pedido
-- -----------------------------------------------------------------------------

create or replace function public.restaurante_qr_aceptar(p_request_id uuid)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_req   public.restaurant_qr_requests%rowtype;
  v_hoy   date := (now() at time zone 'America/Santo_Domingo')::date;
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
  -- De un día de negocio anterior: quien la mandó ya no está en la mesa.
  if (v_req.created_at at time zone 'America/Santo_Domingo')::date < v_hoy then
    raise exception 'Esta solicitud es de otro día. Recházala.';
  end if;
  if jsonb_array_length(v_req.lines) = 0 then
    raise exception 'Esa solicitud no tiene platos.';
  end if;

  -- El mismo candado que restaurante_abrir_pedido (por sucursal), antes de buscar la
  -- cuenta abierta: dos aceptaciones a la vez en una mesa libre van una detrás de otra
  -- y la segunda encuentra la cuenta que abrió la primera.
  perform pg_advisory_xact_lock(hashtextextended('restaurant_orders:' || v_req.branch_id::text, 0));

  -- La cuenta abierta de la mesa, o una nueva (un pedido abierto por mesa).
  select * into v_order from public.restaurant_orders
   where place_id = v_req.place_id and status = 'open'
   order by created_at desc limit 1;
  if not found then
    v_order := public.restaurante_abrir_pedido(
      v_req.branch_id, 'table', v_req.place_id, v_req.customer_name, null, null);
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
revoke all on function public.restaurante_qr_aceptar(uuid) from public, anon, authenticated;
grant execute on function public.restaurante_qr_aceptar(uuid) to authenticated, service_role;

-- -----------------------------------------------------------------------------
-- 3. Las pendientes de una mesa (el límite de 10 de restaurante_qr_enviar)
-- -----------------------------------------------------------------------------

create index restaurant_qr_requests_pending_idx
  on public.restaurant_qr_requests (place_id) where status = 'pending';

-- Las cuentas cobradas de una mesa por fecha (restaurante_qr_estado las busca cada
-- 15 s por teléfono); la abierta ya tiene restaurant_orders_open_place_uq.
create index restaurant_orders_paid_place_idx
  on public.restaurant_orders (place_id, business_date) where status = 'paid';

-- -----------------------------------------------------------------------------
-- 4. Formato del código: lo único que protege la mesa es que no se adivine.
--    (En producción, las 5 mesas que había al escribir esto lo cumplían.)
-- -----------------------------------------------------------------------------

alter table public.restaurant_places
  add constraint restaurant_places_qr_code_formato
  check (qr_code ~ '^[23456789abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ]{12}$');
