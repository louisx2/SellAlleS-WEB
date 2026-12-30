set local lock_timeout = '5s';

-- =============================================================================
-- Comprobante de Compras (1/3): tablas, regla del ITBIS y cola del e-CF.
-- Diseño: docs/superpowers/specs/2026-12-29-comprobante-de-compras-design.md
--
-- Cuando una empresa recibe un artículo de una persona que no es contribuyente, la
-- que emite el comprobante es la empresa (e-CF 41) y retiene el ITBIS completo. Es un
-- documento propio: nace con la venta (2/3) y se ajusta al anularla (3/3).
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. Tablas
-- -----------------------------------------------------------------------------
-- Sin escritura desde la app: solo por las funciones compra_*. Las `lines` guardan
-- cada artículo como quedó en el comprobante: {trade_in_id, nombre, acordado, base, itbis}.
create table public.purchase_receipts (
  id               uuid primary key default gen_random_uuid(),
  company_id       uuid not null references public.companies(id) on delete cascade,
  branch_id        uuid not null references public.branches(id) on delete cascade,
  kind             text not null default 'compra' check (kind in ('compra', 'nota')),
  sale_id          uuid not null references public.sales(id) on delete cascade,
  -- En una nota, el comprobante que modifica.
  modifies_id      uuid references public.purchase_receipts(id) on delete cascade,
  customer_id      uuid references public.customers(id) on delete set null,
  document         text not null check (btrim(document) <> ''),
  customer_name    text not null check (btrim(customer_name) <> ''),
  -- La regla del ITBIS con que se calculó; sin ella, no le corresponde comprobante.
  rule             text check (rule in ('empresa', 'descuento', 'sin_itbis')),
  lines            jsonb not null default '[]'::jsonb check (jsonb_typeof(lines) = 'array'),
  base             numeric(12,2) not null default 0,
  itbis            numeric(12,2) not null default 0,
  itbis_retenido   numeric(12,2) not null default 0,
  total            numeric(12,2) not null default 0,
  status           text not null check (status in ('pendiente', 'emitido', 'externo', 'no_corresponde', 'cancelado')),
  -- Por qué está pendiente: la DGII no respondió, no hay números, la empresa no tiene
  -- e-CF, espera a que acepten el comprobante que modifica, o se emitió fuera.
  motivo           text check (motivo in ('dgii', 'sin_numeros', 'sin_ecf', 'espera_original', 'externo')),
  ncf              text,
  operated_on      date not null,
  issued_on        date,
  created_by       uuid references public.profiles(id) on delete set null,
  created_by_name  text,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  constraint purchase_receipts_motivo_pendiente_check check ((status = 'pendiente') = (motivo is not null)),
  constraint purchase_receipts_modifica_check check ((kind = 'nota') = (modifies_id is not null)),
  constraint purchase_receipts_regla_check check (rule is not null or status = 'no_corresponde'),
  constraint purchase_receipts_total_check check (total = base + itbis),
  constraint purchase_receipts_ncf_check check (ncf ~ case kind when 'nota' then '^E34\d{10}$' else '^E41\d{10}$' end),
  constraint purchase_receipts_emitido_check
    check (status not in ('emitido', 'externo') or (ncf is not null and issued_on is not null))
);
create unique index purchase_receipts_ncf_key on public.purchase_receipts (company_id, ncf) where ncf is not null;
create unique index purchase_receipts_una_nota on public.purchase_receipts (modifies_id)
  where kind = 'nota' and status <> 'cancelado';
create index purchase_receipts_company_idx on public.purchase_receipts (company_id, operated_on desc);
create index purchase_receipts_branch_idx on public.purchase_receipts (branch_id);
create index purchase_receipts_sale_idx on public.purchase_receipts (sale_id);
create index purchase_receipts_modifies_idx on public.purchase_receipts (modifies_id) where modifies_id is not null;
create index purchase_receipts_customer_idx on public.purchase_receipts (customer_id) where customer_id is not null;

