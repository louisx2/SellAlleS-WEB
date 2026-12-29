set local lock_timeout = '5s';

-- =============================================================================
-- Comprobante de Compras (2/3): nace con la venta, y resolver los pendientes.
-- Diseño: docs/superpowers/specs/2026-12-29-comprobante-de-compras-design.md
--
-- `create_sale_with_items` no se toca: ya llama a `trade_in_registrar` al final. Nada de
-- lo fiscal hace fallar la venta: si falta algo, el comprobante queda pendiente.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. Funciones que se rehacen, desde su definición VIVA
-- -----------------------------------------------------------------------------
-- Si alguna cambió desde que se escribió esto, la migración se detiene.
do $$
declare
  f     record;
  v_def text;
begin
  for f in select * from (values
    ('public.trade_in_registrar(uuid, jsonb)', 'f9a74e7f01f25fa803f8a142c73112cc', null, null),
    ('public.assign_ncf(uuid, text)', '9628026fbcec523c96cdac50404be87a',
      $a$      when 'gubernamental'    then 'E45'
$a$, $n$      when 'gubernamental'    then 'E45'
      when 'compras'          then 'E41'
$n$),
    ('public.ncf_tipo_label(text)', '27933496837125fda190851a0c5c0a7d',
      $a$    when 'nota_debito'      then 'Nota de Débito (B03)'
$a$, $n$    when 'nota_debito'      then 'Nota de Débito (B03)'
    when 'compras'          then 'Comprobante de Compras (B11)'
$n$)
  ) x(firma, huella, viejo, nuevo) loop
    v_def := replace(pg_get_functiondef(f.firma::regprocedure), E'\r', '');
    if md5(v_def) <> f.huella then
      raise exception '% cambió en la base: compárala antes de aplicar esta migración.', f.firma;
    end if;
    if f.viejo is not null then
      if (length(v_def) - length(replace(v_def, f.viejo, ''))) <> length(f.viejo) then
        raise exception '% no tiene una sola vez: %', f.firma, f.viejo;
      end if;
      execute replace(v_def, f.viejo, f.nuevo);
    end if;
  end loop;
end $$;

-- -----------------------------------------------------------------------------
-- 2. Quién lleva comprobante
-- -----------------------------------------------------------------------------
-- Con la última respuesta guardada de la DGII, no con lo que mande la pantalla. Los
-- plazos son los de la consulta de RNC (30 días y 1 día) más una hora de margen, para
-- que lo que la pantalla acaba de ver siga valiendo al cobrar.
--   no_aplica: la empresa no emite comprobantes · contribuyente: le toca dar su factura
--   no_registrado: lleva comprobante de compras · sin_respuesta: no se sabe todavía
create function public.compra_situacion(p_company uuid, p_documento text)
returns text language plpgsql stable security definer set search_path to 'public'
as $$
declare
  d text := regexp_replace(coalesce(p_documento, ''), '\D', '', 'g');
  v public.dgii_contribuyentes%rowtype;
begin
  if not coalesce((select is_formalized from public.companies where id = p_company), false) then
    return 'no_aplica';
  end if;
  if length(d) = 9 then
    return 'contribuyente'; -- un RNC
  end if;
  select * into v from public.dgii_contribuyentes where rnc = d;
  if v.encontrado and v.consultado_at > now() - interval '30 days 1 hour' then
    return 'contribuyente';
  elsif v.encontrado = false and v.consultado_at > now() - interval '25 hours' then
    return 'no_registrado';
  end if;
  return 'sin_respuesta';
end $$;

-- La regla para esa persona; null = no se le aplica nada. Sin respuesta de la DGII no se
-- le descuenta: podría resultar que no correspondía. Es `reglaQueAplica` de
-- src/lib/comprobante-compra.ts.
create function public._compra_regla_que_aplica(p_regla text, p_situacion text)
returns text language sql immutable set search_path to 'public'
as $$
  select case p_situacion
    when 'no_registrado' then p_regla
    when 'sin_respuesta' then case p_regla when 'descuento' then 'empresa' else p_regla end
  end;
