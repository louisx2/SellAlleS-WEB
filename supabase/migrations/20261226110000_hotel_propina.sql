set local lock_timeout = '5s';

-- =============================================================================
-- Hotel (entrega 3, parte A): la habitación puede llevar el 10 % de ley.
-- Diseño: docs/superpowers/specs/2026-12-15-hotel-design.md (§5.1 y §5.7)
-- Plan:   docs/superpowers/plans/2026-12-23-hotel-entrega-3.md (Task A3)
--
-- Lo que hace:
--   1. `hotel_settings.tip_mode`: el 10 % sobre la habitación (`none`, `aparte`, `incluida`).
--   2. Cada línea por cobrar dice su `propina`: la habitación, el tiempo extra y el depósito, según
--      el ajuste del día del cobro; los productos, `no`.
--   3. Al vincular la venta de Hotel, la base escribe `sale_items.propina` y comprueba los montos.
--      El Restaurante ya no rechaza el 10 % de una venta de Hotel (lo mira Hotel).
--   4. Devolver artículos de una venta con ese dato reparte el 10 % por línea.
--   5. `hotel_deposito` dice en `sale` el 10 % con que se cobró el depósito, no el del ajuste de hoy.
--
-- Sin el ajuste (`none`) y en una venta normal, todo queda como antes: `propina` en null.
-- Necesita 20261226100000 (`sale_items.propina` y `_totales_nota` por línea).
--
-- Las funciones se rehacen desde su definición VIVA, con huella. Dueño, grants y search_path se
-- quedan (create or replace). `create_sale_with_items` y `annul_sale` no se tocan.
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
      ('public._hotel_ajustes(uuid)', 'da299c275eb5e5fc7ea869cba39410b5'),
      ('public._hotel_pendiente(uuid, uuid[])', '2013970db91eee43b509afe3a7b83b7f'),
      ('public.hotel_preparar_cobro(uuid, uuid[])', '5615e141fa8c4f434fa7b02e55e21737'),
      ('public.hotel_preparar_deposito(uuid)', 'a480941aa68f015264e2ec1520380fb8'),
      ('public.restaurante_vincular_venta(uuid)', '5e21f1532b1541aa95324f15d86ea873'),
      ('public._hotel_revisar_venta(uuid, jsonb, text)', 'b22cf8824a80ffce9a42a9911b5ed430'),
      ('public._devolucion_calcular(public.sales, jsonb)', 'ffafede82a7a1698b2fad95e253e84bb'),
      ('public.hotel_deposito(uuid)', '565397c11de777e6d0cf18ba5c9f35d6')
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
-- 1. El ajuste
-- -----------------------------------------------------------------------------
-- Los permisos y las políticas de `hotel_settings` son de la tabla: cubren la columna nueva.
alter table public.hotel_settings
  add column tip_mode text not null default 'none' check (tip_mode in ('none', 'aparte', 'incluida'));

comment on column public.hotel_settings.tip_mode is
  'El 10 % de ley sobre la habitación: none (no se cobra), aparte (se suma al precio) o incluida (ya va en el precio).';

-- Los ajustes de fábrica, para la sucursal que no los ha guardado.
CREATE OR REPLACE FUNCTION public._hotel_ajustes(p_branch_id uuid)
 RETURNS hotel_settings
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v public.hotel_settings%rowtype;
begin
  select * into v from public.hotel_settings where branch_id = p_branch_id;
  if not found then
    v.branch_id := p_branch_id;
    v.rents_nightly := true;
    v.rents_hourly := true;
    v.checkout_time := '13:00';
    v.checkin_time := '15:00';
    v.night_cutoff := '06:00';
    v.charge_nightly := 'checkout';
    v.charge_hourly := 'checkin';
    v.overtime_hourly := false;
    v.overtime_nightly := false;
    v.grace_minutes := 15;
    v.warn_minutes := 15;
    v.guest_required_nightly := true;
    v.guest_required_hourly := false;
    v.housekeeping := true;
    v.deposit_mode := 'none';
    v.tip_mode := 'none';
  end if;
  return v;
end;
$function$;

-- -----------------------------------------------------------------------------
-- 2. El 10 % de lo que se va a cobrar
-- -----------------------------------------------------------------------------
-- El 10 % de la habitación en esta sucursal, como lo dice una línea.
create function public._hotel_propina(p_branch_id uuid)
returns text
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(nullif((public._hotel_ajustes(p_branch_id)).tip_mode, 'none'), 'no')
$$;
revoke all on function public._hotel_propina(uuid) from public, anon, authenticated, service_role;

