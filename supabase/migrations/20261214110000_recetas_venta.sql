-- =============================================================================
-- 4D · Recetas (Task 2): al vender bajan los ingredientes; anular y devolver los reponen.
-- Diseño: docs/superpowers/specs/2026-12-14-recetas-design.md
-- Plan:   docs/superpowers/plans/2026-12-14-recetas.md (Task 2)
--
-- Lo que hace:
--   1. sale_item_ingredients: la copia de lo que bajó cada línea vendida (ingrediente,
--      cantidad, costo de ese momento y lo que volvió).
--   2. _receta_descontar: baja los ingredientes de la línea (plato + opciones elegidas),
--      deja las copias y da el costo de la línea. Sin receta no hace nada.
--   3. decrement_product_stock_for_sale_item: la llama, y un ingrediente vendido solo
--      baja aunque no alcance.
--   4. annul_sale: devuelve lo que guardan las copias de la venta.
--   5. devolver_articulos: devuelve la parte de lo devuelto de un plato que no se llegó a
--      hacer (pendiente o en cocina).
--
-- El candado de las recetas: en una empresa con alguna receta, cada línea vendida (de
-- cualquier artículo, también los normales) toma pg_advisory_xact_lock(hashtextextended(
-- 'recetas:' || company_id, 0)) antes de bloquear ninguna fila, y anular, devolver y
-- guardar_receta toman el mismo antes de tocar existencias. Así dos ventas que comparten
-- ingredientes no se bloquean una a otra en orden cruzado (Postgres abortaría una con
-- «deadlock detected»): van una detrás de otra por empresa. Sin recetas en la empresa no
-- se toma nunca (un exists por recipe_items_company_idx). Anular bloquea antes la fila del
-- cliente de la venta, como una venta a ese cliente (cliente → candado), y devolver la toma
-- «for key share» (la que pide su nota de crédito) también antes del candado.
--
-- La venta nunca se cae por ingredientes: su existencia puede quedar en negativo. Las tres
-- funciones vivas se rehacen desde su definición viva (comprobada por huella md5 antes de
-- tocar nada) y solo cambia lo que se dice arriba. `create or replace` conserva su dueño y
-- sus grants. create_sale_with_items no se toca. Sin recetas todo da lo mismo que hoy.
-- =============================================================================

set local lock_timeout = '5s';

-- -----------------------------------------------------------------------------
-- 0. Huellas de las funciones vivas que se rehacen: si alguien cambió una desde que se
--    escribió esta migración, falla sin tocar nada.
-- -----------------------------------------------------------------------------
do $$
declare
  v_fn  text;
  v_md5 text;
begin
  for v_fn, v_md5 in
    select h.fn, h.md5 from (values
      ('decrement_product_stock_for_sale_item()', 'cf1f1e43bbecb9927c2ec570d7ad9a50'),
      ('annul_sale(uuid,text,text)', 'fce446e4acad7d4d7d56f7306f3d786f'),
      ('devolver_articulos(uuid,jsonb,text,text)', '4ad7419d42d1d5b37faad8c43dee4f5b')
    ) h(fn, md5)
  loop
    if (select md5(prosrc) from pg_proc where oid = ('public.' || v_fn)::regprocedure) is distinct from v_md5 then
      raise exception 'La función % cambió; vuelve a tomar su definición viva.', split_part(v_fn, '(', 1);
    end if;
  end loop;
end;
$$;

-- -----------------------------------------------------------------------------
-- 1. La copia de lo que bajó cada línea vendida. Sin claves únicas compuestas: dos
--    columnas con FK en una clave primaria o única harían que PostgREST la tome por
--    tabla puente entre sale_items y products (embeds en 300). La FK a sale_items es
--    diferida: la copia nace en el trigger before insert, antes que su línea.
-- -----------------------------------------------------------------------------
create table public.sale_item_ingredients (
  id                uuid primary key default gen_random_uuid(),
  company_id        uuid not null,
  sale_item_id      uuid not null references public.sale_items(id) on delete cascade deferrable initially deferred,
  ingredient_id     uuid not null references public.products(id) on delete restrict,
  quantity          numeric(12,3) not null,
  cost              numeric(12,4) not null default 0,
  returned_quantity numeric(12,3) not null default 0,
  created_at        timestamptz not null default now()
);
create index sale_item_ingredients_sale_item_idx on public.sale_item_ingredients(sale_item_id);
create index sale_item_ingredients_ingredient_idx on public.sale_item_ingredients(ingredient_id);

comment on table public.sale_item_ingredients is
  'Lo que bajó cada línea vendida por su receta: ingrediente, cantidad (quantity), costo por unidad base en ese momento (cost) y lo que volvió al anular o devolver (returned_quantity). Solo la escriben las funciones de la venta.';

