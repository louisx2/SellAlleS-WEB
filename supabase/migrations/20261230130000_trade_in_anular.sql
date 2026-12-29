set local lock_timeout = '5s';

-- =============================================================================
-- Artículo como parte de pago (4/4): anular devuelve el artículo o su valor.
--
-- Dinero a devolver = el dinero cobrado + el valor de los artículos que ya no están.
-- Con trade_in_total = 0, annul_sale hace lo mismo que antes.
-- =============================================================================

alter table public.credit_notes add column trade_in_returned numeric not null default 0 check (trade_in_returned >= 0);
comment on column public.credit_notes.trade_in_returned is
  'De total, lo que se devolvió entregando el artículo recibido (no es dinero).';

-- Lo que el diálogo de anular dice antes de confirmar.
create function public.trade_in_vista_anulacion(p_sale_id uuid)
returns table(id uuid, name text, value numeric, vuelve_articulo boolean)
language sql stable security definer set search_path to 'public' as $$
  select t.id, t.name, t.value, t.status = 'received' or public.trade_in_disponible(t.id)
    from public.trade_ins t
   where t.sale_id = p_sale_id
     and (public.is_company_admin() or public.is_super_admin())
     and (t.company_id = public.current_company_id() or public.is_super_admin())
   order by t.position
$$;
revoke all on function public.trade_in_vista_anulacion(uuid) from public, anon;
grant execute on function public.trade_in_vista_anulacion(uuid) to authenticated, service_role;

-- Saca del negocio los artículos que vuelven al cliente. Es interna: la llama annul_sale.
create function public._trade_in_devolver(p_ids uuid[])
returns void language plpgsql security definer set search_path to 'public' as $$
declare v record;
begin
  for v in select * from public.trade_ins where id = any (p_ids) order by id loop
    if v.status = 'for_sale' and v.vehicle_id is not null then
      update public.vehicles
         set status = 'baja', notes = concat_ws(E'\n', notes, 'Baja: devuelto al cliente al anular la venta en que se recibió.')
       where id = v.vehicle_id and status = 'disponible' and branch_id = v.branch_id;
    elsif v.status = 'for_sale' then
      update public.products
         set stock = stock - 1, is_active = (stock - 1 > 0)
       where id = v.product_id and is_active and stock >= 1 and branch_id = v.branch_id;
    end if;
    if v.status = 'for_sale' and not found then
      raise exception 'El artículo recibido «%» se acaba de vender o mover. Vuelve a abrir la anulación.', v.name;
    end if;
    update public.trade_ins set status = 'returned' where id = v.id;
  end loop;
end $$;
revoke all on function public._trade_in_devolver(uuid[]) from public, anon, authenticated;

-- annul_sale, desde su definición viva.
select public._trade_in_parchar('public.annul_sale(uuid, text, text)',
$v$  v_doc_estado    text;
begin$v$,
$n$  v_doc_estado    text;
  v_ti_vuelven    uuid[] := '{}';   -- artículos recibidos que vuelven al cliente
  v_ti_devuelto   numeric := 0;     -- su valor
  v_ti_perdido    numeric := 0;     -- valor de los que ya no están: sale en dinero
  v_dinero        numeric := 0;     -- todo lo que se devuelve en dinero
begin$n$);

-- El método del inicial es el de su parte en dinero.
select public._trade_in_parchar('public.annul_sale(uuid, text, text)',
$v$    select coalesce(sum(amount), 0), min(method::text)
      into$v$,
$n$    select coalesce(sum(amount), 0), min(method::text) filter (where method <> 'trade_in')
      into$n$);
-- Si el inicial fue solo un artículo, el dinero (si hay que darlo) sale por donde se pida.
select public._trade_in_parchar('public.annul_sale(uuid, text, text)',
$v$      else v_down_method
    end;$v$,
$n$      else coalesce(v_down_method, p_refund_method, 'cash')
    end;$n$);

