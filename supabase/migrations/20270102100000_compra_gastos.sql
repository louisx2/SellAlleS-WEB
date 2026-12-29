set local lock_timeout = '5s';

-- =============================================================================
-- Comprobante de Compras en Gastos y Cuentas por Pagar (1/2): registrar un gasto.
-- Diseño: docs/superpowers/specs/2026-12-29-comprobante-de-compras-2-design.md
--
-- Lo que se le paga a una persona sin RNC lleva el mismo comprobante que un artículo recibido
-- (20270101100000 … 120000), y además la retención de ISR. El gasto y su comprobante se guardan
-- juntos o no se guarda ninguno; mientras el comprobante valga, el gasto se anula, no se edita.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. Tablas
-- -----------------------------------------------------------------------------
-- Las `lines` de un gasto o una factura no traen `trade_in_id`, y traen `isr`.
alter table public.purchase_receipts
  alter column sale_id drop not null,
  add column expense_id uuid references public.expenses(id) on delete cascade,
  add column supplier_invoice_id uuid references public.supplier_invoices(id) on delete cascade,
  add column concept text not null default 'bien'
    check (concept in ('bien', 'matricula', 'tecnico', 'profesional', 'alquiler')),
  -- La tasa (%) de ese día: si cambia, lo ya hecho no se mueve.
  add column isr_rate numeric(5,2) not null default 0,
  add column isr_retenido numeric(12,2) not null default 0,
  -- Códigos del 606: tipo de gasto (casilla 3) y forma de pago (23). Lo recibido en una venta
  -- es compra de mercancía (09) pagada en permuta (05).
  add column expense_type text not null default '09'
    check (expense_type in ('01', '02', '03', '04', '05', '06', '07', '08', '09', '10', '11')),
  add column payment_form text not null default '05'
    check (payment_form in ('01', '02', '03', '04', '05', '06', '07')),
  -- Hasta cuándo se paga, si es a crédito.
  add column due_on date,
  add constraint purchase_receipts_origen_check check (num_nonnulls(sale_id, expense_id, supplier_invoice_id) = 1),
  add constraint purchase_receipts_isr_check check (isr_retenido >= 0 and isr_retenido <= base);
create index purchase_receipts_expense_idx on public.purchase_receipts (expense_id) where expense_id is not null;
create index purchase_receipts_supplier_invoice_idx on public.purchase_receipts (supplier_invoice_id) where supplier_invoice_id is not null;
create unique index purchase_receipts_un_gasto on public.purchase_receipts (expense_id)
  where kind = 'compra' and status in ('pendiente', 'emitido', 'externo');
create unique index purchase_receipts_una_factura on public.purchase_receipts (supplier_invoice_id)
  where kind = 'compra' and status in ('pendiente', 'emitido', 'externo');

-- Anulado: sigue a la vista y deja de contar. Como en supplier_payments.
alter table public.expenses
  add column voided_at timestamptz, add column voided_by uuid, add column voided_by_name text, add column void_reason text;
alter table public.supplier_invoices
  add column voided_at timestamptz, add column voided_by uuid, add column voided_by_name text, add column void_reason text;

-- La misma tabla guarda los dos ajustes; cada fila es un cambio de uno de ellos.
alter table public.purchase_tax_rules
  alter column rule drop not null,
  add column retiene_isr boolean,
  add constraint purchase_tax_rules_un_ajuste_check check (num_nonnulls(rule, retiene_isr) = 1);

-- -----------------------------------------------------------------------------
-- 2. Cuentas y ajustes
-- -----------------------------------------------------------------------------
do $$
begin
  if md5(replace(pg_get_functiondef('public.compra_regla(uuid)'::regprocedure), E'\r', '')) <> 'fcba0d2d722a4730f62fdb808ad11bb4' then
    raise exception 'compra_regla cambió en la base: compárala antes de aplicar esta migración.';
  end if;
end $$;
create or replace function public.compra_regla(p_company uuid)
returns text language sql stable security definer set search_path to 'public'
as $$
  select coalesce((select r.rule from public.purchase_tax_rules r
                    where r.company_id = p_company and r.rule is not null order by r.created_at desc limit 1), 'empresa');