alter table public.sale_item_ingredients enable row level security;
create policy sale_item_ingredients_select on public.sale_item_ingredients
  for select using (company_id = public.current_company_id() or public.is_super_admin());

revoke all on public.sale_item_ingredients from public, anon, authenticated;
grant select on public.sale_item_ingredients to authenticated;
grant all on public.sale_item_ingredients to service_role;

-- -----------------------------------------------------------------------------
-- 2. Bajar los ingredientes de una línea vendida. La llama el trigger de la venta, que
--    corre como el usuario: por eso authenticated la ejecuta, y por eso solo funciona
--    dentro de un trigger y con una línea de la empresa del usuario.
--    Por ingrediente: (receta del plato + recetas de las opciones elegidas) × cantidad ×
--    unidades de la presentación, redondeado a 3 decimales. Las opciones salen de la
--    copia congelada del plato del pedido. Baja sin comprobar nada (la venta nunca se cae
--    por ingredientes) y deja una copia por ingrediente.
--    Devuelve el costo por unidad de la línea: unidades × (receta del plato, o su costo si
--    no tiene, + recetas de las opciones). Sin ninguna receta, null y no hace nada.
-- -----------------------------------------------------------------------------
create function public._receta_descontar(p_item public.sale_items) returns numeric
language plpgsql security definer set search_path = public as $$
declare
  v_opciones uuid[] := '{}';
  v_base     numeric;
  v_extra    numeric;
  v_l        record;
begin
  if pg_trigger_depth() = 0 then
    raise exception 'Solo se usa al grabar una venta.';
  end if;

  -- Las opciones elegidas del plato del pedido (solo si es el plato de esta línea).
  if p_item.restaurant_item_id is not null then
    select coalesce(array_agg((e ->> 'optionId')::uuid), '{}') into v_opciones
      from public.restaurant_order_items it
      cross join lateral jsonb_array_elements(it.options) e
     where it.id = p_item.restaurant_item_id
       and it.company_id = p_item.company_id
       and it.product_id = p_item.product_id
       and nullif(e ->> 'optionId', '') is not null;
  end if;

  -- Sin receta en el plato ni en sus opciones: como hoy.
  if not exists (
    select 1 from public.recipe_items r
     where r.company_id = p_item.company_id
       and (r.product_id = p_item.product_id or r.option_id = any (v_opciones))
  ) then
    return null;
  end if;

  if p_item.company_id is distinct from public.current_company_id() then
    raise exception 'Solo se usa al grabar una venta.';
  end if;

  -- En orden de ingrediente. Lo que evita que dos ventas a la vez se bloqueen una a otra
  -- no es este orden (cada línea solo ordena sus propios ingredientes, no los de las
  -- demás líneas de la venta): es el candado de las recetas de la empresa, que el trigger
  -- de la venta toma en cada línea antes de llamar aquí.
  for v_l in
    select r.ingredient_id, i.cost,
           round(sum(r.quantity) * p_item.quantity * p_item.units_per, 3) as cantidad
      from public.recipe_items r
      join public.products i on i.id = r.ingredient_id
     where r.company_id = p_item.company_id
       and (r.product_id = p_item.product_id or r.option_id = any (v_opciones))
     group by r.ingredient_id, i.cost
     order by r.ingredient_id
  loop
    update public.products set stock = stock - v_l.cantidad
     where id = v_l.ingredient_id and company_id = p_item.company_id;
    insert into public.sale_item_ingredients (company_id, sale_item_id, ingredient_id, quantity, cost)
    values (p_item.company_id, p_item.id, v_l.ingredient_id, v_l.cantidad, v_l.cost);
  end loop;

  v_base := coalesce(public._receta_costo(p_item.product_id),
                     (select p.cost from public.products p where p.id = p_item.product_id), 0);
  select coalesce(sum(x.costo), 0) into v_extra
    from (select round(sum(r.quantity * i.cost), 2) as costo
            from public.recipe_items r
            join public.products i on i.id = r.ingredient_id
           where r.company_id = p_item.company_id
             and r.option_id = any (v_opciones)
           group by r.option_id) x;

  return round(p_item.units_per * (v_base + v_extra), 2);
end $$;

revoke all on function public._receta_descontar(public.sale_items) from public, anon, authenticated;
grant execute on function public._receta_descontar(public.sale_items) to authenticated, service_role;

-- -----------------------------------------------------------------------------
-- 3. El trigger de la venta (definición viva). Cambia:
--    - después de validar la cantidad, si la empresa tiene alguna receta, toma el candado
--      de las recetas de la empresa antes de bloquear ninguna fila (en la primera línea
--      con artículo lo toma; en las siguientes ya lo tiene y no espera). Va en toda línea
--      con artículo, no solo en las de platos: con el candado solo en esas, la venta
--      [A normal, plato X] y la venta [plato Y, A] se esperarían en cruz (la fila de A
--      contra el candado);
--    - _receta_descontar baja los ingredientes de la línea y, si había receta, la línea
--      lleva su costo;
--    - un artículo que es ingrediente de alguna receta baja aunque no alcance.
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.decrement_product_stock_for_sale_item()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
declare
  v_company uuid;
  v_costo   numeric;
