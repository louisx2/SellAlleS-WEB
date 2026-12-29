set local lock_timeout = '5s';

-- =============================================================================
-- Artículo como parte de pago (3/4): Recibidos. Revisar, poner en venta y descartar.
-- Mientras está «Por revisar» el artículo no existe en el inventario.
-- =============================================================================

-- El artículo por revisar, bloqueado, si quien llama puede cambiarlo. Es interna.
create function public._trade_in_para_revisar(p_id uuid)
returns public.trade_ins language plpgsql security definer set search_path to 'public' as $$
declare v public.trade_ins%rowtype;
begin
  select * into v from public.trade_ins where id = p_id for update;
  if not found or (v.company_id <> public.current_company_id() and not public.is_super_admin()) then
    raise exception 'Artículo recibido no encontrado.';
  end if;
  if not public.is_module_enabled(v.company_id, 'trade-in', false) then
    raise exception 'Recibir artículos como parte de pago está desactivado para esta empresa.';
  end if;
  if not public.trade_in_tiene_permiso(v.branch_id, 'edit') then
    raise exception 'Tu rol no permite revisar los artículos recibidos de esta sucursal.';
  end if;
  if v.status <> 'received' then
    raise exception 'Este artículo ya no está por revisar.';
  end if;
  return v;
end $$;
revoke all on function public._trade_in_para_revisar(uuid) from public, anon, authenticated;

-- Todo menos el valor acordado: ese quedó en la factura.
create function public.trade_in_editar(p_id uuid, p_datos jsonb)
returns void language plpgsql security definer set search_path to 'public' as $$
declare
  v      public.trade_ins%rowtype := public._trade_in_para_revisar(p_id);
  v_tipo public.trade_in_types%rowtype;
begin
  if btrim(coalesce(p_datos->>'name', '')) = '' then
    raise exception 'Escribe la descripción del artículo recibido.';
  end if;
  if nullif(p_datos->>'type_id', '') is not null then
    select * into v_tipo from public.trade_in_types
     where id = (p_datos->>'type_id')::uuid and company_id = v.company_id;
    if not found then
      raise exception 'El tipo del artículo recibido no es válido.';
    end if;
  end if;
  update public.trade_ins
     set name = btrim(p_datos->>'name'),
         identifier = nullif(btrim(p_datos->>'identifier'), ''),
         condition = nullif(btrim(p_datos->>'condition'), ''),
         notes = nullif(btrim(p_datos->>'notes'), ''),
         data = case when jsonb_typeof(p_datos->'data') = 'object' then p_datos->'data' else '{}'::jsonb end,
         type_id = v_tipo.id,
         type_name = coalesce(v_tipo.name, 'General')
   where id = v.id;
end $$;

create function public.trade_in_descartar(p_id uuid, p_motivo text)
returns void language plpgsql security definer set search_path to 'public' as $$
declare v public.trade_ins%rowtype := public._trade_in_para_revisar(p_id);
begin
  if btrim(coalesce(p_motivo, '')) = '' then
    raise exception 'Escribe el motivo.';
  end if;
  update public.trade_ins
     set status = 'discarded', discard_reason = btrim(p_motivo), reviewed_at = now(),
         reviewed_by_name = (select name from public.profiles where id = auth.uid())
   where id = v.id;
end $$;

-- Crea la unidad que se vende, con el valor acordado como costo. Un tipo «Es vehículo»
-- con Motopréstamos encendido entra a Vehículos; lo demás, un artículo con existencia 1.
create function public.trade_in_poner_en_venta(p_id uuid, p_datos jsonb)
returns jsonb language plpgsql security definer set search_path to 'public' as $$
declare
  v          public.trade_ins%rowtype := public._trade_in_para_revisar(p_id);
  v_precio   numeric := (nullif(btrim(p_datos->>'price'), ''))::numeric;
  v_producto uuid;
  v_vehiculo uuid;
  v_cat      record;
  v_restr    text;
  v_vieja    record;
