set local lock_timeout = '5s';

-- =============================================================================
-- El ISR de los vehículos que se reciben como parte de pago.
-- Diseño: docs/superpowers/specs/2026-12-29-comprobante-de-compras-2-design.md
--
-- La empresa que retiene ISR retiene 3 % al recibir un vehículo de una persona sin RNC, igual que
-- cuando lo compra desde Gastos (concepto `matricula`). Cada empresa elige de dónde sale:
--   empresa     lo pone ella, y al cliente se le reconoce lo acordado (de fábrica);
--   descuento   sale de lo acordado;
--   no_retener  no lo aplica a lo recibido.
-- Es vehículo lo que se recibe con un tipo de artículo marcado así.
-- =============================================================================

do $$
declare f record;
begin
  for f in select * from (values
    ('public.trade_in_registrar(uuid, jsonb)', '00cebea2df37528fd12c7d02f26ae471'),
    ('public._compra_crear(uuid, text, text)', 'd185a9a7d6578de6459cdb92c6e246c1'),
    ('public.trade_in_poner_en_venta(uuid, jsonb)', '10b27c075231d44e58871313374f0fb2')
  ) x(firma, huella) loop
    if md5(replace(pg_get_functiondef(f.firma::regprocedure), E'\r', '')) <> f.huella then
      raise exception '% cambió en la base: compárala antes de aplicar esta migración.', f.firma;
    end if;
  end loop;
end $$;

-- -----------------------------------------------------------------------------
-- 1. Tablas
-- -----------------------------------------------------------------------------
alter table public.purchase_tax_rules
  add column isr_recibido text check (isr_recibido in ('empresa', 'descuento', 'no_retener')),
  drop constraint purchase_tax_rules_un_ajuste_check,
  add constraint purchase_tax_rules_un_ajuste_check check (num_nonnulls(rule, retiene_isr, isr_recibido) = 1);

-- De `agreed_value - value`, la parte que es ISR; el resto es ITBIS. 0 si lo puso la empresa.
alter table public.trade_ins
  add column isr_descontado numeric(12,2) not null default 0 check (isr_descontado >= 0);

-- -----------------------------------------------------------------------------
-- 2. Cuentas y ajuste
-- -----------------------------------------------------------------------------
create function public.compra_isr_recibido(p_company uuid)
returns text language sql stable security definer set search_path to 'public'
as $$
  select coalesce((select r.isr_recibido from public.purchase_tax_rules r
                    where r.company_id = p_company and r.isr_recibido is not null order by r.created_at desc limit 1), 'empresa');
$$;

create function public.compra_guardar_isr_recibido(p_quien text, p_confirmado boolean default false)
returns void language plpgsql security definer set search_path to 'public'
as $$
declare v_company uuid := public.current_company_id();
begin
  if v_company is null or not (public.is_company_admin() or public.is_super_admin()) then
    raise exception 'Solo un administrador puede cambiar quién pone el ISR.';
  end if;
  if p_quien is null or p_quien not in ('empresa', 'descuento', 'no_retener') then
    raise exception 'El ajuste del ISR no es válido.';
  end if;
  if p_quien = 'no_retener' and p_confirmado is not true then
    raise exception 'Confirma que lo consultaste con tu contador.';
  end if;
  if public.compra_isr_recibido(v_company) = p_quien then
    return;
  end if;
  insert into public.purchase_tax_rules (company_id, isr_recibido, created_by, created_by_name)
  values (v_company, p_quien, auth.uid(), (select name from public.profiles where id = auth.uid()));
end $$;

-- Lo que se le reconoce a quien entrega un artículo, y lo que se retiene. Es `calcularRecibido` de
-- src/lib/comprobante-compra.ts: si cambias una, cambia la otra. Si el ISR lo pone la empresa, el
-- cliente recibe lo mismo que sin él, y la base sube.
create function public.compra_calcular_recibido(p_acordado numeric, p_regla text, p_exento boolean, p_tasa numeric, p_isr text,
                                                out base numeric, out itbis numeric, out isr numeric, out reconocido numeric)
language plpgsql immutable set search_path to 'public'
as $$
declare
  v_tasa  numeric := case when p_isr = 'no_retener' then 0 else p_tasa end;
  v_asume boolean := p_isr = 'empresa' and v_tasa > 0;
