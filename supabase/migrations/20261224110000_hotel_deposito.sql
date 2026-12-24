set local lock_timeout = '5s';

-- =============================================================================
-- Hotel (entrega 2, parte B): el depósito de la reserva.
-- Diseño: docs/superpowers/specs/2026-12-15-hotel-design.md (§5.6)
-- Plan:   docs/superpowers/plans/2026-12-22-hotel-entrega-2.md (Task B3)
--
-- Lo que hace:
--   1. El ajuste de la sucursal: no pedir depósito, la primera noche o un porciento de la estadía.
--   2. El depósito es un cargo de la reserva (`hotel_charges` con `reservation_id`), con el artículo de
--      la tarifa. Nace con la reserva, recepción lo cambia mientras no esté cobrado, y se cobra por el
--      POS en una venta normal, sin estadía.
--   3. La venta sin estadía: solo puede traer de Hotel el depósito de una reserva confirmada, y tal
--      como se abrió el cobro (`hotel_reservations.charging`), igual que la cuenta de una estadía.
--   4. Al dar entrada, el depósito cobrado pasa a la cuenta de la estadía. Ahí no vale nada y lo cobrado
--      es crédito: paga la habitación, como ya pasaba con lo pagado de más.
--   5. Al cancelar o marcar «No llegó», el que nadie pagó se quita; el cobrado se queda en su venta.
--   6. La línea de la habitación o del tiempo extra dice «resto» siempre que se cobra solo una parte.
--
-- Una regla para leer la cuenta: un depósito no es algo que el huésped debe, es dinero que ya dio. Por
-- eso no suma en `_hotel_valor`, y en `_hotel_cargos` vale cero y tiene cobrado.
--
-- El monto que se propone es el de `depositoSugerido` (src/lib/hotel-reservas.ts). Si cambias uno,
-- cambia el otro.
--
-- No cambian ni `create_sale_with_items`, ni las existencias, ni `_hotel_correr`, ni las tablas de
-- ventas: la venta ya llamaba a `hotel_vincular_venta`.
--
-- Se rehacen once funciones desde su definición VIVA, con huella antes y después: `_hotel_ajustes`,
-- `_hotel_valor`, `_hotel_cargos`, `_hotel_lineas`, `hotel_saldos`, `hotel_vincular_venta`,
-- `hotel_devolucion`, `_hotel_guardar_reserva`, `hotel_entrada_de_reserva`, `hotel_cancelar_reserva` y
-- `hotel_no_llego`. Su texto se ejecuta sin retornos de carro, para que quede igual aunque el archivo
-- venga con CRLF. Dueño, grants y search_path se quedan (create or replace).
--
-- Candados: todo lo que toca el depósito bloquea primero su reserva: cambiarlo, prepararlo, cobrarlo,
-- devolverlo, cancelar y dar entrada. La venta la toma `for no key update`, después de grabar sus
-- líneas: dos cajas con el mismo depósito se esperan ahí, y la segunda ya no lo encuentra apuntado.
-- Nadie espera por el cargo: grabar una línea solo pide que no lo borren, y aquí solo se actualiza.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 0. Huellas de las once funciones que se rehacen
-- -----------------------------------------------------------------------------
do $$
declare
  v_cambiadas text;
begin
  select string_agg(format('%s (md5 %s)', t.firma, md5(pg_get_functiondef(t.firma::regprocedure))), ', ') into v_cambiadas
    from (values
      ('public._hotel_ajustes(uuid)', '746bd6684af73414b30da3cc1e165bc5'),
      ('public._hotel_valor(uuid)', '12290481eef1f2b642ec0691397ca620'),
      ('public._hotel_cargos(uuid)', '9a87ea26c71d0b00485cb2253626603a'),
      ('public._hotel_lineas(uuid)', 'e386a109c460f6d5b2e2bdab1b6babdd'),
      ('public.hotel_saldos(uuid)', 'bc212ce791144be1ad91c2a0afd962af'),
      ('public.hotel_vincular_venta(uuid)', '72e44981da698243706f20811d3c9821'),
      ('public.hotel_devolucion()', '20eb145a5452321504203d5c96abad08'),
      ('public._hotel_guardar_reserva(uuid, jsonb)', '0e43d7992d3de9bbcb3ff1050f7aeb56'),
      ('public.hotel_entrada_de_reserva(uuid, jsonb, uuid, text)', '35bb91614450c8ed32e24370c61609f6'),
      ('public.hotel_cancelar_reserva(uuid, text)', 'a6190b69fe398cbcf6f018a3c7372eff'),
      ('public.hotel_no_llego(uuid, text)', 'bb25261f821fcc08ebf828a024388ade')
    ) t(firma, huella)
   where md5(pg_get_functiondef(t.firma::regprocedure)) <> t.huella;
  if v_cambiadas is not null then
    raise exception 'Cambiaron desde que se escribió esta migración: %. Revísalas antes de aplicar.', v_cambiadas;
  end if;
end;
$$;

-- -----------------------------------------------------------------------------
-- 1. Columnas
-- -----------------------------------------------------------------------------
-- Ninguna tabla nueva: los permisos y las políticas son los de cada tabla. `hotel_settings` la escribe
-- la app con permiso sobre la tabla entera (20261216100000), así que sus columnas nuevas ya entran.
-- `hotel_reservations` y `hotel_charges` siguen siendo solo de lectura para la app.

-- Qué depósito se propone al reservar.
alter table public.hotel_settings
  add column deposit_mode text not null default 'none' check (deposit_mode in ('none', 'first_night', 'percent')),
  add column deposit_percent int check (deposit_percent between 1 and 100),
  add constraint hotel_settings_deposit_percent_required check (deposit_mode <> 'percent' or deposit_percent is not null);

-- Lo que se pidió de depósito (null, ninguno); lo cobrado sale de las ventas. `charging` es la línea que
-- se está cobrando, como en las estadías: si el depósito cambia o la reserva deja de estar confirmada,
-- se borra, y un carrito viejo no entra.
alter table public.hotel_reservations
  add column deposit_amount numeric(12,2) check (deposit_amount > 0 and deposit_amount <> 'NaN'),
  add column charging jsonb;