begin
  -- Línea de un caso del taller: la pieza salió del inventario al agregarla al
  -- caso. taller_vincular_venta comprueba que la línea sea de verdad del caso.
  if new.service_item_id is not null then
    return new;
  end if;

  -- Línea de un vehículo: el stock baja cuando motos_vincular_venta lo marca
  -- vendido (el stock de un artículo-vehículo es derivado de sus unidades).
  if new.vehicle_id is not null then
    return new;
  end if;

  if new.product_id is null then
    return new;
  end if;

  -- Un artículo-vehículo sin chasis elegido (cotización convertida, app vieja):
  -- mejor esto que un "Stock insuficiente" que nadie entiende.
  if exists (select 1 from public.products where id = new.product_id and is_vehicle) then
    raise exception 'Elige el chasis de «%» antes de cobrar.', new.product_name;
  end if;

  if coalesce(new.quantity, 0) <= 0 then
    raise exception 'La cantidad vendida debe ser mayor que cero.';
  end if;

  -- 4D: en una empresa con recetas, el candado de las recetas antes de bloquear ninguna
  -- fila de esta línea (los ingredientes que baja _receta_descontar o el artículo mismo).
  -- Sin recetas en la empresa no se toma.
  if exists (select 1 from public.recipe_items r where r.company_id = new.company_id) then
    perform pg_advisory_xact_lock(hashtextextended('recetas:' || new.company_id::text, 0));
  end if;

  -- 4D: un plato con receta (o con opciones con receta) baja sus ingredientes, y la
  -- línea lleva el costo de lo que lleva. Sin receta no hace nada.
  v_costo := public._receta_descontar(new);
  if v_costo is not null then
    new.cost := v_costo;
  end if;

  v_company := current_company_id();

  if not coalesce((
    select tracks_stock from public.products
     where id = new.product_id and company_id = v_company
  ), true) then
    return new;
  end if;

  -- El stock se cuenta en unidad base: una línea de presentación descuenta
  -- quantity × units_per (units_per es 1 en las sueltas). Cada línea descuenta
  -- y compara contra lo que dejaron las anteriores de la misma venta, así que
  -- el mismo producto en dos líneas se valida contra la suma.
  -- 4D: un ingrediente de alguna receta baja aunque quede en negativo (la venta nunca se
  -- cae por ingredientes, ni con el combo y su refresco en cualquier orden).
  update public.products
     set stock = stock - new.quantity * new.units_per
   where id = new.product_id
     and company_id = v_company
     and (stock >= new.quantity * new.units_per
          or exists (select 1 from public.recipe_items r where r.ingredient_id = new.product_id));

  if not found then
    if exists (
      select 1 from public.products
       where id = new.product_id and company_id = v_company
    ) then
      raise exception 'Stock insuficiente para completar la venta.';
    end if;
    raise exception 'El producto seleccionado no pertenece a esta empresa.';
  end if;

  return new;
end;
$function$;

-- -----------------------------------------------------------------------------
-- 4. annul_sale (definición viva). Cambia: antes de reponer, el candado de las recetas
--    de la empresa (si tiene alguna), con la fila del cliente de la venta bloqueada antes
--    que el candado (el orden de una venta); después de reponer las líneas, vuelve lo que
--    guardan las copias de la venta (lo que bajó menos lo que ya volvió), aunque la
--    receta haya cambiado, y las copias quedan devueltas enteras.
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

  -- 4D: en una empresa con recetas, el candado de las recetas (el mismo de las ventas)
  -- antes de reponer nada. Antes, la fila del cliente de la venta (si tiene): una venta a
  -- ese cliente la bloquea al grabarse (crédito, puntos) antes de tomar el candado en su
  -- primera línea, y anular la toca después (su nota de crédito, recompute_customer_balance);
  -- así las dos van cliente → candado, en el mismo orden, y no se esperan en cruz.
  if exists (select 1 from recipe_items r where r.company_id = v_sale.company_id) then
    if v_sale.customer_id is not null then
      perform 1 from customers where id = v_sale.customer_id for update;
    end if;
    perform pg_advisory_xact_lock(hashtextextended('recetas:' || v_sale.company_id::text, 0));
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

  -- 4D: los ingredientes vuelven según las copias de la venta (lo que bajó menos lo que
  -- ya volvió), aunque la receta haya cambiado después, y las copias quedan devueltas.
  for v_item in
    select c.ingredient_id, sum(c.quantity - c.returned_quantity) as vuelve
      from sale_item_ingredients c
      join sale_items si on si.id = c.sale_item_id
     where si.sale_id = v_sale.id
     group by c.ingredient_id
     order by c.ingredient_id
  loop
    update products set stock = stock + v_item.vuelve
     where id = v_item.ingredient_id and company_id = v_sale.company_id;
  end loop;
  update sale_item_ingredients c
     set returned_quantity = c.quantity
    from sale_items si
   where si.id = c.sale_item_id and si.sale_id = v_sale.id;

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

