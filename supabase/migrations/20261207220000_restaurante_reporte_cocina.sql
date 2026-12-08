-- =============================================================================
-- Restaurante, entrega 4A: el reporte «Cocina» (tiempos, más vendidos, por mesa).
--
-- restaurante_reporte_cocina(p_branch_id, p_desde, p_hasta) devuelve en un jsonb los
-- totales del período, ya sumados en la base (no se cortan en 1,000 filas y pesan poco
-- en el celular):
--
--   estaciones  Tiempos por estación: los tickets de cocina con sent_at en el período y
--               ya listos (ready_at no nulo; el que sigue en cocina no cuenta, ni como
--               0 min). Minutos = de sent_at a ready_at. Atrasado = minutos >= el
--               late_minutes de la sucursal del ticket (el que pone roja la tarjeta de
--               cocina; 20, el default de la columna, si la sucursal no tiene fila).
--               Un plato repartido entre dos estaciones cuenta en cada una. Sin
--               estación = «Sin estación».
--   horas       Lo mismo por hora del día de RD (America/Santo_Domingo), solo las horas
--               con tickets.
--   platos      Más vendidos: las líneas con restaurant_item_id de las ventas vivas
--               (sales.cancelled_at is null) con created_at en el período, por producto;
--               vendido = precio de la línea × cantidad (igual que Top productos). Un
--               pedido anulado y cobrado otra vez cuenta una vez (su venta viva).
--   opciones    Las opciones (restaurant_order_items.options) de esas mismas líneas por
--               grupo y nombre: cantidad = suma de las cantidades de las líneas, extra =
--               priceDelta × cantidad.
--   mesas       Por mesa: las cuentas con mesa de esas ventas vivas. Platos = cantidades
--               de sus platos no anulados; vendido = total − ITBIS − propina (igual que
--               Camareros); tiempo ocupada = de restaurant_orders.created_at a lo último
--               entre paid_at y la última entrega de sus platos.
--
-- p_branch_id null = todas las sucursales que la persona puede ver; si no, solo esa.
-- Sin datos, los cinco arreglos vienen vacíos ([]), nunca null.
--
-- Es security invoker a propósito: la RLS de las tablas del Restaurante y de ventas
-- filtra por empresa y sucursal (y por el permiso de ver Pedidos o Cocina), así que cada
-- quien suma solo lo que ya puede leer. No escribe nada.
-- =============================================================================

set local lock_timeout = '5s';

create or replace function public.restaurante_reporte_cocina(p_branch_id uuid, p_desde timestamptz, p_hasta timestamptz)
returns jsonb
language plpgsql
stable
security invoker
set search_path = public
as $$
declare
  v_estaciones jsonb;
  v_horas      jsonb;
  v_platos     jsonb;
  v_opciones   jsonb;
  v_mesas      jsonb;
begin
  -- Tiempos: los tickets enviados en el período que ya están listos.
  with t as (
    select t.station_id,
           extract(hour from t.sent_at at time zone 'America/Santo_Domingo')::int as hora,
           (extract(epoch from t.ready_at - t.sent_at) / 60)::numeric as minutos,
           coalesce(rs.late_minutes, 20) as tarde
      from public.restaurant_kitchen_tickets t
      left join public.restaurant_settings rs on rs.branch_id = t.branch_id
     where t.sent_at between p_desde and p_hasta
       and t.ready_at is not null
       and (p_branch_id is null or t.branch_id = p_branch_id)
  ),
  por_estacion as (
    select t.station_id,
           coalesce(s.name, 'Sin estación') as nombre,
           count(*)::int as platos,
           round(avg(t.minutos), 1) as promedio,
           round(max(t.minutos), 1) as maximo,
           (count(*) filter (where t.minutos >= t.tarde))::int as atrasados
      from t
      left join public.restaurant_stations s on s.id = t.station_id
     group by t.station_id, s.name
  ),
  por_hora as (
    select t.hora, count(*)::int as platos, round(avg(t.minutos), 1) as promedio
      from t
     group by t.hora
  )
  select coalesce((select jsonb_agg(jsonb_build_object(
                     'stationId', e.station_id, 'nombre', e.nombre, 'platos', e.platos,
                     'promedioMin', e.promedio, 'maxMin', e.maximo, 'atrasados', e.atrasados)
                     order by e.nombre, e.station_id)
                     from por_estacion e), '[]'::jsonb),
         coalesce((select jsonb_agg(jsonb_build_object('hora', h.hora, 'platos', h.platos, 'promedioMin', h.promedio)
                     order by h.hora)
                     from por_hora h), '[]'::jsonb)
    into v_estaciones, v_horas;

  -- Más vendidos, opciones y mesas: las ventas vivas del período con pedido.
  with v as (
    select s.id, s.restaurant_order_id,
           s.total - s.itbis_amount - coalesce(s.propina_legal, 0) as neto
      from public.sales s
     where s.cancelled_at is null
       and s.restaurant_order_id is not null
       and s.created_at between p_desde and p_hasta
       and (p_branch_id is null or s.branch_id = p_branch_id)
  ),
  li as (
    select si.product_id, si.product_name, si.quantity, si.restaurant_item_id,
           coalesce(si.custom_price, si.price) * si.quantity as vendido
      from v
      join public.sale_items si on si.sale_id = v.id
     where si.restaurant_item_id is not null
  ),
  por_plato as (
    select li.product_id,
           coalesce(p.name, max(li.product_name)) as nombre,
           sum(li.quantity) as cantidad,
           round(sum(li.vendido), 2) as vendido
      from li
      left join public.products p on p.id = li.product_id
     group by li.product_id, p.name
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
    select c.place_id, pl.name as nombre, z.name as zona,
           count(*)::int as cuentas,
           sum(c.platos) as platos,
           round(sum(c.vendido), 2) as vendido,
           round(avg(c.minutos), 1) as minutos
      from cuentas c
      join public.restaurant_places pl on pl.id = c.place_id
      left join public.restaurant_zones z on z.id = pl.zone_id
     group by c.place_id, pl.name, z.name
  )
  select coalesce((select jsonb_agg(jsonb_build_object(
                     'productId', x.product_id, 'nombre', x.nombre, 'cantidad', x.cantidad, 'vendido', x.vendido)
                     order by x.vendido desc, x.cantidad desc, x.nombre)
                     from por_plato x), '[]'::jsonb),
         coalesce((select jsonb_agg(jsonb_build_object(
                     'grupo', x.grupo, 'nombre', x.nombre, 'cantidad', x.cantidad, 'extra', x.extra)
                     order by x.cantidad desc, x.extra desc, x.grupo, x.nombre)
                     from por_opcion x), '[]'::jsonb),
         coalesce((select jsonb_agg(jsonb_build_object(
                     'placeId', x.place_id, 'nombre', x.nombre, 'zona', x.zona, 'cuentas', x.cuentas,
                     'platos', x.platos, 'vendido', x.vendido, 'minutosPromedio', x.minutos)
                     order by x.vendido desc, x.nombre)
                     from por_mesa x), '[]'::jsonb)
    into v_platos, v_opciones, v_mesas;

  return jsonb_build_object('estaciones', v_estaciones, 'horas', v_horas, 'platos', v_platos,
                            'opciones', v_opciones, 'mesas', v_mesas);
end;
$$;

revoke all on function public.restaurante_reporte_cocina(uuid, timestamptz, timestamptz) from public, anon, authenticated;
grant execute on function public.restaurante_reporte_cocina(uuid, timestamptz, timestamptz) to authenticated, service_role;
