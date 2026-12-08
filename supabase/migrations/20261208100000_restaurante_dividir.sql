-- =============================================================================
-- Restaurante, entrega 4B (Task 1): cobrar la cuenta por partes («Dividir»).
-- Diseño: docs/superpowers/specs/2026-12-07-restaurante-dividir-unir-design.md §5.1–§5.4, §5.7
-- Plan:   docs/superpowers/plans/2026-12-08-restaurante-entrega-4b.md (Task 1)
--
-- Una cuenta se puede cobrar en varias ventas (partes), cada una con su factura:
--   Pagado de un plato = la suma de sus líneas (sale_items con restaurant_item_id) en las
--   ventas vivas del pedido (cancelled_at is null). Falta = su cantidad − lo pagado; los
--   platos anulados no cuentan. La cuenta está pagada completa cuando a ningún plato
--   vigente le falta nada.
--
-- Lo que hace:
--   1. restaurant_orders.charging_part: la parte que se está cobrando. La escribe
--      restaurante_preparar_parte (RPC nueva, solo con «Cobrar al final») y la borra
--      restaurante_vincular_venta.
--   2. _restaurante_pagado y _restaurante_cerrar_cuenta: internas, sin grant.
--   3. restaurante_vincular_venta: una venta que cubre todo lo que falta cierra la
--      cuenta como hoy (cobrar la cuenta entera es eso). Una que no, solo entra si es la
--      parte preparada, y la cuenta sigue abierta.
--   4. Reabrir: una cuenta pagada a la que le falta algo (antes: sin ventas vivas).
--      Anular un plato: no si tiene algo pagado; y si con eso ya no falta nada y hay
--      partes cobradas, la cuenta se cierra sola. Cancelar: no con partes cobradas.
--   5. Existencias (agregar un plato y el menú del QR): de lo pedido en cuentas
--      abiertas cuenta solo lo que falta por cobrar (lo cobrado ya bajó el stock).
--
-- Las funciones que ya existían se rehacen desde su definición viva (comprobada por
-- huella md5 antes de tocar nada) y solo cambia lo que se dice arriba. `create or
-- replace` conserva sus dueños y sus grants (no se tocan). create_sale_with_items no
-- se toca: sigue llamando a restaurante_vincular_venta con la venta ya guardada.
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
      ('public.restaurante_vincular_venta(uuid)', '1c2564e2a135d3da202a6f2d98407e79'),
      ('public.restaurante_reabrir_pedido(uuid)', '48542aad8802a4144d24c406ee76161f'),
      ('public.restaurante_anular_plato(uuid,text)', 'b4bb447810684334532ed7eb7e8b71be'),
      ('public.restaurante_cancelar_pedido(uuid,text)', '84da648e8e8f103f8aaab316420f7e95'),
      ('public.restaurante_agregar_plato(uuid,uuid,numeric,uuid[],text,boolean)', 'c1e563c458571a7c28e34439104f86d9'),
      ('public._restaurante_qr_platos_hoy(uuid,uuid)', 'f034727a132b999cd4a96fd2b0bd5108')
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
-- 1. La parte en cobro
-- -----------------------------------------------------------------------------

-- [{"item_id": "<uuid>", "quantity": <numeric>}], o null si no hay ninguna parte en
-- cobro. La escribe restaurante_preparar_parte al tocar «Cobrar esta parte» / «Cobrar
-- una parte» y la borra restaurante_vincular_venta al cobrar. Una sola por cuenta: si
-- dos cajeros preparan dos partes, la segunda reemplaza a la primera. Sin FK (es jsonb).
alter table public.restaurant_orders add column charging_part jsonb;

comment on column public.restaurant_orders.charging_part is
  'La parte que se está cobrando ([{item_id, quantity}]) o null. La escribe restaurante_preparar_parte y la borra restaurante_vincular_venta.';

-- -----------------------------------------------------------------------------
-- 2. Internas: lo pagado de cada plato y cerrar la cuenta
-- -----------------------------------------------------------------------------

-- Lo pagado de cada plato del pedido (también los anulados, con lo suyo): la suma de
-- sus líneas en las ventas vivas del pedido. Un plato sin nada cobrado sale con 0.
create or replace function public._restaurante_pagado(p_order_id uuid)
returns table (item_id uuid, pagado numeric)
language sql
stable
security definer
set search_path = public
as $$
  select it.id, coalesce(sum(x.quantity), 0)
    from public.restaurant_order_items it
    left join (public.sale_items x
               join public.sales s on s.id = x.sale_id
                                  and s.restaurant_order_id = p_order_id
                                  and s.cancelled_at is null)
      on x.restaurant_item_id = it.id
   where it.order_id = p_order_id
   group by it.id
$$;