-- El depósito es de su reserva siempre, y además de la estadía cuando entra a la cuenta. No cubre horas:
-- como un producto, va sin `from_at` ni `to_at`, pero sí dice de qué tarifa es.
-- La política de lectura (`hotel_ve_estadias` de la sucursal del cargo) no mira la estadía, así que un
-- cargo sin ella ya lo ve quien ve los demás.
alter table public.hotel_charges
  alter column stay_id drop not null,
  add column reservation_id uuid references public.hotel_reservations(id) on delete cascade,
  drop constraint hotel_charges_kind_check,
  add constraint hotel_charges_kind_check check (kind in ('lodging', 'extra', 'product', 'deposit')),
  drop constraint hotel_charges_stay_time,
  add constraint hotel_charges_stay_time check (
    (kind = 'product') = (rate_id is null)
    and (kind in ('product', 'deposit') or (from_at is not null and to_at is not null))),
  add constraint hotel_charges_deposit check ((kind = 'deposit') = (reservation_id is not null)),
  add constraint hotel_charges_owner check (stay_id is not null or reservation_id is not null);
create index hotel_charges_reservation_idx on public.hotel_charges(reservation_id) where reservation_id is not null;
-- Un solo depósito vivo por reserva.
create unique index hotel_charges_deposit_uq on public.hotel_charges(reservation_id)
  where kind = 'deposit' and status = 'active';

-- -----------------------------------------------------------------------------
-- 2. Piezas internas
-- -----------------------------------------------------------------------------

-- Lo que vale la habitación en la reserva: la suma de sus noches, cada una a su precio; por horas, el
-- precio de la reserva.
create or replace function public._hotel_valor_reserva(p_res public.hotel_reservations)
returns numeric
language sql
immutable
set search_path = public
as $$
  select case when p_res.kind = 'night'
              then coalesce((select sum(precio) from unnest(p_res.night_prices) precio), p_res.unit_price * p_res.nights)
              else p_res.unit_price end
$$;

-- Lo cobrado del depósito de la reserva, sin lo devuelto. Con algo cobrado ya no se cambia ni se quita.
create or replace function public._hotel_deposito_cobrado(p_reservation_id uuid)
returns numeric
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(sum(public._hotel_cobrado(id)), 0)
    from public.hotel_charges
   where reservation_id = p_reservation_id and status = 'active'
$$;

-- El depósito no pasa de lo que vale la habitación, ni al ponerlo ni al cobrarlo.
create or replace function public._hotel_exigir_tope_deposito(p_res public.hotel_reservations, p_monto numeric)
returns void
language plpgsql
immutable
set search_path = public
as $$
declare
  v_valor numeric := public._hotel_valor_reserva(p_res);
begin
  if p_monto > v_valor then
    raise exception 'El depósito no puede pasar de lo que vale la habitación (RD$%).', to_char(v_valor, 'FM9,999,999,999,990.00');
  end if;
end;
$$;

-- Pone, corrige o quita (null) el depósito. Quien llama ya tiene la reserva bloqueada y sabe que no está
-- cobrado. Solo escribe si algo cambia: si no, el carrito que esté abierto con él sigue sirviendo.
create or replace function public._hotel_poner_deposito(p_reservation_id uuid, p_monto numeric)
returns public.hotel_reservations
language plpgsql
security definer
set search_path = public
as $$
declare
  v_res   public.hotel_reservations%rowtype;
  v_monto numeric := round(p_monto, 2);
begin
  select * into v_res from public.hotel_reservations where id = p_reservation_id;
  if v_monto is null then
    update public.hotel_charges set status = 'void' where reservation_id = v_res.id and status = 'active';
  else
    if v_monto = 'NaN' then
      raise exception 'Escribe el monto del depósito.';
    end if;
    if v_monto <= 0 then
      raise exception 'El depósito tiene que ser mayor que cero.';
    end if;
    perform public._hotel_exigir_tope_deposito(v_res, v_monto);
    perform public._hotel_exigir_total(v_monto);
    insert into public.hotel_charges
      (company_id, branch_id, reservation_id, kind, rate_id, product_id, name, quantity, unit_price, created_by)
    select v_res.company_id, v_res.branch_id, v_res.id, 'deposit', r.id, r.product_id,
           'Reserva R-' || v_res.number || ' · depósito, ' || t.name, 1, v_monto, auth.uid()
      from public.hotel_rates r
      join public.hotel_room_types t on t.id = r.room_type_id
     where r.id = v_res.rate_id
    on conflict (reservation_id) where kind = 'deposit' and status = 'active' do update
      set rate_id = excluded.rate_id, product_id = excluded.product_id, name = excluded.name, unit_price = excluded.unit_price
    where (hotel_charges.rate_id, hotel_charges.product_id, hotel_charges.name, hotel_charges.unit_price)
          is distinct from (excluded.rate_id, excluded.product_id, excluded.name, excluded.unit_price);
  end if;
  if found then
    update public.hotel_reservations set deposit_amount = v_monto, charging = null, updated_at = now()
     where id = v_res.id
    returning * into v_res;
  end if;
  return v_res;
end;
$$;

