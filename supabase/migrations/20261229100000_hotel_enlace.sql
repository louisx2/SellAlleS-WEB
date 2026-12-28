set local lock_timeout = '5s';

-- =============================================================================
-- Hotel (entrega 4): el enlace de reservas.
-- Diseño: docs/superpowers/specs/2026-12-15-hotel-design.md (§5.8 y §8)
-- Plan:   docs/superpowers/plans/2026-12-24-hotel-entrega-4.md (Task 2)
--
-- Lo que hace:
--   1. Cada sucursal tiene un código de 14 letras y números y un interruptor, apagado de fábrica. Cada
--      tarifa dice si sale en el enlace, y cada tipo lleva hasta 6 fotos.
--   2. Con el código, quien no tiene sesión ve qué hay libre, pide una reserva y mira lo que pidió desde
--      ese aparato: cuatro RPC, todas detrás de `_hotel_enlace`.
--   3. La petición es una reserva `requested`: sin habitación, sin apartar nada y sin cargo de depósito.
--      Guarda los precios y el depósito del momento de enviarla.
--   4. Recepción la confirma con una habitación (`_hotel_guardar_reserva`, la misma de reservar: precios,
--      horas y depósito de hoy) o la rechaza con motivo.
--
-- Lo que se enseña libre y lo que se acepta salen de `_hotel_enlace_opciones`. Por el enlace no sale
-- ninguna habitación, ni cuántas quedan, ni nada de otro aparato.
--
-- Los textos de las fechas y los datos, el teléfono limpio y las claves de los jsonb son los de
-- src/lib/hotel-enlace.ts; «vencida» es la de `estadoDeReserva` (src/lib/hotel-reservas.ts). Si cambias
-- uno, cambia el otro.
--
-- Se rehacen dos funciones desde su definición VIVA, con huella antes y después:
-- `_hotel_guardar_reserva`, que gana un parámetro (se borra la de dos y se crea la de tres; quienes la
-- llaman con dos no cambian), y `hotel_guardar_tarifa`. Su texto se ejecuta sin retornos de carro, para
-- que quede igual aunque el archivo venga con CRLF. Ni la venta ni la anulación se tocan.
--
-- Candados: pedir toma el del número de reserva de la sucursal antes de mirar la repetida y los topes, para
-- que aguanten envíos a la vez. Confirmar y rechazar bloquean la petición; quién se queda con la última
-- habitación lo deciden los apartados, como siempre.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 0. Huellas de las dos funciones que se rehacen y de las que tienen que seguir igual
-- -----------------------------------------------------------------------------
do $$
declare
  v_cambiadas text;
begin
  select string_agg(format('%s (md5 %s)', t.firma, md5(pg_get_functiondef(t.firma::regprocedure))), ', ') into v_cambiadas
    from (values
      ('public._hotel_guardar_reserva(uuid, jsonb)', '1c72eeb4172485361ce6ef458795a565'),
      ('public.hotel_guardar_tarifa(jsonb)', '00b60ad163766961849afe82aea9a2de'),
      ('public.create_sale_with_items(jsonb, jsonb)', '242383f31d051c38bc0fd5a17293c51e'),
      ('public.annul_sale(uuid, text, text)', '3dc379207595c59819d040dd9d83d3ac'),
      ('public._hotel_ajustes(uuid)', '9a7af1d09123038049ef2de0b027be97'),
      ('public._hotel_tomar_reserva(uuid, text)', '976bf64bdb457b883a08c33aefdc86b5')
    ) t(firma, huella)
   where md5(pg_get_functiondef(t.firma::regprocedure)) <> t.huella;
  if v_cambiadas is not null then
    raise exception 'Cambiaron desde que se escribió esta migración: %. Revísalas antes de aplicar.', v_cambiadas;
  end if;
end;
$$;

-- -----------------------------------------------------------------------------
-- 1. El código y las columnas
-- -----------------------------------------------------------------------------

-- El alfabeto de `restaurante_codigo_qr`, con 14 caracteres. Los bytes 6 y 8 del uuid no son al azar del
-- todo (llevan su versión y su variante): se saltan.
create or replace function public.hotel_codigo_enlace()
returns text
language plpgsql
volatile
set search_path = public
as $$
declare
  v_alfabeto constant text := '23456789abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ';
  v_bytes  bytea := decode(replace(gen_random_uuid()::text, '-', ''), 'hex');
  v_codigo text := '';
  i        int;
begin
  foreach i in array array[0, 1, 2, 3, 4, 5, 7, 9, 10, 11, 12, 13, 14, 15] loop
    v_codigo := v_codigo || substr(v_alfabeto, (get_byte(v_bytes, i) % 56) + 1, 1);
  end loop;
  return v_codigo;
end;
$$;
revoke all on function public.hotel_codigo_enlace() from public, anon, authenticated;
-- La app inserta los ajustes de la sucursal, y el código es el valor por defecto de su columna.
grant execute on function public.hotel_codigo_enlace() to authenticated, service_role;

