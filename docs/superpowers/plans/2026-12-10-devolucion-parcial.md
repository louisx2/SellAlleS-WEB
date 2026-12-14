# Restaurante 4C — Devolución parcial de una venta Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Que un administrador devuelva artículos de cualquier venta de contado, una o varias veces, con su nota de crédito parcial (E34 «corrige montos», B04 o sin comprobante), reponiendo el inventario y el dinero, y que los reportes cuenten la venta neta.

**Architecture:** La venta lleva la cuenta: `sale_items.returned_quantity` y cuatro columnas `sales.returned_*` que solo escribe la RPC `devolver_articulos` (un trigger bloquea a cualquier otro). Cada devolución es una fila de `credit_notes` con `kind = 'devolucion'`, sus líneas en `items` y su 10 % en `propina_legal`; el e-CF sale por la cola de siempre y `ecf-emitir` la arma con sus propias líneas. En el navegador, `ventaNeta()` resta lo devuelto y cada reporte la aplica donde hoy quita las anuladas.

**Tech Stack:** Next 14 (export estático), Supabase (Postgres/plpgsql, RLS), Edge Functions en Deno (`ecf-emitir`), `node --test` para las reglas puras (`npm test`), suites SQL que terminan en `raise`.

**Spec:** `docs/superpowers/specs/2026-12-10-devolucion-parcial-design.md` (diseño base del Restaurante: `2026-11-29-restaurante-design.md`).

## Global Constraints

- Todo texto que ve el usuario va en español dominicano sencillo y nunca nombra al proveedor de firmas.
- **Venta de contado** = `payment_method in ('cash','card','transfer')`, `cancelled_at is null` y `recovered_at is null`. Solo esas se devuelven.
- **Quién:** `is_company_admin() or is_super_admin()`, y la venta es de `current_company_id()` (o super admin), como `annul_sale`.
- **Cantidades:** múltiplos de 0.01 (la DGII acepta 2 decimales). `quantity` y `returned_quantity` son `numeric(12,3)`. Lo que queda de una línea = `quantity − returned_quantity`.
- **No se devuelven por aquí** las líneas con `vehicle_id` o `service_item_id`.
- **Columnas nuevas** (nacen en 0, sin backfill):
  - `sale_items.returned_quantity numeric(12,3) not null default 0`;
  - `sales.returned_total`, `sales.returned_subtotal`, `sales.returned_itbis` y `sales.returned_propina`, todas `numeric(12,2) not null default 0`;
  - `credit_notes.propina_legal numeric(12,2)`, null salvo en las de devolución.
- **Una sola nota «entera» por venta:** se cambia `credit_notes_sale_id_key` por un índice único parcial `(sale_id) where kind in ('anulacion','recuperacion')`, más un índice normal en `sale_id`.
- **Migraciones:**
  - `supabase/migrations/20261210100000_devoluciones_base.sql` (Task 1);
  - `20261210110000_devolver_articulos.sql` (Task 2);
  - `20261210120000_devoluciones_restaurante_reportes.sql` (Task 3).
  - Las aplica el controlador por MCP (`apply_migration`); nunca `supabase db push`. **No se toca `create_sale_with_items`.**
- **Funciones que ya existen** se rehacen desde su definición viva (`select pg_get_functiondef('public.<fn>(<args>)'::regprocedure)`) y se les cambia solo lo que dice la tarea. Huellas md5 de hoy, que se comprueban antes de aplicar:
  - `annul_sale(uuid,text,text)` 81cf3f16ec1aed6d3838b52011fd2037;
  - `_restaurante_pagado(uuid)` 9d371b1f19ceedf80add15e22103b22d;
  - `restaurante_reporte_cocina(uuid,timestamptz,timestamptz)` bee485eea38e867df1268a2ed82239ee;
  - `get_consolidated_dashboard(date,date)` 1f1fb25514b9cbdf388298cb20b300b3;
  - `_ventas_cobradas(uuid,date,date)` 63d14af5ee1c3caa72f9bc40a5296b18.
- **Funciones nuevas:**
  - `security definer set search_path = public`;
  - `revoke all … from public, anon, authenticated;`;
  - `grant execute … to authenticated, service_role;` solo en las RPC. Los helpers `_*` no llevan grant.
- **Suites contra producción, siempre revertidas.** Archivo `begin; <migraciones de la 4C que falten>; <suite>; do $$ begin raise exception 'SUITE_OK %', (select count(*) from <tabla de resultados>); end $$;`, corrido con `"$LOCALAPPDATA/npm-cache/_npx/aa8e5c70f9d8d161/node_modules/.bin/supabase" db query --remote=qwpjclqinruhtxgkrxwr --yes -f <archivo>`. Pasa si dice `SUITE_OK <N>` y no `FALLAN`. Solo para corridas que terminan en `raise`.
- **Textos fijos (exactos):**
  - `Solo un administrador puede devolver artículos.`
  - `Venta no encontrada.`
  - `Esta venta está anulada.`
  - `Solo se devuelven artículos de ventas de contado. Una venta a crédito o financiada se anula entera.`
  - `Elige al menos un artículo.`
  - `Artículo no encontrado en esta venta.`
  - `Los vehículos y los artículos del taller no se devuelven por aquí.`
  - `La DGII acepta 2 decimales en la cantidad.`
  - `La cantidad de «<nombre>» pasa de lo que queda por devolver.`
  - `Escribe el motivo de la devolución.`
  - `Esta venta tiene su e-CF todavía sin enviar a la DGII. Espera a que salga o reintenta el envío antes de devolver.`
  - `La DGII rechazó la factura de esta venta. Reemítela antes de devolver.`
  - `Esta venta tiene devoluciones. Devuelve lo que queda en vez de anularla.`
  - `Lo devuelto solo lo cambia «Devolver artículos».`
  - `No se pudo cuadrar la nota con la factura. Escríbenos a soporte.`
  - Movimiento de caja: `Devolución · NC <ncf>`, o `Devolución de artículos` si la nota no lleva número.
  - Plato devuelto: `cancel_reason = 'Devolución: <motivo>'`.
  - Botones y etiquetas: `Devolver artículos`, `Devolver`, `Devolver RD$X`, `Devoluciones`, `<n> de <m> devuelto`, `Devuelto RD$X`, `Sin devolución`, `Devolución` (en Anulados), `¿De cuál factura?`, y la línea `Si la venta fue un error, usa Anular venta.`
