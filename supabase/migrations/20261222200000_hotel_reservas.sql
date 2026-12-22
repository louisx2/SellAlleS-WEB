set local lock_timeout = '5s';

-- =============================================================================
-- Hotel (entrega 2, parte A): reservas y bloqueos sin choques.
-- Diseño: docs/superpowers/specs/2026-12-15-hotel-design.md (§5.1 y §5.6)
-- Plan:   docs/superpowers/plans/2026-12-22-hotel-entrega-2.md (Task A2)
--
-- Lo que hace:
--   1. La hora de entrada de la sucursal (`hotel_settings.checkin_time`, 3:00 p. m.).
--   2. Tablas: bloqueos, reservas y apartados. Bloqueos y reservas se leen por RLS
--      (`hotel_ve_estadias`) y se escriben SOLO por RPC. Los apartados no los lee nadie.
--   3. Los apartados: cada estadía en casa, reserva confirmada y bloqueo tiene el suyo, y la
--      base no deja que dos se crucen en la misma habitación (`exclude using gist`): es la
--      garantía ante dos recepciones en el mismo segundo. Lo mantienen triggers en esas tres
--      tablas, así que las RPC de la entrega 1 no se tocan.
--   4. El reloj (`_hotel_correr`): lo que suma ya pasó y no puede chocar con nada. Con la marca
--      `sellalles.hotel_reloj`, la estadía se queda con el apartado que tenía y la reserva que
--      viene sale en rojo en la pantalla para moverla.
--   5. Las RPC: reservar, editar, cancelar, «No llegó», dar entrada desde la reserva, bloquear
--      y quitar el bloqueo.
--
-- Las horas son las de src/lib/hotel-reservas.ts (`llegadaYSalida`, `apartadoDeBloqueo` y
-- `nochesQueQuedan`): hora de RD, ratos [desde, hasta) y al minuto. Si cambias una, cambia la
-- otra.
--
-- Se rehacen tres funciones de la entrega 1 desde su definición VIVA, con huella antes y
-- después: `_hotel_correr` (la marca del reloj), `_hotel_ajustes` (la hora de entrada de
-- fábrica, para que los ajustes sin fila sigan siendo los `default` de la tabla) y
-- `_hotel_poner_huesped` (la regla del cliente pasa a `_hotel_exigir_cliente`, que comparte con
-- las reservas). Su texto se ejecuta sin retornos de carro, para que quede igual aunque el
-- archivo venga con CRLF.
--
-- Candados: la reserva (o el bloqueo) y luego lo que tome hotel_dar_entrada (la habitación).
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 0. Huellas de las tres funciones que se rehacen
-- -----------------------------------------------------------------------------
do $$
begin
  if md5(pg_get_functiondef('public._hotel_correr(uuid)'::regprocedure)) <> 'c79b1fd454614315ec1a0a0410e44d0c' then
    raise exception '_hotel_correr cambió desde que se escribió esta migración (md5 %). Revísala antes de aplicar.',
      md5(pg_get_functiondef('public._hotel_correr(uuid)'::regprocedure));
  end if;
  if md5(pg_get_functiondef('public._hotel_ajustes(uuid)'::regprocedure)) <> '25171bf9646314d6cee103df03aafe93' then
    raise exception '_hotel_ajustes cambió desde que se escribió esta migración (md5 %). Revísala antes de aplicar.',
      md5(pg_get_functiondef('public._hotel_ajustes(uuid)'::regprocedure));
  end if;
  if md5(pg_get_functiondef('public._hotel_poner_huesped(uuid, jsonb, uuid, text)'::regprocedure)) <> 'b4c77f04caacfbb6a058e2d6aa511e25' then
    raise exception '_hotel_poner_huesped cambió desde que se escribió esta migración (md5 %). Revísala antes de aplicar.',
      md5(pg_get_functiondef('public._hotel_poner_huesped(uuid, jsonb, uuid, text)'::regprocedure));
  end if;
end;
$$;

-- -----------------------------------------------------------------------------
-- 1. La hora de entrada
-- -----------------------------------------------------------------------------

-- Para `exclude using gist` con la habitación (uuid) y el rato.
create extension if not exists btree_gist with schema extensions;

-- Desde cuándo llega una reserva por noche. La salida ya estaba (`checkout_time`).
alter table public.hotel_settings add column checkin_time time not null default '15:00';

-- `_hotel_ajustes`: la definición viva y la hora de entrada de fábrica. Nada más cambia.
do $parche$
begin
  execute replace($def$CREATE OR REPLACE FUNCTION public._hotel_ajustes(p_branch_id uuid)
 RETURNS public.hotel_settings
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
  end if;
  return v;
end;
$function$$def$, chr(13), '');
end;
$parche$;

-- -----------------------------------------------------------------------------
-- 2. Tablas
-- -----------------------------------------------------------------------------

