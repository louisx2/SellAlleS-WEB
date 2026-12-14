-- 4D · Recetas: la receta de un plato (o de una opción del plato) y su costo.
-- La receta solo se escribe por guardar_receta. No toca ninguna función viva.

-- Crea FK hacia products y product_options y triggers en products: si una venta tiene
-- products tomada, se espera 5 s como mucho y falla sin tocar nada.
set local lock_timeout = '5s';

-- 1. Tabla. Sin claves únicas compuestas: dos columnas con FK a products en una
-- clave primaria o única harían que PostgREST la tome por tabla puente (embeds en 300).
create table public.recipe_items (
  id            uuid primary key default gen_random_uuid(),
  company_id    uuid not null,
  product_id    uuid references public.products(id) on delete cascade,
  option_id     uuid references public.product_options(id) on delete cascade,
  ingredient_id uuid not null references public.products(id) on delete restrict,
  quantity      numeric(12,3) not null check (quantity > 0),
  position      integer not null default 0,
  created_at    timestamptz not null default now(),
  check (num_nonnulls(product_id, option_id) = 1)
);
create index recipe_items_product_idx on public.recipe_items(product_id);
create index recipe_items_option_idx on public.recipe_items(option_id);
create index recipe_items_ingredient_idx on public.recipe_items(ingredient_id);
-- «¿La empresa tiene alguna receta?»: el candado de las ventas (Task 2), la salida
-- temprana de restaurante_faltantes y la carga del POS.
create index recipe_items_company_idx on public.recipe_items(company_id);

comment on table public.recipe_items is
  'Líneas de la receta de un plato (product_id) o de una opción del plato (option_id): cada una es un ingrediente y su cantidad. Solo las escribe guardar_receta.';

alter table public.recipe_items enable row level security;
create policy recipe_items_select on public.recipe_items
  for select using (company_id = public.current_company_id() or public.is_super_admin());

revoke all on public.recipe_items from public, anon, authenticated;
grant select on public.recipe_items to authenticated;
grant all on public.recipe_items to service_role;

-- 2. Costo de la receta del plato (sin opciones); null si no tiene receta.
create function public._receta_costo(p_product_id uuid) returns numeric
language sql stable security definer set search_path = public as $$
  select round(sum(r.quantity * i.cost), 2)
    from public.recipe_items r
    join public.products i on i.id = r.ingredient_id
   where r.product_id = p_product_id
$$;
revoke all on function public._receta_costo(uuid) from public, anon, authenticated;

-- 3. Guardar la receta (reemplaza todas las líneas del plato o de la opción).
create function public.guardar_receta(p_product_id uuid, p_option_id uuid, p_lineas jsonb)
returns void
language plpgsql security definer set search_path = public as $$
declare
  v_plato public.products%rowtype;
  v_ing public.products%rowtype;
  v_l jsonb;
  v_ing_id uuid;
  v_cant numeric;
  v_vistos uuid[] := '{}';
  v_pos integer := 0;
