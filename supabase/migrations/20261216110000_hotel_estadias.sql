-- =============================================================================
-- Hotel (entrega 1): estadías, tiempo extra y cuenta.
-- Diseño: docs/superpowers/specs/2026-12-15-hotel-design.md (§5.3 y §5.5)
-- Plan:   docs/superpowers/plans/2026-12-15-hotel-entrega-1.md (Task 3)
--
-- Lo que hace:
--   1. Tablas: la estadía, los cargos de su cuenta y la bitácora. Se leen por RLS
--      (`hotel_ve_estadias`) y se escriben SOLO por RPC. Una tarifa usada no cambia de
--      forma (por noche ↔ por horas).
--   2. Las reglas de la salida y del tiempo extra, iguales a las de src/lib/hotel.ts
--      (`salidaPrevista` y `tiempoExtra`). Si cambias una, cambia la otra.
--   3. El reloj, `_hotel_correr`: suma a la cuenta el tiempo extra que ya pasó, si la
--      estadía lo cobra.
--   4. Las RPC: entrada, huésped, noches, horas, tarifa, habitación, precio, productos,
--      perdonar y anular.
--   5. Columnas de la venta: `sales.hotel_stay_id` y `sale_items.hotel_charge_id`. Las
--      llena la migración del cobro (20261216120000); aquí solo se leen, para saber qué
--      está cobrado. Van al final: bloquean las ventas de todas las empresas mientras
--      termina la transacción.
--
-- Toda RPC que toca una estadía hace lo mismo, en este orden:
--   a. `_hotel_tomar`: alcance, permiso, candado de la estadía y el reloj hasta ahora.
--   b. El total de la cuenta antes (`_hotel_valor`).
--   c. El cambio y, si movió la salida o el precio, el reloj otra vez.
--   d. `_hotel_registrar`: si el total bajó exige `hotel-void` y motivo; anota la bitácora.
-- Lo que sube la cuenta es libre; lo que la baja, no, venga por donde venga.
--
-- Candados, siempre en este orden: la estadía, luego las habitaciones por id.
-- =============================================================================

set local lock_timeout = '5s';

-- -----------------------------------------------------------------------------
-- 1. Tablas
-- -----------------------------------------------------------------------------

-- Una habitación ocupada por alguien. La tarifa va congelada: nombre, forma, precio, hora
-- extra, hora de salida y si cobra el tiempo extra solo (el interruptor de la sucursal al
-- entrar o al cambiar de tarifa). Los datos del huésped viven aquí, no en Clientes.
create table public.hotel_stays (
  id                uuid primary key default gen_random_uuid(),
  company_id        uuid not null references public.companies(id) on delete cascade,
  branch_id         uuid not null references public.branches(id) on delete cascade,
  -- El número de la estadía en su sucursal: 1, 2, 3…
  number            integer not null,
  room_id           uuid not null references public.hotel_rooms(id),
  rate_id           uuid not null references public.hotel_rates(id),
  rate_name         text not null,
  kind              text not null check (kind in ('night', 'hours')),
  unit_price        numeric(12,2) not null check (unit_price >= 0 and unit_price <> 'NaN'),
  extra_hour_price  numeric(12,2) check (extra_hour_price > 0 and extra_hour_price <> 'NaN'),
  charges_overtime  boolean not null default false,
  checkout_time     time not null,
  status            text not null default 'in_house' check (status in ('in_house', 'checked_out', 'void')),
  checked_in_at     timestamptz not null default now(),
  expected_out_at   timestamptz not null,
  checked_out_at    timestamptz,
  guest_name        text,
  guest_doc_type    text check (guest_doc_type in ('cedula', 'passport', 'other')),
  guest_doc         text,
  guest_nationality text,
  guest_phone       text,
  guest_plate       text,
  -- [{"name": "…", "doc": "…"}]
  companions        jsonb not null default '[]' check (jsonb_typeof(companions) = 'array'),
  -- A nombre de quién se factura, si no es consumidor final.
  customer_id       uuid references public.customers(id) on delete set null,
  notes             text,
  -- Las líneas que se están cobrando (las pone el cobro). Cualquier cambio de la cuenta
  -- las borra, y la venta de un carrito viejo no entra.
  charging          jsonb,
  -- Mientras se paga y se sale, el reloj se aguanta: hasta `hold_until` se cuenta como si
  -- fuera `hold_at`.
  hold_at           timestamptz,
  hold_until        timestamptz,
  -- Cerrada sin pagar: cuánto faltó y por qué. Sin tope de cifras, como los montos de la
  -- bitácora: si la cuenta no cupiera aquí, la estadía no se podría cerrar ni anular.
  unpaid_amount     numeric,
  closed_reason     text,
  opened_by         uuid references public.profiles(id) on delete set null,
  created_at        timestamptz not null default now()
);
create unique index hotel_stays_branch_number_uq on public.hotel_stays(branch_id, number);
-- El candado contra dos huéspedes en la misma habitación.
create unique index hotel_stays_room_in_house_uq on public.hotel_stays(room_id) where status = 'in_house';
create index hotel_stays_branch_status_idx on public.hotel_stays(branch_id, status);
create index hotel_stays_room_idx on public.hotel_stays(room_id);
create index hotel_stays_rate_idx on public.hotel_stays(rate_id);
create index hotel_stays_customer_idx on public.hotel_stays(customer_id) where customer_id is not null;
create index hotel_stays_opened_by_idx on public.hotel_stays(opened_by) where opened_by is not null;
create index hotel_stays_company_idx on public.hotel_stays(company_id);

-- La cuenta. `lodging` es la habitación, `extra` el tiempo extra y `product` lo del
-- inventario. `waived` = perdonado; `void` = quitado o reemplazado: ninguno de los dos vale.
-- `for_out_at` dice de qué salida es un extra que sumó el reloj; null = horas agregadas a
-- mano. `created_by` es quien tenía la cuenta abierta: lo que sumó el reloj también lo lleva.
-- `NaN` se rechaza aparte porque para Postgres es mayor que cero, y con un cargo así la cuenta
-- no «bajaría» nunca.
create table public.hotel_charges (
  id             uuid primary key default gen_random_uuid(),
  company_id     uuid not null references public.companies(id) on delete cascade,
  branch_id      uuid not null references public.branches(id) on delete cascade,
  stay_id        uuid not null references public.hotel_stays(id) on delete cascade,
  kind           text not null check (kind in ('lodging', 'extra', 'product')),
  rate_id        uuid references public.hotel_rates(id),
  product_id     uuid not null references public.products(id),
  name           text not null,
  quantity       numeric(12,2) not null check (quantity > 0 and quantity <> 'NaN'),
  unit_price     numeric(12,2) not null check (unit_price >= 0 and unit_price <> 'NaN'),
  -- Qué tiempo cubre; un producto no lleva.
  from_at        timestamptz,
  to_at          timestamptz,
  for_out_at     timestamptz,
  status         text not null default 'active' check (status in ('active', 'waived', 'void')),
  -- La parte que se cobró y se devolvió: ni vale ni vuelve a estar por cobrar.
  returned_value numeric(12,2) not null default 0 check (returned_value >= 0),
  created_by     uuid,
  created_at     timestamptz not null default now(),
  constraint hotel_charges_stay_time check (
    (kind = 'product') = (rate_id is null)
    and (kind = 'product' or (from_at is not null and to_at is not null)))
);
create index hotel_charges_stay_idx on public.hotel_charges(stay_id);
create index hotel_charges_product_idx on public.hotel_charges(product_id);
create index hotel_charges_rate_idx on public.hotel_charges(rate_id) where rate_id is not null;
create index hotel_charges_branch_idx on public.hotel_charges(branch_id);
create index hotel_charges_company_idx on public.hotel_charges(company_id);

