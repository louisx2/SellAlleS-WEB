-- =============================================================================
-- Restaurante (entrega 1): tablas, RLS y permisos.
-- Diseño: docs/superpowers/specs/2026-11-30-restaurante-design.md
-- Plan:   docs/superpowers/plans/2026-11-30-restaurante-entrega-1.md (Task 2)
--
-- Lo que hace:
--   1. Permisos del módulo: `restaurante_tiene_permiso` (como taller_tiene_permiso)
--      con los recursos restaurant (Pedidos), restaurant-void (anular lo enviado),
--      restaurant-kitchen (Cocina) y restaurant-config (Configuración).
--   2. Configuración por sucursal: forma de trabajo, zonas, mesas, estaciones de
--      cocina (y qué categorías van a cada una), personal (camareros) y el menú.
--   3. Opciones del plato (grupos y opciones) sobre el producto.
--   4. Pedidos, platos y tickets de cocina. Se LEEN por tabla; se escriben solo por
--      las RPC (security definer) que vienen en la migración siguiente.
--   5. Tiempo real para pedidos, platos, tickets, menú y opciones.
--
-- Cada tabla nueva: revoke a public/anon/authenticated y luego solo los grants que
-- necesita (las tablas nuevas de este proyecto nacen con grants a anon).
-- Ninguna tabla tiene dos FK a la misma tabla, y las claves únicas que incluyen dos
-- columnas con FK son ÍNDICES únicos, no restricciones: si no, PostgREST la toma
-- por tabla puente y los embeds responden 300.
-- =============================================================================

set local lock_timeout = '5s';

-- -----------------------------------------------------------------------------
-- 1. Permisos
-- -----------------------------------------------------------------------------

-- ¿Tiene el usuario este permiso del Restaurante en esta sucursal? Lo da el rol que
-- tiene EN la sucursal (profile_branches.role_id). El administrador de la empresa
-- y el super admin, siempre.
-- Sin rol en la fila (dato viejo) el front usa DEFAULT_CASHIER_PERMISSIONS
-- (src/lib/permissions.ts), que no trae nada del Restaurante: aquí tampoco.
-- Si algún día el cajero por defecto suma recursos del Restaurante, se suman en
-- este JSON también.
create or replace function public.restaurante_tiene_permiso(p_branch_id uuid, p_resource text, p_action text)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select public.is_company_admin() or public.is_super_admin() or exists (
    select 1
      from public.profile_branches pb
      left join public.roles r on r.id = pb.role_id
     where pb.profile_id = auth.uid()
       and pb.branch_id = p_branch_id
       and pb.company_id = public.current_company_id()
       and case
             when r.id is null then
               coalesce('{}'::jsonb -> p_resource, '[]'::jsonb) ? p_action
             else coalesce(r.permissions -> p_resource, '[]'::jsonb) ? p_action
           end
  );
$$;

