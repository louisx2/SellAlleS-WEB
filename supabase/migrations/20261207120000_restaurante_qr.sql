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

-- =============================================================================
-- Parte 2: RPC públicas del QR (las llama el cliente sin iniciar sesión).
--   restaurante_qr_menu    : el menú de hoy de la mesa del código.
--   restaurante_qr_enviar  : un pedido, un llamado al camarero o pedir la cuenta.
--   restaurante_qr_estado  : lo que ya pidió ese dispositivo y la cuenta de la mesa.
-- Todas pasan por _restaurante_qr_mesa: QR apagado, mesa inactiva, módulo apagado
-- o empresa suspendida = «Este QR no está activo.» y no se guarda nada.
-- =============================================================================

-- La mesa de un código, si el QR está activo. Interna: sin permisos para nadie.
create or replace function public._restaurante_qr_mesa(p_codigo text)
returns public.restaurant_places
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_place public.restaurant_places%rowtype;
begin
  select * into v_place from public.restaurant_places
   where qr_code = p_codigo and is_active and kind = 'table';
  if not found
     or not public.is_module_enabled(v_place.company_id, 'restaurant', false)
     or public.empresa_suspendida(v_place.company_id)
     or not exists (
       select 1 from public.restaurant_settings s
        where s.branch_id = v_place.branch_id and s.qr_enabled
          and s.uses_tables and 'table' = any(s.order_types)) then
    raise exception 'Este QR no está activo.';
  end if;
  return v_place;
end;
$$;
revoke all on function public._restaurante_qr_mesa(text) from public, anon, authenticated;

-- Los platos que restaurante_agregar_plato aceptaría hoy en la sucursal (mismas
-- condiciones: menú disponible y no agotado hoy, producto activo y no archivado,
-- existencia contra lo ya pedido en cuentas abiertas). Interna.
create or replace function public._restaurante_qr_platos_hoy(p_branch_id uuid, p_company_id uuid)
returns table (pid uuid, nombre text, precio numeric, imagen text, categoria text, posicion integer)
language sql
stable
security definer
set search_path = public
as $$
  select pr.id, pr.name, coalesce(pr.price, 0), pr.image, coalesce(c.name, 'Otros'), m.position
    from public.restaurant_menu_items m
    join public.products pr on pr.id = m.product_id and pr.company_id = p_company_id
    left join public.product_categories c on c.id = pr.category_id
   where m.branch_id = p_branch_id
     and m.is_available
     and m.sold_out_on is distinct from (now() at time zone 'America/Santo_Domingo')::date
     and coalesce(pr.is_active, true) and pr.archived_at is null
     and not (
       coalesce(pr.tracks_stock, true)
       and coalesce(pr.stock, 0) < 1 + coalesce((
         select sum(i.quantity)
           from public.restaurant_order_items i
           join public.restaurant_orders o on o.id = i.order_id
          where i.product_id = pr.id and i.status <> 'void'
            and o.company_id = p_company_id and o.status = 'open'
       ), 0));
$$;
revoke all on function public._restaurante_qr_platos_hoy(uuid, uuid) from public, anon, authenticated;

create or replace function public.restaurante_qr_menu(p_codigo text)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_place public.restaurant_places%rowtype;
  v_hoy   date := (now() at time zone 'America/Santo_Domingo')::date;
  v_set   public.restaurant_settings%rowtype;
  v_res   jsonb;