begin
  if v_precio is null or v_precio <= 0 or v_precio in ('NaN', 'Infinity') then
    raise exception 'Escribe el precio de venta.';
  end if;

  if public.is_module_enabled(v.company_id, 'motoprestamos', false)
     and exists (select 1 from public.trade_in_types where id = v.type_id and is_vehicle) then
    v_producto := (nullif(p_datos->>'product_id', ''))::uuid;
    if v_producto is null or not exists (
         select 1 from public.products where id = v_producto and company_id = v.company_id
            and branch_id = v.branch_id and is_vehicle and is_active) then
      raise exception 'Elige el artículo-vehículo de esta sucursal.';
    end if;
    if btrim(coalesce(p_datos->>'chassis', '')) = '' then
      raise exception 'Escribe el chasis.';
    end if;
    -- La moto que vendió la misma tienda (o que fue garantía suya) y vuelve: su ficha vieja
    -- queda de baja con su historial, y entra una nueva. El chasis se compara como en vehicles_chassis_uq.
    select id, status, sale_id into v_vieja from public.vehicles
     where company_id = v.company_id and status in ('vendido', 'liberado')
       and upper(regexp_replace(chassis, '\s', '', 'g')) = upper(regexp_replace(p_datos->>'chassis', '\s', '', 'g'))
     for update;
    if found then
      if v_vieja.status = 'vendido' and exists (
           select 1 from public.sales where id = v_vieja.sale_id and cancelled_at is null and payment_status::text <> 'paid') then
        raise exception 'Ese vehículo lo vendió la tienda y esa venta todavía se debe. Sáldala antes de ponerlo en venta.';
      end if;
      perform set_config('motos.sistema', 'si', true);
      perform set_config('motos.nota', 'Volvió como parte de pago de otra venta.', true);
      update public.vehicles set status = 'baja' where id = v_vieja.id;
      perform set_config('motos.sistema', '', true);
      perform set_config('motos.nota', '', true);
    end if;
    begin
      insert into public.vehicles
        (company_id, branch_id, origin, product_id, condition, cost, price, chassis, brand, model, year,
         color, engine_number, plate, registration_number, notes)
      values
        (v.company_id, v.branch_id, 'inventario', v_producto, 'usado', v.value, v_precio,
         p_datos->>'chassis', nullif(btrim(p_datos->>'brand'), ''), nullif(btrim(p_datos->>'model'), ''),
         (nullif(btrim(p_datos->>'year'), ''))::int, nullif(btrim(p_datos->>'color'), ''),
         nullif(btrim(p_datos->>'engine_number'), ''), nullif(btrim(p_datos->>'plate'), ''),
         nullif(btrim(p_datos->>'registration_number'), ''),
         concat_ws(E'\n', 'Recibido como parte de pago.',
           'Matrícula recibida: ' || case when coalesce((p_datos->>'registration_received')::boolean, false) then 'sí' else 'no' end,
           v.notes))
      returning id into v_vehiculo;
    exception when unique_violation then
      get stacked diagnostics v_restr = constraint_name;
      if v_restr = 'vehicles_chassis_uq' then
        raise exception 'Ya hay otro vehículo con ese chasis.' using errcode = '23505', hint = 'chasis_duplicado';
      end if;
      raise;
    end;
    -- La unidad guarda de qué artículo es; aquí se anota el vehículo.
    v_producto := null;
  else
    if btrim(coalesce(p_datos->>'name', '')) = '' then
      raise exception 'Escribe el nombre del artículo.';
    end if;
    if nullif(p_datos->>'category_id', '') is not null then
      select id, name into v_cat from public.product_categories
       where id = (p_datos->>'category_id')::uuid and company_id = v.company_id;
      if not found then
        raise exception 'La categoría no es válida.';
      end if;
    else
      select null::uuid as id, null::text as name into v_cat;
    end if;
    -- El código repetido lo rechaza trg_impedir_codigo_producto_repetido, con su hint.
    insert into public.products
      (company_id, branch_id, name, code, price, cost, itbis, stock, tracks_stock, category, category_id, description)
    values
      (v.company_id, v.branch_id, btrim(p_datos->>'name'), nullif(btrim(p_datos->>'code'), ''), v_precio, v.value,
       coalesce((p_datos->>'itbis')::boolean, false), 1, true, v_cat.name, v_cat.id,
       'Recibido como parte de pago.')
    returning id into v_producto;
  end if;

  update public.trade_ins
     set status = 'for_sale', product_id = v_producto, vehicle_id = v_vehiculo, reviewed_at = now(),
         reviewed_by_name = (select name from public.profiles where id = auth.uid())
   where id = v.id;
  return jsonb_build_object('product_id', v_producto, 'vehicle_id', v_vehiculo);
end $$;

-- ¿La unidad puesta en venta sigue en su sucursal, sin vender?
create function public.trade_in_disponible(p_id uuid)
returns boolean language sql stable security definer set search_path to 'public' as $$
  select exists (
    select 1 from public.trade_ins t
      left join public.products p on p.id = t.product_id
      left join public.vehicles v on v.id = t.vehicle_id
     where t.id = p_id and t.status = 'for_sale'
       and (t.company_id = public.current_company_id() or public.is_super_admin())
       and ((t.vehicle_id is not null and v.status = 'disponible' and v.branch_id = t.branch_id)
         or (t.vehicle_id is null and p.is_active and p.stock >= 1 and p.branch_id = t.branch_id)))
$$;

revoke all on function public.trade_in_editar(uuid, jsonb) from public, anon;
revoke all on function public.trade_in_descartar(uuid, text) from public, anon;
revoke all on function public.trade_in_poner_en_venta(uuid, jsonb) from public, anon;
revoke all on function public.trade_in_disponible(uuid) from public, anon;
grant execute on function public.trade_in_editar(uuid, jsonb) to authenticated, service_role;
grant execute on function public.trade_in_descartar(uuid, text) to authenticated, service_role;
grant execute on function public.trade_in_poner_en_venta(uuid, jsonb) to authenticated, service_role;
grant execute on function public.trade_in_disponible(uuid) to authenticated, service_role;