- **Quien no devuelve no nota cambio:** ventas, recibos, «Anular venta» y reportes de una venta sin devoluciones dan lo mismo que hoy.
- **`ecf-emitir` se despliega solo con el OK de Louis** en el chat. Lo hace el controlador, no una tarea.

## Review Focus

- **Tres devoluciones de una venta con ITBIS aparte y 10 %.** Cada nota redondea por su cuenta y la última hereda los centavos sueltos. Se espera que la última cuadre con su e-CF (±1 centavo) y que las notas sumen exacto el total de la factura. → Task 2, caso V6.
- **Dos administradores devuelven la misma línea a la vez.** La venta se bloquea `for update`, así que el segundo ve lo que dejó el primero y falla con «pasa de lo que queda». La suite lo prueba en serie → Task 2, caso V2. El revisor de la Task 2 confirma que el bloqueo va antes de leer `returned_quantity`.
- **Devolver justo después de vender, con el e-CF todavía por enviar.** Se rechaza con el texto de «sin enviar», y el diálogo lo enseña tal cual, sin cerrarse. → Task 2, caso V9, y Task 6 (el diálogo enseña el error de la RPC).
- **Un plato del Restaurante cobrado en dos facturas (4B).** Se devuelve solo la parte de la factura escogida. Lo pagado y lo que falta siguen cuadrando, y Platos anulados enseña solo la parte devuelta. → Task 3, caso W3.
- **Artículo vendido por presentación (caja de 12).** Devolver 1 caja repone 12 unidades. → Task 2, caso V14.

---

### Task 1: Estructura en la base (columnas, notas múltiples, protección y totales)

**Files:**
- Create: `supabase/migrations/20261210100000_devoluciones_base.sql`
- Create: `supabase/tests/devoluciones.sql`. Encabezado, helpers y datos copiados del patrón de `supabase/tests/motos_nota_credito.sql`: empresa demo `…00aa`, sucursal `…0b1`, admin `92381752-13b2-4f43-8b09-612647754599`, cajero `cc56c633-…`, `pg_temp.con_ncf`, `pg_temp.ecf_de`, secuencia B04 propia. Tabla de resultados `dev_resultado`, un bloque por caso y el bloque final con el conteo.

**Interfaces:**
- Produces:
  - Las columnas de Global Constraints.
  - En `credit_notes`:
    - `kind in ('anulacion','recuperacion','devolucion')`;
    - `items is null or kind in ('recuperacion','devolucion')`;
    - `kind <> 'devolucion' or items is not null`;
    - `propina_legal is null or kind = 'devolucion'`.
  - Índice único `credit_notes_una_entera_por_venta` e índice `credit_notes_sale_id_idx`.
  - Trigger `proteger_devuelto()`, `before insert or update` en `sales` y en `sale_items`:
    - en INSERT, falla si alguna columna `returned_*` no es 0;
    - en UPDATE, falla si alguna cambia y `current_setting('sellalles.devolviendo', true) is distinct from 'on'`;
    - mensaje `Lo devuelto solo lo cambia «Devolver artículos».`
  - `_totales_nota(p_lineas jsonb, p_itbis_incluido boolean, p_con_propina boolean, p_propina_incluida boolean) returns table (subtotal numeric, itbis numeric, propina numeric, total numeric)`, `immutable`, sin grant.
    - `p_lineas` es `[{"bruto": n, "itbis": bool}]`.
    - Con propina: la regla exacta de `totalesConPropina` en `supabase/functions/_shared/ecf/armar.ts:132`.
    - Sin propina: la rama `!conPropina` de `armarEcf` (`armar.ts:343`): `itbis = round(G×0.18, 2)` o `round(G×0.18/1.18, 2)`, `subtotal = B` o `B − itbis`, `total = B + itbis` o `B`, `propina = 0`.
    - La propina en centavos: `floor((round(base×100) + 5) / 10) / 100`.

