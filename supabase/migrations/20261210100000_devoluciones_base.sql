-- 4C · Devolución parcial: la estructura. Columnas de lo devuelto, varias notas por
-- venta, protección de lo devuelto y el cálculo de los totales de la nota.
-- No toca create_sale_with_items ni ningún trigger que ya exista.

-- Los ALTER de sales, sale_items y credit_notes desisten en vez de frenar cada venta del POS.
set local lock_timeout = '5s';

-- 1. Columnas nuevas (nacen en 0, sin backfill).
alter table public.sale_items add column returned_quantity numeric(12,3) not null default 0;
alter table public.sales
  add column returned_total    numeric(12,2) not null default 0,
  add column returned_subtotal numeric(12,2) not null default 0,
  add column returned_itbis    numeric(12,2) not null default 0,
  add column returned_propina  numeric(12,2) not null default 0;
alter table public.credit_notes add column propina_legal numeric(12,2);

comment on column public.sale_items.returned_quantity is
  'Cantidad ya devuelta de la línea. La escribe solo «Devolver artículos»; nace en 0.';
comment on column public.sales.returned_total is
  'Total devuelto de la venta (con ITBIS y propina). Lo escribe solo «Devolver artículos»; nace en 0.';
comment on column public.sales.returned_subtotal is
  'Subtotal devuelto de la venta. Lo escribe solo «Devolver artículos»; nace en 0.';
comment on column public.sales.returned_itbis is
  'ITBIS devuelto de la venta. Lo escribe solo «Devolver artículos»; nace en 0.';
comment on column public.sales.returned_propina is
  'Propina legal devuelta de la venta. La escribe solo «Devolver artículos»; nace en 0.';
comment on column public.credit_notes.propina_legal is
  'Propina legal de la nota. La escribe solo «Devolver artículos»; es null en las demás notas.';

-- 2. Varias notas por venta: una sola «entera» (anulación o recuperación), las de
-- devolución pueden ser varias.
alter table public.credit_notes drop constraint credit_notes_sale_id_key;
create unique index credit_notes_una_entera_por_venta on public.credit_notes (sale_id)
  where kind in ('anulacion', 'recuperacion');
create index credit_notes_sale_id_idx on public.credit_notes (sale_id);

alter table public.credit_notes drop constraint credit_notes_kind_check;
alter table public.credit_notes add constraint credit_notes_kind_check
  check (kind in ('anulacion', 'recuperacion', 'devolucion'));
alter table public.credit_notes drop constraint credit_notes_items_solo_recuperacion;
alter table public.credit_notes add constraint credit_notes_items_solo_recuperacion
  check (items is null or kind in ('recuperacion', 'devolucion'));
alter table public.credit_notes add constraint credit_notes_devolucion_con_items
  check (kind <> 'devolucion' or items is not null);
alter table public.credit_notes add constraint credit_notes_propina_solo_devolucion
  check (propina_legal is null or kind = 'devolucion');

-- 3. Lo devuelto solo lo cambia «Devolver artículos» (que levanta la marca).
create function public.proteger_devuelto() returns trigger
language plpgsql set search_path = public as $$
declare v_cambia boolean;
begin
  if tg_table_name = 'sales' then
    if tg_op = 'INSERT' then
      v_cambia := new.returned_total <> 0 or new.returned_subtotal <> 0
               or new.returned_itbis <> 0 or new.returned_propina <> 0;
    else
      v_cambia := new.returned_total is distinct from old.returned_total
               or new.returned_subtotal is distinct from old.returned_subtotal
               or new.returned_itbis is distinct from old.returned_itbis
               or new.returned_propina is distinct from old.returned_propina;
    end if;
  else
    if tg_op = 'INSERT' then
      v_cambia := new.returned_quantity <> 0;
    else
      v_cambia := new.returned_quantity is distinct from old.returned_quantity;
    end if;
  end if;

  if v_cambia and (tg_op = 'INSERT'
                   or current_setting('sellalles.devolviendo', true) is distinct from 'on') then
    raise exception 'Lo devuelto solo lo cambia «Devolver artículos».';
  end if;
  return new;
end $$;

revoke all on function public.proteger_devuelto() from public, anon, authenticated;

create trigger trg_proteger_devuelto before insert or update on public.sales
  for each row execute function public.proteger_devuelto();
create trigger trg_proteger_devuelto before insert or update on public.sale_items
  for each row execute function public.proteger_devuelto();

-- 4. Totales de la nota, con la misma regla de la factura:
-- totalesConPropina (supabase/functions/_shared/ecf/armar.ts) con propina, y la
-- rama sin propina de armarEcf. p_lineas = [{"bruto": n, "itbis": bool}].
create function public._totales_nota(p_lineas jsonb, p_itbis_incluido boolean,
                                     p_con_propina boolean, p_propina_incluida boolean)
returns table (subtotal numeric, itbis numeric, propina numeric, total numeric)
language plpgsql immutable set search_path = public as $$
declare
  v_bruto numeric; v_gravado numeric;
  v_base_g numeric; v_base_e numeric;
  v_itbis numeric; v_sub numeric; v_prop numeric; v_total numeric; v_antes numeric;
begin
  select coalesce(sum((l->>'bruto')::numeric), 0),
         coalesce(sum(case when (l->>'itbis')::boolean then (l->>'bruto')::numeric else 0 end), 0)
    into v_bruto, v_gravado
    from jsonb_array_elements(p_lineas) l;

  if not p_con_propina then
    v_itbis := case when p_itbis_incluido then round(v_gravado * 0.18 / 1.18, 2)
                    else round(v_gravado * 0.18, 2) end;
    v_sub   := case when p_itbis_incluido then round(v_bruto - v_itbis, 2) else round(v_bruto, 2) end;
    v_total := case when p_itbis_incluido then round(v_bruto, 2) else round(v_bruto + v_itbis, 2) end;
    return query select v_sub, v_itbis, 0::numeric, v_total;
    return;
  end if;

  if p_propina_incluida and not p_itbis_incluido then
    raise exception 'El 10 %% incluido exige precios con ITBIS incluido.';
  end if;

  if p_propina_incluida then
    v_base_g := v_gravado / 1.28;
    v_base_e := (v_bruto - v_gravado) / 1.10;
    v_itbis  := round(v_base_g * 0.18, 2);
    v_prop   := floor((round(round(v_base_g + v_base_e, 2) * 100) + 5) / 10) / 100;
    v_total  := round(v_bruto, 2);
    v_sub    := (round(v_total * 100) - round(v_itbis * 100) - round(v_prop * 100)) / 100;
    return query select v_sub, v_itbis, v_prop, v_total;
    return;
  end if;

  v_itbis := case when p_itbis_incluido then round(v_gravado * 0.18 / 1.18, 2)
                  else round(v_gravado * 0.18, 2) end;
  v_sub   := round(case when p_itbis_incluido then v_bruto - v_itbis else v_bruto end, 2);
  v_prop  := floor((round(v_sub * 100) + 5) / 10) / 100;
  v_antes := case when p_itbis_incluido then round(v_bruto, 2) else round(v_bruto + v_itbis, 2) end;
  v_total := (round(v_antes * 100) + round(v_prop * 100)) / 100;
  return query select v_sub, v_itbis, v_prop, v_total;
end $$;

-- Helper interno: sin grant para nadie (lo llaman las funciones security definer).
revoke all on function public._totales_nota(jsonb, boolean, boolean, boolean)
  from public, anon, authenticated;