begin
  if num_nonnulls(p_product_id, p_option_id) <> 1 then
    raise exception 'Artículo no encontrado.';
  end if;

  if p_option_id is not null then
    select p.* into v_plato
      from public.product_options o
      join public.product_option_groups g on g.id = o.group_id
      join public.products p on p.id = g.product_id
     where o.id = p_option_id and p.company_id = public.current_company_id();
  else
    select * into v_plato from public.products
     where id = p_product_id and company_id = public.current_company_id();
  end if;
  if v_plato.id is null then
    raise exception 'Artículo no encontrado.';
  end if;

  if not (public.restaurante_puede_editar_producto(v_plato.id) or public.is_company_admin()) then
    raise exception 'Tu rol no permite cambiar recetas.';
  end if;

  if p_lineas is null or jsonb_typeof(p_lineas) <> 'array' then
    raise exception 'Artículo no encontrado.';
  end if;

  -- El candado de las recetas de la empresa (el mismo que toman las ventas, anular y
  -- devolver; ver la migración de la Task 2), antes de leer nada que se compruebe: dos
  -- guardados a la vez van uno detrás de otro, así no puede quedar «P lleva X» y a la vez
  -- «X tiene receta» por guardarlos al mismo tiempo.
  perform pg_advisory_xact_lock(hashtextextended('recetas:' || v_plato.company_id::text, 0));

  -- Un guardado a la vez por plato.
  perform 1 from public.products where id = v_plato.id for update;

  for v_l in select * from jsonb_array_elements(p_lineas) loop
    v_ing_id := nullif(v_l->>'ingredient_id', '')::uuid;
    select * into v_ing from public.products where id = v_ing_id;
    if v_ing.id is null or v_ing.company_id <> v_plato.company_id then
      raise exception 'Artículo no encontrado.';
    end if;
    if v_ing.branch_id <> v_plato.branch_id then
      raise exception '«%» no es un artículo de esta sucursal.', v_ing.name;
    end if;
    if v_ing.id = v_plato.id then
      raise exception 'Un artículo no puede ser ingrediente de sí mismo.';
    end if;
    if not coalesce(v_ing.tracks_stock, true) then
      raise exception '«%» no maneja existencias; no puede ser ingrediente.', v_ing.name;
    end if;
    if v_ing.id = any (v_vistos) then
      raise exception '«%» va dos veces en la receta.', v_ing.name;
    end if;
    v_vistos := v_vistos || v_ing.id;
    begin
      v_cant := (v_l->>'quantity')::numeric;
    exception when others then
      v_cant := null;
    end;
    if v_cant is null or v_cant <= 0 or v_cant <> round(v_cant, 3) or v_cant >= 1000000000 then
      raise exception 'La cantidad de «%» debe ser mayor que cero, con hasta 3 decimales.', v_ing.name;
    end if;
  end loop;

  if p_product_id is not null and jsonb_array_length(p_lineas) > 0
     and exists (select 1 from public.recipe_items where ingredient_id = v_plato.id) then
    raise exception 'Este artículo es ingrediente de otra receta; no puede tener receta propia.';
  end if;

  if p_option_id is not null then
    delete from public.recipe_items where option_id = p_option_id;
  else
    delete from public.recipe_items where product_id = p_product_id;
  end if;

  for v_l in select * from jsonb_array_elements(p_lineas) loop
    insert into public.recipe_items (company_id, product_id, option_id, ingredient_id, quantity, position)
    values (v_plato.company_id, p_product_id, p_option_id,
            (v_l->>'ingredient_id')::uuid, (v_l->>'quantity')::numeric, v_pos);
    v_pos := v_pos + 1;
  end loop;

  -- Receta de plato no vacía: el plato deja de manejar existencias propias y su costo es el de la receta.
  if p_product_id is not null and v_pos > 0 then
    update public.products
       set tracks_stock = false, cost = public._receta_costo(p_product_id)
     where id = p_product_id;
  end if;
end $$;

revoke all on function public.guardar_receta(uuid, uuid, jsonb) from public, anon, authenticated;
grant execute on function public.guardar_receta(uuid, uuid, jsonb) to authenticated, service_role;

-- 4. Protección: un plato con receta no cuenta existencias propias, y un ingrediente las cuenta siempre.
create function public.recetas_proteger_producto() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.tracks_stock and not old.tracks_stock
     and exists (select 1 from public.recipe_items where product_id = new.id) then
    raise exception 'Este artículo tiene receta. Quita la receta para manejar sus existencias.';
  end if;
  if not new.tracks_stock and old.tracks_stock
     and exists (select 1 from public.recipe_items where ingredient_id = new.id) then
    raise exception 'Este artículo es ingrediente de una receta. Quítalo de las recetas para dejar de contar sus existencias.';
  end if;
  return new;
end $$;
revoke all on function public.recetas_proteger_producto() from public, anon, authenticated;

create trigger recetas_proteger_producto before update of tracks_stock on public.products
  for each row when (new.tracks_stock is distinct from old.tracks_stock)
  execute function public.recetas_proteger_producto();

-- 5. Costo al día: si cambia el costo de un ingrediente, se recalcula el de sus platos.
create function public.recetas_costo_ingrediente() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  update public.products p
     set cost = public._receta_costo(p.id)
   where p.id in (select r.product_id from public.recipe_items r
                   where r.ingredient_id = new.id and r.product_id is not null);
  return null;
end $$;
revoke all on function public.recetas_costo_ingrediente() from public, anon, authenticated;

create trigger recetas_costo_ingrediente after update of cost on public.products
  for each row when (new.cost is distinct from old.cost)
  execute function public.recetas_costo_ingrediente();