- [ ] **Step 1: Escribir los casos E1–E4 en `devoluciones.sql`**
  - **E1 totales.** `_totales_nota` da exactamente (subtotal, itbis, propina, total):

    | Líneas | ITBIS incluido | Con propina | Propina incluida | Resultado |
    |---|---|---|---|---|
    | `[{300,t},{60,f}]` | no | no | no | (360, 54, 0, 414) |
    | `[{300,t},{60,f}]` | no | sí | no | (360, 54, 36, 450) |
    | `[{354,t}]` | sí | sí | no | (300, 54, 30, 384) |
    | `[{384,t},{55,f}]` | sí | sí | sí | (350, 54, 35, 439) |
    | `[{99.99,t}]` | no | sí | no | (99.99, 18, 10, 127.99) |
    | `[{354,t}]` | sí | no | no | (300, 54, 0, 354) |

    Son los mismos números que da `totalesConPropina` en Node.
  - **E2 restricciones** (como superusuario, sobre una venta de prueba):
    - dos notas `anulacion` de la misma venta → la segunda falla `%credit_notes_una_entera_por_venta%`;
    - dos notas `devolucion` con `items = '[]'` → entran;
    - `devolucion` con `items` null → falla;
    - `anulacion` con `propina_legal = 1` → falla.
  - **E3 protección:**
    - `update sale_items set returned_quantity = 1` → `%solo lo cambia «Devolver artículos»%`;
    - igual con `sales.returned_total`;
    - con `set_config('sellalles.devolviendo','on',true)` → entra;
    - un `insert` en `sale_items` con `returned_quantity = 1` → falla;
    - una venta nueva por `create_sale_with_items` → entra con todo en 0.
  - **E4 permisos:** `has_function_privilege('authenticated', 'public._totales_nota(jsonb,boolean,boolean,boolean)', 'execute')` es false, y `anon` tampoco.

- [ ] **Step 2: Correr la suite sin la migración.** Esperado: `FALLAN` (no existe `_totales_nota`).

- [ ] **Step 3: Escribir `20261210100000_devoluciones_base.sql`** con lo de Interfaces. Cada columna lleva un `comment on column`: quién la escribe y que nace en 0.

- [ ] **Step 4: Correr la suite con la migración.** Esperado: `SUITE_OK 4`.

- [ ] **Step 5: Commit** `git add supabase/migrations/20261210100000_devoluciones_base.sql supabase/tests/devoluciones.sql` · mensaje `4C: columnas de lo devuelto, varias notas por venta y totales de la nota`.

---

### Task 2: Devolver artículos en la base

**Files:**
- Create: `supabase/migrations/20261210110000_devolver_articulos.sql`
- Modify: `supabase/tests/devoluciones.sql` (casos V1–V14 antes del bloque final; total 4 → 18)

**Interfaces:**
- Consumes: Task 1 (columnas, `_totales_nota`, `sellalles.devolviendo`).
- Produces:
  - `_devolucion_calcular(p_sale public.sales, p_lineas jsonb) returns jsonb`, sin grant. No escribe nada. Devuelve `{"items": [...], "subtotal", "itbis_amount", "propina_legal", "total", "venta_en_cero": bool}`.
    - Cada item: `{"sale_item_id", "nombre", "cantidad": 1, "precio", "itbis", "servicio", "devuelto"}`.
    - `nombre = left(product_name, 60) || ' × ' || trim_scale(<devuelto>)`.
    - `servicio = products.es_servicio`.
  - RPC `devolucion_vista_previa(p_sale_id uuid, p_lineas jsonb) returns jsonb`: las mismas validaciones de quién, venta y líneas que `devolver_articulos`, y lo que da `_devolucion_calcular`.
  - RPC `devolver_articulos(p_sale_id uuid, p_lineas jsonb, p_refund_method text default null, p_motivo text default null) returns jsonb`.
    - Devuelve `{"credit_note_id", "ncf", "total", "itbis_amount", "propina_legal", "refund_method", "venta_en_cero"}`.
    - `p_lineas` es `[{"sale_item_id": uuid, "quantity": numeric}]`.
  - `annul_sale(uuid,text,text)`: si la venta tiene alguna nota `devolucion`, falla con `Esta venta tiene devoluciones. Devuelve lo que queda en vez de anularla.`