$$;

-- Retienen ISR las sociedades y los negocios de único dueño, no las personas físicas. De
-- fábrica, según el RNC; un negocio de único dueño usa su cédula, y por eso se puede cambiar.
create function public.compra_retiene_isr(p_company uuid)
returns boolean language sql stable security definer set search_path to 'public'
as $$
  select coalesce(
    (select r.retiene_isr from public.purchase_tax_rules r
      where r.company_id = p_company and r.retiene_isr is not null order by r.created_at desc limit 1),
    (select length(regexp_replace(coalesce(c.rnc, ''), '\D', '', 'g')) = 9 from public.companies c where c.id = p_company),
    false);
$$;

create function public.compra_guardar_isr(p_retiene boolean)
returns void language plpgsql security definer set search_path to 'public'
as $$
declare v_company uuid := public.current_company_id();
begin
  if v_company is null or not (public.is_company_admin() or public.is_super_admin()) then
    raise exception 'Solo un administrador puede cambiar la retención de ISR.';
  end if;
  if p_retiene is null then
    raise exception 'Indica si la empresa retiene ISR.';
  end if;
  if public.compra_retiene_isr(v_company) = p_retiene then
    return;
  end if;
  insert into public.purchase_tax_rules (company_id, retiene_isr, created_by, created_by_name)
  values (v_company, p_retiene, auth.uid(), (select name from public.profiles where id = auth.uid()));
end $$;

-- Ley 30-26, art. 17, y Reglamento 139-98, art. 70. Son las tasas de `CONCEPTOS` en
-- src/lib/comprobante-compra.ts: si cambias una, cambia la otra. Null = no es un concepto.
create function public.compra_tasa_isr(p_concepto text)
returns numeric language sql immutable set search_path to 'public'
as $$
  select case p_concepto when 'bien' then 0 when 'matricula' then 3 when 'tecnico' then 3
                         when 'profesional' then 15 when 'alquiler' then 15 end::numeric;
$$;

-- Cuánto se le paga a la persona (`neto`) y cuánto se retiene. `p_asumido`: ya recibió ese monto
-- completo, y lo retenido lo pone la empresa. Es una línea de `calcularPago` de
-- src/lib/comprobante-compra.ts: si cambias una, cambia la otra.
create function public.compra_calcular_pago(p_acordado numeric, p_regla text, p_exento boolean, p_tasa numeric, p_asumido boolean,
                                            out base numeric, out itbis numeric, out isr numeric, out neto numeric)
language plpgsql immutable set search_path to 'public'
as $$
declare c record;
begin
  if p_asumido then
    neto := round(p_acordado, 2);
    base := round(neto / (1 - p_tasa / 100), 2);
    isr := base - neto;
    select * into c from public.compra_calcular(base, case p_regla when 'descuento' then 'empresa' else p_regla end, p_exento);
    itbis := c.itbis;
  else
    select * into c from public.compra_calcular(p_acordado, p_regla, p_exento);
    base := c.base;
    itbis := c.itbis;
    isr := round(base * p_tasa / 100, 2);
    neto := base - isr;
  end if;
end $$;

-- El molde de trade_in_tiene_permiso, para cualquier sección.
create function public._compra_permiso(p_branch uuid, p_modulo text, p_accion text)
returns boolean language sql stable security definer set search_path to 'public'
as $$
  select public.is_company_admin() or public.is_super_admin() or exists (
    select 1
      from public.profile_branches pb
      left join public.roles r on r.id = pb.role_id
     where pb.profile_id = auth.uid()
       and pb.branch_id = p_branch
       and pb.company_id = public.current_company_id()
       and case when r.id is null then p_accion in ('view', 'create')
                else coalesce(r.permissions -> p_modulo, '[]'::jsonb) ? p_accion end
  );
$$;

