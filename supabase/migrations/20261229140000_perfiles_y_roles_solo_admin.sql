-- Quién escribe profiles y roles.
--
-- profiles_update dejaba a cada quien editar su fila entera, is_super_admin incluido, y
-- las de su empresa; profiles_insert, crearse un perfil con la empresa y el rol que
-- quisiera; roles_all, a un cajero editar los permisos de su propio rol. Leer sigue
-- igual. Administrar pide is_company_admin(), como profile_companies y profile_roles: el
-- rol «Administrador» de una sucursal no basta.
--
-- Las funciones de borde escriben con service_role, que se salta el RLS; el registro y la
-- siembra de roles corren en funciones SECURITY DEFINER.

-- profiles --------------------------------------------------------------------------

drop policy if exists profiles_insert on public.profiles;
drop policy if exists profiles_update on public.profiles;
drop policy if exists profiles_delete on public.profiles;

-- La app solo inserta perfiles desde Admin → Empresas; el resto nace en handle_new_user
-- o en admin-user-actions. Nadie los borra directo: se borra la cuenta y cae en cascada.
create policy profiles_insert on public.profiles
  for insert to authenticated
  with check ((select public.is_super_admin()));

create policy profiles_delete on public.profiles
  for delete to authenticated
  using ((select public.is_super_admin()));

create policy profiles_update on public.profiles
  for update to authenticated
  using (id = (select auth.uid())
         or (company_id = (select public.current_company_id()) and (select public.is_company_admin()))
         or (select public.is_super_admin()))
  with check (id = (select auth.uid())
              or (company_id = (select public.current_company_id()) and (select public.is_company_admin()))
              or (select public.is_super_admin()));

-- El RLS decide qué filas, no qué columnas. Estas no las cambia ni su dueño ni el admin
-- de la empresa: una columna nueva de profiles que dé acceso va también en esta lista.
-- is_active la escribe admin-users, que además bloquea la cuenta en Auth. El rol dentro
-- de una empresa lo cuida resolve_active_role; aquí, el que se pone sin empresa.
-- Sin auth.uid() son el registro, los crons y service_role.
create or replace function public.proteger_perfil()
 returns trigger
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
begin
  if auth.uid() is null or public.is_platform_super_admin() then
    return NEW;
  end if;

  if NEW.is_super_admin is distinct from OLD.is_super_admin
     or NEW.is_active is distinct from OLD.is_active
     or NEW.email is distinct from OLD.email
     or NEW.email_confirmed_at is distinct from OLD.email_confirmed_at
     or NEW.email_bounced_at is distinct from OLD.email_bounced_at
     or (NEW.company_id is null and NEW.role is distinct from OLD.role) then
    raise exception 'No tienes permiso para cambiar ese dato del perfil.'
      using errcode = '42501';
  end if;

  return NEW;
end;
$function$;

revoke all on function public.proteger_perfil() from public, anon, authenticated;

drop trigger if exists trg_proteger_perfil on public.profiles;
create trigger trg_proteger_perfil
  before update on public.profiles
  for each row execute function public.proteger_perfil();

-- roles -----------------------------------------------------------------------------

drop policy if exists roles_all on public.roles;

create policy roles_select on public.roles
  for select to authenticated
  using (company_id = (select public.current_company_id()) or (select public.is_super_admin()));

create policy roles_insert on public.roles
  for insert to authenticated
  with check ((company_id = (select public.current_company_id()) and (select public.is_company_admin()))
              or (select public.is_super_admin()));

create policy roles_update on public.roles
  for update to authenticated
  using ((company_id = (select public.current_company_id()) and (select public.is_company_admin()))
         or (select public.is_super_admin()))
  with check ((company_id = (select public.current_company_id()) and (select public.is_company_admin()))
              or (select public.is_super_admin()));

create policy roles_delete on public.roles
  for delete to authenticated
  using ((company_id = (select public.current_company_id()) and (select public.is_company_admin()))
         or (select public.is_super_admin()));

-- Nadie lee estas tablas sin sesión, y TRUNCATE no pasa por el RLS.
revoke all on public.profiles, public.roles from anon;
revoke truncate, references, trigger on public.profiles, public.roles from authenticated;