- [ ] **Step 1: Escribir los casos V1–V14.**
  - **Datos de prueba en la demo:**
    - «Camisa prueba» 500 con ITBIS, `tracks_stock`, stock 10;
    - «Libra prueba» 120 exenta, stock 20;
    - «Plato prueba» 99.99 con ITBIS.
    - Ventas de contado por `create_sale_with_items` y, cuando el caso pide e-CF, `pg_temp.ecf_de(venta, <E32>, 'aceptado')`.
  - **V1 parcial con e-CF aceptado.** Camisa ×3, ITBIS aparte (1500 / 270 / 1770). Devolver 1 por `transfer`. Esperado:
    - nota `kind = 'devolucion'`: total 590, itbis 90, subtotal 500, `propina_legal` 0;
    - `ncf like 'E34%'`, `ncf_modified` = el E32;
    - `items` de una línea con precio 500 y nombre `Camisa prueba × 1`;
    - un `ecf_documentos` E34 `por_enviar` para la nota;
    - `returned_quantity = 1` y `returned_total = 590`;
    - la venta sigue viva y el stock subió 1.
  - **V2 lo que queda.** Sobre V1, devolver 2. Esperado:
    - total 1180, `venta_en_cero = true`;
    - la suma de las notas es 1770;
    - devolver 0.01 más → `%pasa de lo que queda por devolver%`.
  - **V3 todo de una vez.** Camisa ×1, devolver 1 → total 590 = total de la venta, `venta_en_cero = true`, `cancelled_at` null.
  - **V4 anular.** `annul_sale` sobre la venta de V1 → `%Esta venta tiene devoluciones%`. Sobre una venta sin devoluciones, `annul_sale` sigue funcionando como hoy; después, devolver sobre ella → `%está anulada%`.
  - **V5 precio a mano y decimales.** Libra ×2.5 con `custom_price` 100.
    - Devolver 1.25 → nota 125.00 y el stock sube 1.25.
    - `0.333` → `%2 decimales%`.
  - **V6 tres devoluciones con 10 % aparte.** Plato ×3 en tres líneas de 99.99, ITBIS aparte. La venta queda en subtotal 299.97, itbis 53.99, propina 30.00, total 383.96. Si `create_sale_with_items` no recibe la propina, se fija con `update` como superusuario.
    - Notas 1 y 2: 127.99 / itbis 18.00 / propina 10.00 cada una.
    - Nota 3: 127.98 / itbis 17.99 / propina 10.00.
    - La suma de las tres es 383.96 exacto.
  - **V7 serie B.** `pg_temp.con_ncf(venta, 'B0200000901')` → la nota sale `B0400000001` (la secuencia de la prueba) y sin `ecf_documentos`.
  - **V8 sin comprobante.** `pg_temp.con_ncf(venta, null)` → nota con `ncf` null y `ncf_modified` null; lo devuelto queda anotado igual.
  - **V9 estado del e-CF.**
    - `por_enviar` → `%todavía sin enviar%`;
    - `rechazado` → `%La DGII rechazó la factura de esta venta%`.
  - **V10 lo que no se devuelve:**
    - venta a crédito → `%ventas de contado%`;
    - línea con `vehicle_id` → `%vehículos%`;
    - `sale_item_id` de otra venta → `%no encontrado en esta venta%`;
    - `'[]'` → `%al menos un artículo%`;
    - motivo vacío → `%motivo de la devolución%`;
    - método `'bitcoin'` → el mismo mensaje de `annul_sale`.
  - **V11 permisos:**
    - el cajero `cc56c633` → `%Solo un administrador%`;
    - rol `anon` → `%permission denied for function%`;
    - `proacl` de las dos RPC sin `anon`, `prosecdef`, `search_path=public`;
    - `_devolucion_calcular` no la ejecuta `authenticated`.
  - **V12 vista previa.** `devolucion_vista_previa` sobre una venta como la de V1 da total 590 / itbis 90, y no escribe: mismo conteo de `credit_notes` y `returned_quantity` en 0.
  - **V13 dinero.**
    - En `cash`: si la caja de la demo está encendida, abrir una sesión de prueba como `supabase/tests/desembolso_caja.sql`. Queda un `caja_movements` de salida por el total de la nota con descripción `Devolución · NC E34…`.
    - En `none`: sin movimiento, y `refund_method` como lo guarda `annul_sale` con `none`.
  - **V14 presentación.** Una línea con `units_per = 12` (armada como en `supabase/tests/presentaciones.sql`). Devolver 1 → el stock del producto sube 12.

- [ ] **Step 2: Correr la suite con la migración de la Task 1 y sin esta.** Esperado: `FALLAN` con V1–V14.

- [ ] **Step 3: Escribir `_devolucion_calcular`.** Este es el cálculo (no lo determinan las pruebas):
  ```
  precio cobrado de la línea  = coalesce(custom_price, price) × factor
  factor = base / Σ(quantity × precio cobrado) de todas las líneas de la venta, o 1 si la diferencia es ≤ 0.01
           base = subtotal (ITBIS aparte) | total − propina_legal (ITBIS incluido, 10 % encima) | total (10 % incluido)
  propina incluida = itbis_included y propina_legal > 0 y |Σ líneas − total| ≤ 0.01   (regla de propinaIncluidaEnLineas)
  monto de cada línea devuelta (R = returned_quantity de hoy, r = lo que se devuelve):
           round(precio × (R + r), 2) − round(precio × R, 2)
  venta_en_cero = después de esta devolución no le queda nada a ninguna línea
  si no queda en cero: totales = _totales_nota(líneas, itbis_included, propina_legal > 0, propina incluida)
  si queda en cero:    objetivo = lo de la venta − sales.returned_* (subtotal, itbis, propina, total)
                       para δ en (0, −0.01, 0.01, −0.02, 0.02): última línea + δ (si sigue > 0) y
                       t = _totales_nota(...); si itbis, propina y total de t están a ≤ 0.01 del objetivo:
                       usar esas líneas y guardar el objetivo como totales de la nota
                       si ninguna δ sirve: raise 'No se pudo cuadrar la nota con la factura. Escríbenos a soporte.'
  ```
  - Valida las líneas en este orden: vacía, cada `sale_item_id` de la venta y una sola vez, sin vehículo ni taller, cantidad > 0 con 2 decimales, ≤ lo que queda.

- [ ] **Step 4: Escribir `devolver_articulos` y `devolucion_vista_previa`.**
  - Orden de `devolver_articulos`:
    1. Quién.
    2. `select … from sales where id = p_sale_id for update`, antes de leer lo devuelto.
    3. Venta de contado. Motivo con texto.
    4. Método: `coalesce(p_refund_method, payment_method)`, validado como en `annul_sale`.
    5. `_devolucion_calcular`.
    6. El número de la nota, como `motos_nota_credito_recuperacion`, con estos cambios:
       - e-CF con sus estados y los textos de esta 4C;
       - B04 de `ncf_sequences`;
       - sin NCF, la nota va sin número y sin `ncf_modified`.
    7. Caja y movimiento de salida, copiados de `annul_sale` con el texto de esta 4C.
    8. Reposición de existencias como `annul_sale`, con `r × units_per` y solo en las líneas devueltas.
    9. `set_config('sellalles.devolviendo','on',true)`, sumar a `returned_quantity` y a `sales.returned_*` los totales de la nota, y volver a `''`.
    10. Insertar `credit_notes` (`kind 'devolucion'`, `items`, `propina_legal`, `reason` = motivo).
  - En `annul_sale`, desde su definición viva: la revisión de devoluciones va justo después de bloquear la venta.