-- La cuenta queda pagada (a ningún plato le falta nada): cobrada ahora y con el % del
-- camarero congelado (con la comisión del camarero encendida; si no, sin %). Lo que
-- antes hacía restaurante_vincular_venta al cobrar; ahora también anular el último
-- plato que faltaba. Quien llama ya tiene el pedido bloqueado.
create or replace function public._restaurante_cerrar_cuenta(p_order_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_order    public.restaurant_orders%rowtype;
  v_settings public.restaurant_settings%rowtype;
  v_rate     numeric;
begin
  select * into v_order from public.restaurant_orders where id = p_order_id;
  select * into v_settings from public.restaurant_settings where branch_id = v_order.branch_id;

  v_rate := null;
  if coalesce(v_settings.waiter_commission, false) and v_order.staff_id is not null then
    select s.commission_rate into v_rate from public.restaurant_staff s where s.id = v_order.staff_id;
  end if;

  update public.restaurant_orders
     set status = 'paid', paid_at = now(), commission_rate = v_rate
   where id = p_order_id;
end;
$$;

revoke all on function public._restaurante_pagado(uuid) from public, anon, authenticated, service_role;
revoke all on function public._restaurante_cerrar_cuenta(uuid) from public, anon, authenticated, service_role;

-- -----------------------------------------------------------------------------
-- 3. restaurante_preparar_parte: anota la parte que se va a cobrar
-- -----------------------------------------------------------------------------

-- La llama «Dividir» justo antes de abrir el carrito de la parte. p_lineas trae
-- [{item_id, quantity}] (las de 0 no cuentan). Cada plato es uno vigente del pedido, una
-- vez, con 2 decimales como mucho (la DGII no acepta más en CantidadItem) y no más de lo
-- que le falta. Se guarda solo item_id y quantity, sin las de 0.
create or replace function public.restaurante_preparar_parte(p_order_id uuid, p_lineas jsonb)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_order  public.restaurant_orders%rowtype;
  v_mode   text;
  v_nombre text;
  v_parte  jsonb;
begin
  select * into v_order from public.restaurant_orders where id = p_order_id;
  if not found or not public._restaurante_alcance(v_order.branch_id, v_order.company_id) then
    raise exception 'Pedido no encontrado.';
  end if;
  if not public.restaurante_tiene_permiso(v_order.branch_id, 'restaurant', 'edit') then
    raise exception 'Tu rol no permite cambiar pedidos.';
  end if;

  -- Bloqueado como en vincular, agregar y anular: lo que falta no cambia mientras tanto.
  select * into v_order from public.restaurant_orders where id = p_order_id for update;
  if v_order.status <> 'open' then
    raise exception 'Este pedido ya no está abierto.';
  end if;
  select charge_mode into v_mode from public.restaurant_settings where branch_id = v_order.branch_id;
  if coalesce(v_mode, 'upfront') <> 'at_end' then
    raise exception 'Dividir la cuenta es solo con «Cobrar al final».';
  end if;

  if jsonb_typeof(p_lineas) is distinct from 'array' then
    raise exception 'Elige al menos un plato.';
  end if;
  -- Cada línea trae una cantidad de 0 o más.
  if exists (
    select 1 from jsonb_array_elements(p_lineas) e
     where case when jsonb_typeof(e -> 'quantity') = 'number'
                then (e ->> 'quantity')::numeric < 0 else true end
  ) then
    raise exception 'La cantidad debe ser mayor que cero.';
  end if;
  if not exists (select 1 from jsonb_array_elements(p_lineas) e where (e ->> 'quantity')::numeric > 0) then
    raise exception 'Elige al menos un plato.';
  end if;

  -- De aquí en adelante, solo las líneas con cantidad.
  if exists (
    select 1 from jsonb_array_elements(p_lineas) e
     where (e ->> 'quantity')::numeric > 0
       and not exists (select 1 from public.restaurant_order_items it
                        where it.id = (e ->> 'item_id')::uuid and it.order_id = p_order_id and it.status <> 'void')
  ) then
    raise exception 'Ese plato no está en este pedido.';
  end if;
  if exists (
    select 1 from jsonb_array_elements(p_lineas) e
     where (e ->> 'quantity')::numeric > 0
     group by (e ->> 'item_id')::uuid
    having count(*) > 1
  ) then
    raise exception 'Cada plato va una sola vez en la parte.';
  end if;
  if exists (
    select 1 from jsonb_array_elements(p_lineas) e
     where (e ->> 'quantity')::numeric <> round((e ->> 'quantity')::numeric, 2)
  ) then
    raise exception 'La DGII acepta 2 decimales en la cantidad.';
  end if;

  -- El primer plato (en el orden del pedido) que pasa de lo que le falta.
  select it.name into v_nombre
    from jsonb_array_elements(p_lineas) e
    join public.restaurant_order_items it on it.id = (e ->> 'item_id')::uuid
    join public._restaurante_pagado(p_order_id) p on p.item_id = it.id
   where (e ->> 'quantity')::numeric > it.quantity - p.pagado
   order by it.created_at, it.id
   limit 1;
  if v_nombre is not null then
    raise exception 'La cantidad de «%» pasa de lo que falta.', v_nombre;
  end if;

  select jsonb_agg(jsonb_build_object('item_id', it.id, 'quantity', (e ->> 'quantity')::numeric)
                   order by it.created_at, it.id)
    into v_parte
    from jsonb_array_elements(p_lineas) e
    join public.restaurant_order_items it on it.id = (e ->> 'item_id')::uuid
   where (e ->> 'quantity')::numeric > 0;

  update public.restaurant_orders set charging_part = v_parte where id = p_order_id;
end;
$$;

revoke all on function public.restaurante_preparar_parte(uuid, jsonb) from public, anon, authenticated;
grant execute on function public.restaurante_preparar_parte(uuid, jsonb) to authenticated, service_role;

-- -----------------------------------------------------------------------------
-- 4. restaurante_vincular_venta: la definición viva + el cobro por partes
-- -----------------------------------------------------------------------------

-- Cambia el bloque de las líneas: antes, la venta traía exactamente todos los platos
-- vigentes con su cantidad. Ahora cada línea del pedido es un plato vigente con su
-- producto y no más de lo que le faltaba; si con la venta ya no falta nada, cierra la
-- cuenta (y con «cobrar al pedir» la manda a cocina) como antes; si no, tiene que ser
-- la parte preparada y la cuenta sigue abierta. La parte en cobro se borra siempre.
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
  v_propina  boolean;
  v_todo     boolean;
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
$$;

-- -----------------------------------------------------------------------------
-- 5. Reabrir, anular un plato y cancelar
-- -----------------------------------------------------------------------------

-- Se reabre una cuenta pagada a la que le falta algo: se anuló su venta o la factura de
-- una de sus partes (antes pedía que no quedara ninguna venta viva). Sin parte en cobro.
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

  if v_order.place_id is not null and exists (
    select 1 from public.restaurant_orders
     where place_id = v_order.place_id and status = 'open' and id <> p_order_id
  ) then
    select * into v_place from public.restaurant_places where id = v_order.place_id;
    raise exception 'La mesa % ya tiene una cuenta abierta.', v_place.name;
  end if;

  update public.restaurant_orders
     set status = 'open', paid_at = null, commission_rate = null, charging_part = null
   where id = p_order_id;
end;
$$;

-- Un plato con algo cobrado no se anula: primero se anula la factura de esa parte. Si
-- con la anulación ya no falta nada y la cuenta tiene partes cobradas, queda pagada.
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

  -- Era lo último que faltaba de una cuenta con partes cobradas: queda pagada.
  if v_order.status = 'open'
     and exists (select 1 from public.sales s where s.restaurant_order_id = v_order.id and s.cancelled_at is null)
     and not exists (
       select 1
         from public.restaurant_order_items it
         join public._restaurante_pagado(v_order.id) p on p.item_id = it.id
        where it.order_id = v_order.id and it.status <> 'void' and p.pagado < it.quantity
     ) then
    perform public._restaurante_cerrar_cuenta(v_order.id);
  end if;
end;
$$;

-- Con una parte cobrada la cuenta no se cancela: primero se anulan sus facturas.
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
  if exists (select 1 from public.sales s where s.restaurant_order_id = p_order_id and s.cancelled_at is null) then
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
$$;

-- -----------------------------------------------------------------------------
-- 6. Existencias: de lo pedido en cuentas abiertas, solo lo que falta por cobrar
-- -----------------------------------------------------------------------------

create or replace function public.restaurante_agregar_plato(p_order_id uuid, p_product_id uuid, p_quantity numeric,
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
  -- existencia con lo ya pedido en cuentas abiertas y todavía sin cobrar (lo que le
  -- falta a cada plato: sus partes cobradas ya se descontaron) más lo que se pide
  -- ahora. (Sin dato, lleva inventario: como el trigger de la venta.)
  if coalesce(v_product.tracks_stock, true) and coalesce(v_product.stock, 0) < p_quantity + coalesce((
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

-- El menú del QR esconde lo que no alcanza, con la misma cuenta que agregar un plato.
create or replace function public._restaurante_qr_platos_hoy(p_branch_id uuid, p_company_id uuid)
returns table (pid uuid, nombre text, precio numeric, imagen text, categoria text, posicion integer)
language sql
stable
security definer
set search_path = public
as $$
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
       and coalesce(pr.stock, 0) < 1 + coalesce((
         select sum(i.quantity - p.pagado)
           from public.restaurant_order_items i
           join public.restaurant_orders o on o.id = i.order_id
           join lateral public._restaurante_pagado(o.id) p on p.item_id = i.id
          where i.product_id = pr.id and i.status <> 'void'
            and o.company_id = p_company_id and o.status = 'open'
       ), 0));
$$;
