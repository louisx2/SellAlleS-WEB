set local lock_timeout = '5s';

-- =============================================================================
-- Hotel (entrega 3, parte A): el 10 % de ley por línea.
-- Diseño: docs/superpowers/specs/2026-12-15-hotel-design.md (§5.7)
-- Plan:   docs/superpowers/plans/2026-12-23-hotel-entrega-3.md (Task A1)
--
-- Lo que hace:
--   1. `sale_items.propina`: el 10 % de cada línea (`no`, `aparte`, `incluida`; null = como antes,
--      lo decide la venta entera). La escribe la base al grabar la venta, no el navegador.
--   2. `_totales_nota` (devoluciones) aprende la regla por línea. Sin `propina` en las líneas, da
--      exactamente lo de antes.
--   3. `trg_sale_items_propina`: fuera de la venta (`sellalles.vendiendo`), nadie pone ese dato.
--
-- La regla de `_totales_nota` es la misma de `totalesConPropina` y `totalesPorLinea`
-- (src/lib/totales-venta.ts) y de sus copias del e-CF (supabase/functions/_shared/ecf/armar.ts):
-- si cambias una, cambia las otras dos.
--
-- `_totales_nota` se rehace desde su definición VIVA, con huella. Dueño, grants y search_path se
-- quedan (create or replace). No cambia `create_sale_with_items`.
--
-- Después de aplicarla se puede desplegar `ecf-emitir`, que pide `sale_items.propina` por nombre.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 0. Huella de la función que se rehace
-- -----------------------------------------------------------------------------
do $$
declare
  v_huella text := md5(pg_get_functiondef('public._totales_nota(jsonb, boolean, boolean, boolean)'::regprocedure));
begin
  if v_huella <> 'b748f4b03ce3b0782878970b7bd2a673' then
    raise exception 'public._totales_nota cambió desde que se escribió esta migración (md5 %). Revísala antes de aplicar.', v_huella;
  end if;
end;
$$;

-- -----------------------------------------------------------------------------
-- 1. La columna
-- -----------------------------------------------------------------------------
-- Ninguna tabla nueva: los permisos y las políticas de `sale_items` son los que ya tiene.
alter table public.sale_items
  add column propina text check (propina in ('no', 'aparte', 'incluida'));

comment on column public.sale_items.propina is
  'El 10 % de ley de la línea: no, aparte (se suma al precio) o incluida (ya va en el precio). Null: lo decide la venta entera.';

-- -----------------------------------------------------------------------------
-- 2. Los totales de una nota de crédito
-- -----------------------------------------------------------------------------
-- Con todas las líneas en el mismo modo se usa la cuenta de siempre. En la mezcla (N = no,
-- A = aparte, I = incluida; `g` gravado, `e` exento; sumas sin redondear):
--   ITBIS incluido: itbis = c((gN + gA) * 0.18 / 1.18 + gI / 1.28 * 0.18); baseA = gA / 1.18 + eA
--   ITBIS aparte:   itbis = c((gN + gA) * 0.18);  baseA = gA + eA;  I no se admite
--   baseI = gI / 1.28 + eI / 1.10
--   propina = 10 % de baseA + 10 % de baseI (cada uno en centavos enteros)
--   total = c(bruto) [incluido] o c(bruto + itbis) [aparte], + 10 % de baseA
--   subtotal = total - itbis - propina
CREATE OR REPLACE FUNCTION public._totales_nota(p_lineas jsonb, p_itbis_incluido boolean, p_con_propina boolean, p_propina_incluida boolean)
 RETURNS TABLE(subtotal numeric, itbis numeric, propina numeric, total numeric)
 LANGUAGE plpgsql
 IMMUTABLE
 SET search_path TO 'public'
AS $function$
declare
  v_bruto numeric; v_gravado numeric;
  v_base_g numeric; v_base_e numeric;
  v_itbis numeric; v_sub numeric; v_prop numeric; v_total numeric; v_antes numeric;
  -- El 10 % por línea.
  v_modos int; v_modo text;
  v_g_sin_incluida numeric; v_g_aparte numeric; v_g_incluida numeric;
  v_e_aparte numeric; v_e_incluida numeric;
  v_prop_aparte numeric;