- [ ] **Step 5: Correr la suite.** Esperado: `SUITE_OK 18`.

- [ ] **Step 6: Commit** `git add supabase/migrations/20261210110000_devolver_articulos.sql supabase/tests/devoluciones.sql` · mensaje `4C: devolver artículos de una venta de contado con nota de crédito parcial`.

---

### Task 3: Restaurante y reportes en la base

**Files:**
- Create: `supabase/migrations/20261210120000_devoluciones_restaurante_reportes.sql`
- Modify: `supabase/tests/restaurante.sql`
  - Encabezado: describir los W*.
  - Casos W1–W5 antes del bloque final; total 62 → 67.
- Modify: `supabase/tests/devoluciones.sql` (casos K1–K2; total 18 → 20)

**Interfaces:**
- Consumes: Task 2 (`devolver_articulos`, cuyo cuerpo vive en `20261210110000_devolver_articulos.sql`: se rehace desde ese archivo, que todavía no está en producción).
- Produces:
  - `_restaurante_devolver_plato(p_item_id uuid, p_cantidad numeric, p_motivo text) returns void`, sin grant. Bloquea el pedido y luego el plato, como `restaurante_anular_plato`.
    - **`p_cantidad ≥ quantity` del plato:**
      - el plato pasa a `status 'void'` con `cancelled_by = auth.uid()`, `cancelled_at = now()` y `cancel_reason = 'Devolución: ' || motivo`;
      - se borran sus `restaurant_kitchen_tickets`.
    - **Si no:**
      - el plato baja `quantity` en `p_cantidad`;
      - nace otra fila del mismo pedido: copia de producto, nombre, precio, opciones, nota y fechas, con `quantity = p_cantidad`, `status 'void'` y los mismos `cancelled_*`.
  - `devolver_articulos`: después de anotar lo devuelto, por cada línea con `restaurant_item_id` llama `_restaurante_devolver_plato(restaurant_item_id, r, motivo)`.
  - `_restaurante_pagado(uuid)`: suma `x.quantity − x.returned_quantity`.
  - `restaurante_reporte_cocina`:
    - `v.neto` resta `s.returned_subtotal`;
    - en `li`, `cantidad = si.quantity − si.returned_quantity` y `vendido = coalesce(custom_price, price) × esa cantidad`;
    - fuera las líneas que quedan en 0.
  - `get_consolidated_dashboard`: `revenue = sum(s.total − s.returned_total)`.
  - `_ventas_cobradas`: en las ventas de contado, el subtotal resta `returned_subtotal` y el costo usa `quantity − returned_quantity`.

- [ ] **Step 1: Escribir W1–W5 y K1–K2.**
  - Los W1–W5 usan pedidos de mostrador de `…f1b1` y el admin `…f1f1` devuelve, en «cobrar al final» como los S*. Las ventas son sin comprobante y por `none`.
  - **W1 plato entero.** Plato ×1 cobrado. Devolver 1 con motivo `Se acabó`. Esperado:
    - el plato queda `void` con `cancel_reason = 'Devolución: Se acabó'`;
    - sin tickets de cocina;
    - el pedido sigue `paid`;
    - `_restaurante_pagado` de ese plato da 0.
  - **W2 parte de un plato.** Plato ×2 cobrado en una venta. Devolver 1. Esperado:
    - el plato queda en 1, vigente;
    - una fila nueva `void` de 1 con el motivo;
    - pagado del plato 1, no falta nada, el pedido sigue `paid`.
  - **W3 plato en dos facturas.** Plato ×2 cobrado en dos partes (1 + 1, como S1). Devolver 1 de la primera factura. Esperado:
    - el plato queda en 1, más su fila `void` de 1;
    - pagado del plato 1 (el de la segunda factura), falta 0.
  - **W4 cocina.** Con datos en un día fijo, como los R*: un plato ×2 cobrado y 1 devuelto. Más vendidos da cantidad 1 y vendido igual al precio de 1.
  - **W5 anular sigue igual.** `restaurante_anular_plato` sobre un plato cobrado sigue fallando con `%Ya se cobró una parte de este plato%`.
  - **K1 consolidado.** Como el admin de la demo, `get_consolidated_dashboard(<hoy>, <hoy>)` de la sucursal `…0b1`: `revenue` baja exactamente el total de una devolución hecha en el caso.
  - **K2 ganancia.** `subtotal_revenue` baja el subtotal de esa nota, y `cogs` baja `costo × cantidad devuelta`.

- [ ] **Step 2: Correr las dos suites con las migraciones de las Tasks 1–2 y sin esta.** Esperado: `FALLAN` con W1–W4 y K1–K2. W5 pasa.

- [ ] **Step 3: Escribir la migración** con lo de Interfaces. Las funciones vivas se toman con su huella de Global Constraints.

- [ ] **Step 4: Correr las dos suites con las tres migraciones.** Esperado: `SUITE_RST_OK 67` en `restaurante.sql` (su `raise` de siempre) y `SUITE_OK 20` en `devoluciones.sql`.