-- Fechas en que una habitación no se alquila (pintura, una avería que se sabe de antemano).
-- «Del 18 al 20» incluye los dos días. Quitarlo lo apaga: no se borra.
create table public.hotel_room_blocks (
  id         uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  branch_id  uuid not null references public.branches(id) on delete cascade,
  room_id    uuid not null references public.hotel_rooms(id),
  starts_on  date not null,
  ends_on    date not null,
  reason     text not null check (btrim(reason) <> ''),
  created_by uuid references public.profiles(id) on delete set null,
  removed_at timestamptz,
  removed_by uuid,
  created_at timestamptz not null default now(),
  constraint hotel_room_blocks_fechas check (ends_on >= starts_on and ends_on - starts_on < 366)
);
create index hotel_room_blocks_branch_idx on public.hotel_room_blocks(branch_id, starts_on);
create index hotel_room_blocks_room_idx on public.hotel_room_blocks(room_id);
create index hotel_room_blocks_created_by_idx on public.hotel_room_blocks(created_by) where created_by is not null;
create index hotel_room_blocks_company_idx on public.hotel_room_blocks(company_id);

-- Una habitación apartada para alguien que viene. La tarifa va congelada como en la estadía:
-- nombre, forma y precio de hoy. Sin habitación solo puede estar `requested` (la pide el
-- cliente por el enlace, entrega 4). `stay_id` es la estadía que nació de ella al dar entrada.
-- Los datos de quien reserva viven aquí, no en Clientes.
create table public.hotel_reservations (
  id            uuid primary key default gen_random_uuid(),
  company_id    uuid not null references public.companies(id) on delete cascade,
  branch_id     uuid not null references public.branches(id) on delete cascade,
  -- El número de la reserva en su sucursal: R-1, R-2…
  number        integer not null,
  room_id       uuid references public.hotel_rooms(id),
  rate_id       uuid not null references public.hotel_rates(id),
  rate_name     text not null,
  kind          text not null check (kind in ('night', 'hours')),
  nights        integer check (nights between 1 and 365),
  hours         integer check (hours > 0),
  arrives_at    timestamptz not null,
  departs_at    timestamptz not null,
  unit_price    numeric(12,2) not null check (unit_price >= 0 and unit_price <> 'NaN'),
  guest_name    text not null check (btrim(guest_name) <> ''),
  guest_phone   text,
  people        integer check (people > 0),
  customer_id   uuid references public.customers(id) on delete set null,
  notes         text,
  status        text not null default 'confirmed'
                check (status in ('requested', 'confirmed', 'checked_in', 'cancelled', 'no_show', 'rejected')),
  stay_id       uuid references public.hotel_stays(id) on delete set null,
  -- Por qué se canceló o no llegó, cuándo y quién.
  closed_reason text,
  closed_at     timestamptz,
  closed_by     uuid,
  created_by    uuid references public.profiles(id) on delete set null,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  constraint hotel_reservations_habitacion check (status = 'requested' or room_id is not null),
  constraint hotel_reservations_horas check (departs_at > arrives_at),
  constraint hotel_reservations_forma check ((kind = 'night') = (nights is not null))
);
create unique index hotel_reservations_branch_number_uq on public.hotel_reservations(branch_id, number);
create unique index hotel_reservations_stay_uq on public.hotel_reservations(stay_id) where stay_id is not null;
create index hotel_reservations_room_idx on public.hotel_reservations(room_id) where room_id is not null;
create index hotel_reservations_rate_idx on public.hotel_reservations(rate_id);
create index hotel_reservations_customer_idx on public.hotel_reservations(customer_id) where customer_id is not null;
create index hotel_reservations_created_by_idx on public.hotel_reservations(created_by) where created_by is not null;
create index hotel_reservations_company_idx on public.hotel_reservations(company_id);

-- El rato [desde, hasta) en que algo tiene tomada una habitación, al minuto. Lo escriben solo
-- los triggers de las tres tablas (sección 4). Cada apartado es de una sola cosa.
create table public.hotel_room_holds (
  id             uuid primary key default gen_random_uuid(),
  company_id     uuid not null references public.companies(id) on delete cascade,
  branch_id      uuid not null references public.branches(id) on delete cascade,
  room_id        uuid not null references public.hotel_rooms(id) on delete cascade,
  during         tstzrange not null,
  stay_id        uuid unique references public.hotel_stays(id) on delete cascade,
  reservation_id uuid unique references public.hotel_reservations(id) on delete cascade,
  block_id       uuid unique references public.hotel_room_blocks(id) on delete cascade,
  constraint hotel_room_holds_una_fuente check (num_nonnulls(stay_id, reservation_id, block_id) = 1),
  constraint hotel_room_holds_sin_choques exclude using gist (room_id with =, during with &&)
);
create index hotel_room_holds_branch_idx on public.hotel_room_holds(branch_id);
create index hotel_room_holds_company_idx on public.hotel_room_holds(company_id);

-- Bloqueos y reservas: solo con Recepción «ver» en la sucursal, como las estadías (llevan
-- datos de quien reserva). Los apartados, nadie: la pantalla los arma de las tres tablas.
alter table public.hotel_room_blocks enable row level security;
alter table public.hotel_reservations enable row level security;
alter table public.hotel_room_holds enable row level security;

create policy hotel_room_blocks_select on public.hotel_room_blocks
  for select using (public.hotel_ve_estadias(branch_id, company_id));
create policy hotel_reservations_select on public.hotel_reservations
  for select using (public.hotel_ve_estadias(branch_id, company_id));

