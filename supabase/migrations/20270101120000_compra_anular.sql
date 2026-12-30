set local lock_timeout = '5s';

-- =============================================================================
-- Comprobante de Compras (3/3): anular la venta, notas de crédito y reemitir.
-- Diseño: docs/superpowers/specs/2026-12-29-comprobante-de-compras-design.md
--
-- `annul_sale` no se toca: ya llama a `_trade_in_devolver` con los artículos que vuelven.
-- La nota toma su número E34 cuando la DGII acepta el comprobante, no antes: así, si lo
-- rechaza, no queda un número gastado que anular.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. Quitar líneas y hacer la nota
-- -----------------------------------------------------------------------------
-- Las líneas de un comprobante que son (o no son) de esos artículos, con sus sumas.
create function public._compra_lineas(p_lines jsonb, p_ids uuid[], p_son boolean,
                                      out lineas jsonb, out base numeric, out itbis numeric)
language sql immutable set search_path to 'public'
as $$
  select jsonb_agg(l order by n), sum((l->>'base')::numeric), sum((l->>'itbis')::numeric)
    from jsonb_array_elements(p_lines) with ordinality e(l, n)
   where ((l->>'trade_in_id')::uuid = any (p_ids)) = p_son;
$$;

-- Un comprobante que la DGII no tiene (pendiente, rechazado o que no llegó a salir): se
-- queda con los artículos que no volvieron. Si volvieron todos, se cancela, y lo que
-- estaba sin cupo ya no sale al renovarse el mes.
create function public._compra_quitar(p_id uuid, p_ids uuid[])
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
       set estado = 'error_datos', ultimo_error = 'Los artículos volvieron al cliente: este comprobante ya no se envía.',
           estado_at = now(), updated_at = now()
     where purchase_receipt_id = p_id and reemplazado_por is null and estado in ('error_datos', 'sin_cupo');
  else
    update public.purchase_receipts
       set lines = v.lineas, base = v.base, itbis = v.itbis, itbis_retenido = v.itbis, total = v.base + v.itbis, updated_at = now()
     where id = p_id;
  end if;
end $$;

-- Los artículos vuelven al cliente: qué pasa con su comprobante. Es interna: la llama
-- _trade_in_devolver, dentro de annul_sale.
create function public._compra_devolver(p_ids uuid[])
returns void language plpgsql security definer set search_path to 'public'
as $$
declare
  v         public.purchase_receipts%rowtype;
  v_estado  text;
  v_enviado timestamptz;
  v_nota    uuid;
begin
  for v in select p.* from public.purchase_receipts p
            where p.id in (select t.purchase_receipt_id from public.trade_ins t where t.id = any (p_ids))
              and p.status in ('pendiente', 'emitido', 'externo')
            order by p.id for update loop
    select d.estado, d.enviado_at into v_estado, v_enviado from public.ecf_documentos d
     where d.purchase_receipt_id = v.id and d.reemplazado_por is null
     order by d.created_at desc limit 1;

    -- Con error de datos o sin cupo y sin fecha de envío, el proveedor de firmas nunca lo tuvo.
    if v.status = 'pendiente' or (v.status = 'emitido' and
       (v_estado = 'rechazado' or (v_estado in ('error_datos', 'sin_cupo') and v_enviado is null))) then
      perform public._compra_quitar(v.id, p_ids);
      continue;
    end if;

    insert into public.purchase_receipts
      (company_id, branch_id, kind, sale_id, modifies_id, customer_id, document, customer_name, rule, lines,
       base, itbis, itbis_retenido, total, status, motivo, operated_on, created_by, created_by_name)
    select v.company_id, v.branch_id, 'nota', v.sale_id, v.id, v.customer_id, v.document, v.customer_name, v.rule, x.lineas,
           x.base, x.itbis, x.itbis, x.base + x.itbis, 'pendiente',
           case v.status when 'externo' then 'externo' else 'espera_original' end,
           public.company_today(v.company_id), auth.uid(), (select name from public.profiles where id = auth.uid())
      from public._compra_lineas(v.lines, p_ids, true) x
    returning id into v_nota;
    if v.status = 'emitido' and v_estado in ('aceptado', 'aceptado_condicional') then
      perform public._compra_emitir(v_nota);
    end if;
  end loop;