begin
  select coalesce(sum((l->>'bruto')::numeric), 0),
         coalesce(sum(case when (l->>'itbis')::boolean then (l->>'bruto')::numeric else 0 end), 0)
    into v_bruto, v_gravado
    from jsonb_array_elements(p_lineas) l;

  -- Si alguna línea dice su modo (sin él = no), mandan las líneas: p_con_propina y
  -- p_propina_incluida no se miran.
  if exists (select 1 from jsonb_array_elements(p_lineas) l where l->>'propina' is not null) then
    select count(distinct coalesce(l->>'propina', 'no')), min(coalesce(l->>'propina', 'no'))
      into v_modos, v_modo
      from jsonb_array_elements(p_lineas) l;

    if v_modos = 1 then
      -- Un solo modo: la cuenta de siempre, más abajo.
      p_con_propina := v_modo <> 'no';
      p_propina_incluida := v_modo = 'incluida';
    else
      if not p_itbis_incluido
         and exists (select 1 from jsonb_array_elements(p_lineas) l where l->>'propina' = 'incluida') then
        raise exception 'El 10 %% incluido exige precios con ITBIS incluido.';
      end if;

      select coalesce(sum(x.bruto) filter (where x.gravado and x.modo <> 'incluida'), 0),
             coalesce(sum(x.bruto) filter (where x.gravado and x.modo = 'aparte'), 0),
             coalesce(sum(x.bruto) filter (where x.gravado and x.modo = 'incluida'), 0),
             coalesce(sum(x.bruto) filter (where not x.gravado and x.modo = 'aparte'), 0),
             coalesce(sum(x.bruto) filter (where not x.gravado and x.modo = 'incluida'), 0)
        into v_g_sin_incluida, v_g_aparte, v_g_incluida, v_e_aparte, v_e_incluida
        from (select (l->>'bruto')::numeric as bruto,
                     coalesce((l->>'itbis')::boolean, false) as gravado,
                     coalesce(l->>'propina', 'no') as modo
                from jsonb_array_elements(p_lineas) l) x;

      v_itbis := case when p_itbis_incluido
                      then round(v_g_sin_incluida * 0.18 / 1.18 + v_g_incluida / 1.28 * 0.18, 2)
                      else round(v_g_sin_incluida * 0.18, 2) end;
      v_base_g := case when p_itbis_incluido then v_g_aparte / 1.18 else v_g_aparte end;
      v_prop_aparte := floor((round(round(v_base_g + v_e_aparte, 2) * 100) + 5) / 10) / 100;
      v_prop := v_prop_aparte
        + floor((round(round(v_g_incluida / 1.28 + v_e_incluida / 1.10, 2) * 100) + 5) / 10) / 100;
      v_antes := case when p_itbis_incluido then round(v_bruto, 2) else round(v_bruto + v_itbis, 2) end;
      v_total := (round(v_antes * 100) + round(v_prop_aparte * 100)) / 100;
      v_sub   := (round(v_total * 100) - round(v_itbis * 100) - round(v_prop * 100)) / 100;
      return query select v_sub, v_itbis, v_prop, v_total;
      return;
    end if;
  end if;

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
end $function$;

-- -----------------------------------------------------------------------------
-- 3. El 10 % de una línea no se escribe a mano
-- -----------------------------------------------------------------------------
-- Como lo de Hotel (hotel_proteger_venta): solo se escribe mientras se graba la venta.
create function public.sale_items_proteger_propina()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if current_setting('sellalles.vendiendo', true) = 'on' then
    return new;
  end if;
  raise exception 'El 10 %% de cada línea lo pone la venta.';
end;
$$;
revoke all on function public.sale_items_proteger_propina() from public, anon, authenticated, service_role;

-- Con el `when`, una venta sin ese dato ni entra a la función.
create trigger trg_sale_items_propina
  before insert or update of propina on public.sale_items
  for each row when (new.propina is not null)
  execute function public.sale_items_proteger_propina();