- [ ] **Step 5: Commit** · mensaje `4C: devolver un plato del restaurante y reportes de la base en neto`.

---

### Task 4: El e-CF de la nota de devolución

**Files:**
- Modify: `supabase/functions/ecf-emitir/index.ts:130-178`
- Modify: `supabase/functions/_shared/ecf/datos.ts` (tipo de entrada y bloque de la propina, líneas ~70-90 y ~166-185)
- Test: `scripts/tests/ecf-emitir.test.mjs`

**Interfaces:**
- Consumes: la forma de `credit_notes.items` y `credit_notes.propina_legal` de las Tasks 1–2.
- Produces:
  - En la entrada de `datosEcf`, `nota.propina_legal?: number`.
  - Una nota con líneas propias y `propina_legal > 0`:
    - lleva `d.propinaLegal = nota.propina_legal`;
    - `d.propinaIncluida = propinaIncluidaEnLineas(<líneas de la venta>, <venta>)`, la misma regla de la venta.
  - Con líneas propias y sin propina, sigue como hoy (la de recuperación).

- [ ] **Step 1: Escribir las pruebas** en `ecf-emitir.test.mjs`, junto a las de `datosEcf`:
  - `nota de devolución con 10 % lleva su propia propina`. Venta con propina 30 y nota con `lineas` `[{nombre:'Plato prueba × 1', cantidad:1, precio:99.99, itbis:true}]`, `propina_legal: 10`, total 127.99, itbis 18. Esperado:
    - `d.propinaLegal === 10`;
    - `d.lineas` son las de la nota;
    - `d.referencia.codigoModificacion === 3`.
  - `nota de devolución sin 10 % no lleva propina`. `d.propinaLegal === undefined`.
  - `la última nota de devolución cuadra con ±1 centavo`. `armarEcf(datosEcf(...))` de la nota 3 del caso V6 (línea 99.99, propina 10, total guardado 127.98, itbis guardado 17.99) no falla.
  - `nota de devolución con 10 % incluido`. Venta con ITBIS y 10 % incluidos, cuyas líneas suman su total. La nota con una línea de 128 y `propina_legal` 10 da `d.propinaIncluida === true`, y `armarEcf` no falla con total 128 e itbis 18.

- [ ] **Step 2: Correr** `npm test`. Esperado: fallan las 4 nuevas.

- [ ] **Step 3: Implementar.**
  - En `index.ts`:
    - el `select` de `credit_notes` pide también `propina_legal`;
    - la condición de líneas propias pasa a `(n.kind === 'recuperacion' || n.kind === 'devolucion')`;
    - la nota lleva `propina_legal: numero(n.propina_legal ?? 0)`.
  - En `datos.ts`: el bloque de la propina de Interfaces. Se actualiza el comentario de ese bloque.

- [ ] **Step 4: Correr** `npm test`. Esperado: todo pasa.

- [ ] **Step 5: Commit** · mensaje `4C: el E34 de una devolución lleva sus líneas y su 10 %`.

---

### Task 5: Datos de la venta en el navegador

**Files:**
- Modify: `src/lib/types.ts`
  - `CartItem`: `returnedQuantity?: number`.
  - `Sale`: `returnedTotal?`, `returnedSubtotal?`, `returnedItbis?`, `returnedPropina?` (number) y `devoluciones?: NotaCreditoDeVenta[]`.
  - `NotaCreditoDeVenta`: `kind`, `createdAt`, `reason?`, `refundMethod?`, `items?: { nombre: string; precio: number; devuelto: number }[]`.
  - `CreditNote.kind` suma `'devolucion'`.
- Modify: `src/lib/supabase/mappers.ts` (`rowToCartItem`, `rowToSale`, `rowToNotaCreditoDeVenta`, `rowToCreditNote`)
- Modify: `src/context/sales-provider.tsx` (`SALE_SELECT`; nuevas `devolverArticulos` y `vistaPreviaDevolucion`)
- Create: `src/lib/devolucion.ts`
- Test: `scripts/tests/devolucion.test.mjs`

**Interfaces:**
- Consumes: las RPC de la Task 2.
- Produces:
  - En `src/lib/devolucion.ts`:
    - `porDevolver(item: { quantity: number; returnedQuantity?: number }): number`, en milésimas exactas;
    - `esDevolvible(item: CartItem): boolean`: sin `vehicleId` ni `serviceItemId`, y `porDevolver > 0`;
    - `puedeDevolver(sale: Sale): boolean`: contado, sin anular, sin recuperar, con alguna línea devolvible y ya en la base (`isUuid(sale.id)`, de `src/lib/utils.ts`; una venta hecha sin conexión se devuelve después de sincronizarse);
    - `ventaNeta(sale: Sale): Sale`: copia con `total`, `subtotal`, `itbisAmount` y `propinaLegal` menos sus `returned*`, y cada ítem con `quantity − returnedQuantity`; los que quedan en 0 salen. Sin devoluciones, da los mismos valores.
  - `SALE_SELECT`: el embed de `credit_notes` pide `id, ncf, total, kind, created_at, reason, refund_method, items` y sus `ecf_documentos`. Con varias notas llega como lista.
  - `rowToSale`:
    - `notaCredito` = la nota `anulacion` o `recuperacion` del embed;
    - `devoluciones` = las `devolucion`, de la más vieja a la más nueva;
    - acepta objeto o lista.
  - `rowToCreditNote`: `kind 'devolucion'` y `propinaLegal = Number(r.propina_legal ?? 0)` para ella. Las otras siguen como hoy.
  - En `useSales()`:
    - `devolverArticulos(saleId: string, lineas: { saleItemId: string; quantity: number }[], refundMethod: RefundMethod, motivo: string): Promise<{ creditNoteId: string; ncf?: string; total: number; ecf?: EcfDocumento }>`. Como `annulSale`: si el NCF es un E34, llama `emitirEcf({ creditNoteId })` y después `load()`.
    - `vistaPreviaDevolucion(saleId, lineas): Promise<{ total: number; itbisAmount: number; propinaLegal: number; ventaEnCero: boolean }>`.

