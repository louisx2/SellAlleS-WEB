-- =============================================================================
-- Restaurante (entrega 2): la propina legal (10 % de ley) en la venta y en el pedido.
-- Diseño: docs/superpowers/specs/2026-11-29-restaurante-design.md §5.5
-- Plan:   docs/superpowers/plans/2026-12-02-restaurante-entrega-2.md (Task 2)
--
-- Lo que hace:
--   1. Ajustes por sucursal: cobrar el 10 % (apagado por defecto), en qué tipos de
--      pedido (Mesa por defecto) y si ya viene incluido en el precio.
--   2. Pedido: quitar el 10 % en un pedido concreto (con permiso `restaurant-tip`
--      «editar» y motivo), con quién, cuándo y por qué. Se escribe solo por las RPC
--      `restaurante_quitar_propina` y `restaurante_poner_propina`.
--   3. Venta: `sales.propina_legal`, aparte. `subtotal` sigue siendo la base sin ITBIS
--      ni propina, y total = subtotal + itbis_amount + propina_legal.
--   4. `restaurante_vincular_venta` comprueba la propina: una venta sin pedido no la
--      lleva; la de un pedido lleva el 10 % del subtotal si aplica, o cero si no, y
--      su total cuadra.
--
-- create_sale_with_items crea TODAS las ventas de TODAS las empresas. Se reemplaza
-- con su definición VIVA (comprobada por huella md5 antes y después) y solo le suma
-- la columna propina_legal en el insert de sales. Una venta sin la clave
-- `propina_legal` guarda 0 y sale igual que antes (casos C6 y D4 de las pruebas).
-- `create or replace` conserva el dueño y los grants que ya tiene (no se tocan).
-- =============================================================================

set local lock_timeout = '5s';

-- -----------------------------------------------------------------------------
-- 0. Huellas de create_sale_with_items y restaurante_vincular_venta: si alguien las
--    cambió desde que se escribió esta migración, falla sin tocar nada.
-- -----------------------------------------------------------------------------
do $$
begin
  if md5(pg_get_functiondef('public.create_sale_with_items(jsonb,jsonb)'::regprocedure)) <> 'a0c2d022d65a4c045151adf7b50655f7' then
    raise exception 'create_sale_with_items cambió desde que se escribió esta migración (md5 %). Revísala antes de aplicar.',
      md5(pg_get_functiondef('public.create_sale_with_items(jsonb,jsonb)'::regprocedure));
  end if;
  if md5(pg_get_functiondef('public.restaurante_vincular_venta(uuid)'::regprocedure)) <> '239aa61e3df72c81d6aca6ee77420bcd' then
    raise exception 'restaurante_vincular_venta cambió desde que se escribió esta migración (md5 %). Revísala antes de aplicar.',
      md5(pg_get_functiondef('public.restaurante_vincular_venta(uuid)'::regprocedure));
  end if;
end;
$$;

-- -----------------------------------------------------------------------------
-- 1. La propina en la venta
-- -----------------------------------------------------------------------------

-- Primero sales, antes que las tablas del restaurante: una venta de un pedido que
-- esté a medias tiene sales y luego pide restaurant_orders (for update). Si la
-- migración tomara restaurant_orders antes, los dos se esperarían (deadlock).
alter table public.sales
  add column propina_legal numeric(12,2) not null default 0 check (propina_legal >= 0);

-- -----------------------------------------------------------------------------
-- 2. Ajustes de la sucursal
-- -----------------------------------------------------------------------------

-- Se escriben por tabla, como el resto de restaurant_settings (RLS: Configuración
-- «editar»). Los tipos de pedido llevan el mismo check que order_types.
alter table public.restaurant_settings
  add column tip_enabled     boolean not null default false,
  add column tip_order_types text[] not null default '{table}'
                             check (cardinality(tip_order_types) > 0
                                    and tip_order_types <@ array['table', 'counter', 'takeout', 'delivery']::text[]),
  add column tip_included    boolean not null default false;

-- -----------------------------------------------------------------------------
-- 3. Quitar el 10 % en un pedido
-- -----------------------------------------------------------------------------

-- Solo lectura por tabla, como el resto del pedido: lo escriben las RPC de abajo.
-- tip_waived_by sin FK a propósito: opened_by ya apunta a profiles, y una segunda
-- FK a la misma tabla vuelve ambiguo el embed `profiles(...)` de PostgREST.
alter table public.restaurant_orders
  add column tip_waived        boolean not null default false,
  add column tip_waived_by     uuid,
  add column tip_waived_at     timestamptz,
  add column tip_waived_reason text;