-- Ninguna tabla nueva: los permisos y las políticas de cada una ya cubren sus columnas nuevas. Las
-- sucursales que ya tienen ajustes reciben su código aquí (el default volátil se evalúa fila por fila).
alter table public.hotel_settings
  add column link_enabled boolean not null default false,
  add column link_code text not null default public.hotel_codigo_enlace(),
  add constraint hotel_settings_link_code_uq unique (link_code),
  add constraint hotel_settings_link_code_format
    check (link_code ~ '^[23456789abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ]{14}$');

alter table public.hotel_room_types
  add column photos text[] not null default '{}',
  add constraint hotel_room_types_photos_max check (cardinality(photos) <= 6);

-- «Sale en el enlace»: para esconder una tarifa que es solo de recepción.
alter table public.hotel_rates add column on_link boolean not null default true;

-- El aparato desde donde se pidió; null, la hizo recepción. Una petición rechazada nunca tuvo habitación.
alter table public.hotel_reservations
  add column link_device text check (link_device ~ '^[A-Za-z0-9-]{16,64}$'),
  drop constraint hotel_reservations_habitacion,
  add constraint hotel_reservations_habitacion check (status in ('requested', 'rejected') or room_id is not null);
create index hotel_reservations_link_idx on public.hotel_reservations(branch_id, created_at) where link_device is not null;

-- -----------------------------------------------------------------------------
-- 2. Piezas internas
-- -----------------------------------------------------------------------------

-- Lo que manda el cliente puede ser cualquier cosa: solo vale un texto. Recortado; vacío es null.
create or replace function public._hotel_texto(p jsonb, p_clave text)
returns text
language sql
immutable
set search_path = public
as $$
  select case when jsonb_typeof(p -> p_clave) = 'string' then nullif(btrim(p ->> p_clave, E' \t\r\n'), '') end
$$;

-- El entero escrito, de 1 a `p_maximo`; si no, null.
create or replace function public._hotel_entero(p_texto text, p_maximo int)
returns int
language sql
immutable
set search_path = public
as $$
  select case when x.n between 1 and p_maximo then x.n end
    from (select case when btrim(p_texto) ~ '^[0-9]{1,9}$' then btrim(p_texto)::int end as n) x
$$;

-- `telefonoLimpio`: solo los dígitos, sin el 1 de delante de los 11; null si no quedan de 10 a 15.
create or replace function public._hotel_telefono_limpio(p_telefono text)
returns text
language sql
immutable
set search_path = public
as $$
  select case when length(x.n) between 10 and 15 then x.n end
    from (select regexp_replace(regexp_replace(p_telefono, '[^0-9]', '', 'g'), '^1([0-9]{10})$', '\1') as n) x
$$;

-- El depósito que pide la sucursal por una estadía con esos precios (`depositoSugerido`); null, ninguno.
create or replace function public._hotel_deposito_de(p_set public.hotel_settings, p_precios numeric[])
returns numeric
language sql
immutable
set search_path = public
as $$
  select case p_set.deposit_mode
           when 'first_night' then nullif(p_precios[1], 0)
           when 'percent' then
             nullif(round((select sum(precio) from unnest(p_precios) precio) * p_set.deposit_percent / 100, 2), 0)
         end
$$;

-- La petición que ya no se puede confirmar sin cambiarle las fechas: por noche, cuando pasó el día de
-- llegada; por horas, cuando pasó su hora más los minutos de gracia.
create or replace function public._hotel_peticion_vencida(p_res public.hotel_reservations, p_gracia int)
returns boolean
language sql
stable
set search_path = public
as $$
  select case when p_res.kind = 'night'
              then (p_res.arrives_at at time zone 'America/Santo_Domingo')::date < (now() at time zone 'America/Santo_Domingo')::date
              else p_res.arrives_at < now() - make_interval(mins => p_gracia) end
$$;

-- La puerta de las cuatro públicas: los ajustes de la sucursal del código. Un código que no existe y uno
-- apagado dicen lo mismo.
create or replace function public._hotel_enlace(p_codigo text)
returns public.hotel_settings
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_set public.hotel_settings%rowtype;
begin
  select * into v_set from public.hotel_settings where link_code = p_codigo and link_enabled;
  if not found
     or not public.is_module_enabled(v_set.company_id, 'hotel', false)
     or public.empresa_suspendida(v_set.company_id)
     or not exists (select 1 from public.branches b where b.id = v_set.branch_id and b.is_active) then
    raise exception 'Este enlace no está activo.';
  end if;
  return v_set;
end;
$$;

-- Las tarifas que el enlace ofrece hoy.
create or replace function public._hotel_enlace_tarifas(p_set public.hotel_settings)
returns setof public.hotel_rates
language sql
stable
security definer
set search_path = public
as $$
  select r.*
    from public.hotel_rates r
    join public.hotel_room_types t on t.id = r.room_type_id
   where r.branch_id = p_set.branch_id and r.is_active and r.on_link and t.is_active
     and case r.kind when 'night' then p_set.rents_nightly else p_set.rents_hourly end
$$;

