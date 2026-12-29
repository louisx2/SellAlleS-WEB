-- Asignar sucursales y roles es cosa de quien administra la empresa.
--
-- profile_branches.role_id decide lo que alguien puede hacer en cada sucursal, y la
-- política profile_branches_all dejaba escribir la tabla a cualquiera de la empresa: un
-- cajero podía, llamando a la API, ponerse el rol Administrador o asignarse otra
-- sucursal. Leer sigue igual (el perfil, Usuarios, y las listas de personal lo usan);
-- escribir pide lo mismo que profile_companies y profile_roles: is_company_admin().
--
-- Un rol a medida con «Usuarios» o el rol Administrador de una sucursal no bastan, y no
-- es un cambio para ellos: guardar un usuario ya les fallaba en profile_companies.
-- admin-user-actions y admin-users escriben con service_role, que se salta el RLS.

drop policy if exists profile_branches_all on public.profile_branches;

create policy profile_branches_select on public.profile_branches
  for select to authenticated
  using (company_id = (select public.current_company_id()) or (select public.is_super_admin()));

create policy profile_branches_insert on public.profile_branches
  for insert to authenticated
  with check ((company_id = (select public.current_company_id()) and (select public.is_company_admin()))
              or (select public.is_super_admin()));

create policy profile_branches_update on public.profile_branches
  for update to authenticated
  using ((company_id = (select public.current_company_id()) and (select public.is_company_admin()))
         or (select public.is_super_admin()))
  with check ((company_id = (select public.current_company_id()) and (select public.is_company_admin()))
              or (select public.is_super_admin()));

create policy profile_branches_delete on public.profile_branches
  for delete to authenticated
  using ((company_id = (select public.current_company_id()) and (select public.is_company_admin()))
         or (select public.is_super_admin()));

-- Nadie lee esta tabla sin sesión, y TRUNCATE no pasa por el RLS.
revoke all on public.profile_branches from anon;
revoke truncate, references, trigger on public.profile_branches from authenticated;

-- La otra puerta a la misma tabla: al cambiar profiles.branch_id (cada quien puede
-- cambiar el suyo) este disparador crea la asignación como dueño, sin RLS, y servía para
-- entrar a cualquier sucursal, hasta de otra empresa. Ahora, si la asignación no existe,
-- solo la crea quien administra la empresa DE ESA SUCURSAL. Elegir una sucursal que ya
-- se tiene sigue siendo libre. Sin auth.uid() son el registro, los crons y service_role.
create or replace function public.sync_default_branch_assignment()
 returns trigger
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare
  v_company uuid;
begin
  if NEW.branch_id is null then
    return NEW;
  end if;

  select company_id into v_company from public.branches where id = NEW.branch_id;
  if v_company is null then
    return NEW;
  end if;

  if exists (select 1 from public.profile_branches
              where profile_id = NEW.id and branch_id = NEW.branch_id) then
    return NEW;
  end if;

  if auth.uid() is not null
     and not public.is_platform_super_admin()
     and not exists (select 1 from public.profile_companies
                      where profile_id = auth.uid() and company_id = v_company and role = 'admin') then
    raise exception 'Solo un administrador de la empresa puede asignar sucursales.'
      using errcode = '42501';
  end if;

  insert into public.profile_branches (profile_id, branch_id, company_id)
  values (NEW.id, NEW.branch_id, v_company)
  on conflict do nothing;

  return NEW;
end;
$function$;