$$;

-- -----------------------------------------------------------------------------
-- 3. Emitir
-- -----------------------------------------------------------------------------
-- El siguiente e-NCF. Uno ya usado se salta (anotado como emitido fuera, o rechazado y
-- reemitido, que solo queda en la cola): repetirlo tumbaría la venta. Sin números, el error de assign_ncf.
create function public._compra_numero(p_company uuid, p_kind text)
returns text language plpgsql security definer set search_path to 'public'
as $$
declare v_ncf text;
begin
  loop
    v_ncf := public.assign_ncf(p_company, case p_kind when 'nota' then 'nota_credito' else 'compras' end);
    exit when v_ncf is null
      or not (exists (select 1 from public.purchase_receipts where company_id = p_company and ncf = v_ncf)
              or exists (select 1 from public.ecf_documentos where company_id = p_company and encf = v_ncf));
  end loop;
  return v_ncf;
end $$;

-- Lo pone en la cola de envío. Devuelve el documento.
create function public._compra_encolar(p_id uuid, p_encf text)
returns uuid language sql security definer set search_path to 'public'
as $$
  insert into public.ecf_documentos (company_id, branch_id, purchase_receipt_id, tipo_ecf, encf, ambiente, estado)
  select p.company_id, p.branch_id, p.id, substr(p_encf, 2, 2)::smallint, p_encf, c.ambiente, 'por_enviar'
    from public.purchase_receipts p
    join public.ecf_config c on c.company_id = p.company_id
   where p.id = p_id
  returning id;
$$;

-- Le da número y lo pone en la cola. Si falta algo, lo deja pendiente con su motivo.
-- Quien la llama ya tiene la fila bloqueada: así no se gastan dos números.
create function public._compra_emitir(p_id uuid)
returns void language plpgsql security definer set search_path to 'public'
as $$
declare
  v        public.purchase_receipts%rowtype;
  v_ncf    text;
  v_motivo text;
begin
  select * into v from public.purchase_receipts where id = p_id;
  if not public.ecf_activa(v.company_id) then
    v_motivo := 'sin_ecf';
  else
    begin
      v_ncf := public._compra_numero(v.company_id, v.kind);
    exception when raise_exception then
      v_motivo := 'sin_numeros';
    end;
  end if;

  if v_ncf is null then
    update public.purchase_receipts
       set status = 'pendiente', motivo = coalesce(v_motivo, 'sin_numeros'), updated_at = now()
     where id = p_id;
    return;
  end if;

  update public.purchase_receipts
     set status = 'emitido', motivo = null, ncf = v_ncf, issued_on = public.company_today(v.company_id), updated_at = now()
   where id = p_id;
  perform public._compra_encolar(p_id, v_ncf);
end $$;

-- El comprobante de los artículos de una venta recién hecha.
create function public._compra_crear(p_sale_id uuid, p_situacion text, p_regla text)
returns void language plpgsql security definer set search_path to 'public'
as $$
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
     base, itbis, itbis_retenido, total, status, motivo, operated_on, created_by, created_by_name)
  select v_sale.company_id, v_sale.branch_id, v_sale.id, v_sale.customer_id,
         min(t.customer_document), min(t.customer_name), p_regla,
         jsonb_agg(jsonb_build_object('trade_in_id', t.id, 'nombre', concat_ws(' - ', t.name, t.identifier),
                                      'acordado', t.agreed_value, 'base', c.base, 'itbis', c.itbis) order by t.position),
         sum(c.base), sum(c.itbis), sum(c.itbis), sum(c.base + c.itbis),
         case when p_regla is null then 'no_corresponde' else 'pendiente' end,
         case when p_regla is null then null when p_situacion = 'sin_respuesta' then 'dgii' else 'sin_numeros' end,
         (v_sale.created_at at time zone coalesce(nullif(btrim((select timezone from public.companies where id = v_sale.company_id)), ''),
                                                  'America/Santo_Domingo'))::date,
         auth.uid(), (select name from public.profiles where id = auth.uid())
    from public.trade_ins t
    left join public.trade_in_types tt on tt.id = t.type_id
    cross join lateral public.compra_calcular(t.agreed_value, coalesce(p_regla, 'sin_itbis'), coalesce(tt.itbis_exempt, false)) c
   where t.sale_id = v_sale.id
  returning id into v_id;
  update public.trade_ins set purchase_receipt_id = v_id where sale_id = v_sale.id;

  if p_situacion = 'no_registrado' then
    perform public._compra_emitir(v_id);
  end if;