-- La reserva deja de estar confirmada (entró, se canceló o no llegó): el depósito que nadie pagó se
-- quita, y el cobro a medias se suelta. Con algo cobrado, el cargo se queda.
create or replace function public._hotel_soltar_deposito(p_reservation_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  update public.hotel_charges set status = 'void'
   where reservation_id = p_reservation_id and status = 'active' and public._hotel_cobrado(id) <= 0;
  update public.hotel_reservations set charging = null where id = p_reservation_id and charging is not null;
end;
$$;

-- Lo que se le exige a una venta con líneas de Hotel, sea la cuenta de una estadía o un depósito: que
-- sean las apuntadas al abrir el cobro (`p_charging`), y que el total las cubra. Si no son esas, el
-- error es `p_cambio`. Es lo que ya hacía `hotel_vincular_venta`, sin cambios.
create or replace function public._hotel_revisar_venta(p_sale_id uuid, p_charging jsonb, p_cambio text)
returns void
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_total numeric := (select total from public.sales where id = p_sale_id);
begin
  -- Las mismas líneas, ni una más ni una menos. En la habitación y el tiempo extra, también al
  -- mismo precio; el de un producto se puede cambiar en el POS.
  if p_charging is null or exists (
    with apuntado as (
      select a."chargeId", a."productId", a.quantity, case when a.kind <> 'product' then a."unitPrice" end
        from jsonb_to_recordset(p_charging) as a("chargeId" uuid, "productId" uuid, kind text, quantity numeric, "unitPrice" numeric)
    ), vendido as (
      select i.hotel_charge_id, i.product_id, i.quantity, case when c.kind <> 'product' then coalesce(i.custom_price, i.price) end
        from public.sale_items i
        join public.hotel_charges c on c.id = i.hotel_charge_id
       where i.sale_id = p_sale_id
    )
    (table apuntado except all table vendido) union all (table vendido except all table apuntado)
  ) then
    raise exception '%', p_cambio;
  end if;

  -- El total tampoco puede ser menor que sus líneas, con las que se sumen en el POS. El carrito
  -- manda en cada línea el precio ya rebajado (descuento del cliente, mayoreo), así que su total
  -- es esa suma, o más si el ITBIS va aparte. El centavo es por el redondeo. Una línea en negativo
  -- no rebaja nada, y un total que no es un número no vale.
  if v_total = 'NaN' or v_total + 0.01 < (
    select round(sum(greatest(quantity * coalesce(custom_price, price), 0)), 2) from public.sale_items where sale_id = p_sale_id
  ) then
    raise exception 'El total de la venta es menor que la suma de sus líneas. Vuelve a abrir el cobro desde Hotel.';
  end if;
end;
$$;

revoke all on function public._hotel_valor_reserva(public.hotel_reservations) from public, anon, authenticated, service_role;
revoke all on function public._hotel_deposito_cobrado(uuid) from public, anon, authenticated, service_role;
revoke all on function public._hotel_exigir_tope_deposito(public.hotel_reservations, numeric) from public, anon, authenticated, service_role;
revoke all on function public._hotel_poner_deposito(uuid, numeric) from public, anon, authenticated, service_role;
revoke all on function public._hotel_soltar_deposito(uuid) from public, anon, authenticated, service_role;
revoke all on function public._hotel_revisar_venta(uuid, jsonb, text) from public, anon, authenticated, service_role;

-- -----------------------------------------------------------------------------
-- 3. Los ajustes y la cuenta: la definición viva de cada una + el depósito
-- -----------------------------------------------------------------------------

-- `_hotel_ajustes`: sin fila, la sucursal no pide depósito, como el `default` de la tabla.
do $parche$
begin
  execute replace($def$CREATE OR REPLACE FUNCTION public._hotel_ajustes(p_branch_id uuid)
 RETURNS public.hotel_settings
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v public.hotel_settings%rowtype;
begin
  select * into v from public.hotel_settings where branch_id = p_branch_id;
  if not found then
    v.branch_id := p_branch_id;
    v.rents_nightly := true;
    v.rents_hourly := true;
    v.checkout_time := '13:00';
    v.checkin_time := '15:00';
    v.night_cutoff := '06:00';
    v.charge_nightly := 'checkout';
    v.charge_hourly := 'checkin';
    v.overtime_hourly := false;
    v.overtime_nightly := false;
    v.grace_minutes := 15;
    v.warn_minutes := 15;
    v.guest_required_nightly := true;
    v.guest_required_hourly := false;
    v.housekeeping := true;
    v.deposit_mode := 'none';
  end if;
  return v;
end;
$function$$def$, chr(13), '');
end;
$parche$;

-- `_hotel_valor`: el depósito no es parte de lo que vale la cuenta. Sin esto, quien pagó 1,800 de
-- depósito por una cuenta de 4,300 tendría una de 6,100, y la bitácora y el «bajar la cuenta» mentirían.
do $parche$
begin
  execute replace($def$CREATE OR REPLACE FUNCTION public._hotel_valor(p_stay_id uuid)
 RETURNS numeric
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select coalesce(sum(round(quantity * unit_price, 2) - returned_value), 0)
    from public.hotel_charges
   where stay_id = p_stay_id and status = 'active' and kind <> 'deposit'
$function$$def$, chr(13), '');
end;
$parche$;

-- `_hotel_cargos`: el depósito sale con su nombre, vale cero y conserva lo cobrado, que es crédito para
-- la habitación y el tiempo extra. Si anulan su venta, lo cobrado vuelve a cero y todo se debe otra vez.
do $parche$
begin
  execute replace($def$CREATE OR REPLACE FUNCTION public._hotel_cargos(p_stay_id uuid)
 RETURNS TABLE(orden bigint, charge_id uuid, kind text, product_id uuid, name text, quantity numeric, unit_price numeric, status text, value numeric, sold numeric, billed numeric, due numeric)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  with base as (
    select c.id, c.kind, c.product_id, c.quantity, c.unit_price, c.status,
           row_number() over (order by c.created_at, c.from_at, c.id) as orden,
           case when c.kind = 'product' then c.name
                when c.kind = 'deposit' then 'Depósito de la reserva R-' || d.number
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
           case when c.status = 'active' and c.kind <> 'deposit' then round(c.quantity * c.unit_price, 2) - c.returned_value else 0 end as value,
           case when c.kind = 'product' then v.vendido else 0 end as sold,
           case when c.kind = 'product' then round(least(v.vendido, c.quantity) * c.unit_price, 2)
                else public._hotel_cobrado(c.id) end as billed
      from public.hotel_charges c
      join public.hotel_stays s on s.id = c.stay_id
      join public.hotel_rooms r on r.id = s.room_id
      left join public.hotel_rates t on t.id = c.rate_id
      left join public.hotel_reservations d on d.id = c.reservation_id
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
$function$$def$, chr(13), '');
end;
$parche$;

-- `_hotel_lineas`: el nombre dice las noches (o el rato) del cargo entero, así que si se cobra menos que
-- eso lleva «, resto», aunque falten noches u horas completas. Con dos noches iguales y la primera pagada
-- de depósito, la factura decía las dos por el precio de una. Se compara con el cargo entero y no con su
-- `value`, que ya no trae las noches devueltas: el nombre sí las trae. La cantidad y el precio no cambian.
do $parche$
begin
  execute replace($def$CREATE OR REPLACE FUNCTION public._hotel_lineas(p_stay_id uuid)
 RETURNS TABLE(charge_id uuid, kind text, product_id uuid, name text, quantity numeric, unit_price numeric)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select c.charge_id, c.kind, c.product_id,
         case when c.kind = 'product' or (e.entera and c.due >= round(c.quantity * c.unit_price, 2)) then c.name
              else c.name || ', resto' end,
         case when c.kind = 'product' then c.quantity - c.sold
              when e.entera then round(c.due / c.unit_price, 2) else 1 end,
         case when e.entera then c.unit_price else c.due end
    from public._hotel_cargos(p_stay_id) c
    cross join lateral (select c.kind = 'product' or c.due % nullif(c.unit_price, 0) = 0 as entera) e
   where case when c.kind = 'product' then c.status = 'active' and c.quantity > c.sold else c.due > 0 end
   order by c.orden
$function$$def$, chr(13), '');
end;
$parche$;

-- `hotel_saldos`: la estadía que ya salió vuelve a mostrarse también si anularon la venta de su depósito.
do $parche$
begin
  execute replace($def$CREATE OR REPLACE FUNCTION public.hotel_saldos(p_branch_id uuid)
 RETURNS TABLE(stay_id uuid, room_name text, number integer, guest_name text, status text, pending numeric, overpaid numeric, extra_running boolean)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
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
       and (exists (select 1 from public.sales v where v.hotel_stay_id = s.id and v.cancelled_at is not null)
            -- La venta del depósito no dice de qué estadía es: se llega por su cargo.
            or exists (select 1
                         from public.hotel_charges c
                         join public.sale_items i on i.hotel_charge_id = c.id
                         join public.sales v on v.id = i.sale_id
                        where c.stay_id = s.id and c.kind = 'deposit' and v.cancelled_at is not null))
  )
  select e.id, r.name, e.number, e.guest_name, e.status, coalesce(p.monto, 0), p.de_mas, x.sube > p.de_mas
    from estadias e
    join public.hotel_rooms r on r.id = e.room_id
    cross join lateral (select public._hotel_por_cobrar(e.id) as monto, public._hotel_de_mas(e.id) as de_mas) p
    cross join lateral public._hotel_por_contar(e.id) f
    -- Las noches que sumaría el reloj, cada una a su precio.
    cross join lateral (select coalesce(sum(v.precio), 0) as noches
                          from unnest(public._hotel_precios_por_venir(e.id, f.nights)) v(precio)) t
    cross join lateral (
      select t.noches + f.hours * coalesce(e.extra_hour_price, 0)
             - coalesce(sum(round(c.quantity * c.unit_price, 2) - c.returned_value), 0) as sube
        from public.hotel_charges c
       where f.nights > 0 and c.stay_id = e.id and c.kind = 'extra' and c.status = 'active'
         and c.for_out_at = e.expected_out_at) x
   where e.status = 'in_house' or p.monto > coalesce(e.unpaid_amount, 0)
   order by e.number;
end;
$function$$def$, chr(13), '');
end;
$parche$;

-- -----------------------------------------------------------------------------
-- 4. La venta y la devolución: la definición viva de cada una + el depósito
-- -----------------------------------------------------------------------------

-- `hotel_vincular_venta`: una venta sin estadía puede cobrar el depósito de una reserva. La comprobación
-- de las líneas y del total pasa, igual que estaba, a `_hotel_revisar_venta`.
do $parche$
begin
  execute replace($def$CREATE OR REPLACE FUNCTION public.hotel_vincular_venta(p_sale_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_sale     public.sales%rowtype;
  v_stay     public.hotel_stays%rowtype;
  v_res      public.hotel_reservations%rowtype;
  v_reservas uuid[];
  v_at       timestamptz;
  v_falta    numeric;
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
  -- De qué reservas son sus líneas de Hotel: null en las de una estadía. Sin líneas, no hay lista.
  select array_agg(distinct c.reservation_id) into v_reservas
    from public.sale_items i
    join public.hotel_charges c on c.id = i.hotel_charge_id
   where i.sale_id = p_sale_id;
  if v_sale.hotel_stay_id is null and v_reservas is null then
    return;
  end if;

  if current_setting('sellalles.vendiendo', true) is distinct from 'on' then
    raise exception 'Solo se usa al grabar una venta.';
  end if;

  if v_sale.hotel_stay_id is null then
    -- Sin estadía solo entra el depósito de una reserva: de una sola, y todas las líneas.
    select * into v_res from public.hotel_reservations where id = v_reservas[1] and company_id = v_sale.company_id;
    if not found or cardinality(v_reservas) > 1 then
      raise exception 'Una línea de Hotel necesita su estadía.';
    end if;
    if v_res.branch_id is distinct from v_sale.branch_id then
      raise exception 'Esta reserva es de otra sucursal: cobra su depósito desde esa sucursal.';
    end if;
    -- El candado, y se vuelve a leer: pudo cancelarse, entrar o cobrarse mientras tanto.
    select * into v_res from public.hotel_reservations where id = v_res.id for no key update;
    if v_res.status <> 'confirmed' then
      raise exception 'Esta reserva ya no está confirmada. Vacía el carrito; si el huésped ya entró, cobra desde su habitación.';
    end if;
    perform public._hotel_revisar_venta(p_sale_id, v_res.charging, 'El depósito de la reserva cambió. Vuelve a abrir el cobro desde Hotel.');
    update public.hotel_reservations set charging = null where id = v_res.id;
    return;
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

  perform public._hotel_revisar_venta(p_sale_id, v_stay.charging, 'La cuenta de la habitación cambió. Vuelve a abrir el cobro desde Hotel.');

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
$function$$def$, chr(13), '');
end;
$parche$;

-- `hotel_devolucion`: un depósito que sigue en la reserva no ajusta nada. En la estadía es como cualquier
-- otro cargo: lo devuelto se le resta a lo que vale la cuenta, y no se cobra otra vez.
do $parche$
begin
  execute replace($def$CREATE OR REPLACE FUNCTION public.hotel_devolucion()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_stay    uuid;
  v_reserva uuid;
  v_precio  numeric := coalesce(new.custom_price, new.price);
  v_resta   numeric;
  v_cargo   record;
begin
  select stay_id, reservation_id into v_stay, v_reserva
    from public.hotel_charges where id = new.hotel_charge_id and kind <> 'product';
  if not found then
    return null;
  end if;
  if v_stay is null then
    -- Un depósito que sigue en la reserva: lo devuelto vuelve a estar por cobrar, sin ajustar nada. Con
    -- el candado, por si en este momento le están dando entrada.
    perform 1 from public.hotel_reservations where id = v_reserva for no key update;
    select stay_id into v_stay from public.hotel_charges where id = new.hotel_charge_id;
    if v_stay is null then
      return null;
    end if;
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
$function$$def$, chr(13), '');
end;
$parche$;

-- -----------------------------------------------------------------------------
-- 5. Las reservas: la definición viva de cada una + su depósito
-- -----------------------------------------------------------------------------

-- `_hotel_guardar_reserva` (la usan `hotel_reservar` y `hotel_editar_reserva`): lee la clave `deposit`.
do $parche$
begin
  execute replace($def$CREATE OR REPLACE FUNCTION public._hotel_guardar_reserva(p_id uuid, p jsonb)
 RETURNS public.hotel_reservations
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_res     public.hotel_reservations%rowtype;
  v         jsonb := coalesce(p, '{}'::jsonb);
  v_branch  uuid;
  v_company uuid;
  v_set     public.hotel_settings%rowtype;
  v_room    public.hotel_rooms%rowtype;
  v_rate    public.hotel_rates%rowtype;
  v_kind    text;
  v_dia     date;
  v_hora    time;
  v_noches  int;
  v_precio  numeric;
  v_precios numeric[];
  v_llega   timestamptz;
  v_sale    timestamptz;
  v_nombre  text;
  v_people  int;
  v_cliente uuid;
  v_number  int;
  v_trato   boolean;
  v_cambia  boolean;
begin
  if p_id is null then
    v_branch := nullif(v->>'branch_id', '')::uuid;
    select company_id into v_company from public.branches where id = v_branch;
    if v_company is null or not public._hotel_alcance(v_branch, v_company) then
      raise exception 'Sucursal no encontrada.';
    end if;
    if not public.hotel_tiene_permiso(v_branch, 'hotel', 'create') then
      raise exception 'Tu rol no permite reservar.';
    end if;
    if not public.is_module_enabled(v_company, 'hotel', false) then
      raise exception 'El módulo de Hotel está apagado.';
    end if;
  else
    v_res := public._hotel_tomar_reserva(p_id, 'edit');
    v_branch := v_res.branch_id;
    v_company := v_res.company_id;
    v := jsonb_build_object(
           'room_id', v_res.room_id, 'rate_id', v_res.rate_id,
           'day', (v_res.arrives_at at time zone 'America/Santo_Domingo')::date,
           'time', case when v_res.kind = 'hours' then (v_res.arrives_at at time zone 'America/Santo_Domingo')::time end,
           'nights', v_res.nights, 'guest_name', v_res.guest_name, 'guest_phone', v_res.guest_phone,
           'people', v_res.people, 'customer_id', v_res.customer_id, 'notes', v_res.notes)
         || (v - 'branch_id');
  end if;
  v_set := public._hotel_ajustes(v_branch);

  -- Lo que decide las horas. La hora solo cuenta por horas, y las noches solo por noche.
  v_dia := nullif(v->>'day', '')::date;
  select kind into v_kind from public.hotel_rates where id = nullif(v->>'rate_id', '')::uuid;
  v_hora := case when v_kind = 'hours' then nullif(v->>'time', '')::time end;
  v_noches := case when v_kind = 'night' then nullif(v->>'nights', '')::int end;
  -- Otra tarifa u otras fechas son otro trato: precios, nombre y horas de hoy. Otra habitación sola
  -- se vuelve a mirar, con su apartado, pero se queda con el trato que tenía.
  v_trato := p_id is null
    or (nullif(v->>'rate_id', '')::uuid, v_dia, v_hora, v_noches)
       is distinct from (v_res.rate_id, (v_res.arrives_at at time zone 'America/Santo_Domingo')::date,
                         case when v_res.kind = 'hours' then (v_res.arrives_at at time zone 'America/Santo_Domingo')::time end,
                         v_res.nights);
  v_cambia := v_trato or nullif(v->>'room_id', '')::uuid is distinct from v_res.room_id;

  if v_cambia then
    select * into v_room from public.hotel_rooms
     where id = nullif(v->>'room_id', '')::uuid and branch_id = v_branch and is_active;
    if not found then
      raise exception 'Habitación no encontrada.';
    end if;
    -- Por limpiar u ocupada sí se reserva, para más adelante: lo que choca lo dicen los apartados.
    if v_room.out_of_service_reason is not null then
      raise exception 'La habitación % está fuera de servicio.', v_room.name;
    end if;
    v_rate := public._hotel_tarifa(nullif(v->>'rate_id', '')::uuid, v_branch, v_room.type_id, v_noches);
  end if;

  if v_cambia and not v_trato then
    v_rate.name := v_res.rate_name;
    v_rate.hours := v_res.hours;
    v_llega := v_res.arrives_at;
    v_sale := v_res.departs_at;
    v_precio := v_res.unit_price;
    v_precios := v_res.night_prices;
  elsif v_cambia then
    if v_dia is null then
      raise exception 'Escoge el día de llegada.';
    end if;
    if v_rate.kind = 'hours' and v_hora is null then
      raise exception 'Escoge la hora de llegada.';
    end if;

    -- `llegadaYSalida`: por noche, de la hora de entrada del día de llegada a la hora de salida
    -- de la tarifa (o de la sucursal) del día en que sale; por horas, desde la hora de llegada.
    if v_rate.kind = 'night' then
      v_llega := (v_dia + v_set.checkin_time) at time zone 'America/Santo_Domingo';
      v_sale := ((v_dia + v_noches) + coalesce(v_rate.checkout_time, v_set.checkout_time)) at time zone 'America/Santo_Domingo';
      v_precios := public._hotel_precios(v_rate.id, v_dia, v_noches);
      v_precio := v_precios[1];
    else
      v_llega := (v_dia + v_hora) at time zone 'America/Santo_Domingo';
      v_sale := v_llega + make_interval(hours => v_rate.hours);
      v_precio := public._hotel_precio(v_rate.id, v_dia);
    end if;

    -- Una llegada que no cambia no se vuelve a mirar: a quien ya debía llegar se le pueden
    -- cambiar las noches o la habitación.
    if p_id is null or v_llega is distinct from v_res.arrives_at then
      if v_rate.kind = 'night' and v_dia < (now() at time zone 'America/Santo_Domingo')::date then
        raise exception 'La llegada no puede ser antes de hoy.';
      end if;
      if v_rate.kind = 'hours' and v_llega < now() - make_interval(mins => v_set.grace_minutes) then
        raise exception 'La hora de llegada ya pasó.';
      end if;
    end if;
  end if;

  v_nombre := nullif(btrim(v->>'guest_name'), '');
  if v_nombre is null then
    raise exception 'Escribe el nombre de quien reserva.';
  end if;
  v_people := nullif(v->>'people', '')::int;
  if v_people < 1 then
    raise exception 'Las personas tienen que ser al menos una.';
  end if;
  v_cliente := nullif(v->>'customer_id', '')::uuid;
  if v_cliente is distinct from v_res.customer_id then
    perform public._hotel_exigir_cliente(v_cliente, v_company, v_branch);
  end if;

  if p_id is null then
    -- Una reserva a la vez por sucursal: el número no se repite.
    perform pg_advisory_xact_lock(hashtextextended('hotel_reservations:' || v_branch::text, 0));
    select coalesce(max(number), 0) + 1 into v_number from public.hotel_reservations where branch_id = v_branch;
    insert into public.hotel_reservations
      (company_id, branch_id, number, room_id, rate_id, rate_name, kind, nights, hours, arrives_at, departs_at,
       unit_price, night_prices, guest_name, guest_phone, people, customer_id, notes, created_by)
    values
      (v_company, v_branch, v_number, v_room.id, v_rate.id, v_rate.name, v_rate.kind, v_noches,
       case when v_rate.kind = 'hours' then v_rate.hours end, v_llega, v_sale, v_precio, v_precios,
       v_nombre, nullif(btrim(v->>'guest_phone'), ''), v_people, v_cliente, nullif(btrim(v->>'notes'), ''), auth.uid())
    returning * into v_res;
  elsif v_cambia then
    update public.hotel_reservations
       set room_id = v_room.id, rate_id = v_rate.id, rate_name = v_rate.name, kind = v_rate.kind, nights = v_noches,
           hours = case when v_rate.kind = 'hours' then v_rate.hours end, arrives_at = v_llega, departs_at = v_sale,
           unit_price = v_precio, night_prices = v_precios,
           guest_name = v_nombre, guest_phone = nullif(btrim(v->>'guest_phone'), ''),
           people = v_people, customer_id = v_cliente, notes = nullif(btrim(v->>'notes'), ''), updated_at = now()
     where id = p_id
    returning * into v_res;
  else
    update public.hotel_reservations
       set guest_name = v_nombre, guest_phone = nullif(btrim(v->>'guest_phone'), ''), people = v_people,
           customer_id = v_cliente, notes = nullif(btrim(v->>'notes'), ''), updated_at = now()
     where id = p_id
    returning * into v_res;
  end if;

  -- El depósito. Al reservar, el que pide la sucursal si no dicen otro (`deposit`; null es ninguno). Al
  -- editar, el que digan, y sin decir nada, el mismo: se vuelve a poner porque la tarifa o lo que vale
  -- la habitación pudieron cambiar. Uno ya cobrado no cambia: está en su venta.
  if public._hotel_deposito_cobrado(v_res.id) <= 0 then
    v_res := public._hotel_poner_deposito(v_res.id, case
      when v ? 'deposit' then nullif(v->>'deposit', '')::numeric
      when p_id is not null then v_res.deposit_amount
      when v_set.deposit_mode = 'first_night' then nullif(v_res.unit_price, 0)
      when v_set.deposit_mode = 'percent' then
        nullif(round(public._hotel_valor_reserva(v_res) * v_set.deposit_percent / 100, 2), 0)
    end);
  end if;
  return v_res;
end;
$function$$def$, chr(13), '');
end;
$parche$;

do $parche$
begin
  execute replace($def$CREATE OR REPLACE FUNCTION public.hotel_entrada_de_reserva(p_id uuid, p_guest jsonb, p_customer_id uuid, p_notes text)
 RETURNS public.hotel_stays
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_res     public.hotel_reservations%rowtype;
  v_set     public.hotel_settings%rowtype;
  v_ahora   timestamp := now() at time zone 'America/Santo_Domingo';
  v_llega   timestamp;
  v_base    date;
  v_sale    date;
  v_hora    text;
  v_noches  int;
  v_precios numeric[];
  v_stay    public.hotel_stays%rowtype;
begin
  v_res := public._hotel_tomar_reserva(p_id, 'create');
  v_set := public._hotel_ajustes(v_res.branch_id);
  v_llega := v_res.arrives_at at time zone 'America/Santo_Domingo';

  if v_res.kind = 'night' then
    v_base := v_ahora::date - case when v_ahora::time < v_set.night_cutoff then 1 else 0 end;
    v_sale := (v_res.departs_at at time zone 'America/Santo_Domingo')::date;
    if v_base < v_llega::date then
      raise exception 'Esta reserva es para el %', public._hotel_fecha(v_llega::date);
    end if;
    if v_base >= v_sale then
      raise exception 'Esta reserva ya pasó.';
    end if;
    v_noches := v_sale - v_base;
  else
    if now() < v_res.arrives_at - make_interval(mins => v_set.grace_minutes) then
      if v_ahora::date = v_llega::date then
        v_hora := public._hotel_hora(v_res.arrives_at);
        raise exception 'Esta reserva es para % %', case when v_hora like '1:%' then 'la' else 'las' end, v_hora;
      end if;
      raise exception 'Esta reserva es para el %', public._hotel_fecha(v_llega::date);
    end if;
    if now() >= v_res.departs_at then
      raise exception 'Esta reserva ya pasó.';
    end if;
  end if;

  -- Primero la habitación, en el mismo orden que una entrada sin reserva (`hotel_dar_entrada`):
  -- si no, la otra espera el apartado que esta suelta y esta espera la habitación de la otra.
  perform 1 from public.hotel_rooms where id = v_res.room_id for update;
  -- La reserva suelta su apartado antes de que la estadía tome el suyo.
  update public.hotel_reservations set status = 'checked_in', updated_at = now() where id = p_id;
  v_stay := public.hotel_dar_entrada(v_res.branch_id, v_res.room_id, v_res.rate_id, v_noches,
                                     p_guest, coalesce(p_customer_id, v_res.customer_id), p_notes);
  -- Los precios congelados al reservar, en vez de los de hoy. La forma es la de la estadía: una
  -- tarifa que era por noche pudo pasar a ser por horas.
  if v_stay.kind = 'night' then
    -- Sin los de cada noche, todas al precio de la reserva. De ellos, los de las noches que quedan.
    v_precios := coalesce(v_res.night_prices, array_fill(v_res.unit_price, array[v_res.nights]));
    v_precios := v_precios[v_res.nights - v_noches + 1:];
    delete from public.hotel_charges where stay_id = v_stay.id and kind = 'lodging';
    update public.hotel_stays set unit_price = v_precios[1] where id = v_stay.id;
    perform public._hotel_cargar_noches(v_stay.id, v_stay.checked_in_at, v_precios);
  else
    update public.hotel_stays set unit_price = v_res.unit_price where id = v_stay.id;
    update public.hotel_charges set unit_price = v_res.unit_price
     where stay_id = v_stay.id and kind = 'lodging' and status = 'active';
  end if;
  perform public._hotel_exigir_total(public._hotel_valor(v_stay.id));
  -- El depósito cobrado pasa a la cuenta, donde paga las noches; el que nadie pagó se quita.
  perform public._hotel_soltar_deposito(p_id);
  update public.hotel_charges set stay_id = v_stay.id where reservation_id = p_id and status = 'active';
  update public.hotel_reservations set stay_id = v_stay.id where id = p_id;

  select * into v_stay from public.hotel_stays where id = v_stay.id;
  return v_stay;
end;
$function$$def$, chr(13), '');
end;
$parche$;

do $parche$
begin
  execute replace($def$CREATE OR REPLACE FUNCTION public.hotel_cancelar_reserva(p_id uuid, p_reason text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_reason text := nullif(btrim(p_reason), '');
begin
  perform public._hotel_tomar_reserva(p_id, 'edit');
  if v_reason is null then
    raise exception 'Escribe el motivo.';
  end if;
  update public.hotel_reservations
     set status = 'cancelled', closed_reason = v_reason, closed_at = now(), closed_by = auth.uid(), updated_at = now()
   where id = p_id;
  perform public._hotel_soltar_deposito(p_id);
end;
$function$$def$, chr(13), '');
end;
$parche$;

do $parche$
begin
  execute replace($def$CREATE OR REPLACE FUNCTION public.hotel_no_llego(p_id uuid, p_reason text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_res public.hotel_reservations%rowtype;
begin
  v_res := public._hotel_tomar_reserva(p_id, 'edit');
  if now() < v_res.arrives_at then
    raise exception 'Todavía no es la hora de llegada.';
  end if;
  update public.hotel_reservations
     set status = 'no_show', closed_reason = nullif(btrim(p_reason), ''), closed_at = now(), closed_by = auth.uid(),
         updated_at = now()
   where id = p_id;
  perform public._hotel_soltar_deposito(p_id);
end;
$function$$def$, chr(13), '');
end;
$parche$;

-- -----------------------------------------------------------------------------
-- 6. RPC: ver, cambiar y cobrar el depósito
-- -----------------------------------------------------------------------------

-- El depósito de la reserva: `{ amount, billed, credit, due, sale: { id, ncf, fecha } | null }`. `amount`
-- es lo que se pidió (null, no se pidió); `billed`, lo cobrado sin lo devuelto; `due`, lo que falta, solo
-- mientras la reserva está confirmada. `credit` es la parte de `billed` que se vendió a crédito o
-- financiada: cuenta como cobrada, pero el cliente no ha terminado de pagar esa factura (al saldarla, la
-- venta pasa a 'paid'). `sale` es la primera venta viva que lo cobró, y antes una pagada que una a crédito.
create or replace function public.hotel_deposito(p_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_res     public.hotel_reservations%rowtype;
  v_cobrado numeric;
  v_credito numeric;
  v_venta   jsonb;
begin
  select * into v_res from public.hotel_reservations where id = p_id;
  if not found or not public.hotel_ve_estadias(v_res.branch_id, v_res.company_id) then
    raise exception 'Reserva no encontrada.';
  end if;
  v_cobrado := public._hotel_deposito_cobrado(p_id);
  select coalesce(sum(round((i.quantity - i.returned_quantity) * coalesce(i.custom_price, i.price), 2)) filter (where s.payment_status <> 'paid'), 0),
         (array_agg(jsonb_build_object('id', s.id, 'ncf', s.ncf, 'fecha', s.created_at)
                    order by s.payment_status <> 'paid', s.created_at, s.id))[1]
    into v_credito, v_venta
    from public.hotel_charges c
    join public.sale_items i on i.hotel_charge_id = c.id
    join public.sales s on s.id = i.sale_id
   where c.reservation_id = p_id and c.status = 'active' and s.cancelled_at is null and i.quantity > i.returned_quantity;
  return jsonb_build_object(
    'amount', v_res.deposit_amount,
    'billed', v_cobrado,
    'credit', v_credito,
    'due', case when v_res.status = 'confirmed' then greatest(coalesce(v_res.deposit_amount, 0) - v_cobrado, 0) else 0 end,
    'sale', v_venta);
end;
$$;

-- Otro monto, o ninguno (null), mientras no esté cobrado.
create or replace function public.hotel_fijar_deposito(p_id uuid, p_amount numeric)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  perform public._hotel_tomar_reserva(p_id, 'edit');
  if public._hotel_deposito_cobrado(p_id) > 0 then
    raise exception 'El depósito ya se cobró. Para cambiarlo, anula su venta.';
  end if;
  perform public._hotel_poner_deposito(p_id, p_amount);
end;
$$;

-- Apunta la línea que se va a cobrar y la devuelve para el carrito, con la forma de `pending` en la
-- cuenta de una estadía. Si se devolvió una parte, la línea es por lo que falta y dice «resto». El tope
-- se mira otra vez: mientras estuvo cobrado, la reserva pudo pasar a un día más barato y después anularse
-- su venta. Se sale del paso bajándolo (`hotel_fijar_deposito`).
create or replace function public.hotel_preparar_deposito(p_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_res    public.hotel_reservations%rowtype;
  v_lineas jsonb;
begin
  v_res := public._hotel_tomar_reserva(p_id, 'edit');
  select jsonb_agg(jsonb_build_object(
           'chargeId', c.id, 'kind', c.kind, 'productId', c.product_id,
           'name', c.name || case when f.falta < c.unit_price then ', resto' else '' end,
           'quantity', 1, 'unitPrice', f.falta, 'itbis', p.itbis))
    into v_lineas
    from public.hotel_charges c
    join public.products p on p.id = c.product_id
    cross join lateral (select c.unit_price - public._hotel_cobrado(c.id) as falta) f
   where c.reservation_id = p_id and c.status = 'active' and f.falta > 0;
  if v_lineas is null then
    raise exception 'Esta reserva no tiene depósito por cobrar.';
  end if;
  perform public._hotel_exigir_tope_deposito(v_res, v_res.deposit_amount);
  update public.hotel_reservations set charging = v_lineas where id = p_id;
  return v_lineas;
end;
$$;

revoke all on function public.hotel_deposito(uuid) from public, anon, authenticated;
revoke all on function public.hotel_fijar_deposito(uuid, numeric) from public, anon, authenticated;
revoke all on function public.hotel_preparar_deposito(uuid) from public, anon, authenticated;
grant execute on function public.hotel_deposito(uuid) to authenticated, service_role;
grant execute on function public.hotel_fijar_deposito(uuid, numeric) to authenticated, service_role;
grant execute on function public.hotel_preparar_deposito(uuid) to authenticated, service_role;

-- -----------------------------------------------------------------------------
-- 7. Huellas después: las once rehechas y las que no cambian
-- -----------------------------------------------------------------------------
do $$
declare
  v_malas text;
begin
  select string_agg(format('%s (md5 %s)', t.firma, md5(pg_get_functiondef(t.firma::regprocedure))), ', ') into v_malas
    from (values
      ('public._hotel_ajustes(uuid)', 'da299c275eb5e5fc7ea869cba39410b5'),
      ('public._hotel_valor(uuid)', 'e3ae6e46f83d7cf65dde574fb1eb64cd'),
      ('public._hotel_cargos(uuid)', 'f1c03a6eb748c8f351647ec2d366b8cc'),
      ('public._hotel_lineas(uuid)', '6c321d7cc2cf76fda3671c3d7bb8c628'),
      ('public.hotel_saldos(uuid)', '3209493141abc669c6f801bcd463d9df'),
      ('public.hotel_vincular_venta(uuid)', '6fa9a24334b5287e2ed3a4ae34b9819d'),
      ('public.hotel_devolucion()', '0d7a65bbb2695b7f49786002737ac0e8'),
      ('public._hotel_guardar_reserva(uuid, jsonb)', '1c72eeb4172485361ce6ef458795a565'),
      ('public.hotel_entrada_de_reserva(uuid, jsonb, uuid, text)', 'd26c03f0fbeb42e957bc46b4e1fa6f01'),
      ('public.hotel_cancelar_reserva(uuid, text)', '48703bbaf29682f65de41825b980f194'),
      ('public.hotel_no_llego(uuid, text)', '82936b58c8f96d14900fab352e43a10d'),
      ('public._hotel_correr(uuid)', '2250f9bcd2f2c5119293b17487132d45'),
      ('public.create_sale_with_items(jsonb, jsonb)', '242383f31d051c38bc0fd5a17293c51e'),
      ('public.decrement_product_stock_for_sale_item()', 'f54ce4ed07a5c2b2675d36b18560304e')
    ) t(firma, huella)
   where md5(pg_get_functiondef(t.firma::regprocedure)) <> t.huella;
  if v_malas is not null then
    raise exception 'No quedaron como se esperaba: %.', v_malas;
  end if;
end;
$$;