revoke all on table public.hotel_room_blocks from public, anon, authenticated;
revoke all on table public.hotel_reservations from public, anon, authenticated;
revoke all on table public.hotel_room_holds from public, anon, authenticated;
grant select on public.hotel_room_blocks to authenticated;
grant select on public.hotel_reservations to authenticated;
grant select, insert, update, delete on public.hotel_room_blocks to service_role;
grant select, insert, update, delete on public.hotel_reservations to service_role;
grant select, insert, update, delete on public.hotel_room_holds to service_role;

-- Con la empresa suspendida no se escribe. Los apartados siguen a su estadía, reserva o
-- bloqueo, que ya lo tienen.
create trigger trg_bloquear_empresa_suspendida before insert or update or delete on public.hotel_room_blocks
  for each row execute function public.bloquear_si_empresa_suspendida();
create trigger trg_bloquear_empresa_suspendida before insert or update or delete on public.hotel_reservations
  for each row execute function public.bloquear_si_empresa_suspendida();

-- -----------------------------------------------------------------------------
-- 3. Apartar y decir con qué choca (internas)
-- -----------------------------------------------------------------------------

-- «3:00 p. m.», en la hora de RD.
create or replace function public._hotel_hora(p_at timestamptz)
returns text
language sql
stable
set search_path = public
as $$
  select to_char(p_at at time zone 'America/Santo_Domingo', 'FMHH12:MI')
         || case when extract(hour from p_at at time zone 'America/Santo_Domingo') < 12 then ' a. m.' else ' p. m.' end
$$;

-- «del 18 al 20 de dic.», «del 30 de dic. al 2 de ene.» o, si es un solo día, «el 18 de dic.».
create or replace function public._hotel_fechas(p_desde date, p_hasta date)
returns text
language sql
immutable
set search_path = public
as $$
  select case
           when p_desde = p_hasta then 'el ' || public._hotel_fecha(p_hasta)
           when extract(year from p_desde) = extract(year from p_hasta) and extract(month from p_desde) = extract(month from p_hasta)
             then 'del ' || extract(day from p_desde)::int || ' al ' || public._hotel_fecha(p_hasta)
           else 'del ' || public._hotel_fecha(p_desde) || ' al ' || public._hotel_fecha(p_hasta)
         end
$$;

-- El primer apartado de la habitación que se cruza con [desde, hasta), sin contar el de la
-- misma estadía, reserva o bloqueo, contado como lo ve la gente.
create or replace function public._hotel_choque(
  p_room uuid, p_desde timestamptz, p_hasta timestamptz, p_stay uuid, p_reserva uuid, p_bloqueo uuid)
returns text
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_room text;
  v_h    public.hotel_room_holds%rowtype;
  v_s    public.hotel_stays%rowtype;
  v_r    public.hotel_reservations%rowtype;
  v_b    public.hotel_room_blocks%rowtype;
begin
  select name into v_room from public.hotel_rooms where id = p_room;
  select * into v_h from public.hotel_room_holds h
   where h.room_id = p_room
     and h.during && tstzrange(date_trunc('minute', p_desde), date_trunc('minute', p_hasta))
     and (h.stay_id is distinct from p_stay or h.reservation_id is distinct from p_reserva
          or h.block_id is distinct from p_bloqueo)
   order by lower(h.during), h.id
   limit 1;

  if v_h.stay_id is not null then
    -- La salida de verdad: si el reloj la corrió, puede ir más allá de su apartado.
    select * into v_s from public.hotel_stays where id = v_h.stay_id;
    return format('La habitación %s está ocupada hasta el %s, %s', v_room,
                  public._hotel_fecha((v_s.expected_out_at at time zone 'America/Santo_Domingo')::date),
                  public._hotel_hora(v_s.expected_out_at));
  elsif v_h.reservation_id is not null then
    select * into v_r from public.hotel_reservations where id = v_h.reservation_id;
    if v_r.kind = 'hours' then
      return format('La habitación %s ya está apartada: reserva R-%s, %s de %s a %s', v_room, v_r.number,
                    public._hotel_fecha((v_r.arrives_at at time zone 'America/Santo_Domingo')::date),
                    public._hotel_hora(v_r.arrives_at), public._hotel_hora(v_r.departs_at));
    end if;
    return format('La habitación %s ya está apartada: reserva R-%s %s', v_room, v_r.number,
                  public._hotel_fechas((v_r.arrives_at at time zone 'America/Santo_Domingo')::date,
                                       (v_r.departs_at at time zone 'America/Santo_Domingo')::date));
  elsif v_h.block_id is not null then
    select * into v_b from public.hotel_room_blocks where id = v_h.block_id;
    return format('La habitación %s está bloqueada %s: %s.', v_room, public._hotel_fechas(v_b.starts_on, v_b.ends_on),
                  rtrim(btrim(v_b.reason), '.'));
  end if;
  -- El que chocó ya no está (lo soltó otra transacción): el mensaje sin detalles.
  return format('La habitación %s ya está apartada en esas horas.', v_room);
end;
$$;

-- Crea, corrige o borra el apartado de una estadía, una reserva o un bloqueo (una de las
-- tres). Sin `p_activo`, o con un rato vacío (la estadía recién insertada, que todavía no tiene
-- salida), la fuente se queda sin apartado. Si choca con otro y es una estadía a la que el reloj
-- le sumó tiempo, la realidad manda: se queda con el que tenía. Si no, no entra, con el mensaje.
create or replace function public._hotel_apartar(
  p_room uuid, p_desde timestamptz, p_hasta timestamptz, p_stay uuid, p_reserva uuid, p_bloqueo uuid, p_activo boolean)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_desde timestamptz := date_trunc('minute', p_desde);
  v_hasta timestamptz := date_trunc('minute', p_hasta);
