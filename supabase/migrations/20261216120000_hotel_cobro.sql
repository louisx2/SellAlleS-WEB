-- =============================================================================
-- Hotel (entrega 1): cobrar la estadía por el POS y dar salida.
-- Diseño: docs/superpowers/specs/2026-12-15-hotel-design.md (§5.3 y §5.5)
-- Plan:   docs/superpowers/plans/2026-12-15-hotel-entrega-1.md (Task 4)
--
-- La estadía se cobra con create_sale_with_items, como cualquier venta (comprobante, e-CF,
-- ITBIS, caja, comisiones y reportes salen de ahí), con el patrón del Taller y el Restaurante:
--   1. `hotel_preparar_cobro` apunta en la estadía (`charging`) las líneas que se van a cobrar
--      y las devuelve para el carrito del POS.
--   2. La venta lleva `hotel_stay_id`, y cada línea de la cuenta su `hotel_charge_id`.
--   3. create_sale_with_items llama a `hotel_vincular_venta`, que comprueba que esas líneas
--      sean exactamente las apuntadas. Si la cuenta cambió, la venta no entra.
--
-- Lo cobrado no se guarda en ningún lado: es la suma de las líneas de las ventas vivas. Por eso
-- anular una venta vuelve a poner sus cargos por cobrar sin que nadie haga nada, y por eso
-- nadie puede escribir esas líneas a mano (sección 4).
--
-- create_sale_with_items crea TODAS las ventas de TODAS las empresas. Se reemplaza con su
-- definición VIVA (comprobada por huella md5 antes y después) y solo se le suma: la columna
-- hotel_stay_id, hotel_charge_id en las líneas, la marca de que se está grabando una venta y
-- la llamada a hotel_vincular_venta. Una venta sin estadía sale igual que antes (caso C12).
-- `create or replace` conserva el dueño y los grants que ya tiene. Su texto se ejecuta sin
-- retornos de carro, para que quede igual aunque el archivo venga con finales de línea CRLF.
--
-- decrement_product_stock_for_sale_item (el trigger que baja las existencias de cada línea de
-- TODAS las ventas) se rehace igual, desde su definición viva y con huella antes y después
-- (sección 6). Solo se le suma que una línea de Hotel baje aunque quede en negativo, como un
-- ingrediente: el huésped ya se llevó el producto, y un conteo mal hecho no puede trancar el
-- cobro ni la salida. Una línea sin `hotel_charge_id` sigue igual que antes (caso C24).
--
-- Candados. Una venta toma lo suyo (comprobante, cliente, productos) y al final la estadía; una
-- devolución, la venta, los productos y al final la estadía; las RPC de Hotel, la estadía y
-- luego las habitaciones, sin bloquear productos. Nadie espera por otro en sentido contrario.
-- =============================================================================

set local lock_timeout = '5s';

-- -----------------------------------------------------------------------------
-- 0. Huellas de create_sale_with_items y de decrement_product_stock_for_sale_item: si
--    alguien las cambió desde que se escribió esta migración, falla sin tocar nada.
-- -----------------------------------------------------------------------------
do $$
begin
  if md5(pg_get_functiondef('public.create_sale_with_items(jsonb,jsonb)'::regprocedure)) <> '59f836fc7cf839ff25ac518c5029e86d' then
    raise exception 'create_sale_with_items cambió desde que se escribió esta migración (md5 %). Revísala antes de aplicar.',
      md5(pg_get_functiondef('public.create_sale_with_items(jsonb,jsonb)'::regprocedure));
  end if;
  if md5(pg_get_functiondef('public.decrement_product_stock_for_sale_item()'::regprocedure)) <> '53ae6e563f39cddfbe4ba6502a1cd169' then
    raise exception 'decrement_product_stock_for_sale_item cambió desde que se escribió esta migración (md5 %). Revísala antes de aplicar.',
      md5(pg_get_functiondef('public.decrement_product_stock_for_sale_item()'::regprocedure));
  end if;
end;
$$;

-- -----------------------------------------------------------------------------
-- 1. Qué falta por cobrar (internas)
-- -----------------------------------------------------------------------------

-- «15 de dic.», en la hora de RD.
create or replace function public._hotel_fecha(p_dia date)
returns text
language sql
immutable
set search_path = public
as $$
  select extract(day from p_dia)::int || ' de '
         || (array['ene.', 'feb.', 'mar.', 'abr.', 'may.', 'jun.',
                   'jul.', 'ago.', 'sept.', 'oct.', 'nov.', 'dic.'])[extract(month from p_dia)::int]
$$;

-- Los cargos de la estadía con su cuenta sacada. Lo usan todas las de abajo.
--   name    como sale en la factura: «Habitación 102 · Noche (15 al 17 de dic.)».
--   value   lo que vale: 0 si se quitó o se perdonó, y sin la parte devuelta.
--   sold    de un producto, cuánta cantidad se ha vendido.
--   billed  lo cobrado. De un producto, la cantidad vendida a su precio de la cuenta: se da por
--           cobrado por cantidad, aunque el POS le cambiara el precio o después se devolviera.
--   due     lo que falta, en dinero. En la habitación y el tiempo extra cuenta el crédito: lo
--           cobrado por encima de lo que vale un cargo (pagó 4 horas y se cambió a noche, o se
--           quitó una noche ya pagada) paga lo que falte de los demás, del más viejo al más
--           nuevo. Un producto ni da crédito ni lo usa.
create or replace function public._hotel_cargos(p_stay_id uuid)
returns table (orden bigint, charge_id uuid, kind text, product_id uuid, name text, quantity numeric, unit_price numeric,
               status text, value numeric, sold numeric, billed numeric, due numeric)
