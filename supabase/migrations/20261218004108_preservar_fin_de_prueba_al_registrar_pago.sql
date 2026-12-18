-- Preserva companies.trial_ends_at cuando record_subscription_payment activa
-- una empresa: _cuenta_de_suscripcion usa trial_ends_at para saber desde qué
-- día empezar a cobrar. Ponerlo en null borraba la prueba y cobraba
-- retroactivamente los meses gratis.

CREATE OR REPLACE FUNCTION public.record_subscription_payment(
  p_company_id uuid,
  p_amount numeric,
  p_paid_at date DEFAULT NULL::date,
  p_method text DEFAULT 'transfer'::text,
  p_reference text DEFAULT NULL::text,
  p_period_start date DEFAULT NULL::date,
  p_period_end date DEFAULT NULL::date,
  p_plan_name text DEFAULT NULL::text,
  p_notes text DEFAULT NULL::text,
  p_activate boolean DEFAULT true
)
RETURNS subscription_payments
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
declare
  v_name text;
  v_row  subscription_payments%rowtype;
begin
  if not is_super_admin() then
    raise exception 'Solo el super administrador puede registrar pagos.';
  end if;
  if p_amount is null or p_amount <= 0 then
    raise exception 'El monto del pago debe ser mayor que cero.';
  end if;
  if p_method not in ('transfer','cash','card','other') then
    raise exception 'Método de pago no válido.';
  end if;
  if not exists (select 1 from companies where id = p_company_id) then
    raise exception 'Empresa no encontrada.';
  end if;

  select name into v_name from profiles where id = auth.uid();

  insert into subscription_payments
    (company_id, amount, paid_at, method, reference, period_start, period_end, plan_name, notes, recorded_by, recorded_by_name)
  values
    (p_company_id, p_amount, coalesce(p_paid_at, company_today(p_company_id)), p_method, p_reference,
     p_period_start, p_period_end, p_plan_name, p_notes, auth.uid(), v_name)
  returning * into v_row;

  -- No borrar trial_ends_at al activar: _cuenta_de_suscripcion usa esa fecha
  -- para saber cuándo terminó la prueba y desde qué día empezar a cobrar.
  -- Si se pone en null, se cobran retroactivamente los meses de prueba.
  if p_activate then
    update companies
       set status = 'active',
           paid_until = case
             when p_period_end is null then paid_until
             else greatest(p_period_end, coalesce(paid_until, p_period_end))
           end
     where id = p_company_id;
  end if;

  return v_row;
end;
$function$;