end $$;

-- _trade_in_devolver, desde su definición VIVA: al final, el comprobante.
do $$
declare
  v_def text := replace(pg_get_functiondef('public._trade_in_devolver(uuid[])'::regprocedure), E'\r', '');
  c_fin constant text := E'  end loop;\nend $function$';
begin
  if md5(v_def) <> 'ed3dcb94af3596d2a99e58699c08e68b' or position(c_fin in v_def) = 0 then
    raise exception '_trade_in_devolver cambió en la base: compárala antes de aplicar esta migración.';
  end if;
  execute replace(v_def, c_fin, E'  end loop;\n  perform public._compra_devolver(p_ids);\nend $function$');
end $$;

-- -----------------------------------------------------------------------------
-- 2. La respuesta de la DGII
-- -----------------------------------------------------------------------------
-- Una nota que esperaba al comprobante: con la aceptación toma su número y sale. Si lo
-- rechaza, o no llegó a salir, se cancela y el comprobante se queda con lo que no volvió.
create function public.compra_al_responder_dgii()
returns trigger language plpgsql security definer set search_path to 'public'
as $$
declare
  v_nota public.purchase_receipts%rowtype;
begin
  -- El comprobante primero, en el mismo orden que al anular.
  perform 1 from public.purchase_receipts where id = new.purchase_receipt_id for update;
  select * into v_nota from public.purchase_receipts
   where modifies_id = new.purchase_receipt_id and status = 'pendiente' and motivo = 'espera_original'
     for update;
  if not found then
    return null;
  end if;
  if new.estado not in ('aceptado', 'aceptado_condicional') then
    update public.purchase_receipts set status = 'cancelado', motivo = null, updated_at = now() where id = v_nota.id;
    perform public._compra_quitar(new.purchase_receipt_id,
      (select array_agg((l->>'trade_in_id')::uuid) from jsonb_array_elements(v_nota.lines) l));
  else
    perform public._compra_emitir(v_nota.id);
  end if;
  return null;
end $$;
create trigger trg_compra_al_responder_dgii after update of estado on public.ecf_documentos
  for each row when (new.tipo_ecf = 41 and new.estado is distinct from old.estado
                     and (new.estado in ('aceptado', 'aceptado_condicional', 'rechazado')
                          or (new.estado in ('error_datos', 'sin_cupo') and new.enviado_at is null)))
  execute function public.compra_al_responder_dgii();

-- -----------------------------------------------------------------------------
-- 3. Reintentar lo que no salió y reemitir lo que la DGII rechazó
-- -----------------------------------------------------------------------------
-- Antes de volver a mandarlo toma el nombre y la cédula que tenga ahora la ficha: es donde se
-- corrigen. Una cédula distinta tiene que haberla mirado la DGII. Si la ficha pasó a un RNC, o
-- ya no está, sigue a nombre de quien entregó. La nota lleva siempre los del comprobante.
create function public._compra_refrescar(p_id uuid)
returns void language plpgsql security definer set search_path to 'public'
as $$
declare
  v       public.purchase_receipts%rowtype;
  v_ficha public.customers%rowtype;
  v_doc   text;
begin
  select * into v from public.purchase_receipts where id = p_id;
  select * into v_ficha from public.customers where id = v.customer_id and company_id = v.company_id;
  v_doc := regexp_replace(coalesce(v_ficha.rnc, ''), '\D', '', 'g');
  if v.kind = 'nota' or length(v_doc) <> 11 or not public.documento_valido(v_doc) then
    return;
  end if;
  if v_doc <> v.document and public.compra_situacion(v.company_id, v_doc) <> 'no_registrado' then
    raise exception 'La DGII no ha confirmado la cédula nueva (%) para este comprobante. Consúltala en la ficha del cliente y vuelve a intentarlo.',
      v_ficha.rnc;
  end if;
  update public.purchase_receipts
     set document = v_doc, customer_name = coalesce(nullif(btrim(v_ficha.name), ''), customer_name), updated_at = now()
   where id = p_id;
