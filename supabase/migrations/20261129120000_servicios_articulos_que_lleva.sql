-- Servicios: los artículos que lleva cada servicio del catálogo.
--
-- Un cambio de aceite lleva el aceite (con su cantidad) y el filtro. Al agregar
-- el servicio a una orden, estos artículos entran solos como materiales/piezas
-- (kind = 'part'), con su precio del momento, y descuentan existencias como
-- cualquier pieza. En la orden se pueden cambiar o quitar.
--
-- Sin restricción `unique` con las dos FK: PostgREST tomaría la tabla por puente
-- entre service_types y products y el embed `service_types → products(...)` de
-- hoy pasaría a responder 300 (ver service_staff). Por eso un índice único.

set local lock_timeout = '5s';

create table public.service_type_products (
  id              uuid primary key default gen_random_uuid(),
  company_id      uuid not null default public.current_company_id() references public.companies(id) on delete cascade,
  service_type_id uuid not null references public.service_types(id) on delete cascade,
  product_id      uuid not null references public.products(id) on delete cascade,
  quantity        numeric(12,3) not null default 1 check (quantity > 0),
  position        integer not null default 0,
  created_at      timestamptz not null default now()
);

create unique index service_type_products_uq on public.service_type_products(service_type_id, product_id);
create index service_type_products_product_idx on public.service_type_products(product_id);
create index service_type_products_company_idx on public.service_type_products(company_id);

alter table public.service_type_products enable row level security;

-- Ver: la empresa. Escribir: quien configura los servicios, y solo con un
-- servicio y un artículo de la misma empresa y de la misma sucursal.
create policy service_type_products_select on public.service_type_products
  for select to authenticated
  using (company_id = (select public.current_company_id()) or (select public.is_super_admin()));

create policy service_type_products_write on public.service_type_products
  for all to authenticated
  using (
    (company_id = (select public.current_company_id()) and (select public.taller_puede_configurar()))
    or (select public.is_super_admin())
  )
  with check (
    ((company_id = (select public.current_company_id()) and (select public.taller_puede_configurar()))
      or (select public.is_super_admin()))
    and exists (
      select 1
        from public.service_types st
        join public.products pr on pr.id = service_type_products.product_id
       where st.id = service_type_products.service_type_id
         and st.company_id = service_type_products.company_id
         and pr.company_id = service_type_products.company_id
         and (st.branch_id is null or pr.branch_id = st.branch_id)
    )
  );

-- Grants explícitos (cambio de Supabase del 30-oct-2026); anon no lee esta tabla.
revoke all on public.service_type_products from anon, authenticated, service_role, public;
grant select, insert, update, delete on public.service_type_products to authenticated;
grant select, insert, update, delete on public.service_type_products to service_role;