language sql
stable
security definer
set search_path = public
as $$
  with base as (
    select c.id, c.kind, c.product_id, c.quantity, c.unit_price, c.status,
           row_number() over (order by c.created_at, c.from_at, c.id) as orden,
           case when c.kind = 'product' then c.name
                else 'Habitación ' || r.name || ' · '
                     || case when c.kind = 'extra' then lower(c.name)
                             when t.kind = 'hours' then
                               c.name || ' (' || public._hotel_fecha(f.desde::date) || ', ' || to_char(f.desde, 'FMHH12:MI')
                               || case when extract(hour from f.desde) < 12 then ' a. m.)' else ' p. m.)' end
                             -- Las noches van hacia atrás desde la salida: quien llegó a las 2 de
                             -- la mañana del 16 paga la noche del 15.
                             when date_trunc('month', f.hasta - n.noches) = date_trunc('month', f.hasta) then
                               c.name || ' (' || extract(day from f.hasta - n.noches) || ' al ' || public._hotel_fecha(f.hasta::date) || ')'
                             else c.name || ' (' || public._hotel_fecha((f.hasta - n.noches)::date) || ' al ' || public._hotel_fecha(f.hasta::date) || ')'
                        end
           end as name,
           case when c.status = 'active' then round(c.quantity * c.unit_price, 2) - c.returned_value else 0 end as value,
           case when c.kind = 'product' then v.vendido else 0 end as sold,
           case when c.kind = 'product' then round(least(v.vendido, c.quantity) * c.unit_price, 2)
                else public._hotel_cobrado(c.id) end as billed
      from public.hotel_charges c
      join public.hotel_stays s on s.id = c.stay_id
      join public.hotel_rooms r on r.id = s.room_id
      left join public.hotel_rates t on t.id = c.rate_id
      cross join lateral (select c.from_at at time zone 'America/Santo_Domingo' as desde,
                                 c.to_at at time zone 'America/Santo_Domingo' as hasta) f
      cross join lateral (select make_interval(days => c.quantity::int) as noches) n
      cross join lateral (select coalesce(sum(si.quantity), 0) as vendido
                            from public.sale_items si
                            join public.sales x on x.id = si.sale_id
                           where c.kind = 'product' and si.hotel_charge_id = c.id and x.cancelled_at is null) v
     where c.stay_id = p_stay_id
  ), falta as (
    select b.*, greatest(b.value - b.billed, 0) as falta,
           sum(greatest(b.value - b.billed, 0)) filter (where b.kind <> 'product') over (order by b.orden) as acumulado,
           sum(greatest(b.billed - b.value, 0)) filter (where b.kind <> 'product') over () as credito
      from base b
  )
  select f.orden, f.id, f.kind, f.product_id, f.name, f.quantity, f.unit_price, f.status, f.value, f.sold, f.billed,
         case when f.kind = 'product' then f.falta
              else least(f.falta, greatest(f.acumulado - f.credito, 0)) end
    from falta f
$$;

-- Lo que falta por cobrar, en líneas de factura y en orden de creación. Un producto, la
-- cantidad que falta. La habitación y el tiempo extra, lo que falta en dinero: si son noches (u
-- horas) completas a su precio, esa cantidad; si no, una línea por el monto, que dice «resto».
create or replace function public._hotel_lineas(p_stay_id uuid)
returns table (charge_id uuid, kind text, product_id uuid, name text, quantity numeric, unit_price numeric)
language sql
stable
security definer
set search_path = public
as $$
  select c.charge_id, c.kind, c.product_id,
         case when e.entera then c.name else c.name || ', resto' end,
         case when c.kind = 'product' then c.quantity - c.sold
              when e.entera then round(c.due / c.unit_price, 2) else 1 end,
         case when e.entera then c.unit_price else c.due end
    from public._hotel_cargos(p_stay_id) c
    cross join lateral (select c.kind = 'product' or c.due % nullif(c.unit_price, 0) = 0 as entera) e
   where case when c.kind = 'product' then c.status = 'active' and c.quantity > c.sold else c.due > 0 end
   order by c.orden
$$;

-- Las mismas líneas como las lee la app: todas, o solo las de esos cargos. Si todas valen
-- RD$0, ninguna: una factura en cero no existe. Con algo más que cobrar, van en la factura.
create or replace function public._hotel_pendiente(p_stay_id uuid, p_charge_ids uuid[])
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select case when sum(round(l.quantity * l.unit_price, 2)) > 0 then jsonb_agg(jsonb_build_object(
           'chargeId', l.charge_id, 'kind', l.kind, 'productId', l.product_id, 'name', l.name,
           'quantity', l.quantity, 'unitPrice', l.unit_price, 'itbis', p.itbis) order by l.n)
         else '[]'::jsonb end
    from public._hotel_lineas(p_stay_id) with ordinality l(charge_id, kind, product_id, name, quantity, unit_price, n)
    join public.products p on p.id = l.product_id
   where p_charge_ids is null or l.charge_id = any (p_charge_ids)
$$;

-- Cuánto suma lo que falta; null si no falta nada, o si lo que falta vale RD$0.
create or replace function public._hotel_por_cobrar(p_stay_id uuid)
returns numeric
language sql
stable
security definer
set search_path = public
as $$
  select nullif(sum(round(l.quantity * l.unit_price, 2)), 0) from public._hotel_lineas(p_stay_id) l
$$;

-- Lo «pagado de más»: el crédito que queda después de descontar lo que faltaba.
create or replace function public._hotel_de_mas(p_stay_id uuid)
returns numeric
language sql
stable
security definer
set search_path = public
as $$
  select greatest(coalesce(sum(c.billed - c.value), 0), 0)
    from public._hotel_cargos(p_stay_id) c
   where c.kind <> 'product'
$$;

