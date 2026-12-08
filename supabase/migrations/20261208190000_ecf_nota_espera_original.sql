-- e-CF: la nota de crédito (E34) espera a que la DGII acepte la factura que anula.
--
-- Caso (demo, TesteCF, 2026-12-08): la E320000000023 se emitió a las 18:47 y
-- quedó `recibido`; a las 18:53 se anuló la venta y la E340000000010 salió
-- enseguida. La DGII la rechazó con el código 614, «El eNCF modificado no ha
-- sido emitido.»: para la DGII la factura todavía no existía. Las E32 de la demo
-- han tardado de 2 minutos a horas en quedar aceptadas.
--
-- Qué cambia:
--   * Una E34 no se reserva ni se envía mientras el e-CF vigente de la venta que
--     modifica no esté `aceptado` o `aceptado_condicional`. Se queda `por_enviar`
--     y sale sola en la vuelta del cron que sigue a la aceptación. Lo mismo vale
--     para la nota de una venta recuperada (Motopréstamos 4B).
--   * Si la DGII rechaza esa factura, la nota ya no tiene contra qué ir: pasa a
--     `error_datos` con el motivo y no se envía (Reintentar tampoco la manda).
--   * Una E34 rechazada se reemite con `reemitir_nota_credito`: un E34 nuevo de
--     la secuencia, que también espera a la factura si hace falta. Igual que
--     `reemitir_ecf` con las ventas.
--   * El resumen diario no cuenta como atascada la nota que espera a propósito:
--     la nombra aparte cuando lleva más de 24 horas esperando.
--
-- `annul_sale` no cambia: con la factura `recibido` sigue anulando y tomando el
-- E34 de la secuencia; lo que cambia es cuándo sale.
--
-- Definiciones base: las vivas al 2026-12-08 (pg_get_functiondef), no las del repo.

-- ---------------------------------------------------------------------------
-- Estado de la factura que modifica una nota
-- ---------------------------------------------------------------------------

-- El estado del e-CF vigente (el más reciente sin reemplazar) de la venta de la
-- nota. null si la nota no existe o la venta no tiene e-CF. Es el mismo documento
-- del que `ecf-emitir` toma el e-NCF modificado.
create or replace function public.ecf_estado_original_de_nota(p_credit_note_id uuid)
returns text
language sql
stable
security definer
set search_path to 'public'
as $$
  select d.estado
    from public.credit_notes n
    join public.ecf_documentos d on d.sale_id = n.sale_id and d.reemplazado_por is null
   where n.id = p_credit_note_id
   order by d.created_at desc, d.id desc
   limit 1
$$;

-- ¿Puede salir ya el e-CF de esta nota? Sí si la factura está aceptada, o si la
-- venta no tiene e-CF (no hay nada que esperar). No mientras la DGII no la
-- acepte, ni si la rechazó.
create or replace function public.ecf_nota_puede_salir(p_credit_note_id uuid)
returns boolean
language sql
stable
security definer
set search_path to 'public'
as $$
  select coalesce(
    public.ecf_estado_original_de_nota(p_credit_note_id) in ('aceptado', 'aceptado_condicional'),
    true
  )
$$;

revoke all on function public.ecf_estado_original_de_nota(uuid) from public, anon, authenticated;
revoke all on function public.ecf_nota_puede_salir(uuid) from public, anon, authenticated;
grant execute on function public.ecf_estado_original_de_nota(uuid) to service_role;
grant execute on function public.ecf_nota_puede_salir(uuid) to service_role;

-- ---------------------------------------------------------------------------
-- Cola del cron: la nota que espera no se pide; la que ya no puede ir se marca
-- ---------------------------------------------------------------------------

create or replace function public.ecf_documentos_por_enviar(p_limite integer default 50)
returns setof uuid
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_mes timestamptz := date_trunc('month', now() at time zone 'utc') at time zone 'utc';
  -- Tope de documentos por empresa y ambiente en cada pasada.
  c_tope_por_empresa constant int := 10;
