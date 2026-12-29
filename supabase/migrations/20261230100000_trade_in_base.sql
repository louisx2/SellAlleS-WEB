set local lock_timeout = '5s';

-- =============================================================================
-- Artículo como parte de pago (1/4): tipos, artículos recibidos, fotos y permiso.
-- Diseño: docs/superpowers/specs/2026-12-27-articulo-parte-de-pago-design.md
--
-- Módulo y permiso `trade-in`, apagado por defecto. `trade_ins` no se escribe desde
-- la app: nace con la venta y solo la cambian las funciones trade_in_*.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. Permiso
-- -----------------------------------------------------------------------------
-- Mismo patrón que motos_tiene_permiso. Sin rol en la sucursal: cajero (view, create).
create function public.trade_in_tiene_permiso(p_branch_id uuid, p_action text)
returns boolean language sql stable security definer set search_path to 'public'
as $$
  select public.is_company_admin() or public.is_super_admin() or exists (
    select 1
      from public.profile_branches pb
      left join public.roles r on r.id = pb.role_id
     where pb.profile_id = auth.uid()
       and pb.branch_id = p_branch_id
       and pb.company_id = public.current_company_id()
       and case when r.id is null then p_action in ('view', 'create')
                else coalesce(r.permissions -> 'trade-in', '[]'::jsonb) ? p_action end
  );
$$;

-- Los tipos son de la empresa: los configura quien tenga `edit` en alguna sucursal.
create function public.trade_in_puede_configurar()
returns boolean language sql stable security definer set search_path to 'public'
as $$
  select public.is_company_admin() or public.is_super_admin() or exists (
    select 1
      from public.profile_branches pb
      join public.roles r on r.id = pb.role_id
     where pb.profile_id = auth.uid()
       and pb.company_id = public.current_company_id()
       and coalesce(r.permissions -> 'trade-in', '[]'::jsonb) ? 'edit'
  );
$$;

revoke all on function public.trade_in_tiene_permiso(uuid, text) from public, anon;
revoke all on function public.trade_in_puede_configurar() from public, anon;
grant execute on function public.trade_in_tiene_permiso(uuid, text) to authenticated, service_role;
grant execute on function public.trade_in_puede_configurar() to authenticated, service_role;

-- -----------------------------------------------------------------------------
-- 2. Tablas
-- -----------------------------------------------------------------------------
create table public.trade_in_types (
  id               uuid primary key default gen_random_uuid(),
  company_id       uuid not null default public.current_company_id() references public.companies(id) on delete cascade,
  name             text not null check (btrim(name) <> ''),
  identifier_label text not null default 'Serie' check (btrim(identifier_label) <> ''),
  extra_fields     jsonb not null default '[]'::jsonb check (jsonb_typeof(extra_fields) = 'array'),
  is_vehicle       boolean not null default false,
  position         integer not null default 0,
  is_active        boolean not null default true,
  created_at       timestamptz not null default now()
);
create index trade_in_types_company_idx on public.trade_in_types (company_id, position);

create table public.trade_ins (
  id               uuid primary key default gen_random_uuid(),
  company_id       uuid not null references public.companies(id) on delete cascade,
  branch_id        uuid not null references public.branches(id) on delete cascade,
  sale_id          uuid not null references public.sales(id) on delete cascade,
  customer_id      uuid references public.customers(id) on delete set null,
  type_id          uuid references public.trade_in_types(id) on delete set null,
  -- Copia del nombre del tipo: el tipo puede cambiar o borrarse después.
  type_name        text not null default 'General',
  name             text not null check (btrim(name) <> ''),
  identifier       text,
  condition        text,
  data             jsonb not null default '{}'::jsonb check (jsonb_typeof(data) = 'object'),
  value            numeric(12,2) not null check (value > 0),
  status           text not null default 'received' check (status in ('received', 'for_sale', 'discarded', 'returned')),
  product_id       uuid references public.products(id) on delete set null,
  vehicle_id       uuid references public.vehicles(id) on delete set null,
  notes            text,
  discard_reason   text,
  position         integer not null default 0,
  created_by       uuid references public.profiles(id) on delete set null,
  created_by_name  text,
  created_at       timestamptz not null default now(),
  reviewed_by_name text,
  reviewed_at      timestamptz
);
create index trade_ins_branch_idx on public.trade_ins (branch_id, status, created_at desc);
create index trade_ins_company_idx on public.trade_ins (company_id);
create index trade_ins_sale_idx on public.trade_ins (sale_id);
create index trade_ins_customer_idx on public.trade_ins (customer_id) where customer_id is not null;
create index trade_ins_type_idx on public.trade_ins (type_id) where type_id is not null;
create index trade_ins_product_idx on public.trade_ins (product_id) where product_id is not null;
create index trade_ins_vehicle_idx on public.trade_ins (vehicle_id) where vehicle_id is not null;

create table public.trade_in_photos (
  id          uuid primary key default gen_random_uuid(),
  company_id  uuid not null default public.current_company_id() references public.companies(id) on delete cascade,
  trade_in_id uuid not null references public.trade_ins(id) on delete cascade,
  path        text not null check (btrim(path) <> ''),
  created_by  uuid default auth.uid() references public.profiles(id) on delete set null,
  created_at  timestamptz not null default now()
);
create index trade_in_photos_trade_in_idx on public.trade_in_photos (trade_in_id);
create index trade_in_photos_company_idx on public.trade_in_photos (company_id);

alter table public.trade_in_types enable row level security;
alter table public.trade_ins enable row level security;
alter table public.trade_in_photos enable row level security;