begin
  if not coalesce(p_activo, false) or p_room is null or v_hasta <= v_desde then
    delete from public.hotel_room_holds
     where stay_id = p_stay or reservation_id = p_reserva or block_id = p_bloqueo;
    return;
  end if;

  begin
    -- Nadie más escribe el apartado de esta fuente: su fila está bloqueada por quien la cambia.
    update public.hotel_room_holds
       set room_id = p_room, during = tstzrange(v_desde, v_hasta)
     where stay_id = p_stay or reservation_id = p_reserva or block_id = p_bloqueo;
    if not found then
      insert into public.hotel_room_holds (company_id, branch_id, room_id, during, stay_id, reservation_id, block_id)
      select r.company_id, r.branch_id, r.id, tstzrange(v_desde, v_hasta), p_stay, p_reserva, p_bloqueo
        from public.hotel_rooms r
       where r.id = p_room;
    end if;
  exception when exclusion_violation then
    if p_stay is not null and current_setting('sellalles.hotel_reloj', true) = 'on' then
      return;
    end if;
    raise exception '%', public._hotel_choque(p_room, v_desde, v_hasta, p_stay, p_reserva, p_bloqueo);
  end;
end;
$$;

-- El cliente a quien se factura, con la regla del POS: de la empresa, de la sucursal, o de una
-- que comparte sus clientes con ella. La usan las reservas y `_hotel_poner_huesped` (sección 3b).
create or replace function public._hotel_exigir_cliente(p_customer_id uuid, p_company_id uuid, p_branch_id uuid)
returns void
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  if p_customer_id is not null and not exists (
    select 1 from public.customers c
     where c.id = p_customer_id and c.company_id = p_company_id
       and (c.branch_id is null or c.branch_id = p_branch_id
            or exists (select 1
                         from public.branch_sharing a
                         join public.branch_sharing b on b.company_id = a.company_id and b.scope = a.scope
                        where a.company_id = p_company_id and a.scope = 'clientes'
                          and a.branch_id = c.branch_id and b.branch_id = p_branch_id))
  ) then
    raise exception 'Ese cliente no es de esta sucursal.';
  end if;
end;
$$;

-- Lo primero de toda RPC sobre una reserva: que esté al alcance, el permiso de Recepción
-- (`p_accion` 'edit', o 'create' para dar entrada), el módulo encendido, el candado y que siga
-- confirmada.
create or replace function public._hotel_tomar_reserva(p_id uuid, p_accion text)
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
  if not public.hotel_tiene_permiso(v_res.branch_id, 'hotel', p_accion) then
    if p_accion = 'create' then
      raise exception 'Tu rol no permite dar entrada.';
    end if;
    raise exception 'Tu rol no permite cambiar reservas.';
  end if;
  if not public.is_module_enabled(v_res.company_id, 'hotel', false) then
    raise exception 'El módulo de Hotel está apagado.';
  end if;

  -- Se vuelve a leer con candado: pudo cambiar mientras tanto.
  select * into v_res from public.hotel_reservations where id = p_id for update;
  if v_res.status = 'checked_in' then
    raise exception 'Esta reserva ya tiene entrada.';
  elsif v_res.status = 'no_show' then
    raise exception 'Esta reserva se marcó «No llegó».';
  elsif v_res.status in ('cancelled', 'rejected') then
    raise exception 'Esta reserva está cancelada.';
  elsif v_res.status <> 'confirmed' then
    raise exception 'Esta reserva todavía no está confirmada.';
  end if;
  return v_res;
end;
$$;

-- Crea (sin `p_id`) o edita una reserva. Claves de `p`: branch_id (solo al crear), room_id,
-- rate_id, day, time (solo por horas), nights (solo por noche), guest_name, guest_phone, people,
-- customer_id y notes. Al editar, la clave que no viene deja lo que había, y un null lo quita.
-- Otra tarifa o fechas vuelven a tomar el precio de hoy; otra habitación, el huésped o las notas,
-- no: el precio se congela al confirmar.
create or replace function public._hotel_guardar_reserva(p_id uuid, p jsonb)
returns public.hotel_reservations
language plpgsql
security definer
set search_path = public
as $$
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
  v_llega   timestamptz;
  v_sale    timestamptz;
  v_nombre  text;
  v_people  int;
  v_cliente uuid;
  v_number  int;
  v_cambia  boolean;
  v_precio  boolean;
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
  -- Otra tarifa u otras fechas vuelven a tomar el precio de hoy. Otra habitación sola se vuelve
  -- a mirar, con su apartado, pero se queda con el precio que tenía.
  v_precio := p_id is null
    or (nullif(v->>'rate_id', '')::uuid, v_dia, v_hora, v_noches)
       is distinct from (v_res.rate_id, (v_res.arrives_at at time zone 'America/Santo_Domingo')::date,
                         case when v_res.kind = 'hours' then (v_res.arrives_at at time zone 'America/Santo_Domingo')::time end,
                         v_res.nights);
  v_cambia := v_precio or nullif(v->>'room_id', '')::uuid is distinct from v_res.room_id;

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
    else
      v_llega := (v_dia + v_hora) at time zone 'America/Santo_Domingo';
      v_sale := v_llega + make_interval(hours => v_rate.hours);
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
       unit_price, guest_name, guest_phone, people, customer_id, notes, created_by)
    values
      (v_company, v_branch, v_number, v_room.id, v_rate.id, v_rate.name, v_rate.kind, v_noches,
       case when v_rate.kind = 'hours' then v_rate.hours end, v_llega, v_sale, v_rate.price,
       v_nombre, nullif(btrim(v->>'guest_phone'), ''), v_people, v_cliente, nullif(btrim(v->>'notes'), ''), auth.uid())
    returning * into v_res;
  elsif v_cambia then
    update public.hotel_reservations
       set room_id = v_room.id, rate_id = v_rate.id, rate_name = v_rate.name, kind = v_rate.kind, nights = v_noches,
           hours = case when v_rate.kind = 'hours' then v_rate.hours end, arrives_at = v_llega, departs_at = v_sale,
           unit_price = case when v_precio then v_rate.price else v_res.unit_price end,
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
$$;