-- Qué hace la empresa con el ITBIS que retiene. Una fila por cambio: manda la última y
-- las demás son el historial. Sin filas, `empresa`.
create table public.purchase_tax_rules (
  id              uuid primary key default gen_random_uuid(),
  company_id      uuid not null references public.companies(id) on delete cascade,
  rule            text not null check (rule in ('empresa', 'descuento', 'sin_itbis')),
  created_by      uuid references public.profiles(id) on delete set null,
  created_by_name text,
  created_at      timestamptz not null default clock_timestamp()
);
create index purchase_tax_rules_company_idx on public.purchase_tax_rules (company_id, created_at desc);

-- `value` es lo que se le reconoce al cliente; `agreed_value`, lo que se acordó. El
-- documento y el nombre son los de ese día: la ficha del cliente puede cambiar.
alter table public.trade_ins
  add column agreed_value numeric(12,2) check (agreed_value > 0),
  add column customer_document text,
  add column customer_name text,
  add column purchase_receipt_id uuid references public.purchase_receipts(id) on delete set null;
create index trade_ins_purchase_receipt_idx on public.trade_ins (purchase_receipt_id) where purchase_receipt_id is not null;

alter table public.trade_in_types add column itbis_exempt boolean not null default false;

alter table public.purchase_receipts enable row level security;
alter table public.purchase_tax_rules enable row level security;

revoke all on public.purchase_receipts, public.purchase_tax_rules from public, anon, authenticated;
grant select on public.purchase_receipts, public.purchase_tax_rules to authenticated;
grant select, insert, update, delete on public.purchase_receipts, public.purchase_tax_rules to service_role;

-- Como credit_notes: el 606 lo lee quien lleva los reportes, tenga o no el permiso de
-- Artículos recibidos.
create policy purchase_receipts_select on public.purchase_receipts for select to authenticated
  using ((company_id = (select public.current_company_id())
          and ((select public.is_company_admin()) or branch_id in (select public.user_branch_ids())))
         or (select public.is_super_admin()));
create policy purchase_tax_rules_select on public.purchase_tax_rules for select to authenticated
  using (company_id = (select public.current_company_id()) or (select public.is_super_admin()));

create trigger trg_bloquear_empresa_suspendida before insert or delete or update on public.purchase_receipts
  for each row execute function public.bloquear_si_empresa_suspendida();
create trigger trg_bloquear_empresa_suspendida before insert or delete or update on public.purchase_tax_rules
  for each row execute function public.bloquear_si_empresa_suspendida();

-- -----------------------------------------------------------------------------
-- 2. La cola del e-CF y las secuencias
-- -----------------------------------------------------------------------------
alter table public.ecf_documentos
  add column purchase_receipt_id uuid references public.purchase_receipts(id) on delete restrict,
  drop constraint ecf_documentos_origen_check,
  add constraint ecf_documentos_origen_check check (num_nonnulls(sale_id, credit_note_id, purchase_receipt_id) = 1),
  drop constraint ecf_documentos_tipo_ecf_check,
  add constraint ecf_documentos_tipo_ecf_check check (tipo_ecf in (31, 32, 33, 34, 41, 44, 45));
create index ecf_documentos_purchase_receipt_id_idx on public.ecf_documentos (purchase_receipt_id);

alter policy ecf_documentos_select on public.ecf_documentos
  using (exists (select 1 from public.sales s where s.id = ecf_documentos.sale_id)
         or exists (select 1 from public.credit_notes n where n.id = ecf_documentos.credit_note_id)
         or exists (select 1 from public.purchase_receipts p where p.id = ecf_documentos.purchase_receipt_id));

-- El vencimiento obligatorio ya lo exige ncf_sequences_vencimiento_e_check.
alter table public.ncf_sequences
  drop constraint ncf_sequences_tipo_check,
  add constraint ncf_sequences_tipo_check check (tipo in
    ('consumer', 'fiscal', 'nota_credito', 'gubernamental', 'regimen_especial', 'nota_debito', 'compras')),
  drop constraint ncf_sequences_prefijo_e_check,
  add constraint ncf_sequences_prefijo_e_check check (not electronica or coalesce((tipo, prefix) in (
    ('consumer', 'E32'), ('fiscal', 'E31'), ('nota_credito', 'E34'), ('nota_debito', 'E33'),
    ('regimen_especial', 'E44'), ('gubernamental', 'E45'), ('compras', 'E41')), false));

