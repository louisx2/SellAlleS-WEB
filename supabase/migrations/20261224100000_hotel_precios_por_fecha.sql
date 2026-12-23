set local lock_timeout = '5s';

-- =============================================================================
-- Hotel (entrega 2, parte B): precios por fecha.
-- Diseño: docs/superpowers/specs/2026-12-15-hotel-design.md (§5.2)
-- Plan:   docs/superpowers/plans/2026-12-22-hotel-entrega-2.md (Task B2)
--
-- Lo que hace:
--   1. `hotel_rate_prices`: las reglas de precio de una tarifa, por días de la semana o entre
--      fechas. Se leen como las tarifas y se escriben SOLO por RPC. Dos de la misma clase no se
--      pisan en una tarifa, ni con dos personas guardando a la vez.
--   2. Qué vale cada noche: `_hotel_precio` (entre fechas manda sobre el día de la semana, y este
--      sobre el precio de la tarifa).
--   3. La cuenta: una noche vale lo del día en que empieza, así que una estadía puede llevar varios
--      cargos de habitación, uno por cada tramo de noches del mismo precio. Por horas cuenta el día
--      de calendario de la entrada. Las noches que se agregan (a mano o el reloj) valen lo de su
--      fecha, salvo que alguien con «anular y perdonar» haya puesto el precio a mano
--      (`hotel_stays.price_fixed`).
--   4. El tope del tiempo extra: las horas tarde suman hasta que valen lo que la noche que viene, que
--      es la que pasan a ser (diseño §5.3); no lo que valió la primera. Por eso ni el reloj ni agregar
--      una noche bajan la cuenta, mientras nadie baje el precio de esa noche con horas ya contadas.
--   5. Las reservas congelan cada noche (`night_prices`), y entrar desde una cobra lo congelado.
--      Moverla sola a otra habitación conserva el trato entero.
--   6. El mapa (`hotel_saldos`) estima lo que sumaría el reloj con los precios de esas noches.
--   7. Las RPC para guardar y quitar un precio por fecha.
--   8. La bitácora dice el precio de cada noche (`from_prices`, `to_prices`) cuando no valen lo mismo.
--
-- Las reglas son las de src/lib/hotel-reservas.ts (`precioDelDia`, `preciosDeNoches` y `tramos`).
-- Si cambias una, cambia la otra.
--
-- `tiempoExtra` (src/lib/hotel.ts) es `_hotel_extra` con un solo precio para todas las noches.
--
-- `_hotel_correr` no cambia, ni la venta ni las existencias.
--
-- Se rehacen nueve funciones desde su definición VIVA, con huella antes y después:
-- `_hotel_antes`, `_hotel_poner_tarifa`, `_hotel_sumar_noches`, `_hotel_extra`, `_hotel_por_contar`,
-- `hotel_cambiar_precio`, `_hotel_guardar_reserva`, `hotel_entrada_de_reserva` y `hotel_saldos`. Su
-- texto se ejecuta sin retornos de carro, para que quede igual aunque el archivo venga con CRLF.
-- Dueño, grants y search_path se quedan (create or replace), salvo en `_hotel_extra`: cambia de firma,
-- así que se borra la vieja y a la nueva se le quitan los permisos aquí.
--
-- Candados: guardar una regla bloquea la regla y luego su tarifa. Dar entrada y reservar leen la
-- tarifa con candado (`_hotel_tarifa`), así que un precio no cambia a mitad de una entrada.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 0. Huellas de las nueve funciones que se rehacen
-- -----------------------------------------------------------------------------
do $$
declare
  v_cambiadas text;
begin
  select string_agg(format('%s (md5 %s)', t.firma, md5(pg_get_functiondef(t.firma::regprocedure))), ', ') into v_cambiadas
    from (values
      ('public._hotel_antes(uuid)', 'c929ed98448b58d4e7078c723e4b005e'),
      ('public._hotel_poner_tarifa(uuid, public.hotel_rates, integer)', 'b5aacb9ff3616d092fa6b939a89a9cc7'),
      ('public._hotel_sumar_noches(uuid, integer)', '2a70ea20dcb8870a0e5c7a76c1710cd9'),
      ('public._hotel_extra(text, timestamptz, timestamptz, integer, numeric, numeric)', '3a3930f0e6312ee4bbabaa16bb8bc746'),
      ('public._hotel_por_contar(uuid)', '465c119eb9810d16b5a7e2e19ea6ff7d'),
      ('public.hotel_cambiar_precio(uuid, numeric, text)', 'b5cb76fd348ea92b7ed6fc44d137e5aa'),
      ('public._hotel_guardar_reserva(uuid, jsonb)', 'ee171241f47fba57603c115b130f45b6'),
      ('public.hotel_entrada_de_reserva(uuid, jsonb, uuid, text)', '8d4d4ac8229de31cf1fd8891b172b158'),
      ('public.hotel_saldos(uuid)', 'f9b678fee1426c56446cc38bebf1b1a9')
    ) t(firma, huella)
   where md5(pg_get_functiondef(t.firma::regprocedure)) <> t.huella;
  if v_cambiadas is not null then
    raise exception 'Cambiaron desde que se escribió esta migración: %. Revísalas antes de aplicar.', v_cambiadas;
  end if;
end;
$$;

-- -----------------------------------------------------------------------------
-- 1. Tabla y columnas
-- -----------------------------------------------------------------------------

