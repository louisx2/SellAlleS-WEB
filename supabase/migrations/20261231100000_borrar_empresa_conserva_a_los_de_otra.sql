-- Borrar una empresa no se lleva a quien también está en otra.
--
-- profiles.company_id (la empresa activa) cae en cascada: se perdía el perfil de quien
-- tuviera activa la que se borra, aunque trabajara en más empresas, y el del propio super
-- admin. Además salían en la lista que devuelve esta función, que es la que purge_users
-- (admin-user-actions) usa para borrar cuentas de acceso. Va ANTES de desplegarla.
--
-- Ahora pasan a otra de sus empresas; el rol lo refresca resolve_active_role. El super
-- admin sin otra se queda sin ninguna. La sucursal queda vacía, como al cambiar de empresa
-- en la app.

create or replace function public.delete_company_cascade(p_company_id uuid)
 returns uuid[]
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare
  v_profile_ids uuid[];
begin
  if not is_super_admin() then
    raise exception 'Solo un super administrador puede eliminar una empresa.';
  end if;

  if not exists (select 1 from public.companies where id = p_company_id) then
    raise exception 'Empresa no encontrada.';
  end if;

  -- sales.quote_id es NO ACTION hacia quotes: hay que vaciar las ventas antes de
  -- poder borrar las cotizaciones sin que el FK lo bloquee.
  delete from public.sales where company_id = p_company_id;
  delete from public.quotes where company_id = p_company_id;

  -- Vamos a borrar a TODOS los usuarios de la empresa (incluido el/los admin);
  -- este trigger existe para proteger operación normal, no aplica a un borrado total.
  -- El ALTER bloquea además las escrituras en profiles hasta el final: nadie cambia de
  -- empresa activa entre que se decide quién se queda y el borrado.
  alter table public.profiles disable trigger trg_prevent_last_admin_lockout;

  -- También quien no tiene ninguna activa: con una sola empresa, la app no se la deja elegir.
  with de_esta as (
    select p.id,
           (select pc.company_id from public.profile_companies pc
             where pc.profile_id = p.id and pc.company_id <> p_company_id
             order by pc.created_at, pc.company_id limit 1) as otra
      from public.profiles p
     where p.company_id = p_company_id
        or (p.company_id is null
            and exists (select 1 from public.profile_companies pc
                         where pc.profile_id = p.id and pc.company_id = p_company_id))
  )
  update public.profiles p
     set company_id = d.otra, branch_id = null
    from de_esta d
   where p.id = d.id and (d.otra is not null or p.is_super_admin);

  -- Los que quedan son solo de esta empresa: se van con ella.
  select array_agg(id) into v_profile_ids from public.profiles where company_id = p_company_id;

  delete from public.companies where id = p_company_id;
  alter table public.profiles enable trigger trg_prevent_last_admin_lockout;

  return coalesce(v_profile_ids, array[]::uuid[]);
end;
$function$;

revoke all on function public.delete_company_cascade(uuid) from public, anon;
grant execute on function public.delete_company_cascade(uuid) to authenticated, service_role;