revoke all on function public._hotel_hora(timestamptz) from public, anon, authenticated, service_role;
revoke all on function public._hotel_fechas(date, date) from public, anon, authenticated, service_role;
revoke all on function public._hotel_choque(uuid, timestamptz, timestamptz, uuid, uuid, uuid) from public, anon, authenticated, service_role;
revoke all on function public._hotel_apartar(uuid, timestamptz, timestamptz, uuid, uuid, uuid, boolean) from public, anon, authenticated, service_role;
revoke all on function public._hotel_exigir_cliente(uuid, uuid, uuid) from public, anon, authenticated, service_role;
revoke all on function public._hotel_tomar_reserva(uuid, text) from public, anon, authenticated, service_role;
revoke all on function public._hotel_guardar_reserva(uuid, jsonb) from public, anon, authenticated, service_role;

-- -----------------------------------------------------------------------------
-- 3b. `_hotel_poner_huesped`: la definición viva, con la regla del cliente en
--     `_hotel_exigir_cliente`. Mismos mensajes y mismo comportamiento; dueño, grants
--     (ninguno) y search_path se quedan (create or replace).
-- -----------------------------------------------------------------------------
do $parche$
begin
  execute replace($def$CREATE OR REPLACE FUNCTION public._hotel_poner_huesped(p_stay_id uuid, p_guest jsonb, p_customer_id uuid, p_notes text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_stay public.hotel_stays%rowtype;
  v_tipo text := nullif(btrim(p_guest->>'doc_type'), '');
begin
  select * into v_stay from public.hotel_stays where id = p_stay_id;
  if v_tipo not in ('cedula', 'passport', 'other') then
    raise exception 'Escoge el tipo de documento: cédula, pasaporte u otro.';
  end if;

  -- El cliente, con la misma regla que el POS (`_hotel_exigir_cliente`): de la empresa, o de la
  -- sucursal, o de una que comparte sus clientes con ella. El que ya tenía se queda.
  if p_customer_id is distinct from v_stay.customer_id then
    perform public._hotel_exigir_cliente(p_customer_id, v_stay.company_id, v_stay.branch_id);
  end if;

  update public.hotel_stays
     set guest_name = nullif(btrim(p_guest->>'name'), ''),
         guest_doc_type = v_tipo,
         guest_doc = nullif(btrim(p_guest->>'doc'), ''),
         guest_nationality = nullif(btrim(p_guest->>'nationality'), ''),
         guest_phone = nullif(btrim(p_guest->>'phone'), ''),
         guest_plate = nullif(btrim(p_guest->>'plate'), ''),
         companions = (
           select coalesce(jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
                    'name', btrim(e.value->>'name'), 'doc', nullif(btrim(e.value->>'doc'), ''))) order by e.n), '[]'::jsonb)
             from jsonb_array_elements(case when jsonb_typeof(p_guest->'companions') = 'array'
                                            then p_guest->'companions' else '[]'::jsonb end) with ordinality e(value, n)
            where btrim(e.value->>'name') <> ''),
         customer_id = p_customer_id,
         notes = nullif(btrim(p_notes), '')
   where id = p_stay_id;
  perform public._hotel_exigir_huesped(p_stay_id);
end;
$function$$def$, chr(13), '');
end;
$parche$;

-- -----------------------------------------------------------------------------
-- 4. Los triggers que mantienen los apartados
-- -----------------------------------------------------------------------------
-- Solo cuando cambia lo que decide el apartado. Cobrar o aguantar el reloj (`charging`,
-- `hold_at`) no lo toca: una estadía que se quedó con su apartado viejo porque la realidad manda
-- no puede fallar al cobrarse ni al salir.

-- Estadía en casa ↔ [entrada, salida prevista).
create or replace function public.hotel_apartar_estadia()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  perform public._hotel_apartar(new.room_id, new.checked_in_at, new.expected_out_at, new.id, null, null,
                                new.status = 'in_house');
  return null;
end;
$$;