-- -----------------------------------------------------------------------------
-- 3. Registrar
-- -----------------------------------------------------------------------------
-- Revisa lo que vino de la pantalla y arma el comprobante, sin guardarlo: a quien la llama le
-- falta ponerle de dónde sale. `p_lineas`: [{nombre, acordado}]. `p_total` y `p_isr` son lo que
-- mostró la pantalla: si la regla cambió mientras tanto, no se guarda.
create function public._compra_preparar(
  p_branch uuid, p_fecha date, p_documento text, p_nombre text, p_concepto text, p_lineas jsonb,
  p_exento boolean, p_asumido boolean, p_tipo_gasto text, p_forma_pago text, p_total numeric, p_isr numeric)
returns public.purchase_receipts language plpgsql security definer set search_path to 'public'
as $$
declare
  v           public.purchase_receipts;
  v_situacion text;
begin
  v.company_id := public.current_company_id();
  select b.id into v.branch_id from public.branches b where b.id = p_branch and b.company_id = v.company_id;
  if v.branch_id is null then
    raise exception 'Sucursal no válida para esta empresa.';
  end if;
  if p_fecha is null or p_fecha > public.company_today(v.company_id) then
    raise exception 'La fecha tiene que ser hoy o anterior.';
  end if;
  v.concept := p_concepto;
  v.isr_rate := public.compra_tasa_isr(p_concepto);
  if v.isr_rate is null then
    raise exception 'Elige qué fue lo que pagaste.';
  end if;
  if p_tipo_gasto is null or p_tipo_gasto !~ '^(0[1-9]|1[01])$' then
    raise exception 'Elige el tipo de gasto (Formato 606).';
  end if;
  if p_forma_pago is null or p_forma_pago !~ '^0[1-7]$' then
    raise exception 'Elige la forma de pago.';
  end if;
  if exists (select 1 from jsonb_array_elements(p_lineas) l where nullif(btrim(l->>'nombre'), '') is null) then
    raise exception 'Escribe qué fue lo que pagaste.';
  end if;
  if jsonb_array_length(p_lineas) = 0 or exists (
    select 1 from jsonb_array_elements(p_lineas) l
     where coalesce((l->>'acordado')::numeric, 0) <= 0 or (l->>'acordado')::numeric <> round((l->>'acordado')::numeric, 2)) then
    raise exception 'El monto tiene que ser mayor que cero y con hasta dos decimales.';
  end if;
  v.customer_name := btrim(coalesce(p_nombre, ''));
  if v.customer_name = '' then
    raise exception 'Escribe el nombre de la persona.';
  end if;
  if not public.documento_valido(p_documento) then
    raise exception 'Escribe una cédula válida.';
  end if;
  v.document := regexp_replace(p_documento, '\D', '', 'g');

  v_situacion := public.compra_situacion(v.company_id, v.document);
  if v_situacion = 'no_aplica' then
    raise exception 'Esta empresa no emite comprobantes fiscales.';
  elsif v_situacion = 'contribuyente' then
    raise exception 'Esta persona está registrada en la DGII: le toca darte su factura. Elige «Me dio su factura».';
  end if;
  if not public.compra_retiene_isr(v.company_id) then
    v.isr_rate := 0;
  end if;
  v.rule := public._compra_regla_que_aplica(public.compra_regla(v.company_id), v_situacion);
  if p_asumido and v.rule = 'descuento' then
    v.rule := 'empresa';
  end if;

  select jsonb_agg(jsonb_build_object('nombre', btrim(l->>'nombre'), 'acordado', l->'acordado',
                                      'base', c.base, 'itbis', c.itbis, 'isr', c.isr) order by n),
         sum(c.base), sum(c.itbis), sum(c.isr)
    into v.lines, v.base, v.itbis, v.isr_retenido
    from jsonb_array_elements(p_lineas) with ordinality e(l, n)
   cross join lateral public.compra_calcular_pago((l->>'acordado')::numeric, v.rule, coalesce(p_exento, false),
                                                  v.isr_rate, coalesce(p_asumido, false)) c;
  v.itbis_retenido := v.itbis;
  v.total := v.base + v.itbis;
  if p_total is distinct from v.total or p_isr is distinct from v.isr_retenido then
    raise exception 'El cálculo cambió. Revisa el cuadro y vuelve a guardar.';
  end if;

  v.id := gen_random_uuid();
  v.kind := 'compra';
  v.expense_type := p_tipo_gasto;
  v.payment_form := p_forma_pago;
  v.status := 'pendiente';
  v.motivo := case v_situacion when 'no_registrado' then 'sin_numeros' else 'dgii' end;
  v.operated_on := p_fecha;
  v.created_by := auth.uid();
  v.created_by_name := (select name from public.profiles where id = auth.uid());
  v.created_at := now();
  v.updated_at := now();
  return v;