-- Lo que se busca (`p`: forma, dia, noches u hora), revisado, y una fila por cada tarifa que se ofrece de
-- esa forma, con sus horas, precios y depósito como los dejaría `_hotel_guardar_reserva`. `libre`: queda una
-- habitación del tipo que se pueda usar y sin ningún apartado en ese rato.
create or replace function public._hotel_enlace_opciones(p_set public.hotel_settings, p jsonb)
returns table (tipo uuid, tarifa uuid, llega timestamptz, sale timestamptz, precios numeric[], deposito numeric, libre boolean)
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_hoy    date := (now() at time zone 'America/Santo_Domingo')::date;
  v_forma  text := public._hotel_texto(p, 'forma');
  v_texto  text := public._hotel_texto(p, 'dia');
  v_dia    date;
  v_noches int;
  v_hora   time;
begin
  begin
    v_dia := case when v_texto ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then v_texto::date end;
  exception when datetime_field_overflow or invalid_datetime_format then
    -- Un día que no está en el calendario.
    v_dia := null;
  end;
  if v_dia is null then
    raise exception 'Escoge el día de llegada.';
  elsif v_dia < v_hoy then
    raise exception 'La llegada no puede ser antes de hoy.';
  elsif v_dia > v_hoy + 365 then
    raise exception 'Solo se puede pedir hasta un año antes.';
  end if;

  if v_forma = 'night' then
    v_noches := public._hotel_entero(p ->> 'noches', 30);
    if v_noches is null then
      raise exception 'Escribe cuántas noches: de 1 a 30.';
    end if;
  elsif v_forma = 'hours' then
    v_texto := public._hotel_texto(p, 'hora');
    v_hora := case when v_texto ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' then v_texto::time end;
    if v_hora is null then
      raise exception 'Escoge la hora de llegada.';
    end if;
    if (v_dia + v_hora) at time zone 'America/Santo_Domingo' < now() - make_interval(mins => p_set.grace_minutes) then
      raise exception 'La hora de llegada ya pasó.';
    end if;
  end if;

  return query
  select r.room_type_id, r.id, x.llega, x.sale, x.precios, public._hotel_deposito_de(p_set, x.precios),
         exists (
           select 1 from public.hotel_rooms h
            where h.type_id = r.room_type_id and h.is_active and h.out_of_service_reason is null
              and not exists (
                select 1 from public.hotel_room_holds a
                 where a.room_id = h.id
                   and a.during && tstzrange(date_trunc('minute', x.llega), date_trunc('minute', x.sale))))
    from public._hotel_enlace_tarifas(p_set) r
    cross join lateral (
      select (v_dia + p_set.checkin_time) at time zone 'America/Santo_Domingo' as llega,
             ((v_dia + v_noches) + coalesce(r.checkout_time, p_set.checkout_time)) at time zone 'America/Santo_Domingo' as sale,
             public._hotel_precios(r.id, v_dia, v_noches) as precios
       where r.kind = 'night'
      union all
      select (v_dia + v_hora) at time zone 'America/Santo_Domingo',
             (v_dia + v_hora) at time zone 'America/Santo_Domingo' + make_interval(hours => r.hours),
             array[public._hotel_precio(r.id, v_dia)]
       where r.kind = 'hours') x
   where r.kind = v_forma;
end;
$$;

-- Lo primero al responder una petición: lo mismo que mira `_hotel_tomar_reserva`, y que siga por confirmar.
create or replace function public._hotel_tomar_peticion(p_id uuid)
returns public.hotel_reservations
language plpgsql
security definer
set search_path = public
as $$
declare
  v_res public.hotel_reservations%rowtype;
begin
  select * into v_res from public.hotel_reservations where id = p_id;
  if not found or not public._hotel_alcance(v_res.branch_id, v_res.company_id) then
    raise exception 'Reserva no encontrada.';
  end if;
  if not public.hotel_tiene_permiso(v_res.branch_id, 'hotel', 'edit') then
    raise exception 'Tu rol no permite cambiar reservas.';
  end if;
  if not public.is_module_enabled(v_res.company_id, 'hotel', false) then
    raise exception 'El módulo de Hotel está apagado.';
  end if;

  -- Se vuelve a leer con candado: pudo responderla otro mientras tanto.
  select * into v_res from public.hotel_reservations where id = p_id for update;
  if v_res.status = 'rejected' then
    raise exception 'Esta petición se rechazó.';
  elsif v_res.status = 'cancelled' then
    raise exception 'Esta reserva está cancelada.';
  elsif v_res.status <> 'requested' then
    raise exception 'Esta petición ya se confirmó.';
  end if;
  return v_res;
end;
$$;

revoke all on function public._hotel_texto(jsonb, text) from public, anon, authenticated, service_role;
revoke all on function public._hotel_entero(text, int) from public, anon, authenticated, service_role;
revoke all on function public._hotel_telefono_limpio(text) from public, anon, authenticated, service_role;
revoke all on function public._hotel_deposito_de(public.hotel_settings, numeric[]) from public, anon, authenticated, service_role;
revoke all on function public._hotel_peticion_vencida(public.hotel_reservations, int) from public, anon, authenticated, service_role;
revoke all on function public._hotel_enlace(text) from public, anon, authenticated, service_role;
revoke all on function public._hotel_enlace_tarifas(public.hotel_settings) from public, anon, authenticated, service_role;
revoke all on function public._hotel_enlace_opciones(public.hotel_settings, jsonb) from public, anon, authenticated, service_role;
revoke all on function public._hotel_tomar_peticion(uuid) from public, anon, authenticated, service_role;

