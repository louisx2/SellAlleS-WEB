-- Seguimiento público: la orden se identifica con un código como el de los
-- tickets (#4B9AEECA, las 8 primeras letras del id) y no con su número
-- correlativo, que le decía al cliente cuántas órdenes lleva el negocio.
--
-- `numero` pasa a ser ese código (texto) y se agrega `codigo` con lo mismo. El
-- front de antes hace String(numero).padStart(4, '0'): con 8 caracteres sale
-- igual, así que sigue funcionando hasta que se despliegue el nuevo.
--
-- Sobre la definición viva (md5 9781088068da7216a3475eea6d639a44): solo cambia
-- la línea de 'numero' y se agrega 'codigo'.

set local lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.taller_seguimiento_publico(p_code text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_srv public.services%rowtype;
  v_res jsonb;
begin
  if p_code is null or length(p_code) <> 10 then
    return null;
  end if;

  select * into v_srv from public.services where tracking_code = p_code;
  if not found then
    return null;
  end if;

  select jsonb_build_object(
    'negocio', jsonb_build_object(
      'nombre', coalesce(nullif(btrim(b.display_name), ''), c.name),
      'telefono', coalesce(nullif(btrim(b.phone), ''), c.phone),
      'direccion', coalesce(nullif(btrim(b.address), ''), c.address),
      'logo', coalesce(b.ticket_logo_url, b.logo_url, c.ticket_logo_url, c.logo_url)
    ),
    'caso', jsonb_build_object(
      'numero', upper(left(v_srv.id::text, 8)),
      'codigo', upper(left(v_srv.id::text, 8)),
      'estado', v_srv.status,
      'equipo', nullif(btrim(concat_ws(' ', v_srv.equipment_brand, v_srv.equipment_model)), ''),
      'tipo_equipo', (select name from public.service_equipment_types where id = v_srv.equipment_type_id),
      'cliente', split_part(coalesce(cu.name, v_srv.brought_by_name, ''), ' ', 1),
      'ingreso', v_srv.created_at,
      'prometido', v_srv.promised_at,
      'listo', v_srv.ready_at,
      'entregado', v_srv.delivered_at,
      'total', v_srv.total,
      'cobrado', v_srv.payment_status = 'paid',
      'garantia_hasta', v_srv.warranty_until,
      'se_queda', v_srv.stays_in_shop,
      'reparacion', v_srv.is_repair,
      'a_domicilio', v_srv.at_customer,
      'ficha', nullif(btrim(concat_ws(' ', v_srv.equipment_brand, v_srv.equipment_model)), ''),
      'atiende', (select nullif(split_part(btrim(st.name), ' ', 1), '')
                    from public.service_staff st where st.id = v_srv.staff_id)
    ),
    -- Las notas de los cambios de estado solo salen si se marcaron para el cliente.
    'avance', coalesce((
      select jsonb_agg(jsonb_build_object(
               'estado', e.to_status,
               'nota', case when e.visible_to_customer then e.note end,
               'fecha', e.created_at) order by e.created_at)
        from public.service_events e
       where e.service_id = v_srv.id and e.kind in ('created', 'status')
    ), '[]'::jsonb),
    'notas', coalesce((
      select jsonb_agg(jsonb_build_object('nota', e.note, 'fecha', e.created_at) order by e.created_at)
        from public.service_events e
       where e.service_id = v_srv.id and e.kind = 'note' and e.visible_to_customer
    ), '[]'::jsonb)
  ) into v_res
  from public.branches b
  join public.companies c on c.id = b.company_id
  left join public.customers cu on cu.id = v_srv.customer_id
  where b.id = v_srv.branch_id;

  return v_res;
end;
$function$;