-- Lo que hizo una persona con la estadía: quién, cuándo, cuánto valía la cuenta antes y
-- después, y por qué. `details` dice qué había antes (claves `from_…`; en `edit_guest`, `from`
-- con las columnas de la estadía que cambiaron). Lo que suma el reloj solo no se anota aquí, y
-- un producto agregado se ve en su cargo.
create table public.hotel_log (
  id            uuid primary key default gen_random_uuid(),
  company_id    uuid not null references public.companies(id) on delete cascade,
  branch_id     uuid not null references public.branches(id) on delete cascade,
  stay_id       uuid not null references public.hotel_stays(id) on delete cascade,
  action        text not null check (action in (
                  'void_stay', 'remove_nights', 'change_rate', 'change_room', 'change_price', 'remove_charge',
                  'waive_extra', 'closed_unpaid', 'late_no_charge', 'add_nights', 'add_hours', 'edit_guest')),
  is_reduction  boolean not null,
  amount_before numeric not null,
  amount_after  numeric not null,
  reason        text,
  details       jsonb not null default '{}',
  user_id       uuid references public.profiles(id) on delete set null,
  created_at    timestamptz not null default now()
);
create index hotel_log_stay_idx on public.hotel_log(stay_id);
create index hotel_log_branch_idx on public.hotel_log(branch_id, created_at);
create index hotel_log_user_idx on public.hotel_log(user_id) where user_id is not null;
create index hotel_log_company_idx on public.hotel_log(company_id);

-- Solo se leen, y solo con Recepción «ver» en la sucursal: llevan datos del huésped y dinero.
alter table public.hotel_stays enable row level security;
alter table public.hotel_charges enable row level security;
alter table public.hotel_log enable row level security;

create policy hotel_stays_select on public.hotel_stays
  for select using (public.hotel_ve_estadias(branch_id, company_id));
create policy hotel_charges_select on public.hotel_charges
  for select using (public.hotel_ve_estadias(branch_id, company_id));
create policy hotel_log_select on public.hotel_log
  for select using (public.hotel_ve_estadias(branch_id, company_id));

revoke all on table public.hotel_stays from public, anon, authenticated;
revoke all on table public.hotel_charges from public, anon, authenticated;
revoke all on table public.hotel_log from public, anon, authenticated;
grant select on public.hotel_stays to authenticated;
grant select on public.hotel_charges to authenticated;
grant select on public.hotel_log to authenticated;
grant select, insert, update, delete on public.hotel_stays to service_role;
grant select, insert, update, delete on public.hotel_charges to service_role;
grant select, insert, update, delete on public.hotel_log to service_role;

create trigger trg_bloquear_empresa_suspendida before insert or update or delete on public.hotel_stays
  for each row execute function public.bloquear_si_empresa_suspendida();
create trigger trg_bloquear_empresa_suspendida before insert or update or delete on public.hotel_charges
  for each row execute function public.bloquear_si_empresa_suspendida();
create trigger trg_bloquear_empresa_suspendida before insert or update or delete on public.hotel_log
  for each row execute function public.bloquear_si_empresa_suspendida();

-- Una tarifa con estadías no cambia de forma. Se mira en los cargos: cada estadía nace con
-- el de su tarifa, y ahí quedan también las que después cambiaron a otra.
create or replace function public.hotel_proteger_forma()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if exists (select 1 from public.hotel_charges where rate_id = old.id) then
    raise exception 'Esta tarifa ya se usó. Crea otra y apaga esta.';
  end if;
  return new;
end;
$$;
revoke all on function public.hotel_proteger_forma() from public, anon, authenticated, service_role;

create trigger trg_hotel_proteger_forma
  before update of kind on public.hotel_rates
  for each row when (new.kind is distinct from old.kind)
  execute function public.hotel_proteger_forma();

-- -----------------------------------------------------------------------------
-- 2. Reglas (las mismas de src/lib/hotel.ts)
-- -----------------------------------------------------------------------------

-- `salidaPrevista`. `p_cantidad` son noches u horas. Por noche: quien llega antes del corte
-- cuenta como la noche anterior, y una hora de salida que no es posterior a la entrada
-- (Amanecida, 22:00 → 08:00) es la del día siguiente.
create or replace function public._hotel_salida_prevista(
  p_kind text, p_entrada timestamptz, p_cantidad int, p_salida time, p_corte time)
returns timestamptz
language plpgsql
immutable
set search_path = public
as $$
declare
  v_local  timestamp := p_entrada at time zone 'America/Santo_Domingo';
  v_dia    date := v_local::date;
  v_salida timestamp;
begin
  if p_kind = 'hours' then
    return p_entrada + make_interval(hours => p_cantidad);
  end if;
  if v_local::time < p_corte then
    v_dia := v_dia - 1;
  end if;
  v_salida := (v_dia + p_cantidad) + p_salida;
  if v_salida <= v_local then
    v_salida := v_salida + interval '1 day';
  end if;
  return v_salida at time zone 'America/Santo_Domingo';
end;
$$;

-- `tiempoExtra`, sin el monto. Pasada la gracia, cada hora empezada cuenta, desde la hora
-- de salida. Por noche, cuando esas horas valen lo que una noche (o son 24), son una noche
-- más: la salida corre un día y se vuelve a contar. `hours` son las que quedan después de
-- correrla. Sin precio extra no hay nada.
create or replace function public._hotel_extra(
  p_kind text, p_out timestamptz, p_at timestamptz, p_gracia int, p_extra numeric, p_noche numeric)
returns table (nights int, hours int)
language plpgsql
immutable
set search_path = public
as $$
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
      exit when p_kind <> 'night' or (hours * p_extra < p_noche and hours < 24);
      nights := nights + 1;
      hours := 0;
      v_out := v_out + interval '24 hours';
    end loop;
  end if;
  return next;
end;
$$;

-- -----------------------------------------------------------------------------
-- 3. La cuenta y el reloj (internas)
-- -----------------------------------------------------------------------------

-- Los ajustes de la sucursal. Sin fila, los de fábrica: los mismos `default` de la tabla.
create or replace function public._hotel_ajustes(p_branch_id uuid)
returns public.hotel_settings
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v public.hotel_settings%rowtype;
begin
  select * into v from public.hotel_settings where branch_id = p_branch_id;
  if not found then
    v.branch_id := p_branch_id;
    v.rents_nightly := true;
    v.rents_hourly := true;
    v.checkout_time := '13:00';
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
$$;

-- Lo que vale la cuenta: la suma de los cargos activos, sin lo devuelto.
create or replace function public._hotel_valor(p_stay_id uuid)
returns numeric
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(sum(round(quantity * unit_price, 2) - returned_value), 0)
    from public.hotel_charges
   where stay_id = p_stay_id and status = 'active'
$$;

-- El total de una venta es numeric(12,2), y encima de la cuenta pueden ir el ITBIS (18 %) y el
-- 10 % de ley. Se mira en todo lo que sube la cuenta, menos en el reloj: ese no se detiene
-- nunca, o la estadía quedaría trancada.
create or replace function public._hotel_exigir_total(p_valor numeric)
returns void
language plpgsql
immutable
set search_path = public
as $$
begin
  if p_valor * 1.28 > 9999999999.99 then
    raise exception 'La cuenta sería demasiado grande para una factura. Revisa la cantidad y el precio.';
  end if;