-- -----------------------------------------------------------------------------
-- 3. Reservar y guardar una tarifa: la definición viva de cada una + el enlace
-- -----------------------------------------------------------------------------

-- `_hotel_guardar_reserva`: lo nuevo es `p_confirmar`. Parte de la petición y de lo que mande recepción, y es
-- siempre un trato de hoy: tarifa, horas, precios y depósito, con la llegada vuelta a mirar. La regla del
-- depósito sale a `_hotel_deposito_de`, que también usa el enlace.
drop function public._hotel_guardar_reserva(uuid, jsonb);
do $parche$
begin
  execute replace($def$CREATE OR REPLACE FUNCTION public._hotel_guardar_reserva(p_id uuid, p jsonb, p_confirmar boolean DEFAULT false)
 RETURNS hotel_reservations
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
  if p_id is null and not p_confirmar then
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
    if p_confirmar then
      v_res := public._hotel_tomar_peticion(p_id);
    else
      v_res := public._hotel_tomar_reserva(p_id, 'edit');
    end if;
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
  -- se vuelve a mirar, con su apartado, pero se queda con el trato que tenía. Confirmar una petición
  -- es siempre un trato de hoy: lo que guardaba es de cuando se envió.
  v_trato := p_id is null or p_confirmar
    or (nullif(v->>'rate_id', '')::uuid, v_dia, v_hora, v_noches)
       is distinct from (v_res.rate_id, (v_res.arrives_at at time zone 'America/Santo_Domingo')::date,
                         case when v_res.kind = 'hours' then (v_res.arrives_at at time zone 'America/Santo_Domingo')::time end,
                         v_res.nights);
  v_cambia := v_trato or nullif(v->>'room_id', '')::uuid is distinct from v_res.room_id;

  if p_confirmar and nullif(v->>'room_id', '') is null then
    raise exception 'Escoge la habitación.';
  end if;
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
    if p_id is null or p_confirmar or v_llega is distinct from v_res.arrives_at then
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
           people = v_people, customer_id = v_cliente, notes = nullif(btrim(v->>'notes'), ''), updated_at = now(),
           -- Al confirmar: quién fue, y sin el depósito que traía la petición; el de hoy se pone abajo.
           status = 'confirmed',
           created_by = case when p_confirmar then auth.uid() else created_by end,
           deposit_amount = case when not p_confirmar then deposit_amount end
     where id = p_id
    returning * into v_res;
  else
    update public.hotel_reservations
       set guest_name = v_nombre, guest_phone = nullif(btrim(v->>'guest_phone'), ''), people = v_people,
           customer_id = v_cliente, notes = nullif(btrim(v->>'notes'), ''), updated_at = now()
     where id = p_id
    returning * into v_res;
  end if;

  -- El depósito. Al reservar o confirmar, el que pide la sucursal si no dicen otro (`deposit`; null es ninguno). Al
  -- editar, el que digan, y sin decir nada, el mismo: se vuelve a poner porque la tarifa o lo que vale
  -- la habitación pudieron cambiar. Uno ya cobrado no cambia: está en su venta.
  if public._hotel_deposito_cobrado(v_res.id) <= 0 then
    v_res := public._hotel_poner_deposito(v_res.id, case
      when v ? 'deposit' then nullif(v->>'deposit', '')::numeric
      when p_id is not null and not p_confirmar then v_res.deposit_amount
      else public._hotel_deposito_de(v_set, coalesce(v_res.night_prices, array[v_res.unit_price]))
    end);
  end if;
  return v_res;
end;
$function$$def$, chr(13), '');
end;
$parche$;
revoke all on function public._hotel_guardar_reserva(uuid, jsonb, boolean) from public, anon, authenticated, service_role;

