set local lock_timeout = '5s';

-- =============================================================================
-- Comprobante de Compras en Gastos y Cuentas por Pagar (2/2): facturas de suplidor sin RNC,
-- anular y resolver.
-- Diseño: docs/superpowers/specs/2026-12-29-comprobante-de-compras-2-design.md
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. Funciones que se rehacen, desde su definición VIVA
-- -----------------------------------------------------------------------------
-- Si alguna cambió desde que se escribió esto, la migración se detiene. Las que traen `viejo`
-- solo cambian ese texto; las demás se escriben enteras más abajo.
do $$
declare
  f     record;
  v_def text;
begin
  for f in select * from (values
    ('public._compra_lineas(jsonb, uuid[], boolean)', 'bbb6e71e8d5eca7c20b9aa38b45a33f9', null, null),
    ('public._compra_quitar(uuid, uuid[])', '8edc7b542b5f401c0971da5eeb050b40', null, null),
    ('public._compra_devolver(uuid[])', 'c22f0a0b3994467bda017a722256aa50', null, null),
    ('public._compra_pendiente(uuid)', 'dc8fc14d56cb8fc2a1500d31d5f79b0b',
      $a$public.trade_in_tiene_permiso(v.branch_id, 'edit')$a$,
      $n$public._compra_permiso(v.branch_id, public._compra_modulo(v), 'edit')$n$),
    ('public.compra_resolver(uuid)', 'ce00d9787854ae10b38224d3238f8f00', null, null),
    ('public._compra_refrescar(uuid)', 'f5156d261679bc988745cf5050f81036', null, null),
    ('public.compra_reintentar(uuid)', '69407b06e5eb09658b7d19d4b49cc760',
      'Este comprobante está cancelado: los artículos volvieron al cliente.', 'Este comprobante está cancelado: ya no se envía.'),
    ('public.compra_reemitir(uuid)', 'ad90b580bb62d6f0096041f39bdbae63',
      'Este comprobante está cancelado: los artículos volvieron al cliente.', 'Este comprobante está cancelado: ya no se envía.'),
    ('public.get_consolidated_dashboard(date, date)', '7ac6e1da1cba0341504e819771a3ac21',
      E'from public.expenses e\n      where e.branch_id = b.id\n', E'from public.expenses e\n      where e.branch_id = b.id and e.voided_at is null\n')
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

-- La sección de donde salió, que es la que da el permiso.
create function public._compra_modulo(v public.purchase_receipts)
returns text language sql immutable set search_path to 'public'
as $$
  select case when v.expense_id is not null then 'expenses' when v.supplier_invoice_id is not null then 'payables' else 'trade-in' end;
$$;

-- -----------------------------------------------------------------------------
-- 2. Registrar una factura
-- -----------------------------------------------------------------------------
-- El suplidor es la persona. Con productos, cada uno es una línea del comprobante; los de costo
-- cero (una regalía) entran al inventario pero no al comprobante. Los importes los calcula la
-- base: la factura queda con sus retenciones, y su balance es lo que recibe la persona.
create function public.compra_registrar_factura(
  p_branch_id uuid, p_supplier_id uuid, p_fecha date, p_numero text, p_vence date, p_tipo_gasto text, p_forma_pago text,
  p_notas text, p_documento text, p_concepto text, p_descripcion text, p_acordado numeric, p_items jsonb,
  p_exento boolean, p_asumido boolean, p_total numeric, p_isr numeric, p_contado boolean, p_metodo text, p_referencia text)
returns uuid language plpgsql security definer set search_path to 'public'
as $$
declare
  v          public.purchase_receipts;
  v_suplidor public.suppliers%rowtype;
  v_items    jsonb := coalesce(p_items, '[]'::jsonb);
  v_servicio boolean := coalesce(p_concepto in ('tecnico', 'profesional', 'alquiler'), false);
  v_lineas   jsonb;
begin
  if not public.is_module_enabled(public.current_company_id(), 'payables', false) then
    raise exception 'Cuentas por Pagar está desactivado para esta empresa.';
  end if;
  if not public._compra_permiso(p_branch_id, 'payables', 'create') then
    raise exception 'Tu rol no permite registrar facturas en esta sucursal.';
  end if;
  select * into v_suplidor from public.suppliers
   where id = p_supplier_id and company_id = public.current_company_id() for update;
  if not found then
    raise exception 'Suplidor no encontrado.';
  end if;

  if jsonb_array_length(v_items) = 0 then
    v_lineas := jsonb_build_array(jsonb_build_object('nombre', p_descripcion, 'acordado', p_acordado));
  elsif v_servicio then
    raise exception 'Un servicio no lleva productos: escribe qué trabajo hizo.';
  else
    select coalesce(jsonb_agg(jsonb_build_object(
             'nombre', concat_ws(' × ', case when x.cantidad <> 1 then trim_scale(x.cantidad)::text end,
                                 coalesce(nullif(btrim(l->>'description'), ''), p.name)),
             'acordado', x.monto) order by n) filter (where x.monto > 0), '[]'::jsonb)
      into v_lineas
      from jsonb_array_elements(v_items) with ordinality e(l, n)
     cross join lateral (select (l->>'quantity')::numeric as cantidad,
                                round((l->>'quantity')::numeric * (l->>'unit_cost')::numeric, 2) as monto) x
      left join public.products p on p.id = nullif(l->>'product_id', '')::uuid and p.company_id = v_suplidor.company_id;
  end if;

  v := public._compra_preparar(p_branch_id, p_fecha,
         case when public.documento_valido(v_suplidor.rnc) then v_suplidor.rnc else p_documento end,
         v_suplidor.name, p_concepto, v_lineas, p_exento, p_asumido, p_tipo_gasto, p_forma_pago, p_total, p_isr);
  if not public.documento_valido(v_suplidor.rnc) then
    update public.suppliers set rnc = btrim(p_documento) where id = v_suplidor.id;
  end if;

  select coalesce(jsonb_agg(l || jsonb_build_object('itbis_amount', case when x.monto > 0 then
           (select c.itbis from public.compra_calcular_pago(x.monto, v.rule, coalesce(p_exento, false), v.isr_rate, coalesce(p_asumido, false)) c)
           else 0 end) order by n), '[]'::jsonb)
    into v_items
    from jsonb_array_elements(v_items) with ordinality e(l, n)
   cross join lateral (select round((l->>'quantity')::numeric * (l->>'unit_cost')::numeric, 2) as monto) x;

  v.supplier_invoice_id := (public.create_supplier_invoice(
    p_supplier_id => p_supplier_id, p_issue_date => p_fecha, p_branch_id => v.branch_id, p_invoice_number => p_numero,
    p_due_date => case when p_contado then null else p_vence end,
    p_subtotal_goods => case when v_servicio then 0 else v.base end,
    p_subtotal_services => case when v_servicio then v.base else 0 end,
    p_expense_type => p_tipo_gasto, p_itbis_facturado => v.itbis, p_itbis_retenido => v.itbis,
    p_isr_retention_type => case when v.isr_retenido > 0 then
      case p_concepto when 'alquiler' then '01' when 'profesional' then '02' else '04' end end,
    p_isr_retention_amount => v.isr_retenido, p_payment_form => p_forma_pago, p_notes => nullif(btrim(p_notas), ''),
    p_initial_payment => case when p_contado then v.base - v.isr_retenido else 0 end,
    p_initial_method => p_metodo, p_initial_reference => p_referencia, p_items => v_items
  )->>'invoice_id')::uuid;
  if not coalesce(p_contado, false) then
    v.due_on := p_vence;
  end if;
  return public._compra_guardar(v);
end $$;

-- -----------------------------------------------------------------------------
-- 3. Devolver y anular
-- -----------------------------------------------------------------------------
-- Las líneas de un comprobante que son (o no son) de esos artículos, con sus sumas. Las de un
-- gasto o una factura no son de ningún artículo: vuelven siempre, y con `p_ids` null, todas.
drop function public._compra_lineas(jsonb, uuid[], boolean);
create function public._compra_lineas(p_lines jsonb, p_ids uuid[], p_son boolean,
                                      out lineas jsonb, out base numeric, out itbis numeric, out isr numeric)
language sql immutable set search_path to 'public'
as $$
  select jsonb_agg(l order by n), sum((l->>'base')::numeric), sum((l->>'itbis')::numeric), sum(coalesce((l->>'isr')::numeric, 0))
    from jsonb_array_elements(p_lines) with ordinality e(l, n)
   where coalesce((l->>'trade_in_id')::uuid = any (p_ids), true) = p_son;
$$;

-- Un comprobante que la DGII no tiene (pendiente, rechazado o que no llegó a salir): se
-- queda con los artículos que no volvieron. Si volvieron todos, se cancela, y lo que
-- estaba sin cupo ya no sale al renovarse el mes.
create or replace function public._compra_quitar(p_id uuid, p_ids uuid[])
returns void language plpgsql security definer set search_path to 'public'
as $$
declare v record;
begin
  select x.* into v
    from public.purchase_receipts p
   cross join lateral public._compra_lineas(p.lines, p_ids, false) x
   where p.id = p_id;
  if v.lineas is null then
    update public.purchase_receipts set status = 'cancelado', motivo = null, updated_at = now() where id = p_id;
    update public.ecf_documentos
       set estado = 'error_datos', ultimo_error = 'Se anuló antes de enviarse: este comprobante ya no se envía.',
           estado_at = now(), updated_at = now()
     where purchase_receipt_id = p_id and reemplazado_por is null and estado in ('error_datos', 'sin_cupo');
  else
    update public.purchase_receipts
       set lines = v.lineas, base = v.base, itbis = v.itbis, itbis_retenido = v.itbis, isr_retenido = v.isr,
           total = v.base + v.itbis, updated_at = now()
     where id = p_id;
  end if;
end $$;

-- Lo comprado se deshace: qué pasa con su comprobante. `p_ids`, los artículos que vuelven
-- (null = todo). Es interna: la llaman compra_anular y _compra_devolver.
create function public._compra_devolver_uno(p_id uuid, p_ids uuid[])
returns void language plpgsql security definer set search_path to 'public'
as $$
declare
  v         public.purchase_receipts%rowtype;
  v_estado  text;
  v_enviado timestamptz;
  v_nota    uuid;
begin
  select * into v from public.purchase_receipts where id = p_id for update;
  if not found or v.status not in ('pendiente', 'emitido', 'externo') then
    return;
  end if;
  select d.estado, d.enviado_at into v_estado, v_enviado from public.ecf_documentos d
   where d.purchase_receipt_id = v.id and d.reemplazado_por is null
   order by d.created_at desc limit 1;

  -- Con error de datos o sin cupo y sin fecha de envío, el proveedor de firmas nunca lo tuvo.
  if v.status = 'pendiente' or (v.status = 'emitido' and
     (v_estado = 'rechazado' or (v_estado in ('error_datos', 'sin_cupo') and v_enviado is null))) then
    perform public._compra_quitar(v.id, p_ids);
    return;
  end if;

  insert into public.purchase_receipts
    (company_id, branch_id, kind, sale_id, expense_id, supplier_invoice_id, modifies_id, customer_id, document, customer_name, rule, lines,
     concept, isr_rate, expense_type, payment_form,
     base, itbis, itbis_retenido, isr_retenido, total, status, motivo, operated_on, created_by, created_by_name)
  select v.company_id, v.branch_id, 'nota', v.sale_id, v.expense_id, v.supplier_invoice_id, v.id, v.customer_id, v.document, v.customer_name, v.rule, x.lineas,
         v.concept, v.isr_rate, v.expense_type, v.payment_form,
         x.base, x.itbis, x.itbis, x.isr, x.base + x.itbis, 'pendiente',
         case v.status when 'externo' then 'externo' else 'espera_original' end,
         public.company_today(v.company_id), auth.uid(), (select name from public.profiles where id = auth.uid())
    from public._compra_lineas(v.lines, p_ids, true) x
  returning id into v_nota;
  if v.status = 'emitido' and v_estado in ('aceptado', 'aceptado_condicional') then
    perform public._compra_emitir(v_nota);
  end if;
end $$;

-- Los artículos vuelven al cliente. La llama _trade_in_devolver, dentro de annul_sale.
create or replace function public._compra_devolver(p_ids uuid[])
returns void language plpgsql security definer set search_path to 'public'
as $$
declare v_id uuid;
begin
  for v_id in select distinct t.purchase_receipt_id from public.trade_ins t
               where t.id = any (p_ids) and t.purchase_receipt_id is not null order by 1 loop
    perform public._compra_devolver_uno(v_id, p_ids);
  end loop;
end $$;

-- Anular un gasto o una factura con su comprobante. Se recibe el comprobante y se anulan los dos.
create function public.compra_anular(p_id uuid, p_motivo text)
returns void language plpgsql security definer set search_path to 'public'
as $$
declare
  v         public.purchase_receipts%rowtype;
  v_anulado timestamptz;
  v_pagado  numeric := 0;
  v_quien   text := (select name from public.profiles where id = auth.uid());
begin
  select * into v from public.purchase_receipts where id = p_id and kind = 'compra' for update;
  if not found or (v.company_id is distinct from public.current_company_id() and not public.is_super_admin()) then
    raise exception 'Comprobante no encontrado.';
  end if;
  if v.sale_id is not null then
    raise exception 'Este comprobante salió de una venta: se anula con la venta.';
  end if;
  if not public._compra_permiso(v.branch_id, public._compra_modulo(v), 'delete') then
    raise exception 'Tu rol no permite anular en esta sucursal.';
  end if;
  if nullif(btrim(p_motivo), '') is null then
    raise exception 'Escribe el motivo de la anulación.';
  end if;
  if v.expense_id is not null then
    select voided_at into v_anulado from public.expenses where id = v.expense_id for update;
  else
    select voided_at, amount_paid into v_anulado, v_pagado from public.supplier_invoices where id = v.supplier_invoice_id for update;
  end if;
  if v_anulado is not null then
    raise exception 'Ya está anulado.';
  end if;
  if v.status not in ('pendiente', 'emitido', 'externo') then
    raise exception 'No tiene un comprobante vigente: se puede eliminar.';
  end if;
  if v_pagado > 0 then
    raise exception 'Esta factura tiene pagos: anúlalos primero.';
  end if;

  perform public._compra_devolver_uno(v.id, null);
  if v.expense_id is not null then
    update public.expenses set voided_at = now(), voided_by = auth.uid(), voided_by_name = v_quien, void_reason = btrim(p_motivo)
     where id = v.expense_id;
  else
    update public.supplier_invoices set voided_at = now(), voided_by = auth.uid(), voided_by_name = v_quien, void_reason = btrim(p_motivo)
     where id = v.supplier_invoice_id;
  end if;
end $$;

-- -----------------------------------------------------------------------------
-- 4. Resolver y corregir
-- -----------------------------------------------------------------------------
-- «Volver a consultar» y «Emitir». Devuelve el estado en que quedó.
create or replace function public.compra_resolver(p_id uuid)
returns text language plpgsql security definer set search_path to 'public'
as $$
declare
  v           public.purchase_receipts := public._compra_pendiente(p_id);
  v_situacion text;
  v_acordado  numeric;
begin
  if v.motivo = 'externo' then
    raise exception 'Anota el número de la nota de crédito que hiciste fuera.';
  end if;
  if v.motivo = 'dgii' then
    v_situacion := public.compra_situacion(v.company_id, v.document);
    if v_situacion = 'contribuyente' then
      -- Le tocaba dar su factura: no lleva comprobante, ni ITBIS, ni retención.
      update public.purchase_receipts
         set status = 'no_corresponde', motivo = null, rule = null, updated_at = now(),
             base = x.acordado, itbis = 0, itbis_retenido = 0, isr_retenido = 0, isr_rate = 0, total = x.acordado, lines = x.lineas
        from (select sum((l->>'acordado')::numeric) as acordado,
                     jsonb_agg(l || jsonb_build_object('base', l->'acordado', 'itbis', 0, 'isr', 0) order by n) as lineas
                from jsonb_array_elements(v.lines) with ordinality e(l, n)) x
       where id = p_id
      returning base into v_acordado;
      -- El gasto o la factura vuelve a lo acordado, y se puede editar para anotar su factura.
      update public.expenses set amount = v_acordado, itbis_amount = 0 where id = v.expense_id;
      update public.supplier_invoices
         set subtotal_goods = case when subtotal_goods > 0 then v_acordado else 0 end,
             subtotal_services = case when subtotal_goods > 0 then 0 else v_acordado end,
             total = v_acordado, itbis_facturado = 0, itbis_retenido = 0, isr_retention_type = null, isr_retention_amount = 0,
             status = case when v_acordado - amount_paid <= 0.01 then 'paid' when amount_paid > 0 then 'partial' else 'pending' end
       where id = v.supplier_invoice_id;
      update public.supplier_invoice_items set itbis_amount = 0 where invoice_id = v.supplier_invoice_id;
      return 'no_corresponde';
    elsif v_situacion <> 'no_registrado' then
      return 'pendiente';
    end if;
  end if;
  perform public._compra_emitir(p_id);
  return (select status from public.purchase_receipts where id = p_id);
end $$;

-- La persona resultó contribuyente y dio su factura: se anota en la que ya está, sin tocar los
-- productos ni los pagos. Un gasto se edita; una factura no, y con pagos tampoco se elimina.
create function public.compra_anotar_factura(p_id uuid, p_ncf text, p_total numeric, p_itbis numeric)
returns void language plpgsql security definer set search_path to 'public'
as $$
declare
  v         public.purchase_receipts%rowtype;
  f         public.supplier_invoices%rowtype;
  v_ncf     text := upper(btrim(coalesce(p_ncf, '')));
  v_total   numeric := round(p_total, 2);
  v_itbis   numeric := round(coalesce(p_itbis, 0), 2);
begin
  select * into v from public.purchase_receipts where id = p_id and kind = 'compra';
  if not found or (v.company_id is distinct from public.current_company_id() and not public.is_super_admin()) then
    raise exception 'Comprobante no encontrado.';
  end if;
  if v.supplier_invoice_id is null or v.status <> 'no_corresponde' then
    raise exception 'Solo se anota la factura de un suplidor que está registrado en la DGII.';
  end if;
  if not public._compra_permiso(v.branch_id, 'payables', 'edit') then
    raise exception 'Tu rol no permite editar facturas en esta sucursal.';
  end if;
  select * into f from public.supplier_invoices where id = v.supplier_invoice_id for update;
  if v_ncf !~ '^[BE][0-9]{10,12}$' then
    raise exception 'El NCF no tiene un formato válido (ej. B0100000001).';
  end if;
  if v_total is null or v_itbis < 0 or v_total <= v_itbis then
    raise exception 'Revisa el total y el ITBIS de la factura.';
  end if;
  if v_total < f.amount_paid then
    raise exception 'Ya le pagaste %: el total de la factura no puede ser menor.', to_char(f.amount_paid, 'FM999,999,999,990.00');
  end if;
  if exists (select 1 from public.supplier_invoices
              where company_id = f.company_id and supplier_id = f.supplier_id and ncf = v_ncf and id <> f.id) then
    raise exception 'Ya existe una factura con ese NCF para este suplidor.';
  end if;
  update public.supplier_invoices
     set ncf = v_ncf, total = v_total, itbis_facturado = v_itbis,
         subtotal_goods = case when f.subtotal_goods > 0 then v_total - v_itbis else 0 end,
         subtotal_services = case when f.subtotal_goods > 0 then 0 else v_total - v_itbis end,
         status = case when v_total - f.amount_paid <= 0.01 then 'paid' when f.amount_paid > 0 then 'partial' else 'pending' end
   where id = f.id;
end $$;

-- Antes de volver a mandarlo toma el nombre y la cédula que tenga ahora la ficha, del cliente o del
-- suplidor: es donde se corrigen. Un gasto no tiene ficha. Una cédula distinta tiene que haberla
-- mirado la DGII. Si la ficha pasó a un RNC, o ya no está, sigue a nombre de quien era. La nota
-- lleva siempre los del comprobante.
create or replace function public._compra_refrescar(p_id uuid)
returns void language plpgsql security definer set search_path to 'public'
as $$
declare
  v       public.purchase_receipts%rowtype;
  v_ficha record;
  v_doc   text;
begin
  select * into v from public.purchase_receipts where id = p_id;
  if v.kind = 'nota' or v.expense_id is not null then
    return;
  end if;
  if v.supplier_invoice_id is not null then
    select s.name, s.rnc into v_ficha from public.supplier_invoices f join public.suppliers s on s.id = f.supplier_id
     where f.id = v.supplier_invoice_id and s.company_id = v.company_id;
  else
    select c.name, c.rnc into v_ficha from public.customers c where c.id = v.customer_id and c.company_id = v.company_id;
  end if;
  v_doc := regexp_replace(coalesce(v_ficha.rnc, ''), '\D', '', 'g');
  if length(v_doc) <> 11 or not public.documento_valido(v_doc) then
    return;
  end if;
  if v_doc <> v.document and public.compra_situacion(v.company_id, v_doc) <> 'no_registrado' then
    raise exception 'La DGII no ha confirmado la cédula nueva (%) para este comprobante. Consúltala en la ficha del % y vuelve a intentarlo.',
      v_ficha.rnc, case when v.supplier_invoice_id is null then 'cliente' else 'suplidor' end;
  end if;
  update public.purchase_receipts
     set document = v_doc, customer_name = coalesce(nullif(btrim(v_ficha.name), ''), customer_name), updated_at = now()
   where id = p_id;
end $$;

-- -----------------------------------------------------------------------------
-- 5. Permisos
-- -----------------------------------------------------------------------------
revoke all on function public._compra_modulo(public.purchase_receipts),
  public.compra_registrar_factura(uuid, uuid, date, text, date, text, text, text, text, text, text, numeric, jsonb, boolean, boolean, numeric, numeric, boolean, text, text),
  public._compra_lineas(jsonb, uuid[], boolean), public._compra_devolver_uno(uuid, uuid[]), public.compra_anular(uuid, text),
  public.compra_anotar_factura(uuid, text, numeric, numeric)
  from public, anon, authenticated;
grant execute on function public._compra_modulo(public.purchase_receipts), public._compra_lineas(jsonb, uuid[], boolean),
  public._compra_devolver_uno(uuid, uuid[]) to service_role;
grant execute on function
  public.compra_registrar_factura(uuid, uuid, date, text, date, text, text, text, text, text, text, numeric, jsonb, boolean, boolean, numeric, numeric, boolean, text, text),
  public.compra_anular(uuid, text), public.compra_anotar_factura(uuid, text, numeric, numeric) to authenticated, service_role;
