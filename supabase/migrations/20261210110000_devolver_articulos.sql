-- =============================================================================
-- 4C · Devolución parcial (Task 2): devolver artículos de una venta de contado.
-- Diseño: docs/superpowers/specs/2026-12-10-devolucion-parcial-design.md
-- Plan:   docs/superpowers/plans/2026-12-10-devolucion-parcial.md (Task 2)
--
-- Lo que hace:
--   1. _devolucion_calcular (interna, sin grant): valida las líneas pedidas y arma la
--      nota (sus líneas y sus totales) sin escribir nada.
--   2. devolucion_vista_previa (RPC): lo que daría la nota, sin escribir nada.
--   3. devolver_articulos (RPC): la nota de crédito parcial, el dinero (y la caja), las
--      existencias y lo devuelto en la venta. Es la única que escribe lo devuelto.
--   4. annul_sale: una venta con devoluciones ya no se anula.
--
-- annul_sale se rehace desde su definición viva (comprobada por huella md5 antes de
-- tocar nada) y solo cambia lo que se dice arriba. `create or replace` conserva su
-- dueño y sus grants. create_sale_with_items no se toca.
-- =============================================================================

set local lock_timeout = '5s';

-- -----------------------------------------------------------------------------
-- 0. Huella de la función que se rehace: si alguien la cambió desde que se escribió
--    esta migración, falla sin tocar nada.
-- -----------------------------------------------------------------------------
do $$
begin
  if md5(pg_get_functiondef('public.annul_sale(uuid,text,text)'::regprocedure)) <> '81cf3f16ec1aed6d3838b52011fd2037' then
    raise exception 'annul_sale cambió desde que se escribió esta migración (md5 %). Revísala antes de aplicar.',
      md5(pg_get_functiondef('public.annul_sale(uuid,text,text)'::regprocedure));
  end if;
end;
$$;

-- -----------------------------------------------------------------------------
-- 1. El cálculo de la nota. No escribe nada: lo comparten la vista previa y la
--    devolución. p_lineas = [{"sale_item_id": uuid, "quantity": n}].
--
--    Precio cobrado de cada línea = su precio (el puesto a mano, si lo hubo) × factor.
--    El factor reparte el descuento de toda la venta: lo que se cobró sin ITBIS aparte
--    ni 10 % encima, entre lo que suman las líneas (1 si no hay diferencia).
--    Cada devolución de una línea vale lo que sube el total redondeado de lo devuelto
--    de esa línea: así lo devuelto en varias veces suma lo mismo que de una sola.
--
--    Los totales de la nota van por diferencia acumulada, para que los centavos no se
--    arrastren de una nota a otra: nota = (lo devuelto después de esta) − (lo devuelto
--    antes, lo guardado en sales.returned_*). Lo devuelto después son los totales de
--    las líneas acumuladas, o los de la factura si la venta queda en cero. Así todas
--    las notas suman exacto la factura. Como cada nota redondea aparte, sus líneas
--    pueden dar 1 centavo distinto de sus totales: ese centavo se ajusta en una línea
--    (la última gravada, como la nota de recuperación), sin tocar los totales.
-- -----------------------------------------------------------------------------
create function public._devolucion_calcular(p_sale public.sales, p_lineas jsonb)
returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  v_pedidas   jsonb;
  v_nombre    text;
  v_incluido  boolean := coalesce(p_sale.itbis_included, false);
  v_con_prop  boolean := coalesce(p_sale.propina_legal, 0) > 0;
  v_prop_incl boolean;
  v_suma      numeric;
  v_base      numeric;
  v_factor    numeric := 1;
  v_l         record;
  v_precio    numeric;
  v_monto     numeric;
  v_lineas    jsonb := '[]'::jsonb;  -- [{"bruto", "itbis"}] de la nota, para _totales_nota
  v_items     jsonb := '[]'::jsonb;  -- las líneas de la nota (mismo orden que v_lineas)
  v_acum      jsonb;                 -- [{"bruto", "itbis"}] de todo lo devuelto después de esta
  v_en_cero   boolean;
  v_obj       int;                   -- línea de la nota que lleva el ajuste de centavos
  v_delta     numeric;
  v_err       numeric;
  v_mejor     numeric;
  v_mejor_err numeric;
  v_prueba    jsonb;
  t           record;
  n_sub       numeric;
  n_itbis     numeric;
  n_prop      numeric;
  n_total     numeric;