-- `hotel_guardar_tarifa`: lo nuevo es `on_link`; sin mandarlo se queda como estaba, y una nueva sale.
do $parche$
begin
  execute replace($def$CREATE OR REPLACE FUNCTION public.hotel_guardar_tarifa(p jsonb)
 RETURNS hotel_rates
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_id       uuid := nullif(p->>'id', '')::uuid;
  v_rate     public.hotel_rates%rowtype;
  v_type     public.hotel_room_types%rowtype;
  v_base     jsonb;
  v          jsonb;
  v_name     text;
  v_kind     text;
  v_price    numeric;
  v_hours    integer;
  v_extra    numeric;
  v_checkout time;
  v_itbis    boolean;
  v_active   boolean;
  v_link     boolean;
  v_position integer;
  v_prod     uuid;
  v_categ    uuid;
begin
  if v_id is not null then
    -- Con candado desde la primera lectura: de aquí salen el tipo y lo que no venga en `p`.
    select * into v_rate from public.hotel_rates where id = v_id for update;
    if not found or not public._hotel_alcance(v_rate.branch_id, v_rate.company_id) then
      raise exception 'Tarifa no encontrada.';
    end if;
  end if;

  select * into v_type from public.hotel_room_types
   where id = coalesce(nullif(p->>'room_type_id', '')::uuid, v_rate.room_type_id);
  if not found or not public._hotel_alcance(v_type.branch_id, v_type.company_id) then
    raise exception 'Tipo de habitación no encontrado.';
  end if;
  if v_type.branch_id <> v_rate.branch_id then
    raise exception 'Ese tipo de habitación es de otra sucursal.';
  end if;
  if not public.hotel_tiene_permiso(v_type.branch_id, 'hotel-config', 'edit') then
    raise exception 'Tu rol no permite configurar el hotel.';
  end if;

  -- Los datos: los de fábrica o los que ya tenía, y encima lo que viene.
  if v_id is null then
    v_base := '{"itbis": true, "is_active": true, "position": 0, "on_link": true}';
  else
    select to_jsonb(v_rate) || jsonb_build_object('itbis', pr.itbis) into v_base
      from public.products pr where pr.id = v_rate.product_id for update;
  end if;
  v := v_base || p;

  v_name     := btrim(coalesce(v->>'name', ''));
  v_kind     := v->>'kind';
  v_price    := round(nullif(v->>'price', '')::numeric, 2);
  v_extra    := round(nullif(v->>'extra_hour_price', '')::numeric, 2);
  v_itbis    := coalesce(v->>'itbis', v_base->>'itbis')::boolean;
  v_active   := coalesce(v->>'is_active', v_base->>'is_active')::boolean;
  v_position := coalesce(v->>'position', v_base->>'position')::integer;
  v_link     := coalesce(v->>'on_link', v_base->>'on_link')::boolean;
  -- Cada forma lleva lo suyo: las horas, por horas; la hora de salida propia, por noche.
  v_hours    := case when v_kind = 'hours' then nullif(v->>'hours', '')::integer end;
  v_checkout := case when v_kind = 'night' then nullif(v->>'checkout_time', '')::time end;

  if v_name = '' then
    raise exception 'Escribe el nombre de la tarifa.';
  end if;
  if v_kind is null or v_kind not in ('night', 'hours') then
    raise exception 'Escoge si la tarifa es por noche o por horas.';
  end if;
  if v_price is null then
    raise exception 'Escribe el precio de la tarifa.';
  end if;
  if v_price < 0 then
    raise exception 'El precio no puede ser negativo.';
  end if;
  if v_kind = 'hours' and coalesce(v_hours, 0) <= 0 then
    raise exception 'Escribe cuántas horas dura la tarifa.';
  end if;
  if v_extra <= 0 then
    raise exception 'El precio por hora extra tiene que ser mayor que cero. Déjalo vacío si no lleva.';
  end if;

  if v_id is null then
    select c.id into v_categ from public.product_categories c
     where c.branch_id = v_type.branch_id and lower(btrim(c.name)) = 'hospedaje'
     order by c.created_at, c.id
     limit 1;
    insert into public.products
      (company_id, branch_id, category_id, name, price, cost, itbis, stock, tracks_stock, es_servicio, unit, is_active)
    values
      (v_type.company_id, v_type.branch_id, v_categ, v_type.name || ' · ' || v_name, v_price, 0, v_itbis, 0, false, true, 'und', v_active)
    returning id into v_prod;

    insert into public.hotel_rates
      (company_id, branch_id, room_type_id, product_id, name, kind, price, hours, extra_hour_price, checkout_time, is_active, position, on_link)
    values
      (v_type.company_id, v_type.branch_id, v_type.id, v_prod, v_name, v_kind, v_price, v_hours, v_extra, v_checkout, v_active, v_position, v_link)
    returning * into v_rate;
  else
    update public.products
       set name = v_type.name || ' · ' || v_name, price = v_price, itbis = v_itbis,
           tracks_stock = false, es_servicio = true, is_active = v_active
     where id = v_rate.product_id;

    update public.hotel_rates
       set room_type_id = v_type.id, name = v_name, kind = v_kind, price = v_price, hours = v_hours,
           extra_hour_price = v_extra, checkout_time = v_checkout, is_active = v_active, position = v_position, on_link = v_link
     where id = v_id
    returning * into v_rate;
  end if;

  return v_rate;
end;
$function$$def$, chr(13), '');
end;
$parche$;

-- -----------------------------------------------------------------------------
-- 4. Las cuatro públicas: las llama el cliente, sin sesión
-- -----------------------------------------------------------------------------

-- El hotel (`HotelDelEnlace`). Una forma se ofrece si tiene al menos una tarifa que pedir. El 10 % «incluido»
-- solo se puede sacar de un precio que ya trae el ITBIS: sin eso va como «no».
create or replace function public.hotel_enlace_ver(p_codigo text)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_set     public.hotel_settings%rowtype;
  v_propina text;