revoke all on public.trade_in_types, public.trade_ins, public.trade_in_photos from public, anon, authenticated;
grant select, insert, update, delete on public.trade_in_types to authenticated;
grant select on public.trade_ins to authenticated;
grant select, insert, delete on public.trade_in_photos to authenticated;
grant select, insert, update, delete on public.trade_in_types, public.trade_ins, public.trade_in_photos to service_role;

create policy trade_in_types_select on public.trade_in_types for select to authenticated
  using (company_id = (select public.current_company_id()) or (select public.is_super_admin()));
create policy trade_in_types_insert on public.trade_in_types for insert to authenticated
  with check ((company_id = (select public.current_company_id()) and (select public.trade_in_puede_configurar()))
              or (select public.is_super_admin()));
create policy trade_in_types_update on public.trade_in_types for update to authenticated
  using ((company_id = (select public.current_company_id()) and (select public.trade_in_puede_configurar()))
         or (select public.is_super_admin()))
  with check ((company_id = (select public.current_company_id()) and (select public.trade_in_puede_configurar()))
              or (select public.is_super_admin()));
create policy trade_in_types_delete on public.trade_in_types for delete to authenticated
  using ((company_id = (select public.current_company_id()) and (select public.trade_in_puede_configurar()))
         or (select public.is_super_admin()));

-- Sin políticas de escritura: trade_ins solo la escriben las funciones trade_in_*.
create policy trade_ins_select on public.trade_ins for select to authenticated
  using ((company_id = (select public.current_company_id()) and public.trade_in_tiene_permiso(branch_id, 'view'))
         or (select public.is_super_admin()));

create policy trade_in_photos_select on public.trade_in_photos for select to authenticated
  using (exists (select 1 from public.trade_ins t where t.id = trade_in_id));
create policy trade_in_photos_insert on public.trade_in_photos for insert to authenticated
  with check (company_id = (select public.current_company_id())
              and split_part(path, '/', 1) = company_id::text
              and split_part(path, '/', 2) = trade_in_id::text
              and exists (select 1 from public.trade_ins t
                           where t.id = trade_in_id and t.company_id = trade_in_photos.company_id
                             and (public.trade_in_tiene_permiso(t.branch_id, 'create')
                                  or public.trade_in_tiene_permiso(t.branch_id, 'edit'))));
create policy trade_in_photos_delete on public.trade_in_photos for delete to authenticated
  using (exists (select 1 from public.trade_ins t
                  where t.id = trade_in_id and public.trade_in_tiene_permiso(t.branch_id, 'edit')));

-- La empresa suspendida no escribe (mismo candado que ventas e inventario).
create trigger trg_bloquear_empresa_suspendida before insert or delete or update on public.trade_in_types
  for each row execute function public.bloquear_si_empresa_suspendida();
create trigger trg_bloquear_empresa_suspendida before insert or delete or update on public.trade_ins
  for each row execute function public.bloquear_si_empresa_suspendida();

-- -----------------------------------------------------------------------------
-- 3. Fotos: bucket privado, <empresa>/<trade_in>/<uuid>.<ext>
-- -----------------------------------------------------------------------------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('recibidos', 'recibidos', false, 5242880, array['image/jpeg', 'image/png', 'image/webp'])
on conflict (id) do nothing;

create policy recibidos_fotos_select on storage.objects for select to authenticated
  using (bucket_id = 'recibidos' and (storage.foldername(name))[1] = (select public.current_company_id())::text);
create policy recibidos_fotos_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'recibidos' and (storage.foldername(name))[1] = (select public.current_company_id())::text);
create policy recibidos_fotos_delete on storage.objects for delete to authenticated
  using (bucket_id = 'recibidos' and (storage.foldername(name))[1] = (select public.current_company_id())::text);

-- -----------------------------------------------------------------------------
-- 4. Roles de sistema: administrador todo; cajero ve y recibe
-- -----------------------------------------------------------------------------
-- Los roles propios de cada empresa no se tocan: se les da a mano.
update public.roles set permissions = permissions || '{"trade-in":["view","create","edit"]}'::jsonb
 where is_system and key = 'admin' and not permissions ? 'trade-in';
update public.roles set permissions = permissions || '{"trade-in":["view","create"]}'::jsonb
 where is_system and key = 'cashier' and not permissions ? 'trade-in';

-- Cambia un texto de una función partiendo de su definición VIVA. El ancla tiene que
-- estar una sola vez: si la función cambió, la migración se detiene. Se borra en la 4/4.
create function public._trade_in_parchar(p_firma regprocedure, p_viejo text, p_nuevo text)
returns void language plpgsql set search_path to 'public' as $$
declare v_def text := replace(pg_get_functiondef(p_firma), E'\r', '');
begin
  if (length(v_def) - length(replace(v_def, p_viejo, ''))) <> length(p_viejo) then
    raise exception '% no tiene una sola vez: %', p_firma, p_viejo;
  end if;
  execute replace(v_def, p_viejo, p_nuevo);
end $$;
revoke all on function public._trade_in_parchar(regprocedure, text, text) from public, anon, authenticated, service_role;

select public._trade_in_parchar('public.seed_system_roles()',
  '"service-types":["view","create","edit","delete"],"quick-sales":["create"]}',
  '"service-types":["view","create","edit","delete"],"quick-sales":["create"],"trade-in":["view","create","edit"]}');
select public._trade_in_parchar('public.seed_system_roles()',
  '"caja":["view","create"],"quick-sales":["create"]}',
  '"caja":["view","create"],"quick-sales":["create"],"trade-in":["view","create"]}');