begin
  update public.ecf_documentos d
     set estado             = 'por_enviar',
         proximo_intento_at = now(),
         estado_at          = now(),
         updated_at         = now()
    from public.ecf_config c
   where c.company_id = d.company_id
     and d.estado = 'sin_cupo'
     and public.ecf_activa(d.company_id)
     and (coalesce(d.estado_at, d.created_at) < v_mes
          or coalesce(d.estado_at, d.created_at) < c.updated_at);

  -- Una nota cuya factura rechazó la DGII nunca va a ser aceptada (614: el
  -- e-NCF modificado no existe para la DGII). No se envía: queda con el motivo
  -- a la vista de quien resuelve los comprobantes con problemas.
  update public.ecf_documentos d
     set estado       = 'error_datos',
         ultimo_error = 'La DGII rechazó ' || o.encf
                        || ', el comprobante que esta nota de crédito anula: la nota no se envía.',
         estado_at    = now(),
         updated_at   = now()
    from public.credit_notes n
   cross join lateral (
     select x.encf, x.estado
       from public.ecf_documentos x
      where x.sale_id = n.sale_id and x.reemplazado_por is null
      order by x.created_at desc, x.id desc
      limit 1
   ) o
   where n.id = d.credit_note_id
     and d.estado = 'por_enviar'
     and o.estado = 'rechazado';

  return query
  select e.id
    from (
      select d.id, d.created_at,
             row_number() over (partition by d.company_id, d.ambiente
                                order by d.created_at, d.id) as pos
        from public.ecf_documentos d
       where public.ecf_activa(d.company_id)
         and ((d.estado = 'por_enviar'
               and d.proximo_intento_at <= now()
               and d.created_at < now() - interval '1 minute')
              or (d.estado = 'enviando'
                  and coalesce(d.reservado_hasta, '-infinity') <= now()))
         -- La nota de crédito espera a que la DGII acepte la factura que anula.
         and (d.credit_note_id is null or public.ecf_nota_puede_salir(d.credit_note_id))
    ) e
   where e.pos <= c_tope_por_empresa
   order by e.created_at, e.id
   limit p_limite;
end;
$$;

-- ---------------------------------------------------------------------------
-- Reserva: también la pide el punto de venta al anular (ecf-emitir con
-- creditNoteId). Si la nota espera, no se reserva y la función devuelve el
-- documento `por_enviar` tal cual.
-- ---------------------------------------------------------------------------

create or replace function public.ecf_reservar_documento(p_id uuid)
returns setof public.ecf_documentos
language sql
security definer
set search_path to 'public'
as $$
  update public.ecf_documentos
     set estado          = 'enviando',
         reservado_hasta = now() + interval '2 minutes',
         intentos        = intentos + 1,
         updated_at      = now()
   where id = p_id
     and public.ecf_activa(company_id)
     and ((estado = 'por_enviar' and proximo_intento_at <= now())
          or (estado = 'enviando' and coalesce(reservado_hasta, '-infinity') <= now()))
     and (credit_note_id is null or public.ecf_nota_puede_salir(credit_note_id))
  returning *;
$$;

-- ---------------------------------------------------------------------------
-- Reintentar: una nota cuya factura rechazó la DGII no se vuelve a poner en cola
-- ---------------------------------------------------------------------------

create or replace function public.ecf_reintentar(p_documento uuid)
returns void
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_doc ecf_documentos%rowtype;
begin
  select * into v_doc from ecf_documentos where id = p_documento for update;
  if not found or (v_doc.company_id <> current_company_id() and not is_super_admin()) then
    raise exception 'Comprobante no encontrado.';
  end if;

  if not (is_company_admin() or is_super_admin()) then
    raise exception 'Solo un administrador puede reintentar comprobantes.';
  end if;

  if v_doc.estado not in ('error_datos', 'sin_cupo') then
    raise exception 'Solo se puede reintentar un comprobante con error o sin cupo.';
  end if;

  if v_doc.credit_note_id is not null
     and ecf_estado_original_de_nota(v_doc.credit_note_id) = 'rechazado' then
    raise exception 'La DGII rechazó el comprobante que esta nota de crédito anula: la nota no se puede enviar.';
  end if;

  update ecf_documentos
     set estado = 'por_enviar', proximo_intento_at = now(), updated_at = now()
   where id = v_doc.id;
end;
$$;

-- ---------------------------------------------------------------------------
-- Reemitir una nota de crédito rechazada por la DGII
-- ---------------------------------------------------------------------------

