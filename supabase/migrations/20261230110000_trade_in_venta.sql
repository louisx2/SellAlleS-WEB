set local lock_timeout = '5s';

-- =============================================================================
-- Artículo como parte de pago (2/4): la venta, el inicial y la caja.
--
-- `sales.trade_in_total` = lo pagado con artículos; lo calcula el servidor desde
-- p_sale->'trade_ins'. `amount_paid` lo INCLUYE, así deuda, cuotas y ganancia según
-- se cobra no cambian. Dinero real = least(amount_paid, total) - trade_in_total.
-- Con trade_in_total = 0 todo da lo mismo que antes.
-- =============================================================================

alter table public.sales add column trade_in_total numeric not null default 0 check (trade_in_total >= 0);
comment on column public.sales.trade_in_total is
  'Lo pagado con artículos recibidos (trade_ins). amount_paid lo incluye.';

-- 'trade_in' solo en el inicial: nadie abona una deuda con un artículo.
alter table public.credit_payments drop constraint credit_payments_method_check;
alter table public.credit_payments add constraint credit_payments_method_check
  check (method in ('cash', 'card', 'transfer') or (method = 'trade_in' and kind = 'down_payment'));

-- Suma de los artículos de la venta, validando cada valor.
create function public.trade_in_sumar(p_items jsonb)
returns numeric language plpgsql immutable set search_path to 'public' as $$
declare
  v_item  jsonb;
  v_valor numeric;
  v_total numeric := 0;
begin
  if p_items is null or jsonb_typeof(p_items) = 'null' then
    return 0;
  end if;
  if jsonb_typeof(p_items) <> 'array' then
    raise exception 'Los artículos recibidos no son válidos.';
  end if;
  for v_item in select * from jsonb_array_elements(p_items) loop
    v_valor := (v_item->>'value')::numeric;
    if v_valor is null or v_valor <= 0 or v_valor in ('NaN', 'Infinity') then
      raise exception 'El valor del artículo recibido debe ser mayor que cero.';
    end if;
    if v_valor <> round(v_valor, 2) then
      raise exception 'El valor del artículo recibido lleva hasta dos decimales.';
    end if;
    v_total := v_total + v_valor;
  end loop;
  return v_total;
end $$;
revoke all on function public.trade_in_sumar(jsonb) from public, anon;
grant execute on function public.trade_in_sumar(jsonb) to authenticated, service_role;

-- Guarda los artículos de una venta recién hecha. La llama create_sale_with_items
-- como el usuario (por eso authenticated la ejecuta): fuera de esa función no hace nada.
create function public.trade_in_registrar(p_sale_id uuid, p_items jsonb)
returns void language plpgsql security definer set search_path to 'public' as $$
declare
  v_sale  public.sales%rowtype;
  v_item  record;
  v_tipo  public.trade_in_types%rowtype;
  v_quien text := (select name from public.profiles where id = auth.uid());
begin
  if current_setting('sellalles.vendiendo', true) is distinct from 'on' then
    raise exception 'Los artículos se reciben al cobrar la venta.';
  end if;
  select * into v_sale from public.sales where id = p_sale_id;
  if not found or (v_sale.company_id <> public.current_company_id() and not public.is_super_admin()) then
    raise exception 'Venta no encontrada.';
  end if;
  if not public.is_module_enabled(v_sale.company_id, 'trade-in', false) then
    raise exception 'Recibir artículos como parte de pago está desactivado para esta empresa.';
  end if;
  if v_sale.branch_id is null or not public.trade_in_tiene_permiso(v_sale.branch_id, 'create') then
    raise exception 'Tu rol no permite recibir artículos en esta sucursal.';
  end if;
  if v_sale.customer_id is null then
    raise exception 'Elige el cliente que entrega el artículo.';
  end if;
  if public.trade_in_sumar(p_items) <> v_sale.trade_in_total
     or exists (select 1 from public.trade_ins where sale_id = v_sale.id) then
    raise exception 'Los artículos recibidos no corresponden a esta venta.';
  end if;

  for v_item in
    select x.value as j, x.ordinality::int as n from jsonb_array_elements(p_items) with ordinality x
  loop
    if btrim(coalesce(v_item.j->>'name', '')) = '' then
      raise exception 'Escribe la descripción del artículo recibido.';
    end if;
    v_tipo := null;
    if nullif(v_item.j->>'type_id', '') is not null then
      select * into v_tipo from public.trade_in_types
       where id = (v_item.j->>'type_id')::uuid and company_id = v_sale.company_id;
      if not found then
        raise exception 'El tipo del artículo recibido no es válido.';
      end if;
    end if;
    insert into public.trade_ins
      (company_id, branch_id, sale_id, customer_id, type_id, type_name, name, identifier, condition,
       data, value, notes, position, created_by, created_by_name)
    values
      (v_sale.company_id, v_sale.branch_id, v_sale.id, v_sale.customer_id, v_tipo.id, coalesce(v_tipo.name, 'General'),
       btrim(v_item.j->>'name'), nullif(btrim(v_item.j->>'identifier'), ''), nullif(btrim(v_item.j->>'condition'), ''),
       case when jsonb_typeof(v_item.j->'data') = 'object' then v_item.j->'data' else '{}'::jsonb end,
       (v_item.j->>'value')::numeric, nullif(btrim(v_item.j->>'notes'), ''), v_item.n, auth.uid(), v_quien);
  end loop;