-- -----------------------------------------------------------------------------
-- 5. devolver_articulos (definición viva). Cambia: el candado de las recetas de la
--    empresa (si tiene alguna; antes, la fila del cliente en «for key share») antes de la
--    caja (7) y de las existencias (8), y el paso 8b, entre las existencias (8) y lo
--    devuelto en la línea (9).
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.devolver_articulos(p_sale_id uuid, p_lineas jsonb, p_refund_method text DEFAULT NULL::text, p_motivo text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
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

  -- 6b. 4D: en una empresa con recetas, el candado de las recetas (el mismo de las ventas
  --     y de anular) antes de reponer nada. Va antes de la caja (7), no entre la caja y
  --     las existencias: anular toma el candado y luego la caja, y en orden cruzado una
  --     devolución y una anulación en efectivo a la vez se esperarían una a otra.
  --     Antes del candado, la fila del cliente de la venta (si tiene) en «for key share»:
  --     la nota de crédito (10) la toma así por su llave a customers, y una venta a crédito
  --     a ese cliente la tiene «for update» antes de pedir el candado; tomada aquí, las dos
  --     van cliente → candado, como anular. Igual el pedido del restaurante de la venta
  --     (si tiene): el cobro de otra parte del pedido lo toma «for key share» al grabar la
  --     venta (su llave a restaurant_orders) antes de pedir el candado, y devolver lo
  --     bloquea «for update» en 9b; aquí va antes del candado.
  if exists (select 1 from recipe_items r where r.company_id = v_sale.company_id) then
    if v_sale.customer_id is not null then
      perform 1 from customers where id = v_sale.customer_id for key share;
    end if;
    if v_sale.restaurant_order_id is not null then
      perform 1 from public.restaurant_orders where id = v_sale.restaurant_order_id for update;
    end if;
    perform pg_advisory_xact_lock(hashtextextended('recetas:' || v_sale.company_id::text, 0));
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

  -- 8b. 4D: los ingredientes de un plato del pedido que no se llegó a hacer (pendiente o
  --     en cocina) vuelven en proporción a lo devuelto: cada copia, su cantidad × lo
  --     devuelto ÷ lo vendido, a 3 decimales; si con esta devolución la línea queda
  --     devuelta entera, lo que le falta a la copia (así la última la deja exacta, y
  --     nunca vuelve más de lo que bajó). Plato listo, entregado o anulado, o línea sin
  --     pedido: no vuelve nada. Va antes del 9 (lo devuelto de la línea aquí es el de
  --     antes) y del 9b (que anula el plato).
  for v_linea in
    select c.id, c.ingredient_id,
           case when si.returned_quantity + (l->>'devuelto')::numeric >= si.quantity
                then c.quantity - c.returned_quantity
                else least(round(c.quantity * (l->>'devuelto')::numeric / si.quantity, 3),
                           c.quantity - c.returned_quantity)
           end as vuelve
      from jsonb_array_elements(v_calc->'items') l
      join sale_items si on si.id = (l->>'sale_item_id')::uuid and si.sale_id = v_sale.id
      join restaurant_order_items it on it.id = si.restaurant_item_id
      join sale_item_ingredients c on c.sale_item_id = si.id
     where it.status in ('pending', 'in_kitchen')
     order by c.ingredient_id, c.id
  loop
    update products set stock = stock + v_linea.vuelve
     where id = v_linea.ingredient_id and company_id = v_sale.company_id;
    update sale_item_ingredients set returned_quantity = returned_quantity + v_linea.vuelve
     where id = v_linea.id;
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

  -- 9b. Restaurante: lo devuelto de cada plato queda en su pedido como plato anulado,
  --     con el motivo de la devolución. Los platos van en orden de id, como los bloquea
  --     restaurante_vincular_venta.
  for v_linea in
    select si.restaurant_item_id, (l->>'devuelto')::numeric as devuelto
      from jsonb_array_elements(v_calc->'items') l
      join sale_items si on si.id = (l->>'sale_item_id')::uuid
     where si.sale_id = v_sale.id and si.restaurant_item_id is not null
     order by si.restaurant_item_id
  loop
    perform public._restaurante_devolver_plato(v_linea.restaurant_item_id, v_linea.devuelto, v_motivo);
  end loop;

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
end $function$;
