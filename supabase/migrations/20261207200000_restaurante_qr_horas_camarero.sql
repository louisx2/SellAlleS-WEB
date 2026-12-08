-- =============================================================================
-- Restaurante, entrega 3: el corte de medianoche pasa a horas, y el camarero al aceptar.
-- (La 20261207120000_restaurante_qr y la 20261207180000_restaurante_qr_ajustes ya están
-- aplicadas: no se tocan.)
--
--   1. restaurante_qr_estado: el cliente ve sus solicitudes desde la medianoche de hoy
--      o desde hace 12 horas, lo que sea antes. Una solicitud de las 11:58 p. m. no se
--      le pierde a las 12:02. Sigue siendo un rango de created_at (usa el índice
--      (place_id, created_at)).
--   2. restaurante_qr_aceptar:
--      - ya no rechaza lo de un día de negocio anterior, sino lo que tiene más de 12 horas
--        («Esta solicitud tiene más de 12 horas. Recházala.»). Rechazar y atender siguen
--        sirviendo para cualquier solicitud, sea de cuando sea.
--      - recibe p_staff_id (opcional): el camarero de la cuenta nueva cuando aceptar
--        abre la cuenta de la mesa. Lo valida restaurante_abrir_pedido. Si la mesa ya
--        tiene cuenta abierta, se ignora: la cuenta sigue con su camarero.
--      La firma cambia, así que se borra la de un solo parámetro y se crea la nueva
--      (el front de antes la sigue llamando igual: p_staff_id tiene default null).
-- =============================================================================

set local lock_timeout = '5s';

-- -----------------------------------------------------------------------------
-- 1. Estado para el cliente: desde la medianoche o desde hace 12 horas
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
-- 2. Aceptar: el corte de 12 horas y el camarero de la cuenta nueva
-- -----------------------------------------------------------------------------

drop function public.restaurante_qr_aceptar(uuid);

create function public.restaurante_qr_aceptar(p_request_id uuid, p_staff_id uuid default null)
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

  -- La cuenta abierta de la mesa (sigue con su camarero: p_staff_id no se usa), o una
  -- nueva con el camarero elegido (restaurante_abrir_pedido lo valida).
  select * into v_order from public.restaurant_orders
   where place_id = v_req.place_id and status = 'open'
   order by created_at desc limit 1;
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
revoke all on function public.restaurante_qr_aceptar(uuid, uuid) from public, anon, authenticated;
grant execute on function public.restaurante_qr_aceptar(uuid, uuid) to authenticated, service_role;