begin
  v_place := public._restaurante_qr_mesa(p_codigo);
  select * into v_set from public.restaurant_settings where branch_id = v_place.branch_id;

  select jsonb_build_object(
    'negocio', c.name,
    'logo', coalesce(nullif(b.logo_url, ''), nullif(c.logo_url, '')),
    'sucursal', b.name,
    'mesa', v_place.name,
    'hoy', v_hoy,
    'itbisIncluido', coalesce(b.itbis_included, false),
    'propina', jsonb_build_object(
      'aplica', coalesce(v_set.tip_enabled, false) and 'table' = any(coalesce(v_set.tip_order_types, '{}'::text[])),
      'incluida', coalesce(v_set.tip_included, false)),
    'platos', coalesce((
      select jsonb_agg(jsonb_build_object(
        'productId', d.pid, 'nombre', d.nombre, 'precio', d.precio, 'imagen', d.imagen,
        'categoria', d.categoria, 'posicion', d.posicion,
        'grupos', coalesce((
          select jsonb_agg(jsonb_build_object(
            'id', g.id, 'nombre', g.name, 'min', g.min_select, 'max', g.max_select, 'posicion', g.position,
            'opciones', coalesce((
              select jsonb_agg(jsonb_build_object(
                'id', o.id, 'nombre', o.name, 'delta', o.price_delta, 'posicion', o.position)
                order by o.position, o.created_at, o.id)
                from public.product_options o
               where o.group_id = g.id and o.is_available and o.sold_out_on is distinct from v_hoy
            ), '[]'::jsonb))
            order by g.position, g.created_at, g.id)
            from public.product_option_groups g
           where g.product_id = d.pid
        ), '[]'::jsonb))
        order by d.posicion, d.nombre)
        from public._restaurante_qr_platos_hoy(v_place.branch_id, v_place.company_id) d
    ), '[]'::jsonb))
    into v_res
    from public.companies c
    join public.branches b on b.id = v_place.branch_id
   where c.id = v_place.company_id;
  return v_res;
end;
$$;
revoke all on function public.restaurante_qr_menu(text) from public, anon, authenticated;
grant execute on function public.restaurante_qr_menu(text) to anon, authenticated, service_role;

create or replace function public.restaurante_qr_enviar(
  p_codigo text, p_dispositivo text, p_tipo text, p_platos jsonb, p_nombre text, p_nota text)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_place   public.restaurant_places%rowtype;
  v_hoy     date := (now() at time zone 'America/Santo_Domingo')::date;
  v_nombre  text := nullif(btrim(p_nombre), '');
  v_nota    text := nullif(btrim(p_nota), '');
  v_id      uuid;
  v_el      jsonb;
  v_lineas  jsonb := '[]'::jsonb;
  v_pid     uuid;
  v_cant    numeric;
  v_ops     uuid[];
  v_nota_p  text;
  v_prod    text;
  v_opnames text;
  v_msg     text;
