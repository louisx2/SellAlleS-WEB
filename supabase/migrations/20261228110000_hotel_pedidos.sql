set local lock_timeout = '5s';

-- =============================================================================
-- Hotel (entrega 3, parte B): la cuenta de la habitación lleva los pedidos del Restaurante y se cobra
-- en una sola factura.
-- Diseño: docs/superpowers/specs/2026-12-15-hotel-design.md (§5.7)
-- Plan:   docs/superpowers/plans/2026-12-23-hotel-entrega-3.md (Task B2)
--
-- Lo que hace:
--   1. Los platos de un pedido cargado salen en la cuenta de la estadía, leídos en vivo: en lo que falta
--      por cobrar, el mapa, la salida, cerrar sin pagar y el tope de una factura.
--   2. Se cobran con la habitación en una venta normal, cada uno con el 10 % de su pedido. El pedido
--      queda cobrado, y `restaurant_room_sales` guarda lo que la factura cobró de él.
--   3. Con el cobro abierto, si algo cambia en la cuenta, la venta no entra.
--   4. Lo que se dio por perdido baja si el Restaurante regresa el pedido o le anula un plato. Un pedido
--      con una parte pagada con la habitación no se une a otra mesa ni se cancela.
--   5. Devolver un plato de esa factura lo anula en su pedido y apunta lo devuelto. Anular la factura
--      regresa sus pedidos a la cuenta de la habitación. El reporte de Cocina los cuenta.
--
-- Una venta sin habitación da las mismas líneas, los mismos totales y los mismos mensajes que antes.
--
-- Candados, siempre en este orden: mesas de la sucursal, cliente, pedidos por id, sus platos por id, recetas,
-- estadía.
--
-- Las funciones se rehacen desde su definición VIVA (o la de 20261228100000), con huella. Dueño,
-- grants y search_path se quedan (create or replace), menos en `_hotel_lineas`: devuelve dos columnas
-- más, así que se borra y se crea. `create_sale_with_items` y `annul_sale` no se tocan.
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
      ('public._restaurante_pagado(uuid)', '1f9cb431981eee76e35fc640c63d2dc2'),
      ('public._hotel_lineas(uuid)', '6c321d7cc2cf76fda3671c3d7bb8c628'),
      ('public._hotel_pendiente(uuid, uuid[])', '8efd5898c08d3092a4c191a9c3402fe2'),
      ('public._hotel_exigir_propina(uuid, jsonb)', 'd92486c2e01518592e37f56fed473928'),
      ('public._hotel_registrar(uuid, text, numeric, text, jsonb)', '2c5bd0a92f869e37fbe1dbc8273ee56b'),
      ('public.hotel_agregar_producto(uuid, uuid, numeric)', '822594b7ea89fbe18fe9714f9fa0ad20'),
      ('public.hotel_saldos(uuid)', '3209493141abc669c6f801bcd463d9df'),
      ('public.hotel_cuenta(uuid)', '8a722626b8fcda9ba43d92fe89a2800d'),
      ('public.hotel_cerrar_sin_pagar(uuid, text)', '736a8b5d55aa9932a210a335074ba9e8'),
      ('public._hotel_revisar_venta(uuid, jsonb, text)', 'a2cbf995d6347cd6c4265114516a1244'),
      ('public.hotel_vincular_venta(uuid)', '6fa9a24334b5287e2ed3a4ae34b9819d'),
      ('public.decrement_product_stock_for_sale_item()', 'f54ce4ed07a5c2b2675d36b18560304e'),
      ('public.devolver_articulos(uuid, jsonb, text, text)', '7ec8c79b939c25df3a381fd248cb54da'),
      ('public.restaurante_reporte_cocina(uuid, timestamp with time zone, timestamp with time zone)', '5d3565f33ab4777901c1c8758bbf4c55'),
      ('public.restaurante_unir_mesa(uuid, uuid)', 'c4b0ddfca0be08326c0cdbf8abfbd772'),
      ('public.restaurante_cancelar_pedido(uuid, text)', '3ff95015888fcbd1fe62dcede32558af'),
      -- Como las deja 20261228100000.
      ('public.restaurante_vincular_venta(uuid)', 'b302ce1a902963287db657c20d3d547d'),
      ('public.restaurante_cargar_a_habitacion(uuid, uuid)', 'b2ca13cd099c28119ac52bf9acbe80d0'),
      ('public.restaurante_regresar_pedido(uuid)', 'b2df5227fe97b3870034cad34c8fc61d'),
      ('public.restaurante_anular_plato(uuid, text)', '6462e41e8485cb2d5332eb1cd7599d21'),
      ('public.hotel_anular_estadia(uuid, text)', 'e4543f5aaf7f05489a1f31eb35774123')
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
-- 1. Lo que falta por cobrar, con los platos
-- -----------------------------------------------------------------------------
-- Lo pagado de cada plato, en ventas vivas: las de su pedido, como siempre, y las de una habitación.
CREATE OR REPLACE FUNCTION public._restaurante_pagado(p_order_id uuid)
 RETURNS TABLE(item_id uuid, pagado numeric)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select it.id, coalesce(sum(x.quantity - x.returned_quantity), 0)
    from public.restaurant_order_items it
    left join (public.sale_items x
               join public.sales s on s.id = x.sale_id and s.cancelled_at is null)
      on x.restaurant_item_id = it.id and (s.restaurant_order_id = it.order_id or s.hotel_stay_id is not null)
   where it.order_id = p_order_id
   group by it.id
$function$;