-- -----------------------------------------------------------------------------
-- 4. restaurante_vincular_venta: la definición viva + la propina
-- -----------------------------------------------------------------------------

-- Copia del patrón de taller_vincular_venta. La llama create_sale_with_items como
-- el usuario (por eso authenticated la puede ejecutar): solo actúa sobre una venta
-- vigente de su empresa. Sin pedido y sin líneas del restaurante no hace nada, salvo
-- rechazar una propina (navegador viejo o manipulado).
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
  v_propina  boolean;
begin
  select * into v_sale from public.sales where id = p_sale_id;
  if not found then
    return;
  end if;

  if v_sale.restaurant_order_id is null then
    if exists (select 1 from public.sale_items where sale_id = p_sale_id and restaurant_item_id is not null) then
      raise exception 'Una línea de Restaurante necesita su pedido.';
    end if;
    if v_sale.propina_legal > 0 then
      raise exception 'La propina legal solo va en pedidos del restaurante.';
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
-- 5. create_sale_with_items: la definición viva + la propina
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
    financing_details, user_name, user_email, quote_id, coupon_id, seller_id, service_id, restaurant_order_id, propina_legal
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
    nullif(p_sale->>'restaurant_order_id', '')::uuid,
    coalesce((p_sale->>'propina_legal')::numeric, 0)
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
  if md5(pg_get_functiondef('public.create_sale_with_items(jsonb,jsonb)'::regprocedure)) <> '59f836fc7cf839ff25ac518c5029e86d' then
    raise exception 'create_sale_with_items no quedó como se esperaba (md5 %).',
      md5(pg_get_functiondef('public.create_sale_with_items(jsonb,jsonb)'::regprocedure));
  end if;
end;
$$;

-- -----------------------------------------------------------------------------
-- 6. Quitar y volver a poner el 10 % de un pedido abierto
-- -----------------------------------------------------------------------------

-- Con permiso `restaurant-tip` «editar» y motivo. Queda quién, cuándo y por qué; al
-- cobrar, restaurante_vincular_venta exige la propina en cero.
create or replace function public.restaurante_quitar_propina(p_order_id uuid, p_reason text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_order  public.restaurant_orders%rowtype;
  v_reason text := nullif(btrim(p_reason), '');
begin
  select * into v_order from public.restaurant_orders where id = p_order_id for update;
  if not found or not public._restaurante_alcance(v_order.branch_id, v_order.company_id) then
    raise exception 'Pedido no encontrado.';
  end if;
  if not public.restaurante_tiene_permiso(v_order.branch_id, 'restaurant-tip', 'edit') then
    raise exception 'Tu rol no permite quitar el 10 %% de ley.';
  end if;
  if v_order.status <> 'open' then
    raise exception 'Este pedido ya está cerrado.';
  end if;
  if v_reason is null then
    raise exception 'Escribe el motivo.';
  end if;

  update public.restaurant_orders
     set tip_waived = true, tip_waived_by = auth.uid(), tip_waived_at = now(), tip_waived_reason = v_reason
   where id = p_order_id;
end;
$$;

-- Con el mismo permiso. tip_waived_by/at quedan con quién y cuándo lo volvió a poner
-- (el último cambio); el motivo se borra. Si no estaba quitado no hace nada: no se
-- anota un cambio que no hubo.
create or replace function public.restaurante_poner_propina(p_order_id uuid)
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
  if not public.restaurante_tiene_permiso(v_order.branch_id, 'restaurant-tip', 'edit') then
    raise exception 'Tu rol no permite poner el 10 %% de ley.';
  end if;
  if v_order.status <> 'open' then
    raise exception 'Este pedido ya está cerrado.';
  end if;
  if not v_order.tip_waived then
    return;
  end if;

  update public.restaurant_orders
     set tip_waived = false, tip_waived_by = auth.uid(), tip_waived_at = now(), tip_waived_reason = null
   where id = p_order_id;
end;
$$;

-- -----------------------------------------------------------------------------
-- 7. Permisos de ejecución de las funciones nuevas
-- -----------------------------------------------------------------------------
-- restaurante_vincular_venta y create_sale_with_items conservan los suyos.
revoke all on function public.restaurante_quitar_propina(uuid, text) from public, anon, authenticated;
revoke all on function public.restaurante_poner_propina(uuid) from public, anon, authenticated;
grant execute on function public.restaurante_quitar_propina(uuid, text) to authenticated, service_role;
grant execute on function public.restaurante_poner_propina(uuid) to authenticated, service_role;