- [ ] **Step 1: Escribir las pruebas** en `devolucion.test.mjs`:
  - `porDevolver con decimales`: quantity 2.5 y devuelto 1.25 → 1.25.
  - `ventaNeta resta lo devuelto`. Venta 1770 / 1500 / 270 con devuelto 590 / 500 / 90 y Camisa ×3 con 1 devuelta → 1180 / 1000 / 180 y la Camisa en 2. Un ítem devuelto entero ya no sale.
  - `ventaNeta sin devoluciones no cambia nada`: total, subtotal, ITBIS, propina y cantidades iguales.
  - `puedeDevolver`:
    - `cash` sí, `card` sí;
    - `credit` no, `financing` no;
    - anulada no, recuperada no;
    - todo devuelto no;
    - solo líneas de vehículo o de taller no;
    - una venta sin sincronizar (id que no es UUID) no.
  - `rowToSale separa la anulación de las devoluciones`. Un embed con una nota `devolucion` y otra `anulacion` da `notaCredito` = la de anulación y `devoluciones` de largo 1. Un embed objeto, como hoy, sigue funcionando.
  - `rowToCreditNote de una devolución usa su propia propina`. Nota con `propina_legal` 10 y venta con 30 → `propinaLegal` 10.

- [ ] **Step 2: Correr** `npm test`. Esperado: fallan las nuevas.

- [ ] **Step 3: Implementar** lo de Interfaces y Files.

- [ ] **Step 4: Correr** `npm test` y `npm run typecheck`. Esperado: todo pasa y tsc sin errores.

- [ ] **Step 5: Commit** · mensaje `4C: la venta trae lo devuelto y sus notas; ventaNeta`.

---

### Task 6: Devolver desde la venta (diálogo, detalle y Movimientos)

**Files:**
- Create: `src/components/sales/devolver-articulos-dialog.tsx`
- Modify: `src/components/sales/sales-actions.tsx` (opción `Devolver artículos` junto a «Anular venta», con el mismo permiso)
- Modify: `src/app/(app)/sales/detail/sale-receipt-client.tsx` (botón, lista «Devoluciones», `<n> de <m> devuelto` por línea)
- Modify: `src/components/sales/sales-columns.tsx` (`Devuelto RD$X` bajo el total)
- Modify: `src/components/sales/annul-sale-dialog.tsx` (con devoluciones, enseña el mensaje y no deja anular)

**Interfaces:**
- Consumes: Task 5 (`devolverArticulos`, `vistaPreviaDevolucion`, `puedeDevolver`, `esDevolvible`, `porDevolver`, `Sale.devoluciones`, `CartItem.returnedQuantity`).
- Produces: `DevolverArticulosDialog({ sale, open, onOpenChange, preseleccion?: { saleItemId: string; quantity: number } })`, que usa la Task 8.

- [ ] **Step 1: Escribir el diálogo** siguiendo `annul-sale-dialog.tsx`.
  - Una fila por línea devolvible: nombre, `queda N` y un campo de cantidad de 0 a lo que queda, en pasos de 0.01.
  - Motivo, obligatorio.
  - Método: efectivo, tarjeta, transferencia o `Sin devolución`; por defecto, el de la venta.
  - El total sale de `vistaPreviaDevolucion`, con espera de 300 ms entre cambios.
  - La línea `Si la venta fue un error, usa Anular venta.`
  - Botón `Devolver RD$X`.
  - Si la RPC falla, el diálogo enseña su mensaje tal cual y no se cierra.
  - `preseleccion` llena esa línea al abrir.

- [ ] **Step 2: Conectar** el menú de Movimientos y el botón del detalle. Los dos salen solo si `puedeDevolver(sale)` y el usuario tiene el mismo permiso que ve «Anular venta».

- [ ] **Step 3: Detalle.**
  - La sección `Devoluciones` sale solo si hay. Cada nota enseña fecha, sus líneas (`items`), monto, número y `NotaCreditoEcf` con su E34, como la de anulación.
  - Cada línea con devuelto > 0 enseña `<devuelto> de <cantidad> devuelto`.

- [ ] **Step 4: Movimientos y anular.**
  - En Movimientos, `Devuelto RD$X` sale bajo el total cuando `returnedTotal > 0`.
  - En «Anular venta», con `devoluciones?.length`, el texto `Esta venta tiene devoluciones. Devuelve lo que queda en vez de anularla.` y el botón deshabilitado.

- [ ] **Step 5: Verificar** con `npm run typecheck` y `npm run build`. Esperado: sin errores. La prueba en el navegador la hace el controlador en la demo.

- [ ] **Step 6: Commit** · mensaje `4C: diálogo Devolver artículos, devoluciones en el detalle y en Movimientos`.

---

