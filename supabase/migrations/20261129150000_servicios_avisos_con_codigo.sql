-- Servicios: los avisos de error al personal dicen la orden con su código
-- (#4B9AEECA, como los tickets y como ya la muestra la app) y no con el
-- correlativo. De paso, los que todavía decían «caso» o «taller» dicen
-- «orden» y «Servicios».
--
-- Solo cambia el texto de los `raise exception`: la lógica no se toca. Para no
-- copiar a mano seis funciones largas, se toma cada definición viva, se
-- comprueba su huella (md5 de pg_get_functiondef al 2026-11-29) y se le hacen
-- reemplazos exactos. Si la huella no coincide o un texto no aparece, la
-- migración falla entera y no cambia nada.

set local lock_timeout = '5s';

do $migracion$
declare
  v_fn   record;
  v_def  text;
  v_par  text[];
begin
  for v_fn in
    select * from (values
      ('public.taller_before_update_service()', 'c5f541dc6b268cdaf001198470f59715', array[
        $$', old.number$$, $$', upper(left(old.id::text, 8))$$
      ]),
      ('public.taller_before_delete_service()', '2098e40af503114a8f6beac5f5221eb6', array[
        $$'El caso #% ya fue cobrado: no se puede borrar.', old.number$$,
        $$'La orden #% ya fue cobrada: no se puede borrar.', upper(left(old.id::text, 8))$$
      ]),
      ('public.servicios_item_staff_guard()', 'f1832193f5154602b98f1ad64485cd2a', array[
        $$', v_srv.number$$, $$', upper(left(v_srv.id::text, 8))$$
      ]),
      ('public.taller_service_item_guard()', '2ced631fd18cc8969b77ea8fa6183d1a', array[
        $$'El caso #% ya fue cobrado: no se pueden cambiar sus líneas.', v_srv.number$$,
        $$'La orden #% ya fue cobrada: no se pueden cambiar sus líneas.', upper(left(v_srv.id::text, 8))$$,
        $$'El caso #% está cerrado.', v_srv.number$$,
        $$'La orden #% está cerrada.', upper(left(v_srv.id::text, 8))$$,
        $$'El artículo no es de la sucursal de este caso.'$$,
        $$'El artículo no es de la sucursal de esta orden.'$$
      ]),
      ('public.taller_vincular_venta(uuid)', '113a731939040f13254b14d7cd149921', array[
        $$'Una línea del taller necesita su caso.'$$,
        $$'Una línea de Servicios necesita su orden.'$$,
        $$'El caso del taller no existe en esta empresa.'$$,
        $$'La orden de servicio no existe en esta empresa.'$$,
        $$'El caso #% ya fue cobrado.', v_srv.number$$,
        $$'La orden #% ya fue cobrada.', upper(left(v_srv.id::text, 8))$$,
        $$'El caso #% está cancelado.', v_srv.number$$,
        $$'La orden #% está cancelada.', upper(left(v_srv.id::text, 8))$$,
        $$'El caso #% es de otra sucursal: cóbralo desde esa sucursal.', v_srv.number$$,
        $$'La orden #% es de otra sucursal: cóbrala desde esa sucursal.', upper(left(v_srv.id::text, 8))$$,
        $$'El caso #% no tiene nada que cobrar.', v_srv.number$$,
        $$'La orden #% no tiene nada que cobrar.', upper(left(v_srv.id::text, 8))$$,
        $$'Las líneas del caso #% cambiaron. Vuelve a abrir el cobro desde el taller.', v_srv.number$$,
        $$'Las líneas de la orden #% cambiaron. Vuelve a abrir el cobro desde Servicios.', upper(left(v_srv.id::text, 8))$$
      ]),
      ('public.taller_entregar(uuid,text,text)', '277e272ad6981c8d4c219698ec3f31a3', array[
        $$', v_srv.number$$, $$', upper(left(v_srv.id::text, 8))$$,
        $$      v_srv.number, to_char(v_srv.total$$, $$      upper(left(v_srv.id::text, 8)), to_char(v_srv.total$$
      ])
    ) as t(firma, huella, pares)
  loop
    v_def := pg_get_functiondef(v_fn.firma::regprocedure);
    if md5(v_def) <> v_fn.huella then
      raise exception '% cambió desde que se escribió esta migración (md5 %).', v_fn.firma, md5(v_def);
    end if;
    for i in 1 .. array_length(v_fn.pares, 1) by 2 loop
      if position(v_fn.pares[i] in v_def) = 0 then
        raise exception 'En % no aparece: %', v_fn.firma, v_fn.pares[i];
      end if;
      v_def := replace(v_def, v_fn.pares[i], v_fn.pares[i + 1]);
    end loop;
    -- Ningún aviso puede seguir con el correlativo.
    if v_def ~ 'raise exception[^;]*\.number' or v_def ~ E'\n\\s*v_srv\\.number,' then
      raise exception 'En % quedó un aviso con el correlativo.', v_fn.firma;
    end if;
    execute v_def;
  end loop;
end
$migracion$;