begin
  v_place := public._restaurante_qr_mesa(p_codigo);

  if p_dispositivo is null or p_dispositivo !~ '^[A-Za-z0-9-]{16,64}$' then
    raise exception 'No se pudo identificar tu dispositivo.';
  end if;
  if p_tipo is null or p_tipo not in ('order', 'waiter', 'bill') then
    raise exception 'Solicitud no válida.';
  end if;
  if length(coalesce(v_nombre, '')) > 40 then
    raise exception 'El nombre es muy largo.';
  end if;
  if length(coalesce(v_nota, '')) > 200 then
    raise exception 'La nota es muy larga.';
  end if;

  -- Una a la vez por mesa: así los límites aguantan envíos simultáneos.
  perform 1 from public.restaurant_places where id = v_place.id for update;

  if p_tipo in ('waiter', 'bill') then
    select id into v_id from public.restaurant_qr_requests
     where place_id = v_place.id and kind = p_tipo and status = 'pending'
     order by created_at limit 1;
    if v_id is not null then
      return v_id;
    end if;
  end if;

  if (select count(*) from public.restaurant_qr_requests
       where place_id = v_place.id and created_at > now() - interval '60 seconds') >= 5 then
    raise exception 'Espera un momento antes de enviar otra vez.';
  end if;

  if p_tipo = 'order' then
    if (select count(*) from public.restaurant_qr_requests
         where place_id = v_place.id and status = 'pending') >= 10 then
      raise exception 'Hay muchas solicitudes sin atender en esta mesa. Llama al camarero.';
    end if;

    if p_platos is null or jsonb_typeof(p_platos) <> 'array' or jsonb_array_length(p_platos) = 0 then
      raise exception 'Agrega al menos un plato.';
    end if;
    if jsonb_array_length(p_platos) > 30 then
      raise exception 'Son demasiados platos en un pedido.';
    end if;

    for v_el in select * from jsonb_array_elements(p_platos) loop
      if jsonb_typeof(v_el) <> 'object' then
        raise exception 'Plato no válido.';
      end if;
      begin
        v_pid := (v_el ->> 'productId')::uuid;
      exception when others then
        raise exception 'Plato no válido.';
      end;
      if jsonb_typeof(v_el -> 'cantidad') is distinct from 'number'
         or (v_el ->> 'cantidad')::numeric <> trunc((v_el ->> 'cantidad')::numeric)
         or (v_el ->> 'cantidad')::numeric < 1 or (v_el ->> 'cantidad')::numeric > 20 then
        raise exception 'La cantidad debe ser un número entero de 1 a 20.';
      end if;
      v_cant := (v_el ->> 'cantidad')::numeric;

      v_nota_p := case when jsonb_typeof(v_el -> 'nota') = 'string' then nullif(btrim(v_el ->> 'nota'), '') end;
      if length(coalesce(v_nota_p, '')) > 140 then
        raise exception 'La nota del plato es muy larga.';
      end if;

      -- Opciones: ids únicos (uno repetido cuenta una vez).
      if v_el -> 'opciones' is null or jsonb_typeof(v_el -> 'opciones') = 'null' then
        v_ops := '{}'::uuid[];
      elsif jsonb_typeof(v_el -> 'opciones') <> 'array' then
        raise exception 'Plato no válido.';
      else
        begin
          v_ops := array(select distinct x::uuid from jsonb_array_elements_text(v_el -> 'opciones') x);
        exception when others then
          raise exception 'Esa opción no es de este plato.';
        end;
      end if;

      select d.nombre into v_prod
        from public._restaurante_qr_platos_hoy(v_place.branch_id, v_place.company_id) d
       where d.pid = v_pid;
      if v_prod is null then
        select name into v_prod from public.products where id = v_pid and company_id = v_place.company_id;
        if v_prod is null then
          raise exception 'Plato no encontrado.';
        end if;
        raise exception '«%» no hay hoy.', v_prod;
      end if;

      if exists (
        select 1 from unnest(v_ops) x
         where not exists (
           select 1 from public.product_options o
             join public.product_option_groups g on g.id = o.group_id
            where o.id = x and g.product_id = v_pid)
      ) then
        raise exception 'Esa opción no es de este plato.';
      end if;

      select o.name into v_msg
        from public.product_options o
       where o.id = any(v_ops) and (not o.is_available or o.sold_out_on is not distinct from v_hoy)
       order by o.position, o.created_at, o.id
       limit 1;
      if v_msg is not null then
        raise exception '«%» no hay hoy.', v_msg;
      end if;

      select string_agg(o.name, ', ' order by g.position, g.created_at, g.id, o.position, o.created_at, o.id)
        into v_opnames
        from public.product_options o
        join public.product_option_groups g on g.id = o.group_id
       where o.id = any(v_ops);

      v_lineas := v_lineas || jsonb_build_array(jsonb_build_object(
        'productId', v_pid,
        'nombre', case when v_opnames is null then v_prod else v_prod || ' (' || v_opnames || ')' end,
        'cantidad', v_cant::int,
        'opciones', to_jsonb(v_ops),
        'nota', v_nota_p));
    end loop;
  end if;

  insert into public.restaurant_qr_requests
    (company_id, branch_id, place_id, kind, lines, customer_name, note, device)
  values
    (v_place.company_id, v_place.branch_id, v_place.id, p_tipo, v_lineas, v_nombre, v_nota, p_dispositivo)
  returning id into v_id;
  return v_id;
end;
$$;
revoke all on function public.restaurante_qr_enviar(text, text, text, jsonb, text, text) from public, anon, authenticated;
grant execute on function public.restaurante_qr_enviar(text, text, text, jsonb, text, text) to anon, authenticated, service_role;

create or replace function public.restaurante_qr_estado(p_codigo text, p_dispositivo text)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_place public.restaurant_places%rowtype;
  v_hoy   date := (now() at time zone 'America/Santo_Domingo')::date;
  v_order public.restaurant_orders%rowtype;
  v_sol   jsonb;
  v_ped   jsonb;