end;
$$;

-- Lo cobrado de un cargo, sin lo devuelto, en las ventas vivas. (En plpgsql, como la
-- siguiente, porque la columna de la línea nace al final de este archivo.)
create or replace function public._hotel_cobrado(p_charge_id uuid)
returns numeric
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  return (
    select coalesce(sum(round((si.quantity - si.returned_quantity) * coalesce(si.custom_price, si.price), 2)), 0)
      from public.sale_items si
      join public.sales s on s.id = si.sale_id
     where si.hotel_charge_id = p_charge_id and s.cancelled_at is null);
end;
$$;

-- ¿Alguna venta viva trae una línea de este cargo? Si no, está sin cobrar.
create or replace function public._hotel_en_venta(p_charge_id uuid)
returns boolean
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  return exists (
    select 1
      from public.sale_items si
      join public.sales s on s.id = si.sale_id
     where si.hotel_charge_id = p_charge_id and s.cancelled_at is null);
end;
$$;

-- Las horas extra ya contadas de una salida: las activas y las perdonadas. Contar las
-- perdonadas evita que el reloj las vuelva a sumar.
create or replace function public._hotel_horas_contadas(p_stay_id uuid, p_out timestamptz)
returns numeric
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(sum(quantity), 0)
    from public.hotel_charges
   where stay_id = p_stay_id and kind = 'extra' and status in ('active', 'waived') and for_out_at = p_out
$$;

-- Agrega noches al precio de la estadía y corre la salida. Van al último cargo de
-- habitación si es de la misma tarifa y precio y nadie lo ha cobrado; si no, a uno nuevo.
-- Los extra de la salida vieja dejan de valer: la noche nueva ya cubre esas horas. Quien
-- llama ya tiene la estadía bloqueada.
create or replace function public._hotel_sumar_noches(p_stay_id uuid, p_noches int)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_stay   public.hotel_stays%rowtype;
  v_ultimo public.hotel_charges%rowtype;
  v_out    timestamptz;
begin
  select * into v_stay from public.hotel_stays where id = p_stay_id;
  v_out := v_stay.expected_out_at + make_interval(hours => 24 * p_noches);

  update public.hotel_charges
     set status = 'void'
   where stay_id = p_stay_id and kind = 'extra' and status = 'active' and for_out_at = v_stay.expected_out_at;

  select * into v_ultimo from public.hotel_charges
   where stay_id = p_stay_id and kind = 'lodging' and status = 'active'
   order by from_at desc, created_at desc, id desc
   limit 1;
  if found and v_ultimo.rate_id = v_stay.rate_id and v_ultimo.unit_price = v_stay.unit_price
     and not public._hotel_en_venta(v_ultimo.id) then
    update public.hotel_charges set quantity = quantity + p_noches, to_at = v_out where id = v_ultimo.id;
  else
    insert into public.hotel_charges
      (company_id, branch_id, stay_id, kind, rate_id, product_id, name, quantity, unit_price, from_at, to_at, created_by)
    select v_stay.company_id, v_stay.branch_id, v_stay.id, 'lodging', r.id, r.product_id, v_stay.rate_name,
           p_noches, v_stay.unit_price, v_stay.expected_out_at, v_out, auth.uid()
      from public.hotel_rates r where r.id = v_stay.rate_id;
  end if;

  update public.hotel_stays set expected_out_at = v_out where id = p_stay_id;
end;
$$;

-- Lo que al reloj le falta por contar: las noches de más y, con la salida ya corrida por ellas,
-- las horas (`hours`) que pasan de las ya contadas (`counted`). `until_at` es la hora hasta la
-- que cuenta: ahora, o la del aguante si se está pagando. Solo lee: `_hotel_correr` lo suma, y
-- el mapa (`hotel_saldos`) solo pregunta si dejaría algo por cobrar.
create or replace function public._hotel_por_contar(p_stay_id uuid)
returns table (until_at timestamptz, nights int, counted numeric, hours numeric)
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_stay  public.hotel_stays%rowtype;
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
      select * into v_extra
        from public._hotel_extra(v_stay.kind, v_stay.expected_out_at, until_at,
                                 (public._hotel_ajustes(v_stay.branch_id)).grace_minutes,
                                 v_stay.extra_hour_price, v_stay.unit_price);
      nights := v_extra.nights;
      counted := public._hotel_horas_contadas(p_stay_id, v_stay.expected_out_at + make_interval(hours => 24 * nights));
      hours := greatest(v_extra.hours - counted, 0);
    end if;
  end if;
  return next;
end;
$$;

-- El reloj. Bloquea la estadía y, si sigue en casa y cobra el tiempo extra, suma lo que ya
-- corrió y no estaba contado. Se puede llamar las veces que sea: solo suma la diferencia.
-- Devuelve la hora hasta la que contó: ahora, o la del aguante si se está pagando.
-- El candado es `no key` porque una venta de la estadía ya tomó su llave (`sales.hotel_stay_id`)
-- cuando llega aquí: con `for update`, dos ventas a la vez se trabarían en vez de esperarse.
create or replace function public._hotel_correr(p_stay_id uuid)
returns timestamptz
language plpgsql
security definer
set search_path = public
as $$
declare
  v_falta  record;
  v_stay   public.hotel_stays%rowtype;
  v_ultimo uuid;
begin
  -- Primero el candado: lo que falta se cuenta con lo que dejó guardado quien lo tenía.
  perform 1 from public.hotel_stays where id = p_stay_id for no key update;
  select * into v_falta from public._hotel_por_contar(p_stay_id);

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
  return v_falta.until_at;
end;
$$;

-- Lo primero de toda RPC sobre una estadía: que esté al alcance, que se pueda (`p_recurso`
-- es 'hotel' o 'hotel-void', siempre «editar»), bloquearla y correr el reloj hasta ahora.
-- Devuelve la estadía ya al día. Una anulada no se toca; una que ya salió, solo si
-- `p_solo_en_casa` es false.
create or replace function public._hotel_tomar(p_stay_id uuid, p_recurso text, p_solo_en_casa boolean)
returns public.hotel_stays
language plpgsql
security definer
set search_path = public
as $$
declare
  v_stay public.hotel_stays%rowtype;
begin
  select * into v_stay from public.hotel_stays where id = p_stay_id;
  if not found or not public._hotel_alcance(v_stay.branch_id, v_stay.company_id) then
    raise exception 'Estadía no encontrada.';
  end if;
  if not public.hotel_tiene_permiso(v_stay.branch_id, p_recurso, 'edit') then
    if p_recurso = 'hotel-void' then
      raise exception 'Esto pide el permiso de anular y perdonar.';
    end if;
    raise exception 'Tu rol no permite cambiar estadías.';
  end if;

  perform public._hotel_correr(p_stay_id);
  -- Se vuelve a leer, ya con el candado.
  select * into v_stay from public.hotel_stays where id = p_stay_id;
  if v_stay.status = 'void' then
    raise exception 'Esta estadía está anulada.';
  end if;
  if p_solo_en_casa and v_stay.status <> 'in_house' then
    raise exception 'Este huésped ya salió.';
  end if;
  return v_stay;
end;
$$;