-- Igual que `reemitir_ecf` con una venta: la nota recibe un E34 nuevo de la
-- secuencia, el documento rechazado queda reemplazado y `credit_notes.ncf` pasa
-- al número nuevo (es el que vale en el 607). El documento nuevo sale cuando la
-- factura que anula esté aceptada.
create or replace function public.reemitir_nota_credito(p_credit_note_id uuid)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_nota     credit_notes%rowtype;
  v_doc      ecf_documentos%rowtype;
  v_original text;
  v_encf     text;
  v_nuevo    uuid;
begin
  select * into v_nota from credit_notes where id = p_credit_note_id for update;
  if not found or (v_nota.company_id <> current_company_id() and not is_super_admin()) then
    raise exception 'Nota de crédito no encontrada.';
  end if;

  if not (is_company_admin() or is_super_admin()) then
    raise exception 'Solo un administrador puede reemitir comprobantes.';
  end if;

  select * into v_doc
    from ecf_documentos
   where credit_note_id = v_nota.id and reemplazado_por is null
   order by created_at desc, id desc
   limit 1
   for update;
  if not found or v_doc.estado <> 'rechazado' then
    raise exception 'Solo se puede reemitir una nota de crédito rechazada por la DGII.';
  end if;

  v_original := ecf_estado_original_de_nota(v_nota.id);
  if v_original = 'rechazado' then
    raise exception 'La DGII rechazó el comprobante que esta nota anula: no hace falta otra nota de crédito.';
  end if;

  -- Sin e-CF activo assign_ncf devolvería una B04: no es lo que se reemite.
  if not ecf_activa(v_nota.company_id) then
    raise exception 'La facturación electrónica no está activa para esta empresa.';
  end if;

  v_encf := assign_ncf(v_nota.company_id, 'nota_credito');

  insert into ecf_documentos (company_id, branch_id, credit_note_id, tipo_ecf, encf, ambiente, estado)
  select v_nota.company_id, v_nota.branch_id, v_nota.id, 34, v_encf, c.ambiente, 'por_enviar'
    from ecf_config c
   where c.company_id = v_nota.company_id
  returning id into v_nuevo;
  if v_nuevo is null then
    raise exception 'La empresa no tiene configurada la facturación electrónica.';
  end if;

  update ecf_documentos set reemplazado_por = v_nuevo, updated_at = now() where id = v_doc.id;
  update credit_notes set ncf = v_encf where id = v_nota.id;

  return jsonb_build_object('documento_id', v_nuevo, 'encf', v_encf, 'espera_original',
                            not ecf_nota_puede_salir(v_nota.id));
end;
$$;

revoke all on function public.reemitir_nota_credito(uuid) from public, anon;
grant execute on function public.reemitir_nota_credito(uuid) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Resumen diario: la nota que espera a propósito no es un documento atascado
-- ---------------------------------------------------------------------------