-- -----------------------------------------------------------------------------
-- 3. Funciones
-- -----------------------------------------------------------------------------
-- Cédula (11 dígitos, Luhn) o RNC (9, con su verificador). Un pasaporte, con letras, no
-- sirve. Es `documentoDeEntrega` de src/lib/rnc.ts: si cambias una, cambia la otra.
create function public.documento_valido(p_documento text)
returns boolean language plpgsql immutable set search_path to 'public'
as $$
declare
  d      text := regexp_replace(coalesce(p_documento, ''), '\D', '', 'g');
  v_suma int := 0;
  v_p    int;
  v_pesos constant int[] := array[7, 9, 8, 6, 5, 4, 3, 2];
begin
  if coalesce(p_documento, '') ~* '[a-z]' then
    return false;
  end if;
  if length(d) = 11 then
    for i in 1..10 loop
      v_p := substr(d, i, 1)::int * case when i % 2 = 1 then 1 else 2 end;
      v_suma := v_suma + case when v_p > 9 then v_p - 9 else v_p end;
    end loop;
    return (10 - v_suma % 10) % 10 = right(d, 1)::int;
  elsif length(d) = 9 then
    for i in 1..8 loop
      v_suma := v_suma + substr(d, i, 1)::int * v_pesos[i];
    end loop;
    return case v_suma % 11 when 0 then 2 when 1 then 1 else 11 - v_suma % 11 end = right(d, 1)::int;
  end if;
  return false;
end $$;

create function public.compra_regla(p_company uuid)
returns text language sql stable security definer set search_path to 'public'
as $$
  select coalesce((select r.rule from public.purchase_tax_rules r
                    where r.company_id = p_company order by r.created_at desc limit 1), 'empresa');
$$;

-- Cuánto ITBIS lleva y cuánto se le reconoce al cliente. Es `calcularCompra` de
-- src/lib/comprobante-compra.ts: si cambias una, cambia la otra.
create function public.compra_calcular(p_acordado numeric, p_regla text, p_exento boolean,
                                       out base numeric, out itbis numeric, out reconocido numeric)
language plpgsql immutable set search_path to 'public'
as $$
begin
  if p_regla is null or p_regla not in ('empresa', 'descuento', 'sin_itbis') then
    raise exception 'La regla del ITBIS no es válida: %.', p_regla;
  end if;
  base := round(p_acordado, 2);
  itbis := 0;
  if not coalesce(p_exento, false) then
    if p_regla = 'empresa' then
      itbis := round(base * 0.18, 2);
    elsif p_regla = 'descuento' then
      -- El ITBIS es lo que sobra: así la base y el ITBIS suman siempre lo acordado.
      base := round(p_acordado / 1.18, 2);
      itbis := round(p_acordado, 2) - base;
    end if;
  end if;
  reconocido := base;
end $$;

create function public.compra_guardar_regla(p_regla text, p_confirmado boolean default false)
returns void language plpgsql security definer set search_path to 'public'
as $$
declare v_company uuid := public.current_company_id();
begin
  if v_company is null or not (public.is_company_admin() or public.is_super_admin()) then
    raise exception 'Solo un administrador puede cambiar la regla del ITBIS.';
  end if;
  if p_regla is null or p_regla not in ('empresa', 'descuento', 'sin_itbis') then
    raise exception 'La regla del ITBIS no es válida.';
  end if;
  if p_regla = 'sin_itbis' and p_confirmado is not true then
    raise exception 'Confirma que lo consultaste con tu contador.';
  end if;
  if public.compra_regla(v_company) = p_regla then
    return;
  end if;
  insert into public.purchase_tax_rules (company_id, rule, created_by, created_by_name)
  values (v_company, p_regla, auth.uid(), (select name from public.profiles where id = auth.uid()));
end $$;

revoke all on function public.documento_valido(text), public.compra_regla(uuid),
  public.compra_calcular(numeric, text, boolean), public.compra_guardar_regla(text, boolean)
  from public, anon, authenticated;
grant execute on function public.documento_valido(text), public.compra_regla(uuid),
  public.compra_calcular(numeric, text, boolean) to service_role;
grant execute on function public.compra_guardar_regla(text, boolean) to authenticated, service_role;