-- Qué vuelve y cuánto dinero sale, antes de gastar un número de nota.
select public._trade_in_parchar('public.annul_sale(uuid, text, text)',
$v$    raise exception 'Método de devolución no válido.';
  end if;
$v$,
$n$    raise exception 'Método de devolución no válido.';
  end if;

  if v_sale.trade_in_total > 0 and v_refund_method <> 'none' then
    perform 1 from trade_ins where sale_id = v_sale.id order by id for update;
    select coalesce(array_agg(x.id) filter (where x.vuelve_articulo), '{}'),
           coalesce(sum(x.value) filter (where x.vuelve_articulo), 0),
           coalesce(sum(x.value) filter (where not x.vuelve_articulo), 0)
      into v_ti_vuelven, v_ti_devuelto, v_ti_perdido
      from trade_in_vista_anulacion(v_sale.id) x;
  end if;
  v_dinero := case when v_refund_method = 'none' then 0
                   when v_is_credit then v_down_paid
                   else v_sale.total end
              - case when v_refund_method = 'none' then 0 else v_sale.trade_in_total end
              + v_ti_perdido;
$n$);
select public._trade_in_parchar('public.annul_sale(uuid, text, text)',
$v$  if v_refund_method = 'cash' and caja_blocks_cash(v_sale.company_id, v_sale.branch_id) then$v$,
$n$  if v_refund_method = 'cash' and (v_sale.trade_in_total = 0 or v_dinero > 0)
     and caja_blocks_cash(v_sale.company_id, v_sale.branch_id) then$n$);

-- El valor de un artículo que ya no está nunca entró a la caja: siempre es una salida.
select public._trade_in_parchar('public.annul_sale(uuid, text, text)',
$v$    update sales set amount_paid = greatest(round(amount_paid - v_voided, 2), 0)$v$,
$n$    if v_refund_method = 'cash' and v_session.id is not null then
      v_cash_out := v_cash_out + v_ti_perdido;
    end if;

    update sales set amount_paid = greatest(round(amount_paid - v_voided, 2), 0)$n$);

select public._trade_in_parchar('public.annul_sale(uuid, text, text)',
$v$     subtotal, itbis_amount, total, refund_method, reason, user_id, user_name)
  values$v$,
$n$     subtotal, itbis_amount, total, refund_method, reason, user_id, user_name, trade_in_returned)
  values$n$);
select public._trade_in_parchar('public.annul_sale(uuid, text, text)',
$v$     v_refund_method, nullif(p_reason, ''), auth.uid(), v_user_name)
  returning$v$,
$n$     v_refund_method, nullif(p_reason, ''), auth.uid(), v_user_name, v_ti_devuelto)
  returning$n$);
select public._trade_in_parchar('public.annul_sale(uuid, text, text)',
$v$  perform public.motos_anular_venta(v_sale.id);
$v$,
$n$  perform public.motos_anular_venta(v_sale.id);

  -- Los artículos recibidos que siguen aquí vuelven a su dueño.
  if v_ti_vuelven <> '{}' then
    perform public._trade_in_devolver(v_ti_vuelven);
  end if;
$n$);
select public._trade_in_parchar('public.annul_sale(uuid, text, text)',
$v$  elsif v_refund_method = 'cash' and is_module_enabled$v$,
$n$  elsif v_refund_method = 'cash' and (v_sale.trade_in_total = 0 or v_dinero > 0) and is_module_enabled$n$);
select public._trade_in_parchar('public.annul_sale(uuid, text, text)',
$v$'out', v_sale.total,$v$,
$n$'out', v_dinero,$n$);
select public._trade_in_parchar('public.annul_sale(uuid, text, text)',
$v$    'payments_voided', v_voided
$v$,
$n$    'payments_voided', v_voided,
    'trade_in_returned', v_ti_devuelto,
    'money_returned',  v_dinero
$n$);

-- Devolver una parte no reparte el artículo: esa venta se anula completa.
select public._trade_in_parchar('public.devolver_articulos(uuid, jsonb, text, text)',
$v$  if v_motivo is null then$v$,
$n$  if v_sale.trade_in_total > 0 then
    raise exception 'Esta venta llevó un artículo como parte de pago: anula la venta completa.';
  end if;
  if v_motivo is null then$n$);

-- El ayudante de estas migraciones ya no hace falta.
drop function public._trade_in_parchar(regprocedure, text, text);
