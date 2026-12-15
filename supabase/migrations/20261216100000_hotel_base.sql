-- =============================================================================
-- Hotel (entrega 1): permisos, ajustes, tipos, habitaciones y tarifas.
-- Diseño: docs/superpowers/specs/2026-12-15-hotel-design.md (§5.1, §5.2 y §5.9)
-- Plan:   docs/superpowers/plans/2026-12-15-hotel-entrega-1.md (Task 2)
--
-- Lo que hace:
--   1. Permisos del módulo, como los del Restaurante: hotel (Recepción), hotel-void
--      (anular y perdonar), hotel-housekeeping (Limpieza) y hotel-config (Configuración).
--   2. Ajustes por sucursal, tipos de habitación, habitaciones y tarifas. Ajustes, tipos y
--      habitaciones se escriben por tabla con Configuración «editar»; el estado de la
--      habitación y las tarifas, solo por RPC.
--   3. `hotel_guardar_tarifa`: la tarifa con su artículo del catálogo.
--   4. `hotel_marcar_habitacion`: por limpiar ↔ lista.
--   5. Los roles «Recepción» y «Limpieza» vienen con el módulo.
--   6. Tiempo real para las habitaciones.
--
-- Cada tabla nueva: revoke a public/anon/authenticated y luego solo los grants que
-- necesita. `authenticated` no borra en ninguna: las cosas se apagan. Las funciones
-- `_hotel_*` y las de trigger no las ejecuta nadie por fuera (tampoco service_role).
-- Una sola FK entre el mismo par de tablas, y las claves únicas con dos columnas con FK
-- son índices, no restricciones: si no, los embeds de PostgREST responden 300.
-- =============================================================================

set local lock_timeout = '5s';

-- -----------------------------------------------------------------------------
-- 1. Permisos
-- -----------------------------------------------------------------------------

-- ¿Tiene el usuario este permiso del Hotel en esta sucursal? Lo da el rol que tiene EN
-- la sucursal (profile_branches.role_id). El administrador de la empresa y el super
-- admin, siempre: este atajo no mira la sucursal, así que quien la use comprueba antes
-- el alcance. Sin rol en la fila (dato viejo) no hay permiso: el cajero por defecto
-- (DEFAULT_CASHIER_PERMISSIONS en src/lib/permissions.ts) no trae nada del Hotel.
create or replace function public.hotel_tiene_permiso(p_branch_id uuid, p_resource text, p_action text)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select public.is_company_admin() or public.is_super_admin() or exists (
    select 1
      from public.profile_branches pb
      join public.roles r on r.id = pb.role_id
     where pb.profile_id = auth.uid()
       and pb.branch_id = p_branch_id
       and pb.company_id = public.current_company_id()
       and coalesce(r.permissions -> p_resource, '[]'::jsonb) ? p_action
  );
$$;