end $$;

-- Lo guarda y, si la DGII ya dijo que no es contribuyente, lo emite.
create function public._compra_guardar(v public.purchase_receipts)
returns uuid language plpgsql security definer set search_path to 'public'
as $$
begin
  insert into public.purchase_receipts select (v).*;
  if v.motivo <> 'dgii' then
    perform public._compra_emitir(v.id);
  end if;
  return v.id;
end $$;

-- Un gasto a una persona sin RNC, con su comprobante. Con `p_expense_id`, completa uno que se
-- había guardado sin él. El gasto queda en lo que le cuesta a la empresa (base + ITBIS); el
-- número vive en el comprobante, no en el gasto. Devuelve el comprobante.
create function public.compra_registrar_gasto(
  p_branch_id uuid, p_fecha date, p_descripcion text, p_categoria text, p_tipo_gasto text, p_forma_pago text,
  p_documento text, p_nombre text, p_concepto text, p_acordado numeric, p_exento boolean, p_asumido boolean,
  p_total numeric, p_isr numeric, p_expense_id uuid default null)
returns uuid language plpgsql security definer set search_path to 'public'
as $$
declare
  v         public.purchase_receipts;
  v_gasto   public.expenses%rowtype;
  v_branch  uuid := p_branch_id;
  v_zona    text;
begin
  if p_expense_id is not null then
    select * into v_gasto from public.expenses
     where id = p_expense_id and company_id = public.current_company_id() for update;
    if not found then
      raise exception 'Gasto no encontrado.';
    end if;
    v_branch := coalesce(v_gasto.branch_id, p_branch_id);
  end if;
  if not public._compra_permiso(v_branch, 'expenses', case when p_expense_id is null then 'create' else 'edit' end) then
    raise exception 'Tu rol no permite % gastos en esta sucursal.', case when p_expense_id is null then 'registrar' else 'editar' end;
  end if;
  if v_gasto.voided_at is not null then
    raise exception 'Este gasto está anulado.';
  end if;
  if exists (select 1 from public.purchase_receipts
              where expense_id = p_expense_id and kind = 'compra' and status in ('pendiente', 'emitido', 'externo')) then
    raise exception 'Este gasto ya tiene su comprobante de compra.';
  end if;

  v := public._compra_preparar(v_branch, p_fecha, p_documento, p_nombre, p_concepto,
         jsonb_build_array(jsonb_build_object('nombre', p_descripcion, 'acordado', p_acordado)),
         p_exento, p_asumido, p_tipo_gasto, p_forma_pago, p_total, p_isr);

  -- La hora no importa, el día sí: el de la empresa.
  select coalesce(nullif(btrim(timezone), ''), 'America/Santo_Domingo') into v_zona from public.companies where id = v.company_id;
  if (coalesce(v_gasto.date, now()) at time zone v_zona)::date = p_fecha then
    v_gasto.date := coalesce(v_gasto.date, now());
  else
    v_gasto.date := (p_fecha + time '12:00') at time zone v_zona;
  end if;

  if p_expense_id is null then
    insert into public.expenses (company_id, branch_id, description, amount, category, date, rnc, expense_type,
                                 itbis_amount, is_goods, payment_form, user_name)
    values (v.company_id, v.branch_id, btrim(p_descripcion), v.total, nullif(btrim(p_categoria), ''), v_gasto.date, v.document, p_tipo_gasto,
            v.itbis, p_concepto in ('bien', 'matricula'), p_forma_pago, v.created_by_name)
    returning id into v.expense_id;
  else
    update public.expenses
       set branch_id = v.branch_id, description = btrim(p_descripcion), amount = v.total, category = nullif(btrim(p_categoria), ''),
           date = v_gasto.date, rnc = v.document, ncf = null, expense_type = p_tipo_gasto, itbis_amount = v.itbis,
           is_goods = p_concepto in ('bien', 'matricula'), payment_form = p_forma_pago
     where id = p_expense_id;
    v.expense_id := p_expense_id;
  end if;
  return public._compra_guardar(v);
