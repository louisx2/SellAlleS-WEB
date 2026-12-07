-- =============================================================================
-- Restaurante, entrega 3: pedir por QR en la mesa.
--
-- Parte 1 (base):
--   1. Código público por mesa/cuarto (restaurante_codigo_qr, 12 caracteres) y el
--      interruptor restaurant_settings.qr_enabled (apagado por defecto).
--   2. Tabla restaurant_qr_requests: lo que el cliente pide desde el QR. Solo se
--      lee con RLS; se escribe únicamente por RPC (security definer).
--   3. El rol de sistema «admin» recibe las claves del Restaurante que le falten
--      cuando se enciende el módulo (las que ya tiene no se tocan).
-- =============================================================================

set local lock_timeout = '5s';

-- -----------------------------------------------------------------------------
-- 1. Código por mesa
-- -----------------------------------------------------------------------------

-- Mismo alfabeto y generador que taller_codigo_seguimiento, con 12 caracteres.
create or replace function public.restaurante_codigo_qr()
returns text
language plpgsql
volatile
set search_path = public
as $$
declare
  v_alfabeto constant text := '23456789abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ';
  v_bytes bytea := decode(replace(gen_random_uuid()::text, '-', ''), 'hex');
  v_codigo text := '';
begin
  for i in 0..11 loop
    v_codigo := v_codigo || substr(v_alfabeto, (get_byte(v_bytes, i) % 56) + 1, 1);
  end loop;
  return v_codigo;
end;
$$;
revoke all on function public.restaurante_codigo_qr() from public, anon, authenticated;
grant execute on function public.restaurante_codigo_qr() to authenticated, service_role;

-- Las mesas y cuartos que ya existen reciben su código al agregar la columna
-- (el default volátil se evalúa fila por fila).
alter table public.restaurant_places
  add column qr_code text not null default public.restaurante_codigo_qr();
alter table public.restaurant_places
  add constraint restaurant_places_qr_code_uq unique (qr_code);

alter table public.restaurant_settings
  add column qr_enabled boolean not null default false;

-- -----------------------------------------------------------------------------
-- 2. Solicitudes del QR
-- -----------------------------------------------------------------------------

create table public.restaurant_qr_requests (
  id            uuid primary key default gen_random_uuid(),
  company_id    uuid not null references public.companies(id) on delete cascade,
  branch_id     uuid not null references public.branches(id) on delete cascade,
  place_id      uuid not null references public.restaurant_places(id) on delete cascade,
  kind          text not null check (kind in ('order', 'waiter', 'bill')),
  lines         jsonb not null default '[]'::jsonb check (jsonb_typeof(lines) = 'array'),
  customer_name text,
  note          text,
  device        text not null,
  status        text not null default 'pending' check (status in ('pending', 'accepted', 'rejected', 'done')),
  order_id      uuid references public.restaurant_orders(id) on delete set null,
  handled_by    uuid references public.profiles(id) on delete set null,
  handled_at    timestamptz,
  reject_reason text,
  created_at    timestamptz not null default now()
);
create index restaurant_qr_requests_place_idx on public.restaurant_qr_requests(place_id, created_at);
create index restaurant_qr_requests_branch_status_idx on public.restaurant_qr_requests(branch_id, status);
create index restaurant_qr_requests_company_idx on public.restaurant_qr_requests(company_id);
create index restaurant_qr_requests_order_idx on public.restaurant_qr_requests(order_id) where order_id is not null;
create index restaurant_qr_requests_handled_by_idx on public.restaurant_qr_requests(handled_by) where handled_by is not null;

alter table public.restaurant_qr_requests enable row level security;

-- Solo ver. Escribir, únicamente por las RPC (security definer).
create policy restaurant_qr_requests_select on public.restaurant_qr_requests
  for select using (public.restaurante_ve_pedidos(branch_id, company_id));

revoke all on table public.restaurant_qr_requests from public, anon, authenticated;
grant select on public.restaurant_qr_requests to authenticated;
grant select, insert, update, delete on public.restaurant_qr_requests to service_role;

alter publication supabase_realtime add table public.restaurant_qr_requests;

-- -----------------------------------------------------------------------------
-- 3. El administrador recibe las claves del Restaurante al encender el módulo
-- -----------------------------------------------------------------------------

create or replace function public._restaurante_roles_de_sistema(p_company_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  -- Adoptar los que ya existen por nombre y sin clave.
  update public.roles set key = 'cocina', is_system = true
   where company_id = p_company_id and key is null and name = 'Cocina'
     and not exists (select 1 from public.roles where company_id = p_company_id and key = 'cocina');
  update public.roles set key = 'camarero', is_system = true
   where company_id = p_company_id and key is null and name = 'Camarero'
     and not exists (select 1 from public.roles where company_id = p_company_id and key = 'camarero');

  insert into public.roles (company_id, name, key, is_system, description, permissions)
  values
    (p_company_id, 'Cocina', 'cocina', true, 'Usa la pantalla de cocina: ve los platos y los marca listos.',
     '{"restaurant-kitchen":["view","edit"]}'::jsonb),
    (p_company_id, 'Camarero', 'camarero', true, 'Abre pedidos, agrega platos y los manda a cocina.',
     '{"restaurant":["view","create","edit"]}'::jsonb)
  on conflict (company_id, key) where key is not null do nothing;

  -- El administrador: solo las claves que le falten; las que ya tiene no se tocan.
  update public.roles r
     set permissions = r.permissions || (
       select coalesce(jsonb_object_agg(k.key, k.actions), '{}'::jsonb)
         from jsonb_each('{"restaurant":["view","create","edit"],
                           "restaurant-void":["edit"],
                           "restaurant-tip":["edit"],
                           "restaurant-kitchen":["view","edit"],
                           "restaurant-config":["view","edit"]}'::jsonb) as k(key, actions)
        where not (coalesce(r.permissions, '{}'::jsonb) ? k.key)
     )
   where r.company_id = p_company_id and r.key = 'admin';
end;
$$;

-- Las empresas que ya tienen el Restaurante encendido.
select public._restaurante_roles_de_sistema(cm.company_id)
  from public.company_modules cm
 where cm.module_key = 'restaurant' and cm.enabled;