end $$;

-- Lo que quedó con error de datos o sin cupo, otra vez a la cola con el mismo número.
create function public.compra_reintentar(p_id uuid)
returns void language plpgsql security definer set search_path to 'public'
as $$
declare
  v     public.purchase_receipts%rowtype;
  v_doc public.ecf_documentos%rowtype;
begin
  select * into v from public.purchase_receipts where id = p_id for update;
  if not found or (v.company_id is distinct from public.current_company_id() and not public.is_super_admin()) then
    raise exception 'Comprobante no encontrado.';
  end if;
  if not (public.is_company_admin() or public.is_super_admin()) then
    raise exception 'Solo un administrador puede reintentar comprobantes.';
  end if;
  if v.status = 'cancelado' then
    raise exception 'Este comprobante está cancelado: los artículos volvieron al cliente.';
  end if;
  select * into v_doc from public.ecf_documentos
   where purchase_receipt_id = v.id and reemplazado_por is null
   order by created_at desc limit 1
     for update;
  -- El que ya tiene el proveedor de firmas no cambia: al reintentar se le pregunta por él.
  if v_doc.enviado_at is null then
    perform public._compra_refrescar(v.id);
  end if;
  perform public.ecf_reintentar(v_doc.id);
end $$;

-- Como reemitir_ecf: un número nuevo y la misma fecha. Devuelve el número.
create function public.compra_reemitir(p_id uuid)
returns text language plpgsql security definer set search_path to 'public'
as $$
declare
  v     public.purchase_receipts%rowtype;
  v_doc public.ecf_documentos%rowtype;
  v_ncf text;
begin
  select * into v from public.purchase_receipts where id = p_id for update;
  if not found or (v.company_id is distinct from public.current_company_id() and not public.is_super_admin()) then
    raise exception 'Comprobante no encontrado.';
  end if;
  if not (public.is_company_admin() or public.is_super_admin()) then
    raise exception 'Solo un administrador puede reemitir comprobantes.';
  end if;
  if v.status = 'cancelado' then
    raise exception 'Este comprobante está cancelado: los artículos volvieron al cliente.';
  end if;
  select * into v_doc from public.ecf_documentos
   where purchase_receipt_id = v.id and reemplazado_por is null
   order by created_at desc limit 1
     for update;
  if not found or v_doc.estado <> 'rechazado' then
    raise exception 'Solo se puede reemitir un comprobante rechazado por la DGII.';
  end if;
  if not public.ecf_activa(v.company_id) then
    raise exception 'La facturación electrónica no está activa para esta empresa.';
  end if;

  perform public._compra_refrescar(v.id);
  v_ncf := public._compra_numero(v.company_id, v.kind);
  update public.ecf_documentos
     set reemplazado_por = public._compra_encolar(v.id, v_ncf), updated_at = now()
   where id = v_doc.id;
  update public.purchase_receipts set ncf = v_ncf, updated_at = now() where id = v.id;
  return v_ncf;
end $$;

revoke all on function public._compra_lineas(jsonb, uuid[], boolean), public._compra_quitar(uuid, uuid[]),
  public._compra_devolver(uuid[]), public.compra_al_responder_dgii(), public._compra_refrescar(uuid),
  public.compra_reintentar(uuid), public.compra_reemitir(uuid)
  from public, anon, authenticated;
grant execute on function public._compra_lineas(jsonb, uuid[], boolean), public._compra_quitar(uuid, uuid[]),
  public._compra_devolver(uuid[]), public._compra_refrescar(uuid) to service_role;
grant execute on function public.compra_reintentar(uuid), public.compra_reemitir(uuid) to authenticated, service_role;