begin
  -- Vacía.
  if p_lineas is null or jsonb_typeof(p_lineas) <> 'array' or jsonb_array_length(p_lineas) = 0 then
    raise exception 'Elige al menos un artículo.';
  end if;

  -- Las líneas pedidas en el orden en que llegan: el id solo si es un UUID y la
  -- cantidad solo si es un número (lo demás queda en null y no pasa las revisiones).
  select jsonb_agg(jsonb_build_object(
           'pos',  e.o,
           'id',   case when e.l->>'sale_item_id' ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                        then e.l->>'sale_item_id' end,
           'cant', case when jsonb_typeof(e.l->'quantity') = 'number' then e.l->'quantity' end)
         order by e.o)
    into v_pedidas
    from jsonb_array_elements(p_lineas) with ordinality e(l, o);

  -- Cada artículo es de esta venta y va una sola vez.
  if exists (select 1 from jsonb_array_elements(v_pedidas) p
              where not exists (select 1 from sale_items si
                                 where si.id = (p->>'id')::uuid and si.sale_id = p_sale.id)) then
    raise exception 'Artículo no encontrado en esta venta.';
  end if;
  if (select count(distinct (p->>'id')::uuid) from jsonb_array_elements(v_pedidas) p)
     < jsonb_array_length(v_pedidas) then
    raise exception 'Cada artículo va una sola vez en la devolución.';
  end if;

  -- Los vehículos y las piezas del taller se devuelven como siempre, no por aquí.
  if exists (select 1 from jsonb_array_elements(v_pedidas) p
               join sale_items si on si.id = (p->>'id')::uuid
              where si.vehicle_id is not null or si.service_item_id is not null) then
    raise exception 'Los vehículos y los artículos del taller no se devuelven por aquí.';
  end if;

  -- Cantidad mayor que cero, con 3 decimales como mucho (la escala de
  -- sale_items.quantity). La DGII no ve esta cantidad: la línea de la nota va con
  -- cantidad 1 y el monto de lo devuelto, así que lo vendido por libra se devuelve entero.
  if exists (select 1 from jsonb_array_elements(v_pedidas) p
              where coalesce((p->>'cant')::numeric, 0) <= 0) then
    raise exception 'La cantidad a devolver tiene que ser mayor que cero.';
  end if;
  if exists (select 1 from jsonb_array_elements(v_pedidas) p
              where (p->>'cant')::numeric <> round((p->>'cant')::numeric, 3)) then
    raise exception 'La cantidad lleva hasta 3 decimales.';
  end if;

  -- No más de lo que queda de la línea.
  select si.product_name into v_nombre
    from jsonb_array_elements(v_pedidas) p
    join sale_items si on si.id = (p->>'id')::uuid
   where (p->>'cant')::numeric > si.quantity - si.returned_quantity
   order by (p->>'pos')::int
   limit 1;
  if found then
    raise exception 'La cantidad de «%» pasa de lo que queda por devolver.', v_nombre;
  end if;

  -- El factor: lo que se cobró por las líneas entre lo que suman sus precios.
  select coalesce(sum(si.quantity * coalesce(si.custom_price, si.price)), 0)
    into v_suma
    from sale_items si
   where si.sale_id = p_sale.id;

  -- El 10 % va dentro de los precios (regla de propinaIncluidaEnLineas).
  v_prop_incl := v_incluido and v_con_prop and abs(v_suma - p_sale.total) <= 0.01;

  v_base := case
    when v_prop_incl then p_sale.total
    when v_incluido  then p_sale.total - coalesce(p_sale.propina_legal, 0)
    else p_sale.subtotal
  end;
  if v_suma > 0 and abs(v_base - v_suma) > 0.01 then
    v_factor := v_base / v_suma;
  end if;

  -- Las líneas de la nota, en el orden de las líneas de la venta (por id).
  for v_l in
    select si.id, si.product_name, si.returned_quantity,
           (p->>'cant')::numeric as devuelto,
           coalesce(si.custom_price, si.price) as precio,
           coalesce(si.itbis, false) as itbis,
           coalesce(pr.es_servicio, false) as servicio
      from jsonb_array_elements(v_pedidas) p
      join sale_items si on si.id = (p->>'id')::uuid
      left join products pr on pr.id = si.product_id
     order by si.id
  loop
    v_precio := v_l.precio * v_factor;
    v_monto := round(v_precio * (v_l.returned_quantity + v_l.devuelto), 2)
             - round(v_precio * v_l.returned_quantity, 2);
    v_lineas := v_lineas || jsonb_build_array(jsonb_build_object('bruto', v_monto, 'itbis', v_l.itbis));
    v_items := v_items || jsonb_build_array(jsonb_build_object(
      'sale_item_id', v_l.id,
      'nombre',       left(v_l.product_name, 60) || ' × ' || trim_scale(v_l.devuelto)::text,
      'cantidad',     1,
      'precio',       v_monto,
      'itbis',        v_l.itbis,
      'servicio',     v_l.servicio,
      'devuelto',     v_l.devuelto));
  end loop;

  -- ¿Le queda algo a alguna línea después de esta devolución?
  select not exists (
           select 1 from sale_items si
            where si.sale_id = p_sale.id
              and si.quantity - si.returned_quantity
                  - coalesce((select (p->>'cant')::numeric from jsonb_array_elements(v_pedidas) p
                               where (p->>'id')::uuid = si.id), 0) > 0)
    into v_en_cero;

  -- Lo devuelto después de esta nota. Queda en cero: los totales de la factura. Si no,
  -- los de las líneas acumuladas (cada línea con algo devuelto, por lo que vale todo
  -- lo devuelto de ella).
  if v_en_cero then
    n_sub   := p_sale.subtotal;
    n_itbis := p_sale.itbis_amount;
    n_prop  := coalesce(p_sale.propina_legal, 0);
    n_total := p_sale.total;
  else
    select coalesce(jsonb_agg(jsonb_build_object(
             'bruto', round(coalesce(si.custom_price, si.price) * v_factor * (si.returned_quantity + x.r), 2),
             'itbis', coalesce(si.itbis, false))), '[]'::jsonb)
      into v_acum
      from sale_items si
      cross join lateral (
        select coalesce((select (p->>'cant')::numeric from jsonb_array_elements(v_pedidas) p
                          where (p->>'id')::uuid = si.id), 0) as r) x
     where si.sale_id = p_sale.id
       and si.returned_quantity + x.r > 0;
    select * into t from _totales_nota(v_acum, v_incluido, v_con_prop, v_prop_incl);
    n_sub   := round(t.subtotal, 2);
    n_itbis := round(t.itbis, 2);
    n_prop  := round(t.propina, 2);
    n_total := round(t.total, 2);
  end if;

  -- La nota: lo de después menos lo devuelto antes.
  n_sub   := n_sub   - p_sale.returned_subtotal;
  n_itbis := n_itbis - p_sale.returned_itbis;
  n_prop  := n_prop  - p_sale.returned_propina;
  n_total := n_total - p_sale.returned_total;

  -- El centavo de diferencia entre las líneas de la nota y sus totales va en una línea:
  -- la última gravada con monto, o si no hay, la última con monto. Se queda el ajuste
  -- que mejor cuadra (en empate, el primero de la lista); los totales no se tocan.
  select z.idx into v_obj
    from (select (x.o - 1)::int as idx, (x.l->>'bruto')::numeric as bruto, (x.l->>'itbis')::boolean as itbis
            from jsonb_array_elements(v_lineas) with ordinality x(l, o)) z
   where z.bruto > 0
   order by z.itbis desc, z.idx desc
   limit 1;

  foreach v_delta in array array[0, -0.01, 0.01, -0.02, 0.02]::numeric[] loop
    if v_obj is null then
      -- Sin línea con monto no hay qué ajustar: solo se mira la nota como está.
      exit when v_delta <> 0;
      v_prueba := v_lineas;
    else
      v_monto := (v_lineas->v_obj->>'bruto')::numeric + v_delta;
      -- Un ajuste no deja la línea en cero ni en negativo.
      continue when v_monto <= 0;
      v_prueba := jsonb_set(v_lineas, array[v_obj::text, 'bruto'], to_jsonb(v_monto));
    end if;
    select * into t from _totales_nota(v_prueba, v_incluido, v_con_prop, v_prop_incl);
    v_err := greatest(abs(t.itbis - n_itbis), abs(t.propina - n_prop), abs(t.total - n_total));
    if v_mejor_err is null or v_err < v_mejor_err then
      v_mejor_err := v_err;
      v_mejor := v_delta;
    end if;
  end loop;

  if v_mejor_err is null or v_mejor_err > 0.01 then
    raise exception 'No se pudo cuadrar la nota con la factura. Escríbenos a soporte.';
  end if;
  if v_obj is not null and v_mejor <> 0 then
    v_items := jsonb_set(v_items, array[v_obj::text, 'precio'],
                         to_jsonb((v_lineas->v_obj->>'bruto')::numeric + v_mejor));
  end if;

  return jsonb_build_object(
    'items', v_items,
    'subtotal', n_sub, 'itbis_amount', n_itbis, 'propina_legal', n_prop, 'total', n_total,
    'venta_en_cero', v_en_cero);