-- «Ya va en el precio» solo se puede cobrar con precios que ya traen el ITBIS.
create function public._hotel_exigir_propina(p_branch_id uuid, p_lineas jsonb)
returns void
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  if exists (select 1 from jsonb_array_elements(p_lineas) l where l->>'propina' = 'incluida')
     and not exists (select 1 from public.branches where id = p_branch_id and itbis_included) then
    raise exception 'El 10 %% va incluido en el precio, pero los precios de esta sucursal no traen el ITBIS. Corrígelo en Configuración de Hotel.';
  end if;
end;
$$;
revoke all on function public._hotel_exigir_propina(uuid, jsonb) from public, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public._hotel_pendiente(p_stay_id uuid, p_charge_ids uuid[])
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select case when sum(round(l.quantity * l.unit_price, 2)) > 0 then jsonb_agg(jsonb_build_object(
           'chargeId', l.charge_id, 'kind', l.kind, 'productId', l.product_id, 'name', l.name,
           'quantity', l.quantity, 'unitPrice', l.unit_price, 'itbis', p.itbis,
           'propina', case when l.kind = 'product' then 'no'
                           else public._hotel_propina((select s.branch_id from public.hotel_stays s where s.id = p_stay_id)) end) order by l.n)
         else '[]'::jsonb end
    from public._hotel_lineas(p_stay_id) with ordinality l(charge_id, kind, product_id, name, quantity, unit_price, n)
    join public.products p on p.id = l.product_id
   where p_charge_ids is null or l.charge_id = any (p_charge_ids)
$function$;

CREATE OR REPLACE FUNCTION public.hotel_preparar_cobro(p_stay_id uuid, p_charge_ids uuid[])
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_stay   public.hotel_stays%rowtype;
  v_at     timestamptz;
  v_lineas jsonb;
begin
  v_stay := public._hotel_tomar(p_stay_id, 'hotel', false);
  v_at := public._hotel_correr(p_stay_id);

  v_lineas := public._hotel_pendiente(p_stay_id, p_charge_ids);
  if v_lineas = '[]'::jsonb then
    raise exception 'No hay nada por cobrar en esta habitación.';
  end if;
  perform public._hotel_exigir_propina(v_stay.branch_id, v_lineas);
  update public.hotel_stays
     set charging = v_lineas,
         hold_at = v_at,
         hold_until = case when now() <= hold_until then hold_until else now() + public._hotel_aguante(branch_id) end
   where id = p_stay_id;
  return v_lineas;
end;
$function$;