begin
  v_set := public._hotel_enlace(p_codigo);
  v_propina := public._hotel_propina(v_set.branch_id);
  return (
    select jsonb_build_object(
             'negocio', c.name,
             'logo', coalesce(nullif(b.logo_url, ''), nullif(c.logo_url, '')),
             'sucursal', b.name,
             'hoy', (now() at time zone 'America/Santo_Domingo')::date,
             'porNoche', exists (select 1 from public._hotel_enlace_tarifas(v_set) r where r.kind = 'night'),
             'porHoras', exists (select 1 from public._hotel_enlace_tarifas(v_set) r where r.kind = 'hours'),
             'itbisIncluido', coalesce(b.itbis_included, false),
             'propina', case when v_propina = 'incluida' and not coalesce(b.itbis_included, false) then 'no' else v_propina end)
      from public.branches b
      join public.companies c on c.id = b.company_id
     where b.id = v_set.branch_id);
end;
$$;

-- Los tipos con algo libre para lo que se busca, y sus tarifas (`TipoDelEnlace[]`).
create or replace function public.hotel_enlace_disponibles(p_codigo text, p jsonb)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_set public.hotel_settings%rowtype;
begin
  v_set := public._hotel_enlace(p_codigo);
  return (
    select coalesce(jsonb_agg(jsonb_build_object(
             'tipoId', t.id, 'nombre', t.name, 'descripcion', nullif(btrim(t.description), ''), 'capacidad', t.capacity,
             'fotos', t.photos, 'opciones', o.opciones)
             order by t.position, t.name, t.id), '[]'::jsonb)
      from (select l.tipo, jsonb_agg(jsonb_build_object(
                     'rateId', r.id, 'tarifa', r.name, 'horas', r.hours, 'llega', l.llega, 'sale', l.sale,
                     'precios', l.precios, 'gravado', pr.itbis, 'deposito', l.deposito)
                     order by r.position, r.id) as opciones
              from public._hotel_enlace_opciones(v_set, p) l
              join public.hotel_rates r on r.id = l.tarifa
              join public.products pr on pr.id = r.product_id
             where l.libre
             group by l.tipo) o
      join public.hotel_room_types t on t.id = o.tipo);
end;
$$;