begin
  v_place := public._restaurante_qr_mesa(p_codigo);

  select coalesce(jsonb_agg(jsonb_build_object(
           'id', r.id, 'tipo', r.kind, 'estado', r.status, 'motivo', r.reject_reason, 'creada', r.created_at)
           order by r.created_at desc), '[]'::jsonb)
    into v_sol
    from (select * from public.restaurant_qr_requests
           where place_id = v_place.id and device = p_dispositivo
             and (created_at at time zone 'America/Santo_Domingo')::date = v_hoy
           order by created_at desc limit 20) r;

  select * into v_order from public.restaurant_orders
   where place_id = v_place.id and status = 'open'
   order by created_at desc limit 1;
  if found then
    select jsonb_build_object('numero', v_order.number, 'platos', coalesce((
             select jsonb_agg(jsonb_build_object('nombre', i.name, 'cantidad', i.quantity, 'estado', i.status)
                    order by i.created_at, i.id)
               from public.restaurant_order_items i
              where i.order_id = v_order.id and i.status <> 'void'), '[]'::jsonb))
      into v_ped;
  end if;

  return jsonb_build_object('solicitudes', v_sol, 'pedido', v_ped);
end;
$$;
revoke all on function public.restaurante_qr_estado(text, text) from public, anon, authenticated;
grant execute on function public.restaurante_qr_estado(text, text) to anon, authenticated, service_role;

-- =============================================================================
-- Parte 3: atender las solicitudes (las llama el personal con sesión).
--   restaurante_qr_aceptar     : pasa un pedido del QR a la cuenta de la mesa.
--   restaurante_qr_rechazar    : rechaza una solicitud, con motivo opcional.
--   restaurante_qr_atender     : marca como hecho «Llamar al camarero» o «Pedir la cuenta».
--   restaurante_qr_nuevo_codigo: cambia el código del QR de una mesa.
-- Los permisos de aceptar son los de las RPC de pedidos que llama (corren con la
-- sesión de quien acepta); si una falla, la transacción entera se deshace.
-- =============================================================================

create or replace function public.restaurante_qr_aceptar(p_request_id uuid)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_req   public.restaurant_qr_requests%rowtype;
  v_mode  text;
  v_order public.restaurant_orders%rowtype;
  v_el    jsonb;
  v_ops   uuid[];
begin
  select * into v_req from public.restaurant_qr_requests where id = p_request_id for update;
  if not found or not public.restaurante_ve_pedidos(v_req.branch_id, v_req.company_id) then
    raise exception 'Solicitud no encontrada.';
  end if;
  if v_req.status <> 'pending' then
    raise exception 'Esa solicitud ya se atendió.';
  end if;
  if v_req.kind <> 'order' then
    raise exception 'Esa solicitud no es un pedido.';
  end if;
  if not public.restaurante_tiene_permiso(v_req.branch_id, 'restaurant', 'edit') then
    raise exception 'Tu rol no permite cambiar pedidos.';
  end if;
  if jsonb_array_length(v_req.lines) = 0 then
    raise exception 'Esa solicitud no tiene platos.';
  end if;

  -- La cuenta abierta de la mesa, o una nueva (un pedido abierto por mesa).
  select * into v_order from public.restaurant_orders
   where place_id = v_req.place_id and status = 'open'
   order by created_at desc limit 1;
  if not found then
    v_order := public.restaurante_abrir_pedido(
      v_req.branch_id, 'table', v_req.place_id, v_req.customer_name, null, null);
  end if;

  for v_el in select * from jsonb_array_elements(v_req.lines) loop
    v_ops := array(select x::uuid from jsonb_array_elements_text(coalesce(v_el -> 'opciones', '[]'::jsonb)) x);
    perform public.restaurante_agregar_plato(
      v_order.id, (v_el ->> 'productId')::uuid, (v_el ->> 'cantidad')::numeric, v_ops, v_el ->> 'nota', false);
  end loop;

  select charge_mode into v_mode from public.restaurant_settings where branch_id = v_req.branch_id;
  if coalesce(v_mode, 'upfront') = 'at_end' then
    perform public.restaurante_enviar_a_cocina(v_order.id, false);
  end if;

  update public.restaurant_qr_requests
     set status = 'accepted', order_id = v_order.id, handled_by = auth.uid(), handled_at = now()
   where id = v_req.id;
  return v_order.id;
