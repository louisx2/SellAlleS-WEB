-- Una venta no se crea por fuera de la app.
--
-- Hermano de 20261231100000 (las líneas). Cualquiera con sesión podía insertar una fila en
-- `sales` por la API: una venta con total y sin artículos, que sale en los reportes, toma
-- número de comprobante y entra a la bandeja del e-CF.
--
-- La app siempre vende por create_sale_with_items, que pone la marca sellalles.vendiendo
-- antes de crear la venta. Sin la marca, los roles de la API no insertan. El servidor
-- (importar, sembrar la demo, SECURITY DEFINER) sigue igual, y create_sale_with_items no
-- se toca.
--
-- El nombre lo deja, entre los BEFORE INSERT (van por orden alfabético), después de los
-- candados de Hotel, parte de pago y lo devuelto, que dan su propio mensaje, y antes de
-- trg_set_sale_ncf, que asigna el comprobante.

-- Si la tabla está ocupada, mejor fallar que dejar a los demás esperando.
set local lock_timeout = '5s';

create or replace function public.sales_solo_al_vender()
returns trigger
language plpgsql
set search_path to 'public'
as $function$
begin
  if current_user in ('anon', 'authenticated')
     and current_setting('sellalles.vendiendo', true) is distinct from 'on' then
    raise exception 'Una venta solo se crea al cobrar en la app.';
  end if;
  return new;
end;
$function$;

revoke all on function public.sales_solo_al_vender() from public, anon, authenticated;

create or replace trigger trg_proteger_venta_directa
  before insert on public.sales
  for each row execute function public.sales_solo_al_vender();