CREATE OR REPLACE FUNCTION public.hotel_preparar_deposito(p_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_res    public.hotel_reservations%rowtype;
  v_lineas jsonb;
begin
  v_res := public._hotel_tomar_reserva(p_id, 'edit');
  select jsonb_agg(jsonb_build_object(
           'chargeId', c.id, 'kind', c.kind, 'productId', c.product_id,
           'name', c.name || case when f.falta < c.unit_price then ', resto' else '' end,
           'quantity', 1, 'unitPrice', f.falta, 'itbis', p.itbis,
           'propina', public._hotel_propina(v_res.branch_id)))
    into v_lineas
    from public.hotel_charges c
    join public.products p on p.id = c.product_id
    cross join lateral (select c.unit_price - public._hotel_cobrado(c.id) as falta) f
   where c.reservation_id = p_id and c.status = 'active' and f.falta > 0;
  if v_lineas is null then
    raise exception 'Esta reserva no tiene depósito por cobrar.';
  end if;
  perform public._hotel_exigir_tope_deposito(v_res, v_res.deposit_amount);
  perform public._hotel_exigir_propina(v_res.branch_id, v_lineas);
  update public.hotel_reservations set charging = v_lineas where id = p_id;
  return v_lineas;
end;
$function$;

-- `sale.propina`: el 10 % de la línea del depósito en la venta que lo cobró (null si no lo llevó o
-- la venta es de antes). La pantalla y el WhatsApp describen lo pagado con él.
CREATE OR REPLACE FUNCTION public.hotel_deposito(p_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_res     public.hotel_reservations%rowtype;
  v_cobrado numeric;
  v_credito numeric;
  v_venta   jsonb;
begin
  select * into v_res from public.hotel_reservations where id = p_id;
  if not found or not public.hotel_ve_estadias(v_res.branch_id, v_res.company_id) then
    raise exception 'Reserva no encontrada.';
  end if;
  v_cobrado := public._hotel_deposito_cobrado(p_id);
  select coalesce(sum(round((i.quantity - i.returned_quantity) * coalesce(i.custom_price, i.price), 2)) filter (where s.payment_status <> 'paid'), 0),
         (array_agg(jsonb_build_object('id', s.id, 'ncf', s.ncf, 'fecha', s.created_at, 'propina', i.propina)
                    order by s.payment_status <> 'paid', s.created_at, s.id))[1]
    into v_credito, v_venta
    from public.hotel_charges c
    join public.sale_items i on i.hotel_charge_id = c.id
    join public.sales s on s.id = i.sale_id
   where c.reservation_id = p_id and c.status = 'active' and s.cancelled_at is null and i.quantity > i.returned_quantity;
  return jsonb_build_object(
    'amount', v_res.deposit_amount,
    'billed', v_cobrado,
    'credit', v_credito,
    'due', case when v_res.status = 'confirmed' then greatest(coalesce(v_res.deposit_amount, 0) - v_cobrado, 0) else 0 end,
    'sale', v_venta);
end;
$function$;

-- -----------------------------------------------------------------------------
-- 3. La venta
-- -----------------------------------------------------------------------------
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
  v_todo := not exists (
    select 1
      from public.restaurant_order_items it
      join public._restaurante_pagado(v_order.id) p on p.item_id = it.id
     where it.order_id = v_order.id and it.status <> 'void' and p.pagado < it.quantity
  );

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
  v_propina := coalesce(v_settings.tip_enabled
                        and v_order.order_type = any (v_settings.tip_order_types)
                        and not v_order.tip_waived, false);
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

-- Deja de ser `stable`: escribe el 10 % de cada línea.
CREATE OR REPLACE FUNCTION public._hotel_revisar_venta(p_sale_id uuid, p_charging jsonb, p_cambio text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_total numeric := (select total from public.sales where id = p_sale_id);
  v_sale  public.sales%rowtype;
  t       record;
begin
  -- Las mismas líneas, ni una más ni una menos. En la habitación y el tiempo extra, también al
  -- mismo precio; el de un producto se puede cambiar en el POS.
  if p_charging is null or exists (
    with apuntado as (
      select a."chargeId", a."productId", a.quantity, case when a.kind <> 'product' then a."unitPrice" end
        from jsonb_to_recordset(p_charging) as a("chargeId" uuid, "productId" uuid, kind text, quantity numeric, "unitPrice" numeric)
    ), vendido as (
      select i.hotel_charge_id, i.product_id, i.quantity, case when c.kind <> 'product' then coalesce(i.custom_price, i.price) end
        from public.sale_items i
        join public.hotel_charges c on c.id = i.hotel_charge_id
       where i.sale_id = p_sale_id
    )
    (table apuntado except all table vendido) union all (table vendido except all table apuntado)
  ) then
    raise exception '%', p_cambio;
  end if;

  -- El total tampoco puede ser menor que sus líneas, con las que se sumen en el POS. El carrito
  -- manda en cada línea el precio ya rebajado (descuento del cliente, mayoreo), así que su total
  -- es esa suma, o más si el ITBIS va aparte. El centavo es por el redondeo. Una línea en negativo
  -- no rebaja nada, y un total que no es un número no vale.
  if v_total = 'NaN' or v_total + 0.01 < (
    select round(sum(greatest(quantity * coalesce(custom_price, price), 0)), 2) from public.sale_items where sale_id = p_sale_id
  ) then
    raise exception 'El total de la venta es menor que la suma de sus líneas. Vuelve a abrir el cobro desde Hotel.';
  end if;

  -- El 10 % de ley. Si lo apuntado lo trae, cada línea de la venta guarda el suyo (las sueltas,
  -- «no») y la venta tiene que dar lo de sus líneas, con 1 centavo de holgura: la app suma con
  -- decimales de coma flotante, y el e-CF y la devolución no admiten más. Si no lo trae, la venta
  -- no lo lleva.
  select * into v_sale from public.sales where id = p_sale_id;
  if not exists (select 1 from jsonb_array_elements(p_charging) a where a->>'propina' <> 'no') then
    if v_sale.propina_legal <> 0 then
      raise exception 'El 10 %% de ley de esta cuenta no cuadra. Vuelve a abrir el cobro desde Hotel.';
    end if;
    return;
  end if;

  -- La sucursal pudo dejar de traer el ITBIS con un cobro «incluida» ya abierto.
  perform public._hotel_exigir_propina(v_sale.branch_id, p_charging);

  update public.sale_items i
     set propina = coalesce((select a.propina from jsonb_to_recordset(p_charging) as a("chargeId" uuid, propina text)
                              where a."chargeId" = i.hotel_charge_id), 'no')
   where i.sale_id = p_sale_id;

  select * into t from public._totales_nota(
    (select jsonb_agg(jsonb_build_object('bruto', quantity * coalesce(custom_price, price), 'itbis', itbis, 'propina', propina))
       from public.sale_items where sale_id = p_sale_id),
    v_sale.itbis_included, false, false); -- con `propina` en las líneas, los dos últimos no se miran
  if abs(v_sale.propina_legal - t.propina) > 0.01 or abs(v_sale.itbis_amount - t.itbis) > 0.01
     or abs(v_sale.total - t.total) > 0.01
     or abs(v_sale.total - (v_sale.subtotal + v_sale.itbis_amount + v_sale.propina_legal)) > 0.01 then
    raise exception 'El 10 %% de ley de esta cuenta no cuadra. Vuelve a abrir el cobro desde Hotel.';
  end if;
end;
$function$;

-- -----------------------------------------------------------------------------
-- 4. Devolver artículos
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public._devolucion_calcular(p_sale sales, p_lineas jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_pedidas   jsonb;
  v_nombre    text;
  v_incluido  boolean := coalesce(p_sale.itbis_included, false);
  v_con_prop  boolean := coalesce(p_sale.propina_legal, 0) > 0;
  v_prop_incl boolean := false;
  v_por_linea boolean;
  v_suma      numeric;
  v_base      numeric;
  v_factor    numeric := 1;
  v_l         record;
  v_precio    numeric;
  v_monto     numeric;
  v_lineas    jsonb := '[]'::jsonb;  -- [{"bruto", "itbis"}] de la nota, para _totales_nota
  v_items     jsonb := '[]'::jsonb;  -- las líneas de la nota (mismo orden que v_lineas)
  v_acum      jsonb;                 -- [{"bruto", "itbis"}] de todo lo devuelto después de esta
  v_en_cero   boolean;
  v_obj       int;                   -- línea de la nota que lleva el ajuste de centavos
  v_delta     numeric;
  v_err       numeric;
  v_mejor     numeric;
  v_mejor_err numeric;
  v_prueba    jsonb;
  t           record;
  n_sub       numeric;
  n_itbis     numeric;
  n_prop      numeric;
  n_total     numeric;
begin
  -- Vacía.
  if p_lineas is null or jsonb_typeof(p_lineas) <> 'array' or jsonb_array_length(p_lineas) = 0 then
    raise exception 'Elige al menos un artículo.';
  end if;

  -- Las líneas pedidas en el orden en que llegan: el id solo si es un UUID y la
  -- cantidad solo si es un número (lo demás queda en null y no pasa las revisiones).
  select jsonb_agg(jsonb_build_object(
           'pos',  e.o,
           'id',   case when e.l->>'sale_item_id' ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                        then e.l->>'sale_item_id' end,
           'cant', case when jsonb_typeof(e.l->'quantity') = 'number' then e.l->'quantity' end)
         order by e.o)
    into v_pedidas
    from jsonb_array_elements(p_lineas) with ordinality e(l, o);

  -- Cada artículo es de esta venta y va una sola vez.
  if exists (select 1 from jsonb_array_elements(v_pedidas) p
              where not exists (select 1 from sale_items si
                                 where si.id = (p->>'id')::uuid and si.sale_id = p_sale.id)) then
    raise exception 'Artículo no encontrado en esta venta.';
  end if;
  if (select count(distinct (p->>'id')::uuid) from jsonb_array_elements(v_pedidas) p)
     < jsonb_array_length(v_pedidas) then
    raise exception 'Cada artículo va una sola vez en la devolución.';
  end if;

  -- Los vehículos y las piezas del taller se devuelven como siempre, no por aquí.
  if exists (select 1 from jsonb_array_elements(v_pedidas) p
               join sale_items si on si.id = (p->>'id')::uuid
              where si.vehicle_id is not null or si.service_item_id is not null) then
    raise exception 'Los vehículos y los artículos del taller no se devuelven por aquí.';
  end if;

  -- Cantidad mayor que cero, con 3 decimales como mucho (la escala de
  -- sale_items.quantity). La DGII no ve esta cantidad: la línea de la nota va con
  -- cantidad 1 y el monto de lo devuelto, así que lo vendido por libra se devuelve entero.
  if exists (select 1 from jsonb_array_elements(v_pedidas) p
              where coalesce((p->>'cant')::numeric, 0) <= 0) then
    raise exception 'La cantidad a devolver tiene que ser mayor que cero.';
  end if;
  if exists (select 1 from jsonb_array_elements(v_pedidas) p
              where (p->>'cant')::numeric <> round((p->>'cant')::numeric, 3)) then
    raise exception 'La cantidad lleva hasta 3 decimales.';
  end if;

  -- No más de lo que queda de la línea.
  select si.product_name into v_nombre
    from jsonb_array_elements(v_pedidas) p
    join sale_items si on si.id = (p->>'id')::uuid
   where (p->>'cant')::numeric > si.quantity - si.returned_quantity
   order by (p->>'pos')::int
   limit 1;
  if found then
    raise exception 'La cantidad de «%» pasa de lo que queda por devolver.', v_nombre;
  end if;

  -- Con el 10 % guardado en las líneas mandan ellas: ni se deduce el modo ni hay factor.
  v_por_linea := exists (select 1 from sale_items si where si.sale_id = p_sale.id and si.propina is not null);

  -- El factor: lo que se cobró por las líneas entre lo que suman sus precios.
  select coalesce(sum(si.quantity * coalesce(si.custom_price, si.price)), 0)
    into v_suma
    from sale_items si
   where si.sale_id = p_sale.id;

  if not v_por_linea then
    -- El 10 % va dentro de los precios (regla de propinaIncluidaEnLineas).
    v_prop_incl := v_incluido and v_con_prop and abs(v_suma - p_sale.total) <= 0.01;

    v_base := case
      when v_prop_incl then p_sale.total
      when v_incluido  then p_sale.total - coalesce(p_sale.propina_legal, 0)
      else p_sale.subtotal
    end;
    if v_suma > 0 and abs(v_base - v_suma) > 0.01 then
      v_factor := v_base / v_suma;
    end if;
  end if;

  -- Las líneas de la nota, en el orden de las líneas de la venta (por id).
  for v_l in
    select si.id, si.product_name, si.returned_quantity,
           (p->>'cant')::numeric as devuelto,
           coalesce(si.custom_price, si.price) as precio,
           coalesce(si.itbis, false) as itbis,
           si.propina,
           coalesce(pr.es_servicio, false) as servicio
      from jsonb_array_elements(v_pedidas) p
      join sale_items si on si.id = (p->>'id')::uuid
      left join products pr on pr.id = si.product_id
     order by si.id
  loop
    v_precio := v_l.precio * v_factor;
    v_monto := round(v_precio * (v_l.returned_quantity + v_l.devuelto), 2)
             - round(v_precio * v_l.returned_quantity, 2);
    v_lineas := v_lineas || jsonb_build_array(jsonb_build_object('bruto', v_monto, 'itbis', v_l.itbis, 'propina', v_l.propina));
    v_items := v_items || jsonb_build_array(jsonb_build_object(
      'sale_item_id', v_l.id,
      'nombre',       left(v_l.product_name, 60) || ' × ' || trim_scale(v_l.devuelto)::text,
      'cantidad',     1,
      'precio',       v_monto,
      'itbis',        v_l.itbis,
      'servicio',     v_l.servicio,
      'devuelto',     v_l.devuelto)
      || case when v_l.propina is null then '{}'::jsonb else jsonb_build_object('propina', v_l.propina) end);
  end loop;

  -- ¿Le queda algo a alguna línea después de esta devolución?
  select not exists (
           select 1 from sale_items si
            where si.sale_id = p_sale.id
              and si.quantity - si.returned_quantity
                  - coalesce((select (p->>'cant')::numeric from jsonb_array_elements(v_pedidas) p
                               where (p->>'id')::uuid = si.id), 0) > 0)
    into v_en_cero;

  -- Lo devuelto después de esta nota. Queda en cero: los totales de la factura. Si no,
  -- los de las líneas acumuladas (cada línea con algo devuelto, por lo que vale todo
  -- lo devuelto de ella).
  if v_en_cero then
    n_sub   := p_sale.subtotal;
    n_itbis := p_sale.itbis_amount;
    n_prop  := coalesce(p_sale.propina_legal, 0);
    n_total := p_sale.total;
  else
    select coalesce(jsonb_agg(jsonb_build_object(
             'bruto', round(coalesce(si.custom_price, si.price) * v_factor * (si.returned_quantity + x.r), 2),
             'itbis', coalesce(si.itbis, false), 'propina', si.propina)), '[]'::jsonb)
      into v_acum
      from sale_items si
      cross join lateral (
        select coalesce((select (p->>'cant')::numeric from jsonb_array_elements(v_pedidas) p
                          where (p->>'id')::uuid = si.id), 0) as r) x
     where si.sale_id = p_sale.id
       and si.returned_quantity + x.r > 0;
    select * into t from _totales_nota(v_acum, v_incluido, v_con_prop, v_prop_incl);
    n_sub   := round(t.subtotal, 2);
    n_itbis := round(t.itbis, 2);
    n_prop  := round(t.propina, 2);
    n_total := round(t.total, 2);
  end if;

  -- La nota: lo de después menos lo devuelto antes.
  n_sub   := n_sub   - p_sale.returned_subtotal;
  n_itbis := n_itbis - p_sale.returned_itbis;
  n_prop  := n_prop  - p_sale.returned_propina;
  n_total := n_total - p_sale.returned_total;

  -- El centavo de diferencia entre las líneas de la nota y sus totales va en una línea:
  -- la última gravada con monto, o si no hay, la última con monto. Se queda el ajuste
  -- que mejor cuadra (en empate, el primero de la lista); los totales no se tocan.
  select z.idx into v_obj
    from (select (x.o - 1)::int as idx, (x.l->>'bruto')::numeric as bruto, (x.l->>'itbis')::boolean as itbis
            from jsonb_array_elements(v_lineas) with ordinality x(l, o)) z
   where z.bruto > 0
   order by z.itbis desc, z.idx desc
   limit 1;

  foreach v_delta in array array[0, -0.01, 0.01, -0.02, 0.02]::numeric[] loop
    if v_obj is null then
      -- Sin línea con monto no hay qué ajustar: solo se mira la nota como está.
      exit when v_delta <> 0;
      v_prueba := v_lineas;
    else
      v_monto := (v_lineas->v_obj->>'bruto')::numeric + v_delta;
      -- Un ajuste no deja la línea en cero ni en negativo.
      continue when v_monto <= 0;
      v_prueba := jsonb_set(v_lineas, array[v_obj::text, 'bruto'], to_jsonb(v_monto));
    end if;
    select * into t from _totales_nota(v_prueba, v_incluido, v_con_prop, v_prop_incl);
    v_err := greatest(abs(t.itbis - n_itbis), abs(t.propina - n_prop), abs(t.total - n_total));
    if v_mejor_err is null or v_err < v_mejor_err then
      v_mejor_err := v_err;
      v_mejor := v_delta;
    end if;
  end loop;

  if v_mejor_err is null or v_mejor_err > 0.01 then
    -- El 10 % «aparte» y el «incluida» se redondean cada uno por su lado: juntos en una nota
    -- puede sobrar un centavo que ninguna línea absorbe.
    if (select count(distinct l->>'propina') from jsonb_array_elements(v_lineas) l
         where l->>'propina' in ('aparte', 'incluida')) = 2 then
      raise exception 'Devuelve por separado lo que lleva el 10 %% aparte y lo que ya lo trae en el precio.';
    end if;
    raise exception 'No se pudo cuadrar la nota con la factura. Escríbenos a soporte.';
  end if;
  if v_obj is not null and v_mejor <> 0 then
    v_items := jsonb_set(v_items, array[v_obj::text, 'precio'],
                         to_jsonb((v_lineas->v_obj->>'bruto')::numeric + v_mejor));
  end if;

  return jsonb_build_object(
    'items', v_items,
    'subtotal', n_sub, 'itbis_amount', n_itbis, 'propina_legal', n_prop, 'total', n_total,
    'venta_en_cero', v_en_cero);
end $function$;