### Task 7: Reportes en neto

**Files:**
- Modify, aplicando `ventaNeta` donde hoy se quitan las anuladas:
  - `src/app/(app)/dashboard/page.tsx:73`
  - `src/app/(app)/reports/date-range/page.tsx:52`
  - `src/app/(app)/reports/sales-summary/page.tsx:181` (solo `ventas`, no `anuladas`)
  - `src/hooks/use-ventas-de-ganancia.ts:119`
  - `src/app/(app)/reports/comisiones/page.tsx` (las ventas del cálculo)
  - `src/app/(app)/reports/camareros/page.tsx` (las ventas del cálculo)
  - `src/lib/estrellas.ts:41` (`vigentes`)
- Modify, consultas propias que piden lo devuelto y lo restan:
  - `src/app/(app)/reports/user-sales/page.tsx`: `returned_total` y `sale_items(returned_quantity)`;
  - `src/app/(app)/reports/ventas-rapidas/page.tsx`: `returned_quantity`; la cantidad neta, y las de 0 fuera;
  - `src/hooks/use-clientes-estrella.ts`: `returned_total`.
- Modify: `src/app/(app)/reports/anulados/page.tsx` (`kind 'devolucion'` → etiqueta `Devolución`; sus totales cuentan aparte de las anulaciones)
- Check: `src/app/(app)/reports/taxes/page.tsx` y `src/app/(app)/reports/ventas-607/page.tsx`
  - No deben suponer una nota por venta ni solo dos tipos.
  - Si lo suponen, se arreglan aquí.
- Test: `scripts/tests/devolucion.test.mjs`, `scripts/tests/dgii-607.test.mjs`

**Interfaces:**
- Consumes: Task 5 (`ventaNeta`, `rowToCreditNote`).

- [ ] **Step 1: Escribir las pruebas:**
  - en `devolucion.test.mjs`:
    - `comisión sobre lo neto`: `comisionDeVenta(ventaNeta(v))` de la venta de la Task 5 con 5 % da 50.00;
    - `estrellas cuentan lo neto`: `rankingClientes` con esa venta da 1180 al cliente;
  - en `dgii-607.test.mjs`: `una nota de devolución lleva su propia propina en la casilla 16`.

- [ ] **Step 2: Correr** `npm test`. Esperado: fallan las nuevas que dependen de cambios (estrellas y 607).

- [ ] **Step 3: Aplicar** los cambios de Files.

- [ ] **Step 4: Verificar** con `npm test`, `npm run typecheck` y `npm run build`. Esperado: todo pasa.

- [ ] **Step 5: Commit** · mensaje `4C: los reportes cuentan la venta neta y Anulados enseña las devoluciones`.

---

### Task 8: Devolver un plato desde el pedido

**Files:**
- Modify: `src/lib/supabase/mappers.ts:1341`: en el embed del pedido, `sales(id, ncf, …, sale_items(id, restaurant_item_id, quantity, returned_quantity))`; las líneas de `VentaConLineas` llevan `saleItemId` y `returnedQuantity`.
- Modify: `src/lib/restaurante-dividir.ts` (`pagadoPorPlato` resta lo devuelto)
- Modify: `src/components/restaurante/plato-fila.tsx` (`onDevolver?: (item) => void`; con `pagado > 0` y `onDevolver`, el botón dice `Devolver` en vez de «Anular plato»)
- Modify: la pantalla del pedido que usa `PlatoFila`. Pasa `onDevolver` solo a quien puede devolver, con el mismo permiso que «Anular venta». Si el plato está en una factura viva, abre `DevolverArticulosDialog` con `preseleccion`. Si está en varias, primero `¿De cuál factura?` con el NCF y lo que queda en cada una. Al terminar, recarga el pedido.
- Test: `scripts/tests/restaurante-dividir.test.mjs`

**Interfaces:**
- Consumes: Task 6 (`DevolverArticulosDialog`); Task 5 (`porDevolver`). La venta para el diálogo sale de `useSales().sales`; si no está, `supabase.from('sales').select(SALE_SELECT).eq('id', id).single()` con `rowToSale`.

- [ ] **Step 1: Escribir la prueba** `pagadoPorPlato resta lo devuelto`. Dos ventas vivas del plato con 1 cada una, y la primera con `returnedQuantity` 1 → pagado 1.

- [ ] **Step 2: Correr** `npm test`. Esperado: falla la nueva.

- [ ] **Step 3: Implementar** lo de Files.

- [ ] **Step 4: Verificar** con `npm test`, `npm run typecheck` y `npm run build`. Esperado: todo pasa.

- [ ] **Step 5: Commit** · mensaje `4C: Devolver un plato cobrado desde el pedido`.

---

## Después de las tareas (controlador)

1. Aplicar las tres migraciones por MCP y comprobarlas:
   - las huellas de las funciones vivas antes;
   - `get_advisors` de seguridad después;
   - las dos suites otra vez contra lo aplicado.
2. Pedir a Louis el OK para desplegar `ecf-emitir`, y desplegarla.
3. **Demo.** Devolver en el navegador:
   - una venta E32 parcial y luego lo que queda;
   - una E31 con RNC;
   - un plato de Baco con 10 % aparte, y uno con 10 % incluido.
4. **TesteCF.** Que las E34 salgan aceptadas después de su factura.
5. **Revisar en la demo** Movimientos, el detalle, Anulados, Ganancias y Cocina.
6. `npm run build` y abrir el PR.
