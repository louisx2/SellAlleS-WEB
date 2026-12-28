set local lock_timeout = '5s';

-- =============================================================================
-- Hotel (entrega 4): el reporte de Ocupación.
-- Diseño: docs/superpowers/specs/2026-12-15-hotel-design.md (§5.10)
-- Plan:   docs/superpowers/plans/2026-12-24-hotel-entrega-4.md (Task 6)
--
-- `hotel_ocupacion` da los conteos por tipo de habitación y por tarifa; los porcientos los saca la pantalla
-- (src/lib/hotel-ocupacion.ts), porque los de varias sucursales se suman por días y no se promedian.
--
-- Solo crea esa función: ni tablas ni funciones que ya existan cambian.
-- =============================================================================

-- Todo va por días de RD, y «día» es el del negocio: quien entra antes del corte de la sucursal
-- (`night_cutoff`) cuenta en la noche anterior, como en `hotel_entrada_de_reserva`. Los días que no han
-- llegado no cuentan ni como ocupados ni como disponibles.
--
-- La habitación de una estadía es la que tiene ahora: si la mudaron, todos sus días van a la última, y puede
-- caer el mismo día que otra. Lo mismo el tipo: el que la habitación tiene hoy. «Fuera de servicio» no guarda
-- desde cuándo, así que no resta días; un bloqueo, sí.
create function public.hotel_ocupacion(p_branches uuid[], p_desde date, p_hasta date)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_hasta  date;
  v_inicio timestamptz;
  v_fin    timestamptz;
