-- =============================================================================
-- 4C · Devolución parcial (Task 3): el Restaurante y los reportes de la base.
-- Diseño: docs/superpowers/specs/2026-12-10-devolucion-parcial-design.md
-- Plan:   docs/superpowers/plans/2026-12-10-devolucion-parcial.md (Task 3)
--
-- Lo que hace:
--   1. _restaurante_devolver_plato (interna, sin grant): lo devuelto de un plato queda
--      en su pedido como plato anulado, con el motivo de la devolución.
--   2. devolver_articulos: la llama por cada línea devuelta que trae un plato.
--   3. _restaurante_pagado: lo pagado de cada plato es lo cobrado menos lo devuelto.
--   4. restaurante_reporte_cocina: Más vendidos, opciones y mesas cuentan lo neto.
--   5. get_consolidated_dashboard: las ventas del período cuentan lo neto.
--   6. _ventas_cobradas: la ganancia de las ventas de contado cuenta lo neto.
--
-- devolver_articulos se rehace desde 20261210110000_devolver_articulos.sql (que todavía
-- no está en producción). Las otras cuatro se rehacen desde su definición viva
-- (comprobada por huella md5 antes de tocar nada) y solo cambia lo que se dice arriba.
-- `create or replace` conserva su dueño y sus grants. create_sale_with_items no se toca.
-- Una venta sin devoluciones da lo mismo que hoy en todas: lo devuelto nace en 0.
-- =============================================================================

set local lock_timeout = '5s';

-- -----------------------------------------------------------------------------
-- 0. Huellas de las funciones vivas que se rehacen: si alguien cambió una desde que se
--    escribió esta migración, falla sin tocar nada.
-- -----------------------------------------------------------------------------
do $$
declare
  v_fn  text;
  v_md5 text;
begin
  for v_fn, v_md5 in
    select h.fn, h.md5 from (values
      ('public._restaurante_pagado(uuid)', '9d371b1f19ceedf80add15e22103b22d'),
      ('public.restaurante_reporte_cocina(uuid,timestamptz,timestamptz)', 'bee485eea38e867df1268a2ed82239ee'),
      ('public.get_consolidated_dashboard(date,date)', '1f1fb25514b9cbdf388298cb20b300b3'),
      ('public._ventas_cobradas(uuid,date,date)', '63d14af5ee1c3caa72f9bc40a5296b18')
    ) h(fn, md5)
  loop
    if md5(pg_get_functiondef(v_fn::regprocedure)) <> v_md5 then
      raise exception '% cambió desde que se escribió esta migración (md5 %). Revísala antes de aplicar.',
        v_fn, md5(pg_get_functiondef(v_fn::regprocedure));
    end if;
  end loop;
end;
$$;

-- -----------------------------------------------------------------------------
-- 1. Devolver un plato del Restaurante. La llama devolver_articulos con lo devuelto de
--    la línea de la venta que trae el plato (p_cantidad) y el motivo de la devolución.
--    - Todo lo que queda del plato: queda anulado, con el motivo, y sale de la cocina
--      (como «Anular plato»).
--    - Una parte: el plato baja esa cantidad y lo devuelto nace aparte en el mismo
--      pedido, como plato anulado (copia del plato con esa cantidad).
--    Así lo devuelto sale en Platos anulados y deja de contar como vendido. La cuenta no
--    cambia de estado: lo pagado y la cantidad del plato bajan lo mismo.
--    Bloquea el pedido y luego el plato, como restaurante_anular_plato. La venta ya la
--    tiene bloqueada devolver_articulos: venta → pedido → plato, el mismo orden que al
--    cobrar (create_sale_with_items → restaurante_vincular_venta).
-- -----------------------------------------------------------------------------
create function public._restaurante_devolver_plato(p_item_id uuid, p_cantidad numeric, p_motivo text)
returns void
language plpgsql security definer set search_path = public as $$
declare
  v_order_id uuid;
  v_item     public.restaurant_order_items%rowtype;
  v_motivo   text := 'Devolución' || coalesce(': ' || nullif(btrim(p_motivo), ''), '');