-- Cuánto se aguanta el reloj mientras se paga y se sale: la gracia de la sucursal, y 5
-- minutos como mínimo.
create or replace function public._hotel_aguante(p_branch_id uuid)
returns interval
language sql
stable
security definer
set search_path = public
as $$
  select make_interval(mins => greatest((public._hotel_ajustes(p_branch_id)).grace_minutes, 5))
$$;

-- El huésped se va: la hora real, la habitación libre y el cobro a medias fuera. Si se pasó de
-- la gracia y nadie contó ese tiempo (interruptor apagado, o tarifa sin precio extra), queda
-- anotado. `p_at` es la hora hasta la que contó el reloj: quien ya pagó tiene sus minutos. Quien
-- llama ya tiene la estadía bloqueada y al día.
create or replace function public._hotel_cerrar(p_stay_id uuid, p_at timestamptz)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_stay public.hotel_stays%rowtype;
begin
  select * into v_stay from public.hotel_stays where id = p_stay_id;
  if floor(extract(epoch from p_at - v_stay.expected_out_at) / 60) > (public._hotel_ajustes(v_stay.branch_id)).grace_minutes
     and public._hotel_horas_contadas(p_stay_id, v_stay.expected_out_at) = 0 then
    perform public._hotel_registrar(p_stay_id, 'late_no_charge', public._hotel_valor(p_stay_id), null, jsonb_build_object(
      'minutes', floor(extract(epoch from now() - v_stay.expected_out_at) / 60)));
  end if;
  update public.hotel_stays
     set status = 'checked_out', checked_out_at = now(), charging = null, hold_at = null, hold_until = null
   where id = p_stay_id;
  perform public._hotel_liberar_habitacion(v_stay.room_id);
end;
$$;

revoke all on function public._hotel_fecha(date) from public, anon, authenticated, service_role;
revoke all on function public._hotel_cargos(uuid) from public, anon, authenticated, service_role;
revoke all on function public._hotel_lineas(uuid) from public, anon, authenticated, service_role;
revoke all on function public._hotel_pendiente(uuid, uuid[]) from public, anon, authenticated, service_role;
revoke all on function public._hotel_por_cobrar(uuid) from public, anon, authenticated, service_role;
revoke all on function public._hotel_de_mas(uuid) from public, anon, authenticated, service_role;
revoke all on function public._hotel_aguante(uuid) from public, anon, authenticated, service_role;
revoke all on function public._hotel_cerrar(uuid, timestamptz) from public, anon, authenticated, service_role;

-- -----------------------------------------------------------------------------
-- 2. RPC: ver la cuenta, cobrar y salir
-- -----------------------------------------------------------------------------

