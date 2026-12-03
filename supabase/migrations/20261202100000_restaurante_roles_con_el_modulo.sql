-- =============================================================================
-- Restaurante: los roles «Cocina» y «Camarero» vienen con el módulo.
--
-- Igual que el rol «Cobrador» de Motopréstamos (cobranza_rol_cobrador): al
-- encender el módulo `restaurant` en una empresa (fila nueva o enabled = true en
-- company_modules) se crean los dos roles de sistema si no están. Ya no hace
-- falta el botón «Crear roles Cocina y Camarero» de la configuración.
--
-- Si la empresa ya tiene un rol con ese nombre y sin clave (lo creó el botón, o
-- el admin a mano), se adopta: se le pone la clave y queda de sistema, en vez de
-- crear otro con el mismo nombre. Sus permisos no se tocan.
--
-- Al final se corre lo mismo para las empresas que ya tienen el módulo encendido.
-- =============================================================================

set local lock_timeout = '5s';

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
end;
$$;

create or replace function public.restaurante_roles_con_el_modulo()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.module_key = 'restaurant' and new.enabled then
    perform public._restaurante_roles_de_sistema(new.company_id);
  end if;
  return new;
end;
$$;

revoke all on function public._restaurante_roles_de_sistema(uuid) from public, anon, authenticated, service_role;
revoke all on function public.restaurante_roles_con_el_modulo() from public, anon, authenticated, service_role;

create trigger trg_restaurante_roles_con_el_modulo
  after insert or update of enabled on public.company_modules
  for each row execute function public.restaurante_roles_con_el_modulo();

-- Las empresas que ya tienen el Restaurante encendido.
select public._restaurante_roles_de_sistema(cm.company_id)
  from public.company_modules cm
 where cm.module_key = 'restaurant' and cm.enabled;
