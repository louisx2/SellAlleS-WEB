-- El QR de la mesa se apaga con la sucursal.
--
-- _restaurante_qr_mesa es la puerta de las tres RPC públicas del QR (menú, enviar y
-- estado). Miraba la mesa, el módulo, la empresa suspendida y los ajustes del QR, pero
-- no si la sucursal sigue activa: al desactivarla, el QR pegado en la mesa seguía
-- abriendo el menú y recibiendo pedidos que nadie iba a ver.
--
-- Lo único que cambia es la condición de branches.is_active. La firma es la misma, así
-- que `create or replace` conserva los permisos (solo postgres y service_role).

create or replace function public._restaurante_qr_mesa(p_codigo text)
returns public.restaurant_places
language plpgsql
stable
security definer
set search_path to 'public'
as $function$
declare
  v_place public.restaurant_places%rowtype;
begin
  select * into v_place from public.restaurant_places
   where qr_code = p_codigo and is_active and kind = 'table';
  if not found
     or not public.is_module_enabled(v_place.company_id, 'restaurant', false)
     or public.empresa_suspendida(v_place.company_id)
     or not exists (select 1 from public.branches b where b.id = v_place.branch_id and b.is_active)
     or not exists (
       select 1 from public.restaurant_settings s
        where s.branch_id = v_place.branch_id and s.qr_enabled
          and s.uses_tables and 'table' = any(s.order_types)) then
    raise exception 'Este QR no está activo.';
  end if;
  return v_place;
end;
$function$;
