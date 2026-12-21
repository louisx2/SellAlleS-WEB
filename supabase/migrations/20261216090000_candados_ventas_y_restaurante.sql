-- Dos candados que faltaban (Louis, 2026-12-16). No cambian nada para una empresa activa.
--
-- 1. Los artículos de una venta ya hecha no se cambian ni se borran desde la API. `sales`
--    quedó así en 20260830150000; a `sale_items` le faltó, y un usuario podía cambiar por
--    fuera de la app lo que dice una factura. La app solo los lee: devolver
--    (devolver_articulos) y vender un vehículo (motos_vincular_venta) los tocan con
--    SECURITY DEFINER. INSERT se queda: create_sale_with_items es SECURITY INVOKER.
--
-- 2. Las tablas del Restaurante (y las opciones de platos y las recetas) llevan el mismo
--    candado de empresa suspendida que las demás (20261116150000). El QR de las mesas ya lo
--    comprobaba en _restaurante_qr_mesa.

-- Si una tabla está ocupada, mejor fallar que dejar a los demás esperando.
set local lock_timeout = '5s';

revoke update, delete, truncate on public.sale_items from anon, authenticated;

do $$
declare
  t text;
begin
  foreach t in array array[
    'restaurant_settings', 'restaurant_zones', 'restaurant_places', 'restaurant_stations',
    'restaurant_station_categories', 'restaurant_staff', 'restaurant_menu_items',
    'restaurant_orders', 'restaurant_order_items', 'restaurant_kitchen_tickets',
    'restaurant_qr_requests', 'product_option_groups', 'product_options', 'recipe_items'
  ] loop
    execute format(
      'create or replace trigger trg_bloquear_empresa_suspendida before insert or update or delete on public.%I '
      'for each row execute function public.bloquear_si_empresa_suspendida()', t);
  end loop;
end;
$$;