-- La tarifa, el precio y el tiempo que tiene la cuenta, para anotarlos antes de cambiarlos.
-- Por horas, `from_hours` son las de la tarifa; las extra van aparte.
create or replace function public._hotel_antes(p_stay_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select jsonb_strip_nulls(jsonb_build_object(
           'from_rate', s.rate_name,
           'from_price', s.unit_price,
           'from_nights', case s.kind when 'night' then (sum(c.quantity) filter (where c.kind = 'lodging'))::int end,
           'from_hours', case s.kind when 'hours' then
                           (sum(extract(epoch from c.to_at - c.from_at)) filter (where c.kind = 'lodging') / 3600)::int end,
           'from_extra_hours', (sum(c.quantity) filter (where c.kind = 'extra'))::int))
    from public.hotel_stays s
    left join public.hotel_charges c on c.stay_id = s.id and c.status = 'active'
   where s.id = p_stay_id
   group by s.id
$$;

-- Lo último de toda RPC que toca la cuenta: compara con lo que valía antes. Si bajó, exige
-- el permiso de anular y perdonar, y el motivo; si subió, que quepa en una venta. Anota la
-- bitácora y suelta el cobro a medias.
create or replace function public._hotel_registrar(
  p_stay_id uuid, p_action text, p_antes numeric, p_reason text, p_details jsonb)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_stay    public.hotel_stays%rowtype;
  v_despues numeric := public._hotel_valor(p_stay_id);
  v_reason  text := nullif(btrim(p_reason), '');
begin
  select * into v_stay from public.hotel_stays where id = p_stay_id;
  if v_despues < p_antes then
    if not public.hotel_tiene_permiso(v_stay.branch_id, 'hotel-void', 'edit') then
      raise exception 'Bajar la cuenta pide el permiso de anular y perdonar.';
    end if;
    if v_reason is null then
      raise exception 'Escribe el motivo.';
    end if;
  elsif v_despues > p_antes then
    perform public._hotel_exigir_total(v_despues);
  end if;

  insert into public.hotel_log
    (company_id, branch_id, stay_id, action, is_reduction, amount_before, amount_after, reason, details, user_id)
  values
    (v_stay.company_id, v_stay.branch_id, p_stay_id, p_action, v_despues < p_antes, p_antes, v_despues,
     v_reason, coalesce(p_details, '{}'::jsonb), auth.uid());
  update public.hotel_stays set charging = null where id = p_stay_id;
end;
$$;

-- ¿Se puede alquilar? Los mensajes son los mismos al entrar y al cambiar de habitación.
create or replace function public._hotel_exigir_lista(p_room public.hotel_rooms)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if p_room.status = 'occupied' then
    raise exception 'La habitación % está ocupada.', p_room.name;
  end if;
  if p_room.out_of_service_reason is not null then
    raise exception 'La habitación % está fuera de servicio.', p_room.name;
  end if;
  if p_room.status <> 'ready' then
    raise exception 'La habitación % está por limpiar.', p_room.name;
  end if;
end;
$$;

-- El huésped deja la habitación: por limpiar, o lista si la sucursal no usa limpieza.
create or replace function public._hotel_liberar_habitacion(p_room_id uuid)
returns void
language sql
security definer
set search_path = public
as $$
  update public.hotel_rooms
     set status = case when (public._hotel_ajustes(branch_id)).housekeeping then 'dirty' else 'ready' end
   where id = p_room_id
$$;

-- La tarifa que se va a usar: activa, del tipo de la habitación, de una forma que la
-- sucursal alquila y, por noche, con cuántas noches. Queda bloqueada contra cambios: lo que
-- se congela en la estadía es lo que se leyó aquí.
create or replace function public._hotel_tarifa(p_rate_id uuid, p_branch_id uuid, p_type_id uuid, p_noches int)
returns public.hotel_rates
language plpgsql
security definer
set search_path = public
as $$
declare
  v_rate public.hotel_rates%rowtype;
  v_set  public.hotel_settings%rowtype := public._hotel_ajustes(p_branch_id);
begin
  select * into v_rate from public.hotel_rates
   where id = p_rate_id and branch_id = p_branch_id and is_active
     for share;
  if not found then
    raise exception 'Tarifa no encontrada.';
  end if;
  if v_rate.room_type_id <> p_type_id then
    raise exception 'Esa tarifa no es de este tipo de habitación.';
  end if;
  if v_rate.kind = 'night' and not v_set.rents_nightly then
    raise exception 'Esta sucursal no alquila por noche.';
  end if;
  if v_rate.kind = 'hours' and not v_set.rents_hourly then
    raise exception 'Esta sucursal no alquila por horas.';
  end if;
  if v_rate.kind = 'night' and (p_noches is null or p_noches not between 1 and 365) then
    raise exception 'Las noches van de 1 a 365.';
  end if;
  return v_rate;
end;
$$;

-- El nombre y el documento son obligatorios según el ajuste de la sucursal para la forma que
-- tiene la estadía ahora. Se mira al guardar el huésped y al cambiar de tarifa: entrar por
-- horas y pasarse a noche no es un atajo.
create or replace function public._hotel_exigir_huesped(p_stay_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_stay public.hotel_stays%rowtype;
  v_set  public.hotel_settings%rowtype;
begin
  select * into v_stay from public.hotel_stays where id = p_stay_id;
  v_set := public._hotel_ajustes(v_stay.branch_id);
  if (v_stay.guest_name is null or v_stay.guest_doc is null)
     and (case v_stay.kind when 'night' then v_set.guest_required_nightly else v_set.guest_required_hourly end) then
    raise exception 'Escribe el nombre y el documento del huésped.';
  end if;
end;
$$;

-- Le pone la tarifa a la estadía, desde su hora de entrada: la habitación y el tiempo extra
-- que tenía dejan de valer, nace un cargo nuevo, y el interruptor del tiempo extra se lee
-- otra vez de la sucursal para esa forma. Por horas, `p_noches` no cuenta. Devuelve qué había
-- y qué queda, para la bitácora.
create or replace function public._hotel_poner_tarifa(p_stay_id uuid, p_rate public.hotel_rates, p_noches int)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_stay   public.hotel_stays%rowtype;
  v_set    public.hotel_settings%rowtype;
  v_salida time;
  v_out    timestamptz;
  v_antes  jsonb := public._hotel_antes(p_stay_id);
begin
  select * into v_stay from public.hotel_stays where id = p_stay_id;
  v_set := public._hotel_ajustes(v_stay.branch_id);
  v_salida := coalesce(p_rate.checkout_time, v_set.checkout_time);
  v_out := public._hotel_salida_prevista(
    p_rate.kind, v_stay.checked_in_at, case p_rate.kind when 'hours' then p_rate.hours else p_noches end,
    v_salida, v_set.night_cutoff);

  update public.hotel_charges
     set status = 'void'
   where stay_id = p_stay_id and status = 'active' and kind in ('lodging', 'extra');
  update public.hotel_stays
     set rate_id = p_rate.id, rate_name = p_rate.name, kind = p_rate.kind, unit_price = p_rate.price,
         extra_hour_price = p_rate.extra_hour_price, checkout_time = v_salida, expected_out_at = v_out,
         charges_overtime = case p_rate.kind when 'hours' then v_set.overtime_hourly else v_set.overtime_nightly end
   where id = p_stay_id;
  perform public._hotel_exigir_huesped(p_stay_id);
  insert into public.hotel_charges
    (company_id, branch_id, stay_id, kind, rate_id, product_id, name, quantity, unit_price, from_at, to_at, created_by)
  values
    (v_stay.company_id, v_stay.branch_id, p_stay_id, 'lodging', p_rate.id, p_rate.product_id, p_rate.name,
     case p_rate.kind when 'hours' then 1 else p_noches end, p_rate.price, v_stay.checked_in_at, v_out, auth.uid());

  return v_antes || jsonb_build_object('to_rate', p_rate.name, 'to_price', p_rate.price)
         || case p_rate.kind when 'hours' then jsonb_build_object('to_hours', p_rate.hours)
                             else jsonb_build_object('to_nights', p_noches) end;
end;
$$;

-- Huésped, cliente a quien se factura y notas. Es todo lo que había en el formulario: lo que
-- no viene queda vacío. Claves de `p_guest`: name, doc_type ('cedula', 'passport' u 'other'),
-- doc, nationality, phone, plate y companions ([{name, doc}]).
create or replace function public._hotel_poner_huesped(
  p_stay_id uuid, p_guest jsonb, p_customer_id uuid, p_notes text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_stay public.hotel_stays%rowtype;
  v_tipo text := nullif(btrim(p_guest->>'doc_type'), '');
begin
  select * into v_stay from public.hotel_stays where id = p_stay_id;
  if v_tipo not in ('cedula', 'passport', 'other') then
    raise exception 'Escoge el tipo de documento: cédula, pasaporte u otro.';
  end if;

  -- El cliente, con la misma regla que el POS: de la empresa, o de la sucursal, o de una que
  -- comparte sus clientes con ella. El que ya tenía se queda.
  if p_customer_id is distinct from v_stay.customer_id and p_customer_id is not null and not exists (
    select 1 from public.customers c
     where c.id = p_customer_id and c.company_id = v_stay.company_id
       and (c.branch_id is null or c.branch_id = v_stay.branch_id
            or exists (select 1
                         from public.branch_sharing a
                         join public.branch_sharing b on b.company_id = a.company_id and b.scope = a.scope
                        where a.company_id = v_stay.company_id and a.scope = 'clientes'
                          and a.branch_id = c.branch_id and b.branch_id = v_stay.branch_id))
  ) then
    raise exception 'Ese cliente no es de esta sucursal.';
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
$$;

revoke all on function public._hotel_salida_prevista(text, timestamptz, int, time, time) from public, anon, authenticated, service_role;
revoke all on function public._hotel_extra(text, timestamptz, timestamptz, int, numeric, numeric) from public, anon, authenticated, service_role;
revoke all on function public._hotel_ajustes(uuid) from public, anon, authenticated, service_role;
revoke all on function public._hotel_valor(uuid) from public, anon, authenticated, service_role;
revoke all on function public._hotel_exigir_total(numeric) from public, anon, authenticated, service_role;
revoke all on function public._hotel_cobrado(uuid) from public, anon, authenticated, service_role;
revoke all on function public._hotel_en_venta(uuid) from public, anon, authenticated, service_role;
revoke all on function public._hotel_horas_contadas(uuid, timestamptz) from public, anon, authenticated, service_role;
revoke all on function public._hotel_sumar_noches(uuid, int) from public, anon, authenticated, service_role;
revoke all on function public._hotel_por_contar(uuid) from public, anon, authenticated, service_role;
revoke all on function public._hotel_correr(uuid) from public, anon, authenticated, service_role;
revoke all on function public._hotel_tomar(uuid, text, boolean) from public, anon, authenticated, service_role;
revoke all on function public._hotel_antes(uuid) from public, anon, authenticated, service_role;
revoke all on function public._hotel_registrar(uuid, text, numeric, text, jsonb) from public, anon, authenticated, service_role;
revoke all on function public._hotel_exigir_lista(public.hotel_rooms) from public, anon, authenticated, service_role;
revoke all on function public._hotel_liberar_habitacion(uuid) from public, anon, authenticated, service_role;
revoke all on function public._hotel_tarifa(uuid, uuid, uuid, int) from public, anon, authenticated, service_role;
revoke all on function public._hotel_exigir_huesped(uuid) from public, anon, authenticated, service_role;
revoke all on function public._hotel_poner_tarifa(uuid, public.hotel_rates, int) from public, anon, authenticated, service_role;
revoke all on function public._hotel_poner_huesped(uuid, jsonb, uuid, text) from public, anon, authenticated, service_role;

-- -----------------------------------------------------------------------------
-- 4. RPC: entrar y huésped
-- -----------------------------------------------------------------------------

-- La hora de entrada es siempre la de la base. `p_noches` solo cuenta con una tarifa por
-- noche. Para `p_guest`, ver `_hotel_poner_huesped`.
create or replace function public.hotel_dar_entrada(
  p_branch_id uuid, p_room_id uuid, p_rate_id uuid, p_noches int,
  p_guest jsonb, p_customer_id uuid, p_notes text)
returns public.hotel_stays
language plpgsql
security definer
set search_path = public
as $$
declare
  v_company uuid;
  v_room    public.hotel_rooms%rowtype;
  v_rate    public.hotel_rates%rowtype;
  v_number  integer;
  v_stay    public.hotel_stays%rowtype;
  v_indice  text;
begin
  select company_id into v_company from public.branches where id = p_branch_id;
  if v_company is null or not public._hotel_alcance(p_branch_id, v_company) then
    raise exception 'Sucursal no encontrada.';
  end if;
  if not public.hotel_tiene_permiso(p_branch_id, 'hotel', 'create') then
    raise exception 'Tu rol no permite dar entrada.';
  end if;
  if not public.is_module_enabled(v_company, 'hotel', false) then
    raise exception 'El módulo de Hotel está apagado.';
  end if;

  select * into v_room from public.hotel_rooms
   where id = p_room_id and branch_id = p_branch_id and is_active
     for update;
  if not found then
    raise exception 'Habitación no encontrada.';
  end if;
  perform public._hotel_exigir_lista(v_room);
  v_rate := public._hotel_tarifa(p_rate_id, p_branch_id, v_room.type_id, p_noches);

  -- Una entrada a la vez por sucursal: el número no se repite.
  perform pg_advisory_xact_lock(hashtextextended('hotel_stays:' || p_branch_id::text, 0));
  select coalesce(max(number), 0) + 1 into v_number from public.hotel_stays where branch_id = p_branch_id;

  begin
    -- La salida y el resto de la tarifa los pone `_hotel_poner_tarifa`, aquí abajo.
    insert into public.hotel_stays
      (company_id, branch_id, number, room_id, rate_id, rate_name, kind, unit_price, checkout_time, expected_out_at, opened_by)
    values
      (v_company, p_branch_id, v_number, v_room.id, v_rate.id, v_rate.name, v_rate.kind, v_rate.price, '00:00', now(), auth.uid())
    returning * into v_stay;
  exception when unique_violation then
    get stacked diagnostics v_indice = constraint_name;
    if v_indice = 'hotel_stays_room_in_house_uq' then
      raise exception 'La habitación % está ocupada.', v_room.name;
    end if;
    raise;
  end;
  perform public._hotel_poner_huesped(v_stay.id, p_guest, p_customer_id, p_notes);
  perform public._hotel_poner_tarifa(v_stay.id, v_rate, p_noches);
  perform public._hotel_exigir_total(public._hotel_valor(v_stay.id));
  update public.hotel_rooms set status = 'occupied' where id = v_room.id;

  select * into v_stay from public.hotel_stays where id = v_stay.id;
  return v_stay;
end;
$$;

-- También con el huésped ya fuera: un documento mal escrito se corrige, y una venta anulada
-- se puede volver a cobrar a nombre de otro. Lo que decía antes cada dato que cambió queda en la
-- bitácora: poner a otra persona en una estadía ya pagada no puede pasar sin rastro. La cuenta
-- es la misma, así que un cobro a medias sigue.
create or replace function public.hotel_guardar_huesped(
  p_stay_id uuid, p_guest jsonb, p_customer_id uuid, p_notes text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_antes   public.hotel_stays%rowtype;
  v_despues public.hotel_stays%rowtype;
  v_from    jsonb;
  v_valor   numeric;
begin
  v_antes := public._hotel_tomar(p_stay_id, 'hotel', false);
  perform public._hotel_poner_huesped(p_stay_id, p_guest, p_customer_id, p_notes);
  select * into v_despues from public.hotel_stays where id = p_stay_id;

  select jsonb_object_agg(a.key, a.value) into v_from
    from jsonb_each(to_jsonb(v_antes)) a
    join jsonb_each(to_jsonb(v_despues)) d on d.key = a.key
   where a.value <> d.value;
  if v_from is not null then
    v_valor := public._hotel_valor(p_stay_id);
    insert into public.hotel_log
      (company_id, branch_id, stay_id, action, is_reduction, amount_before, amount_after, details, user_id)
    values
      (v_antes.company_id, v_antes.branch_id, p_stay_id, 'edit_guest', false, v_valor, v_valor,
       jsonb_build_object('from', v_from), auth.uid());
  end if;
end;
$$;

-- -----------------------------------------------------------------------------
-- 5. RPC: noches y horas
-- -----------------------------------------------------------------------------

create or replace function public.hotel_agregar_noches(p_stay_id uuid, p_noches int)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_stay  public.hotel_stays%rowtype;
  v_antes numeric;
begin
  v_stay := public._hotel_tomar(p_stay_id, 'hotel', true);
  if v_stay.kind <> 'night' then
    raise exception 'Esta estadía es por horas. Agrega horas o cambia la tarifa.';
  end if;
  if p_noches is null or p_noches not between 1 and 365 then
    raise exception 'Las noches van de 1 a 365.';
  end if;

  v_antes := public._hotel_valor(p_stay_id);
  perform public._hotel_sumar_noches(p_stay_id, p_noches);
  perform public._hotel_correr(p_stay_id);
  perform public._hotel_registrar(p_stay_id, 'add_nights', v_antes, null, jsonb_build_object('nights', p_noches));
end;
$$;

-- La salida nueva cuenta desde las horas extra que ya están en la cuenta, para no cobrar dos
-- veces el rato que ya corrió.
create or replace function public.hotel_agregar_horas(p_stay_id uuid, p_horas int)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_stay  public.hotel_stays%rowtype;
  v_antes numeric;
  v_desde timestamptz;
  v_hasta timestamptz;
begin
  v_stay := public._hotel_tomar(p_stay_id, 'hotel', true);
  if v_stay.kind <> 'hours' then
    raise exception 'Esta estadía es por noche. Agrega noches.';
  end if;
  if v_stay.extra_hour_price is null then
    raise exception 'Esta tarifa no tiene hora extra. Cambia la tarifa.';
  end if;
  if p_horas is null or p_horas not between 1 and 365 then
    raise exception 'Las horas van de 1 a 365.';
  end if;

  v_antes := public._hotel_valor(p_stay_id);
  v_desde := v_stay.expected_out_at
             + make_interval(hours => public._hotel_horas_contadas(p_stay_id, v_stay.expected_out_at)::int);
  v_hasta := v_desde + make_interval(hours => p_horas);
  insert into public.hotel_charges
    (company_id, branch_id, stay_id, kind, rate_id, product_id, name, quantity, unit_price, from_at, to_at, created_by)
  select v_stay.company_id, v_stay.branch_id, p_stay_id, 'extra', r.id, r.product_id, 'Hora extra',
         p_horas, v_stay.extra_hour_price, v_desde, v_hasta, auth.uid()
    from public.hotel_rates r where r.id = v_stay.rate_id;
  update public.hotel_stays set expected_out_at = v_hasta where id = p_stay_id;
  perform public._hotel_correr(p_stay_id);
  perform public._hotel_registrar(p_stay_id, 'add_hours', v_antes, null, jsonb_build_object('hours', p_horas));
end;
$$;

-- Deja al menos una noche. Primero se van las noches que ya se devolvieron: no valen nada,
-- así que quitarlas no baja la cuenta otra vez. Las demás, desde la última. Si con la salida
-- nueva el huésped ya estaría pasado y la estadía cobra el tiempo extra, el reloj las vuelve
-- a sumar: sigue ahí.
create or replace function public.hotel_quitar_noches(p_stay_id uuid, p_noches int, p_reason text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_stay      public.hotel_stays%rowtype;
  v_antes     numeric;
  v_details   jsonb;
  v_cargo     public.hotel_charges%rowtype;
  v_devueltas boolean;
  v_faltan    int := p_noches;
  v_quita     int;
begin
  v_stay := public._hotel_tomar(p_stay_id, 'hotel', true);
  if v_stay.kind <> 'night' then
    raise exception 'Esta estadía es por horas: no tiene noches que quitar.';
  end if;
  if p_noches is null or p_noches < 1 then
    raise exception 'Escribe cuántas noches se quitan.';
  end if;
  if p_noches >= (select coalesce(sum(quantity), 0) from public.hotel_charges
                   where stay_id = p_stay_id and kind = 'lodging' and status = 'active') then
    raise exception 'Tiene que quedar al menos una noche. Si no se queda, anula la estadía.';
  end if;

  v_antes := public._hotel_valor(p_stay_id);
  v_details := public._hotel_antes(p_stay_id) || jsonb_build_object('nights', p_noches);
  foreach v_devueltas in array array[true, false] loop
    for v_cargo in
      select * from public.hotel_charges
       where stay_id = p_stay_id and kind = 'lodging' and status = 'active'
       order by from_at desc, created_at desc, id desc
    loop
      exit when v_faltan = 0;
      v_quita := least(v_faltan, v_cargo.quantity);
      if v_devueltas then
        -- Solo las noches devueltas enteras de este cargo.
        v_quita := case when v_cargo.unit_price > 0
                        then least(v_quita, floor(v_cargo.returned_value / v_cargo.unit_price)) else 0 end;
      end if;
      continue when v_quita = 0;

      update public.hotel_charges
         set status = case when v_quita = quantity then 'void' else status end,
             quantity = case when v_quita = quantity then quantity else quantity - v_quita end,
             to_at = to_at - make_interval(hours => 24 * v_quita),
             returned_value = returned_value - least(returned_value, round(v_quita * unit_price, 2))
       where id = v_cargo.id;
      -- Las noches que siguen se corren para no dejar un hueco.
      update public.hotel_charges
         set from_at = from_at - make_interval(hours => 24 * v_quita),
             to_at = to_at - make_interval(hours => 24 * v_quita)
       where stay_id = p_stay_id and kind = 'lodging' and status = 'active' and from_at > v_cargo.from_at;
      v_faltan := v_faltan - v_quita;
    end loop;
  end loop;

  update public.hotel_stays
     set expected_out_at = expected_out_at - make_interval(hours => 24 * p_noches)
   where id = p_stay_id;
  perform public._hotel_correr(p_stay_id);
  perform public._hotel_registrar(p_stay_id, 'remove_nights', v_antes, p_reason, v_details);
end;
$$;

-- -----------------------------------------------------------------------------
-- 6. RPC: tarifa, habitación y precio
-- -----------------------------------------------------------------------------

create or replace function public.hotel_cambiar_tarifa(p_stay_id uuid, p_rate_id uuid, p_noches int, p_reason text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_stay    public.hotel_stays%rowtype;
  v_rate    public.hotel_rates%rowtype;
  v_antes   numeric;
  v_details jsonb;
begin
  v_stay := public._hotel_tomar(p_stay_id, 'hotel', true);
  v_rate := public._hotel_tarifa(p_rate_id, v_stay.branch_id,
                                 (select type_id from public.hotel_rooms where id = v_stay.room_id), p_noches);

  v_antes := public._hotel_valor(p_stay_id);
  v_details := public._hotel_poner_tarifa(p_stay_id, v_rate, p_noches);
  perform public._hotel_correr(p_stay_id);
  perform public._hotel_registrar(p_stay_id, 'change_rate', v_antes, p_reason, v_details);
end;
$$;

-- Sin `p_rate_id`, el huésped se lleva su cuenta tal cual: mismo precio y mismo interruptor.
-- Con ella, es además un cambio de tarifa, y tiene que ser del tipo de la habitación nueva.
create or replace function public.hotel_cambiar_habitacion(
  p_stay_id uuid, p_room_id uuid, p_rate_id uuid, p_noches int, p_reason text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_stay    public.hotel_stays%rowtype;
  v_room    public.hotel_rooms%rowtype;
  v_rate    public.hotel_rates%rowtype;
  v_vieja   text;
  v_antes   numeric;
  v_details jsonb;
  v_indice  text;
begin
  v_stay := public._hotel_tomar(p_stay_id, 'hotel', true);
  if p_room_id = v_stay.room_id then
    raise exception 'El huésped ya está en esa habitación.';
  end if;

  -- Las dos habitaciones, por id: dos cambios cruzados no se traban entre sí.
  perform 1 from public.hotel_rooms
   where id in (v_stay.room_id, p_room_id) and branch_id = v_stay.branch_id
   order by id
     for update;
  select * into v_room from public.hotel_rooms where id = p_room_id and branch_id = v_stay.branch_id and is_active;
  if not found then
    raise exception 'Habitación no encontrada.';
  end if;
  perform public._hotel_exigir_lista(v_room);
  select name into v_vieja from public.hotel_rooms where id = v_stay.room_id;
  v_details := jsonb_build_object('from_room', v_vieja, 'to_room', v_room.name);
  v_antes := public._hotel_valor(p_stay_id);

  begin
    update public.hotel_stays set room_id = p_room_id where id = p_stay_id;
  exception when unique_violation then
    get stacked diagnostics v_indice = constraint_name;
    if v_indice = 'hotel_stays_room_in_house_uq' then
      raise exception 'La habitación % está ocupada.', v_room.name;
    end if;
    raise;
  end;
  perform public._hotel_liberar_habitacion(v_stay.room_id);
  update public.hotel_rooms set status = 'occupied' where id = p_room_id;

  if p_rate_id is not null then
    v_rate := public._hotel_tarifa(p_rate_id, v_stay.branch_id, v_room.type_id, p_noches);
    v_details := v_details || public._hotel_poner_tarifa(p_stay_id, v_rate, p_noches);
    perform public._hotel_correr(p_stay_id);
  end if;
  perform public._hotel_registrar(p_stay_id, 'change_room', v_antes, p_reason, v_details);
end;
$$;

-- El precio de la habitación (de la noche, o de las horas contratadas): el de los cargos
-- activos y el de las noches que vengan. El de la hora extra no se toca. Lo devuelto se
-- ajusta en la misma proporción: una noche devuelta sigue siendo una noche.
create or replace function public.hotel_cambiar_precio(p_stay_id uuid, p_price numeric, p_reason text)
returns void
language plpgsql
security definer
set search_path = public
as $$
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
  update public.hotel_stays set unit_price = v_price where id = p_stay_id;
  perform public._hotel_correr(p_stay_id);
  perform public._hotel_registrar(p_stay_id, 'change_price', v_antes, p_reason, v_details);
end;
$$;

-- -----------------------------------------------------------------------------
-- 7. RPC: productos, perdonar y anular
-- -----------------------------------------------------------------------------

-- Un producto del inventario, al precio de hoy. Baja de las existencias al cobrarse; por
-- eso, aquí se le resta lo que otras cuentas en casa ya tienen pedido y sin cobrar. Un
-- ingrediente de receta se agrega igual: el POS también lo deja vender sin existencias.
create or replace function public.hotel_agregar_producto(p_stay_id uuid, p_product_id uuid, p_quantity numeric)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_stay    public.hotel_stays%rowtype;
  v_product public.products%rowtype;
  v_quedan  numeric;
begin
  v_stay := public._hotel_tomar(p_stay_id, 'hotel', true);
  if p_quantity is null or p_quantity <= 0 or p_quantity = 'NaN' then
    raise exception 'La cantidad debe ser mayor que cero.';
  end if;
  if p_quantity > 9999 then
    raise exception 'La cantidad máxima es 9,999.';
  end if;
  if p_quantity <> round(p_quantity, 2) then
    raise exception 'La DGII acepta 2 decimales en la cantidad.';
  end if;

  -- Un producto a la vez, para que dos cuentas no se lleven el último. No se bloquea la fila
  -- del producto: una venta la bloquea antes que la estadía y se trabarían.
  perform pg_advisory_xact_lock(hashtextextended('hotel_producto:' || p_product_id::text, 0));
  select * into v_product from public.products
   where id = p_product_id and company_id = v_stay.company_id and branch_id = v_stay.branch_id;
  if not found then
    raise exception 'Producto no encontrado.';
  end if;
  if not v_product.is_active or v_product.archived_at is not null then
    raise exception '«%» está archivado.', v_product.name;
  end if;
  if exists (select 1 from public.hotel_rates where product_id = p_product_id) then
    raise exception '«%» es una tarifa: la habitación se cobra con sus noches u horas.', v_product.name;
  end if;
  if v_product.is_vehicle then
    raise exception '«%» es un vehículo: se vende desde el POS.', v_product.name;
  end if;
  if not v_product.sold_loose then
    raise exception '«%» no se vende suelto.', v_product.name;
  end if;

  if v_product.tracks_stock
     and not exists (select 1 from public.recipe_items where ingredient_id = p_product_id) then
    select v_product.stock - coalesce(sum(greatest(c.quantity - coalesce((
             select sum(si.quantity)
               from public.sale_items si
               join public.sales s on s.id = si.sale_id
              where si.hotel_charge_id = c.id and s.cancelled_at is null), 0), 0)), 0)
      into v_quedan
      from public.hotel_charges c
      join public.hotel_stays e on e.id = c.stay_id
     where c.product_id = p_product_id and c.kind = 'product' and c.status = 'active' and e.status = 'in_house';
    if v_quedan < p_quantity then
      raise exception 'Solo quedan % de «%».', trim_scale(greatest(v_quedan, 0)), v_product.name;
    end if;
  end if;

  insert into public.hotel_charges
    (company_id, branch_id, stay_id, kind, product_id, name, quantity, unit_price, created_by)
  values
    (v_stay.company_id, v_stay.branch_id, p_stay_id, 'product', p_product_id, v_product.name, p_quantity,
     v_product.price, auth.uid());
  perform public._hotel_exigir_total(public._hotel_valor(p_stay_id));
  update public.hotel_stays set charging = null where id = p_stay_id;
end;
$$;

-- Solo productos sin cobrar. Las noches tienen su propia función, y el extra se perdona.
create or replace function public.hotel_quitar_cargo(p_charge_id uuid, p_reason text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_cargo public.hotel_charges%rowtype;
  v_antes numeric;
begin
  select * into v_cargo from public.hotel_charges where id = p_charge_id;
  if not found or not public._hotel_alcance(v_cargo.branch_id, v_cargo.company_id) then
    raise exception 'Cargo no encontrado.';
  end if;
  perform public._hotel_tomar(v_cargo.stay_id, 'hotel', true);
  -- Se vuelve a leer, ya con la estadía bloqueada: pudo quitarse mientras tanto.
  select * into v_cargo from public.hotel_charges where id = p_charge_id;
  if v_cargo.kind <> 'product' then
    raise exception 'Aquí solo se quitan productos. Para lo demás, quita noches o perdona el tiempo extra.';
  end if;
  if v_cargo.status <> 'active' then
    raise exception 'Ese cargo ya no está en la cuenta.';
  end if;
  if public._hotel_en_venta(p_charge_id) then
    raise exception '«%» ya está cobrado. Anula o devuelve la venta.', v_cargo.name;
  end if;

  v_antes := public._hotel_valor(v_cargo.stay_id);
  update public.hotel_charges set status = 'void' where id = p_charge_id;
  perform public._hotel_registrar(v_cargo.stay_id, 'remove_charge', v_antes, p_reason, jsonb_build_object(
    'charge_id', v_cargo.id, 'name', v_cargo.name, 'quantity', v_cargo.quantity, 'unit_price', v_cargo.unit_price));
end;
$$;

-- Perdona todo el tiempo extra sin cobrar, también las horas agregadas a mano. El reloj lo
-- sigue contando como contado, así que no renace.
create or replace function public.hotel_perdonar_extra(p_stay_id uuid, p_reason text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_antes numeric;
  v_horas numeric;
begin
  perform public._hotel_tomar(p_stay_id, 'hotel', true);
  v_antes := public._hotel_valor(p_stay_id);
  with perdonados as (
    update public.hotel_charges
       set status = 'waived'
     where stay_id = p_stay_id and kind = 'extra' and status = 'active' and not public._hotel_en_venta(id)
    returning quantity
  )
  select sum(quantity) into v_horas from perdonados;
  if v_horas is null then
    raise exception 'No hay tiempo extra por perdonar.';
  end if;
  perform public._hotel_registrar(p_stay_id, 'waive_extra', v_antes, p_reason, jsonb_build_object('hours', v_horas));
end;
$$;

-- Siempre con permiso y motivo, aunque la cuenta valga cero. Solo si a la estadía no le
-- queda nada cobrado: sus ventas, anuladas o devueltas por completo. Vale también para una
-- que ya salió; si estaba en casa, libera la habitación.
create or replace function public.hotel_anular_estadia(p_stay_id uuid, p_reason text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_stay  public.hotel_stays%rowtype;
  v_antes numeric;
begin
  v_stay := public._hotel_tomar(p_stay_id, 'hotel-void', false);
  if nullif(btrim(p_reason), '') is null then
    raise exception 'Escribe el motivo.';
  end if;
  if exists (
    select 1
      from public.hotel_charges c
      join public.sale_items si on si.hotel_charge_id = c.id
      join public.sales s on s.id = si.sale_id
     where c.stay_id = p_stay_id and s.cancelled_at is null and si.quantity > si.returned_quantity
  ) then
    raise exception 'Esta estadía tiene ventas. Anúlalas o devuélvelas primero.';
  end if;

  v_antes := public._hotel_valor(p_stay_id);
  update public.hotel_charges set status = 'void' where stay_id = p_stay_id and status = 'active';
  update public.hotel_stays set status = 'void', hold_at = null, hold_until = null where id = p_stay_id;
  if v_stay.status = 'in_house' then
    perform public._hotel_liberar_habitacion(v_stay.room_id);
  end if;
  perform public._hotel_registrar(p_stay_id, 'void_stay', v_antes, p_reason, '{}'::jsonb);
end;
$$;

revoke all on function public.hotel_dar_entrada(uuid, uuid, uuid, int, jsonb, uuid, text) from public, anon, authenticated;
revoke all on function public.hotel_guardar_huesped(uuid, jsonb, uuid, text) from public, anon, authenticated;
revoke all on function public.hotel_agregar_noches(uuid, int) from public, anon, authenticated;
revoke all on function public.hotel_agregar_horas(uuid, int) from public, anon, authenticated;
revoke all on function public.hotel_quitar_noches(uuid, int, text) from public, anon, authenticated;
revoke all on function public.hotel_cambiar_tarifa(uuid, uuid, int, text) from public, anon, authenticated;
revoke all on function public.hotel_cambiar_habitacion(uuid, uuid, uuid, int, text) from public, anon, authenticated;
revoke all on function public.hotel_cambiar_precio(uuid, numeric, text) from public, anon, authenticated;
revoke all on function public.hotel_agregar_producto(uuid, uuid, numeric) from public, anon, authenticated;
revoke all on function public.hotel_quitar_cargo(uuid, text) from public, anon, authenticated;
revoke all on function public.hotel_perdonar_extra(uuid, text) from public, anon, authenticated;
revoke all on function public.hotel_anular_estadia(uuid, text) from public, anon, authenticated;
grant execute on function public.hotel_dar_entrada(uuid, uuid, uuid, int, jsonb, uuid, text) to authenticated, service_role;
grant execute on function public.hotel_guardar_huesped(uuid, jsonb, uuid, text) to authenticated, service_role;
grant execute on function public.hotel_agregar_noches(uuid, int) to authenticated, service_role;
grant execute on function public.hotel_agregar_horas(uuid, int) to authenticated, service_role;
grant execute on function public.hotel_quitar_noches(uuid, int, text) to authenticated, service_role;
grant execute on function public.hotel_cambiar_tarifa(uuid, uuid, int, text) to authenticated, service_role;
grant execute on function public.hotel_cambiar_habitacion(uuid, uuid, uuid, int, text) to authenticated, service_role;
grant execute on function public.hotel_cambiar_precio(uuid, numeric, text) to authenticated, service_role;
grant execute on function public.hotel_agregar_producto(uuid, uuid, numeric) to authenticated, service_role;
grant execute on function public.hotel_quitar_cargo(uuid, text) to authenticated, service_role;
grant execute on function public.hotel_perdonar_extra(uuid, text) to authenticated, service_role;
grant execute on function public.hotel_anular_estadia(uuid, text) to authenticated, service_role;

-- -----------------------------------------------------------------------------
-- 8. Tiempo real y columnas de la venta
-- -----------------------------------------------------------------------------
alter publication supabase_realtime add table public.hotel_stays, public.hotel_charges;

-- Lo último: bloquea `sales` y `sale_items` para todas las empresas hasta que termine la
-- transacción. Columnas vacías, así que son instantáneas.
alter table public.sales
  add column hotel_stay_id uuid references public.hotel_stays(id) on delete set null;
create index sales_hotel_stay_idx on public.sales(hotel_stay_id) where hotel_stay_id is not null;
alter table public.sale_items
  add column hotel_charge_id uuid references public.hotel_charges(id) on delete set null;
create index sale_items_hotel_charge_idx on public.sale_items(hotel_charge_id) where hotel_charge_id is not null;