-- ¿Puede configurar el Restaurante de esta sucursal? La sucursal tiene que ser de
-- la empresa de la fila y de la empresa activa del usuario (el atajo del
-- administrador en restaurante_tiene_permiso no mira la sucursal).
create or replace function public.restaurante_puede_configurar(p_branch_id uuid, p_company_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(
    p_company_id = public.current_company_id()
    and exists (select 1 from public.branches b where b.id = p_branch_id and b.company_id = p_company_id)
    and public.restaurante_tiene_permiso(p_branch_id, 'restaurant-config', 'edit'),
    false);
$$;

-- ¿Ve los pedidos de esta sucursal? Es de la empresa activa, la sucursal es suya
-- (o es administrador) y tiene Pedidos o Cocina «ver».
create or replace function public.restaurante_ve_pedidos(p_branch_id uuid, p_company_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select public.is_super_admin() or coalesce(
    p_company_id = public.current_company_id()
    and (public.is_company_admin() or p_branch_id in (select public.user_branch_ids()))
    and (public.restaurante_tiene_permiso(p_branch_id, 'restaurant', 'view')
         or public.restaurante_tiene_permiso(p_branch_id, 'restaurant-kitchen', 'view')),
    false);
$$;

-- ¿Puede editar las opciones de este producto? Con Configuración «editar» en la
-- sucursal del producto; si el producto no tiene sucursal, solo el administrador.
create or replace function public.restaurante_puede_editar_producto(p_product_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select public.is_super_admin() or coalesce((
    select case
             when p.branch_id is null then public.is_company_admin()
             else public.restaurante_tiene_permiso(p.branch_id, 'restaurant-config', 'edit')
           end
      from public.products p
     where p.id = p_product_id and p.company_id = public.current_company_id()
  ), false);
$$;

revoke all on function public.restaurante_tiene_permiso(uuid, text, text) from public, anon;
revoke all on function public.restaurante_puede_configurar(uuid, uuid) from public, anon;
revoke all on function public.restaurante_ve_pedidos(uuid, uuid) from public, anon;
revoke all on function public.restaurante_puede_editar_producto(uuid) from public, anon;
grant execute on function public.restaurante_tiene_permiso(uuid, text, text) to authenticated, service_role;
grant execute on function public.restaurante_puede_configurar(uuid, uuid) to authenticated, service_role;
grant execute on function public.restaurante_ve_pedidos(uuid, uuid) to authenticated, service_role;
grant execute on function public.restaurante_puede_editar_producto(uuid) to authenticated, service_role;

-- -----------------------------------------------------------------------------
-- 2. Configuración por sucursal
-- -----------------------------------------------------------------------------

-- Forma de trabajo. Sin fila valen estos mismos valores por defecto.
create table public.restaurant_settings (
  branch_id         uuid primary key references public.branches(id) on delete cascade,
  company_id        uuid not null default public.current_company_id() references public.companies(id) on delete cascade,
  charge_mode       text not null default 'upfront' check (charge_mode in ('upfront', 'at_end')),
  uses_tables       boolean not null default false,
  order_types       text[] not null default '{counter,takeout}'
                    check (cardinality(order_types) > 0
                           and order_types <@ array['table', 'counter', 'takeout', 'delivery']::text[]),
  waiter_commission boolean not null default false,
  -- Minutos en cocina para pintar el ticket amarillo y rojo.
  warn_minutes      integer not null default 10 check (warn_minutes > 0),
  late_minutes      integer not null default 20,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  constraint restaurant_settings_minutes check (late_minutes > warn_minutes)
);
create index restaurant_settings_company_idx on public.restaurant_settings(company_id);

create or replace function public.restaurante_settings_updated_at()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;
revoke all on function public.restaurante_settings_updated_at() from public, anon, authenticated;

create trigger trg_restaurante_settings_updated_at
  before update on public.restaurant_settings
  for each row execute function public.restaurante_settings_updated_at();

-- Zonas del salón (Terraza, Salón, Barra…).
create table public.restaurant_zones (
  id         uuid primary key default gen_random_uuid(),
  company_id uuid not null default public.current_company_id() references public.companies(id) on delete cascade,
  branch_id  uuid not null references public.branches(id) on delete cascade,
  name       text not null check (btrim(name) <> ''),
  position   integer not null default 0,
  created_at timestamptz not null default now()
);
create index restaurant_zones_branch_idx on public.restaurant_zones(branch_id, position);
create index restaurant_zones_company_idx on public.restaurant_zones(company_id);

-- Mesas y habitaciones. La zona es opcional y de la misma sucursal.
create table public.restaurant_places (
  id         uuid primary key default gen_random_uuid(),
  company_id uuid not null default public.current_company_id() references public.companies(id) on delete cascade,
  branch_id  uuid not null references public.branches(id) on delete cascade,
  zone_id    uuid references public.restaurant_zones(id) on delete set null,
  name       text not null check (btrim(name) <> ''),
  kind       text not null default 'table' check (kind in ('table', 'room')),
  is_active  boolean not null default true,
  position   integer not null default 0,
  created_at timestamptz not null default now()
);
create index restaurant_places_branch_idx on public.restaurant_places(branch_id, position);
create index restaurant_places_zone_idx on public.restaurant_places(zone_id) where zone_id is not null;
create index restaurant_places_company_idx on public.restaurant_places(company_id);

-- Estaciones de cocina (Cocina, Parrilla, Bar…).
create table public.restaurant_stations (
  id         uuid primary key default gen_random_uuid(),
  company_id uuid not null default public.current_company_id() references public.companies(id) on delete cascade,
  branch_id  uuid not null references public.branches(id) on delete cascade,
  name       text not null check (btrim(name) <> ''),
  is_active  boolean not null default true,
  position   integer not null default 0,
  created_at timestamptz not null default now()
);
create index restaurant_stations_branch_idx on public.restaurant_stations(branch_id, position);
create index restaurant_stations_company_idx on public.restaurant_stations(company_id);

-- Qué categorías de productos van a cada estación. Una categoría va a una sola
-- estación por sucursal (índice único, no restricción: ver la cabecera).
create table public.restaurant_station_categories (
  id          uuid primary key default gen_random_uuid(),
  company_id  uuid not null default public.current_company_id() references public.companies(id) on delete cascade,
  branch_id   uuid not null references public.branches(id) on delete cascade,
  station_id  uuid not null references public.restaurant_stations(id) on delete cascade,
  category_id uuid not null references public.product_categories(id) on delete cascade,
  created_at  timestamptz not null default now()
);
create unique index restaurant_station_categories_branch_category_uq
  on public.restaurant_station_categories(branch_id, category_id);
create index restaurant_station_categories_station_idx on public.restaurant_station_categories(station_id);
create index restaurant_station_categories_category_idx on public.restaurant_station_categories(category_id);
create index restaurant_station_categories_company_idx on public.restaurant_station_categories(company_id);

-- Personal del salón (camareros). El usuario es opcional, como en Servicios.
create table public.restaurant_staff (
  id              uuid primary key default gen_random_uuid(),
  company_id      uuid not null default public.current_company_id() references public.companies(id) on delete cascade,
  branch_id       uuid not null references public.branches(id) on delete cascade,
  name            text not null check (btrim(name) <> ''),
  phone           text,
  -- null = sin comisión propia (vale la general, si la hay).
  commission_rate numeric(5,2) check (commission_rate between 0 and 100),
  profile_id      uuid references public.profiles(id) on delete set null,
  is_active       boolean not null default true,
  position        integer not null default 0,
  created_at      timestamptz not null default now()
);
create unique index restaurant_staff_branch_profile_uq on public.restaurant_staff(branch_id, profile_id) where profile_id is not null;
create index restaurant_staff_branch_idx on public.restaurant_staff(branch_id, position);
create index restaurant_staff_profile_idx on public.restaurant_staff(profile_id) where profile_id is not null;
create index restaurant_staff_company_idx on public.restaurant_staff(company_id);

-- El menú de la sucursal: qué productos se piden en Pedidos, si hay hoy y si se
-- agotó (sold_out_on = el día en que se agotó; solo vale ese día).
create table public.restaurant_menu_items (
  id           uuid primary key default gen_random_uuid(),
  company_id   uuid not null default public.current_company_id() references public.companies(id) on delete cascade,
  branch_id    uuid not null references public.branches(id) on delete cascade,
  product_id   uuid not null references public.products(id) on delete cascade,
  is_available boolean not null default true,
  sold_out_on  date,
  position     integer not null default 0,
  created_at   timestamptz not null default now()
);
create unique index restaurant_menu_items_branch_product_uq on public.restaurant_menu_items(branch_id, product_id);
create index restaurant_menu_items_product_idx on public.restaurant_menu_items(product_id);
create index restaurant_menu_items_company_idx on public.restaurant_menu_items(company_id);

-- RLS de la configuración. Ver: la empresa activa y (administrador o sucursal
-- suya), o super admin. Escribir: además Configuración «editar» en la sucursal, que
-- tiene que ser de la empresa; y lo que la fila enlaza, de la misma sucursal.
alter table public.restaurant_settings enable row level security;
alter table public.restaurant_zones enable row level security;
alter table public.restaurant_places enable row level security;
alter table public.restaurant_stations enable row level security;
alter table public.restaurant_station_categories enable row level security;
alter table public.restaurant_staff enable row level security;
alter table public.restaurant_menu_items enable row level security;

create policy restaurant_settings_select on public.restaurant_settings
  for select using (
    (company_id = public.current_company_id()
      and (public.is_company_admin() or branch_id in (select public.user_branch_ids())))
    or public.is_super_admin()
  );
create policy restaurant_settings_write on public.restaurant_settings
  for all using (public.restaurante_puede_configurar(branch_id, company_id) or public.is_super_admin())
  with check (public.restaurante_puede_configurar(branch_id, company_id) or public.is_super_admin());

create policy restaurant_zones_select on public.restaurant_zones
  for select using (
    (company_id = public.current_company_id()
      and (public.is_company_admin() or branch_id in (select public.user_branch_ids())))
    or public.is_super_admin()
  );
create policy restaurant_zones_write on public.restaurant_zones
  for all using (public.restaurante_puede_configurar(branch_id, company_id) or public.is_super_admin())
  with check (public.restaurante_puede_configurar(branch_id, company_id) or public.is_super_admin());

create policy restaurant_places_select on public.restaurant_places
  for select using (
    (company_id = public.current_company_id()
      and (public.is_company_admin() or branch_id in (select public.user_branch_ids())))
    or public.is_super_admin()
  );
create policy restaurant_places_write on public.restaurant_places
  for all using (public.restaurante_puede_configurar(branch_id, company_id) or public.is_super_admin())
  with check (
    (public.restaurante_puede_configurar(branch_id, company_id)
      and (zone_id is null or exists (select 1 from public.restaurant_zones z
                                       where z.id = restaurant_places.zone_id
                                         and z.branch_id = restaurant_places.branch_id)))
    or public.is_super_admin()
  );

create policy restaurant_stations_select on public.restaurant_stations
  for select using (
    (company_id = public.current_company_id()
      and (public.is_company_admin() or branch_id in (select public.user_branch_ids())))
    or public.is_super_admin()
  );
create policy restaurant_stations_write on public.restaurant_stations
  for all using (public.restaurante_puede_configurar(branch_id, company_id) or public.is_super_admin())
  with check (public.restaurante_puede_configurar(branch_id, company_id) or public.is_super_admin());

create policy restaurant_station_categories_select on public.restaurant_station_categories
  for select using (
    (company_id = public.current_company_id()
      and (public.is_company_admin() or branch_id in (select public.user_branch_ids())))
    or public.is_super_admin()
  );
create policy restaurant_station_categories_write on public.restaurant_station_categories
  for all using (public.restaurante_puede_configurar(branch_id, company_id) or public.is_super_admin())
  with check (
    (public.restaurante_puede_configurar(branch_id, company_id)
      and exists (select 1 from public.restaurant_stations s
                   where s.id = restaurant_station_categories.station_id
                     and s.branch_id = restaurant_station_categories.branch_id)
      and exists (select 1 from public.product_categories c
                   where c.id = restaurant_station_categories.category_id
                     and c.branch_id = restaurant_station_categories.branch_id))
    or public.is_super_admin()
  );

create policy restaurant_staff_select on public.restaurant_staff
  for select using (
    (company_id = public.current_company_id()
      and (public.is_company_admin() or branch_id in (select public.user_branch_ids())))
    or public.is_super_admin()
  );
create policy restaurant_staff_write on public.restaurant_staff
  for all using (public.restaurante_puede_configurar(branch_id, company_id) or public.is_super_admin())
  with check (public.restaurante_puede_configurar(branch_id, company_id) or public.is_super_admin());

-- El producto del menú es de la empresa y de esta sucursal (o sin sucursal).
create policy restaurant_menu_items_select on public.restaurant_menu_items
  for select using (
    (company_id = public.current_company_id()
      and (public.is_company_admin() or branch_id in (select public.user_branch_ids())))
    or public.is_super_admin()
  );
create policy restaurant_menu_items_write on public.restaurant_menu_items
  for all using (public.restaurante_puede_configurar(branch_id, company_id) or public.is_super_admin())
  with check (
    (public.restaurante_puede_configurar(branch_id, company_id)
      and exists (select 1 from public.products p
                   where p.id = restaurant_menu_items.product_id
                     and p.company_id = restaurant_menu_items.company_id
                     and (p.branch_id is null or p.branch_id = restaurant_menu_items.branch_id)))
    or public.is_super_admin()
  );

revoke all on table public.restaurant_settings from public, anon, authenticated;
revoke all on table public.restaurant_zones from public, anon, authenticated;
revoke all on table public.restaurant_places from public, anon, authenticated;
revoke all on table public.restaurant_stations from public, anon, authenticated;
revoke all on table public.restaurant_station_categories from public, anon, authenticated;
revoke all on table public.restaurant_staff from public, anon, authenticated;
revoke all on table public.restaurant_menu_items from public, anon, authenticated;
grant select, insert, update, delete on public.restaurant_settings to authenticated, service_role;
grant select, insert, update, delete on public.restaurant_zones to authenticated, service_role;
grant select, insert, update, delete on public.restaurant_places to authenticated, service_role;
grant select, insert, update, delete on public.restaurant_stations to authenticated, service_role;
grant select, insert, update, delete on public.restaurant_station_categories to authenticated, service_role;
grant select, insert, update, delete on public.restaurant_staff to authenticated, service_role;
grant select, insert, update, delete on public.restaurant_menu_items to authenticated, service_role;

-- -----------------------------------------------------------------------------
-- 3. Opciones del plato (sobre el producto: valen en todas las sucursales donde
--    esté en el menú)
-- -----------------------------------------------------------------------------

create table public.product_option_groups (
  id         uuid primary key default gen_random_uuid(),
  company_id uuid not null default public.current_company_id() references public.companies(id) on delete cascade,
  product_id uuid not null references public.products(id) on delete cascade,
  name       text not null check (btrim(name) <> ''),
  min_select integer not null default 0,
  max_select integer not null default 1,
  position   integer not null default 0,
  created_at timestamptz not null default now(),
  constraint product_option_groups_select_range check (0 <= min_select and min_select <= max_select and max_select >= 1)
);
create index product_option_groups_product_idx on public.product_option_groups(product_id, position);
create index product_option_groups_company_idx on public.product_option_groups(company_id);

-- La estación es la de la opción si va a otra parte (el Chivo a la Parrilla).
create table public.product_options (
  id           uuid primary key default gen_random_uuid(),
  company_id   uuid not null default public.current_company_id() references public.companies(id) on delete cascade,
  group_id     uuid not null references public.product_option_groups(id) on delete cascade,
  name         text not null check (btrim(name) <> ''),
  price_delta  numeric(12,2) not null default 0 check (price_delta >= 0),
  is_available boolean not null default true,
  sold_out_on  date,
  station_id   uuid references public.restaurant_stations(id) on delete set null,
  position     integer not null default 0,
  created_at   timestamptz not null default now()
);
create index product_options_group_idx on public.product_options(group_id, position);
create index product_options_station_idx on public.product_options(station_id) where station_id is not null;
create index product_options_company_idx on public.product_options(company_id);

alter table public.product_option_groups enable row level security;
alter table public.product_options enable row level security;

create policy product_option_groups_select on public.product_option_groups
  for select using (company_id = public.current_company_id() or public.is_super_admin());
create policy product_option_groups_write on public.product_option_groups
  for all using (
    (company_id = public.current_company_id() and public.restaurante_puede_editar_producto(product_id))
    or public.is_super_admin()
  )
  with check (
    (company_id = public.current_company_id() and public.restaurante_puede_editar_producto(product_id))
    or public.is_super_admin()
  );

-- La opción es del grupo de la misma empresa; su estación, de la sucursal del
-- producto (o de la empresa, si el producto no tiene sucursal).
create policy product_options_select on public.product_options
  for select using (company_id = public.current_company_id() or public.is_super_admin());
create policy product_options_write on public.product_options
  for all using (
    (company_id = public.current_company_id()
      and exists (select 1 from public.product_option_groups g
                   where g.id = product_options.group_id
                     and public.restaurante_puede_editar_producto(g.product_id)))
    or public.is_super_admin()
  )
  with check (
    (company_id = public.current_company_id()
      and exists (select 1 from public.product_option_groups g
                   where g.id = product_options.group_id
                     and g.company_id = product_options.company_id
                     and public.restaurante_puede_editar_producto(g.product_id)
                     and (product_options.station_id is null or exists (
                           select 1
                             from public.restaurant_stations s
                             join public.products p on p.id = g.product_id
                            where s.id = product_options.station_id
                              and s.company_id = product_options.company_id
                              and (p.branch_id is null or s.branch_id = p.branch_id)))))
    or public.is_super_admin()
  );

revoke all on table public.product_option_groups from public, anon, authenticated;
revoke all on table public.product_options from public, anon, authenticated;
grant select, insert, update, delete on public.product_option_groups to authenticated, service_role;
grant select, insert, update, delete on public.product_options to authenticated, service_role;

-- -----------------------------------------------------------------------------
-- 4. Pedidos, platos y tickets de cocina (solo lectura por tabla)
-- -----------------------------------------------------------------------------

-- El número es del día de negocio por sucursal (lo pone la RPC de abrir pedido).
-- Una mesa tiene a lo sumo una cuenta abierta.
create table public.restaurant_orders (
  id             uuid primary key default gen_random_uuid(),
  company_id     uuid not null default public.current_company_id() references public.companies(id) on delete cascade,
  branch_id      uuid not null references public.branches(id) on delete cascade,
  number         integer not null check (number > 0),
  business_date  date not null default ((now() at time zone 'America/Santo_Domingo')::date),
  place_id       uuid references public.restaurant_places(id) on delete set null,
  order_type     text not null check (order_type in ('table', 'counter', 'takeout', 'delivery')),
  customer_name  text,
  customer_phone text,
  -- El camarero no se borra si tiene pedidos (la comisión sale de aquí): se desactiva.
  staff_id       uuid references public.restaurant_staff(id) on delete restrict,
  commission_rate numeric(5,2) check (commission_rate between 0 and 100),
  status         text not null default 'open' check (status in ('open', 'paid', 'cancelled')),
  notes          text,
  opened_by      uuid default auth.uid() references public.profiles(id) on delete set null,
  created_at     timestamptz not null default now(),
  paid_at        timestamptz,
  cancelled_at   timestamptz,
  -- Quién canceló. Sin FK a propósito: opened_by ya apunta a profiles, y una
  -- segunda FK a la misma tabla vuelve ambiguo el embed `profiles(...)` de
  -- PostgREST (responde 300 y la consulta sale vacía). El nombre se busca aparte.
  cancelled_by   uuid,
  cancel_reason  text
);
create unique index restaurant_orders_branch_day_number_uq on public.restaurant_orders(branch_id, business_date, number);
create unique index restaurant_orders_open_place_uq on public.restaurant_orders(place_id) where status = 'open';
create index restaurant_orders_branch_status_idx on public.restaurant_orders(branch_id, status, business_date);
create index restaurant_orders_place_idx on public.restaurant_orders(place_id) where place_id is not null;
create index restaurant_orders_staff_idx on public.restaurant_orders(staff_id) where staff_id is not null;
create index restaurant_orders_opened_by_idx on public.restaurant_orders(opened_by) where opened_by is not null;
create index restaurant_orders_company_idx on public.restaurant_orders(company_id);

-- El plato: nombre, precio y opciones son una copia congelada al pedirlo.
create table public.restaurant_order_items (
  id            uuid primary key default gen_random_uuid(),
  company_id    uuid not null default public.current_company_id() references public.companies(id) on delete cascade,
  order_id      uuid not null references public.restaurant_orders(id) on delete cascade,
  branch_id     uuid not null references public.branches(id) on delete cascade,
  product_id    uuid not null references public.products(id),
  name          text not null,
  quantity      numeric(12,3) not null check (quantity > 0),
  unit_price    numeric(12,2) not null check (unit_price >= 0),
  options       jsonb not null default '[]'::jsonb check (jsonb_typeof(options) = 'array'),
  note          text,
  hold          boolean not null default false,
  status        text not null default 'pending' check (status in ('pending', 'in_kitchen', 'ready', 'delivered', 'void')),
  created_at    timestamptz not null default now(),
  sent_at       timestamptz,
  ready_at      timestamptz,
  delivered_at  timestamptz,
  cancelled_at  timestamptz,
  cancelled_by  uuid references public.profiles(id) on delete set null,
  cancel_reason text
);
create index restaurant_order_items_order_idx on public.restaurant_order_items(order_id);
create index restaurant_order_items_branch_status_idx on public.restaurant_order_items(branch_id, status);
create index restaurant_order_items_product_idx on public.restaurant_order_items(product_id);
create index restaurant_order_items_cancelled_by_idx on public.restaurant_order_items(cancelled_by) where cancelled_by is not null;
create index restaurant_order_items_company_idx on public.restaurant_order_items(company_id);

-- Un ticket por plato y estación; `parts` dice qué hace esa estación del plato.
create table public.restaurant_kitchen_tickets (
  id         uuid primary key default gen_random_uuid(),
  company_id uuid not null default public.current_company_id() references public.companies(id) on delete cascade,
  item_id    uuid not null references public.restaurant_order_items(id) on delete cascade,
  order_id   uuid not null references public.restaurant_orders(id) on delete cascade,
  branch_id  uuid not null references public.branches(id) on delete cascade,
  station_id uuid references public.restaurant_stations(id) on delete set null,
  parts      text[] not null default '{}',
  status     text not null default 'in_kitchen' check (status in ('in_kitchen', 'ready')),
  sent_at    timestamptz not null default now(),
  ready_at   timestamptz,
  created_at timestamptz not null default now()
);
create index restaurant_kitchen_tickets_item_idx on public.restaurant_kitchen_tickets(item_id);
create index restaurant_kitchen_tickets_order_idx on public.restaurant_kitchen_tickets(order_id);
create index restaurant_kitchen_tickets_branch_status_idx on public.restaurant_kitchen_tickets(branch_id, status, station_id);
create index restaurant_kitchen_tickets_station_idx on public.restaurant_kitchen_tickets(station_id) where station_id is not null;
create index restaurant_kitchen_tickets_company_idx on public.restaurant_kitchen_tickets(company_id);

alter table public.restaurant_orders enable row level security;
alter table public.restaurant_order_items enable row level security;
alter table public.restaurant_kitchen_tickets enable row level security;

-- Solo ver. Escribir, únicamente por las RPC (security definer).
create policy restaurant_orders_select on public.restaurant_orders
  for select using (public.restaurante_ve_pedidos(branch_id, company_id));
create policy restaurant_order_items_select on public.restaurant_order_items
  for select using (public.restaurante_ve_pedidos(branch_id, company_id));
create policy restaurant_kitchen_tickets_select on public.restaurant_kitchen_tickets
  for select using (public.restaurante_ve_pedidos(branch_id, company_id));

revoke all on table public.restaurant_orders from public, anon, authenticated;
revoke all on table public.restaurant_order_items from public, anon, authenticated;
revoke all on table public.restaurant_kitchen_tickets from public, anon, authenticated;
grant select on public.restaurant_orders to authenticated;
grant select on public.restaurant_order_items to authenticated;
grant select on public.restaurant_kitchen_tickets to authenticated;
grant select, insert, update, delete on public.restaurant_orders to service_role;
grant select, insert, update, delete on public.restaurant_order_items to service_role;
grant select, insert, update, delete on public.restaurant_kitchen_tickets to service_role;

-- -----------------------------------------------------------------------------
-- 5. Tiempo real
-- -----------------------------------------------------------------------------
alter publication supabase_realtime add table
  public.restaurant_orders,
  public.restaurant_order_items,
  public.restaurant_kitchen_tickets,
  public.restaurant_menu_items,
  public.product_options;