end $$;

-- -----------------------------------------------------------------------------
-- 4. Recibir el artículo
-- -----------------------------------------------------------------------------
create or replace function public.trade_in_registrar(p_sale_id uuid, p_items jsonb)
returns void language plpgsql security definer set search_path to 'public'
as $$
declare
  v_sale       public.sales%rowtype;
  v_cliente    public.customers%rowtype;
  v_item       record;
  v_tipo       public.trade_in_types%rowtype;
  v_quien      text := (select name from public.profiles where id = auth.uid());
  v_situacion  text;
  v_regla      text;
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
    v_reconocido := case when v_regla is null then v_acordado
      else (select c.reconocido from public.compra_calcular(v_acordado, v_regla, v_tipo.itbis_exempt) c) end;
    if (v_item.j->>'value')::numeric is distinct from v_reconocido then
      raise exception 'El cálculo del ITBIS cambió. Cierra el cobro y vuelve a abrirlo.';
    end if;
    insert into public.trade_ins
      (company_id, branch_id, sale_id, customer_id, type_id, type_name, name, identifier, condition,
       data, value, agreed_value, customer_document, customer_name, notes, position, created_by, created_by_name)
    values
      (v_sale.company_id, v_sale.branch_id, v_sale.id, v_sale.customer_id, v_tipo.id, coalesce(v_tipo.name, 'General'),
       btrim(v_item.j->>'name'), nullif(btrim(v_item.j->>'identifier'), ''), nullif(btrim(v_item.j->>'condition'), ''),
       case when jsonb_typeof(v_item.j->'data') = 'object' then v_item.j->'data' else '{}'::jsonb end,
       v_reconocido, v_acordado, regexp_replace(v_cliente.rnc, '\D', '', 'g'),
       coalesce(nullif(btrim(v_cliente.name), ''), 'Cliente'),
       nullif(btrim(v_item.j->>'notes'), ''), v_item.n, auth.uid(), v_quien);
  end loop;

  perform public._compra_crear(v_sale.id, v_situacion, v_regla);
end $$;

-- Lo recibido antes de esto se reconoció por lo acordado.
update public.trade_ins set agreed_value = value where agreed_value is null;
alter table public.trade_ins alter column agreed_value set not null;

-- -----------------------------------------------------------------------------
-- 5. Los pendientes
-- -----------------------------------------------------------------------------
-- El comprobante pendiente, bloqueado, si quien pregunta puede resolverlo.
create function public._compra_pendiente(p_id uuid)
returns public.purchase_receipts language plpgsql security definer set search_path to 'public'
as $$
declare v public.purchase_receipts%rowtype;
begin
  select * into v from public.purchase_receipts where id = p_id for update;
  if not found or (v.company_id is distinct from public.current_company_id() and not public.is_super_admin()) then
    raise exception 'Comprobante no encontrado.';
  end if;
  if not public.trade_in_tiene_permiso(v.branch_id, 'edit') then
    raise exception 'Tu rol no permite resolver comprobantes de compra.';
  end if;
  if v.status <> 'pendiente' then
    raise exception 'Este comprobante ya no está pendiente.';
  end if;
  if v.motivo = 'espera_original' then
    raise exception 'La nota de crédito sale sola cuando la DGII acepte el comprobante que modifica.';
  end if;
  return v;