end $$;

-- Helper interno: sin grant para nadie (lo llaman las dos RPC de abajo).
revoke all on function public._devolucion_calcular(public.sales, jsonb) from public, anon, authenticated;

-- -----------------------------------------------------------------------------
-- 2. Vista previa: las mismas revisiones de quién, de la venta y de las líneas que la
--    devolución, y lo que daría la nota. No escribe ni bloquea nada.
-- -----------------------------------------------------------------------------
create function public.devolucion_vista_previa(p_sale_id uuid, p_lineas jsonb)
returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  v_sale public.sales%rowtype;
begin
  if not (is_company_admin() or is_super_admin()) then
    raise exception 'Solo un administrador puede devolver artículos.';
  end if;

  select * into v_sale from sales where id = p_sale_id;
  if not found or (v_sale.company_id <> current_company_id() and not is_super_admin()) then
    raise exception 'Venta no encontrada.';
  end if;
  if v_sale.cancelled_at is not null then
    raise exception 'Esta venta está anulada.';
  end if;
  if v_sale.payment_method::text not in ('cash', 'card', 'transfer') or v_sale.recovered_at is not null then
    raise exception 'Solo se devuelven artículos de ventas de contado. Una venta a crédito o financiada se anula entera.';
  end if;

  return _devolucion_calcular(v_sale, p_lineas);