-- Un precio distinto del de la tarifa, por días de la semana (0 es domingo) o entre fechas, con las
-- dos incluidas. Quitarlo lo borra: lo ya cobrado o reservado tiene su precio aparte. Dos de días de
-- la semana no comparten un día: eso lo cuida el trigger de abajo.
create table public.hotel_rate_prices (
  id         uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  branch_id  uuid not null references public.branches(id) on delete cascade,
  rate_id    uuid not null references public.hotel_rates(id) on delete cascade,
  weekdays   smallint[],
  starts_on  date,
  ends_on    date,
  price      numeric(12,2) not null check (price >= 0 and price <> 'NaN'),
  -- «Navidad», «Semana Santa».
  label      text check (btrim(label) <> ''),
  created_at timestamptz not null default now(),
  constraint hotel_rate_prices_forma check ((weekdays is null) <> (starts_on is null)),
  constraint hotel_rate_prices_dias check (cardinality(weekdays) > 0 and weekdays <@ '{0,1,2,3,4,5,6}'::smallint[]),
  constraint hotel_rate_prices_fechas check ((starts_on is null) = (ends_on is null) and ends_on >= starts_on),
  constraint hotel_rate_prices_sin_choques exclude using gist
    (rate_id with =, daterange(starts_on, ends_on, '[]') with &&) where (starts_on is not null)
);
create index hotel_rate_prices_rate_idx on public.hotel_rate_prices(rate_id);
create index hotel_rate_prices_branch_idx on public.hotel_rate_prices(branch_id);
create index hotel_rate_prices_company_idx on public.hotel_rate_prices(company_id);

-- Se ven como las tarifas; nadie las escribe por tabla.
alter table public.hotel_rate_prices enable row level security;
create policy hotel_rate_prices_select on public.hotel_rate_prices
  for select using (
    (company_id = public.current_company_id()
      and (public.is_company_admin() or branch_id in (select public.user_branch_ids())))
    or public.is_super_admin()
  );
revoke all on table public.hotel_rate_prices from public, anon, authenticated;
grant select on public.hotel_rate_prices to authenticated;
grant select, insert, update, delete on public.hotel_rate_prices to service_role;

create trigger trg_bloquear_empresa_suspendida before insert or update or delete on public.hotel_rate_prices
  for each row execute function public.bloquear_si_empresa_suspendida();

-- Dos reglas de la misma clase no se pisan en una tarifa, con el mensaje que ve la gente. El candado
-- de la tarifa va antes de mirar: con dos personas guardando a la vez, la segunda espera y ya ve la
-- regla de la primera. La restricción de la tabla queda como última defensa de las fechas. De paso,
-- los días se guardan en orden y sin repetir.
create or replace function public.hotel_precio_sin_choques()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_dia  smallint;
  v_otra public.hotel_rate_prices%rowtype;
begin
  if cardinality(new.weekdays) > 0 then
    new.weekdays := array(select distinct d from unnest(new.weekdays) d order by d);
  end if;
  perform 1 from public.hotel_rates where id = new.rate_id for no key update;

  select d into v_dia
    from public.hotel_rate_prices h
    cross join unnest(h.weekdays) d
   where h.rate_id = new.rate_id and h.id <> new.id and d = any (new.weekdays)
   order by d
   limit 1;
  if found then
    raise exception 'Ya hay un precio para el % en esta tarifa.',
      (array['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'])[v_dia + 1];
  end if;

  select * into v_otra from public.hotel_rate_prices h
   where h.rate_id = new.rate_id and h.id <> new.id and h.starts_on <= new.ends_on and h.ends_on >= new.starts_on
   order by h.starts_on
   limit 1;
  if found then
    raise exception 'Ya hay un precio % en esta tarifa.', public._hotel_fechas(v_otra.starts_on, v_otra.ends_on);
  end if;
  return new;
end;
$$;
revoke all on function public.hotel_precio_sin_choques() from public, anon, authenticated, service_role;

create trigger trg_hotel_precio_sin_choques before insert or update on public.hotel_rate_prices
  for each row execute function public.hotel_precio_sin_choques();

-- El precio lo puso a mano alguien con «anular y perdonar» (`hotel_cambiar_precio`): las noches que
-- vengan valen `unit_price`. Una tarifa nueva lo quita. `unit_price` es siempre el precio de la primera
-- noche.
alter table public.hotel_stays add column price_fixed boolean not null default false;

-- Lo que vale cada noche de la reserva, en orden, congelado al confirmarla; `unit_price` es la
-- primera. Por horas va nulo: vale `unit_price`.
alter table public.hotel_reservations
  add column night_prices numeric(12,2)[],
  add constraint hotel_reservations_precios check (
    night_prices is null
    or (nights is not null and cardinality(night_prices) = nights and array_position(night_prices, null) is null
        and 0 <= all (night_prices) and 'NaN' <> all (night_prices)));

-- Las reservas de antes: todas sus noches al precio que tenían.
update public.hotel_reservations set night_prices = array_fill(unit_price, array[nights]) where kind = 'night';

-- -----------------------------------------------------------------------------
-- 2. Qué vale cada noche (internas)
-- -----------------------------------------------------------------------------

-- `precioDelDia`: lo que vale la noche (o las horas) que empieza ese día. No hay dos reglas de la
-- misma clase para un día.
create or replace function public._hotel_precio(p_rate_id uuid, p_dia date)
returns numeric
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(
    (select price from public.hotel_rate_prices where rate_id = p_rate_id and p_dia between starts_on and ends_on),
    (select price from public.hotel_rate_prices where rate_id = p_rate_id and extract(dow from p_dia)::smallint = any (weekdays)),
    (select price from public.hotel_rates where id = p_rate_id))
$$;

-- `preciosDeNoches`: el de cada noche desde `p_desde`.
create or replace function public._hotel_precios(p_rate_id uuid, p_desde date, p_noches int)
returns numeric[]
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(array_agg(public._hotel_precio(p_rate_id, p_desde + n) order by n), '{}')
    from generate_series(0, p_noches - 1) n
$$;

-- Lo que valdrían las próximas noches de una estadía, desde su salida prevista: las suma
-- `_hotel_sumar_noches`, son el tope de las horas tarde (`_hotel_por_contar`) y las estima el mapa
-- (`hotel_saldos`).
create or replace function public._hotel_precios_por_venir(p_stay_id uuid, p_noches int)
returns numeric[]
language sql
stable
security definer
set search_path = public
as $$
  select case when s.price_fixed then array_fill(s.unit_price, array[p_noches])
              else public._hotel_precios(s.rate_id, (s.expected_out_at at time zone 'America/Santo_Domingo')::date, p_noches) end
    from public.hotel_stays s
   where s.id = p_stay_id
$$;

