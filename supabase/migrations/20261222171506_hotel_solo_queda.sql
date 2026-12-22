-- Hotel: el aviso de existencias al cargar un producto a la habitación decía «Solo quedan 1»
-- y «Solo quedan 0». Ahora dice «Solo queda 1 de «Agua».» y «Ya no queda «Agua».».
--
-- hotel_agregar_producto se rehace desde su definición VIVA (huella md5 antes y después): lo
-- único que cambia es el texto del aviso. `create or replace` conserva el dueño y los grants
-- que ya tiene (authenticated y service_role, sin anon).

do $$
begin
  if md5(pg_get_functiondef('public.hotel_agregar_producto(uuid,uuid,numeric)'::regprocedure)) <> '9a2ac430644a77c6d151a25ec081107a' then
    raise exception 'hotel_agregar_producto cambió desde que se escribió esta migración (md5 %). Revísala antes de aplicar.',
      md5(pg_get_functiondef('public.hotel_agregar_producto(uuid,uuid,numeric)'::regprocedure));
  end if;
end;
$$;

CREATE OR REPLACE FUNCTION public.hotel_agregar_producto(p_stay_id uuid, p_product_id uuid, p_quantity numeric)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_stay    public.hotel_stays%rowtype;
  v_product public.products%rowtype;
  v_quedan  numeric;
begin
  v_stay := public._hotel_tomar(p_stay_id, 'hotel', true);
  if p_quantity is null or p_quantity <= 0 or p_quantity = 'NaN' then
    raise exception 'La cantidad debe ser mayor que cero.';
  end if;
  if p_quantity > 9999 then
    raise exception 'La cantidad máxima es 9,999.';
  end if;
  if p_quantity <> round(p_quantity, 2) then
    raise exception 'La DGII acepta 2 decimales en la cantidad.';
  end if;

  -- Un producto a la vez, para que dos cuentas no se lleven el último. No se bloquea la fila
  -- del producto: una venta la bloquea antes que la estadía y se trabarían.
  perform pg_advisory_xact_lock(hashtextextended('hotel_producto:' || p_product_id::text, 0));
  select * into v_product from public.products
   where id = p_product_id and company_id = v_stay.company_id and branch_id = v_stay.branch_id;
  if not found then
    raise exception 'Producto no encontrado.';
  end if;
  if not v_product.is_active or v_product.archived_at is not null then
    raise exception '«%» está archivado.', v_product.name;
  end if;
  if exists (select 1 from public.hotel_rates where product_id = p_product_id) then
    raise exception '«%» es una tarifa: la habitación se cobra con sus noches u horas.', v_product.name;
  end if;
  if v_product.is_vehicle then
    raise exception '«%» es un vehículo: se vende desde el POS.', v_product.name;
  end if;
  if not v_product.sold_loose then
    raise exception '«%» no se vende suelto.', v_product.name;
  end if;

  if v_product.tracks_stock
     and not exists (select 1 from public.recipe_items where ingredient_id = p_product_id) then
    select v_product.stock - coalesce(sum(greatest(c.quantity - coalesce((
             select sum(si.quantity)
               from public.sale_items si
               join public.sales s on s.id = si.sale_id
              where si.hotel_charge_id = c.id and s.cancelled_at is null), 0), 0)), 0)
      into v_quedan
      from public.hotel_charges c
      join public.hotel_stays e on e.id = c.stay_id
     where c.product_id = p_product_id and c.kind = 'product' and c.status = 'active' and e.status = 'in_house';
    if v_quedan < p_quantity then
      if v_quedan <= 0 then
        raise exception 'Ya no queda «%».', v_product.name;
      end if;
      raise exception 'Solo % % de «%».',
        case when v_quedan = 1 then 'queda' else 'quedan' end, trim_scale(v_quedan), v_product.name;
    end if;
  end if;

  insert into public.hotel_charges
    (company_id, branch_id, stay_id, kind, product_id, name, quantity, unit_price, created_by)
  values
    (v_stay.company_id, v_stay.branch_id, p_stay_id, 'product', p_product_id, v_product.name, p_quantity,
     v_product.price, auth.uid());
  perform public._hotel_exigir_total(public._hotel_valor(p_stay_id));
  update public.hotel_stays set charging = null where id = p_stay_id;
end;
$function$;

do $$
begin
  if md5(pg_get_functiondef('public.hotel_agregar_producto(uuid,uuid,numeric)'::regprocedure)) <> '822594b7ea89fbe18fe9714f9fa0ad20' then
    raise exception 'hotel_agregar_producto no quedó como se esperaba (md5 %).',
      md5(pg_get_functiondef('public.hotel_agregar_producto(uuid,uuid,numeric)'::regprocedure));
  end if;
end;
$$;