end $$;

-- -----------------------------------------------------------------------------
-- 4. El candado: con un comprobante vigente no se cambia por detrás
-- -----------------------------------------------------------------------------
-- Las funciones de la base sí pueden (abonar, anular, resolver). Lo anulado no cambia para nadie, y
-- marcar algo como anulado solo lo hace compra_anular: no tiene vuelta atrás.
create function public.compra_proteger_origen()
returns trigger language plpgsql set search_path to 'public'
as $$
declare
  -- `balance` se calcula después de este trigger: aquí todavía viene vacío.
  c_libres constant text[] := array['description', 'category', 'notes', 'balance'];
  c_anular constant text[] := array['voided_at', 'voided_by', 'voided_by_name', 'void_reason'];
begin
  if tg_op = 'UPDATE' and old.voided_at is not null then
    if to_jsonb(new) - 'balance' is distinct from to_jsonb(old) - 'balance' then
      raise exception '%', case tg_table_name when 'expenses' then 'Este gasto está anulado: ya no se puede cambiar.'
                                              else 'Esta factura está anulada: ya no se puede cambiar.' end;
    end if;
    return new;
  end if;
  if current_user in ('anon', 'authenticated')
     and (tg_op = 'DELETE' or (tg_op = 'UPDATE' and to_jsonb(new) - c_libres is distinct from to_jsonb(old) - c_libres)) then
    if old.voided_at is not null then
      raise exception 'Lo anulado queda como constancia: no se elimina.';
    end if;
    if exists (select 1 from public.purchase_receipts p
                where (p.expense_id = old.id or p.supplier_invoice_id = old.id)
                  and p.kind = 'compra' and p.status in ('pendiente', 'emitido', 'externo')) then
      raise exception 'Tiene un comprobante de compra vigente: no se edita ni se elimina. Anúlalo.';
    end if;
  end if;
  if current_user in ('anon', 'authenticated') and tg_op <> 'DELETE' and exists (
       select 1 from unnest(c_anular) k
        where to_jsonb(new)->>k is distinct from case tg_op when 'UPDATE' then to_jsonb(old)->>k end) then
    raise exception 'Se anula desde la aplicación, junto con su comprobante de compra.';
  end if;
  return coalesce(new, old);
end $$;
create trigger trg_compra_proteger_origen before insert or update or delete on public.expenses
  for each row execute function public.compra_proteger_origen();
create trigger trg_compra_proteger_origen before insert or update or delete on public.supplier_invoices
  for each row execute function public.compra_proteger_origen();

-- -----------------------------------------------------------------------------
-- 5. Permisos
-- -----------------------------------------------------------------------------
revoke all on function public.compra_retiene_isr(uuid), public.compra_guardar_isr(boolean), public.compra_tasa_isr(text),
  public.compra_calcular_pago(numeric, text, boolean, numeric, boolean), public._compra_permiso(uuid, text, text),
  public._compra_preparar(uuid, date, text, text, text, jsonb, boolean, boolean, text, text, numeric, numeric),
  public._compra_guardar(public.purchase_receipts),
  public.compra_registrar_gasto(uuid, date, text, text, text, text, text, text, text, numeric, boolean, boolean, numeric, numeric, uuid),
  public.compra_proteger_origen()
  from public, anon, authenticated;
grant execute on function public.compra_retiene_isr(uuid), public.compra_tasa_isr(text),
  public.compra_calcular_pago(numeric, text, boolean, numeric, boolean), public._compra_permiso(uuid, text, text),
  public._compra_preparar(uuid, date, text, text, text, jsonb, boolean, boolean, text, text, numeric, numeric),
  public._compra_guardar(public.purchase_receipts) to service_role;
grant execute on function public.compra_guardar_isr(boolean),
  public.compra_registrar_gasto(uuid, date, text, text, text, text, text, text, text, numeric, boolean, boolean, numeric, numeric, uuid)
  to authenticated, service_role;