begin
  if coalesce(cardinality(p_branches), 0) = 0 then
    raise exception 'Escoge una sucursal.';
  end if;
  -- Una sucursal que no existe dice lo mismo que una ajena: si no, se podría averiguar cuáles existen.
  if exists (
    select 1
      from unnest(p_branches) x(id)
      left join public.branches b on b.id = x.id
     where b.id is null or public.hotel_ve_estadias(b.id, b.company_id) is not true
  ) then
    raise exception 'Tu rol no permite ver la ocupación.';
  end if;
  if (p_desde <= p_hasta and p_hasta <= p_desde + 365) is not true then
    raise exception 'Escoge un período de hasta un año.';
  end if;

  v_hasta := least(p_hasta, (now() at time zone 'America/Santo_Domingo')::date);
  if v_hasta < p_desde then
    return jsonb_build_object('dias', 0, 'tipos', '[]'::jsonb, 'tarifas', '[]'::jsonb);
  end if;
  v_inicio := p_desde::timestamp at time zone 'America/Santo_Domingo';
  v_fin := (v_hasta + 1)::timestamp at time zone 'America/Santo_Domingo';

  return (
    with sucursal as materialized (
      -- Los ajustes se piden aquí, una vez por sucursal y no por estadía.
      select b.id, b.name, (public._hotel_ajustes(b.id)).night_cutoff as corte
        from public.branches b
       where b.id = any (p_branches)
    ),
    -- Las que tienen algún día en el período o salieron en él. Quien se fue el día D ya no ocupa el D, pero quien
    -- entró y salió el mismo día sí ocupa ese. En casa vale la salida prevista, y ahora si ya se pasó de ella.
    estadia as materialized (
      select s.room_id, s.rate_id, s.kind, d.primero, greatest(d.primero, d.sale - 1) as ultimo,
             s.checked_out_at is not null and d.sale <= v_hasta as salio,
             extract(epoch from s.checked_out_at - s.checked_in_at) / 3600 as horas
        from sucursal b
        join public.hotel_stays s on s.branch_id = b.id and s.status <> 'void'
       cross join lateral (
         select s.checked_in_at at time zone 'America/Santo_Domingo' as entra,
                coalesce(s.checked_out_at, greatest(s.expected_out_at, now())) at time zone 'America/Santo_Domingo' as sale
       ) h
       cross join lateral (
         select h.entra::date - case when h.entra::time < b.corte then 1 else 0 end as primero, h.sale::date as sale
       ) d
       where d.primero <= v_hasta and d.sale >= p_desde
    ),
    -- (habitación, día) con alguien, una vez aunque se alquilara varias. `dia` es cuántos van desde `p_desde`.
    ocupado as materialized (
      select distinct e.room_id, g.dia
        from estadia e
       cross join lateral generate_series(greatest(e.primero, p_desde) - p_desde, least(e.ultimo, v_hasta) - p_desde) g(dia)
    ),
    -- Los que se podían alquilar. Los que tuvieron a alguien entran siempre (la habitación se apagó después, o
    -- el bloqueo se puso encima): así nunca hay más ocupados que disponibles.
    disponible as (
      (
        select r.id as room_id, g.dia
          from sucursal b
          join public.hotel_rooms r on r.branch_id = b.id and r.is_active
         cross join lateral generate_series(
           greatest((r.created_at at time zone 'America/Santo_Domingo')::date, p_desde) - p_desde, v_hasta - p_desde) g(dia)
        except
        -- El día en que quitaron el bloqueo ya se podía alquilar. Sin quitar es null, y `least` no lo mira.
        select q.room_id, g.dia
          from sucursal b
          join public.hotel_room_blocks q on q.branch_id = b.id
         cross join lateral generate_series(
           greatest(q.starts_on, p_desde) - p_desde,
           least(q.ends_on, v_hasta, (q.removed_at at time zone 'America/Santo_Domingo')::date - 1) - p_desde) g(dia)
      )
      union
      select o.room_id, o.dia from ocupado o
    ),
    tipo as (
      select r.type_id,
             count(d.room_id) as habitaciones,
             coalesce(sum(d.dias), 0) as disponibles,
             coalesce(sum(o.dias), 0) as ocupadas,
             coalesce(sum(e.noches), 0) as noches,
             coalesce(sum(e.alquileres), 0) as alquileres,
             coalesce(sum(e.salidas_noche), 0) as salidas_noche,
             coalesce(sum(e.noches_de_salidas), 0) as noches_de_salidas,
             coalesce(sum(e.salidas_horas), 0) as salidas_horas,
             round(coalesce(sum(e.horas_de_salidas), 0), 2) as horas_de_salidas
        from sucursal b
        join public.hotel_rooms r on r.branch_id = b.id
        left join (select room_id, count(*) as dias from disponible group by room_id) d on d.room_id = r.id
        left join (select room_id, count(*) as dias from ocupado group by room_id) o on o.room_id = r.id
        left join (
          select room_id,
                 sum(least(ultimo, v_hasta) - greatest(primero, p_desde) + 1) filter (where kind = 'night' and ultimo >= p_desde) as noches,
                 count(*) filter (where kind = 'hours' and primero >= p_desde) as alquileres,
                 count(*) filter (where kind = 'night' and salio) as salidas_noche,
                 -- La duración es la completa, también con los días de antes del período.
                 sum(ultimo - primero + 1) filter (where kind = 'night' and salio) as noches_de_salidas,
                 count(*) filter (where kind = 'hours' and salio) as salidas_horas,
                 sum(horas) filter (where kind = 'hours' and salio) as horas_de_salidas
            from estadia
           group by room_id
        ) e on e.room_id = r.id
       group by r.type_id
    ),
    -- Lo cobrado por la habitación, el tiempo extra y los depósitos (un cargo con tarifa; un producto no la lleva
    -- y un plato no tiene cargo), menos lo devuelto y sin los impuestos que ya venían en el precio. La regla del
    -- ITBIS y el 10 % es la de `itbisDentroDelPrecio` y `propinaDentroDelPrecio` (src/lib/totales-venta.ts): si
    -- cambias una, cambia la otra. Una venta exenta se cobra al mismo precio y no trae ITBIS que sacar.
    ingreso as (
      select c.rate_id,
             sum(round((i.quantity - i.returned_quantity) * coalesce(i.custom_price, i.price)
                       / (1 + case when v.itbis_included and v.itbis_amount > 0 and i.itbis then 0.18 else 0 end
                            + case when i.propina = 'incluida' then 0.10 else 0 end), 2)) as monto
        from sucursal b
        join public.sales v on v.branch_id = b.id
        join public.sale_items i on i.sale_id = v.id
        join public.hotel_charges c on c.id = i.hotel_charge_id and c.rate_id is not null
       where v.cancelled_at is null and v.created_at >= v_inicio and v.created_at < v_fin
       group by c.rate_id
    )
    select jsonb_build_object(
      'dias', v_hasta - p_desde + 1,
      'tipos', (
        select coalesce(jsonb_agg(jsonb_build_object(
                 'branchId', b.id, 'tipoId', y.id, 'tipo', y.name, 'habitaciones', t.habitaciones,
                 'disponibles', t.disponibles, 'ocupadas', t.ocupadas, 'noches', t.noches, 'alquileres', t.alquileres,
                 'salidasPorNoche', t.salidas_noche, 'nochesDeSalidas', t.noches_de_salidas,
                 'salidasPorHoras', t.salidas_horas, 'horasDeSalidas', t.horas_de_salidas)
                 order by b.name, b.id, y.position, y.name, y.id), '[]'::jsonb)
          from tipo t
          join public.hotel_room_types y on y.id = t.type_id
          join sucursal b on b.id = y.branch_id
         -- Quien tuvo a alguien un día ya está en `disponibles`; las salidas pueden ser de días de antes.
         where t.disponibles > 0 or t.salidas_noche > 0 or t.salidas_horas > 0),
      'tarifas', (
        select coalesce(jsonb_agg(jsonb_build_object(
                 'branchId', b.id, 'rateId', f.id, 'tarifa', f.name, 'tipoId', y.id, 'tipo', y.name, 'forma', f.kind,
                 'estadias', coalesce(e.cuantas, 0), 'ingreso', coalesce(g.monto, 0))
                 order by b.name, b.id, f.position, f.name, y.position, y.name, f.id), '[]'::jsonb)
          from sucursal b
          join public.hotel_rates f on f.branch_id = b.id
          join public.hotel_room_types y on y.id = f.room_type_id
          left join (select rate_id, count(*) as cuantas from estadia where primero >= p_desde group by rate_id) e on e.rate_id = f.id
          left join ingreso g on g.rate_id = f.id
         where e.cuantas > 0 or g.monto <> 0)));
end;
$$;

revoke all on function public.hotel_ocupacion(uuid[], date, date) from public, anon, authenticated;
grant execute on function public.hotel_ocupacion(uuid[], date, date) to authenticated, service_role;