create or replace function public._ecf_avisos_lineas()
returns jsonb
language sql
stable
security definer
set search_path to 'public'
as $$
  with
  mes as (
    -- El cupo de MSeller reinicia el día 1 del mes en UTC, igual que ecf_uso.
    select date_trunc('month', now() at time zone 'utc')::date as periodo
  ),
  cupo as (
    -- 80% o más de cualquiera de los dos cupos. Un cupo en cero no se puede medir.
    select 1 as orden, e.name as empresa,
           'Cupo: ' || e.name || ' lleva ' || u.comprobantes || ' de ' || c.cupo_comprobantes
             || ' comprobantes (' || coalesce(floor(u.comprobantes * 100.0 / nullif(c.cupo_comprobantes, 0)), 0)::int
             || '%) y ' || u.requests || ' de ' || c.cupo_requests
             || ' requests (' || coalesce(floor(u.requests * 100.0 / nullif(c.cupo_requests, 0)), 0)::int
             || '%) este mes.' as linea
      from public.ecf_config c
      join public.ecf_uso u on u.company_id = c.company_id and u.periodo = (select periodo from mes)
      join public.companies e on e.id = c.company_id
     where (c.cupo_comprobantes > 0 and u.comprobantes * 100 >= c.cupo_comprobantes * 80)
        or (c.cupo_requests > 0 and u.requests * 100 >= c.cupo_requests * 80)
  ),
  docs as (
    -- Creados o cambiados de estado en las últimas 24 horas. Los que ya se
    -- reemitieron (reemplazado_por) no cuentan: ya tienen quien los sustituya.
    select 2 as orden, e.name as empresa,
           'Documentos: ' || e.name || ': '
             || concat_ws(', ',
                  case when x.rechazados > 0
                       then x.rechazados || case when x.rechazados = 1 then ' rechazado' else ' rechazados' end end,
                  case when x.errores > 0 then x.errores || ' con error de datos' end,
                  case when x.sin_cupo > 0 then x.sin_cupo || ' sin cupo' end)
             || ' (' || array_to_string(x.encfs[1:5], ', ')
             || case when x.total > 5 then ' y otros' else '' end || ').' as linea
      from (
        select d.company_id,
               count(*) as total,
               count(*) filter (where d.estado = 'rechazado') as rechazados,
               count(*) filter (where d.estado = 'error_datos') as errores,
               count(*) filter (where d.estado = 'sin_cupo') as sin_cupo,
               array_agg(d.encf order by d.created_at, d.encf) as encfs
          from public.ecf_documentos d
         where d.estado in ('rechazado', 'error_datos', 'sin_cupo')
           and d.reemplazado_por is null
           and greatest(d.created_at, d.estado_at) >= now() - interval '24 hours'
         group by d.company_id
      ) x
      join public.companies e on e.id = x.company_id
  ),
  atascados as (
    select 3 as orden, e.name as empresa,
           'Documentos: ' || e.name || ': ' || x.n
             || case when x.n = 1 then x.uno else x.varios end as linea
      from (
        select d.company_id, count(*) as n,
               ' comprobante sin enviar desde hace más de 6 horas.' as uno,
               ' comprobantes sin enviar desde hace más de 6 horas.' as varios
          from public.ecf_documentos d
         where d.estado in ('por_enviar', 'enviando')
           and d.created_at < now() - interval '6 hours'
           and (d.credit_note_id is null or public.ecf_nota_puede_salir(d.credit_note_id))
         group by d.company_id
        union all
        -- Esperan a propósito (ver ecf_nota_puede_salir); si la factura sigue sin
        -- respuesta, la línea de las 48 horas ya la nombra.
        select d.company_id, count(*),
               ' nota de crédito esperando desde hace más de 24 horas a que la DGII acepte la factura que anula.',
               ' notas de crédito esperando desde hace más de 24 horas a que la DGII acepte la factura que anulan.'
          from public.ecf_documentos d
         where d.estado in ('por_enviar', 'enviando')
           and d.credit_note_id is not null
           and d.created_at < now() - interval '24 hours'
           and not public.ecf_nota_puede_salir(d.credit_note_id)
         group by d.company_id
        union all
        select d.company_id, count(*),
               ' comprobante sin respuesta de la DGII desde hace más de 48 horas.',
               ' comprobantes sin respuesta de la DGII desde hace más de 48 horas.'
          from public.ecf_documentos d
         where d.estado = 'recibido'
           and coalesce(d.enviado_at, d.created_at) < now() - interval '48 hours'
         group by d.company_id
      ) x
      join public.companies e on e.id = x.company_id
  ),
  cert as (
    -- Vence en 30 días o menos; uno ya vencido se sigue avisando cada día.
    select 4 as orden, e.name as empresa,
           'Certificado: el de ' || e.name
             || case
                  when c.certificado_vence < current_date
                    then ' venció el ' || to_char(c.certificado_vence, 'DD/MM/YYYY') || '.'
                  when c.certificado_vence = current_date
                    then ' vence hoy.'
                  else ' vence el ' || to_char(c.certificado_vence, 'DD/MM/YYYY')
                       || ' (en ' || (c.certificado_vence - current_date)
                       || case when c.certificado_vence - current_date = 1 then ' día).' else ' días).' end
                end as linea
      from public.ecf_config c
      join public.companies e on e.id = c.company_id
     where c.certificado_vence is not null
       and c.certificado_vence <= current_date + 30
  )
  select coalesce(jsonb_agg(to_jsonb(t.linea) order by t.orden, t.empresa, t.linea), '[]'::jsonb)
    from (select * from cupo
          union all select * from docs
          union all select * from atascados
          union all select * from cert) t;
$$;