-- Deja la petición por confirmar y devuelve su número. `p`: lo que se buscó, más rate_id, nombre, telefono,
-- personas y nota.
create or replace function public.hotel_enlace_pedir(p_codigo text, p_dispositivo text, p jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_set      public.hotel_settings%rowtype;
  v_nombre   text := public._hotel_texto(p, 'nombre');
  v_telefono text := public._hotel_texto(p, 'telefono');
  v_limpio   text;
  v_personas int := public._hotel_entero(p ->> 'personas', 99);
  v_nota     text := public._hotel_texto(p, 'nota');
  v_rate_id  text := lower(coalesce(public._hotel_texto(p, 'rate_id'), ''));
  v_id       uuid;
  v_number   int;
  v_topes    record;
  v_opcion   record;
begin
  v_set := public._hotel_enlace(p_codigo);
  if p_dispositivo is null or p_dispositivo !~ '^[A-Za-z0-9-]{16,64}$' then
    raise exception 'No se pudo identificar tu dispositivo.';
  end if;
  if v_nombre is null then
    raise exception 'Escribe tu nombre.';
  end if;
  if length(v_nombre) > 80 then
    raise exception 'El nombre es muy largo.';
  end if;
  -- Se guarda como lo escribió: con un tope, para que no quepa un texto entre los dígitos.
  v_limpio := case when length(v_telefono) <= 40 then public._hotel_telefono_limpio(v_telefono) end;
  if v_limpio is null then
    raise exception 'Escribe un teléfono válido, con su código de área.';
  end if;
  if v_personas is null then
    raise exception 'Escribe cuántas personas: de 1 a 99.';
  end if;
  if length(v_nota) > 300 then
    raise exception 'La nota es muy larga.';
  end if;

  -- El candado del número de reserva: una petición a la vez por sucursal, y así los topes aguantan.
  perform pg_advisory_xact_lock(hashtextextended('hotel_reservations:' || v_set.branch_id::text, 0));

  -- La misma otra vez (doble toque, o se cayó la señal): la que ya está, aunque la tarifa ya no salga. Se queda
  -- con lo que acaba de escribir; sin cambios no se escribe, que cada escritura hace releer a recepción. Si la
  -- confirman a la vez, el `update` no toca nada y vale el mismo número: por eso no sale de un `returning`.
  select r.id, r.number into v_id, v_number
    from public.hotel_reservations r
   where r.branch_id = v_set.branch_id and r.link_device = p_dispositivo and r.status = 'requested'
     and r.rate_id::text = v_rate_id and r.kind = public._hotel_texto(p, 'forma')
     and to_char(r.arrives_at at time zone 'America/Santo_Domingo', 'YYYY-MM-DD') = public._hotel_texto(p, 'dia')
     and case r.kind when 'night' then r.nights = public._hotel_entero(p ->> 'noches', 30)
                     else to_char(r.arrives_at at time zone 'America/Santo_Domingo', 'HH24:MI') = public._hotel_texto(p, 'hora') end
   order by r.number desc
   limit 1;
  if v_number is not null then
    update public.hotel_reservations
       set guest_name = v_nombre, guest_phone = v_telefono, people = v_personas, notes = v_nota, updated_at = now()
     where id = v_id and status = 'requested'
       and (guest_name, guest_phone, people, notes) is distinct from (v_nombre, v_telefono, v_personas, v_nota);
    return jsonb_build_object('numero', v_number);
  end if;

  -- Los topes. «Sin responder» son las que todavía se pueden confirmar.
  select count(*) filter (where x.pendiente and x.link_device = p_dispositivo) as del_aparato,
         count(*) filter (where x.pendiente and public._hotel_telefono_limpio(x.guest_phone) = v_limpio) as del_telefono,
         count(*) filter (where x.link_device = p_dispositivo and x.created_at > now() - interval '10 minutes') as seguidas,
         count(*) filter (where x.created_at > now() - interval '1 hour') as de_la_hora,
         count(*) filter (where x.pendiente) as sin_responder
    into v_topes
    from (select r.link_device, r.guest_phone, r.created_at,
                 r.status = 'requested' and not public._hotel_peticion_vencida(r, v_set.grace_minutes) as pendiente
            from public.hotel_reservations r
           where r.branch_id = v_set.branch_id and r.link_device is not null
             and (r.status = 'requested' or r.created_at > now() - interval '1 hour')) x;
  if v_topes.del_aparato >= 3 or v_topes.del_telefono >= 3 then
    raise exception 'Ya tienes 3 peticiones por confirmar. Espera la respuesta del hotel.';
  end if;
  if v_topes.seguidas >= 3 then
    raise exception 'Espera un momento antes de pedir otra vez.';
  end if;
  if v_topes.de_la_hora >= 30 or v_topes.sin_responder >= 100 then
    raise exception 'Ahora mismo no podemos recibir más peticiones por aquí. Comunícate con el hotel.';
  end if;

  select o.*, r.name, r.kind, r.hours into v_opcion
    from public._hotel_enlace_opciones(v_set, p) o
    join public.hotel_rates r on r.id = o.tarifa
   where o.tarifa::text = v_rate_id;
  if not found then
    raise exception 'Esa tarifa ya no está disponible. Vuelve a buscar.';
  end if;
  if not v_opcion.libre then
    raise exception 'Ya no queda esa habitación para esas fechas. Vuelve a buscar.';
  end if;

  select coalesce(max(number), 0) + 1 into v_number from public.hotel_reservations where branch_id = v_set.branch_id;
  insert into public.hotel_reservations
    (company_id, branch_id, number, rate_id, rate_name, kind, nights, hours, arrives_at, departs_at,
     unit_price, night_prices, deposit_amount, guest_name, guest_phone, people, notes, status, link_device)
  values
    (v_set.company_id, v_set.branch_id, v_number, v_opcion.tarifa, v_opcion.name, v_opcion.kind,
     case when v_opcion.kind = 'night' then cardinality(v_opcion.precios) end, v_opcion.hours, v_opcion.llega, v_opcion.sale,
     v_opcion.precios[1], case when v_opcion.kind = 'night' then v_opcion.precios end, v_opcion.deposito,
     v_nombre, v_telefono, v_personas, v_nota, 'requested', p_dispositivo);
  return jsonb_build_object('numero', v_number);
end;
$$;

-- Lo que pidió ese aparato en esa sucursal (`PeticionDelEnlace[]`): las 20 últimas, de 90 días para acá o que
-- todavía no han pasado. El motivo, solo el del rechazo: el de una cancelación es de recepción.
create or replace function public.hotel_enlace_estado(p_codigo text, p_dispositivo text)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_set public.hotel_settings%rowtype;
begin
  v_set := public._hotel_enlace(p_codigo);
  if p_dispositivo is null or p_dispositivo !~ '^[A-Za-z0-9-]{16,64}$' then
    raise exception 'No se pudo identificar tu dispositivo.';
  end if;
  return (
    select coalesce(jsonb_agg(jsonb_build_object(
             'numero', x.number, 'estado', x.estado, 'tipo', t.name, 'tarifa', x.rate_name,
             'llega', x.arrives_at, 'sale', x.departs_at, 'personas', x.people,
             'precios', coalesce(x.night_prices, array_fill(x.unit_price, array[coalesce(x.nights, 1)])),
             'gravado', pr.itbis,
             'motivo', case when x.estado = 'rechazada' then x.closed_reason end,
             'deposito', d.deposito,
             -- Una venta sin pagar completa (a crédito o financiada) todavía no es dinero recibido.
             'depositoRecibido', d.deposito is not null and public._hotel_deposito_cobrado(x.id) >= d.deposito
               and not exists (
                 select 1
                   from public.hotel_charges c
                   join public.sale_items i on i.hotel_charge_id = c.id
                   join public.sales s on s.id = i.sale_id
                  where c.reservation_id = x.id and c.status = 'active' and s.cancelled_at is null
                    and i.quantity > i.returned_quantity and s.payment_status <> 'paid'))
             order by x.created_at desc, x.number desc), '[]'::jsonb)
      from (select r.*, case r.status
                          when 'requested' then
                            case when public._hotel_peticion_vencida(r, v_set.grace_minutes) then 'vencida' else 'por-confirmar' end
                          when 'confirmed' then 'confirmada'
                          when 'checked_in' then 'en-el-hotel'
                          when 'rejected' then 'rechazada'
                          else 'cancelada' end as estado
              from public.hotel_reservations r
             where r.branch_id = v_set.branch_id and r.link_device = p_dispositivo
               and (r.created_at > now() - interval '90 days' or r.departs_at > now())
             order by r.created_at desc, r.number desc
             limit 20) x
      join public.hotel_rates ra on ra.id = x.rate_id
      join public.hotel_room_types t on t.id = ra.room_type_id
      join public.products pr on pr.id = ra.product_id
      cross join lateral (
        select case when x.estado in ('por-confirmar', 'confirmada') then nullif(x.deposit_amount, 0) end as deposito) d);
end;
$$;

revoke all on function public.hotel_enlace_ver(text) from public, anon, authenticated;
revoke all on function public.hotel_enlace_disponibles(text, jsonb) from public, anon, authenticated;
revoke all on function public.hotel_enlace_pedir(text, text, jsonb) from public, anon, authenticated;
revoke all on function public.hotel_enlace_estado(text, text) from public, anon, authenticated;
grant execute on function public.hotel_enlace_ver(text) to anon, authenticated, service_role;
grant execute on function public.hotel_enlace_disponibles(text, jsonb) to anon, authenticated, service_role;
grant execute on function public.hotel_enlace_pedir(text, text, jsonb) to anon, authenticated, service_role;
grant execute on function public.hotel_enlace_estado(text, text) to anon, authenticated, service_role;

-- -----------------------------------------------------------------------------
-- 5. Recepción: confirmar, rechazar y cambiar el código
-- -----------------------------------------------------------------------------

-- `p` lleva las claves de `hotel_editar_reserva` (y `deposit`); `room_id` es obligatorio.
create or replace function public.hotel_confirmar_peticion(p_id uuid, p jsonb)
returns public.hotel_reservations
language sql
security definer
set search_path = public
as $$
  select public._hotel_guardar_reserva(p_id, p, true)
$$;

create or replace function public.hotel_rechazar_peticion(p_id uuid, p_reason text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_reason text := nullif(btrim(p_reason), '');
begin
  perform public._hotel_tomar_peticion(p_id);
  if v_reason is null then
    raise exception 'Escribe el motivo.';
  end if;
  update public.hotel_reservations
     set status = 'rejected', closed_reason = v_reason, closed_at = now(), closed_by = auth.uid(), updated_at = now()
   where id = p_id;
end;
$$;

-- Un código nuevo: el viejo deja de servir. Lo que ya se pidió se queda.
create or replace function public.hotel_nuevo_codigo_enlace(p_branch_id uuid)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_company uuid := (select company_id from public.branches where id = p_branch_id);
  v_codigo  text;
begin
  if not public.hotel_puede_configurar(p_branch_id, v_company) then
    raise exception 'Tu rol no permite configurar el hotel.';
  end if;
  loop
    v_codigo := public.hotel_codigo_enlace();
    begin
      insert into public.hotel_settings (branch_id, company_id, link_code) values (p_branch_id, v_company, v_codigo)
      on conflict (branch_id) do update set link_code = excluded.link_code;
      return v_codigo;
    exception when unique_violation then
      -- Lo tiene otra sucursal: otro.
      null;
    end;
  end loop;
end;
$$;

revoke all on function public.hotel_confirmar_peticion(uuid, jsonb) from public, anon, authenticated;
revoke all on function public.hotel_rechazar_peticion(uuid, text) from public, anon, authenticated;
revoke all on function public.hotel_nuevo_codigo_enlace(uuid) from public, anon, authenticated;
grant execute on function public.hotel_confirmar_peticion(uuid, jsonb) to authenticated, service_role;
grant execute on function public.hotel_rechazar_peticion(uuid, text) to authenticated, service_role;
grant execute on function public.hotel_nuevo_codigo_enlace(uuid) to authenticated, service_role;

-- -----------------------------------------------------------------------------
-- 6. Huellas después: las dos rehechas y las que no cambian
-- -----------------------------------------------------------------------------
do $$
declare
  v_malas text;
begin
  select string_agg(format('%s (md5 %s)', t.firma, md5(pg_get_functiondef(t.firma::regprocedure))), ', ') into v_malas
    from (values
      ('public._hotel_guardar_reserva(uuid, jsonb, boolean)', '5bf860efbcc648f58b09e7b0e2f0c330'),
      ('public.hotel_guardar_tarifa(jsonb)', '125faa5b6378e41501b25d948547bb37'),
      ('public.create_sale_with_items(jsonb, jsonb)', '242383f31d051c38bc0fd5a17293c51e'),
      ('public.annul_sale(uuid, text, text)', '3dc379207595c59819d040dd9d83d3ac'),
      ('public._hotel_ajustes(uuid)', '9a7af1d09123038049ef2de0b027be97'),
      ('public._hotel_tomar_reserva(uuid, text)', '976bf64bdb457b883a08c33aefdc86b5')
    ) t(firma, huella)
   where md5(pg_get_functiondef(t.firma::regprocedure)) <> t.huella;
  if v_malas is not null then
    raise exception 'No quedaron como se esperaba: %.', v_malas;
  end if;
end;
$$;