end $$;

-- «Volver a consultar» y «Emitir». Devuelve el estado en que quedó.
create function public.compra_resolver(p_id uuid)
returns text language plpgsql security definer set search_path to 'public'
as $$
declare
  v           public.purchase_receipts := public._compra_pendiente(p_id);
  v_situacion text;
begin
  if v.motivo = 'externo' then
    raise exception 'Anota el número de la nota de crédito que hiciste fuera.';
  end if;
  if v.motivo = 'dgii' then
    v_situacion := public.compra_situacion(v.company_id, v.document);
    if v_situacion = 'contribuyente' then
      -- Le tocaba dar su factura: no lleva comprobante ni ITBIS.
      update public.purchase_receipts
         set status = 'no_corresponde', motivo = null, rule = null, updated_at = now(),
             base = x.acordado, itbis = 0, itbis_retenido = 0, total = x.acordado, lines = x.lineas
        from (select sum((l->>'acordado')::numeric) as acordado,
                     jsonb_agg(l || jsonb_build_object('base', l->'acordado', 'itbis', 0) order by n) as lineas
                from jsonb_array_elements(v.lines) with ordinality e(l, n)) x
       where id = p_id;
      return 'no_corresponde';
    elsif v_situacion <> 'no_registrado' then
      return 'pendiente';
    end if;
  end if;
  perform public._compra_emitir(p_id);
  return (select status from public.purchase_receipts where id = p_id);
end $$;

-- «Ya lo emití fuera»: el número y la fecha con que se emitió.
create function public.compra_anotar(p_id uuid, p_ncf text, p_fecha date)
returns void language plpgsql security definer set search_path to 'public'
as $$
declare
  v     public.purchase_receipts := public._compra_pendiente(p_id);
  v_ncf text := upper(btrim(coalesce(p_ncf, '')));
  v_pre text := case v.kind when 'nota' then 'E34' else 'E41' end;
begin
  if v_ncf !~ ('^' || v_pre || '\d{10}$') then
    raise exception 'Escribe el número completo: % y 10 dígitos.', v_pre;
  end if;
  if p_fecha is null or p_fecha < v.operated_on or p_fecha > public.company_today(v.company_id) then
    raise exception 'La fecha del comprobante va entre el % y hoy.', to_char(v.operated_on, 'DD/MM/YYYY');
  end if;
  if exists (select 1 from public.purchase_receipts where company_id = v.company_id and ncf = v_ncf)
     or exists (select 1 from public.ecf_documentos where company_id = v.company_id and encf = v_ncf) then
    raise exception 'Ese número ya está en otro comprobante.';
  end if;
  update public.purchase_receipts
     set status = 'externo', motivo = null, ncf = v_ncf, issued_on = p_fecha, updated_at = now()
   where id = p_id;
end $$;

revoke all on function public.compra_situacion(uuid, text), public._compra_regla_que_aplica(text, text),
  public._compra_numero(uuid, text), public._compra_encolar(uuid, text),
  public._compra_emitir(uuid), public._compra_crear(uuid, text, text), public._compra_pendiente(uuid),
  public.compra_resolver(uuid), public.compra_anotar(uuid, text, date)
  from public, anon, authenticated;
grant execute on function public.compra_situacion(uuid, text), public._compra_regla_que_aplica(text, text),
  public._compra_numero(uuid, text), public._compra_encolar(uuid, text),
  public._compra_emitir(uuid), public._compra_crear(uuid, text, text), public._compra_pendiente(uuid) to service_role;
grant execute on function public.compra_resolver(uuid), public.compra_anotar(uuid, text, date) to authenticated, service_role;