-- La cuenta, al día. Los montos van en el precio de la tarifa, antes de impuestos. `charges`
-- trae también lo quitado y lo perdonado (`status`). Con la empresa suspendida no se corre el
-- reloj: escribe, y daría error solo por mirar.
create or replace function public.hotel_cuenta(p_stay_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_stay public.hotel_stays%rowtype;
begin
  select * into v_stay from public.hotel_stays where id = p_stay_id;
  if not found or not public.hotel_ve_estadias(v_stay.branch_id, v_stay.company_id) then
    raise exception 'Estadía no encontrada.';
  end if;
  if not public.empresa_suspendida(v_stay.company_id) then
    perform public._hotel_correr(p_stay_id);
    select * into v_stay from public.hotel_stays where id = p_stay_id;
  end if;

  return jsonb_build_object(
    'charges', (
      select coalesce(jsonb_agg(jsonb_build_object(
               'id', c.charge_id, 'kind', c.kind, 'name', c.name, 'quantity', c.quantity, 'unitPrice', c.unit_price,
               'value', c.value, 'billed', c.billed, 'status', c.status) order by c.orden), '[]'::jsonb)
        from public._hotel_cargos(p_stay_id) c),
    'pending', public._hotel_pendiente(p_stay_id, null),
    'pendingTotal', coalesce(public._hotel_por_cobrar(p_stay_id), 0),
    'overpaid', public._hotel_de_mas(p_stay_id),
    'overdueMinutes', case when v_stay.status = 'in_house'
                           then greatest(floor(extract(epoch from now() - v_stay.expected_out_at) / 60), 0) else 0 end);
end;
$$;

-- Para el mapa: las estadías en casa, y las que ya salieron y les anularon una venta. Una
-- cerrada sin pagar sale solo si falta más de lo que se dio por perdido. Solo lee: no corre el
-- reloj, así que el tiempo extra sin contar no está en `pending`; `extra_running` dice si al
-- contarlo habría más que cobrar: si lo que subiría la cuenta pasa de lo «pagado de más». Una
-- noche nueva quita las horas ya contadas de esa salida (`_hotel_sumar_noches`): se restan.
create or replace function public.hotel_saldos(p_branch_id uuid)
returns table (stay_id uuid, room_name text, number int, guest_name text, status text, pending numeric, overpaid numeric,
               extra_running boolean)
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_company uuid;
begin
  select b.company_id into v_company from public.branches b where b.id = p_branch_id;
  if v_company is null or not public.hotel_ve_estadias(p_branch_id, v_company) then
    raise exception 'Sucursal no encontrada.';
  end if;

  return query
  with estadias as (
    select s.* from public.hotel_stays s
     where s.branch_id = p_branch_id and s.status = 'in_house'
    union all
    select s.* from public.hotel_stays s
     where s.branch_id = p_branch_id and s.status = 'checked_out'
       and exists (select 1 from public.sales v where v.hotel_stay_id = s.id and v.cancelled_at is not null)
  )
  select e.id, r.name, e.number, e.guest_name, e.status, coalesce(p.monto, 0), p.de_mas, x.sube > p.de_mas
    from estadias e
    join public.hotel_rooms r on r.id = e.room_id
    cross join lateral (select public._hotel_por_cobrar(e.id) as monto, public._hotel_de_mas(e.id) as de_mas) p
    cross join lateral public._hotel_por_contar(e.id) f
    cross join lateral (
      select f.nights * e.unit_price + f.hours * coalesce(e.extra_hour_price, 0)
             - coalesce(sum(round(c.quantity * c.unit_price, 2) - c.returned_value), 0) as sube
        from public.hotel_charges c
       where f.nights > 0 and c.stay_id = e.id and c.kind = 'extra' and c.status = 'active'
         and c.for_out_at = e.expected_out_at) x
   where e.status = 'in_house' or p.monto > coalesce(e.unpaid_amount, 0)
   order by e.number;
end;
$$;

-- Apunta lo que se va a cobrar (null = todo lo que falta) y lo devuelve para el carrito. Desde
-- aquí el reloj se aguanta para que la cuenta no cambie mientras se paga. Un aguante que sigue
-- vivo se queda como está: abrir el cobro muchas veces no para el reloj. Una estadía cerrada sin
-- pagar también se cobra: el huésped volvió a pagar, y lo que se dio por perdido baja al grabar
-- la venta (hotel_vincular_venta).
create or replace function public.hotel_preparar_cobro(p_stay_id uuid, p_charge_ids uuid[])
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_stay   public.hotel_stays%rowtype;
  v_at     timestamptz;
  v_lineas jsonb;
begin
  v_stay := public._hotel_tomar(p_stay_id, 'hotel', false);
  v_at := public._hotel_correr(p_stay_id);

  v_lineas := public._hotel_pendiente(p_stay_id, p_charge_ids);
  if v_lineas = '[]'::jsonb then
    raise exception 'No hay nada por cobrar en esta habitación.';
  end if;
  update public.hotel_stays
     set charging = v_lineas,
         hold_at = v_at,
         hold_until = case when now() <= hold_until then hold_until else now() + public._hotel_aguante(branch_id) end
   where id = p_stay_id;
  return v_lineas;
end;
$$;

-- Sin nada por cobrar, el huésped sale. Lo «pagado de más» no lo frena.
create or replace function public.hotel_dar_salida(p_stay_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_stay public.hotel_stays%rowtype;
begin
  v_stay := public._hotel_tomar(p_stay_id, 'hotel', true);
  if public._hotel_por_cobrar(p_stay_id) is not null then
    raise exception 'Falta por cobrar en la habitación %.', (select name from public.hotel_rooms where id = v_stay.room_id);
  end if;
  perform public._hotel_cerrar(p_stay_id, public._hotel_correr(p_stay_id));
end;
$$;

-- Se fue sin pagar: con el permiso de anular y perdonar, y el motivo. Lo que faltó queda en la
-- estadía, y en la bitácora como una rebaja de la cuenta: lo que valía antes, y después lo que
-- sí se cobró. También cierra a quien ya salió y le anularon una venta: ahí no se tocan ni la
-- habitación ni la salida, y lo que ya se había dado por perdido no se anota dos veces.
create or replace function public.hotel_cerrar_sin_pagar(p_stay_id uuid, p_reason text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_stay   public.hotel_stays%rowtype;
  v_reason text := nullif(btrim(p_reason), '');
  v_valor  numeric;
  v_falta  numeric;
begin
  v_stay := public._hotel_tomar(p_stay_id, 'hotel-void', false);
  if v_reason is null then
    raise exception 'Escribe el motivo.';
  end if;
  v_valor := public._hotel_valor(p_stay_id);
  v_falta := public._hotel_por_cobrar(p_stay_id);
  if v_stay.status = 'in_house' then
    if v_falta is null then
      raise exception 'No hay nada por cobrar: usa «Dar salida».';
    end if;
    perform public._hotel_cerrar(p_stay_id, public._hotel_correr(p_stay_id));
  elsif v_falta is null or v_falta <= v_stay.unpaid_amount then
    raise exception 'Este huésped ya salió y no queda nada más por cobrar.';
  end if;

  update public.hotel_stays set unpaid_amount = v_falta, closed_reason = v_reason, charging = null where id = p_stay_id;
  insert into public.hotel_log
    (company_id, branch_id, stay_id, action, is_reduction, amount_before, amount_after, reason, user_id)
  values
    (v_stay.company_id, v_stay.branch_id, p_stay_id, 'closed_unpaid', true, v_valor - coalesce(v_stay.unpaid_amount, 0),
     v_valor - v_falta, v_reason, auth.uid());
end;
$$;

-- -----------------------------------------------------------------------------
-- 3. La venta y la devolución
-- -----------------------------------------------------------------------------

-- La llama create_sale_with_items como el usuario (por eso authenticated la puede ejecutar).
-- En una venta sin estadía solo comprueba que no traiga nada de Hotel. Con estadía, exige que
-- sus líneas sean las apuntadas y que el total las cubra, y suelta el cobro; eso, solo mientras
-- se graba la venta: llamada directo por la API no cambia nada.
create or replace function public.hotel_vincular_venta(p_sale_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_sale  public.sales%rowtype;
  v_stay  public.hotel_stays%rowtype;
  v_at    timestamptz;
  v_falta numeric;
begin
  select * into v_sale from public.sales where id = p_sale_id;
  if not found then
    return;
  end if;

  if exists (
    select 1
      from public.sale_items i
      join public.hotel_rates t on t.product_id = i.product_id
     where i.sale_id = p_sale_id and i.hotel_charge_id is null
  ) then
    raise exception 'La habitación se cobra desde su estadía, en Hotel. Si Hotel está apagado, archiva este artículo.';
  end if;
  if v_sale.hotel_stay_id is null then
    if exists (select 1 from public.sale_items where sale_id = p_sale_id and hotel_charge_id is not null) then
      raise exception 'Una línea de Hotel necesita su estadía.';
    end if;
    return;
  end if;

  if current_setting('sellalles.vendiendo', true) is distinct from 'on' then
    raise exception 'Solo se usa al grabar una venta.';
  end if;

  select * into v_stay from public.hotel_stays where id = v_sale.hotel_stay_id and company_id = v_sale.company_id;
  if not found then
    raise exception 'Estadía no encontrada.';
  end if;
  if v_stay.branch_id is distinct from v_sale.branch_id then
    raise exception 'Esta estadía es de otra sucursal: cóbrala desde esa sucursal.';
  end if;

  -- El candado y el reloj. Con el aguante vivo no suma nada; con un carrito olvidado suma lo que
  -- pasó, borra `charging` y la venta no entra.
  v_at := public._hotel_correr(v_stay.id);
  select * into v_stay from public.hotel_stays where id = v_stay.id;
  if v_stay.status = 'void' then
    raise exception 'Esta estadía está anulada.';
  end if;
  -- Cerrarla sin pagar borra `charging`: un carrito abierto antes de cerrarla no entra. Para
  -- cobrarla después, hotel_preparar_cobro lo vuelve a apuntar.
  if v_stay.unpaid_amount is not null and v_stay.charging is null then
    raise exception 'Esta estadía se cerró sin pagar. Vuelve a abrir el cobro desde Hotel.';
  end if;

  -- Las mismas líneas, ni una más ni una menos. En la habitación y el tiempo extra, también al
  -- mismo precio; el de un producto se puede cambiar en el POS.
  if v_stay.charging is null or exists (
    with apuntado as (
      select a."chargeId", a."productId", a.quantity, case when a.kind <> 'product' then a."unitPrice" end
        from jsonb_to_recordset(v_stay.charging) as a("chargeId" uuid, "productId" uuid, kind text, quantity numeric, "unitPrice" numeric)
    ), vendido as (
      select i.hotel_charge_id, i.product_id, i.quantity, case when c.kind <> 'product' then coalesce(i.custom_price, i.price) end
        from public.sale_items i
        join public.hotel_charges c on c.id = i.hotel_charge_id
       where i.sale_id = p_sale_id
    )
    (table apuntado except all table vendido) union all (table vendido except all table apuntado)
  ) then
    raise exception 'La cuenta de la habitación cambió. Vuelve a abrir el cobro desde Hotel.';
  end if;

  -- El total tampoco puede ser menor que sus líneas, con las que se sumen en el POS. El carrito
  -- manda en cada línea el precio ya rebajado (descuento del cliente, mayoreo), así que su total
  -- es esa suma, o más si el ITBIS va aparte. El centavo es por el redondeo. Una línea en negativo
  -- no rebaja nada, y un total que no es un número no vale.
  if v_sale.total = 'NaN' or v_sale.total + 0.01 < (
    select round(sum(greatest(quantity * coalesce(custom_price, price), 0)), 2) from public.sale_items where sale_id = p_sale_id
  ) then
    raise exception 'El total de la venta es menor que la suma de sus líneas. Vuelve a abrir el cobro desde Hotel.';
  end if;

  -- Quien paga tiene otra vez sus minutos, hasta el doble contando desde la hora aguantada: si
  -- no, varias ventas pequeñas seguidas pararían el reloj sin límite. Quien abrió el cobro y paga
  -- en el último minuto los recibe completos.
  -- Y si estaba cerrada sin pagar, lo perdido no puede ser más que lo que todavía falta: pagado
  -- todo, deja de estarlo. Si no, anular después una de estas ventas no la volvería a mostrar.
  v_falta := public._hotel_por_cobrar(v_stay.id);
  update public.hotel_stays
     set charging = null, hold_at = v_at,
         hold_until = least(now() + public._hotel_aguante(branch_id), v_at + 2 * public._hotel_aguante(branch_id)),
         unpaid_amount = case when v_falta < unpaid_amount then v_falta
                              when v_falta is not null then unpaid_amount end
   where id = v_stay.id;
end;
$$;

-- «Devolver artículos» sobre una línea de habitación o de tiempo extra. Al bajar lo cobrado,
-- esa parte volvería a estar por cobrar: se le resta a lo que vale la cuenta. Menos la parte que
-- ya estaba «pagada de más»: esa no valía nada, y devolverla solo deja la cuenta a mano.
-- Lo que hay que restar es lo que falta por cobrar después de devolver, hasta lo devuelto: lo
-- que ya faltaba antes, o lo pagado de más, sale solo de esa resta. Va primero a la noche de la
-- línea; si el dinero estaba pagando otra cosa (las «4 horas» que ya son una noche), a esa.
-- Como lo que falta queda igual que antes de devolver, `unpaid_amount` tampoco cambia.
create or replace function public.hotel_devolucion()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_stay   uuid;
  v_precio numeric := coalesce(new.custom_price, new.price);
  v_resta  numeric;
  v_cargo  record;
begin
  select stay_id into v_stay from public.hotel_charges where id = new.hotel_charge_id and kind <> 'product';
  if not found then
    return null;
  end if;
  perform 1 from public.hotel_stays where id = v_stay for no key update;

  select least(round((new.quantity - old.returned_quantity) * v_precio, 2)
               - round((new.quantity - new.returned_quantity) * v_precio, 2), sum(c.due))
    into v_resta
    from public._hotel_cargos(v_stay) c
   where c.kind <> 'product';
  for v_cargo in
    select c.charge_id, c.value - c.billed as falta
      from public._hotel_cargos(v_stay) c
     where c.kind <> 'product' and c.value > c.billed
     order by c.charge_id <> new.hotel_charge_id, c.orden
  loop
    exit when v_resta <= 0;
    update public.hotel_charges
       set returned_value = returned_value + least(v_resta, v_cargo.falta)
     where id = v_cargo.charge_id;
    v_resta := v_resta - least(v_resta, v_cargo.falta);
  end loop;
  return null;
end;
$$;

revoke all on function public.hotel_cuenta(uuid) from public, anon, authenticated;
revoke all on function public.hotel_saldos(uuid) from public, anon, authenticated;
revoke all on function public.hotel_preparar_cobro(uuid, uuid[]) from public, anon, authenticated;
revoke all on function public.hotel_dar_salida(uuid) from public, anon, authenticated;
revoke all on function public.hotel_cerrar_sin_pagar(uuid, text) from public, anon, authenticated;
revoke all on function public.hotel_vincular_venta(uuid) from public, anon, authenticated;
revoke all on function public.hotel_devolucion() from public, anon, authenticated, service_role;
grant execute on function public.hotel_cuenta(uuid) to authenticated, service_role;
grant execute on function public.hotel_saldos(uuid) to authenticated, service_role;
grant execute on function public.hotel_preparar_cobro(uuid, uuid[]) to authenticated, service_role;
grant execute on function public.hotel_dar_salida(uuid) to authenticated, service_role;
grant execute on function public.hotel_cerrar_sin_pagar(uuid, text) to authenticated, service_role;
grant execute on function public.hotel_vincular_venta(uuid) to authenticated, service_role;

-- -----------------------------------------------------------------------------
-- 4. Lo de Hotel en una venta no se escribe a mano
-- -----------------------------------------------------------------------------

-- Quien trabaja en la sucursal puede crear ventas y sus líneas por la API (INSERT, que es lo que
-- usa create_sale_with_items). Una línea de Hotel creada así marcaría una noche como pagada sin
-- cobrarla. Cambiar o borrar, ni `sales` ni `sale_items`: `authenticated` no tiene ese permiso
-- (20260830150000 y 20261216090000). Las líneas se cuidan igual aquí, por si vuelve o por si lo
-- hace una función con SECURITY DEFINER. Solo pasan:
--   * crear, mientras create_sale_with_items graba la venta (la marca `sellalles.vendiendo`, como
--     `sellalles.devolviendo` en las devoluciones);
--   * borrar, el super administrador al borrar la empresa o la sucursal, o un proceso sin usuario;
--   * soltar el enlace de la línea, cuando el cargo ya no existe (la llave foránea).
-- Anular y devolver no entran aquí: no tocan ninguna de esas columnas.
create or replace function public.hotel_proteger_venta()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if tg_op = 'INSERT' then
    if current_setting('sellalles.vendiendo', true) = 'on' then
      return new;
    end if;
  elsif tg_op = 'DELETE' then
    if auth.uid() is null or public.is_super_admin() then
      return old;
    end if;
  elsif new.hotel_charge_id is null and not exists (select 1 from public.hotel_charges where id = old.hotel_charge_id) then
    return new;
  end if;
  raise exception 'Lo de Hotel no se cambia a mano en una venta: se cobra desde la estadía, y se corrige anulando la venta o devolviendo artículos.';
end;
$$;
revoke all on function public.hotel_proteger_venta() from public, anon, authenticated, service_role;

-- Los `when` hacen que una venta sin Hotel ni siquiera entre a la función. Crear triggers
-- bloquea las ventas de todas las empresas hasta que termine la transacción: por eso van aquí,
-- casi al final.
create trigger trg_hotel_proteger_alta before insert on public.sales
  for each row when (new.hotel_stay_id is not null)
  execute function public.hotel_proteger_venta();
create trigger trg_hotel_proteger_alta before insert on public.sale_items
  for each row when (new.hotel_charge_id is not null)
  execute function public.hotel_proteger_venta();
create trigger trg_hotel_proteger_cambio
  before update of hotel_charge_id, sale_id, product_id, quantity, price, custom_price on public.sale_items
  for each row when (
    (old.hotel_charge_id is not null or new.hotel_charge_id is not null)
    and (old.hotel_charge_id, old.sale_id, old.product_id, old.quantity, old.price, old.custom_price)
        is distinct from (new.hotel_charge_id, new.sale_id, new.product_id, new.quantity, new.price, new.custom_price))
  execute function public.hotel_proteger_venta();
create trigger trg_hotel_proteger_baja before delete on public.sale_items
  for each row when (old.hotel_charge_id is not null)
  execute function public.hotel_proteger_venta();

create trigger trg_hotel_devolucion after update of returned_quantity on public.sale_items
  for each row when (new.hotel_charge_id is not null and new.returned_quantity is distinct from old.returned_quantity)
  execute function public.hotel_devolucion();

-- -----------------------------------------------------------------------------
-- 5. create_sale_with_items: la definición viva + la estadía del hotel
-- -----------------------------------------------------------------------------
do $parche$
begin
  execute replace($def$CREATE OR REPLACE FUNCTION public.create_sale_with_items(p_sale jsonb, p_items jsonb)
 RETURNS sales
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
declare
  v_sale public.sales%rowtype;
  v_item record;
  v_tiene_rapidos boolean;
  v_units_per numeric;
  v_pres_id uuid;
  v_pres_name text;
  v_nombre text;
begin
  if jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 then
    raise exception 'La venta debe incluir al menos un artículo.';
  end if;

  -- Solo aquí se escribe lo de Hotel en una venta (ver hotel_proteger_venta).
  perform set_config('sellalles.vendiendo', 'on', true);

  insert into public.sales (
    branch_id, customer_id, subtotal, itbis_amount, total, itbis_included,
    payment_method, payment_status, amount_paid, payment_reference, ncf,
    ncf_type, ncf_requested, down_payment_method, down_payment_reference, notes,
    financing_details, user_name, user_email, quote_id, coupon_id, seller_id, service_id, restaurant_order_id, propina_legal,
    hotel_stay_id
  ) values (
    nullif(p_sale->>'branch_id', '')::uuid,
    nullif(p_sale->>'customer_id', '')::uuid,
    coalesce((p_sale->>'subtotal')::numeric, 0),
    coalesce((p_sale->>'itbis_amount')::numeric, 0),
    coalesce((p_sale->>'total')::numeric, 0),
    coalesce((p_sale->>'itbis_included')::boolean, false),
    (p_sale->>'payment_method')::payment_method,
    (p_sale->>'payment_status')::payment_status,
    coalesce((p_sale->>'amount_paid')::numeric, 0),
    nullif(p_sale->>'payment_reference', ''), nullif(p_sale->>'ncf', ''),
    (p_sale->>'ncf_type')::ncf_type,
    coalesce((p_sale->>'ncf_requested')::boolean, false),
    nullif(p_sale->>'down_payment_method', ''),
    nullif(p_sale->>'down_payment_reference', ''), nullif(p_sale->>'notes', ''),
    p_sale->'financing_details', nullif(p_sale->>'user_name', ''),
    nullif(p_sale->>'user_email', ''), nullif(p_sale->>'quote_id', '')::uuid,
    nullif(p_sale->>'coupon_id', '')::uuid,
    nullif(p_sale->>'seller_id', '')::uuid,
    nullif(p_sale->>'service_id', '')::uuid,
    nullif(p_sale->>'restaurant_order_id', '')::uuid,
    coalesce((p_sale->>'propina_legal')::numeric, 0),
    nullif(p_sale->>'hotel_stay_id', '')::uuid
  ) returning * into v_sale;

  select coalesce(bool_or(coalesce((x->>'is_quick')::boolean, false)), false)
    into v_tiene_rapidos
    from jsonb_array_elements(p_items) x;

  if v_tiene_rapidos then
    if not is_module_enabled(v_sale.company_id, 'quick-sales', true) then
      raise exception 'Las ventas rápidas están desactivadas para esta empresa.';
    end if;
    if not puede_vender_rapido(v_sale.branch_id) then
      raise exception 'Tu rol no permite ventas rápidas en esta sucursal.';
    end if;
  end if;

  for v_item in
    select * from jsonb_to_recordset(p_items) as x(
      product_id uuid, product_name text, quantity numeric, price numeric,
      custom_price numeric, itbis boolean, unit text, is_quick boolean, cost numeric,
      presentation_id uuid, units_per numeric, service_item_id uuid, vehicle_id uuid, restaurant_item_id uuid,
      hotel_charge_id uuid
    )
  loop
    -- Lo que la línea mueva del inventario lo decide el servidor: nombre y
    -- unidades de la presentación salen de su fila, nunca del navegador. Sin
    -- presentación la línea es suelta (1 unidad base).
    v_units_per := 1;
    v_pres_id := null;
    v_pres_name := null;

    if coalesce(v_item.is_quick, false) then
      if v_item.product_id is not null then
        raise exception 'Un artículo rápido no puede llevar producto.';
      end if;
      if v_item.presentation_id is not null then
        raise exception 'Un artículo rápido no puede llevar presentación.';
      end if;
      if btrim(coalesce(v_item.product_name, '')) = '' then
        raise exception 'Escribe la descripción del artículo rápido.';
      end if;
      if v_item.price is null or v_item.price < 0 then
        raise exception 'El precio del artículo rápido no puede ser negativo.';
      end if;
      if v_item.quantity is null or v_item.quantity <= 0 then
        raise exception 'La cantidad vendida debe ser mayor que cero.';
      end if;
      if v_item.cost is not null and v_item.cost < 0 then
        raise exception 'El costo del artículo rápido no puede ser negativo.';
      end if;
    elsif v_item.presentation_id is not null then
      -- Se busca por id y tiene que ser de este producto (la RLS de
      -- product_presentations deja fuera las de otras empresas y sucursales).
      select pp.id, pp.name, pp.units
        into v_pres_id, v_pres_name, v_units_per
        from public.product_presentations pp
       where pp.id = v_item.presentation_id and pp.product_id = v_item.product_id;
      if not found then
        raise exception 'La presentación no corresponde a este producto.';
      end if;
      -- El carrito manda las unidades que tenía la presentación al agregarla. Si
      -- ya no son las de hoy (carrito guardado, otra tableta), el precio de la
      -- línea es el de la presentación vieja. Sin el dato (app vieja) pasa igual.
      if v_item.units_per is not null and v_item.units_per <> v_units_per then
        raise exception 'La presentación «%» cambió; quítala del carrito y vuelve a agregarla.', v_pres_name;
      end if;
      if v_item.quantity <> trunc(v_item.quantity) then
        raise exception 'Las presentaciones van enteras: la cantidad tiene que ser un número entero.';
      end if;
    elsif v_item.product_id is not null then
      select p.name into v_nombre
        from public.products p
       where p.id = v_item.product_id and not p.sold_loose;
      if found then
        raise exception '«%» no se vende suelto.', v_nombre;
      end if;
    end if;

    insert into public.sale_items
      (sale_id, product_id, product_name, quantity, price, custom_price, itbis, unit, cost, is_quick,
       presentation_id, presentation_name, units_per, service_item_id, vehicle_id, restaurant_item_id, hotel_charge_id)
    values (
      v_sale.id, v_item.product_id,
      case when coalesce(v_item.is_quick, false) then btrim(v_item.product_name) else v_item.product_name end,
      v_item.quantity,
      v_item.price, v_item.custom_price, coalesce(v_item.itbis, false),
      coalesce(nullif(v_item.unit, ''), 'und'),
      case
        when coalesce(v_item.is_quick, false) then v_item.cost
        else (select p.cost from public.products p where p.id = v_item.product_id) * v_units_per
      end,
      coalesce(v_item.is_quick, false),
      v_pres_id, v_pres_name, v_units_per, v_item.service_item_id, v_item.vehicle_id, v_item.restaurant_item_id,
      v_item.hotel_charge_id
    );
  end loop;

  -- Venta de un caso del taller: comprueba sus líneas y lo marca cobrado.
  perform public.taller_vincular_venta(v_sale.id);
  -- Venta de vehículos: cada línea con chasis vende esa unidad.
  perform public.motos_vincular_venta(v_sale.id);
  -- Venta de un pedido del restaurante: comprueba sus platos y lo marca cobrado.
  perform public.restaurante_vincular_venta(v_sale.id);
  -- Venta de una estadía del hotel: comprueba que sus líneas sean las que se iban a cobrar.
  perform public.hotel_vincular_venta(v_sale.id);
  perform set_config('sellalles.vendiendo', '', true);

  return v_sale;
end;
$function$$def$, chr(13), '');
end;
$parche$;

do $$
begin
  if md5(pg_get_functiondef('public.create_sale_with_items(jsonb,jsonb)'::regprocedure)) <> '242383f31d051c38bc0fd5a17293c51e' then
    raise exception 'create_sale_with_items no quedó como se esperaba (md5 %).',
      md5(pg_get_functiondef('public.create_sale_with_items(jsonb,jsonb)'::regprocedure));
  end if;
end;
$$;

-- -----------------------------------------------------------------------------
-- 6. decrement_product_stock_for_sale_item: la definición viva + la línea de Hotel
--    Lo único nuevo es el `or new.hotel_charge_id is not null` del update y su comentario.
--    Dueño, grants, search_path e invoker se quedan (create or replace), y el trigger
--    trg_decrement_product_stock_for_sale_item no se toca. Huella antes: 53ae6e56…
--    (sección 0); después: f54ce4ed07a5c2b2675d36b18560304e.
-- -----------------------------------------------------------------------------
do $parche$
begin
  execute replace($def$CREATE OR REPLACE FUNCTION public.decrement_product_stock_for_sale_item()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
declare
  v_company uuid;
  v_costo   numeric;
begin
  -- Línea de un caso del taller: la pieza salió del inventario al agregarla al
  -- caso. taller_vincular_venta comprueba que la línea sea de verdad del caso.
  if new.service_item_id is not null then
    return new;
  end if;

  -- Línea de un vehículo: el stock baja cuando motos_vincular_venta lo marca
  -- vendido (el stock de un artículo-vehículo es derivado de sus unidades).
  if new.vehicle_id is not null then
    return new;
  end if;

  if new.product_id is null then
    return new;
  end if;

  -- Un artículo-vehículo sin chasis elegido (cotización convertida, app vieja):
  -- mejor esto que un "Stock insuficiente" que nadie entiende.
  if exists (select 1 from public.products where id = new.product_id and is_vehicle) then
    raise exception 'Elige el chasis de «%» antes de cobrar.', new.product_name;
  end if;

  if coalesce(new.quantity, 0) <= 0 then
    raise exception 'La cantidad vendida debe ser mayor que cero.';
  end if;

  -- 4D: en una empresa con recetas, el candado de las recetas antes de bloquear ninguna
  -- fila de esta línea (los ingredientes que baja _receta_descontar o el artículo mismo).
  -- Sin recetas en la empresa no se toma.
  if exists (select 1 from public.recipe_items r where r.company_id = new.company_id) then
    perform pg_advisory_xact_lock(hashtextextended('recetas:' || new.company_id::text, 0));
  end if;

  -- 4D: un plato con receta (o con opciones con receta) baja sus ingredientes, y la
  -- línea lleva el costo de lo que lleva. Sin receta no hace nada.
  v_costo := public._receta_descontar(new);
  if v_costo is not null then
    new.cost := v_costo;
  end if;

  v_company := current_company_id();

  if not coalesce((
    select tracks_stock from public.products
     where id = new.product_id and company_id = v_company
  ), true) then
    return new;
  end if;

  -- El stock se cuenta en unidad base: una línea de presentación descuenta
  -- quantity × units_per (units_per es 1 en las sueltas). Cada línea descuenta
  -- y compara contra lo que dejaron las anteriores de la misma venta, así que
  -- el mismo producto en dos líneas se valida contra la suma.
  -- 4D: un ingrediente de alguna receta baja aunque quede en negativo (la venta nunca se
  -- cae por ingredientes, ni con el combo y su refresco en cualquier orden).
  -- Hotel: una línea de la cuenta de una estadía también (el huésped ya se lo llevó, y un
  -- conteo mal hecho no puede trancar el cobro ni la salida).
  update public.products
     set stock = stock - new.quantity * new.units_per
   where id = new.product_id
     and company_id = v_company
     and (stock >= new.quantity * new.units_per
          or exists (select 1 from public.recipe_items r where r.ingredient_id = new.product_id)
          or new.hotel_charge_id is not null);

  if not found then
    if exists (
      select 1 from public.products
       where id = new.product_id and company_id = v_company
    ) then
      raise exception 'Stock insuficiente para completar la venta.';
    end if;
    raise exception 'El producto seleccionado no pertenece a esta empresa.';
  end if;

  return new;
end;
$function$$def$, chr(13), '');
end;
$parche$;

do $$
begin
  if md5(pg_get_functiondef('public.decrement_product_stock_for_sale_item()'::regprocedure)) <> 'f54ce4ed07a5c2b2675d36b18560304e' then
    raise exception 'decrement_product_stock_for_sale_item no quedó como se esperaba (md5 %).',
      md5(pg_get_functiondef('public.decrement_product_stock_for_sale_item()'::regprocedure));
  end if;
end;
$$;
