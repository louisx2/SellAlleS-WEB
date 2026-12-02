-- =============================================================================
-- Restaurante (entrega 1): cobrar el pedido por el POS (venta normal).
-- Diseño: docs/superpowers/specs/2026-11-29-restaurante-design.md
-- Plan:   docs/superpowers/plans/2026-11-30-restaurante-entrega-1.md (Task 4)
--
-- El pedido se cobra con create_sale_with_items, como cualquier venta (comprobante,
-- e-CF, ITBIS, caja, comisiones y reportes salen de ahí), con el patrón del Taller:
--   1. La venta lleva `restaurant_order_id` y cada plato su línea con
--      `restaurant_item_id`.
--   2. create_sale_with_items llama a `restaurante_vincular_venta`, que comprueba
--      que las líneas sean exactamente los platos vigentes del pedido, lo marca
--      cobrado, congela el % del camarero y, en «cobrar al pedir», lo manda a cocina.
--   3. Anular la venta NO reabre el pedido: lo reabre a mano
--      `restaurante_reabrir_pedido` (la venta anulada sigue enlazada como historia).
--
-- create_sale_with_items crea TODAS las ventas de TODAS las empresas. Se reemplaza
-- con su definición VIVA (comprobada por huella md5 antes y después) y solo le
-- suma: la columna restaurant_order_id de sales, restaurant_item_id en el recordset
-- y en sale_items, y la llamada a restaurante_vincular_venta después de
-- motos_vincular_venta. Una venta sin pedido y sin líneas del restaurante sale igual
-- que antes: restaurante_vincular_venta no hace nada (caso C6 de las pruebas).
-- `create or replace` conserva el dueño y los grants que ya tiene (no se tocan).
-- =============================================================================

set local lock_timeout = '5s';

-- -----------------------------------------------------------------------------
-- 0. Huella de create_sale_with_items: si alguien la cambió desde que se escribió
--    esta migración, falla sin tocar nada.
-- -----------------------------------------------------------------------------
do $$
begin
  if md5(pg_get_functiondef('public.create_sale_with_items(jsonb,jsonb)'::regprocedure)) <> 'b7c22b71a75de61ff035b6d707cd1af4' then
    raise exception 'create_sale_with_items cambió desde que se escribió esta migración (md5 %). Revísala antes de aplicar.',
      md5(pg_get_functiondef('public.create_sale_with_items(jsonb,jsonb)'::regprocedure));
  end if;
end;
$$;

-- -----------------------------------------------------------------------------
-- 1. Enlaces de la venta con el pedido
-- -----------------------------------------------------------------------------

-- Como sales.service_id y sale_items.service_item_id: si el pedido o el plato se
-- borran (solo pasa en cascada, o un plato por enviar de un pedido reabierto), la
-- venta queda y pierde el enlace.
alter table public.sales
  add column restaurant_order_id uuid references public.restaurant_orders(id) on delete set null;
create index sales_restaurant_order_idx on public.sales(restaurant_order_id) where restaurant_order_id is not null;

alter table public.sale_items
  add column restaurant_item_id uuid references public.restaurant_order_items(id) on delete set null;
create index sale_items_restaurant_item_idx on public.sale_items(restaurant_item_id) where restaurant_item_id is not null;

-- -----------------------------------------------------------------------------
-- 2. restaurante_vincular_venta (la llama create_sale_with_items)
-- -----------------------------------------------------------------------------

