-- e-CF: anular ante la DGII el número de una nota de crédito que nunca va a salir.
--
-- La nota de crédito (E34) espera a que la DGII acepte la factura que anula
-- (20261208190000_ecf_nota_espera_original). Si en vez de aceptarla la rechaza,
-- la nota pasa a error_datos y no se envía: una nota sobre una factura que no
-- existe para la DGII siempre se rechazaría. Pero su número E34 ya salió de la
-- secuencia y quedaba apartado sin usar. Ahora el administrador lo anula ante la
-- DGII (formato ANECF, por el servicio `void-ncf` del proveedor de firmas) y la
-- nota queda en un estado nuevo, `anulado`, que ya no cuenta como problema.
--
-- La llamada al proveedor la hace la Edge Function `ecf-anular`:
--   1. con la sesión del usuario llama a `ecf_preparar_anulacion_nota`, que
--      comprueba que se puede y marca la petición (la anulación no se puede
--      repetir a ciegas: cada envío es una anulación nueva ante la DGII);
--   2. pide la anulación al proveedor de firmas;
--   3. con la service role guarda lo que contestó la DGII con
--      `ecf_registrar_anulacion_nota`.
-- Si no se supo qué pasó (sin respuesta), la marca se queda y el próximo intento
-- busca primero en el historial del proveedor antes de pedirla otra vez.
--
-- Solo aplica con e-CF: sin E34 no hay documento que anular.

-- 1. Estado nuevo: el número se anuló ante la DGII. Ningún cron lo toca (envíos
--    y consultas miran otros estados) y ni el aviso ni el filtro de Movimientos
--    lo cuentan: todos listan los estados que sí cuentan.
alter table public.ecf_documentos drop constraint ecf_documentos_estado_check;
alter table public.ecf_documentos add constraint ecf_documentos_estado_check
  check (estado = any (array[
    'por_enviar', 'enviando', 'recibido', 'aceptado', 'aceptado_condicional',
    'rechazado', 'error_datos', 'sin_cupo', 'anulado'
  ]::text[]));

-- 2. El rastro de la anulación.
alter table public.ecf_documentos
  add column if not exists anulacion_pedida_at timestamptz,
  add column if not exists anulacion_pedida_por uuid,
  add column if not exists anulacion_id text,
  add column if not exists anulado_at timestamptz;

comment on column public.ecf_documentos.anulacion_pedida_at is
  'Cuándo se pidió anular este número ante la DGII. Mientras no se sepa el resultado, se queda puesta: el próximo intento revisa el historial del proveedor antes de pedirla otra vez.';
comment on column public.ecf_documentos.anulacion_pedida_por is
  'Quién pidió la anulación (auth.uid()).';
comment on column public.ecf_documentos.anulacion_id is
  'El identificador de la anulación en el proveedor de firmas (voidId).';
comment on column public.ecf_documentos.anulado_at is
  'Cuándo la DGII aceptó anular el número.';

