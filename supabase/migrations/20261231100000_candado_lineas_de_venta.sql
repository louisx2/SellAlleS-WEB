-- A una venta no se le agregan líneas por fuera de la app.
--
-- 20261216090000 cerró cambiar y borrar sale_items desde la API, pero INSERT se quedó:
-- create_sale_with_items es SECURITY INVOKER y graba las líneas con el rol del usuario.
-- Por ahí, cualquiera con sesión podía agregarle líneas a una venta ya cobrada.
--
-- La venta ya deja una marca mientras graba (sellalles.vendiendo, que usan Hotel y el
-- 10 % por línea) y la quita al terminar. Desde la API nadie puede ponerla: ninguna
-- función expuesta deja escoger qué ajuste cambiar. Sin la marca, los roles de la API no
-- insertan. El servidor (importar, sembrar la demo, SECURITY DEFINER) sigue igual.
--
-- No toca create_sale_with_items. El nombre deja este trigger de último entre los BEFORE
-- INSERT (van por orden alfabético), para que los candados de Hotel, lo devuelto y el
-- 10 % sigan dando su propio mensaje.

-- Si la tabla está ocupada, mejor fallar que dejar a los demás esperando.
set local lock_timeout = '5s';

create or replace function public.sale_items_solo_al_vender()
returns trigger
language plpgsql
set search_path to 'public'
as $function$
begin
  if current_user in ('anon', 'authenticated')
     and current_setting('sellalles.vendiendo', true) is distinct from 'on' then
    raise exception 'Las líneas de una venta solo se agregan al vender.';
  end if;
  return new;
end;
$function$;

revoke all on function public.sale_items_solo_al_vender() from public, anon, authenticated;

create or replace trigger trg_solo_al_vender
  before insert on public.sale_items
  for each row execute function public.sale_items_solo_al_vender();