end $$;

revoke all on function public.devolucion_vista_previa(uuid, jsonb) from public, anon, authenticated;
grant execute on function public.devolucion_vista_previa(uuid, jsonb) to authenticated, service_role;

-- -----------------------------------------------------------------------------
-- 3. Devolver artículos: la nota de crédito parcial de una venta de contado.
--    p_refund_method: cash | card | transfer | none (por omisión, el de la venta).
--
--    OJO: devolver_articulos está copiada en 20261210120000_devoluciones_restaurante_reportes.sql
--    (esta copia más el paso 9b, el del Restaurante). Todo cambio va en las dos copias, igual.
-- -----------------------------------------------------------------------------
create function public.devolver_articulos(p_sale_id uuid, p_lineas jsonb,
                                          p_refund_method text default null,
                                          p_motivo text default null)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_sale          public.sales%rowtype;
  v_motivo        text := nullif(btrim(coalesce(p_motivo, '')), '');
  v_refund_method text;
  v_calc          jsonb;
  v_subtotal      numeric;
  v_itbis         numeric;
  v_propina       numeric;
  v_total         numeric;
  v_doc_estado    text;
  v_seq           public.ncf_sequences%rowtype;
  v_ncf           text;
  v_session       public.caja_sessions%rowtype;
  v_linea         record;
  v_user_name     text;
  v_note_id       uuid;