-- Carga noches a la estadía, un cargo por cada tramo seguido del mismo precio (`tramos`). La última
-- termina en la salida prevista, que ya tiene que estar puesta, y las demás 24 horas antes de la que
-- sigue; la primera empieza en `p_desde`. Así cada cargo dice en la factura sus propias noches.
create or replace function public._hotel_cargar_noches(p_stay_id uuid, p_desde timestamptz, p_precios numeric[])
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_stay     public.hotel_stays%rowtype;
  v_noches   int := cardinality(p_precios);
  v_cargadas int := 0;
  v_desde    timestamptz := p_desde;
  v_hasta    timestamptz;
begin
  select * into v_stay from public.hotel_stays where id = p_stay_id;
  for i in 1 .. v_noches loop
    continue when p_precios[i + 1] = p_precios[i];
    v_hasta := v_stay.expected_out_at - make_interval(hours => 24 * (v_noches - i));
    -- Con la salida antes del corte (5:00 y 6:00), quien entra a las 5:30 paga una primera noche que ya
    -- terminó. Empieza un día antes, para que las noches sigan en orden al quitar una.
    if v_desde >= v_hasta then
      v_desde := v_hasta - interval '24 hours';
    end if;
    insert into public.hotel_charges
      (company_id, branch_id, stay_id, kind, rate_id, product_id, name, quantity, unit_price, from_at, to_at, created_by)
    select v_stay.company_id, v_stay.branch_id, v_stay.id, 'lodging', r.id, r.product_id, v_stay.rate_name,
           i - v_cargadas, p_precios[i], v_desde, v_hasta, auth.uid()
      from public.hotel_rates r where r.id = v_stay.rate_id;
    v_cargadas := i;
    v_desde := v_hasta;
  end loop;
end;
$$;

revoke all on function public._hotel_precio(uuid, date) from public, anon, authenticated, service_role;
revoke all on function public._hotel_precios(uuid, date, int) from public, anon, authenticated, service_role;
revoke all on function public._hotel_precios_por_venir(uuid, int) from public, anon, authenticated, service_role;
revoke all on function public._hotel_cargar_noches(uuid, timestamptz, numeric[]) from public, anon, authenticated, service_role;

-- -----------------------------------------------------------------------------
-- 3. La cuenta: la definición viva de cada una + los precios por fecha
-- -----------------------------------------------------------------------------