begin
  select p.base, p.itbis, p.isr, p.neto into base, itbis, isr, reconocido
    from public.compra_calcular_pago(
      case when v_asume then (public.compra_calcular(p_acordado, p_regla, p_exento)).reconocido else p_acordado end,
      p_regla, p_exento, v_tasa, v_asume) p;
end $$;

-- -----------------------------------------------------------------------------
-- 3. Recibir y poner en venta. Parten de la definición viva; solo cambia lo del ISR.
-- -----------------------------------------------------------------------------
drop function public._compra_crear(uuid, text, text);
CREATE FUNCTION public._compra_crear(p_sale_id uuid, p_situacion text, p_regla text, p_isr text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_sale  public.sales%rowtype;
  v_id    uuid;
begin
  if p_situacion = 'no_aplica' then
    return;
  end if;
  select * into v_sale from public.sales where id = p_sale_id;

  insert into public.purchase_receipts
    (company_id, branch_id, sale_id, customer_id, document, customer_name, rule, lines,
     concept, isr_rate, base, itbis, itbis_retenido, isr_retenido, total, status, motivo, operated_on, created_by, created_by_name)
  select v_sale.company_id, v_sale.branch_id, v_sale.id, v_sale.customer_id,
         min(t.customer_document), min(t.customer_name), p_regla,
         jsonb_agg(jsonb_build_object('trade_in_id', t.id, 'nombre', concat_ws(' - ', t.name, t.identifier),
                                      'acordado', t.agreed_value, 'base', c.base, 'itbis', c.itbis, 'isr', c.isr) order by t.position),
         -- Con un vehículo entre lo recibido, todo el comprobante es de `matricula`; el ISR, solo el suyo.
         case when sum(c.isr) > 0 then 'matricula' else 'bien' end,
         case when sum(c.isr) > 0 then public.compra_tasa_isr('matricula') else 0 end,
         sum(c.base), sum(c.itbis), sum(c.itbis), sum(c.isr), sum(c.base + c.itbis),
         case when p_regla is null then 'no_corresponde' else 'pendiente' end,
         case when p_regla is null then null when p_situacion = 'sin_respuesta' then 'dgii' else 'sin_numeros' end,
         (v_sale.created_at at time zone coalesce(nullif(btrim((select timezone from public.companies where id = v_sale.company_id)), ''),
                                                  'America/Santo_Domingo'))::date,
         auth.uid(), (select name from public.profiles where id = auth.uid())
    from public.trade_ins t
    left join public.trade_in_types tt on tt.id = t.type_id
    cross join lateral public.compra_calcular_recibido(t.agreed_value, coalesce(p_regla, 'sin_itbis'), tt.itbis_exempt,
      public.compra_tasa_isr(case when tt.is_vehicle then 'matricula' else 'bien' end), coalesce(p_isr, 'no_retener')) c
   where t.sale_id = v_sale.id
  returning id into v_id;
  update public.trade_ins set purchase_receipt_id = v_id where sale_id = v_sale.id;

  if p_situacion = 'no_registrado' then
    perform public._compra_emitir(v_id);
  end if;
end $function$;

CREATE OR REPLACE FUNCTION public.trade_in_registrar(p_sale_id uuid, p_items jsonb)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_sale       public.sales%rowtype;
  v_cliente    public.customers%rowtype;
  v_item       record;
  v_tipo       public.trade_in_types%rowtype;
  v_quien      text := (select name from public.profiles where id = auth.uid());
  v_situacion  text;
  v_regla      text;
  v_isr        text;
  v_isr_menos  numeric;
  v_acordado   numeric;
  v_reconocido numeric;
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
  -- La cédula es la constancia de quién lo entregó, emita o no comprobantes la empresa.
  select * into v_cliente from public.customers where id = v_sale.customer_id and company_id = v_sale.company_id;
  if not public.documento_valido(v_cliente.rnc) then
    raise exception 'Falta la cédula de quien entrega el artículo. Complétala en la ficha del cliente.';
  end if;
  if public.trade_in_sumar(p_items) <> v_sale.trade_in_total
     or exists (select 1 from public.trade_ins where sale_id = v_sale.id) then
    raise exception 'Los artículos recibidos no corresponden a esta venta.';
  end if;

  v_situacion := public.compra_situacion(v_sale.company_id, v_cliente.rnc);
  v_regla := public._compra_regla_que_aplica(public.compra_regla(v_sale.company_id), v_situacion);
  v_isr := case when public.compra_retiene_isr(v_sale.company_id)
    then public._compra_regla_que_aplica(public.compra_isr_recibido(v_sale.company_id), v_situacion) end;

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
    -- Una versión vieja de la app manda solo `value`: ahí lo acordado es lo reconocido.
    v_acordado := coalesce((v_item.j->>'agreed_value')::numeric, (v_item.j->>'value')::numeric);
    if v_acordado <> round(v_acordado, 2) then
      raise exception 'El valor del artículo recibido lleva hasta dos decimales.';
    end if;
    v_reconocido := v_acordado;
    v_isr_menos := 0;
    if v_regla is not null then
      select c.reconocido, case when v_isr = 'descuento' then c.isr else 0 end into v_reconocido, v_isr_menos
        from public.compra_calcular_recibido(v_acordado, v_regla, v_tipo.itbis_exempt,
          public.compra_tasa_isr(case when v_tipo.is_vehicle then 'matricula' else 'bien' end), coalesce(v_isr, 'no_retener')) c;
    end if;
    if (v_item.j->>'value')::numeric is distinct from v_reconocido then
      raise exception 'El cálculo del ITBIS cambió. Cierra el cobro y vuelve a abrirlo.';
    end if;
    insert into public.trade_ins
      (company_id, branch_id, sale_id, customer_id, type_id, type_name, name, identifier, condition,
       data, value, agreed_value, isr_descontado, customer_document, customer_name, notes, position, created_by, created_by_name)
    values
      (v_sale.company_id, v_sale.branch_id, v_sale.id, v_sale.customer_id, v_tipo.id, coalesce(v_tipo.name, 'General'),
       btrim(v_item.j->>'name'), nullif(btrim(v_item.j->>'identifier'), ''), nullif(btrim(v_item.j->>'condition'), ''),
       case when jsonb_typeof(v_item.j->'data') = 'object' then v_item.j->'data' else '{}'::jsonb end,
       v_reconocido, v_acordado, v_isr_menos, regexp_replace(v_cliente.rnc, '\D', '', 'g'),
       coalesce(nullif(btrim(v_cliente.name), ''), 'Cliente'),
       nullif(btrim(v_item.j->>'notes'), ''), v_item.n, auth.uid(), v_quien);
  end loop;

  perform public._compra_crear(v_sale.id, v_situacion, v_regla, v_isr);
end $function$;

CREATE OR REPLACE FUNCTION public.trade_in_poner_en_venta(p_id uuid, p_datos jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v          public.trade_ins%rowtype := public._trade_in_para_revisar(p_id);
  v_precio   numeric := (nullif(btrim(p_datos->>'price'), ''))::numeric;
  v_producto uuid;
  v_vehiculo uuid;
  v_cat      record;
  v_restr    text;
  v_vieja    record;
  -- Lo que le costó a la empresa: la base de su comprobante. Es más que lo reconocido si la
  -- empresa puso el ISR, o si se lo descontó al cliente para pagárselo a la DGII.
  v_costo    numeric := coalesce((select (l->>'base')::numeric from public.purchase_receipts p
                                    cross join lateral jsonb_array_elements(p.lines) l
                                   where p.id = v.purchase_receipt_id and (l->>'trade_in_id')::uuid = v.id), v.value);
begin
  if v_precio is null or v_precio <= 0 or v_precio in ('NaN', 'Infinity') then
    raise exception 'Escribe el precio de venta.';
  end if;

  if public.is_module_enabled(v.company_id, 'motoprestamos', false)
     and exists (select 1 from public.trade_in_types where id = v.type_id and is_vehicle) then
    v_producto := (nullif(p_datos->>'product_id', ''))::uuid;
    if v_producto is null or not exists (
         select 1 from public.products where id = v_producto and company_id = v.company_id
            and branch_id = v.branch_id and is_vehicle and is_active) then
      raise exception 'Elige el artículo-vehículo de esta sucursal.';
    end if;
    if btrim(coalesce(p_datos->>'chassis', '')) = '' then
      raise exception 'Escribe el chasis.';
    end if;
    -- La moto que vendió la misma tienda (o que fue garantía suya) y vuelve: su ficha vieja
    -- queda de baja con su historial, y entra una nueva. El chasis se compara como en vehicles_chassis_uq.
    select id, status, sale_id into v_vieja from public.vehicles
     where company_id = v.company_id and status in ('vendido', 'liberado')
       and upper(regexp_replace(chassis, '\s', '', 'g')) = upper(regexp_replace(p_datos->>'chassis', '\s', '', 'g'))
     for update;
    if found then
      if v_vieja.status = 'vendido' and exists (
           select 1 from public.sales where id = v_vieja.sale_id and cancelled_at is null and payment_status::text <> 'paid') then
        raise exception 'Ese vehículo lo vendió la tienda y esa venta todavía se debe. Sáldala antes de ponerlo en venta.';
      end if;
      perform set_config('motos.sistema', 'si', true);
      perform set_config('motos.nota', 'Volvió como parte de pago de otra venta.', true);
      update public.vehicles set status = 'baja' where id = v_vieja.id;
      perform set_config('motos.sistema', '', true);
      perform set_config('motos.nota', '', true);
    end if;
    begin
      insert into public.vehicles
        (company_id, branch_id, origin, product_id, condition, cost, price, chassis, brand, model, year,
         color, engine_number, plate, registration_number, notes)
      values
        (v.company_id, v.branch_id, 'inventario', v_producto, 'usado', v_costo, v_precio,
         p_datos->>'chassis', nullif(btrim(p_datos->>'brand'), ''), nullif(btrim(p_datos->>'model'), ''),
         (nullif(btrim(p_datos->>'year'), ''))::int, nullif(btrim(p_datos->>'color'), ''),
         nullif(btrim(p_datos->>'engine_number'), ''), nullif(btrim(p_datos->>'plate'), ''),
         nullif(btrim(p_datos->>'registration_number'), ''),
         concat_ws(E'\n', 'Recibido como parte de pago.',
           'Matrícula recibida: ' || case when coalesce((p_datos->>'registration_received')::boolean, false) then 'sí' else 'no' end,
           v.notes))
      returning id into v_vehiculo;
    exception when unique_violation then
      get stacked diagnostics v_restr = constraint_name;
      if v_restr = 'vehicles_chassis_uq' then
        raise exception 'Ya hay otro vehículo con ese chasis.' using errcode = '23505', hint = 'chasis_duplicado';
      end if;
      raise;
    end;
    -- La unidad guarda de qué artículo es; aquí se anota el vehículo.
    v_producto := null;
  else
    if btrim(coalesce(p_datos->>'name', '')) = '' then
      raise exception 'Escribe el nombre del artículo.';
    end if;
    if nullif(p_datos->>'category_id', '') is not null then
      select id, name into v_cat from public.product_categories
       where id = (p_datos->>'category_id')::uuid and company_id = v.company_id;
      if not found then
        raise exception 'La categoría no es válida.';
      end if;
    else
      select null::uuid as id, null::text as name into v_cat;
    end if;
    -- El código repetido lo rechaza trg_impedir_codigo_producto_repetido, con su hint.
    insert into public.products
      (company_id, branch_id, name, code, price, cost, itbis, stock, tracks_stock, category, category_id, description)
    values
      (v.company_id, v.branch_id, btrim(p_datos->>'name'), nullif(btrim(p_datos->>'code'), ''), v_precio, v_costo,
       coalesce((p_datos->>'itbis')::boolean, false), 1, true, v_cat.name, v_cat.id,
       'Recibido como parte de pago.')
    returning id into v_producto;
  end if;

  update public.trade_ins
     set status = 'for_sale', product_id = v_producto, vehicle_id = v_vehiculo, reviewed_at = now(),
         reviewed_by_name = (select name from public.profiles where id = auth.uid())
   where id = v.id;
  return jsonb_build_object('product_id', v_producto, 'vehicle_id', v_vehiculo);
end $function$;

-- -----------------------------------------------------------------------------
-- 4. Permisos
-- -----------------------------------------------------------------------------
revoke all on function public.compra_isr_recibido(uuid), public.compra_guardar_isr_recibido(text, boolean),
  public.compra_calcular_recibido(numeric, text, boolean, numeric, text), public._compra_crear(uuid, text, text, text)
  from public, anon, authenticated;
grant execute on function public.compra_isr_recibido(uuid),
  public.compra_calcular_recibido(numeric, text, boolean, numeric, text), public._compra_crear(uuid, text, text, text) to service_role;
grant execute on function public.compra_guardar_isr_recibido(text, boolean) to authenticated, service_role;