-- ¿Puede configurar el Hotel de esta sucursal? La sucursal tiene que ser de la empresa
-- de la fila y de la empresa activa del usuario.
create or replace function public.hotel_puede_configurar(p_branch_id uuid, p_company_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(
    p_company_id = public.current_company_id()
    and exists (select 1 from public.branches b where b.id = p_branch_id and b.company_id = p_company_id)
    and public.hotel_tiene_permiso(p_branch_id, 'hotel-config', 'edit'),
    false);
$$;

-- ¿Ve las estadías de esta sucursal (huéspedes y cuentas)? Es de la empresa activa, la
-- sucursal es suya (o es administrador) y tiene Recepción «ver». Limpieza no.
create or replace function public.hotel_ve_estadias(p_branch_id uuid, p_company_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select public.is_super_admin() or coalesce(
    p_company_id = public.current_company_id()
    and (public.is_company_admin() or p_branch_id in (select public.user_branch_ids()))
    and public.hotel_tiene_permiso(p_branch_id, 'hotel', 'view'),
    false);
$$;

-- ¿La fila (empresa, sucursal) está al alcance del usuario? Super admin; o la empresa es
-- la activa, la sucursal es de esa empresa y (es administrador o la sucursal es suya).
-- Interna: la llaman las RPC antes de mirar el permiso del recurso.
create or replace function public._hotel_alcance(p_branch_id uuid, p_company_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select public.is_super_admin() or coalesce(
    p_company_id = public.current_company_id()
    and exists (select 1 from public.branches b where b.id = p_branch_id and b.company_id = p_company_id)
    and (public.is_company_admin() or p_branch_id in (select public.user_branch_ids())),
    false);
$$;

revoke all on function public.hotel_tiene_permiso(uuid, text, text) from public, anon, authenticated;
revoke all on function public.hotel_puede_configurar(uuid, uuid) from public, anon, authenticated;
revoke all on function public.hotel_ve_estadias(uuid, uuid) from public, anon, authenticated;
revoke all on function public._hotel_alcance(uuid, uuid) from public, anon, authenticated, service_role;
grant execute on function public.hotel_tiene_permiso(uuid, text, text) to authenticated, service_role;
grant execute on function public.hotel_puede_configurar(uuid, uuid) to authenticated, service_role;
grant execute on function public.hotel_ve_estadias(uuid, uuid) to authenticated, service_role;

-- -----------------------------------------------------------------------------
-- 2. Ajustes, tipos, habitaciones y tarifas
-- -----------------------------------------------------------------------------

-- Forma de trabajo de la sucursal. Sin fila valen estos mismos valores de fábrica.
create table public.hotel_settings (
  branch_id              uuid primary key references public.branches(id) on delete cascade,
  company_id             uuid not null default public.current_company_id() references public.companies(id) on delete cascade,
  -- Formas de alquiler: una o las dos.
  rents_nightly          boolean not null default true,
  rents_hourly           boolean not null default true,
  checkout_time          time not null default '13:00',
  -- Quien llega antes de esta hora cuenta como la noche anterior.
  night_cutoff           time not null default '06:00',
  -- Cuándo se cobra la habitación: al entrar o al salir.
  charge_nightly         text not null default 'checkout' check (charge_nightly in ('checkin', 'checkout')),
  charge_hourly          text not null default 'checkin' check (charge_hourly in ('checkin', 'checkout')),
  -- Sumar solo el tiempo extra. Apagados de fábrica (decisión de Louis).
  overtime_hourly        boolean not null default false,
  overtime_nightly       boolean not null default false,
  grace_minutes          integer not null default 15 check (grace_minutes between 0 and 120),
  warn_minutes           integer not null default 15 check (warn_minutes between 0 and 120),
  guest_required_nightly boolean not null default true,
  guest_required_hourly  boolean not null default false,
  -- Al salir, la habitación pasa a «Limpiar».
  housekeeping           boolean not null default true,
  created_at             timestamptz not null default now(),
  updated_at             timestamptz not null default now(),
  constraint hotel_settings_rents check (rents_nightly or rents_hourly)
);
create index hotel_settings_company_idx on public.hotel_settings(company_id);

create or replace function public.hotel_settings_updated_at()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;
revoke all on function public.hotel_settings_updated_at() from public, anon, authenticated, service_role;

create trigger trg_hotel_settings_updated_at
  before update on public.hotel_settings
  for each row execute function public.hotel_settings_updated_at();

-- Tipos de habitación (Sencilla, Suite). La capacidad es solo informativa.
create table public.hotel_room_types (
  id          uuid primary key default gen_random_uuid(),
  company_id  uuid not null default public.current_company_id() references public.companies(id) on delete cascade,
  branch_id   uuid not null references public.branches(id) on delete cascade,
  name        text not null check (btrim(name) <> ''),
  description text,
  capacity    integer check (capacity > 0),
  position    integer not null default 0,
  is_active   boolean not null default true,
  created_at  timestamptz not null default now()
);
-- Para las FK (tipo, sucursal) de habitaciones y tarifas.
create unique index hotel_room_types_id_branch_uq on public.hotel_room_types(id, branch_id);
create index hotel_room_types_branch_idx on public.hotel_room_types(branch_id, position);
create index hotel_room_types_company_idx on public.hotel_room_types(company_id);

-- Habitaciones. La FK lleva la sucursal: el tipo es siempre de la misma sucursal, y un
-- tipo con habitaciones no se muda a otra. El estado lo mueven las RPC. Fuera de servicio
-- = tiene motivo.
create table public.hotel_rooms (
  id                    uuid primary key default gen_random_uuid(),
  company_id            uuid not null default public.current_company_id() references public.companies(id) on delete cascade,
  branch_id             uuid not null references public.branches(id) on delete cascade,
  type_id               uuid not null,
  name                  text not null check (btrim(name) <> ''),
  floor                 text,
  position              integer not null default 0,
  is_active             boolean not null default true,
  status                text not null default 'ready' check (status in ('ready', 'occupied', 'dirty')),
  -- La última vez que se marcó lista, y quién.
  cleaned_at            timestamptz,
  cleaned_by            uuid references public.profiles(id) on delete set null,
  out_of_service_reason text check (btrim(out_of_service_reason) <> ''),
  created_at            timestamptz not null default now(),
  constraint hotel_rooms_type_id_fkey foreign key (type_id, branch_id) references public.hotel_room_types(id, branch_id),
  constraint hotel_rooms_occupied_available check (status <> 'occupied' or (is_active and out_of_service_reason is null))
);
create unique index hotel_rooms_branch_name_uq on public.hotel_rooms(branch_id, lower(name));
create index hotel_rooms_type_idx on public.hotel_rooms(type_id, branch_id);
create index hotel_rooms_cleaned_by_idx on public.hotel_rooms(cleaned_by) where cleaned_by is not null;
create index hotel_rooms_company_idx on public.hotel_rooms(company_id);

-- Una habitación que sigue ocupada no se apaga ni se saca de servicio: el mensaje que ve
-- la gente. El check de la tabla queda como última defensa.
create or replace function public.hotel_proteger_ocupada()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if old.status = 'occupied' and new.status = 'occupied'
     and (not new.is_active or new.out_of_service_reason is not null) then
    raise exception 'La habitación % está ocupada.', old.name;
  end if;
  return new;
end;
$$;
revoke all on function public.hotel_proteger_ocupada() from public, anon, authenticated, service_role;

create trigger trg_hotel_proteger_ocupada
  before update on public.hotel_rooms
  for each row execute function public.hotel_proteger_ocupada();

-- Tarifas de un tipo de habitación, por noche o por horas. Cada una tiene su artículo
-- (`product_id`), que es lo que se vende. `extra_hour_price` es la hora extra (por horas) o
-- el recargo por hora de salida tarde (por noche); null = no lleva. `checkout_time`, solo
-- por noche: la hora de salida propia (null = la de la sucursal).
create table public.hotel_rates (
  id               uuid primary key default gen_random_uuid(),
  company_id       uuid not null default public.current_company_id() references public.companies(id) on delete cascade,
  branch_id        uuid not null references public.branches(id) on delete cascade,
  room_type_id     uuid not null,
  product_id       uuid not null references public.products(id),
  name             text not null check (btrim(name) <> ''),
  kind             text not null check (kind in ('night', 'hours')),
  price            numeric(12,2) not null check (price >= 0),
  hours            integer,
  extra_hour_price numeric(12,2) check (extra_hour_price > 0),
  checkout_time    time,
  is_active        boolean not null default true,
  position         integer not null default 0,
  created_at       timestamptz not null default now(),
  constraint hotel_rates_room_type_id_fkey foreign key (room_type_id, branch_id) references public.hotel_room_types(id, branch_id),
  constraint hotel_rates_hours check ((kind = 'hours') = (hours is not null and hours > 0))
);
create unique index hotel_rates_product_uq on public.hotel_rates(product_id);
create index hotel_rates_type_idx on public.hotel_rates(room_type_id, branch_id);
create index hotel_rates_branch_idx on public.hotel_rates(branch_id, position);
create index hotel_rates_company_idx on public.hotel_rates(company_id);

-- RLS. Ver: la empresa activa y (administrador o sucursal suya), o super admin; sin pedir
-- permiso del Hotel, porque Limpieza ve las habitaciones y el POS lee las tarifas para
-- esconder sus artículos del buscador. Escribir: Configuración «editar» en la sucursal.
-- Sin política de borrar, y las tarifas sin ninguna de escribir.
alter table public.hotel_settings enable row level security;
alter table public.hotel_room_types enable row level security;
alter table public.hotel_rooms enable row level security;
alter table public.hotel_rates enable row level security;

create policy hotel_settings_select on public.hotel_settings
  for select using (
    (company_id = public.current_company_id()
      and (public.is_company_admin() or branch_id in (select public.user_branch_ids())))
    or public.is_super_admin()
  );
create policy hotel_settings_insert on public.hotel_settings
  for insert with check (public.hotel_puede_configurar(branch_id, company_id) or public.is_super_admin());
create policy hotel_settings_update on public.hotel_settings
  for update using (public.hotel_puede_configurar(branch_id, company_id) or public.is_super_admin())
  with check (public.hotel_puede_configurar(branch_id, company_id) or public.is_super_admin());

create policy hotel_room_types_select on public.hotel_room_types
  for select using (
    (company_id = public.current_company_id()
      and (public.is_company_admin() or branch_id in (select public.user_branch_ids())))
    or public.is_super_admin()
  );
create policy hotel_room_types_insert on public.hotel_room_types
  for insert with check (public.hotel_puede_configurar(branch_id, company_id) or public.is_super_admin());
create policy hotel_room_types_update on public.hotel_room_types
  for update using (public.hotel_puede_configurar(branch_id, company_id) or public.is_super_admin())
  with check (public.hotel_puede_configurar(branch_id, company_id) or public.is_super_admin());

create policy hotel_rooms_select on public.hotel_rooms
  for select using (
    (company_id = public.current_company_id()
      and (public.is_company_admin() or branch_id in (select public.user_branch_ids())))
    or public.is_super_admin()
  );
create policy hotel_rooms_insert on public.hotel_rooms
  for insert with check (public.hotel_puede_configurar(branch_id, company_id) or public.is_super_admin());
create policy hotel_rooms_update on public.hotel_rooms
  for update using (public.hotel_puede_configurar(branch_id, company_id) or public.is_super_admin())
  with check (public.hotel_puede_configurar(branch_id, company_id) or public.is_super_admin());

create policy hotel_rates_select on public.hotel_rates
  for select using (
    (company_id = public.current_company_id()
      and (public.is_company_admin() or branch_id in (select public.user_branch_ids())))
    or public.is_super_admin()
  );

revoke all on table public.hotel_settings from public, anon, authenticated;
revoke all on table public.hotel_room_types from public, anon, authenticated;
revoke all on table public.hotel_rooms from public, anon, authenticated;
revoke all on table public.hotel_rates from public, anon, authenticated;
grant select, insert, update on public.hotel_settings to authenticated;
grant select, insert, update on public.hotel_room_types to authenticated;
-- El estado, quién limpió y cuándo no se escriben por tabla: solo estas columnas. La
-- empresa y la sucursal se ponen al crearla y no cambian: una habitación no se muda con su
-- huésped dentro. Por eso la pantalla inserta o actualiza, pero no hace upsert.
grant select,
      insert (company_id, branch_id, type_id, name, floor, position, is_active, out_of_service_reason),
      update (type_id, name, floor, position, is_active, out_of_service_reason)
  on public.hotel_rooms to authenticated;
grant select on public.hotel_rates to authenticated;
grant select, insert, update, delete on public.hotel_settings to service_role;
grant select, insert, update, delete on public.hotel_room_types to service_role;
grant select, insert, update, delete on public.hotel_rooms to service_role;
grant select, insert, update, delete on public.hotel_rates to service_role;

-- Con la empresa suspendida no se escribe, como en las demás tablas del negocio.
create trigger trg_bloquear_empresa_suspendida before insert or update or delete on public.hotel_settings
  for each row execute function public.bloquear_si_empresa_suspendida();
create trigger trg_bloquear_empresa_suspendida before insert or update or delete on public.hotel_room_types
  for each row execute function public.bloquear_si_empresa_suspendida();
create trigger trg_bloquear_empresa_suspendida before insert or update or delete on public.hotel_rooms
  for each row execute function public.bloquear_si_empresa_suspendida();
create trigger trg_bloquear_empresa_suspendida before insert or update or delete on public.hotel_rates
  for each row execute function public.bloquear_si_empresa_suspendida();

-- -----------------------------------------------------------------------------
-- 3. Guardar una tarifa (y su artículo)
-- -----------------------------------------------------------------------------

-- Claves de `p`: id, room_type_id, name, kind, price, hours, extra_hour_price,
-- checkout_time, itbis (true), is_active, position. Con `id` actualiza, y la clave que no
-- viene deja el valor que ya tenía. Un null en `extra_hour_price` o `checkout_time` lo quita;
-- en `itbis`, `is_active` o `position` es como no mandarlo. La sucursal y la empresa salen
-- del tipo de habitación.
--
-- El artículo es un servicio sin existencias con el nombre «{tipo} · {tarifa}», como los de
-- `taller_guardar_servicio`. Al actualizar no se tocan su costo ni su unidad.
--
-- security definer porque nadie escribe `hotel_rates` por tabla: por eso comprueba aquí el
-- alcance y el permiso antes de tocar nada.
create or replace function public.hotel_guardar_tarifa(p jsonb)
returns public.hotel_rates
language plpgsql
security definer
set search_path = public
as $$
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
    v_base := '{"itbis": true, "is_active": true, "position": 0}';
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
      (company_id, branch_id, room_type_id, product_id, name, kind, price, hours, extra_hour_price, checkout_time, is_active, position)
    values
      (v_type.company_id, v_type.branch_id, v_type.id, v_prod, v_name, v_kind, v_price, v_hours, v_extra, v_checkout, v_active, v_position)
    returning * into v_rate;
  else
    update public.products
       set name = v_type.name || ' · ' || v_name, price = v_price, itbis = v_itbis,
           tracks_stock = false, es_servicio = true, is_active = v_active
     where id = v_rate.product_id;

    update public.hotel_rates
       set room_type_id = v_type.id, name = v_name, kind = v_kind, price = v_price, hours = v_hours,
           extra_hour_price = v_extra, checkout_time = v_checkout, is_active = v_active, position = v_position
     where id = v_id
    returning * into v_rate;
  end if;

  return v_rate;
end;
$$;

revoke all on function public.hotel_guardar_tarifa(jsonb) from public, anon, authenticated;
grant execute on function public.hotel_guardar_tarifa(jsonb) to authenticated, service_role;

-- -----------------------------------------------------------------------------
-- 4. Limpieza
-- -----------------------------------------------------------------------------

-- Marca una habitación como lista (p_limpia) o por limpiar. Ocupada, no: la mueve la
-- estadía. Lo hace limpieza o recepción.
create or replace function public.hotel_marcar_habitacion(p_room_id uuid, p_limpia boolean)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_room public.hotel_rooms%rowtype;
begin
  if p_limpia is null then
    raise exception 'Di si la habitación queda lista o por limpiar.';
  end if;
  select * into v_room from public.hotel_rooms where id = p_room_id;
  if not found or not public._hotel_alcance(v_room.branch_id, v_room.company_id) then
    raise exception 'Habitación no encontrada.';
  end if;
  if not (public.hotel_tiene_permiso(v_room.branch_id, 'hotel-housekeeping', 'edit')
          or public.hotel_tiene_permiso(v_room.branch_id, 'hotel', 'edit')) then
    raise exception 'Tu rol no permite marcar habitaciones.';
  end if;

  -- Se vuelve a leer con candado: pudo ocuparse mientras tanto.
  select * into v_room from public.hotel_rooms where id = p_room_id for update;
  if v_room.status = 'occupied' then
    raise exception 'La habitación % está ocupada.', v_room.name;
  end if;

  if p_limpia then
    update public.hotel_rooms set status = 'ready', cleaned_at = now(), cleaned_by = auth.uid() where id = p_room_id;
  else
    update public.hotel_rooms set status = 'dirty' where id = p_room_id;
  end if;
end;
$$;

revoke all on function public.hotel_marcar_habitacion(uuid, boolean) from public, anon, authenticated;
grant execute on function public.hotel_marcar_habitacion(uuid, boolean) to authenticated, service_role;

-- -----------------------------------------------------------------------------
-- 5. Los roles «Recepción» y «Limpieza» vienen con el módulo
-- -----------------------------------------------------------------------------

-- Igual que `_restaurante_roles_de_sistema`: si la empresa ya tiene un rol con ese nombre
-- y sin clave, se adopta con los permisos que tenga, en vez de crear otro igual.
create or replace function public._hotel_roles_de_sistema(p_company_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  -- Adoptar los que ya existen por nombre y sin clave.
  update public.roles set key = 'recepcion', is_system = true
   where company_id = p_company_id and key is null and name = 'Recepción'
     and not exists (select 1 from public.roles where company_id = p_company_id and key = 'recepcion');
  update public.roles set key = 'limpieza', is_system = true
   where company_id = p_company_id and key is null and name = 'Limpieza'
     and not exists (select 1 from public.roles where company_id = p_company_id and key = 'limpieza');

  insert into public.roles (company_id, name, key, is_system, description, permissions)
  values
    (p_company_id, 'Recepción', 'recepcion', true, 'Da entrada y salida, lleva la cuenta de la habitación y la cobra.',
     '{"hotel":["view","create","edit"],"hotel-housekeeping":["view","edit"],"pos":["view","create"],"caja":["view","create"],"dashboard":["view"]}'::jsonb),
    (p_company_id, 'Limpieza', 'limpieza', true, 'Ve las habitaciones, sin dinero ni huéspedes, y las marca listas.',
     '{"hotel-housekeeping":["view","edit"]}'::jsonb)
  on conflict (company_id, key) where key is not null do nothing;

  -- El administrador: solo las claves que le falten; las que ya tiene no se tocan.
  update public.roles r
     set permissions = r.permissions || (
       select coalesce(jsonb_object_agg(k.key, k.actions), '{}'::jsonb)
         from jsonb_each('{"hotel":["view","create","edit"],
                           "hotel-void":["edit"],
                           "hotel-housekeeping":["view","edit"],
                           "hotel-config":["view","edit"]}'::jsonb) as k(key, actions)
        where not (r.permissions ? k.key)
     )
   where r.company_id = p_company_id and r.key = 'admin';
end;
$$;

create or replace function public.hotel_roles_con_el_modulo()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.module_key = 'hotel' and new.enabled then
    perform public._hotel_roles_de_sistema(new.company_id);
  end if;
  return new;
end;
$$;

revoke all on function public._hotel_roles_de_sistema(uuid) from public, anon, authenticated, service_role;
revoke all on function public.hotel_roles_con_el_modulo() from public, anon, authenticated, service_role;

create trigger trg_hotel_roles_con_el_modulo
  after insert or update of enabled on public.company_modules
  for each row execute function public.hotel_roles_con_el_modulo();

-- -----------------------------------------------------------------------------
-- 6. Tiempo real
-- -----------------------------------------------------------------------------
alter publication supabase_realtime add table public.hotel_rooms;