end;
$$;
revoke all on function public.restaurante_qr_aceptar(uuid) from public, anon, authenticated;
grant execute on function public.restaurante_qr_aceptar(uuid) to authenticated, service_role;

create or replace function public.restaurante_qr_rechazar(p_request_id uuid, p_reason text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_req    public.restaurant_qr_requests%rowtype;
  v_motivo text := nullif(btrim(p_reason), '');
begin
  select * into v_req from public.restaurant_qr_requests where id = p_request_id for update;
  if not found or not public.restaurante_ve_pedidos(v_req.branch_id, v_req.company_id) then
    raise exception 'Solicitud no encontrada.';
  end if;
  if v_req.status <> 'pending' then
    raise exception 'Esa solicitud ya se atendió.';
  end if;
  if not public.restaurante_tiene_permiso(v_req.branch_id, 'restaurant', 'edit') then
    raise exception 'Tu rol no permite cambiar pedidos.';
  end if;
  if length(coalesce(v_motivo, '')) > 200 then
    raise exception 'El motivo es muy largo.';
  end if;

  update public.restaurant_qr_requests
     set status = 'rejected', reject_reason = v_motivo, handled_by = auth.uid(), handled_at = now()
   where id = v_req.id;
end;
$$;
revoke all on function public.restaurante_qr_rechazar(uuid, text) from public, anon, authenticated;
grant execute on function public.restaurante_qr_rechazar(uuid, text) to authenticated, service_role;

create or replace function public.restaurante_qr_atender(p_request_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_req public.restaurant_qr_requests%rowtype;
begin
  select * into v_req from public.restaurant_qr_requests where id = p_request_id for update;
  if not found or not public.restaurante_ve_pedidos(v_req.branch_id, v_req.company_id) then
    raise exception 'Solicitud no encontrada.';
  end if;
  if v_req.status <> 'pending' then
    raise exception 'Esa solicitud ya se atendió.';
  end if;
  if v_req.kind not in ('waiter', 'bill') then
    raise exception 'Los pedidos se aceptan o se rechazan.';
  end if;
  if not public.restaurante_tiene_permiso(v_req.branch_id, 'restaurant', 'edit') then
    raise exception 'Tu rol no permite cambiar pedidos.';
  end if;

  update public.restaurant_qr_requests
     set status = 'done', handled_by = auth.uid(), handled_at = now()
   where id = v_req.id;
end;
$$;
revoke all on function public.restaurante_qr_atender(uuid) from public, anon, authenticated;
grant execute on function public.restaurante_qr_atender(uuid) to authenticated, service_role;

-- Un código nuevo para la mesa (el viejo deja de servir). Las solicitudes viejas se quedan.
create or replace function public.restaurante_qr_nuevo_codigo(p_place_id uuid)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_place  public.restaurant_places%rowtype;
  v_codigo text;
begin
  select * into v_place from public.restaurant_places where id = p_place_id;
  if not found then
    raise exception 'Mesa no encontrada.';
  end if;
  if not public.restaurante_puede_configurar(v_place.branch_id, v_place.company_id) then
    raise exception 'Tu rol no permite configurar el restaurante.';
  end if;

  loop
    v_codigo := public.restaurante_codigo_qr();
    begin
      update public.restaurant_places set qr_code = v_codigo where id = p_place_id;
      exit;
    exception when unique_violation then
      null;
    end;
  end loop;
  return v_codigo;
end;
$$;
revoke all on function public.restaurante_qr_nuevo_codigo(uuid) from public, anon, authenticated;
grant execute on function public.restaurante_qr_nuevo_codigo(uuid) to authenticated, service_role;