-- 3. ¿Se puede anular el número de esta nota? Si sí, marca la petición.
--    La llama la Edge Function con la sesión del usuario: quién es y en qué
--    empresa está lo dicen auth.uid() y current_company_id().
create or replace function public.ecf_preparar_anulacion_nota(p_credit_note_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_company uuid;
  v_doc public.ecf_documentos%rowtype;
  v_antes timestamptz;
begin
  if auth.uid() is null then
    raise exception 'No autorizado.';
  end if;

  select n.company_id into v_company
    from public.credit_notes n
   where n.id = p_credit_note_id;
  if not found or v_company is distinct from public.current_company_id() then
    raise exception 'Nota de crédito no encontrada.';
  end if;
  if not public.is_company_admin() then
    raise exception 'Solo un administrador puede anular el número de una nota de crédito.';
  end if;

  -- El documento vigente de la nota. Bloqueado para que dos clics a la vez no
  -- pidan dos anulaciones.
  select d.* into v_doc
    from public.ecf_documentos d
   where d.credit_note_id = p_credit_note_id
     and d.reemplazado_por is null
   order by d.created_at desc
   limit 1
   for update;
  if not found then
    raise exception 'Esta nota de crédito no tiene comprobante electrónico.';
  end if;
  if v_doc.estado = 'anulado' then
    raise exception 'El número % ya está anulado ante la DGII.', v_doc.encf;
  end if;
  if public.ecf_estado_original_de_nota(p_credit_note_id) is distinct from 'rechazado' then
    raise exception 'Solo se anula el número de una nota cuya factura rechazó la DGII.';
  end if;
  -- Un número que ya llegó al proveedor no se anula: la DGII rechazaría el
  -- pedido entero («ya fue utilizada»).
  if v_doc.estado <> 'error_datos' or v_doc.enviado_at is not null or v_doc.intentos > 0 then
    raise exception 'El número % ya se envió a la DGII: no se puede anular.', v_doc.encf;
  end if;
  if v_doc.anulacion_pedida_at is not null and v_doc.anulacion_pedida_at > now() - interval '2 minutes' then
    raise exception 'Ya se está anulando el número %. Espera un momento y vuelve a mirar.', v_doc.encf;
  end if;

  v_antes := v_doc.anulacion_pedida_at;
  update public.ecf_documentos
     set anulacion_pedida_at = now(),
         anulacion_pedida_por = auth.uid(),
         updated_at = now()
   where id = v_doc.id;

  return jsonb_build_object(
    'documento_id', v_doc.id,
    'company_id', v_doc.company_id,
    'ambiente', v_doc.ambiente,
    'encf', v_doc.encf,
    'tipo_ecf', v_doc.tipo_ecf,
    'creado_at', v_doc.created_at,
    -- Hubo una petición antes cuyo resultado no se supo: hay que revisar el
    -- historial del proveedor antes de pedirla otra vez.
    'pedida_antes', v_antes,
    'anulacion_id', v_doc.anulacion_id
  );
end $$;

revoke all on function public.ecf_preparar_anulacion_nota(uuid) from public, anon;
grant execute on function public.ecf_preparar_anulacion_nota(uuid) to authenticated, service_role;

-- 4. Lo que contestó la DGII. Solo la Edge Function (service role).
--    p_resultado:
--      'aceptada'   la DGII anuló el número: la nota queda `anulado`;
--      'rechazada'  la DGII no la aceptó: se puede volver a pedir;
--      'no_enviada' no llegó a la DGII (credenciales, datos, cupo): se puede
--                   volver a pedir;
--      'incierta'   no se sabe si llegó: la marca se queda y el próximo
--                   intento revisa el historial antes de pedirla otra vez.
--    Devuelve el estado con que quedó el documento.
create or replace function public.ecf_registrar_anulacion_nota(
  p_documento uuid,
  p_resultado text,
  p_anulacion_id text,
  p_mensaje text
)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_estado text;
  v_motivo text := nullif(btrim(coalesce(p_mensaje, '')), '');
begin
  if p_resultado is null or p_resultado not in ('aceptada', 'rechazada', 'no_enviada', 'incierta') then
    raise exception 'Resultado de anulación desconocido: %', p_resultado;
  end if;

  update public.ecf_documentos d
     set estado = case when p_resultado = 'aceptada' then 'anulado' else d.estado end,
         estado_at = case when p_resultado = 'aceptada' then now() else d.estado_at end,
         anulado_at = case when p_resultado = 'aceptada' then now() else d.anulado_at end,
         -- En un pedido sin resultado se guarda el id de ESE pedido (o ninguno):
         -- el próximo intento lo busca por él, y no debe encontrar uno viejo.
         anulacion_id = case
           when p_resultado = 'incierta' then nullif(p_anulacion_id, '')
           else coalesce(nullif(p_anulacion_id, ''), d.anulacion_id)
         end,
         anulacion_pedida_at = case
           when p_resultado in ('rechazada', 'no_enviada') then null
           else d.anulacion_pedida_at
         end,
         ultimo_error = case p_resultado
           when 'aceptada' then null
           when 'rechazada' then
             'La DGII no aceptó anular el número ' || d.encf || coalesce(': ' || v_motivo, '.')
           when 'no_enviada' then
             'No se pudo pedir la anulación del número ' || d.encf || coalesce(': ' || v_motivo, '.')
           else
             'No se pudo confirmar si la DGII anuló el número ' || d.encf ||
             '. Al volver a intentarlo se revisa primero si ya quedó anulado.'
         end,
         updated_at = now()
   where d.id = p_documento
     and d.estado = 'error_datos'
  returning d.estado into v_estado;

  if not found then
    -- Ya estaba anulado (otro intento llegó antes) o el documento cambió: se
    -- devuelve como está, sin tocarlo.
    select d.estado into v_estado from public.ecf_documentos d where d.id = p_documento;
  end if;
  return v_estado;
end $$;

revoke all on function public.ecf_registrar_anulacion_nota(uuid, text, text, text) from public, anon, authenticated;
grant execute on function public.ecf_registrar_anulacion_nota(uuid, text, text, text) to service_role;