end $$;
revoke all on function public.trade_in_registrar(uuid, jsonb) from public, anon;
grant execute on function public.trade_in_registrar(uuid, jsonb) to authenticated, service_role;

-- Los montos, y que nadie lo escriba por fuera de la venta. El nombre va antes que los
-- demás triggers BEFORE (corren por orden alfabético): su mensaje es el claro.
create function public.trade_in_proteger_venta()
returns trigger language plpgsql set search_path to 'public' as $$
begin
  if tg_op = 'UPDATE' then
    raise exception 'Lo pagado con artículos no se cambia después de la venta.';
  end if;
  if current_setting('sellalles.vendiendo', true) is distinct from 'on' then
    raise exception 'Los artículos se reciben al cobrar la venta.';
  end if;
  if new.trade_in_total > round(new.total, 2) then
    raise exception 'El valor de los artículos recibidos no puede pasar del total de la venta.';
  end if;
  if round(new.amount_paid, 2) < new.trade_in_total then
    raise exception 'Lo pagado no puede ser menor que el valor de los artículos recibidos.';
  end if;
  if new.payment_method::text in ('credit', 'financing') and round(new.amount_paid, 2) >= round(new.total, 2) then
    raise exception 'El inicial cubre el total: cobra de contado.';
  end if;
  return new;
end $$;
revoke all on function public.trade_in_proteger_venta() from public, anon, authenticated;

create trigger trg_before_sale_000_trade_in before insert on public.sales
  for each row when (new.trade_in_total <> 0) execute function public.trade_in_proteger_venta();
create trigger trg_trade_in_proteger_cambio before update of trade_in_total on public.sales
  for each row when (new.trade_in_total is distinct from old.trade_in_total)
  execute function public.trade_in_proteger_venta();

-- create_sale_with_items: el total de los artículos y su registro.
select public._trade_in_parchar('public.create_sale_with_items(jsonb, jsonb)',
$v$    hotel_stay_id
  ) values ($v$,
$n$    hotel_stay_id, trade_in_total
  ) values ($n$);
select public._trade_in_parchar('public.create_sale_with_items(jsonb, jsonb)',
$v$    nullif(p_sale->>'hotel_stay_id', '')::uuid
  ) returning$v$,
$n$    nullif(p_sale->>'hotel_stay_id', '')::uuid,
    public.trade_in_sumar(p_sale->'trade_ins')
  ) returning$n$);
select public._trade_in_parchar('public.create_sale_with_items(jsonb, jsonb)',
$v$  perform public.hotel_vincular_venta(v_sale.id);
$v$,
$n$  perform public.hotel_vincular_venta(v_sale.id);
  -- Artículos recibidos como parte de pago.
  if v_sale.trade_in_total > 0 then
    perform public.trade_in_registrar(v_sale.id, p_sale->'trade_ins');
  end if;
$n$);

-- after_sale_credit_effects: el inicial en dos filas, la del dinero y la del artículo.
select public._trade_in_parchar('public.after_sale_credit_effects()',
$v$  if coalesce(new.amount_paid, 0) > 0 then$v$,
$n$  if coalesce(new.amount_paid, 0) - new.trade_in_total > 0 then$n$);
select public._trade_in_parchar('public.after_sale_credit_effects()',
$v$new.branch_id, new.amount_paid,$v$,
$n$new.branch_id, new.amount_paid - new.trade_in_total,$n$);
select public._trade_in_parchar('public.after_sale_credit_effects()',
$v$       'Abono inicial', auth.uid(), v_user_name, new.created_at, 'down_payment');
  end if;
$v$,
$n$       'Abono inicial', auth.uid(), v_user_name, new.created_at, 'down_payment');
  end if;

  -- La parte del inicial pagada con artículos recibidos: no es dinero.
  if new.trade_in_total > 0 then
    select name into v_user_name from profiles where id = auth.uid();
    insert into credit_payments
      (company_id, sale_id, customer_id, branch_id, amount, method, notes, user_id, user_name, date, kind)
    values
      (new.company_id, new.id, new.customer_id, new.branch_id, new.trade_in_total, 'trade_in',
       'Abono inicial: artículo recibido', auth.uid(), v_user_name, new.created_at, 'down_payment');
  end if;
$n$);

-- La caja solo hace falta si entra efectivo de verdad.
select public._trade_in_parchar('public.fn_require_open_caja_for_cash_sale()',
$v$  -- Sin sucursal no hay caja que comprobar$v$,
$n$  -- Todo lo pagado fue con artículos recibidos: no entra efectivo.
  if new.trade_in_total > 0
     and round(case when new.payment_status in ('credit','in_financing') then new.amount_paid else new.total end
               - new.trade_in_total, 2) <= 0 then
    return new;
  end if;

  -- Sin sucursal no hay caja que comprobar$n$);

-- El cierre espera solo el dinero.
select public._trade_in_parchar('public.close_caja_session(uuid, numeric, text)',
$v$(select sum(total) from sales$v$,
$n$(select sum(total - trade_in_total) from sales$n$);
