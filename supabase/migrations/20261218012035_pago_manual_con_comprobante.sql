-- Permite al super admin registrar pagos manuales con comprobante (foto/PDF)
-- y cuenta bancaria en un solo paso, sin pasar por "por confirmar":
--   1) ALTER POLICY comprobantes_de_pago_insert para incluir is_super_admin().
--   2) avisar_comprobante_recibido solo envia correo cuando status = 'por_confirmar'.
--   3) registrar_pago_de_suscripcion envuelve record_subscription_payment y, si
--      viene archivo, guarda el comprobante ya confirmado en
--      subscription_payment_reports vinculado al pago.

ALTER POLICY comprobantes_de_pago_insert
  ON storage.objects
  WITH CHECK (
    bucket_id = 'comprobantes-de-pago'::text
    AND (
      (
        (storage.foldername(name))[1] = ((SELECT public.current_company_id()))::text
        AND (SELECT public.is_company_admin())
      )
      OR (SELECT public.is_super_admin())
    )
  );

CREATE OR REPLACE FUNCTION public.avisar_comprobante_recibido()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
declare
  v_cuenta jsonb;
begin
  -- Solo avisar cuando el cliente envia un comprobante pendiente de revision.
  if new.status <> 'por_confirmar' then
    return new;
  end if;

  v_cuenta := public._cuenta_de_suscripcion(new.company_id);

  perform public._enviar_correo_plataforma(
    'comprobante-recibido',
    public._correo_avisos_de_pago(),
    new.company_id,
    'comprobante:' || new.id,
    jsonb_build_object(
      'companyName', (select name from public.companies where id = new.company_id),
      'amount', new.amount,
      'paidAt', new.paid_at,
      'bank', new.bank_label,
      'reference', new.reference,
      'notes', new.notes,
      'reportedBy', new.reported_by_name,
      'saldo', v_cuenta ->> 'saldo',
      'cuotasPendientes', v_cuenta ->> 'cuotas_pendientes'
    )
  );
  return new;
end;
$function$;

CREATE OR REPLACE FUNCTION public.registrar_pago_de_suscripcion(
  p_company_id uuid,
  p_amount numeric,
  p_paid_at date DEFAULT NULL::date,
  p_method text DEFAULT 'transfer'::text,
  p_reference text DEFAULT NULL::text,
  p_period_start date DEFAULT NULL::date,
  p_period_end date DEFAULT NULL::date,
  p_plan_name text DEFAULT NULL::text,
  p_notes text DEFAULT NULL::text,
  p_activate boolean DEFAULT false,
  p_bank_account_id uuid DEFAULT NULL::uuid,
  p_file_path text DEFAULT NULL::text,
  p_file_name text DEFAULT NULL::text,
  p_file_mime text DEFAULT NULL::text,
  p_file_sha256 text DEFAULT NULL::text
)
RETURNS subscription_payments
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
declare
  v_name      text;
  v_banco     text;
  v_notes     text;
  v_file_path text := nullif(btrim(p_file_path), '');
  v_sha256    text := nullif(btrim(p_file_sha256), '');
  v_row       public.subscription_payments%rowtype;
begin
  if not public.is_super_admin() then
    raise exception 'Solo el super administrador puede registrar pagos.';
  end if;

  if p_bank_account_id is not null then
    select a.bank || ' · ' || initcap(a.account_type) || ' · ' || a.account_number
      into v_banco
      from public.platform_bank_accounts a
     where a.id = p_bank_account_id;
    if v_banco is null then
      raise exception 'La cuenta bancaria elegida no existe.';
    end if;
  end if;

  if v_file_path is not null then
    if split_part(v_file_path, '/', 1) <> p_company_id::text then
      raise exception 'El comprobante no pertenece a esta empresa.';
    end if;
    if not exists (
      select 1 from storage.objects
       where bucket_id = 'comprobantes-de-pago' and name = v_file_path
    ) then
      raise exception 'No se encontró el comprobante subido. Vuelve a adjuntarlo.';
    end if;
    if v_sha256 is not null and exists (
      select 1 from public.subscription_payment_reports
       where company_id = p_company_id
         and file_sha256 = v_sha256
         and status in ('por_confirmar', 'confirmado')
    ) then
      raise exception 'Ese comprobante ya fue registrado antes.';
    end if;
  end if;

  v_notes := nullif(concat_ws(' · ', nullif(btrim(p_notes), ''), v_banco), '');

  select * into v_row from public.record_subscription_payment(
    p_company_id,
    round(p_amount, 2),
    p_paid_at,
    p_method,
    nullif(btrim(p_reference), ''),
    p_period_start,
    p_period_end,
    nullif(btrim(p_plan_name), ''),
    v_notes,
    coalesce(p_activate, false)
  );

  if v_file_path is not null then
    select name into v_name from public.profiles where id = auth.uid();

    insert into public.subscription_payment_reports (
      company_id, amount, paid_at, bank_account_id, bank_label, reference, notes,
      file_path, file_name, file_mime, file_sha256,
      status, confirmed_amount, payment_id,
      reported_by, reported_by_name,
      reviewed_by, reviewed_by_name, reviewed_at
    ) values (
      p_company_id, v_row.amount, v_row.paid_at, p_bank_account_id, v_banco,
      v_row.reference, nullif(btrim(p_notes), ''),
      v_file_path, nullif(btrim(p_file_name), ''), nullif(btrim(p_file_mime), ''), v_sha256,
      'confirmado', v_row.amount, v_row.id,
      auth.uid(), v_name,
      auth.uid(), v_name, now()
    );
  end if;

  return v_row;
end;
$function$;

REVOKE ALL ON FUNCTION public.registrar_pago_de_suscripcion(
  uuid, numeric, date, text, text, date, date, text, text, boolean,
  uuid, text, text, text, text
) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION public.registrar_pago_de_suscripcion(
  uuid, numeric, date, text, text, date, date, text, text, boolean,
  uuid, text, text, text, text
) TO authenticated, service_role;