-- ¿Se cobró algo de este pedido, en ventas vivas? En las suyas o en la factura de una habitación. Lo que se
-- devolvió no cambia la respuesta: la venta sigue viva.
create function public._restaurante_tiene_ventas(p_order_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (select 1 from public.sales s where s.restaurant_order_id = p_order_id and s.cancelled_at is null)
      or exists (select 1
                   from public.restaurant_room_sales r
                   join public.sales s on s.id = r.sale_id
                  where r.order_id = p_order_id and s.cancelled_at is null)
$$;
revoke all on function public._restaurante_tiene_ventas(uuid) from public, anon, authenticated, service_role;

-- Primero los cargos y después los platos de los pedidos cargados, en el orden en que se pidieron.
drop function public._hotel_lineas(uuid);

CREATE FUNCTION public._hotel_lineas(p_stay_id uuid)
 RETURNS TABLE(charge_id uuid, kind text, product_id uuid, name text, quantity numeric, unit_price numeric, item_id uuid, order_id uuid)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select x.charge_id, x.kind, x.product_id, x.name, x.quantity, x.unit_price, x.item_id, x.order_id
    from (
      select c.charge_id, c.kind, c.product_id,
             case when c.kind = 'product' or (e.entera and c.due >= round(c.quantity * c.unit_price, 2)) then c.name
                  else c.name || ', resto' end as name,
             case when c.kind = 'product' then c.quantity - c.sold
                  when e.entera then round(c.due / c.unit_price, 2) else 1 end as quantity,
             case when e.entera then c.unit_price else c.due end as unit_price,
             null::uuid as item_id, null::uuid as order_id,
             c.orden, null::date as fecha, null::integer as numero, null::timestamptz as pedido_at
        from public._hotel_cargos(p_stay_id) c
        cross join lateral (select c.kind = 'product' or c.due % nullif(c.unit_price, 0) = 0 as entera) e
       where case when c.kind = 'product' then c.status = 'active' and c.quantity > c.sold else c.due > 0 end
      union all
      select null, 'dish', it.product_id, it.name, it.quantity - p.pagado, it.unit_price, it.id, o.id,
             null, o.business_date, o.number, it.created_at
        from public.restaurant_orders o
        join public.restaurant_order_items it on it.order_id = o.id
        join lateral public._restaurante_pagado(o.id) p on p.item_id = it.id
       where o.hotel_stay_id = p_stay_id and o.status = 'room_charged'
         and it.status <> 'void' and p.pagado < it.quantity
    ) x
   order by x.orden nulls last, x.fecha, x.numero, x.pedido_at, x.item_id
$function$;
revoke all on function public._hotel_lineas(uuid) from public, anon, authenticated, service_role;

-- El 10 % de una línea de la cuenta: el de su pedido, el de la habitación, y los productos no lo llevan.
create function public._hotel_linea_propina(p_kind text, p_order_id uuid, p_branch_id uuid)
returns text
language sql
stable
security definer
set search_path = public
as $$
  select case p_kind when 'product' then 'no'
                     when 'dish' then public._restaurante_propina(p_order_id)
                     else public._hotel_propina(p_branch_id) end
$$;
revoke all on function public._hotel_linea_propina(text, uuid, uuid) from public, anon, authenticated, service_role;

-- En p_charge_ids caben cargos y pedidos; un pedido entra completo.
CREATE OR REPLACE FUNCTION public._hotel_pendiente(p_stay_id uuid, p_charge_ids uuid[])
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select case when sum(round(l.quantity * l.unit_price, 2)) > 0 then jsonb_agg(jsonb_build_object(
           'chargeId', l.charge_id, 'itemId', l.item_id, 'orderId', l.order_id, 'kind', l.kind, 'productId', l.product_id, 'name', l.name,
           'quantity', l.quantity, 'unitPrice', l.unit_price, 'itbis', p.itbis,
           'propina', public._hotel_linea_propina(l.kind, l.order_id, (
             select s.branch_id from public.hotel_stays s where s.id = p_stay_id))) order by l.n)
         else '[]'::jsonb end
    from public._hotel_lineas(p_stay_id) with ordinality l(charge_id, kind, product_id, name, quantity, unit_price, item_id, order_id, n)
    join public.products p on p.id = l.product_id
   where p_charge_ids is null or l.charge_id = any (p_charge_ids) or l.order_id = any (p_charge_ids)
$function$;

-- «Ya va en el precio» con precios sin ITBIS: dice en qué configuración se corrige.
CREATE OR REPLACE FUNCTION public._hotel_exigir_propina(p_branch_id uuid, p_lineas jsonb)
 RETURNS void
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
begin
  if exists (select 1 from jsonb_array_elements(p_lineas) l where l->>'propina' = 'incluida')
     and not exists (select 1 from public.branches where id = p_branch_id and itbis_included) then
    raise exception 'El 10 %% va incluido en el precio, pero los precios de esta sucursal no traen el ITBIS. Corrígelo en %.',
      case when exists (select 1 from jsonb_array_elements(p_lineas) l where l->>'propina' = 'incluida' and l->>'kind' <> 'dish')
           then 'Configuración de Hotel' else 'Configuración del restaurante' end;
  end if;
end;
$function$;

-- -----------------------------------------------------------------------------
-- 2. Los pedidos en el tope, el mapa, la cuenta y el cierre
-- -----------------------------------------------------------------------------
-- Lo que suman los platos por cobrar de la estadía. `_hotel_valor` solo suma los cargos.
create function public._hotel_consumos(p_stay_id uuid)
returns numeric
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(sum(round(l.quantity * l.unit_price, 2)), 0) from public._hotel_lineas(p_stay_id) l where l.kind = 'dish'
$$;
revoke all on function public._hotel_consumos(uuid) from public, anon, authenticated, service_role;

-- En una estadía cerrada sin pagar, lo perdido no puede ser más que lo que todavía falta: si falta
-- menos, baja, y si no falta nada, deja de estarlo. Nunca sube. Se llama con la estadía ya tomada.
create function public._hotel_bajar_perdido(p_stay_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_falta numeric := public._hotel_por_cobrar(p_stay_id);
begin
  update public.hotel_stays set unpaid_amount = v_falta
   where id = p_stay_id and unpaid_amount > coalesce(v_falta, 0);
end;
$$;
revoke all on function public._hotel_bajar_perdido(uuid) from public, anon, authenticated, service_role;

-- El tope de una factura cuenta también los platos.
CREATE OR REPLACE FUNCTION public._hotel_registrar(p_stay_id uuid, p_action text, p_antes numeric, p_reason text, p_details jsonb)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_stay    public.hotel_stays%rowtype;
  v_despues numeric := public._hotel_valor(p_stay_id);
  v_reason  text := nullif(btrim(p_reason), '');
begin
  select * into v_stay from public.hotel_stays where id = p_stay_id;
  if v_despues < p_antes then
    if not public.hotel_tiene_permiso(v_stay.branch_id, 'hotel-void', 'edit') then
      raise exception 'Bajar la cuenta pide el permiso de anular y perdonar.';
    end if;
    if v_reason is null then
      raise exception 'Escribe el motivo.';
    end if;
  elsif v_despues > p_antes then
    perform public._hotel_exigir_total(v_despues + public._hotel_consumos(p_stay_id));
  end if;

  insert into public.hotel_log
    (company_id, branch_id, stay_id, action, is_reduction, amount_before, amount_after, reason, details, user_id)
  values
    (v_stay.company_id, v_stay.branch_id, p_stay_id, p_action, v_despues < p_antes, p_antes, v_despues,
     v_reason, coalesce(p_details, '{}'::jsonb), auth.uid());
  update public.hotel_stays set charging = null where id = p_stay_id;
end;
$function$;

CREATE OR REPLACE FUNCTION public.hotel_agregar_producto(p_stay_id uuid, p_product_id uuid, p_quantity numeric)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_stay    public.hotel_stays%rowtype;
  v_product public.products%rowtype;
  v_quedan  numeric;
begin
  v_stay := public._hotel_tomar(p_stay_id, 'hotel', true);
  if p_quantity is null or p_quantity <= 0 or p_quantity = 'NaN' then
    raise exception 'La cantidad debe ser mayor que cero.';
  end if;
  if p_quantity > 9999 then
    raise exception 'La cantidad máxima es 9,999.';
  end if;
  if p_quantity <> round(p_quantity, 2) then
    raise exception 'La DGII acepta 2 decimales en la cantidad.';
  end if;

  -- Un producto a la vez, para que dos cuentas no se lleven el último. No se bloquea la fila
  -- del producto: una venta la bloquea antes que la estadía y se trabarían.
  perform pg_advisory_xact_lock(hashtextextended('hotel_producto:' || p_product_id::text, 0));
  select * into v_product from public.products
   where id = p_product_id and company_id = v_stay.company_id and branch_id = v_stay.branch_id;
  if not found then
    raise exception 'Producto no encontrado.';
  end if;
  if not v_product.is_active or v_product.archived_at is not null then
    raise exception '«%» está archivado.', v_product.name;
  end if;
  if exists (select 1 from public.hotel_rates where product_id = p_product_id) then
    raise exception '«%» es una tarifa: la habitación se cobra con sus noches u horas.', v_product.name;
  end if;
  if v_product.is_vehicle then
    raise exception '«%» es un vehículo: se vende desde el POS.', v_product.name;
  end if;
  if not v_product.sold_loose then
    raise exception '«%» no se vende suelto.', v_product.name;
  end if;

  if v_product.tracks_stock
     and not exists (select 1 from public.recipe_items where ingredient_id = p_product_id) then
    select v_product.stock - coalesce(sum(greatest(c.quantity - coalesce((
             select sum(si.quantity)
               from public.sale_items si
               join public.sales s on s.id = si.sale_id
              where si.hotel_charge_id = c.id and s.cancelled_at is null), 0), 0)), 0)
      into v_quedan
      from public.hotel_charges c
      join public.hotel_stays e on e.id = c.stay_id
     where c.product_id = p_product_id and c.kind = 'product' and c.status = 'active' and e.status = 'in_house';
    if v_quedan < p_quantity then
      if v_quedan <= 0 then
        raise exception 'Ya no queda «%».', v_product.name;
      end if;
      raise exception 'Solo % % de «%».',
        case when v_quedan = 1 then 'queda' else 'quedan' end, trim_scale(v_quedan), v_product.name;
    end if;
  end if;

  insert into public.hotel_charges
    (company_id, branch_id, stay_id, kind, product_id, name, quantity, unit_price, created_by)
  values
    (v_stay.company_id, v_stay.branch_id, p_stay_id, 'product', p_product_id, v_product.name, p_quantity,
     v_product.price, auth.uid());
  perform public._hotel_exigir_total(public._hotel_valor(p_stay_id) + public._hotel_consumos(p_stay_id));
  update public.hotel_stays set charging = null where id = p_stay_id;
end;
$function$;

-- Una estadía ya cerrada también puede salir por cobrar por un pedido: se le anuló en Movimientos la
-- parte que se había cobrado en el Restaurante, y falta más de lo que se dio por perdido.
CREATE OR REPLACE FUNCTION public.hotel_saldos(p_branch_id uuid)
 RETURNS TABLE(stay_id uuid, room_name text, number integer, guest_name text, status text, pending numeric, overpaid numeric, extra_running boolean)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_company uuid;
begin
  select b.company_id into v_company from public.branches b where b.id = p_branch_id;
  if v_company is null or not public.hotel_ve_estadias(p_branch_id, v_company) then
    raise exception 'Sucursal no encontrada.';
  end if;

  return query
  with estadias as (
    select s.* from public.hotel_stays s
     where s.branch_id = p_branch_id and s.status = 'in_house'
    union all
    select s.* from public.hotel_stays s
     where s.branch_id = p_branch_id and s.status = 'checked_out'
       and (exists (select 1 from public.sales v where v.hotel_stay_id = s.id and v.cancelled_at is not null)
            -- La venta del depósito no dice de qué estadía es: se llega por su cargo.
            or exists (select 1
                         from public.hotel_charges c
                         join public.sale_items i on i.hotel_charge_id = c.id
                         join public.sales v on v.id = i.sale_id
                        where c.stay_id = s.id and c.kind = 'deposit' and v.cancelled_at is not null)
            or exists (select 1 from public.restaurant_orders o where o.hotel_stay_id = s.id and o.status = 'room_charged'))
  )
  select e.id, r.name, e.number, e.guest_name, e.status, coalesce(p.monto, 0), p.de_mas, x.sube > p.de_mas
    from estadias e
    join public.hotel_rooms r on r.id = e.room_id
    cross join lateral (select public._hotel_por_cobrar(e.id) as monto, public._hotel_de_mas(e.id) as de_mas) p
    cross join lateral public._hotel_por_contar(e.id) f
    -- Las noches que sumaría el reloj, cada una a su precio.
    cross join lateral (select coalesce(sum(v.precio), 0) as noches
                          from unnest(public._hotel_precios_por_venir(e.id, f.nights)) v(precio)) t
    cross join lateral (
      select t.noches + f.hours * coalesce(e.extra_hour_price, 0)
             - coalesce(sum(round(c.quantity * c.unit_price, 2) - c.returned_value), 0) as sube
        from public.hotel_charges c
       where f.nights > 0 and c.stay_id = e.id and c.kind = 'extra' and c.status = 'active'
         and c.for_out_at = e.expected_out_at) x
   where e.status = 'in_house' or p.monto > coalesce(e.unpaid_amount, 0)
   order by e.number;
end;
$function$;

-- La cuenta trae los pedidos: los cargados y los que se pagaron con la habitación (`orders`), y los de
-- servicio al cuarto que siguen abiertos (`openOrders`), que todavía no suman.
CREATE OR REPLACE FUNCTION public.hotel_cuenta(p_stay_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_stay public.hotel_stays%rowtype;
begin
  select * into v_stay from public.hotel_stays where id = p_stay_id;
  if not found or not public.hotel_ve_estadias(v_stay.branch_id, v_stay.company_id) then
    raise exception 'Estadía no encontrada.';
  end if;
  if not public.empresa_suspendida(v_stay.company_id) then
    perform public._hotel_correr(p_stay_id);
    select * into v_stay from public.hotel_stays where id = p_stay_id;
  end if;

  return jsonb_build_object(
    'charges', (
      select coalesce(jsonb_agg(jsonb_build_object(
               'id', c.charge_id, 'kind', c.kind, 'name', c.name, 'quantity', c.quantity, 'unitPrice', c.unit_price,
               'value', c.value, 'billed', c.billed, 'status', c.status) order by c.orden), '[]'::jsonb)
        from public._hotel_cargos(p_stay_id) c),
    'pending', public._hotel_pendiente(p_stay_id, null),
    'pendingTotal', coalesce(public._hotel_por_cobrar(p_stay_id), 0),
    'overpaid', public._hotel_de_mas(p_stay_id),
    'overdueMinutes', case when v_stay.status = 'in_house'
                           then greatest(floor(extract(epoch from now() - v_stay.expected_out_at) / 60), 0) else 0 end,
    'orders', (
      select coalesce(jsonb_agg(jsonb_build_object(
               'id', o.id, 'number', o.number, 'at', o.room_charged_at, 'status', o.status, 'items', (
                 select coalesce(jsonb_agg(jsonb_build_object(
                          'name', it.name, 'quantity', it.quantity, 'unitPrice', it.unit_price,
                          'paid', p.pagado, 'void', it.status = 'void') order by it.created_at, it.id), '[]'::jsonb)
                   from public.restaurant_order_items it
                   join public._restaurante_pagado(o.id) p on p.item_id = it.id
                  where it.order_id = o.id)) order by o.business_date, o.number), '[]'::jsonb)
        from public.restaurant_orders o
       where o.hotel_stay_id = p_stay_id
         and (o.status = 'room_charged'
              -- Abierto otra vez, va en los de abajo.
              or (o.status <> 'open'
                  and exists (select 1
                                from public.restaurant_room_sales r
                                join public.sales s on s.id = r.sale_id
                               where r.order_id = o.id and s.hotel_stay_id = p_stay_id and s.cancelled_at is null)))),
    'openOrders', (
      select coalesce(jsonb_agg(jsonb_build_object('id', o.id, 'number', o.number) order by o.business_date, o.number), '[]'::jsonb)
        from public.restaurant_orders o
       where o.hotel_stay_id = p_stay_id and o.status = 'open'));
end;
$function$;

-- Cerrar sin pagar: la bitácora cuenta también los platos que se pierden.
CREATE OR REPLACE FUNCTION public.hotel_cerrar_sin_pagar(p_stay_id uuid, p_reason text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_stay   public.hotel_stays%rowtype;
  v_reason text := nullif(btrim(p_reason), '');
  v_valor  numeric;
  v_falta  numeric;
begin
  v_stay := public._hotel_tomar(p_stay_id, 'hotel-void', false);
  if v_reason is null then
    raise exception 'Escribe el motivo.';
  end if;
  v_valor := public._hotel_valor(p_stay_id) + public._hotel_consumos(p_stay_id);
  v_falta := public._hotel_por_cobrar(p_stay_id);
  if v_stay.status = 'in_house' then
    if v_falta is null then
      raise exception 'No hay nada por cobrar: usa «Dar salida».';
    end if;
    perform public._hotel_cerrar(p_stay_id, public._hotel_correr(p_stay_id));
  elsif v_falta is null or v_falta <= v_stay.unpaid_amount then
    raise exception 'Este huésped ya salió y no queda nada más por cobrar.';
  end if;

  update public.hotel_stays set unpaid_amount = v_falta, closed_reason = v_reason, charging = null where id = p_stay_id;
  insert into public.hotel_log
    (company_id, branch_id, stay_id, action, is_reduction, amount_before, amount_after, reason, user_id)
  values
    (v_stay.company_id, v_stay.branch_id, p_stay_id, 'closed_unpaid', true, v_valor - coalesce(v_stay.unpaid_amount, 0),
     v_valor - v_falta, v_reason, auth.uid());
end;
$function$;

-- Anular la estadía: una venta de la habitación con solo platos también la frena.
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
  ) or exists (
    select 1
      from public.sales s
      join public.sale_items si on si.sale_id = s.id
     where s.hotel_stay_id = p_stay_id and si.restaurant_item_id is not null
       and s.cancelled_at is null and si.quantity > si.returned_quantity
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

-- -----------------------------------------------------------------------------
-- 3. Lo que el Restaurante cambia en la cuenta
-- -----------------------------------------------------------------------------
-- Cargar: con el pedido, la cuenta tiene que caber en una factura.
create or replace function public.restaurante_cargar_a_habitacion(p_order_id uuid, p_stay_id uuid)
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
  perform public._hotel_exigir_total(public._hotel_valor(p_stay_id) + public._hotel_consumos(p_stay_id));

  -- La cuenta de la habitación cambió: el cobro que recepción tuviera abierto ya no vale. Se escribe
  -- aunque no haya ninguno, para que su pantalla se entere (tiempo real).
  update public.hotel_stays set charging = null where id = p_stay_id;
end;
$$;

-- Regresar y anular un plato: si la estadía ya se cerró sin pagar, lo perdido baja.
create or replace function public.restaurante_regresar_pedido(p_order_id uuid)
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
  perform public._hotel_bajar_perdido(v_order.hotel_stay_id);
  -- Volvió sin la mesa que tenía. Si la borraron, ya no la dice: se sabe por el tipo.
  return v_mesa is not null or (v_order.place_id is null and v_order.order_type <> 'table');
end;
$$;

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
    if public._restaurante_tiene_ventas(v_order.id) then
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
    perform public._hotel_bajar_perdido(v_order.hotel_stay_id);
  end if;
end;
$function$;

-- Unir mesas y cancelar: una parte pagada con la habitación también es una parte cobrada. Un pedido así
-- puede estar abierto: se anuló la parte que se cobró en el Restaurante y se volvió a abrir.
CREATE OR REPLACE FUNCTION public.restaurante_unir_mesa(p_order_id uuid, p_place_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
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

  if public._restaurante_tiene_ventas(p_order_id) or public._restaurante_tiene_ventas(v_otra_id) then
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
$function$;

CREATE OR REPLACE FUNCTION public.restaurante_cancelar_pedido(p_order_id uuid, p_reason text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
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
  if public._restaurante_tiene_ventas(p_order_id) then
    raise exception 'Este pedido tiene partes cobradas. Anula sus facturas primero.';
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
$function$;

-- -----------------------------------------------------------------------------
-- 4. El cobro
-- -----------------------------------------------------------------------------
-- La venta toma sus pedidos antes que nada: los cargados a la habitación que cobra, o el que cobra el
-- Restaurante. Así nadie les cambia un plato a mitad del cobro, y dos cajas (una la habitación y otra el
-- pedido) hacen fila en vez de trabarse entre ellas. Después sus platos, por id como `restaurante_entregar`,
-- que no toma el pedido: si no, cada línea de la venta tomaría el suyo en el orden de la cuenta. El cliente va
-- antes, como en una venta a crédito y al devolver: la venta lo pediría igual un momento después, ya con los
-- pedidos tomados.
create function public.hotel_tomar_pedidos()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_pedidos uuid[];
begin
  perform 1 from public.customers where id = new.customer_id for key share;
  select array_agg(x.id) into v_pedidos
    from (select o.id
            from public.restaurant_orders o
           where o.company_id = new.company_id
             and (o.id = new.restaurant_order_id or (o.hotel_stay_id = new.hotel_stay_id and o.status = 'room_charged'))
           order by o.id
             for update) x;
  perform 1 from public.restaurant_order_items where order_id = any (v_pedidos) order by id for update;
  return new;
end;
$$;
revoke all on function public.hotel_tomar_pedidos() from public, anon, authenticated, service_role;

create trigger trg_hotel_tomar_pedidos before insert on public.sales
  for each row when (new.hotel_stay_id is not null or new.restaurant_order_id is not null)
  execute function public.hotel_tomar_pedidos();

-- Los platos de una venta de la habitación los mira hotel_vincular_venta. Sin estadía (el depósito de
-- una reserva tampoco la dice), un plato sigue necesitando su pedido.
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
    if v_sale.hotel_stay_id is null
       and exists (select 1 from public.sale_items where sale_id = p_sale_id and restaurant_item_id is not null) then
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

-- Reparte un monto entre varias partes sin que sobre ni falte un centavo: cada una recibe lo suyo
-- (p_ideal), entre 0 y su tope. La diferencia va a la primera de la lista que tenga algo; lo que no le quepa,
-- a la siguiente, y solo al final a las que están en cero.
create function public._repartir_centavos(p_monto numeric, p_ideal numeric[], p_tope numeric[] default null)
returns numeric[]
language plpgsql
immutable
set search_path = public
as $$
declare
  v        numeric[];
  v_falta  numeric := p_monto;
  v_ajuste numeric;
begin
  for i in 1 .. cardinality(p_ideal) loop
    v[i] := greatest(least(p_ideal[i], coalesce(p_tope[i], p_monto)), 0);
    v_falta := v_falta - v[i];
  end loop;
  for v_vuelta in 1 .. 2 loop
    for i in 1 .. cardinality(p_ideal) loop
      exit when v_falta = 0;
      continue when v_vuelta = 1 and p_ideal[i] <= 0;
      v_ajuste := greatest(least(v_falta, coalesce(p_tope[i], p_monto) - v[i]), -v[i]);
      v[i] := v[i] + v_ajuste;
      v_falta := v_falta - v_ajuste;
    end loop;
  end loop;
  return v;
end;
$$;
revoke all on function public._repartir_centavos(numeric, numeric[], numeric[]) from public, anon, authenticated, service_role;

-- Lo que esa factura cobró de cada pedido, y lo devuelto. Lo demás es de la habitación y no se guarda: es la
-- venta menos esto, así que en cada columna tiene que restar bien (nunca menos de cero, y cero si la venta
-- solo lleva platos). Cada parte es la cuenta de sus propias líneas, redondeadas como en la venta; por
-- separado pueden sumar un centavo más o menos que juntas, y ese lo lleva el pedido de más monto que tenga
-- algo en esa columna. El total de cada pedido es la suma de sus columnas. Lo devuelto se reparte igual, con lo
-- de cada uno como tope. Se puede volver a llamar.
create function public._restaurante_reparto(p_sale_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_sale    public.sales%rowtype;
  v_con     boolean := exists (select 1 from public.sale_items where sale_id = p_sale_id and propina in ('aparte', 'incluida'));
  v_pedidos uuid[]; -- primero los pedidos, de más a menos; al final null, lo de la habitación
  v_sub     numeric[];
  v_itbis   numeric[];
  v_propina numeric[];
  v_total   numeric[];
  d_sub     numeric[]; -- lo devuelto
  d_itbis   numeric[];
  d_propina numeric[];
  d_total   numeric[];
begin
  select * into v_sale from public.sales where id = p_sale_id;

  with partes as (
    select it.order_id,
           jsonb_agg(jsonb_build_object('bruto', case when v_con then round(b.vendido, 2) else b.vendido end,
                                        'itbis', i.itbis, 'propina', i.propina)) as vendidas,
           jsonb_agg(jsonb_build_object('bruto', round(b.devuelto, 2), 'itbis', i.itbis, 'propina', i.propina)) as devueltas
      from public.sale_items i
      left join public.restaurant_order_items it on it.id = i.restaurant_item_id
      cross join lateral (select i.quantity * coalesce(i.custom_price, i.price) as vendido,
                                 i.returned_quantity * coalesce(i.custom_price, i.price) as devuelto) b
     where i.sale_id = p_sale_id
     group by it.order_id
  ), solas as (
    select p.order_id, v.subtotal, v.itbis, v.propina, d.subtotal as d_sub, d.itbis as d_itbis, d.propina as d_propina,
           row_number() over (order by p.order_id is null, v.total desc, p.order_id) as n
      from partes p
      cross join lateral public._totales_nota(p.vendidas, v_sale.itbis_included, false, false) v
      cross join lateral public._totales_nota(p.devueltas, v_sale.itbis_included, false, false) d
  )
  select array_agg(s.order_id order by s.n),
         array_agg(s.subtotal order by s.n), array_agg(s.itbis order by s.n), array_agg(s.propina order by s.n),
         array_agg(s.d_sub order by s.n), array_agg(s.d_itbis order by s.n), array_agg(s.d_propina order by s.n)
    into v_pedidos, v_sub, v_itbis, v_propina, d_sub, d_itbis, d_propina
    from solas s;

  v_sub     := public._repartir_centavos(v_sale.subtotal, v_sub);
  v_itbis   := public._repartir_centavos(v_sale.itbis_amount, v_itbis);
  v_propina := public._repartir_centavos(v_sale.propina_legal, v_propina);
  v_total   := public._repartir_centavos(v_sale.total, (
    select array_agg(x.a + x.b + x.c order by x.n) from unnest(v_sub, v_itbis, v_propina) with ordinality x(a, b, c, n)));

  d_sub     := public._repartir_centavos(v_sale.returned_subtotal, d_sub, v_sub);
  d_itbis   := public._repartir_centavos(v_sale.returned_itbis, d_itbis, v_itbis);
  d_propina := public._repartir_centavos(v_sale.returned_propina, d_propina, v_propina);
  d_total   := public._repartir_centavos(v_sale.returned_total, (
    select array_agg(x.a + x.b + x.c order by x.n) from unnest(d_sub, d_itbis, d_propina) with ordinality x(a, b, c, n)), v_total);

  insert into public.restaurant_room_sales
    (company_id, branch_id, sale_id, order_id, subtotal, itbis_amount, propina_legal, total,
     returned_subtotal, returned_itbis, returned_propina, returned_total)
  select v_sale.company_id, v_sale.branch_id, v_sale.id, x.*
    from unnest(v_pedidos, v_sub, v_itbis, v_propina, v_total, d_sub, d_itbis, d_propina, d_total) x(order_id)
   where x.order_id is not null
  on conflict (sale_id, order_id) do update
    set returned_subtotal = excluded.returned_subtotal, returned_itbis = excluded.returned_itbis,
        returned_propina = excluded.returned_propina, returned_total = excluded.returned_total;
end;
$$;
revoke all on function public._restaurante_reparto(uuid) from public, anon, authenticated, service_role;

-- Los pedidos de una venta de la habitación, ya revisadas sus líneas: cada uno está cargado a esa
-- estadía y con esta venta queda pagado completo, sin que ningún plato sobre. Los tomó
-- hotel_tomar_pedidos al grabar la venta.
create function public._restaurante_cobrar_con_habitacion(p_sale_id uuid, p_stay_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_pedidos uuid[];
  v_id      uuid;
begin
  select array_agg(distinct it.order_id) into v_pedidos
    from public.sale_items i
    join public.restaurant_order_items it on it.id = i.restaurant_item_id
   where i.sale_id = p_sale_id;
  if v_pedidos is null then
    return;
  end if;

  if exists (
    select 1
      from public.restaurant_orders o
     where o.id = any (v_pedidos)
       and (o.status <> 'room_charged' or o.hotel_stay_id <> p_stay_id
            or public._restaurante_le_falta(o.id)
            or exists (select 1
                         from public._restaurante_pagado(o.id) p
                         join public.restaurant_order_items it on it.id = p.item_id
                        where p.pagado > case when it.status = 'void' then 0 else it.quantity end))
  ) then
    raise exception 'La cuenta de la habitación cambió. Vuelve a abrir el cobro desde Hotel.';
  end if;

  foreach v_id in array v_pedidos loop
    perform public._restaurante_cerrar_cuenta(v_id);
  end loop;
  perform public._restaurante_reparto(p_sale_id);
end;
$$;
revoke all on function public._restaurante_cobrar_con_habitacion(uuid, uuid) from public, anon, authenticated, service_role;

-- Revisar la venta: un plato se empareja por el suyo (`itemId`), y su precio se puede cambiar en el POS
-- como el de un producto.
CREATE OR REPLACE FUNCTION public._hotel_revisar_venta(p_sale_id uuid, p_charging jsonb, p_cambio text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_total numeric := (select total from public.sales where id = p_sale_id);
  v_sale  public.sales%rowtype;
  v_con   boolean := exists (select 1 from jsonb_array_elements(p_charging) a where a->>'propina' <> 'no'); -- alguna lleva el 10 %
  t       record;
begin
  -- Las mismas líneas, ni una más ni una menos. En la habitación y el tiempo extra, también al
  -- mismo precio; el de un producto o un plato se puede cambiar en el POS.
  if p_charging is null or exists (
    with apuntado as (
      select a."chargeId", a."itemId", a."productId", a.quantity, case when a.kind not in ('product', 'dish') then a."unitPrice" end
        from jsonb_to_recordset(p_charging)
          as a("chargeId" uuid, "itemId" uuid, "productId" uuid, kind text, quantity numeric, "unitPrice" numeric)
    ), vendido as (
      select i.hotel_charge_id, i.restaurant_item_id, i.product_id, i.quantity,
             case when c.kind <> 'product' then coalesce(i.custom_price, i.price) end
        from public.sale_items i
        left join public.hotel_charges c on c.id = i.hotel_charge_id
       where i.sale_id = p_sale_id and (i.hotel_charge_id is not null or i.restaurant_item_id is not null)
    )
    (table apuntado except all table vendido) union all (table vendido except all table apuntado)
  ) then
    raise exception '%', p_cambio;
  end if;
  select * into v_sale from public.sales where id = p_sale_id;
  -- Y con el 10 % con que se abrió el cobro: el ajuste pudo cambiar mientras tanto.
  if exists (
    select 1
      from jsonb_to_recordset(p_charging) as a(kind text, "orderId" uuid, propina text)
     where a.kind <> 'deposit' and a.propina <> public._hotel_linea_propina(a.kind, a."orderId", v_sale.branch_id)
  ) then
    raise exception '%', p_cambio;
  end if;

  -- El total tampoco puede ser menor que sus líneas, con las que se sumen en el POS. El carrito
  -- manda en cada línea el precio ya rebajado (descuento del cliente, mayoreo), así que su total
  -- es esa suma, o más si el ITBIS va aparte. Con el 10 % en las líneas, cada una se redondea antes
  -- de sumar, igual que en la app (totalesPorLinea). El centavo es por el redondeo. Una línea en
  -- negativo no rebaja nada, y un total que no es un número no vale.
  if v_total = 'NaN' or v_total + 0.01 < (
    select round(sum(case when v_con then round(b.bruto, 2) else b.bruto end), 2)
      from public.sale_items i
      cross join lateral (select greatest(i.quantity * coalesce(i.custom_price, i.price), 0) as bruto) b
     where i.sale_id = p_sale_id
  ) then
    raise exception 'El total de la venta es menor que la suma de sus líneas. Vuelve a abrir el cobro desde Hotel.';
  end if;

  -- El 10 % de ley. Si lo apuntado lo trae, cada línea de la venta guarda el suyo (las sueltas,
  -- «no») y la venta tiene que dar lo de sus líneas, con 1 centavo de holgura: la app suma con
  -- decimales de coma flotante, y el e-CF y la devolución no admiten más. Si no lo trae, la venta
  -- no lo lleva.
  if not v_con then
    if v_sale.propina_legal <> 0 then
      raise exception 'El 10 %% de ley de esta cuenta no cuadra. Vuelve a abrir el cobro desde Hotel.';
    end if;
    return;
  end if;

  -- La sucursal pudo dejar de traer el ITBIS con un cobro «incluida» ya abierto.
  perform public._hotel_exigir_propina(v_sale.branch_id, p_charging);

  update public.sale_items i
     set propina = coalesce((select a.propina from jsonb_to_recordset(p_charging) as a("chargeId" uuid, "itemId" uuid, propina text)
                              where a."chargeId" = i.hotel_charge_id or a."itemId" = i.restaurant_item_id), 'no')
   where i.sale_id = p_sale_id;

  select * into t from public._totales_nota(
    (select jsonb_agg(jsonb_build_object('bruto', round(quantity * coalesce(custom_price, price), 2), 'itbis', itbis, 'propina', propina))
       from public.sale_items where sale_id = p_sale_id),
    v_sale.itbis_included, false, false); -- con `propina` en las líneas, los dos últimos no se miran
  if abs(v_sale.propina_legal - t.propina) > 0.01 or abs(v_sale.itbis_amount - t.itbis) > 0.01
     or abs(v_sale.total - t.total) > 0.01
     or abs(v_sale.total - (v_sale.subtotal + v_sale.itbis_amount + v_sale.propina_legal)) > 0.01 then
    raise exception 'El 10 %% de ley de esta cuenta no cuadra. Vuelve a abrir el cobro desde Hotel.';
  end if;
end;
$function$;

-- El cobro de la estadía: después de revisar las líneas, sus pedidos quedan cobrados.
CREATE OR REPLACE FUNCTION public.hotel_vincular_venta(p_sale_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_sale     public.sales%rowtype;
  v_stay     public.hotel_stays%rowtype;
  v_res      public.hotel_reservations%rowtype;
  v_reservas uuid[];
  v_at       timestamptz;
begin
  select * into v_sale from public.sales where id = p_sale_id;
  if not found then
    return;
  end if;

  if exists (
    select 1
      from public.sale_items i
      join public.hotel_rates t on t.product_id = i.product_id
     where i.sale_id = p_sale_id and i.hotel_charge_id is null
  ) then
    raise exception 'La habitación se cobra desde su estadía, en Hotel. Si Hotel está apagado, archiva este artículo.';
  end if;
  -- De qué reservas son sus líneas de Hotel: null en las de una estadía. Sin líneas, no hay lista.
  select array_agg(distinct c.reservation_id) into v_reservas
    from public.sale_items i
    join public.hotel_charges c on c.id = i.hotel_charge_id
   where i.sale_id = p_sale_id;
  if v_sale.hotel_stay_id is null and v_reservas is null then
    return;
  end if;

  if current_setting('sellalles.vendiendo', true) is distinct from 'on' then
    raise exception 'Solo se usa al grabar una venta.';
  end if;

  if v_sale.hotel_stay_id is null then
    -- Sin estadía solo entra el depósito de una reserva: de una sola, y todas las líneas.
    select * into v_res from public.hotel_reservations where id = v_reservas[1] and company_id = v_sale.company_id;
    if not found or cardinality(v_reservas) > 1 then
      raise exception 'Una línea de Hotel necesita su estadía.';
    end if;
    if v_res.branch_id is distinct from v_sale.branch_id then
      raise exception 'Esta reserva es de otra sucursal: cobra su depósito desde esa sucursal.';
    end if;
    -- El candado, y se vuelve a leer: pudo cancelarse, entrar o cobrarse mientras tanto.
    select * into v_res from public.hotel_reservations where id = v_res.id for no key update;
    if v_res.status <> 'confirmed' then
      raise exception 'Esta reserva ya no está confirmada. Vacía el carrito; si el huésped ya entró, cobra desde su habitación.';
    end if;
    perform public._hotel_revisar_venta(p_sale_id, v_res.charging, 'El depósito de la reserva cambió. Vuelve a abrir el cobro desde Hotel.');
    update public.hotel_reservations set charging = null where id = v_res.id;
    return;
  end if;

  select * into v_stay from public.hotel_stays where id = v_sale.hotel_stay_id and company_id = v_sale.company_id;
  if not found then
    raise exception 'Estadía no encontrada.';
  end if;
  if v_stay.branch_id is distinct from v_sale.branch_id then
    raise exception 'Esta estadía es de otra sucursal: cóbrala desde esa sucursal.';
  end if;

  -- El candado y el reloj. Con el aguante vivo no suma nada; con un carrito olvidado suma lo que
  -- pasó, borra `charging` y la venta no entra.
  v_at := public._hotel_correr(v_stay.id);
  select * into v_stay from public.hotel_stays where id = v_stay.id;
  if v_stay.status = 'void' then
    raise exception 'Esta estadía está anulada.';
  end if;
  -- Cerrarla sin pagar borra `charging`: un carrito abierto antes de cerrarla no entra. Para
  -- cobrarla después, hotel_preparar_cobro lo vuelve a apuntar.
  if v_stay.unpaid_amount is not null and v_stay.charging is null then
    raise exception 'Esta estadía se cerró sin pagar. Vuelve a abrir el cobro desde Hotel.';
  end if;

  perform public._hotel_revisar_venta(p_sale_id, v_stay.charging, 'La cuenta de la habitación cambió. Vuelve a abrir el cobro desde Hotel.');
  perform public._restaurante_cobrar_con_habitacion(p_sale_id, v_stay.id);

  -- Quien paga tiene otra vez sus minutos, hasta el doble contando desde la hora aguantada: si
  -- no, varias ventas pequeñas seguidas pararían el reloj sin límite. Quien abrió el cobro y paga
  -- en el último minuto los recibe completos.
  update public.hotel_stays
     set charging = null, hold_at = v_at,
         hold_until = least(now() + public._hotel_aguante(branch_id), v_at + 2 * public._hotel_aguante(branch_id))
   where id = v_stay.id;
  -- Si estaba cerrada sin pagar, lo perdido baja con lo que se acaba de cobrar. Si no, anular después
  -- una de estas ventas no la volvería a mostrar.
  perform public._hotel_bajar_perdido(v_stay.id);
end;
$function$;

-- Un plato que ya se comieron se cobra aunque el inventario diga que no hay, como lo demás de la cuenta.
CREATE OR REPLACE FUNCTION public.decrement_product_stock_for_sale_item()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
declare
  v_company uuid;
  v_costo   numeric;
begin
  -- Línea de un caso del taller: la pieza salió del inventario al agregarla al
  -- caso. taller_vincular_venta comprueba que la línea sea de verdad del caso.
  if new.service_item_id is not null then
    return new;
  end if;

  -- Línea de un vehículo: el stock baja cuando motos_vincular_venta lo marca
  -- vendido (el stock de un artículo-vehículo es derivado de sus unidades).
  if new.vehicle_id is not null then
    return new;
  end if;

  if new.product_id is null then
    return new;
  end if;

  -- Un artículo-vehículo sin chasis elegido (cotización convertida, app vieja):
  -- mejor esto que un "Stock insuficiente" que nadie entiende.
  if exists (select 1 from public.products where id = new.product_id and is_vehicle) then
    raise exception 'Elige el chasis de «%» antes de cobrar.', new.product_name;
  end if;

  if coalesce(new.quantity, 0) <= 0 then
    raise exception 'La cantidad vendida debe ser mayor que cero.';
  end if;

  -- 4D: en una empresa con recetas, el candado de las recetas antes de bloquear ninguna
  -- fila de esta línea (los ingredientes que baja _receta_descontar o el artículo mismo).
  -- Sin recetas en la empresa no se toma.
  if exists (select 1 from public.recipe_items r where r.company_id = new.company_id) then
    perform pg_advisory_xact_lock(hashtextextended('recetas:' || new.company_id::text, 0));
  end if;

  -- 4D: un plato con receta (o con opciones con receta) baja sus ingredientes, y la
  -- línea lleva el costo de lo que lleva. Sin receta no hace nada.
  v_costo := public._receta_descontar(new);
  if v_costo is not null then
    new.cost := v_costo;
  end if;

  v_company := current_company_id();

  if not coalesce((
    select tracks_stock from public.products
     where id = new.product_id and company_id = v_company
  ), true) then
    return new;
  end if;

  -- El stock se cuenta en unidad base: una línea de presentación descuenta
  -- quantity × units_per (units_per es 1 en las sueltas). Cada línea descuenta
  -- y compara contra lo que dejaron las anteriores de la misma venta, así que
  -- el mismo producto en dos líneas se valida contra la suma.
  -- 4D: un ingrediente de alguna receta baja aunque quede en negativo (la venta nunca se
  -- cae por ingredientes, ni con el combo y su refresco en cualquier orden).
  -- Hotel: una línea de la cuenta de una estadía también, sea un cargo o un plato de un pedido
  -- (el huésped ya se lo llevó, y un conteo mal hecho no puede trancar el cobro ni la salida).
  update public.products
     set stock = stock - new.quantity * new.units_per
   where id = new.product_id
     and company_id = v_company
     and (stock >= new.quantity * new.units_per
          or exists (select 1 from public.recipe_items r where r.ingredient_id = new.product_id)
          or new.hotel_charge_id is not null
          or (new.restaurant_item_id is not null
              and exists (select 1 from public.sales s where s.id = new.sale_id and s.hotel_stay_id is not null)));

  if not found then
    if exists (
      select 1 from public.products
       where id = new.product_id and company_id = v_company
    ) then
      raise exception 'Stock insuficiente para completar la venta.';
    end if;
    raise exception 'El producto seleccionado no pertenece a esta empresa.';
  end if;

  return new;
end;
$function$;

-- -----------------------------------------------------------------------------
-- 5. Devolver y anular la factura
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.devolver_articulos(p_sale_id uuid, p_lineas jsonb, p_refund_method text DEFAULT NULL::text, p_motivo text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_sale          public.sales%rowtype;
  v_motivo        text := nullif(btrim(coalesce(p_motivo, '')), '');
  v_refund_method text;
  v_calc          jsonb;
  v_subtotal      numeric;
  v_itbis         numeric;
  v_propina       numeric;
  v_total         numeric;
  v_doc_estado    text;
  v_seq           public.ncf_sequences%rowtype;
  v_ncf           text;
  v_session       public.caja_sessions%rowtype;
  v_linea         record;
  v_user_name     text;
  v_note_id       uuid;
  v_pedidos       uuid[];  -- los del Restaurante que cobró esta venta de una habitación
begin
  -- 1. Quién (la función salta RLS, así que el permiso se valida aquí).
  if not (is_company_admin() or is_super_admin()) then
    raise exception 'Solo un administrador puede devolver artículos.';
  end if;

  -- 2. La venta, bloqueada antes de leer lo devuelto: dos devoluciones a la vez se
  --    esperan, y la segunda ve lo que dejó la primera.
  select * into v_sale from sales where id = p_sale_id for update;
  if not found or (v_sale.company_id <> current_company_id() and not is_super_admin()) then
    raise exception 'Venta no encontrada.';
  end if;

  -- 3. Solo ventas de contado vivas, con motivo.
  if v_sale.cancelled_at is not null then
    raise exception 'Esta venta está anulada.';
  end if;
  if v_sale.payment_method::text not in ('cash', 'card', 'transfer') or v_sale.recovered_at is not null then
    raise exception 'Solo se devuelven artículos de ventas de contado. Una venta a crédito o financiada se anula entera.';
  end if;
  if v_motivo is null then
    raise exception 'Escribe el motivo de la devolución.';
  end if;

  -- 4. Por dónde sale el dinero: por donde entró, salvo que se pida otra vía o
  --    «Sin devolución» (none). payment_method es un enum: se compara como texto.
  v_refund_method := coalesce(p_refund_method, v_sale.payment_method::text);
  if v_refund_method not in ('cash', 'card', 'transfer', 'none') then
    raise exception 'Método de devolución no válido.';
  end if;

  -- 5. Las líneas y los totales de la nota.
  v_calc     := _devolucion_calcular(v_sale, p_lineas);
  v_subtotal := (v_calc->>'subtotal')::numeric;
  v_itbis    := (v_calc->>'itbis_amount')::numeric;
  v_propina  := (v_calc->>'propina_legal')::numeric;
  v_total    := (v_calc->>'total')::numeric;

  -- 6. El número de la nota, por el mismo camino que la anulación. Sin comprobante en
  --    la venta, la devolución queda registrada sin nota fiscal.
  if v_sale.ncf is not null then
    if v_sale.ncf ~ '^E\d{12}$' then
      if not ecf_activa(v_sale.company_id) then
        raise exception 'La facturación electrónica de esta empresa no está activa; no se puede devolver una venta con comprobante electrónico hasta reactivarla.';
      end if;

      -- En qué quedó la factura (la vigente), leída bloqueada para que no cambie
      -- mientras se decide.
      select d.estado into v_doc_estado
        from ecf_documentos d
       where d.sale_id = v_sale.id and d.reemplazado_por is null
       order by d.created_at desc
       limit 1
       for share;
      if v_doc_estado in ('por_enviar', 'enviando', 'error_datos', 'sin_cupo') then
        raise exception 'Esta venta tiene su e-CF todavía sin enviar a la DGII. Espera a que salga o reintenta el envío antes de devolver.';
      end if;
      if v_doc_estado = 'rechazado' then
        raise exception 'La DGII rechazó la factura de esta venta. Reemítela antes de devolver.';
      end if;
      v_ncf := assign_ncf(v_sale.company_id, 'nota_credito');
    else
      select * into v_seq from ncf_sequences
       where company_id = v_sale.company_id
         and tipo = 'nota_credito'
         and not electronica
         and active
         and (expires_at is null or expires_at >= company_today(v_sale.company_id))
         and current_val <= range_to
       order by created_at
       limit 1
       for update;
      if not found then
        raise exception 'No hay una secuencia de Notas de Crédito (B04) activa con números disponibles. Agrégala en Perfil de Sucursal → Facturación Fiscal.';
      end if;
      v_ncf := v_seq.prefix || lpad(v_seq.current_val::text, 8, '0');
      update ncf_sequences set current_val = current_val + 1 where id = v_seq.id;
    end if;
  end if;

  -- 6a. Los pedidos del Restaurante que cobró esta venta de una habitación, por id, y después todos sus
  --     platos, por id, como los toma la venta; antes, el cliente, por lo mismo que en 6b. No va dentro
  --     del `if` de 6b: sin recetas en la empresa se tomaría la estadía (hotel_devolucion, en el 9) antes
  --     que los pedidos (9b), y quien carga o regresa un pedido va al revés.
  if v_sale.hotel_stay_id is not null then
    select array_agg(r.order_id) into v_pedidos from public.restaurant_room_sales r where r.sale_id = v_sale.id;
    if v_pedidos is not null then
      perform 1 from customers where id = v_sale.customer_id for key share;
      perform 1 from public.restaurant_orders where id = any (v_pedidos) order by id for update;
      perform 1 from public.restaurant_order_items where order_id = any (v_pedidos) order by id for update;
    end if;
  end if;

  -- 6b. 4D: en una empresa con recetas, el candado de las recetas (el mismo de las ventas
  --     y de anular) antes de reponer nada. Va antes de la caja (7), no entre la caja y
  --     las existencias: anular toma el candado y luego la caja, y en orden cruzado una
  --     devolución y una anulación en efectivo a la vez se esperarían una a otra.
  --     Antes del candado, la fila del cliente de la venta (si tiene) en «for key share»:
  --     la nota de crédito (10) la toma así por su llave a customers, y una venta a crédito
  --     a ese cliente la tiene «for update» antes de pedir el candado; tomada aquí, las dos
  --     van cliente → candado, como anular. Igual el pedido del restaurante de la venta
  --     (si tiene): el cobro de otra parte del pedido lo toma «for key share» al grabar la
  --     venta (su llave a restaurant_orders) antes de pedir el candado, y devolver lo
  --     bloquea «for update» en 9b; aquí va antes del candado.
  if exists (select 1 from recipe_items r where r.company_id = v_sale.company_id) then
    if v_sale.customer_id is not null then
      perform 1 from customers where id = v_sale.customer_id for key share;
    end if;
    if v_sale.restaurant_order_id is not null then
      perform 1 from public.restaurant_orders where id = v_sale.restaurant_order_id for update;
    end if;
    perform pg_advisory_xact_lock(hashtextextended('recetas:' || v_sale.company_id::text, 0));
  end if;

  -- 7. El efectivo sale de la caja: con el módulo encendido exige caja abierta y deja
  --    la salida por el total de la nota (no por lo que el cliente entregó).
  if v_refund_method = 'cash' and caja_blocks_cash(v_sale.company_id, v_sale.branch_id) then
    raise exception 'No hay una caja abierta en esta sucursal. Abre caja antes de devolver efectivo.';
  end if;

  select name into v_user_name from profiles where id = auth.uid();

  if v_refund_method = 'cash' and v_total > 0 and is_module_enabled(v_sale.company_id, 'caja', false) then
    select * into v_session from caja_sessions
     where branch_id = v_sale.branch_id and status = 'open' for update;
    if found then
      insert into caja_movements
        (session_id, company_id, branch_id, type, amount, reason, created_by, created_by_name)
      values
        (v_session.id, v_sale.company_id, v_sale.branch_id, 'out', v_total,
         case when v_ncf is not null then 'Devolución · NC ' || v_ncf else 'Devolución de artículos' end,
         auth.uid(), v_user_name);
    end if;
  end if;

  -- 8. Existencias: lo devuelto vuelve en unidad base (cantidad × units_per de la
  --    línea), solo en los productos que las llevan.
  for v_linea in
    select si.product_id, (l->>'devuelto')::numeric * si.units_per as base_qty
      from jsonb_array_elements(v_calc->'items') l
      join sale_items si on si.id = (l->>'sale_item_id')::uuid
      join products p on p.id = si.product_id and p.company_id = v_sale.company_id
     where p.tracks_stock
  loop
    update products set stock = stock + v_linea.base_qty
     where id = v_linea.product_id and company_id = v_sale.company_id;
  end loop;

  -- 8b. 4D: los ingredientes de un plato del pedido que no se llegó a hacer (pendiente o
  --     en cocina) vuelven en proporción a lo devuelto: cada copia, su cantidad × lo
  --     devuelto ÷ lo vendido, a 3 decimales; si con esta devolución la línea queda
  --     devuelta entera, lo que le falta a la copia (así la última la deja exacta, y
  --     nunca vuelve más de lo que bajó). Plato listo, entregado o anulado, o línea sin
  --     pedido: no vuelve nada. Va antes del 9 (lo devuelto de la línea aquí es el de
  --     antes) y del 9b (que anula el plato).
  for v_linea in
    select c.id, c.ingredient_id,
           case when si.returned_quantity + (l->>'devuelto')::numeric >= si.quantity
                then c.quantity - c.returned_quantity
                else least(round(c.quantity * (l->>'devuelto')::numeric / si.quantity, 3),
                           c.quantity - c.returned_quantity)
           end as vuelve
      from jsonb_array_elements(v_calc->'items') l
      join sale_items si on si.id = (l->>'sale_item_id')::uuid and si.sale_id = v_sale.id
      join restaurant_order_items it on it.id = si.restaurant_item_id
      join sale_item_ingredients c on c.sale_item_id = si.id
     where it.status in ('pending', 'in_kitchen')
     order by c.ingredient_id, c.id
  loop
    update products set stock = stock + v_linea.vuelve
     where id = v_linea.ingredient_id and company_id = v_sale.company_id;
    update sale_item_ingredients set returned_quantity = returned_quantity + v_linea.vuelve
     where id = v_linea.id;
  end loop;

  -- 9. Lo devuelto en la línea y en la venta. Solo esta función lo escribe: levanta
  --    la marca que pide proteger_devuelto y la vuelve a bajar.
  perform set_config('sellalles.devolviendo', 'on', true);
  update sale_items si
     set returned_quantity = si.returned_quantity + (l->>'devuelto')::numeric
    from jsonb_array_elements(v_calc->'items') l
   where si.id = (l->>'sale_item_id')::uuid and si.sale_id = v_sale.id;
  update sales
     set returned_total    = returned_total + v_total,
         returned_subtotal = returned_subtotal + v_subtotal,
         returned_itbis    = returned_itbis + v_itbis,
         returned_propina  = returned_propina + v_propina
   where id = v_sale.id;
  perform set_config('sellalles.devolviendo', '', true);

  -- 9b. Restaurante: lo devuelto de cada plato queda en su pedido como plato anulado,
  --     con el motivo de la devolución. Los platos van en orden de id, como los bloquea
  --     restaurante_vincular_venta.
  for v_linea in
    select si.restaurant_item_id, (l->>'devuelto')::numeric as devuelto
      from jsonb_array_elements(v_calc->'items') l
      join sale_items si on si.id = (l->>'sale_item_id')::uuid
     where si.sale_id = v_sale.id and si.restaurant_item_id is not null
     order by si.restaurant_item_id
  loop
    perform public._restaurante_devolver_plato(v_linea.restaurant_item_id, v_linea.devuelto, v_motivo);
  end loop;

  -- 9c. Hotel: lo devuelto de cada pedido en esta venta.
  if v_pedidos is not null then
    perform public._restaurante_reparto(v_sale.id);
  end if;

  -- 10. La nota (si lleva E34, trg_ecf_encolar_nota_credito la pone en cola).
  insert into credit_notes
    (company_id, branch_id, sale_id, customer_id, ncf, ncf_modified,
     subtotal, itbis_amount, total, refund_method, reason, user_id, user_name,
     kind, items, propina_legal)
  values
    (v_sale.company_id, v_sale.branch_id, v_sale.id, v_sale.customer_id, v_ncf,
     case when v_ncf is not null then v_sale.ncf end,
     v_subtotal, v_itbis, v_total, v_refund_method, v_motivo, auth.uid(), v_user_name,
     'devolucion', v_calc->'items', v_propina)
  returning id into v_note_id;

  return jsonb_build_object(
    'credit_note_id', v_note_id,
    'ncf',            v_ncf,
    'total',          v_total,
    'itbis_amount',   v_itbis,
    'propina_legal',  v_propina,
    'refund_method',  v_refund_method,
    'venta_en_cero',  (v_calc->>'venta_en_cero')::boolean
  );
end $function$;

-- Anular la factura: los pedidos que cobró vuelven a la cuenta de la habitación, con lo que no se devolvió, y
-- sin la comisión del camarero (se congela otra vez al cobrarlos). Se quedan como están el que ya no debe nada y el
-- que el Restaurante había vuelto a abrir. No mira si Hotel está encendido ni si el huésped salió: el pedido
-- no se pierde, y sale en «Salidas por cobrar». Corre después de grabar la anulación, para que lo que cobró
-- esta venta ya no cuente como pagado. Candados: pedidos por id, y después la estadía.
create function public.restaurante_habitacion_anulada()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_pedidos uuid[];
begin
  select array_agg(x.id) into v_pedidos
    from (select o.id
            from public.restaurant_orders o
           where o.id in (select r.order_id from public.restaurant_room_sales r where r.sale_id = new.id)
           order by o.id
             for update) x;
  if v_pedidos is null then
    return null;
  end if;

  -- Si entre tanto se abrió y se cobró en el Restaurante, ya no dice cuándo se cargó: vale cuándo se pagó.
  update public.restaurant_orders o
     set status = 'room_charged', hotel_stay_id = new.hotel_stay_id, paid_at = null, commission_rate = null,
         room_charged_at = coalesce(o.room_charged_at, o.paid_at, now()), room_charged_by = coalesce(o.room_charged_by, auth.uid())
   where o.id = any (v_pedidos) and o.status = 'paid' and public._restaurante_le_falta(o.id);

  -- La cuenta cambió: el cobro que recepción tuviera abierto ya no vale.
  update public.hotel_stays set charging = null
   where id in (select o.hotel_stay_id from public.restaurant_orders o where o.id = any (v_pedidos) and o.status = 'room_charged');
  return null;
end;
$$;
revoke all on function public.restaurante_habitacion_anulada() from public, anon, authenticated, service_role;

create trigger trg_restaurante_habitacion_anulada after update of cancelled_at on public.sales
  for each row when (old.cancelled_at is null and new.cancelled_at is not null and new.hotel_stay_id is not null)
  execute function public.restaurante_habitacion_anulada();

-- Cocina: las ventas de una habitación, con lo de cada pedido. Sin ellas, el reporte da lo mismo que antes.
CREATE OR REPLACE FUNCTION public.restaurante_reporte_cocina(p_branch_id uuid, p_desde timestamp with time zone, p_hasta timestamp with time zone)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public'
AS $function$
declare
  v_estaciones jsonb;
  v_horas      jsonb;
  v_resumen    jsonb;
  v_platos     jsonb;
  v_opciones   jsonb;
  v_mesas      jsonb;
begin
  -- Tiempos: los tickets enviados en el período que ya están listos, con la cantidad de
  -- su plato.
  with t as (
    select t.item_id, t.station_id, t.branch_id, t.sent_at, t.ready_at,
           extract(hour from t.sent_at at time zone 'America/Santo_Domingo')::int as hora,
           (extract(epoch from t.ready_at - t.sent_at) / 60)::numeric as minutos,
           it.quantity as cantidad,
           coalesce(rs.late_minutes, 20) as tarde
      from public.restaurant_kitchen_tickets t
      join public.restaurant_order_items it on it.id = t.item_id
      left join public.restaurant_settings rs on rs.branch_id = t.branch_id
     where t.sent_at between p_desde and p_hasta
       and t.ready_at is not null
       and (p_branch_id is null or t.branch_id = p_branch_id)
  ),
  por_estacion as (
    select t.station_id,
           coalesce(s.name, 'Sin estación') as nombre,
           b.name as sucursal,
           sum(t.cantidad) as platos,
           round(sum(t.minutos * t.cantidad) / sum(t.cantidad), 1) as promedio,
           round(max(t.minutos), 1) as maximo,
           coalesce(sum(t.cantidad) filter (where t.minutos >= t.tarde), 0) as atrasados
      from t
      left join public.restaurant_stations s on s.id = t.station_id
      left join public.branches b on b.id = t.branch_id
     group by t.station_id, t.branch_id, s.name, b.name
  ),
  por_hora as (
    select t.hora, sum(t.cantidad) as platos,
           round(sum(t.minutos * t.cantidad) / sum(t.cantidad), 1) as promedio
      from t
     group by t.hora
  ),
  -- Cada plato una vez: del primer envío al último listo de sus tickets.
  por_plato as (
    select t.item_id, max(t.cantidad) as cantidad, max(t.tarde) as tarde,
           (extract(epoch from max(t.ready_at) - min(t.sent_at)) / 60)::numeric as minutos
      from t
     group by t.item_id
  )
  select coalesce((select jsonb_agg(jsonb_build_object(
                     'stationId', e.station_id, 'nombre', e.nombre, 'sucursal', e.sucursal, 'platos', e.platos,
                     'promedioMin', e.promedio, 'maxMin', e.maximo, 'atrasados', e.atrasados)
                     order by e.nombre, e.sucursal, e.station_id)
                     from por_estacion e), '[]'::jsonb),
         coalesce((select jsonb_agg(jsonb_build_object('hora', h.hora, 'platos', h.platos, 'promedioMin', h.promedio)
                     order by h.hora)
                     from por_hora h), '[]'::jsonb),
         (select jsonb_build_object(
                   'platos', coalesce(sum(x.cantidad), 0),
                   'promedioMin', coalesce(round(sum(x.minutos * x.cantidad) / nullif(sum(x.cantidad), 0), 1), 0),
                   'atrasados', coalesce(sum(x.cantidad) filter (where x.minutos >= x.tarde), 0))
            from por_plato x)
    into v_estaciones, v_horas, v_resumen;

  -- Más vendidos, opciones y mesas: las ventas vivas del período con pedido, en neto
  -- (sin lo devuelto).
  with v as (
    select s.id, s.branch_id, s.restaurant_order_id,
           s.total - s.itbis_amount - coalesce(s.propina_legal, 0) - s.returned_subtotal as neto
      from public.sales s
     where s.cancelled_at is null
       and s.restaurant_order_id is not null
       and s.created_at between p_desde and p_hasta
       and (p_branch_id is null or s.branch_id = p_branch_id)
    union all
    -- Una factura de habitación puede traer varios pedidos: a cada uno, lo suyo.
    select s.id, s.branch_id, r.order_id, r.subtotal - r.returned_subtotal
      from public.restaurant_room_sales r
      join public.sales s on s.id = r.sale_id
     where s.cancelled_at is null
       and s.created_at between p_desde and p_hasta
       and (p_branch_id is null or s.branch_id = p_branch_id)
  ),
  -- Lo que queda de cada línea (vendido − devuelto); la que se devolvió entera no cuenta.
  li as (
    select v.branch_id, si.product_id, si.product_name, si.quantity - si.returned_quantity as quantity,
           si.restaurant_item_id,
           coalesce(si.custom_price, si.price) * (si.quantity - si.returned_quantity) as vendido
      from (select distinct v.id, v.branch_id from v) v
      join public.sale_items si on si.sale_id = v.id
     where si.restaurant_item_id is not null
       and si.quantity - si.returned_quantity > 0
  ),
  por_plato as (
    select li.product_id,
           coalesce(p.name, max(li.product_name)) as nombre,
           b.name as sucursal,
           sum(li.quantity) as cantidad,
           round(sum(li.vendido), 2) as vendido
      from li
      left join public.products p on p.id = li.product_id
      left join public.branches b on b.id = li.branch_id
     group by li.product_id, li.branch_id, p.name, b.name
  ),
  por_opcion as (
    select o.value ->> 'groupName' as grupo,
           o.value ->> 'name' as nombre,
           sum(li.quantity) as cantidad,
           round(sum(coalesce((o.value ->> 'priceDelta')::numeric, 0) * li.quantity), 2) as extra
      from li
      join public.restaurant_order_items it on it.id = li.restaurant_item_id
     cross join lateral jsonb_array_elements(it.options) o(value)
     group by 1, 2
  ),
  -- Un pedido cargado a una habitación dejó la mesa al cargarse, no cuando pagó el huésped.
  cuentas as (
    select o.id, o.place_id, sum(v.neto) as vendido, pl.platos,
           (extract(epoch from greatest(coalesce(o.room_charged_at, o.paid_at), pl.entregado) - o.created_at) / 60)::numeric as minutos
      from v
      join public.restaurant_orders o on o.id = v.restaurant_order_id
     cross join lateral (
       select coalesce(sum(it.quantity) filter (where it.status <> 'void'), 0) as platos,
              max(it.delivered_at) as entregado
         from public.restaurant_order_items it
        where it.order_id = o.id
     ) pl
     where o.place_id is not null
     group by o.id, o.place_id, o.paid_at, o.room_charged_at, o.created_at, pl.platos, pl.entregado
  ),
  por_mesa as (
    select c.place_id, pl.name as nombre, z.name as zona, b.name as sucursal,
           count(*)::int as cuentas,
           sum(c.platos) as platos,
           round(sum(c.vendido), 2) as vendido,
           round(avg(c.minutos), 1) as minutos
      from cuentas c
      join public.restaurant_places pl on pl.id = c.place_id
      left join public.restaurant_zones z on z.id = pl.zone_id
      left join public.branches b on b.id = pl.branch_id
     group by c.place_id, pl.name, z.name, b.name
  )
  select coalesce((select jsonb_agg(jsonb_build_object(
                     'productId', x.product_id, 'nombre', x.nombre, 'sucursal', x.sucursal,
                     'cantidad', x.cantidad, 'vendido', x.vendido)
                     order by x.vendido desc, x.cantidad desc, x.nombre, x.sucursal)
                     from por_plato x), '[]'::jsonb),
         coalesce((select jsonb_agg(jsonb_build_object(
                     'grupo', x.grupo, 'nombre', x.nombre, 'cantidad', x.cantidad, 'extra', x.extra)
                     order by x.cantidad desc, x.extra desc, x.grupo, x.nombre)
                     from por_opcion x), '[]'::jsonb),
         coalesce((select jsonb_agg(jsonb_build_object(
                     'placeId', x.place_id, 'nombre', x.nombre, 'zona', x.zona, 'sucursal', x.sucursal,
                     'cuentas', x.cuentas, 'platos', x.platos, 'vendido', x.vendido, 'minutosPromedio', x.minutos)
                     order by x.vendido desc, x.nombre, x.sucursal)
                     from por_mesa x), '[]'::jsonb)
    into v_platos, v_opciones, v_mesas;

  return jsonb_build_object('estaciones', v_estaciones, 'horas', v_horas, 'resumen', v_resumen,
                            'platos', v_platos, 'opciones', v_opciones, 'mesas', v_mesas);
end;
$function$;