begin
  if p_cantidad is null or p_cantidad <= 0 then
    return;
  end if;

  select order_id into v_order_id from public.restaurant_order_items where id = p_item_id;
  if not found then
    return;
  end if;
  perform 1 from public.restaurant_orders where id = v_order_id for update;
  select * into v_item from public.restaurant_order_items where id = p_item_id for update;

  -- Un plato que ya no está o que ya está anulado no tiene nada que marcar: el dinero
  -- y las existencias se devuelven igual.
  if not found or v_item.status = 'void' then
    return;
  end if;

  if p_cantidad >= v_item.quantity then
    delete from public.restaurant_kitchen_tickets where item_id = p_item_id;
    update public.restaurant_order_items
       set status = 'void', cancelled_by = auth.uid(), cancelled_at = now(), cancel_reason = v_motivo
     where id = p_item_id;
  else
    update public.restaurant_order_items
       set quantity = quantity - p_cantidad
     where id = p_item_id;
    insert into public.restaurant_order_items
      (company_id, order_id, branch_id, product_id, name, quantity, unit_price, options, note,
       status, created_at, sent_at, ready_at, delivered_at, cancelled_by, cancelled_at, cancel_reason)
    values
      (v_item.company_id, v_item.order_id, v_item.branch_id, v_item.product_id, v_item.name, p_cantidad,
       v_item.unit_price, v_item.options, v_item.note,
       'void', v_item.created_at, v_item.sent_at, v_item.ready_at, v_item.delivered_at,
       auth.uid(), now(), v_motivo);
  end if;
end $$;

-- Helper interno: sin grant para nadie (lo llama devolver_articulos).
revoke all on function public._restaurante_devolver_plato(uuid, numeric, text) from public, anon, authenticated;

-- -----------------------------------------------------------------------------
-- 2. devolver_articulos: igual que en 20261210110000_devolver_articulos.sql, más el
--    paso 9b (lo devuelto de cada plato del Restaurante, después de anotarlo en la venta).
--
--    OJO: devolver_articulos está copiada en 20261210110000_devolver_articulos.sql (esa
--    copia es esta sin el paso 9b). Todo cambio va en las dos copias, igual.
-- -----------------------------------------------------------------------------
create or replace function public.devolver_articulos(p_sale_id uuid, p_lineas jsonb,
                                          p_refund_method text default null,
                                          p_motivo text default null)
returns jsonb
language plpgsql security definer set search_path = public as $$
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
end $$;

-- -----------------------------------------------------------------------------
-- 3. _restaurante_pagado: lo pagado de cada plato es lo cobrado menos lo devuelto.
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public._restaurante_pagado(p_order_id uuid)
 RETURNS TABLE(item_id uuid, pagado numeric)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select it.id, coalesce(sum(x.quantity - x.returned_quantity), 0)
    from public.restaurant_order_items it
    left join (public.sale_items x
               join public.sales s on s.id = x.sale_id
                                  and s.restaurant_order_id = p_order_id
                                  and s.cancelled_at is null)
      on x.restaurant_item_id = it.id
   where it.order_id = p_order_id
   group by it.id
$function$;