-- Copia del patrón de taller_vincular_venta. La llama create_sale_with_items como
-- el usuario (por eso authenticated la puede ejecutar): solo actúa sobre una venta
-- vigente de su empresa. Sin pedido y sin líneas del restaurante no hace nada.
create or replace function public.restaurante_vincular_venta(p_sale_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_sale     public.sales%rowtype;
  v_order    public.restaurant_orders%rowtype;
  v_settings public.restaurant_settings%rowtype;
  v_rate     numeric;
begin
  select * into v_sale from public.sales where id = p_sale_id;
  if not found then
    return;
  end if;

  if v_sale.restaurant_order_id is null then
    if exists (select 1 from public.sale_items where sale_id = p_sale_id and restaurant_item_id is not null) then
      raise exception 'Una línea de Restaurante necesita su pedido.';
    end if;
    return;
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

  -- Las líneas del pedido en la venta son exactamente sus platos vigentes: cada
  -- línea con restaurant_item_id es un plato no anulado de este pedido, con su
  -- producto y su cantidad, y cada plato está una sola vez.
  if exists (
    select 1
      from public.sale_items x
      left join public.restaurant_order_items it
        on it.id = x.restaurant_item_id and it.order_id = v_order.id and it.status <> 'void'
     where x.sale_id = p_sale_id
       and x.restaurant_item_id is not null
       and (it.id is null or it.product_id is distinct from x.product_id or it.quantity <> x.quantity)
  ) or exists (
    select 1
      from public.restaurant_order_items it
     where it.order_id = v_order.id
       and it.status <> 'void'
       and (select count(*) from public.sale_items x
             where x.sale_id = p_sale_id and x.restaurant_item_id = it.id) <> 1
  ) then
    raise exception 'Las líneas del pedido cambiaron. Vuelve a abrir el cobro desde Pedidos.';
  end if;

  select * into v_settings from public.restaurant_settings where branch_id = v_order.branch_id;

  -- El % del camarero se congela al cobrar (con la comisión del camarero encendida).
  v_rate := null;
  if coalesce(v_settings.waiter_commission, false) and v_order.staff_id is not null then
    select s.commission_rate into v_rate from public.restaurant_staff s where s.id = v_order.staff_id;
  end if;

  update public.restaurant_orders
     set status = 'paid', paid_at = now(), commission_rate = v_rate
   where id = v_order.id;

  -- Cobrar al pedir: lo cobrado va a cocina en el mismo acto (los retenidos esperan).
  if coalesce(v_settings.charge_mode, 'upfront') = 'upfront' then
    perform public._restaurante_enviar(v_order.id, false);
  end if;
end;
$$;

-- -----------------------------------------------------------------------------
-- 3. create_sale_with_items: la definición viva + el pedido del restaurante
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.create_sale_with_items(p_sale jsonb, p_items jsonb)
 RETURNS sales
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
declare
  v_sale public.sales%rowtype;
  v_item record;
  v_tiene_rapidos boolean;
  v_units_per numeric;
  v_pres_id uuid;
  v_pres_name text;
  v_nombre text;
begin
  if jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 then
    raise exception 'La venta debe incluir al menos un artículo.';
  end if;

  insert into public.sales (
    branch_id, customer_id, subtotal, itbis_amount, total, itbis_included,
    payment_method, payment_status, amount_paid, payment_reference, ncf,
    ncf_type, ncf_requested, down_payment_method, down_payment_reference, notes,
    financing_details, user_name, user_email, quote_id, coupon_id, seller_id, service_id, restaurant_order_id
  ) values (
    nullif(p_sale->>'branch_id', '')::uuid,
    nullif(p_sale->>'customer_id', '')::uuid,
    coalesce((p_sale->>'subtotal')::numeric, 0),
    coalesce((p_sale->>'itbis_amount')::numeric, 0),
    coalesce((p_sale->>'total')::numeric, 0),
    coalesce((p_sale->>'itbis_included')::boolean, false),
    (p_sale->>'payment_method')::payment_method,
    (p_sale->>'payment_status')::payment_status,
    coalesce((p_sale->>'amount_paid')::numeric, 0),
    nullif(p_sale->>'payment_reference', ''), nullif(p_sale->>'ncf', ''),
    (p_sale->>'ncf_type')::ncf_type,
    coalesce((p_sale->>'ncf_requested')::boolean, false),
    nullif(p_sale->>'down_payment_method', ''),
    nullif(p_sale->>'down_payment_reference', ''), nullif(p_sale->>'notes', ''),
    p_sale->'financing_details', nullif(p_sale->>'user_name', ''),
    nullif(p_sale->>'user_email', ''), nullif(p_sale->>'quote_id', '')::uuid,
    nullif(p_sale->>'coupon_id', '')::uuid,
    nullif(p_sale->>'seller_id', '')::uuid,
    nullif(p_sale->>'service_id', '')::uuid,
    nullif(p_sale->>'restaurant_order_id', '')::uuid
  ) returning * into v_sale;

  select coalesce(bool_or(coalesce((x->>'is_quick')::boolean, false)), false)
    into v_tiene_rapidos
    from jsonb_array_elements(p_items) x;

  if v_tiene_rapidos then
    if not is_module_enabled(v_sale.company_id, 'quick-sales', true) then
      raise exception 'Las ventas rápidas están desactivadas para esta empresa.';
    end if;
    if not puede_vender_rapido(v_sale.branch_id) then
      raise exception 'Tu rol no permite ventas rápidas en esta sucursal.';
    end if;
  end if;

  for v_item in
    select * from jsonb_to_recordset(p_items) as x(
      product_id uuid, product_name text, quantity numeric, price numeric,
      custom_price numeric, itbis boolean, unit text, is_quick boolean, cost numeric,
      presentation_id uuid, units_per numeric, service_item_id uuid, vehicle_id uuid, restaurant_item_id uuid
    )
  loop
    -- Lo que la línea mueva del inventario lo decide el servidor: nombre y
    -- unidades de la presentación salen de su fila, nunca del navegador. Sin
    -- presentación la línea es suelta (1 unidad base).
    v_units_per := 1;
    v_pres_id := null;
    v_pres_name := null;

    if coalesce(v_item.is_quick, false) then
      if v_item.product_id is not null then
        raise exception 'Un artículo rápido no puede llevar producto.';
      end if;
      if v_item.presentation_id is not null then
        raise exception 'Un artículo rápido no puede llevar presentación.';
      end if;
      if btrim(coalesce(v_item.product_name, '')) = '' then
        raise exception 'Escribe la descripción del artículo rápido.';
      end if;
      if v_item.price is null or v_item.price < 0 then
        raise exception 'El precio del artículo rápido no puede ser negativo.';
      end if;
      if v_item.quantity is null or v_item.quantity <= 0 then
        raise exception 'La cantidad vendida debe ser mayor que cero.';
      end if;
      if v_item.cost is not null and v_item.cost < 0 then
        raise exception 'El costo del artículo rápido no puede ser negativo.';
      end if;
    elsif v_item.presentation_id is not null then
      -- Se busca por id y tiene que ser de este producto (la RLS de
      -- product_presentations deja fuera las de otras empresas y sucursales).
      select pp.id, pp.name, pp.units
        into v_pres_id, v_pres_name, v_units_per
        from public.product_presentations pp
       where pp.id = v_item.presentation_id and pp.product_id = v_item.product_id;
      if not found then
        raise exception 'La presentación no corresponde a este producto.';
      end if;
      -- El carrito manda las unidades que tenía la presentación al agregarla. Si
      -- ya no son las de hoy (carrito guardado, otra tableta), el precio de la
      -- línea es el de la presentación vieja. Sin el dato (app vieja) pasa igual.
      if v_item.units_per is not null and v_item.units_per <> v_units_per then
        raise exception 'La presentación «%» cambió; quítala del carrito y vuelve a agregarla.', v_pres_name;
      end if;
      if v_item.quantity <> trunc(v_item.quantity) then
        raise exception 'Las presentaciones van enteras: la cantidad tiene que ser un número entero.';
      end if;
    elsif v_item.product_id is not null then
      select p.name into v_nombre
        from public.products p
       where p.id = v_item.product_id and not p.sold_loose;
      if found then
        raise exception '«%» no se vende suelto.', v_nombre;
      end if;
    end if;

    insert into public.sale_items
      (sale_id, product_id, product_name, quantity, price, custom_price, itbis, unit, cost, is_quick,
       presentation_id, presentation_name, units_per, service_item_id, vehicle_id, restaurant_item_id)
    values (
      v_sale.id, v_item.product_id,
      case when coalesce(v_item.is_quick, false) then btrim(v_item.product_name) else v_item.product_name end,
      v_item.quantity,
      v_item.price, v_item.custom_price, coalesce(v_item.itbis, false),
      coalesce(nullif(v_item.unit, ''), 'und'),
      case
        when coalesce(v_item.is_quick, false) then v_item.cost
        else (select p.cost from public.products p where p.id = v_item.product_id) * v_units_per
      end,
      coalesce(v_item.is_quick, false),
      v_pres_id, v_pres_name, v_units_per, v_item.service_item_id, v_item.vehicle_id, v_item.restaurant_item_id
    );
  end loop;

  -- Venta de un caso del taller: comprueba sus líneas y lo marca cobrado.
  perform public.taller_vincular_venta(v_sale.id);
  -- Venta de vehículos: cada línea con chasis vende esa unidad.
  perform public.motos_vincular_venta(v_sale.id);
  -- Venta de un pedido del restaurante: comprueba sus platos y lo marca cobrado.
  perform public.restaurante_vincular_venta(v_sale.id);

  return v_sale;
end;
$function$;

-- Lo que quedó instalado es exactamente la definición viva más lo de arriba.
do $$
begin
  if md5(pg_get_functiondef('public.create_sale_with_items(jsonb,jsonb)'::regprocedure)) <> 'a0c2d022d65a4c045151adf7b50655f7' then
    raise exception 'create_sale_with_items no quedó como se esperaba (md5 %).',
      md5(pg_get_functiondef('public.create_sale_with_items(jsonb,jsonb)'::regprocedure));
  end if;
end;
$$;

-- -----------------------------------------------------------------------------
-- 4. Reabrir un pedido cuya venta se anuló
-- -----------------------------------------------------------------------------

-- Solo un pedido cobrado sin ninguna venta vigente (la suya está anulada). Vuelve a
-- quedar abierto, sin hora de cobro ni % congelado; la venta anulada sigue enlazada.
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
     or not exists (select 1 from public.sales s where s.restaurant_order_id = p_order_id)
     or exists (select 1 from public.sales s where s.restaurant_order_id = p_order_id and s.cancelled_at is null) then
    raise exception 'Este pedido tiene una venta vigente.';
  end if;

  if v_order.place_id is not null and exists (
    select 1 from public.restaurant_orders
     where place_id = v_order.place_id and status = 'open' and id <> p_order_id
  ) then
    select * into v_place from public.restaurant_places where id = v_order.place_id;
    raise exception 'La mesa % ya tiene una cuenta abierta.', v_place.name;
  end if;

  update public.restaurant_orders
     set status = 'open', paid_at = null, commission_rate = null
   where id = p_order_id;
end;
$$;

-- -----------------------------------------------------------------------------
-- 5. Permisos de ejecución de las funciones nuevas
-- -----------------------------------------------------------------------------
revoke all on function public.restaurante_vincular_venta(uuid) from public, anon, authenticated;
revoke all on function public.restaurante_reabrir_pedido(uuid) from public, anon, authenticated;
grant execute on function public.restaurante_vincular_venta(uuid) to authenticated, service_role;
grant execute on function public.restaurante_reabrir_pedido(uuid) to authenticated, service_role;