begin
  -- 1. Quién (la función salta RLS, así que el permiso se valida aquí).
  if not (is_company_admin() or is_super_admin()) then
    raise exception 'Solo un administrador puede devolver artículos.';
  end if;

  -- 2. La venta, bloqueada antes de leer lo devuelto: dos devoluciones a la vez se
  --    esperan, y la segunda ve lo que dejó la primera.
  select * into v_sale from sales where id = p_sale_id for update;
  if not found or (v_sale.company_id <> current_company_id() and not is_super_admin()) then
    raise exception 'Venta no encontrada.';
  end if;

  -- 3. Solo ventas de contado vivas, con motivo.
  if v_sale.cancelled_at is not null then
    raise exception 'Esta venta está anulada.';
  end if;
  if v_sale.payment_method::text not in ('cash', 'card', 'transfer') or v_sale.recovered_at is not null then
    raise exception 'Solo se devuelven artículos de ventas de contado. Una venta a crédito o financiada se anula entera.';
  end if;
  if v_motivo is null then
    raise exception 'Escribe el motivo de la devolución.';
  end if;

  -- 4. Por dónde sale el dinero: por donde entró, salvo que se pida otra vía o
  --    «Sin devolución» (none). payment_method es un enum: se compara como texto.
  v_refund_method := coalesce(p_refund_method, v_sale.payment_method::text);
  if v_refund_method not in ('cash', 'card', 'transfer', 'none') then
    raise exception 'Método de devolución no válido.';
  end if;

  -- 5. Las líneas y los totales de la nota.
  v_calc     := _devolucion_calcular(v_sale, p_lineas);
  v_subtotal := (v_calc->>'subtotal')::numeric;
  v_itbis    := (v_calc->>'itbis_amount')::numeric;
  v_propina  := (v_calc->>'propina_legal')::numeric;
  v_total    := (v_calc->>'total')::numeric;

  -- 6. El número de la nota, por el mismo camino que la anulación. Sin comprobante en
  --    la venta, la devolución queda registrada sin nota fiscal.
  if v_sale.ncf is not null then
    if v_sale.ncf ~ '^E\d{12}$' then
      if not ecf_activa(v_sale.company_id) then
        raise exception 'La facturación electrónica de esta empresa no está activa; no se puede devolver una venta con comprobante electrónico hasta reactivarla.';
      end if;

      -- En qué quedó la factura (la vigente), leída bloqueada para que no cambie
      -- mientras se decide.
      select d.estado into v_doc_estado
        from ecf_documentos d
       where d.sale_id = v_sale.id and d.reemplazado_por is null
       order by d.created_at desc
       limit 1
       for share;
      if v_doc_estado in ('por_enviar', 'enviando', 'error_datos', 'sin_cupo') then
        raise exception 'Esta venta tiene su e-CF todavía sin enviar a la DGII. Espera a que salga o reintenta el envío antes de devolver.';
      end if;
      if v_doc_estado = 'rechazado' then
        raise exception 'La DGII rechazó la factura de esta venta. Reemítela antes de devolver.';
      end if;
      v_ncf := assign_ncf(v_sale.company_id, 'nota_credito');
    else
      select * into v_seq from ncf_sequences
       where company_id = v_sale.company_id
         and tipo = 'nota_credito'
         and not electronica
         and active
         and (expires_at is null or expires_at >= company_today(v_sale.company_id))
         and current_val <= range_to
       order by created_at
       limit 1
       for update;
      if not found then
        raise exception 'No hay una secuencia de Notas de Crédito (B04) activa con números disponibles. Agrégala en Perfil de Sucursal → Facturación Fiscal.';
      end if;
      v_ncf := v_seq.prefix || lpad(v_seq.current_val::text, 8, '0');
      update ncf_sequences set current_val = current_val + 1 where id = v_seq.id;
    end if;
  end if;

  -- 7. El efectivo sale de la caja: con el módulo encendido exige caja abierta y deja
  --    la salida por el total de la nota (no por lo que el cliente entregó).
  if v_refund_method = 'cash' and caja_blocks_cash(v_sale.company_id, v_sale.branch_id) then
    raise exception 'No hay una caja abierta en esta sucursal. Abre caja antes de devolver efectivo.';
  end if;

  select name into v_user_name from profiles where id = auth.uid();

  if v_refund_method = 'cash' and v_total > 0 and is_module_enabled(v_sale.company_id, 'caja', false) then
    select * into v_session from caja_sessions
     where branch_id = v_sale.branch_id and status = 'open' for update;
    if found then
      insert into caja_movements
        (session_id, company_id, branch_id, type, amount, reason, created_by, created_by_name)
      values
        (v_session.id, v_sale.company_id, v_sale.branch_id, 'out', v_total,
         case when v_ncf is not null then 'Devolución · NC ' || v_ncf else 'Devolución de artículos' end,
         auth.uid(), v_user_name);
    end if;
  end if;

  -- 8. Existencias: lo devuelto vuelve en unidad base (cantidad × units_per de la
  --    línea), solo en los productos que las llevan.
  for v_linea in
    select si.product_id, (l->>'devuelto')::numeric * si.units_per as base_qty
      from jsonb_array_elements(v_calc->'items') l
      join sale_items si on si.id = (l->>'sale_item_id')::uuid
      join products p on p.id = si.product_id and p.company_id = v_sale.company_id
     where p.tracks_stock
  loop
    update products set stock = stock + v_linea.base_qty
     where id = v_linea.product_id and company_id = v_sale.company_id;
  end loop;

  -- 9. Lo devuelto en la línea y en la venta. Solo esta función lo escribe: levanta
  --    la marca que pide proteger_devuelto y la vuelve a bajar.
  perform set_config('sellalles.devolviendo', 'on', true);
  update sale_items si
     set returned_quantity = si.returned_quantity + (l->>'devuelto')::numeric
    from jsonb_array_elements(v_calc->'items') l
   where si.id = (l->>'sale_item_id')::uuid and si.sale_id = v_sale.id;
  update sales
     set returned_total    = returned_total + v_total,
         returned_subtotal = returned_subtotal + v_subtotal,
         returned_itbis    = returned_itbis + v_itbis,
         returned_propina  = returned_propina + v_propina
   where id = v_sale.id;
  perform set_config('sellalles.devolviendo', '', true);

  -- 10. La nota (si lleva E34, trg_ecf_encolar_nota_credito la pone en cola).
  insert into credit_notes
    (company_id, branch_id, sale_id, customer_id, ncf, ncf_modified,
     subtotal, itbis_amount, total, refund_method, reason, user_id, user_name,
     kind, items, propina_legal)
  values
    (v_sale.company_id, v_sale.branch_id, v_sale.id, v_sale.customer_id, v_ncf,
     case when v_ncf is not null then v_sale.ncf end,
     v_subtotal, v_itbis, v_total, v_refund_method, v_motivo, auth.uid(), v_user_name,
     'devolucion', v_calc->'items', v_propina)
  returning id into v_note_id;

  return jsonb_build_object(
    'credit_note_id', v_note_id,
    'ncf',            v_ncf,
    'total',          v_total,
    'itbis_amount',   v_itbis,
    'propina_legal',  v_propina,
    'refund_method',  v_refund_method,
    'venta_en_cero',  (v_calc->>'venta_en_cero')::boolean
  );