-- Reserva confirmada ↔ [llegada, salida).
create or replace function public.hotel_apartar_reserva()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  perform public._hotel_apartar(new.room_id, new.arrives_at, new.departs_at, null, new.id, null,
                                new.status = 'confirmed');
  return null;
end;
$$;

-- Bloqueo sin quitar ↔ `apartadoDeBloqueo`: del primer día a la hora de salida al día siguiente
-- del último a la misma hora. Así no choca con quien sale el primer día ni con quien llega el
-- día después. La hora de salida es la de la sucursal al guardarlo.
create or replace function public.hotel_apartar_bloqueo()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_salida time := (public._hotel_ajustes(new.branch_id)).checkout_time;
begin
  perform public._hotel_apartar(new.room_id,
                                (new.starts_on + v_salida) at time zone 'America/Santo_Domingo',
                                ((new.ends_on + 1) + v_salida) at time zone 'America/Santo_Domingo',
                                null, null, new.id, new.removed_at is null);
  return null;
end;
$$;

revoke all on function public.hotel_apartar_estadia() from public, anon, authenticated, service_role;
revoke all on function public.hotel_apartar_reserva() from public, anon, authenticated, service_role;
revoke all on function public.hotel_apartar_bloqueo() from public, anon, authenticated, service_role;

create trigger trg_hotel_apartar_alta after insert on public.hotel_stays
  for each row execute function public.hotel_apartar_estadia();
create trigger trg_hotel_apartar_cambio after update of room_id, checked_in_at, expected_out_at, status on public.hotel_stays
  for each row when ((old.room_id, old.checked_in_at, old.expected_out_at, old.status)
                     is distinct from (new.room_id, new.checked_in_at, new.expected_out_at, new.status))
  execute function public.hotel_apartar_estadia();

create trigger trg_hotel_apartar_alta after insert on public.hotel_reservations
  for each row execute function public.hotel_apartar_reserva();
create trigger trg_hotel_apartar_cambio after update of room_id, arrives_at, departs_at, status on public.hotel_reservations
  for each row when ((old.room_id, old.arrives_at, old.departs_at, old.status)
                     is distinct from (new.room_id, new.arrives_at, new.departs_at, new.status))
  execute function public.hotel_apartar_reserva();

create trigger trg_hotel_apartar_alta after insert on public.hotel_room_blocks
  for each row execute function public.hotel_apartar_bloqueo();
create trigger trg_hotel_apartar_cambio after update of room_id, starts_on, ends_on, removed_at on public.hotel_room_blocks
  for each row when ((old.room_id, old.starts_on, old.ends_on, old.removed_at)
                     is distinct from (new.room_id, new.starts_on, new.ends_on, new.removed_at))
  execute function public.hotel_apartar_bloqueo();

-- Relleno: las estadías que ya están en casa. Hay una sola por habitación, así que no chocan.
insert into public.hotel_room_holds (company_id, branch_id, room_id, during, stay_id)
select s.company_id, s.branch_id, s.room_id,
       tstzrange(date_trunc('minute', s.checked_in_at), date_trunc('minute', s.expected_out_at)), s.id
  from public.hotel_stays s
 where s.status = 'in_house' and date_trunc('minute', s.expected_out_at) > date_trunc('minute', s.checked_in_at);

-- -----------------------------------------------------------------------------
-- 5. El reloj: la definición viva + la marca de «la realidad manda»
--    Lo único nuevo son los dos set_config y su comentario. Dueño, grants (ninguno) y
--    search_path se quedan (create or replace).
-- -----------------------------------------------------------------------------
do $parche$
begin
  execute replace($def$CREATE OR REPLACE FUNCTION public._hotel_correr(p_stay_id uuid)
 RETURNS timestamp with time zone
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_falta  record;
  v_stay   public.hotel_stays%rowtype;
  v_ultimo uuid;
begin
  -- Primero el candado: lo que falta se cuenta con lo que dejó guardado quien lo tenía.
  perform 1 from public.hotel_stays where id = p_stay_id for no key update;
  select * into v_falta from public._hotel_por_contar(p_stay_id);
  -- Lo que suma el reloj ya pasó: con esta marca, si la salida nueva choca con otro apartado,
  -- la estadía se queda con el que tenía (_hotel_apartar) y la reserva que viene sale en rojo.
  perform set_config('sellalles.hotel_reloj', 'on', true);

  if v_falta.nights > 0 then
    perform public._hotel_sumar_noches(p_stay_id, v_falta.nights);
  end if;

  if v_falta.hours > 0 then
    select * into v_stay from public.hotel_stays where id = p_stay_id;
    select c.id into v_ultimo from public.hotel_charges c
     where c.stay_id = p_stay_id and c.kind = 'extra' and c.status = 'active'
       and c.for_out_at = v_stay.expected_out_at and not public._hotel_en_venta(c.id)
     order by c.from_at desc, c.id desc
     limit 1;
    if found then
      update public.hotel_charges
         set quantity = quantity + v_falta.hours,
             to_at = v_stay.expected_out_at + make_interval(hours => (v_falta.counted + v_falta.hours)::int)
       where id = v_ultimo;
    else
      insert into public.hotel_charges
        (company_id, branch_id, stay_id, kind, rate_id, product_id, name, quantity, unit_price, from_at, to_at,
         for_out_at, created_by)
      select v_stay.company_id, v_stay.branch_id, v_stay.id, 'extra', r.id, r.product_id,
             case v_stay.kind when 'night' then 'Salida tarde' else 'Hora extra' end,
             v_falta.hours, v_stay.extra_hour_price,
             v_stay.expected_out_at + make_interval(hours => v_falta.counted::int),
             v_stay.expected_out_at + make_interval(hours => (v_falta.counted + v_falta.hours)::int),
             v_stay.expected_out_at, auth.uid()
        from public.hotel_rates r where r.id = v_stay.rate_id;
    end if;
  end if;

  if v_falta.nights > 0 or v_falta.hours > 0 then
    update public.hotel_stays set charging = null where id = p_stay_id;
  end if;
  perform set_config('sellalles.hotel_reloj', '', true);
  return v_falta.until_at;
end;
$function$$def$, chr(13), '');
end;
$parche$;

