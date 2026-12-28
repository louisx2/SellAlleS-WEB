-- =============================================================================
-- El enlace de reservas del Hotel se cierra con la empresa en solo facturación
-- -----------------------------------------------------------------------------
-- En ese modo (src/lib/bloqueo.ts: la prueba venció, o el super admin la pasó a
-- solo ventas por atraso) recepción no puede confirmar ni rechazar, así que el
-- cliente se quedaba esperando. La página le dice lo de siempre: que el enlace
-- no está activo y que se comunique con el hotel. No se apaga nada guardado:
-- abre solo en cuanto la empresa paga.
--
-- Solo cambia `_hotel_enlace`, la puerta de las cuatro RPC públicas. `create or
-- replace` conserva sus permisos; se repiten para que quede escrito.
-- =============================================================================

create or replace function public._hotel_enlace(p_codigo text)
returns public.hotel_settings
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_set public.hotel_settings%rowtype;
begin
  select * into v_set from public.hotel_settings where link_code = p_codigo and link_enabled;
  if not found
     or not public.is_module_enabled(v_set.company_id, 'hotel', false)
     or public.empresa_suspendida(v_set.company_id)
     -- La misma regla que `motivoDeBloqueo` (src/lib/bloqueo.ts).
     or exists (
       select 1 from public.companies c
        where c.id = v_set.company_id
          and (c.solo_ventas or (c.status = 'trial' and c.trial_ends_at < now())))
     or not exists (select 1 from public.branches b where b.id = v_set.branch_id and b.is_active) then
    raise exception 'Este enlace no está activo.';
  end if;
  return v_set;
end;
$$;

revoke all on function public._hotel_enlace(text) from public, anon, authenticated, service_role;