end $$;

revoke all on function public.devolver_articulos(uuid, jsonb, text, text) from public, anon, authenticated;
grant execute on function public.devolver_articulos(uuid, jsonb, text, text) to authenticated, service_role;

-- -----------------------------------------------------------------------------
-- 4. annul_sale: una venta con devoluciones ya no se anula (justo después de
--    bloquear la venta). Lo demás, igual que la definición viva.
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.annul_sale(p_sale_id uuid, p_reason text DEFAULT NULL::text, p_refund_method text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_sale          sales%rowtype;
  v_seq           ncf_sequences%rowtype;
  v_session       caja_sessions%rowtype;
  v_item          record;
  v_pay           credit_payments%rowtype;
  v_ncf           text := null;
  v_user_name     text;
  v_note_id       uuid;
  v_refund_method text;
  v_is_credit     boolean;
  v_down_paid     numeric := 0;
  v_down_method   text;
  v_voided        numeric := 0;
  v_cash_out      numeric := 0;
  v_void_reason   text;
  v_doc_estado    text;
begin
  select * into v_sale from sales where id = p_sale_id for update;
  if not found or (v_sale.company_id <> current_company_id() and not is_super_admin()) then
    raise exception 'Venta no encontrada.';
  end if;

  -- 4C: una venta con devoluciones no se anula: la nota por el total acreditaría
  -- otra vez lo ya devuelto. Lo que queda se devuelve con «Devolver artículos».
  if exists (select 1 from credit_notes where sale_id = v_sale.id and kind = 'devolucion') then
    raise exception 'Esta venta tiene devoluciones. Devuelve lo que queda en vez de anularla.';
  end if;

  -- La función es SECURITY DEFINER (salta RLS para tomar la secuencia B04 y
  -- escribir credit_notes), así que el permiso se valida aquí. V1: solo
  -- administradores de la empresa; los roles personalizados con sales:delete
  -- ven el botón pero la base los rechaza (pendiente de unificar).
  if not (is_company_admin() or is_super_admin()) then
    raise exception 'Solo un administrador puede anular ventas.';
  end if;

  if v_sale.cancelled_at is not null then
    raise exception 'Esta venta ya fue anulada.';
  end if;

  v_is_credit := v_sale.payment_status in ('credit', 'in_financing');

  if v_is_credit then
    select coalesce(sum(amount), 0), min(method::text)
      into v_down_paid, v_down_method
      from credit_payments
     where sale_id = v_sale.id and kind = 'down_payment' and voided_at is null;

    -- Abonos posteriores todavía vigentes: los que nombran la venta, los
    -- generales cuyo reparto la tocó y, para los viejos sin reparto
    -- registrado, lo que `amount_paid` tenga por encima del abono inicial.
    if exists (
         select 1 from credit_payments cp
          where cp.voided_at is null
            and cp.kind <> 'down_payment'
            and (cp.sale_id = v_sale.id
                 or exists (select 1
                              from jsonb_array_elements(coalesce(cp.allocation->'sales', '[]'::jsonb)) e
                             where e->>'sale_id' = v_sale.id::text))
       )
       or v_sale.amount_paid > v_down_paid + 0.01 then
      raise exception 'Esta venta tiene abonos posteriores al abono inicial. Anúlalos primero desde el detalle de la venta (o el estado de cuenta del cliente) y luego anula la venta.';
    end if;

    -- Sin abono inicial no hay nada que devolver.
    v_refund_method := case
      when p_refund_method = 'none' or v_down_paid <= 0 then 'none'
      else v_down_method
    end;
    if p_refund_method is not null and p_refund_method not in ('none', v_refund_method) then
      raise exception 'El abono inicial entró por %: la devolución sale por esa misma vía, o elige "Sin devolución".',
        case v_down_method when 'cash' then 'efectivo' when 'card' then 'tarjeta' else 'transferencia' end;
    end if;
  else
    -- payment_method es un enum en la base: se compara/almacena como texto aquí.
    -- Sin método explícito se asume que el dinero vuelve por donde entró; 'none'
    -- hay que pedirlo a propósito, para que no se anule sin devolver por descuido.
    v_refund_method := coalesce(p_refund_method, v_sale.payment_method::text);
  end if;

  if v_refund_method not in ('cash', 'card', 'transfer', 'none') then
    raise exception 'Método de devolución no válido.';
  end if;

  -- NCF de la nota de crédito: solo si la venta original llevó comprobante.
  -- Una venta facturada por error igual consumió su NCF, así que la nota de
  -- crédito se emite aunque no haya devolución: es lo que la deja anulada ante
  -- la DGII.
  if v_sale.ncf is not null then
    if v_sale.ncf ~ '^E\d{12}$' then
      -- Una venta con e-NCF solo se anula con una E34, y la E34 solo se emite
      -- con el e-CF activo: suspendido (o apagado) no se anula ni con una B04.
      if not ecf_activa(v_sale.company_id) then
        raise exception 'La facturación electrónica de esta empresa no está activa; no se puede anular una venta con comprobante electrónico hasta reactivarla.';
      end if;

      -- e-CF: lo que se puede hacer depende de en qué quedó el comprobante
      -- original (el vigente: el que no ha sido reemplazado por otro). Se lee
      -- bloqueado para que su estado no cambie mientras se decide.
      select d.estado into v_doc_estado
        from ecf_documentos d
       where d.sale_id = v_sale.id and d.reemplazado_por is null
       order by d.created_at desc
       limit 1
       for share;

      -- Sin enviar a la DGII no hay nada contra qué emitir la nota de crédito.
      if v_doc_estado in ('por_enviar', 'enviando', 'error_datos', 'sin_cupo') then
        raise exception 'Esta venta tiene su e-CF todavía sin enviar a la DGII. Espera a que salga o reintenta el envío antes de anularla.';
      end if;

      -- Rechazado: la DGII nunca lo aceptó, así que se anula sin nota de
      -- crédito (credit_notes.ncf queda null). En cualquier otro estado, aun
      -- recibido y sin respuesta, la E34 sale de la secuencia electrónica.
      if v_doc_estado is distinct from 'rechazado' then
        v_ncf := assign_ncf(v_sale.company_id, 'nota_credito');
      end if;
    else
      select * into v_seq from ncf_sequences
       where company_id = v_sale.company_id
         and tipo = 'nota_credito'
         and not electronica
         and active
         and (expires_at is null or expires_at >= company_today(v_sale.company_id))
         and current_val <= range_to
       order by created_at
       limit 1
       for update;
      if not found then
        raise exception 'No hay una secuencia de Notas de Crédito (B04) activa con números disponibles. Agrégala en Perfil de Sucursal → Facturación Fiscal.';
      end if;
      v_ncf := v_seq.prefix || lpad(v_seq.current_val::text, 8, '0');
      update ncf_sequences set current_val = current_val + 1 where id = v_seq.id;
    end if;
  end if;

  -- La devolución en efectivo sale de la caja: si el módulo está activo,
  -- exige caja abierta (mismo criterio que los pagos a suplidores). Sin
  -- devolución no hay salida de dinero, así que la caja no hace falta.
  if v_refund_method = 'cash' and caja_blocks_cash(v_sale.company_id, v_sale.branch_id) then
    raise exception 'No hay una caja abierta en esta sucursal. Abre caja antes de devolver efectivo.';
  end if;

  -- Reponer inventario de las líneas con producto. Los productos que no
  -- manejan existencias quedan fuera: nunca se les descontó nada al vender.
  -- Se repone en unidad base (quantity × units_per, los de la línea: la
  -- presentación pudo haberse editado o borrado después de vender).
  for v_item in
    select si.product_id, si.quantity * si.units_per as base_qty
      from sale_items si
      join products p on p.id = si.product_id and p.company_id = v_sale.company_id
     where si.sale_id = v_sale.id
       and si.product_id is not null
       and p.tracks_stock
       -- Las piezas de un caso del taller siguen en el equipo del cliente.
       and si.service_item_id is null
       -- Un vehículo vuelve con motos_anular_venta (su stock es derivado).
       and si.vehicle_id is null
  loop
    update products set stock = stock + v_item.base_qty
     where id = v_item.product_id and company_id = v_sale.company_id;
  end loop;

  select name into v_user_name from profiles where id = auth.uid();

  if v_is_credit then
    v_void_reason := 'Venta anulada' || coalesce(': ' || nullif(btrim(p_reason), ''), '');

    if v_refund_method = 'cash' and is_module_enabled(v_sale.company_id, 'caja', false) then
      select * into v_session from caja_sessions
       where branch_id = v_sale.branch_id and status = 'open' for update;
    end if;

    for v_pay in
      select * from credit_payments
       where sale_id = v_sale.id and kind = 'down_payment' and voided_at is null
       for update
    loop
      update credit_payments
         set voided_at = now(), voided_by = auth.uid(),
             voided_by_name = v_user_name, void_reason = v_void_reason
       where id = v_pay.id;
      v_voided := v_voided + v_pay.amount;

      -- Cobrado en la sesión que sigue abierta: basta con anularlo, el cierre
      -- ya no lo cuenta. Cobrado en una sesión que ya cerró con ese dinero
      -- contado: hay que sacarlo de la caja abierta ahora.
      if v_refund_method = 'cash' and v_pay.method = 'cash'
         and v_session.id is not null and v_session.opened_at > v_pay.date then
        v_cash_out := v_cash_out + v_pay.amount;
      end if;
    end loop;

    update sales set amount_paid = greatest(round(amount_paid - v_voided, 2), 0)
     where id = v_sale.id;
  end if;

  insert into credit_notes
    (company_id, branch_id, sale_id, customer_id, ncf, ncf_modified,
     subtotal, itbis_amount, total, refund_method, reason, user_id, user_name)
  values
    (v_sale.company_id, v_sale.branch_id, v_sale.id, v_sale.customer_id,
     v_ncf, v_sale.ncf, v_sale.subtotal, v_sale.itbis_amount, v_sale.total,
     v_refund_method, nullif(p_reason, ''), auth.uid(), v_user_name)
  returning id into v_note_id;

  update sales set cancelled_at = now() where id = v_sale.id;

  -- El caso del taller vuelve a quedar por cobrar.
  perform set_config('taller.cobro', 'si', true);
  update services set sale_id = null, payment_status = 'pending', amount_paid = 0
   where sale_id = v_sale.id;
  perform set_config('taller.cobro', '', true);

  -- Los vehículos de la venta vuelven a estar disponibles.
  perform public.motos_anular_venta(v_sale.id);

  if v_is_credit then
    if v_cash_out > 0 then
      insert into caja_movements
        (session_id, company_id, branch_id, type, amount, reason, created_by, created_by_name)
      values
        (v_session.id, v_sale.company_id, v_sale.branch_id, 'out', v_cash_out,
         'Devolución del abono inicial por anulación de venta'
           || case when v_ncf is not null then ' · NC ' || v_ncf else '' end,
         auth.uid(), v_user_name);
    end if;
    perform recompute_customer_balance(v_sale.customer_id);
  elsif v_refund_method = 'cash' and is_module_enabled(v_sale.company_id, 'caja', false) then
    select * into v_session from caja_sessions
     where branch_id = v_sale.branch_id and status = 'open' for update;
    if found then
      insert into caja_movements
        (session_id, company_id, branch_id, type, amount, reason, created_by, created_by_name)
      values
        (v_session.id, v_sale.company_id, v_sale.branch_id, 'out', v_sale.total,
         'Devolución por anulación de venta'
           || case when v_ncf is not null then ' · NC ' || v_ncf else '' end,
         auth.uid(), v_user_name);
    end if;
  end if;

  return jsonb_build_object(
    'credit_note_id', v_note_id,
    'ncf',            v_ncf,
    'ncf_modified',   v_sale.ncf,
    'total',          v_sale.total,
    'refund_method',  v_refund_method,
    'payments_voided', v_voided
  );
end;
$function$;