-- -----------------------------------------------------------------------------
-- 4. restaurante_reporte_cocina: Más vendidos y opciones cuentan lo que queda de cada
--    línea (vendido − devuelto) y las mesas venden lo neto. Los tiempos no cambian.
-- -----------------------------------------------------------------------------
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
  ),
  -- Lo que queda de cada línea (vendido − devuelto); la que se devolvió entera no cuenta.
  li as (
    select v.branch_id, si.product_id, si.product_name, si.quantity - si.returned_quantity as quantity,
           si.restaurant_item_id,
           coalesce(si.custom_price, si.price) * (si.quantity - si.returned_quantity) as vendido
      from v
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
  cuentas as (
    select o.id, o.place_id, sum(v.neto) as vendido, pl.platos,
           (extract(epoch from greatest(o.paid_at, pl.entregado) - o.created_at) / 60)::numeric as minutos
      from v
      join public.restaurant_orders o on o.id = v.restaurant_order_id
     cross join lateral (
       select coalesce(sum(it.quantity) filter (where it.status <> 'void'), 0) as platos,
              max(it.delivered_at) as entregado
         from public.restaurant_order_items it
        where it.order_id = o.id
     ) pl
     where o.place_id is not null
     group by o.id, o.place_id, o.paid_at, o.created_at, pl.platos, pl.entregado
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

-- -----------------------------------------------------------------------------
-- 5. get_consolidated_dashboard: las ventas del período cuentan lo neto.
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_consolidated_dashboard(p_date_from date DEFAULT NULL::date, p_date_to date DEFAULT NULL::date)
 RETURNS TABLE(company_id uuid, company_name text, branch_id uuid, branch_name text, revenue numeric, subtotal_revenue numeric, cogs numeric, sales_count bigint, expenses numeric, receivables_pending numeric, inventory_cost_value numeric, inventory_units numeric, loans_balance numeric, loans_active_count bigint)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  with my_companies as (
    select pc.company_id from public.profile_companies pc
    where pc.profile_id = auth.uid() and pc.role = 'admin'
  ),
  branch_rows as (
    select
      c.id as company_id, c.name as company_name, b.id as branch_id, b.name as branch_name,
      coalesce(sagg.revenue,0) as revenue, coalesce(cagg.subtotal_revenue,0) as subtotal_revenue,
      coalesce(cagg.cogs,0) as cogs, coalesce(sagg.sales_count,0) as sales_count,
      coalesce(eagg.expenses,0) as expenses, coalesce(rec.receivables_pending,0) as receivables_pending,
      0::numeric as inventory_cost_value, 0::numeric as inventory_units,
      coalesce(lagg.loans_balance,0) as loans_balance, coalesce(lagg.loans_active_count,0) as loans_active_count
    from my_companies mc
    join public.companies c on c.id = mc.company_id
    join public.branches b on b.company_id = c.id
    -- Ventas del período en neto: sin lo devuelto.
    left join lateral (
      select sum(s.total - s.returned_total) revenue, count(*) sales_count
      from public.sales s
      where s.branch_id = b.id and s.cancelled_at is null
        and (p_date_from is null or s.created_at::date >= p_date_from)
        and (p_date_to is null or s.created_at::date <= p_date_to)
    ) sagg on true
    -- Ganancia de la mercancía: lo cobrado en el rango. Una venta a plazos
    -- aporta subtotal y costo en la proporción que se pagó, el día del abono.
    left join lateral (
      select sum(vc.subtotal * vc.fraccion) subtotal_revenue, sum(vc.costo * vc.fraccion) cogs
      from public._ventas_cobradas(b.id, p_date_from, p_date_to) vc
    ) cagg on true
    left join lateral (
      select sum(e.amount) expenses from public.expenses e
      where e.branch_id = b.id
        and (p_date_from is null or e.date::date >= p_date_from)
        and (p_date_to is null or e.date::date <= p_date_to)
    ) eagg on true
    -- Cuentas por cobrar: saldo ACTUAL pendiente, sin filtro de fecha (igual
    -- que /reports/receivables, que tampoco tiene selector de fechas).
    left join lateral (
      select sum(greatest(s3.total - s3.amount_paid, 0)) receivables_pending
      from public.sales s3
      where s3.branch_id = b.id and s3.payment_status in ('credit','in_financing')
    ) rec on true
    left join lateral (
      select sum(greatest(l.total_with_interest - l.amount_paid, 0)) loans_balance, count(*) loans_active_count
      from public.loans l where l.branch_id = b.id and l.status = 'active'
    ) lagg on true
  ),
  inventory_rows as (
    select c.id as company_id, c.name as company_name, null::uuid as branch_id, null::text as branch_name,
           0::numeric as revenue, 0::numeric as subtotal_revenue, 0::numeric as cogs, 0::bigint as sales_count,
           0::numeric as expenses, 0::numeric as receivables_pending,
           coalesce(sum(p.stock * p.cost), 0) as inventory_cost_value, coalesce(sum(p.stock), 0) as inventory_units,
           0::numeric as loans_balance, 0::bigint as loans_active_count
    from my_companies mc
    join public.companies c on c.id = mc.company_id
    left join public.products p on p.company_id = c.id
    group by c.id, c.name
  )
  select * from branch_rows
  union all
  select * from inventory_rows;
$function$;

-- -----------------------------------------------------------------------------
-- 6. _ventas_cobradas: en las ventas de contado, el ingreso resta lo devuelto y el
--    costo cuenta lo que queda de cada línea.
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public._ventas_cobradas(p_branch_id uuid, p_date_from date DEFAULT NULL::date, p_date_to date DEFAULT NULL::date)
 RETURNS TABLE(sale_id uuid, fecha timestamp with time zone, fraccion numeric, subtotal numeric, costo numeric)
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
  with ventas as (
    select s.id, s.created_at, s.subtotal, s.total, s.amount_paid, s.itbis_included, s.returned_subtotal,
      (s.payment_method::text in ('credit','financing')
        or s.payment_status::text in ('credit','in_financing')) and s.total > 0 as a_plazo,
      -- Solo un financiamiento con plan lleva interés. El inicial no lo lleva.
      case when s.payment_method::text = 'financing' and s.financing_details ? 'totalWithInterest'
           then coalesce((s.financing_details->>'downPayment')::numeric, 0) else 0 end as inicial,
      case when s.payment_method::text = 'financing' and s.financing_details ? 'totalWithInterest'
           then (s.financing_details->>'totalWithInterest')::numeric end as con_interes
    from sales s
    where s.branch_id = p_branch_id and s.cancelled_at is null
  ),
  plazo as (
    -- amount_paid de un financiamiento cuenta capital + interés (sin mora):
    -- la parte de interés de lo abonado al plan es interés / (plan entero).
    select v.*,
      case when v.con_interes is not null and v.con_interes - v.inicial > 0
           then greatest(v.con_interes - v.total, 0) / (v.con_interes - v.inicial) else 0 end as parte_interes
    from ventas v
    where v.a_plazo
  ),
  cobrado as (
    select p.*,
      least(
        least(greatest(p.amount_paid, 0), p.inicial)
          + (greatest(p.amount_paid, 0) - least(greatest(p.amount_paid, 0), p.inicial)) * (1 - p.parte_interes),
        p.total) as mercancia_cobrada
    from plazo p
  ),
  abonos as (
    -- Capital (sin mora) que recibió cada venta, abono por abono: por sale_id,
    -- o por el reparto que guardó un abono general.
    select cp.sale_id, cp.date, cp.amount - cp.late_fee_paid as capital, cp.kind = 'down_payment' as es_inicial
    from credit_payments cp
    where cp.company_id = (select b.company_id from branches b where b.id = p_branch_id)
      and cp.voided_at is null and cp.sale_id is not null
      and case when jsonb_typeof(cp.allocation->'sales') = 'array'
               then jsonb_array_length(cp.allocation->'sales') else 0 end = 0
    union all
    select (x->>'sale_id')::uuid, cp.date, (x->>'principal')::numeric, cp.kind = 'down_payment'
    from credit_payments cp
    cross join lateral jsonb_array_elements(
      case when jsonb_typeof(cp.allocation->'sales') = 'array' then cp.allocation->'sales' else '[]'::jsonb end) x
    where cp.company_id = (select b.company_id from branches b where b.id = p_branch_id)
      and cp.voided_at is null
    -- Un abono general sin reparto (los de antes del 2026-08-31) no dice a qué
    -- venta fue: lo que cubrió entra abajo como cobrado sin fecha.
  ),
  piezas as (
    select c.id, a.date as fecha,
      case when a.es_inicial then a.capital else a.capital * (1 - c.parte_interes) end as mercancia
    from cobrado c join abonos a on a.sale_id = c.id
    where a.capital > 0
  ),
  sin_fecha as (
    -- Lo que la base da por cobrado sin un abono con fecha que lo respalde
    -- (iniciales viejos, ventas del legado) se reconoce el día de la venta.
    select c.id, c.created_at as fecha, c.mercancia_cobrada - coalesce(sum(p.mercancia), 0) as mercancia
    from cobrado c left join piezas p on p.id = c.id
    group by c.id, c.created_at, c.mercancia_cobrada
    having c.mercancia_cobrada - coalesce(sum(p.mercancia), 0) > 0.01
  ),
  topadas as (
    -- Nunca más que el total de la venta, en orden de fecha.
    select t.id, t.fecha,
      least(t.mercancia, c.total - coalesce(sum(t.mercancia) over (
        partition by t.id order by t.fecha rows between unbounded preceding and 1 preceding), 0)) as mercancia
    from (select * from piezas union all select * from sin_fecha) t
    join cobrado c on c.id = t.id
  ),
  filas as (
    select c.id, t.fecha, t.mercancia / c.total as fraccion, c.subtotal, c.itbis_included
    from topadas t join cobrado c on c.id = t.id
    where t.mercancia > 0
      and (p_date_from is null or t.fecha::date >= p_date_from)
      and (p_date_to is null or t.fecha::date <= p_date_to)
    union all
    -- De contado: el ingreso sin lo devuelto (solo estas ventas se devuelven).
    select v.id, v.created_at, 1::numeric, v.subtotal - v.returned_subtotal, v.itbis_included
    from ventas v
    where not v.a_plazo
      and (p_date_from is null or v.created_at::date >= p_date_from)
      and (p_date_to is null or v.created_at::date <= p_date_to)
  )
  -- Una línea rápida sin costo no tiene con qué calcular su ganancia: sale del
  -- ingreso (su base sin ITBIS) y no suma costo. Misma cuenta que lineBase() del
  -- front: el 18% (ITBIS_RATE) se quita solo si la línea lo lleva dentro.
  -- Costo y líneas rápidas cuentan lo que queda de cada línea (vendido − devuelto): lo
  -- devuelto de una línea rápida ya salió del ingreso con lo devuelto de la venta.
  select f.id, f.fecha, f.fraccion, f.subtotal - l.rapidas_sin_costo, l.costo
  from filas f
  cross join lateral (
    select coalesce(sum((si.quantity - si.returned_quantity) * si.cost), 0) as costo,
      coalesce(sum(round(
        case when coalesce(si.itbis, false) and coalesce(f.itbis_included, false)
             then (si.quantity - si.returned_quantity) * coalesce(si.custom_price, si.price) / 1.18
             else (si.quantity - si.returned_quantity) * coalesce(si.custom_price, si.price) end, 2))
        filter (where si.is_quick and si.cost is null), 0) as rapidas_sin_costo
    from sale_items si
    where si.sale_id = f.id
  ) l;
$function$;