-- `_hotel_antes`: lo nuevo es `from_prices`, el precio de cada noche en orden, solo si la estadía es
-- por noche y sus noches no valen todas lo mismo. Con un solo precio el apunte queda como antes:
-- `from_price` es el de la primera.
do $parche$
begin
  execute replace($def$CREATE OR REPLACE FUNCTION public._hotel_antes(p_stay_id uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select jsonb_strip_nulls(jsonb_build_object(
           'from_rate', s.rate_name,
           'from_price', s.unit_price,
           'from_nights', case s.kind when 'night' then (sum(c.quantity) filter (where c.kind = 'lodging'))::int end,
           'from_hours', case s.kind when 'hours' then
                           (sum(extract(epoch from c.to_at - c.from_at)) filter (where c.kind = 'lodging') / 3600)::int end,
           'from_extra_hours', (sum(c.quantity) filter (where c.kind = 'extra'))::int,
           'from_prices', case when s.kind = 'night'
                                and min(c.unit_price) filter (where c.kind = 'lodging')
                                    <> max(c.unit_price) filter (where c.kind = 'lodging') then
                            (select jsonb_agg(h.unit_price order by h.from_at, h.id)
                               from public.hotel_charges h cross join generate_series(1, h.quantity::int)
                              where h.stay_id = s.id and h.kind = 'lodging' and h.status = 'active') end))
    from public.hotel_stays s
    left join public.hotel_charges c on c.stay_id = s.id and c.status = 'active'
   where s.id = p_stay_id
   group by s.id
$function$$def$, chr(13), '');
end;
$parche$;

-- `_hotel_poner_tarifa`: el precio ya no es uno solo. Por noche, el de cada una (`v_precios`),
-- contadas desde la salida hacia atrás, como los nombres de la factura: quien llega a las 2 de la
-- mañana del 16 paga la noche del 15. Por horas, el del día de calendario de la entrada, también de
-- madrugada. Y el precio deja de estar puesto a mano.
do $parche$
begin
  execute replace($def$CREATE OR REPLACE FUNCTION public._hotel_poner_tarifa(p_stay_id uuid, p_rate public.hotel_rates, p_noches integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_stay    public.hotel_stays%rowtype;
  v_set     public.hotel_settings%rowtype;
  v_salida  time;
  v_out     timestamptz;
  v_precios numeric[];
  v_antes   jsonb := public._hotel_antes(p_stay_id);
begin
  select * into v_stay from public.hotel_stays where id = p_stay_id;
  v_set := public._hotel_ajustes(v_stay.branch_id);
  v_salida := coalesce(p_rate.checkout_time, v_set.checkout_time);
  v_out := public._hotel_salida_prevista(
    p_rate.kind, v_stay.checked_in_at, case p_rate.kind when 'hours' then p_rate.hours else p_noches end,
    v_salida, v_set.night_cutoff);
  -- Una noche vale lo del día en que empieza, contado desde la salida; por horas, lo del día de la
  -- entrada.
  if p_rate.kind = 'hours' then
    v_precios := public._hotel_precios(p_rate.id, (v_stay.checked_in_at at time zone 'America/Santo_Domingo')::date, 1);
  else
    v_precios := public._hotel_precios(p_rate.id, (v_out at time zone 'America/Santo_Domingo')::date - p_noches, p_noches);
  end if;

  update public.hotel_charges
     set status = 'void'
   where stay_id = p_stay_id and status = 'active' and kind in ('lodging', 'extra');
  update public.hotel_stays
     set rate_id = p_rate.id, rate_name = p_rate.name, kind = p_rate.kind, unit_price = v_precios[1], price_fixed = false,
         extra_hour_price = p_rate.extra_hour_price, checkout_time = v_salida, expected_out_at = v_out,
         charges_overtime = case p_rate.kind when 'hours' then v_set.overtime_hourly else v_set.overtime_nightly end
   where id = p_stay_id;
  perform public._hotel_exigir_huesped(p_stay_id);
  -- Por horas es un solo precio, así que también es un solo cargo, de cantidad 1.
  perform public._hotel_cargar_noches(p_stay_id, v_stay.checked_in_at, v_precios);

  -- Con los cargos nuevos ya puestos, `_hotel_antes` dice si las noches no valen todas lo mismo.
  return v_antes || jsonb_build_object('to_rate', p_rate.name, 'to_price', v_precios[1])
         || case p_rate.kind when 'hours' then jsonb_build_object('to_hours', p_rate.hours)
                             else jsonb_build_object('to_nights', p_noches) end
         || jsonb_strip_nulls(jsonb_build_object('to_prices', public._hotel_antes(p_stay_id) -> 'from_prices'));
end;
$function$$def$, chr(13), '');
end;
$parche$;

-- `_hotel_sumar_noches`: cada noche nueva vale lo de su fecha con la tarifa de hoy, o `unit_price`
-- si el precio se puso a mano. Las primeras que valen lo mismo que el último cargo de habitación van
-- a ese cargo, si es de la misma tarifa y nadie lo ha cobrado; las demás, a cargos nuevos.
do $parche$
begin
  execute replace($def$CREATE OR REPLACE FUNCTION public._hotel_sumar_noches(p_stay_id uuid, p_noches integer)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_stay    public.hotel_stays%rowtype;
  v_ultimo  public.hotel_charges%rowtype;
  v_precios numeric[] := public._hotel_precios_por_venir(p_stay_id, p_noches);
  v_pegadas int := 0;
  v_desde   timestamptz;
begin
  select * into v_stay from public.hotel_stays where id = p_stay_id;

  update public.hotel_charges
     set status = 'void'
   where stay_id = p_stay_id and kind = 'extra' and status = 'active' and for_out_at = v_stay.expected_out_at;

  select * into v_ultimo from public.hotel_charges
   where stay_id = p_stay_id and kind = 'lodging' and status = 'active'
   order by from_at desc, created_at desc, id desc
   limit 1;
  if found and v_ultimo.rate_id = v_stay.rate_id and not public._hotel_en_venta(v_ultimo.id) then
    -- Cuántas van antes de la primera que vale otra cosa.
    select coalesce(min(x.n) - 1, p_noches) into v_pegadas
      from unnest(v_precios) with ordinality x(precio, n)
     where x.precio <> v_ultimo.unit_price;
  end if;
  v_desde := v_stay.expected_out_at + make_interval(hours => 24 * v_pegadas);
  if v_pegadas > 0 then
    update public.hotel_charges set quantity = quantity + v_pegadas, to_at = v_desde where id = v_ultimo.id;
  end if;

  update public.hotel_stays
     set expected_out_at = v_stay.expected_out_at + make_interval(hours => 24 * p_noches)
   where id = p_stay_id;
  perform public._hotel_cargar_noches(p_stay_id, v_desde, v_precios[v_pegadas + 1:]);
end;
$function$$def$, chr(13), '');
end;
$parche$;

-- `_hotel_extra`: el tope de las horas ya no es un precio solo, sino el de la noche que pasarían a ser.
-- `p_noches` son los de las noches que vienen, en orden desde la salida; por horas no cuentan. Cada
-- vuelta corre la salida 24 horas, así que nunca pide más noches que días empezados de atraso.
do $parche$
begin
  execute replace($def$CREATE OR REPLACE FUNCTION public._hotel_extra(p_kind text, p_out timestamptz, p_at timestamptz, p_gracia integer, p_extra numeric, p_noches numeric[])
 RETURNS TABLE(nights integer, hours integer)
 LANGUAGE plpgsql
 IMMUTABLE
 SET search_path TO 'public'
AS $function$
declare
  v_out     timestamptz := p_out;
  v_minutos int;
begin
  nights := 0;
  hours := 0;
  if p_extra is not null then
    loop
      v_minutos := floor(extract(epoch from p_at - v_out) / 60);
      exit when v_minutos <= p_gracia;
      hours := ceil(v_minutos / 60.0);
      exit when p_kind <> 'night' or (hours * p_extra < p_noches[nights + 1] and hours < 24);
      nights := nights + 1;
      hours := 0;
      v_out := v_out + interval '24 hours';
    end loop;
  end if;
  return next;
end;
$function$$def$, chr(13), '');
end;
$parche$;
revoke all on function public._hotel_extra(text, timestamptz, timestamptz, integer, numeric, numeric[]) from public, anon, authenticated, service_role;

-- `_hotel_por_contar`: el tope es el precio de las noches que sumaría `_hotel_sumar_noches`, no
-- `unit_price`. Pide una por cada día empezado de atraso, que son las que `_hotel_extra` puede mirar.
do $parche$
begin
  execute replace($def$CREATE OR REPLACE FUNCTION public._hotel_por_contar(p_stay_id uuid)
 RETURNS TABLE(until_at timestamp with time zone, nights integer, counted numeric, hours numeric)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_stay  public.hotel_stays%rowtype;
  v_dias  int := 0;
  v_extra record;
begin
  until_at := now();
  nights := 0;
  counted := 0;
  hours := 0;
  select * into v_stay from public.hotel_stays where id = p_stay_id;
  if v_stay.status = 'in_house' then
    if until_at <= v_stay.hold_until then
      until_at := coalesce(v_stay.hold_at, until_at);
    end if;
    if v_stay.charges_overtime then
      -- Por horas, o sin precio de hora extra, no hay noches que mirar.
      if v_stay.kind = 'night' and v_stay.extra_hour_price is not null then
        v_dias := greatest(ceil(extract(epoch from until_at - v_stay.expected_out_at) / 86400), 0);
      end if;
      select * into v_extra
        from public._hotel_extra(v_stay.kind, v_stay.expected_out_at, until_at,
                                 (public._hotel_ajustes(v_stay.branch_id)).grace_minutes,
                                 v_stay.extra_hour_price, public._hotel_precios_por_venir(p_stay_id, v_dias));
      nights := v_extra.nights;
      counted := public._hotel_horas_contadas(p_stay_id, v_stay.expected_out_at + make_interval(hours => 24 * nights));
      hours := greatest(v_extra.hours - counted, 0);
    end if;
  end if;
  return next;
end;
$function$$def$, chr(13), '');
end;
$parche$;
drop function public._hotel_extra(text, timestamptz, timestamptz, integer, numeric, numeric);

-- `hotel_cambiar_precio`: lo único nuevo es `price_fixed`, que deja el precio fijo para las noches que
-- vengan. Solo lo pone quien puede «anular y perdonar» en esa sucursal; quien no, cambia las noches de
-- ahora, y las que se agreguen valen lo de su fecha. Sin eso, subir un peso la víspera de Navidad dejaba
-- sus noches al precio de un día cualquiera: una rebaja sin permiso, sin motivo y fuera del reporte.
do $parche$
begin
  execute replace($def$CREATE OR REPLACE FUNCTION public.hotel_cambiar_precio(p_stay_id uuid, p_price numeric, p_reason text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_stay    public.hotel_stays%rowtype;
  v_price   numeric := round(p_price, 2);
  v_antes   numeric;
  v_details jsonb;
begin
  v_stay := public._hotel_tomar(p_stay_id, 'hotel', true);
  if v_price is null or v_price = 'NaN' then
    raise exception 'Escribe el precio.';
  end if;
  if v_price < 0 then
    raise exception 'El precio no puede ser negativo.';
  end if;
  if v_price > v_stay.unit_price then
    -- Antes de guardarlo: un precio así tampoco cabe en la columna.
    perform public._hotel_exigir_total(v_price * (
      select sum(quantity) from public.hotel_charges where stay_id = p_stay_id and kind = 'lodging' and status = 'active'));
  end if;

  v_antes := public._hotel_valor(p_stay_id);
  v_details := public._hotel_antes(p_stay_id) || jsonb_build_object('to_price', v_price);
  update public.hotel_charges
     set returned_value = case when unit_price > 0 then round(returned_value * v_price / unit_price, 2) else returned_value end,
         unit_price = v_price
   where stay_id = p_stay_id and kind = 'lodging' and status = 'active';
  update public.hotel_stays
     set unit_price = v_price,
         price_fixed = v_stay.price_fixed or public.hotel_tiene_permiso(v_stay.branch_id, 'hotel-void', 'edit')
   where id = p_stay_id;
  perform public._hotel_correr(p_stay_id);
  perform public._hotel_registrar(p_stay_id, 'change_price', v_antes, p_reason, v_details);
end;
$function$$def$, chr(13), '');
end;
$parche$;

-- -----------------------------------------------------------------------------
-- 4. Las reservas: la definición viva de cada una + cada noche con su precio
-- -----------------------------------------------------------------------------

-- `_hotel_guardar_reserva`: congela el precio de cada noche desde el día de llegada (por horas, el
-- de ese día). Con otra habitación sola se queda el trato entero —precios, nombre de la tarifa y
-- horas—; antes solo se quedaba el precio, y lo demás se volvía a sacar de la tarifa y los ajustes de
-- hoy. La habitación nueva tiene que aceptar la tarifa, y su apartado se mira igual.
do $parche$
begin
  execute replace($def$CREATE OR REPLACE FUNCTION public._hotel_guardar_reserva(p_id uuid, p jsonb)
 RETURNS public.hotel_reservations
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_res     public.hotel_reservations%rowtype;
  v         jsonb := coalesce(p, '{}'::jsonb);
  v_branch  uuid;
  v_company uuid;
  v_set     public.hotel_settings%rowtype;
  v_room    public.hotel_rooms%rowtype;
  v_rate    public.hotel_rates%rowtype;
  v_kind    text;
  v_dia     date;
  v_hora    time;
  v_noches  int;
  v_precio  numeric;
  v_precios numeric[];
  v_llega   timestamptz;
  v_sale    timestamptz;
  v_nombre  text;
  v_people  int;
  v_cliente uuid;
  v_number  int;
  v_trato   boolean;
  v_cambia  boolean;
begin
  if p_id is null then
    v_branch := nullif(v->>'branch_id', '')::uuid;
    select company_id into v_company from public.branches where id = v_branch;
    if v_company is null or not public._hotel_alcance(v_branch, v_company) then
      raise exception 'Sucursal no encontrada.';
    end if;
    if not public.hotel_tiene_permiso(v_branch, 'hotel', 'create') then
      raise exception 'Tu rol no permite reservar.';
    end if;
    if not public.is_module_enabled(v_company, 'hotel', false) then
      raise exception 'El módulo de Hotel está apagado.';
    end if;
  else
    v_res := public._hotel_tomar_reserva(p_id, 'edit');
    v_branch := v_res.branch_id;
    v_company := v_res.company_id;
    v := jsonb_build_object(
           'room_id', v_res.room_id, 'rate_id', v_res.rate_id,
           'day', (v_res.arrives_at at time zone 'America/Santo_Domingo')::date,
           'time', case when v_res.kind = 'hours' then (v_res.arrives_at at time zone 'America/Santo_Domingo')::time end,
           'nights', v_res.nights, 'guest_name', v_res.guest_name, 'guest_phone', v_res.guest_phone,
           'people', v_res.people, 'customer_id', v_res.customer_id, 'notes', v_res.notes)
         || (v - 'branch_id');
  end if;
  v_set := public._hotel_ajustes(v_branch);

  -- Lo que decide las horas. La hora solo cuenta por horas, y las noches solo por noche.
  v_dia := nullif(v->>'day', '')::date;
  select kind into v_kind from public.hotel_rates where id = nullif(v->>'rate_id', '')::uuid;
  v_hora := case when v_kind = 'hours' then nullif(v->>'time', '')::time end;
  v_noches := case when v_kind = 'night' then nullif(v->>'nights', '')::int end;
  -- Otra tarifa u otras fechas son otro trato: precios, nombre y horas de hoy. Otra habitación sola
  -- se vuelve a mirar, con su apartado, pero se queda con el trato que tenía.
  v_trato := p_id is null
    or (nullif(v->>'rate_id', '')::uuid, v_dia, v_hora, v_noches)
       is distinct from (v_res.rate_id, (v_res.arrives_at at time zone 'America/Santo_Domingo')::date,
                         case when v_res.kind = 'hours' then (v_res.arrives_at at time zone 'America/Santo_Domingo')::time end,
                         v_res.nights);
  v_cambia := v_trato or nullif(v->>'room_id', '')::uuid is distinct from v_res.room_id;

  if v_cambia then
    select * into v_room from public.hotel_rooms
     where id = nullif(v->>'room_id', '')::uuid and branch_id = v_branch and is_active;
    if not found then
      raise exception 'Habitación no encontrada.';
    end if;
    -- Por limpiar u ocupada sí se reserva, para más adelante: lo que choca lo dicen los apartados.
    if v_room.out_of_service_reason is not null then
      raise exception 'La habitación % está fuera de servicio.', v_room.name;
    end if;
    v_rate := public._hotel_tarifa(nullif(v->>'rate_id', '')::uuid, v_branch, v_room.type_id, v_noches);
  end if;

  if v_cambia and not v_trato then
    v_rate.name := v_res.rate_name;
    v_rate.hours := v_res.hours;
    v_llega := v_res.arrives_at;
    v_sale := v_res.departs_at;
    v_precio := v_res.unit_price;
    v_precios := v_res.night_prices;
  elsif v_cambia then
    if v_dia is null then
      raise exception 'Escoge el día de llegada.';
    end if;
    if v_rate.kind = 'hours' and v_hora is null then
      raise exception 'Escoge la hora de llegada.';
    end if;

    -- `llegadaYSalida`: por noche, de la hora de entrada del día de llegada a la hora de salida
    -- de la tarifa (o de la sucursal) del día en que sale; por horas, desde la hora de llegada.
    if v_rate.kind = 'night' then
      v_llega := (v_dia + v_set.checkin_time) at time zone 'America/Santo_Domingo';
      v_sale := ((v_dia + v_noches) + coalesce(v_rate.checkout_time, v_set.checkout_time)) at time zone 'America/Santo_Domingo';
      v_precios := public._hotel_precios(v_rate.id, v_dia, v_noches);
      v_precio := v_precios[1];
    else
      v_llega := (v_dia + v_hora) at time zone 'America/Santo_Domingo';
      v_sale := v_llega + make_interval(hours => v_rate.hours);
      v_precio := public._hotel_precio(v_rate.id, v_dia);
    end if;

    -- Una llegada que no cambia no se vuelve a mirar: a quien ya debía llegar se le pueden
    -- cambiar las noches o la habitación.
    if p_id is null or v_llega is distinct from v_res.arrives_at then
      if v_rate.kind = 'night' and v_dia < (now() at time zone 'America/Santo_Domingo')::date then
        raise exception 'La llegada no puede ser antes de hoy.';
      end if;
      if v_rate.kind = 'hours' and v_llega < now() - make_interval(mins => v_set.grace_minutes) then
        raise exception 'La hora de llegada ya pasó.';
      end if;
    end if;
  end if;

  v_nombre := nullif(btrim(v->>'guest_name'), '');
  if v_nombre is null then
    raise exception 'Escribe el nombre de quien reserva.';
  end if;
  v_people := nullif(v->>'people', '')::int;
  if v_people < 1 then
    raise exception 'Las personas tienen que ser al menos una.';
  end if;
  v_cliente := nullif(v->>'customer_id', '')::uuid;
  if v_cliente is distinct from v_res.customer_id then
    perform public._hotel_exigir_cliente(v_cliente, v_company, v_branch);
  end if;

  if p_id is null then
    -- Una reserva a la vez por sucursal: el número no se repite.
    perform pg_advisory_xact_lock(hashtextextended('hotel_reservations:' || v_branch::text, 0));
    select coalesce(max(number), 0) + 1 into v_number from public.hotel_reservations where branch_id = v_branch;
    insert into public.hotel_reservations
      (company_id, branch_id, number, room_id, rate_id, rate_name, kind, nights, hours, arrives_at, departs_at,
       unit_price, night_prices, guest_name, guest_phone, people, customer_id, notes, created_by)
    values
      (v_company, v_branch, v_number, v_room.id, v_rate.id, v_rate.name, v_rate.kind, v_noches,
       case when v_rate.kind = 'hours' then v_rate.hours end, v_llega, v_sale, v_precio, v_precios,
       v_nombre, nullif(btrim(v->>'guest_phone'), ''), v_people, v_cliente, nullif(btrim(v->>'notes'), ''), auth.uid())
    returning * into v_res;
  elsif v_cambia then
    update public.hotel_reservations
       set room_id = v_room.id, rate_id = v_rate.id, rate_name = v_rate.name, kind = v_rate.kind, nights = v_noches,
           hours = case when v_rate.kind = 'hours' then v_rate.hours end, arrives_at = v_llega, departs_at = v_sale,
           unit_price = v_precio, night_prices = v_precios,
           guest_name = v_nombre, guest_phone = nullif(btrim(v->>'guest_phone'), ''),
           people = v_people, customer_id = v_cliente, notes = nullif(btrim(v->>'notes'), ''), updated_at = now()
     where id = p_id
    returning * into v_res;
  else
    update public.hotel_reservations
       set guest_name = v_nombre, guest_phone = nullif(btrim(v->>'guest_phone'), ''), people = v_people,
           customer_id = v_cliente, notes = nullif(btrim(v->>'notes'), ''), updated_at = now()
     where id = p_id
    returning * into v_res;
  end if;
  return v_res;
end;
$function$$def$, chr(13), '');
end;
$parche$;

-- `hotel_entrada_de_reserva`: la entrada carga las noches a los precios de hoy; aquí se cambian por
-- las congeladas que quedan. Quien llega tarde no paga las primeras, y `unit_price` es la primera que
-- paga. Los cargos de hoy se borran en vez de anularse: nacieron en esta misma transacción, nadie los
-- vio, y anulados saldrían en la cuenta como una corrección que nadie hizo. Las noches que se agreguen
-- después ya no son de la reserva: valen lo de su fecha (`price_fixed` queda en falso).
do $parche$
begin
  execute replace($def$CREATE OR REPLACE FUNCTION public.hotel_entrada_de_reserva(p_id uuid, p_guest jsonb, p_customer_id uuid, p_notes text)
 RETURNS public.hotel_stays
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_res     public.hotel_reservations%rowtype;
  v_set     public.hotel_settings%rowtype;
  v_ahora   timestamp := now() at time zone 'America/Santo_Domingo';
  v_llega   timestamp;
  v_base    date;
  v_sale    date;
  v_hora    text;
  v_noches  int;
  v_precios numeric[];
  v_stay    public.hotel_stays%rowtype;
begin
  v_res := public._hotel_tomar_reserva(p_id, 'create');
  v_set := public._hotel_ajustes(v_res.branch_id);
  v_llega := v_res.arrives_at at time zone 'America/Santo_Domingo';

  if v_res.kind = 'night' then
    v_base := v_ahora::date - case when v_ahora::time < v_set.night_cutoff then 1 else 0 end;
    v_sale := (v_res.departs_at at time zone 'America/Santo_Domingo')::date;
    if v_base < v_llega::date then
      raise exception 'Esta reserva es para el %', public._hotel_fecha(v_llega::date);
    end if;
    if v_base >= v_sale then
      raise exception 'Esta reserva ya pasó.';
    end if;
    v_noches := v_sale - v_base;
  else
    if now() < v_res.arrives_at - make_interval(mins => v_set.grace_minutes) then
      if v_ahora::date = v_llega::date then
        v_hora := public._hotel_hora(v_res.arrives_at);
        raise exception 'Esta reserva es para % %', case when v_hora like '1:%' then 'la' else 'las' end, v_hora;
      end if;
      raise exception 'Esta reserva es para el %', public._hotel_fecha(v_llega::date);
    end if;
    if now() >= v_res.departs_at then
      raise exception 'Esta reserva ya pasó.';
    end if;
  end if;

  -- Primero la habitación, en el mismo orden que una entrada sin reserva (`hotel_dar_entrada`):
  -- si no, la otra espera el apartado que esta suelta y esta espera la habitación de la otra.
  perform 1 from public.hotel_rooms where id = v_res.room_id for update;
  -- La reserva suelta su apartado antes de que la estadía tome el suyo.
  update public.hotel_reservations set status = 'checked_in', updated_at = now() where id = p_id;
  v_stay := public.hotel_dar_entrada(v_res.branch_id, v_res.room_id, v_res.rate_id, v_noches,
                                     p_guest, coalesce(p_customer_id, v_res.customer_id), p_notes);
  -- Los precios congelados al reservar, en vez de los de hoy. La forma es la de la estadía: una
  -- tarifa que era por noche pudo pasar a ser por horas.
  if v_stay.kind = 'night' then
    -- Sin los de cada noche, todas al precio de la reserva. De ellos, los de las noches que quedan.
    v_precios := coalesce(v_res.night_prices, array_fill(v_res.unit_price, array[v_res.nights]));
    v_precios := v_precios[v_res.nights - v_noches + 1:];
    delete from public.hotel_charges where stay_id = v_stay.id and kind = 'lodging';
    update public.hotel_stays set unit_price = v_precios[1] where id = v_stay.id;
    perform public._hotel_cargar_noches(v_stay.id, v_stay.checked_in_at, v_precios);
  else
    update public.hotel_stays set unit_price = v_res.unit_price where id = v_stay.id;
    update public.hotel_charges set unit_price = v_res.unit_price
     where stay_id = v_stay.id and kind = 'lodging' and status = 'active';
  end if;
  perform public._hotel_exigir_total(public._hotel_valor(v_stay.id));
  update public.hotel_reservations set stay_id = v_stay.id where id = p_id;

  select * into v_stay from public.hotel_stays where id = v_stay.id;
  return v_stay;
end;
$function$$def$, chr(13), '');
end;
$parche$;

-- -----------------------------------------------------------------------------
-- 5. El mapa: la definición viva + el precio de las noches que sumaría el reloj
-- -----------------------------------------------------------------------------
do $parche$
begin
  execute replace($def$CREATE OR REPLACE FUNCTION public.hotel_saldos(p_branch_id uuid)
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
       and exists (select 1 from public.sales v where v.hotel_stay_id = s.id and v.cancelled_at is not null)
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
$function$$def$, chr(13), '');
end;
$parche$;

-- -----------------------------------------------------------------------------
-- 6. RPC: guardar y quitar un precio por fecha
-- -----------------------------------------------------------------------------

-- Claves de `p`: id, rate_id, weekdays (0 es domingo) o starts_on y ends_on (las dos incluidas), price
-- y label. Con `id` actualiza: la clave que no viene deja lo que tenía y un null lo quita, así que para
-- pasar una regla de días a fechas se mandan los días en null. La tarifa de una regla no cambia. Lo que
-- ya se cargó o se reservó no se toca. Que no se pise con otra lo cuida el trigger de la tabla.
--
-- security definer porque nadie escribe la tabla directo: por eso comprueba aquí el alcance y el
-- permiso, como `hotel_guardar_tarifa`.
create or replace function public.hotel_guardar_precio_por_fecha(p jsonb)
returns public.hotel_rate_prices
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id    uuid := nullif(p->>'id', '')::uuid;
  v_regla public.hotel_rate_prices%rowtype;
  v_rate  public.hotel_rates%rowtype;
  v       jsonb := p;
  v_dias  jsonb;
  v_desde date;
  v_hasta date;
  v_price numeric;
  v_label text;
begin
  if v_id is not null then
    select * into v_regla from public.hotel_rate_prices where id = v_id for update;
    if not found or not public._hotel_alcance(v_regla.branch_id, v_regla.company_id) then
      raise exception 'Precio por fecha no encontrado.';
    end if;
    v := to_jsonb(v_regla) || p;
  end if;
  select * into v_rate from public.hotel_rates where id = nullif(v->>'rate_id', '')::uuid;
  if not found or not public._hotel_alcance(v_rate.branch_id, v_rate.company_id) then
    raise exception 'Tarifa no encontrada.';
  end if;
  if not public.hotel_tiene_permiso(v_rate.branch_id, 'hotel-config', 'edit') then
    raise exception 'Tu rol no permite configurar el hotel.';
  end if;
  if v_rate.id <> v_regla.rate_id then
    raise exception 'Ese precio es de otra tarifa.';
  end if;

  v_dias  := nullif(nullif(v->'weekdays', 'null'), '[]');
  v_desde := nullif(v->>'starts_on', '')::date;
  v_hasta := nullif(v->>'ends_on', '')::date;
  v_price := round(nullif(v->>'price', '')::numeric, 2);
  v_label := nullif(btrim(v->>'label'), '');

  if v_dias is null and v_desde is null and v_hasta is null then
    raise exception 'Escoge los días de la semana o las fechas.';
  end if;
  if v_dias is not null and (v_desde is not null or v_hasta is not null) then
    raise exception 'Escoge días de la semana o fechas, no las dos cosas.';
  end if;
  if jsonb_typeof(v_dias) <> 'array' or not v_dias <@ '[0, 1, 2, 3, 4, 5, 6]' then
    raise exception 'Los días de la semana van de 0 (domingo) a 6 (sábado).';
  end if;
  if v_dias is null and (v_desde is null or v_hasta is null) then
    raise exception 'Escoge la fecha inicial y la final.';
  end if;
  if v_hasta < v_desde then
    raise exception 'La fecha final no puede ser antes de la inicial.';
  end if;
  if v_price is null or v_price = 'NaN' then
    raise exception 'Escribe el precio.';
  end if;
  if v_price < 0 then
    raise exception 'El precio no puede ser negativo.';
  end if;
  perform public._hotel_exigir_total(v_price);

  if v_id is null then
    insert into public.hotel_rate_prices (company_id, branch_id, rate_id, weekdays, starts_on, ends_on, price, label)
    values (v_rate.company_id, v_rate.branch_id, v_rate.id,
            case when v_dias is not null then array(select d::numeric::smallint from jsonb_array_elements_text(v_dias) d) end,
            v_desde, v_hasta, v_price, v_label)
    returning * into v_regla;
  else
    update public.hotel_rate_prices
       set weekdays = case when v_dias is not null then array(select d::numeric::smallint from jsonb_array_elements_text(v_dias) d) end,
           starts_on = v_desde, ends_on = v_hasta, price = v_price, label = v_label
     where id = v_id
    returning * into v_regla;
  end if;
  return v_regla;
end;
$$;

-- La borra: lo que ya se cargó o se reservó tiene su precio aparte.
create or replace function public.hotel_quitar_precio_por_fecha(p_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_regla public.hotel_rate_prices%rowtype;
begin
  select * into v_regla from public.hotel_rate_prices where id = p_id for update;
  if not found or not public._hotel_alcance(v_regla.branch_id, v_regla.company_id) then
    raise exception 'Precio por fecha no encontrado.';
  end if;
  if not public.hotel_tiene_permiso(v_regla.branch_id, 'hotel-config', 'edit') then
    raise exception 'Tu rol no permite configurar el hotel.';
  end if;
  delete from public.hotel_rate_prices where id = p_id;
end;
$$;

revoke all on function public.hotel_guardar_precio_por_fecha(jsonb) from public, anon, authenticated;
revoke all on function public.hotel_quitar_precio_por_fecha(uuid) from public, anon, authenticated;
grant execute on function public.hotel_guardar_precio_por_fecha(jsonb) to authenticated, service_role;
grant execute on function public.hotel_quitar_precio_por_fecha(uuid) to authenticated, service_role;

-- -----------------------------------------------------------------------------
-- 7. Huellas después: las nueve rehechas y las que no cambian
-- -----------------------------------------------------------------------------
do $$
declare
  v_malas text;
begin
  select string_agg(format('%s (md5 %s)', t.firma, md5(pg_get_functiondef(t.firma::regprocedure))), ', ') into v_malas
    from (values
      ('public._hotel_antes(uuid)', 'badb2a307a78be39ebe9ffd101f7827f'),
      ('public._hotel_poner_tarifa(uuid, public.hotel_rates, integer)', 'e63175bef345aadfd3d3c68064110e6f'),
      ('public._hotel_sumar_noches(uuid, integer)', 'f59a73cbd6294d2a4f6651611d60821b'),
      ('public._hotel_extra(text, timestamptz, timestamptz, integer, numeric, numeric[])', 'fe3d931586d36796451d23e528152180'),
      ('public._hotel_por_contar(uuid)', 'ff961af3940cd37bacd87b11e874d641'),
      ('public.hotel_cambiar_precio(uuid, numeric, text)', 'dc464181f27403311a9f76d0889b335a'),
      ('public._hotel_guardar_reserva(uuid, jsonb)', '0e43d7992d3de9bbcb3ff1050f7aeb56'),
      ('public.hotel_entrada_de_reserva(uuid, jsonb, uuid, text)', '35bb91614450c8ed32e24370c61609f6'),
      ('public.hotel_saldos(uuid)', 'bc212ce791144be1ad91c2a0afd962af'),
      ('public._hotel_correr(uuid)', '2250f9bcd2f2c5119293b17487132d45'),
      ('public.create_sale_with_items(jsonb, jsonb)', '242383f31d051c38bc0fd5a17293c51e'),
      ('public.decrement_product_stock_for_sale_item()', 'f54ce4ed07a5c2b2675d36b18560304e')
    ) t(firma, huella)
   where md5(pg_get_functiondef(t.firma::regprocedure)) <> t.huella;
  if v_malas is not null then
    raise exception 'No quedaron como se esperaba: %.', v_malas;
  end if;
end;
$$;