-- -----------------------------------------------------------------------------
-- 6. RPC: reservas
-- -----------------------------------------------------------------------------

-- Recepción «crear». Ver `_hotel_guardar_reserva` para las claves de `p`.
create or replace function public.hotel_reservar(p jsonb)
returns public.hotel_reservations
language plpgsql
security definer
set search_path = public
as $$
begin
  return public._hotel_guardar_reserva(null, p);
end;
$$;

-- Recepción «editar», solo confirmadas.
create or replace function public.hotel_editar_reserva(p_id uuid, p jsonb)
returns public.hotel_reservations
language plpgsql
security definer
set search_path = public
as $$
begin
  if p_id is null then
    raise exception 'Reserva no encontrada.';
  end if;
  return public._hotel_guardar_reserva(p_id, p);
end;
$$;

-- Con motivo. No baja ninguna cuenta: no va al reporte de anulaciones.
create or replace function public.hotel_cancelar_reserva(p_id uuid, p_reason text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_reason text := nullif(btrim(p_reason), '');
begin
  perform public._hotel_tomar_reserva(p_id, 'edit');
  if v_reason is null then
    raise exception 'Escribe el motivo.';
  end if;
  update public.hotel_reservations
     set status = 'cancelled', closed_reason = v_reason, closed_at = now(), closed_by = auth.uid(), updated_at = now()
   where id = p_id;
end;
$$;

-- «No llegó»: lo marca recepción desde la hora de llegada; nada se marca solo. El motivo se
-- admite, pero no se pide.
create or replace function public.hotel_no_llego(p_id uuid, p_reason text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_res public.hotel_reservations%rowtype;
begin
  v_res := public._hotel_tomar_reserva(p_id, 'edit');
  if now() < v_res.arrives_at then
    raise exception 'Todavía no es la hora de llegada.';
  end if;
  update public.hotel_reservations
     set status = 'no_show', closed_reason = nullif(btrim(p_reason), ''), closed_at = now(), closed_by = auth.uid(),
         updated_at = now()
   where id = p_id;
end;
$$;

-- Da entrada con la habitación, la tarifa y el precio de la reserva.
--   Por noche: desde el día de llegada hasta el día antes de la salida, por el día de la noche
--   (antes del corte todavía es la de ayer). Se cobran las noches que quedan hasta la salida
--   reservada (`nochesQueQuedan`): quien llega un día tarde no paga la noche perdida.
--   Por horas: desde la llegada menos la gracia y hasta su salida. Las horas cuentan desde que
--   entra.
-- Sin `p_customer_id`, el cliente de la reserva. Para `p_guest`, ver `_hotel_poner_huesped`.
create or replace function public.hotel_entrada_de_reserva(p_id uuid, p_guest jsonb, p_customer_id uuid, p_notes text)
returns public.hotel_stays
language plpgsql
security definer
set search_path = public
as $$
declare
  v_res    public.hotel_reservations%rowtype;
  v_set    public.hotel_settings%rowtype;
  v_ahora  timestamp := now() at time zone 'America/Santo_Domingo';
  v_llega  timestamp;
  v_base   date;
  v_sale   date;
  v_hora   text;
  v_noches int;
  v_stay   public.hotel_stays%rowtype;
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
  -- El precio congelado al reservar, en la estadía (las noches que vengan) y en su habitación.
  update public.hotel_stays set unit_price = v_res.unit_price where id = v_stay.id;
  update public.hotel_charges set unit_price = v_res.unit_price
   where stay_id = v_stay.id and kind = 'lodging' and status = 'active';
  perform public._hotel_exigir_total(public._hotel_valor(v_stay.id));
  update public.hotel_reservations set stay_id = v_stay.id where id = p_id;

  select * into v_stay from public.hotel_stays where id = v_stay.id;
  return v_stay;
end;
$$;

-- -----------------------------------------------------------------------------
-- 7. RPC: bloqueos
-- -----------------------------------------------------------------------------

-- Recepción «editar». Con motivo, y no antes de hoy.
create or replace function public.hotel_bloquear(
  p_branch_id uuid, p_room_id uuid, p_desde date, p_hasta date, p_reason text)
returns public.hotel_room_blocks
language plpgsql
security definer
set search_path = public
as $$
declare
  v_company uuid;
  v_reason  text := nullif(btrim(p_reason), '');
  v_block   public.hotel_room_blocks%rowtype;
begin
  select company_id into v_company from public.branches where id = p_branch_id;
  if v_company is null or not public._hotel_alcance(p_branch_id, v_company) then
    raise exception 'Sucursal no encontrada.';
  end if;
  if not public.hotel_tiene_permiso(p_branch_id, 'hotel', 'edit') then
    raise exception 'Tu rol no permite bloquear habitaciones.';
  end if;
  if not public.is_module_enabled(v_company, 'hotel', false) then
    raise exception 'El módulo de Hotel está apagado.';
  end if;
  if v_reason is null then
    raise exception 'Escribe el motivo.';
  end if;
  if p_desde is null or p_hasta is null then
    raise exception 'Escoge las fechas del bloqueo.';
  end if;
  if p_hasta < p_desde then
    raise exception 'La fecha final no puede ser antes de la inicial.';
  end if;
  if p_hasta - p_desde >= 366 then
    raise exception 'Un bloqueo dura como mucho un año.';
  end if;
  if p_desde < (now() at time zone 'America/Santo_Domingo')::date then
    raise exception 'El bloqueo no puede empezar antes de hoy.';
  end if;
  if not exists (select 1 from public.hotel_rooms where id = p_room_id and branch_id = p_branch_id and is_active) then
    raise exception 'Habitación no encontrada.';
  end if;

  insert into public.hotel_room_blocks (company_id, branch_id, room_id, starts_on, ends_on, reason, created_by)
  values (v_company, p_branch_id, p_room_id, p_desde, p_hasta, v_reason, auth.uid())
  returning * into v_block;
  return v_block;
end;
$$;

create or replace function public.hotel_quitar_bloqueo(p_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_block public.hotel_room_blocks%rowtype;
begin
  select * into v_block from public.hotel_room_blocks where id = p_id;
  if not found or not public._hotel_alcance(v_block.branch_id, v_block.company_id) then
    raise exception 'Bloqueo no encontrado.';
  end if;
  if not public.hotel_tiene_permiso(v_block.branch_id, 'hotel', 'edit') then
    raise exception 'Tu rol no permite bloquear habitaciones.';
  end if;
  if not public.is_module_enabled(v_block.company_id, 'hotel', false) then
    raise exception 'El módulo de Hotel está apagado.';
  end if;

  select * into v_block from public.hotel_room_blocks where id = p_id for update;
  if v_block.removed_at is not null then
    raise exception 'Este bloqueo ya se quitó.';
  end if;
  update public.hotel_room_blocks set removed_at = now(), removed_by = auth.uid() where id = p_id;
end;
$$;

revoke all on function public.hotel_reservar(jsonb) from public, anon, authenticated;
revoke all on function public.hotel_editar_reserva(uuid, jsonb) from public, anon, authenticated;
revoke all on function public.hotel_cancelar_reserva(uuid, text) from public, anon, authenticated;
revoke all on function public.hotel_no_llego(uuid, text) from public, anon, authenticated;
revoke all on function public.hotel_entrada_de_reserva(uuid, jsonb, uuid, text) from public, anon, authenticated;
revoke all on function public.hotel_bloquear(uuid, uuid, date, date, text) from public, anon, authenticated;
revoke all on function public.hotel_quitar_bloqueo(uuid) from public, anon, authenticated;
grant execute on function public.hotel_reservar(jsonb) to authenticated, service_role;
grant execute on function public.hotel_editar_reserva(uuid, jsonb) to authenticated, service_role;
grant execute on function public.hotel_cancelar_reserva(uuid, text) to authenticated, service_role;
grant execute on function public.hotel_no_llego(uuid, text) to authenticated, service_role;
grant execute on function public.hotel_entrada_de_reserva(uuid, jsonb, uuid, text) to authenticated, service_role;
grant execute on function public.hotel_bloquear(uuid, uuid, date, date, text) to authenticated, service_role;
grant execute on function public.hotel_quitar_bloqueo(uuid) to authenticated, service_role;

-- -----------------------------------------------------------------------------
-- 8. Tiempo real y huellas después
-- -----------------------------------------------------------------------------
alter publication supabase_realtime add table public.hotel_reservations, public.hotel_room_blocks;

do $$
begin
  if md5(pg_get_functiondef('public._hotel_correr(uuid)'::regprocedure)) <> '2250f9bcd2f2c5119293b17487132d45' then
    raise exception '_hotel_correr no quedó como se esperaba (md5 %).',
      md5(pg_get_functiondef('public._hotel_correr(uuid)'::regprocedure));
  end if;
  if md5(pg_get_functiondef('public._hotel_ajustes(uuid)'::regprocedure)) <> '746bd6684af73414b30da3cc1e165bc5' then
    raise exception '_hotel_ajustes no quedó como se esperaba (md5 %).',
      md5(pg_get_functiondef('public._hotel_ajustes(uuid)'::regprocedure));
  end if;
  if md5(pg_get_functiondef('public._hotel_poner_huesped(uuid, jsonb, uuid, text)'::regprocedure)) <> '5f8d0ab8fa5d6360df8ce24157be33fe' then
    raise exception '_hotel_poner_huesped no quedó como se esperaba (md5 %).',
      md5(pg_get_functiondef('public._hotel_poner_huesped(uuid, jsonb, uuid, text)'::regprocedure));
  end if;
end;
$$;
