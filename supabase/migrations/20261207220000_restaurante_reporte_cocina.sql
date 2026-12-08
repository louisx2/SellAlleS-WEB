-- =============================================================================
-- Restaurante, entrega 4A: el reporte «Cocina» (tiempos, más vendidos, por mesa).
--
-- restaurante_reporte_cocina(p_branch_id, p_desde, p_hasta) devuelve en un jsonb los
-- totales del período, ya sumados en la base (no se cortan en 1,000 filas y pesan poco
-- en el celular):
--
--   estaciones  Tiempos por estación (y sucursal): los tickets de cocina con sent_at en
--               el período y ya listos (ready_at no nulo; el que sigue en cocina no
--               cuenta, ni como 0 min). Minutos de un ticket = de sent_at a ready_at.
--               Platos = la cantidad del plato de cada ticket (un ticket de 2× cuenta 2);
--               promedio = minutos de cada ticket pesados por esa cantidad; más lento =
--               el ticket más lento. Atrasados = la cantidad de los tickets con minutos
--               >= el late_minutes de la sucursal del ticket (el que pone roja la tarjeta
--               de cocina; 20, el default de la columna, si la sucursal no tiene fila).
--               Un plato repartido entre dos estaciones cuenta en cada una. Sin
--               estación = «Sin estación» (una fila por sucursal).
--   horas       Lo mismo por hora del día de RD (America/Santo_Domingo), solo las horas
--               con tickets, de todas las sucursales juntas.
--   resumen     Los totales de arriba, por plato y no por ticket: cada plato con algún
--               ticket listo de esos cuenta una vez aunque haya ido a dos estaciones; sus
--               minutos van del primer envío al último listo de sus tickets. Platos = suma
--               de cantidades, promedio pesado por cantidad, atrasados = cantidad de los
--               platos con minutos >= el late_minutes de su sucursal. Sin datos, ceros.
--   platos      Más vendidos: las líneas con restaurant_item_id de las ventas vivas
--               (sales.cancelled_at is null) con created_at en el período, por producto y
--               sucursal de la venta; vendido = precio de la línea × cantidad (igual que
--               Top productos). Un pedido anulado y cobrado otra vez cuenta una vez (su
--               venta viva).
--   opciones    Las opciones (restaurant_order_items.options) de esas mismas líneas por
--               grupo y nombre, de todas las sucursales juntas: cantidad = suma de las
--               cantidades de las líneas, extra = priceDelta × cantidad.
--   mesas       Por mesa: las cuentas con mesa de esas ventas vivas. Platos = cantidades
--               de sus platos no anulados; vendido = total − ITBIS − propina (igual que
--               Camareros); tiempo ocupada = de restaurant_orders.created_at a lo último
--               entre paid_at y la última entrega de sus platos.
--
-- Las filas de estaciones, platos y mesas traen «sucursal» (el nombre de la sucursal),
-- para que con todas las sucursales se sepa de cuál es cada una.
--
-- p_branch_id null = todas las sucursales que la persona puede ver; si no, solo esa.
-- Sin datos, los cinco arreglos vienen vacíos ([]), nunca null, y el resumen en ceros.
--
-- Es security invoker a propósito: la RLS de las tablas del Restaurante y de ventas
-- filtra por empresa y sucursal (y por el permiso de ver Pedidos o Cocina), así que cada
-- quien suma solo lo que ya puede leer. No escribe nada.
--
-- El índice (company_id, sent_at) es para Tiempos: la RLS filtra por empresa y el
-- período por sent_at.
-- =============================================================================

set local lock_timeout = '5s';

create index if not exists restaurant_kitchen_tickets_company_sent_idx on public.restaurant_kitchen_tickets (company_id, sent_at);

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

  -- Más vendidos, opciones y mesas: las ventas vivas del período con pedido.
  with v as (
    select s.id, s.branch_id, s.restaurant_order_id,
           s.total - s.itbis_amount - coalesce(s.propina_legal, 0) as neto
      from public.sales s
     where s.cancelled_at is null
       and s.restaurant_order_id is not null
       and s.created_at between p_desde and p_hasta
       and (p_branch_id is null or s.branch_id = p_branch_id)
  ),
  li as (
    select v.branch_id, si.product_id, si.product_name, si.quantity, si.restaurant_item_id,
           coalesce(si.custom_price, si.price) * si.quantity as vendido
      from v
      join public.sale_items si on si.sale_id = v.id
     where si.restaurant_item_id is not null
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
$$;

revoke all on function public.restaurante_reporte_cocina(uuid, timestamptz, timestamptz) from public, anon, authenticated;
grant execute on function public.restaurante_reporte_cocina(uuid, timestamptz, timestamptz) to authenticated, service_role;
