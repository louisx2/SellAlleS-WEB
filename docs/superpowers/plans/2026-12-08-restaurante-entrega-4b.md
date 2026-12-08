# Restaurante 4B — Dividir la cuenta y unir mesas Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Que una cuenta se cobre en varias facturas (por plato o en partes casi iguales), cada una con su comprobante, y que una cuenta pueda juntar varias mesas.

**Architecture:** La mesa sigue con una sola cuenta. La base calcula «pagado» de cada plato sumando sus líneas en las ventas vivas del pedido, y `restaurante_vincular_venta` acepta una venta que no cubre todo solo si es la parte que se preparó en «Dividir» (`restaurant_orders.charging_part`). Unir mesas guarda las mesas extra en `restaurant_orders.joined_place_ids`, y todo lo que busca «la cuenta abierta de una mesa» pasa por un helper. En el front, una función pura calcula pagado, falta y las partes iguales; la pantalla del pedido abre el carrito del POS con la parte elegida.

**Tech Stack:** Next 14 (export estático), Supabase (Postgres/plpgsql, RLS), `node --test` para las reglas puras, suite SQL `supabase/tests/restaurante.sql`.

**Spec:** `docs/superpowers/specs/2026-12-07-restaurante-dividir-unir-design.md` (diseño base: `2026-11-29-restaurante-design.md`).

## Global Constraints

- Todo texto que ve el usuario va en español dominicano sencillo y nunca nombra al proveedor de firmas.
- **Cantidades de una parte: múltiplos de 0.01** (la DGII acepta 2 decimales en `CantidadItem`; `_shared/ecf/armar.ts` rechaza más). `restaurant_order_items.quantity` y `sale_items.quantity` son `numeric(12,3)`.
- **Pagado de un plato** = suma de `sale_items.quantity` con ese `restaurant_item_id` en las ventas del pedido con `cancelled_at is null`. **Falta** = cantidad del plato − pagado (los platos `void` no cuentan). Cuenta pagada completa = a ningún plato vigente le falta nada.
- **Dividir solo con `charge_mode = 'at_end'`.** Con `'upfront'` toda venta cubre todo lo que falta, como hoy.
- **Una mesa está en una sola cuenta abierta**, como `place_id` o dentro de `joined_place_ids`. Todo cambio de mesas va bajo el candado de siempre: `pg_advisory_xact_lock(hashtextextended('restaurant_orders:' || <branch_id>::text, 0))`.
- Permiso de las RPC nuevas (`restaurante_preparar_parte`, `restaurante_unir_mesa`, `restaurante_soltar_mesa`): `restaurante_tiene_permiso(<branch>, 'restaurant', 'edit')` y `_restaurante_alcance(<branch>, <company>)`, como `restaurante_mover_pedido`.
- Migraciones: `supabase/migrations/20261208100000_restaurante_dividir.sql` (Task 1) y `supabase/migrations/20261208110000_restaurante_unir.sql` (Task 2). Las aplica el controlador por MCP (`apply_migration`); nunca `supabase db push`. **No se toca `create_sale_with_items`.** Toda función que ya existe se rehace desde su definición viva (`select pg_get_functiondef('public.<fn>(<args>)'::regprocedure)` contra producción, por el CLI de abajo) y se le cambia solo lo que dice la tarea. Funciones nuevas: `security definer set search_path = public`, `revoke all … from public, anon, authenticated;` y `grant execute … to authenticated, service_role;` (los helpers `_restaurante_*` sin grant). Columnas nuevas sin FK hacia `restaurant_orders` (una segunda relación vuelve ambiguos los embeds de PostgREST, ver `cancelled_by`).
- Corridas de la suite contra producción, siempre revertidas: archivo `begin; <migraciones nuevas que falten>; <supabase/tests/restaurante.sql>; do $$ begin raise exception 'SUITE_RST_OK %', (select count(*) from rst_resultado); end $$;` y `"$LOCALAPPDATA/npm-cache/_npx/aa8e5c70f9d8d161/node_modules/.bin/supabase" db query --remote=qwpjclqinruhtxgkrxwr --yes -f <archivo>`. Pasa si la salida dice `SUITE_RST_OK <N>` y no `FALLAN`. Solo para corridas que terminan en `raise` (permiso de Louis para toda la entrega 4).
- Textos fijos (exactos):
  - Rechazo de venta: `Las líneas del pedido cambiaron. Vuelve a abrir el cobro desde Pedidos.` (el de hoy).
  - `Ya se cobró una parte de este plato. Anula primero la factura de esa parte.`
  - `Este pedido tiene partes cobradas. Anula sus facturas primero.`
  - `No se puede unir: una de las cuentas ya tiene partes cobradas.`
  - Motivo de la cuenta absorbida: `Unida al pedido #<número>`.
  - Botones y etiquetas: `Dividir`, `Cobrar lo que falta`, `Por plato`, `Partes iguales`, `Cobrar esta parte`, `Cobrar una parte`, `Falta RD$X. ¿Entre cuántos?` (de 2 a 20), `Pagado`, `Falta`, `Total`, `Unir mesa`, `Soltar <mesa>`, encabezado `Mesa 3 + Mesa 4`, mesa unida en el mapa `con Mesa 3`, plato `1 de 2 pagado`, estado `Parte anulada`.
- Quien no divide no nota cambio: cobrar la cuenta entera, el texto «Cobrar» / «Cobrar y enviar», «Venta anulada» y «Abrir de nuevo para cobrar» siguen como hoy.

## Review Focus

- Dos cajeros a la vez: uno prepara una parte y el otro cobra «lo que falta» entero. Se espera que la cuenta quede pagada una sola vez y que el carrito de la parte se rechace (su cantidad pasa de lo que falta). → S2 (g).
- Partes iguales con poco que repartir (0.01 de un plato entre 5): la parte sale vacía y el diálogo lo dice, sin abrir un carrito vacío. → Task 3 (`parteIgual`) y Task 4.
- Un plato de la parte preparada se anula antes de cobrarla: la venta se rechaza, no cobra un plato anulado. → S2 (h).
- Unir cuando la otra cuenta tiene platos en cocina: los tickets siguen en cocina con su hora, ahora con el número de la cuenta que se queda. → U2.
- Sucursal con ITBIS y 10 % incluidos en el precio, parte de 0.33: la venta entra (el 10 % cuadra con la holgura de 2 centavos de `vincular`). Lo prueba el controlador en la demo y en TesteCF; la suite usa ventas sin ITBIS.

---

### Task 1: Dividir en la base (cobro por partes)

**Files:**
- Create: `supabase/migrations/20261208100000_restaurante_dividir.sql`
- Modify: `supabase/tests/restaurante.sql` (encabezado: describir los S*; casos S1–S7 antes del bloque final; total de casos 49 → 56)

**Interfaces:**
- Produces:
  - Columna `restaurant_orders.charging_part jsonb` (null = ninguna parte en cobro). Forma: `[{"item_id": "<uuid>", "quantity": <numeric>}]`.
  - `_restaurante_pagado(p_order_id uuid) returns table (item_id uuid, pagado numeric)`, stable: lo pagado de cada plato del pedido en sus ventas vivas.
  - `_restaurante_cerrar_cuenta(p_order_id uuid) returns void`: `status = 'paid'`, `paid_at = now()`, y congela `commission_rate` como hoy lo hace `vincular` (comisión de camarero encendida y `staff_id` no nulo → `restaurant_staff.commission_rate`; si no, null).
  - RPC `restaurante_preparar_parte(p_order_id uuid, p_lineas jsonb) returns void`.
  - Cambios en `restaurante_vincular_venta(uuid)`, `restaurante_reabrir_pedido(uuid)`, `restaurante_anular_plato(uuid, text)`, `restaurante_cancelar_pedido(uuid, text)`, `restaurante_agregar_plato(...)`, `_restaurante_qr_platos_hoy(uuid, uuid)`.

- [ ] **Step 1: Escribir los casos S1–S7 en la suite** (bloques `do $$ … $$` como los C*, con `pg_temp.igual` / `pg_temp.debe_fallar` / `pg_temp.como`; cada uno anota en `rst_resultado`). Antes de los S*, como superusuario: `update restaurant_settings set charge_mode = 'at_end', waiter_commission = true, tip_enabled = false where branch_id = '…f1b1';`. Agregar `pg_temp.lineas_parte(p_parte jsonb) returns jsonb`: las líneas de venta como `pg_temp.lineas`, pero con la cantidad de cada `{item_id, quantity}` de `p_parte`. Pedidos de mostrador del cajero `…f1f2`, camarero `…f161` (5 %), Plato del día `…f101` (300) y Refresco `…f102` (60).
  - **S1 por plato en dos partes.** Plato ×2 + Refresco ×1. `restaurante_preparar_parte(o, '[{"item_id":<plato>,"quantity":1}]')` → `charging_part` no nulo. Venta con esa línea → total 300; el pedido sigue `open`, `charging_part` null, `commission_rate` null, `paid_at` null. Venta con lo que falta (plato 1 + refresco 1), **sin preparar** → `paid`, `paid_at` no nulo, `commission_rate = 5`. Suma de las dos ventas vivas = 660.
  - **S2 protecciones.** (a) Plato ×1; se arman las líneas; se agrega Refresco ×1; venta con las líneas viejas sin preparar → falla `%Las líneas del pedido cambiaron%` (como hoy). (b) Preparar `[plato 1]`; venta con `[refresco 1]` → falla igual. (c) Preparar con cantidad mayor que la que falta → `%pasa de lo que falta%`. (d) Cantidad `0.333` → `%2 decimales%`. (e) `'[]'` → `%al menos un plato%`. (f) Con `charge_mode = 'upfront'` (cambiarlo y devolverlo como superusuario), preparar → `%Cobrar al final%`. (g) Preparar `[plato 1]` de un plato ×2, luego venta con todo lo que falta sin preparar → `paid`; después la venta con `[plato 1]` → falla `%Las líneas del pedido cambiaron%`. (h) Preparar `[plato 1, refresco 1]`, anular el refresco (pendiente: `restaurante_anular_plato(id, '')`), venta con esas líneas → falla `%Las líneas del pedido cambiaron%`.
  - **S3 partes casi iguales.** Plato ×1. Preparar `0.33` → venta 99 → `open`. Preparar `0.33` → venta 99 → `open`. Venta con lo que falta (`0.34`) → `paid`. Las tres `sale_items.quantity`: 0.33, 0.33, 0.34; suma de totales 300.
  - **S4 anular una parte y reabrir.** Cuenta cobrada en dos partes (plato 1 + plato 1). `annul_sale(<parte 2>, 'Prueba', 'cash')` → el pedido sigue `paid`. `restaurante_reabrir_pedido` → `open`, `commission_rate` null, `paid_at` null. Venta con lo que falta (plato 1, sin preparar) → `paid`. `restaurante_reabrir_pedido` sobre una cuenta pagada sin nada que falte → falla `%venta vigente%` (el texto de hoy se queda).
  - **S5 anular plato y cancelar con partes.** Plato ×1 + Refresco ×1; parte cobrada `[plato 1]`. `restaurante_anular_plato(<plato>, 'x')` → `%Ya se cobró una parte de este plato%`. `restaurante_cancelar_pedido(o, 'x')` → `%partes cobradas%`. `restaurante_anular_plato(<refresco>, '')` → el pedido pasa solo a `paid` con `commission_rate = 5`.
  - **S6 existencias.** Otros casos dejan Refrescos pedidos en cuentas abiertas de la empresa, así que el caso calcula `P` = lo que falta por cobrar del Refresco en las cuentas abiertas de `…f1a0`. Como superusuario, `update products set stock = P + 3 where id = '…f102'`. Pedido A con Refresco ×2; parte cobrada `[refresco 1]` (el stock baja a `P + 2`). Pedido B: agregar Refresco ×1 → entra. Agregar Refresco ×1 otra vez → falla `%sin existencia%`.
  - **S7 permisos.** `restaurante_preparar_parte` con rol `anon` → `%permission denied for function%`. El cocinero `…f1f5` (otra sucursal) sobre un pedido de `…f1b1` → `%no encontrado%`. `proacl` de `restaurante_preparar_parte(uuid,jsonb)` sin `anon`.
  - Cambiar el bloque final: 49 → 56.

- [ ] **Step 2: Correr la suite sin la migración** (archivo: `begin; <restaurante.sql>; raise …`). Esperado: `FALLAN` con S1–S7 (no existe `restaurante_preparar_parte`).

- [ ] **Step 3: Escribir la migración `20261208100000_restaurante_dividir.sql`**
  - `alter table public.restaurant_orders add column charging_part jsonb;` (comentario: la parte que se está cobrando; la escribe `restaurante_preparar_parte` y la borra `vincular`).
  - `_restaurante_pagado` y `_restaurante_cerrar_cuenta` (ver Interfaces).
  - `restaurante_preparar_parte(p_order_id, p_lineas)`: pedido de su alcance y permiso (si no, `Pedido no encontrado.`); `status = 'open'` (si no, `Este pedido ya no está abierto.`); `charge_mode` de la sucursal `'at_end'` (si no, `Dividir la cuenta es solo con «Cobrar al final».`); `p_lineas` arreglo con al menos una línea de cantidad > 0 (si no, `Elige al menos un plato.`); cada `item_id` es un plato no anulado del pedido, una vez; cada `quantity = round(quantity, 2)` (si no, `La DGII acepta 2 decimales en la cantidad.`) y `<= falta` (si no, `La cantidad de «<nombre>» pasa de lo que falta.`). Guarda `charging_part = p_lineas` normalizado (solo `item_id` y `quantity`, sin las de 0).
  - `restaurante_vincular_venta`: desde su definición viva, cambiar el bloque «Las líneas del pedido en la venta son exactamente sus platos vigentes» por: cada línea con `restaurant_item_id` es un plato no anulado del pedido, mismo producto, cantidad > 0 y `<=` lo que le falta (sin contar esta venta); cada plato una vez; al menos una línea del pedido. **Cubre todo** = cada plato con falta > 0 tiene una línea con cantidad = su falta. Si no cubre todo: hace falta `charge_mode = 'at_end'` y que el conjunto `(restaurant_item_id, quantity)` de la venta sea igual a `charging_part`; si no, el rechazo de siempre. La revisión del 10 % se queda igual (sobre esta venta). Siempre `charging_part = null`. Si cubre todo: `_restaurante_cerrar_cuenta` y, con `'upfront'`, `_restaurante_enviar` como hoy. Si no, la cuenta sigue abierta.
  - `restaurante_reabrir_pedido`: la condición pasa a «`status = 'paid'` y a algún plato vigente le falta algo» (si no, el mensaje de hoy, `Este pedido tiene una venta vigente.`). Además `charging_part = null`.
  - `restaurante_anular_plato`: si el plato tiene pagado > 0 → `Ya se cobró una parte de este plato. Anula primero la factura de esa parte.` Después de anular, si el pedido está `open`, tiene alguna venta viva y no falta nada → `_restaurante_cerrar_cuenta`.
  - `restaurante_cancelar_pedido`: con alguna venta viva del pedido → `Este pedido tiene partes cobradas. Anula sus facturas primero.`
  - `restaurante_agregar_plato` y `_restaurante_qr_platos_hoy`: en la suma de lo pedido en cuentas abiertas, cada plato cuenta `quantity − pagado`, no `quantity`.
  - Permisos de `restaurante_preparar_parte` según Global Constraints. Las funciones rehechas conservan sus `grant` de hoy.

- [ ] **Step 4: Correr la suite con la migración** (archivo: `begin; <migración>; <restaurante.sql>; raise …`). Esperado: `SUITE_RST_OK 56`.

- [ ] **Step 5: Commit**

```bash
git add supabase/migrations/20261208100000_restaurante_dividir.sql supabase/tests/restaurante.sql
git commit -m "Restaurante: cobrar la cuenta por partes en la base"
```

---

### Task 2: Unir mesas en la base

**Files:**
- Create: `supabase/migrations/20261208110000_restaurante_unir.sql`
- Modify: `supabase/tests/restaurante.sql` (encabezado: describir los U*; casos U1–U6; total 56 → 62)

**Interfaces:**
- Consumes: Task 1 (`charging_part`, `restaurante_reabrir_pedido` de la migración 20261208100000 como definición de partida).
- Produces:
  - Columnas `restaurant_orders.joined_place_ids uuid[] not null default '{}'` y `restaurant_orders.merged_into uuid` (sin FK; comentario del porqué).
  - `_restaurante_cuenta_de_mesa(p_place_id uuid) returns uuid`: el id de la cuenta `open` cuyo `place_id = p_place_id` o con `p_place_id = any(joined_place_ids)`; null si no hay.
  - RPC `restaurante_unir_mesa(p_order_id uuid, p_place_id uuid) returns void` y `restaurante_soltar_mesa(p_order_id uuid, p_place_id uuid) returns void`.
  - Cambios en `restaurante_abrir_pedido`, `restaurante_mover_pedido`, `restaurante_reabrir_pedido`, `restaurante_qr_aceptar(uuid, uuid)`, `restaurante_qr_estado(text, text)`.

- [ ] **Step 1: Escribir los casos U1–U6.** Como superusuario, crear Mesa 2, Mesa 3 y Mesa 4 en `…f1b1` (ids `…f142`, `…f143`, `…f144`, zona `…f131`) y una mesa de `…f1b2` para el caso de otra sucursal. `charge_mode = 'at_end'`.
  - **U1 unir mesa libre.** Pedido en Mesa 1 → `restaurante_unir_mesa(o, Mesa 2)` → `joined_place_ids = {Mesa 2}`. `restaurante_abrir_pedido` en Mesa 2 → `%ya tiene una cuenta abierta%`. `restaurante_soltar_mesa(o, Mesa 2)` → `joined_place_ids = {}` y abrir en Mesa 2 entra. `restaurante_mover_pedido(o, Mesa 2)` cuando Mesa 2 está unida a `o` → `place_id = Mesa 2` y Mesa 2 sale de `joined_place_ids`.
  - **U2 unir con cuenta.** Pedido A en Mesa 1 sin camarero; pedido B en Mesa 3 con camarero `…f161`, Mesa 4 unida a B y un Plato enviado a cocina (`restaurante_enviar_a_cocina`). `restaurante_unir_mesa(A, Mesa 3)` → el plato y su ticket tienen `order_id = A`, el ticket conserva `status` y `sent_at`; B queda `cancelled`, `cancel_reason = 'Unida al pedido #<número de A>'`, `merged_into = A`, `cancelled_by` no nulo; `A.joined_place_ids` tiene Mesa 3 y Mesa 4; `A.staff_id = …f161`.
  - **U3 lo que no se puede.** Con una parte cobrada en A → unir → `%partes cobradas%`; igual si la parte cobrada está en la cuenta de la otra mesa. Unir la mesa principal de A o una ya unida → `%ya está en esta cuenta%`. Mesa de otra sucursal → `%no es de esta sucursal%`. Pedido de mostrador sin mesa → `%Pon primero%`. Soltar una mesa que no está unida → `%no está unida%`.
  - **U4 cobrar y reabrir.** A con Mesa 3 unida, cobrada entera → abrir en Mesa 3 entra. Anular esa venta y `restaurante_reabrir_pedido(A)` → `joined_place_ids = {}`.
  - **U5 el QR de una mesa unida.** Con el QR de la sucursal encendido y Mesa 2 unida a A (con código QR como en los Q*): una solicitud de pedido desde Mesa 2 aceptada con `restaurante_qr_aceptar` agrega sus platos a A (no abre cuenta nueva); `restaurante_qr_estado(<código de Mesa 2>, <dispositivo>)` trae el número de A.
  - **U6 permisos.** `anon` → `%permission denied for function%` en unir y soltar; el cocinero `…f1f5` → `%no encontrado%`; `proacl` de las dos sin `anon`.
  - Bloque final: 56 → 62.

- [ ] **Step 2: Correr la suite con la migración de Task 1 y sin esta.** Esperado: `FALLAN` con U1–U6.

- [ ] **Step 3: Escribir la migración `20261208110000_restaurante_unir.sql`**
  - Las dos columnas y `_restaurante_cuenta_de_mesa` (stable).
  - `restaurante_abrir_pedido`, `restaurante_mover_pedido`, `restaurante_reabrir_pedido`, `restaurante_qr_aceptar`: cada «cuenta abierta de esta mesa» (`place_id = X and status = 'open'`) pasa a `_restaurante_cuenta_de_mesa(X)` (en mover y reabrir, distinta del propio pedido). Mover a una mesa unida al mismo pedido la saca de `joined_place_ids`. Reabrir pone `joined_place_ids = '{}'`.
  - `restaurante_qr_estado`: donde busca la cuenta por `o.place_id = v_place.id`, también `v_place.id = any(o.joined_place_ids)`.
  - `restaurante_unir_mesa(p_order_id, p_place_id)`, bajo el candado de la sucursal:
    - pedido de su alcance y permiso (`Pedido no encontrado.`) y `open` (`Este pedido ya no está abierto.`);
    - con `place_id` (`Pon primero esta cuenta en una mesa.`);
    - la mesa es activa y de su sucursal (`Esa mesa no es de esta sucursal.`) y no es suya (`Esa mesa ya está en esta cuenta.`);
    - ninguna de las dos cuentas tiene ventas vivas (`No se puede unir: una de las cuentas ya tiene partes cobradas.`).
    - **Si la mesa tiene cuenta B:**
      - los platos, los tickets de cocina y las solicitudes del QR de B pasan a `order_id = p_order_id`;
      - `joined_place_ids` suma `B.place_id` y `B.joined_place_ids`;
      - si el pedido no tiene camarero, toma `B.staff_id`;
      - B queda `cancelled` con `cancelled_at = now()`, `cancelled_by = auth.uid()`, `cancel_reason = 'Unida al pedido #' || número`, `merged_into = p_order_id` y `joined_place_ids = '{}'`.
    - **Si la mesa está libre:** solo se suma a `joined_place_ids`.
    - En los dos casos, `charging_part = null`.
  - `restaurante_soltar_mesa(p_order_id, p_place_id)`: mismo alcance, permiso y candado; la mesa tiene que estar en `joined_place_ids` (`Esa mesa no está unida a esta cuenta.`); la quita.
  - Permisos de las dos según Global Constraints.

- [ ] **Step 4: Correr la suite con las dos migraciones.** Esperado: `SUITE_RST_OK 62`.

- [ ] **Step 5: Commit**

```bash
git add supabase/migrations/20261208110000_restaurante_unir.sql supabase/tests/restaurante.sql
git commit -m "Restaurante: unir y soltar mesas en la base"
```

---

### Task 3: Lo pagado y lo que falta en el front (reglas, datos y reportes)

**Files:**
- Create: `src/lib/restaurante-dividir.ts`
- Create: `scripts/tests/restaurante-dividir.test.mjs`
- Modify: `src/lib/types.ts` (`RestaurantOrderSale`; `RestaurantOrder` + `ventas`, `joinedPlaceIds`, `mergedInto`)
- Modify: `src/lib/supabase/mappers.ts` (`rowToRestaurantOrder`; constante `PEDIDO_CON_VENTAS`)
- Modify: `src/lib/restaurante-api.ts` (`prepararParte`, `unirMesa`, `soltarMesa`)
- Modify: `src/hooks/use-restaurante.ts` (`usePedidos`)
- Modify: `src/app/(app)/restaurante/page.tsx` (lista de pedidos)
- Modify: `src/hooks/use-pedidos-cobrados.ts`

**Interfaces:**
- Consumes: columnas de Task 1 y 2 (`charging_part` no se lee en el front; `joined_place_ids`, `merged_into` sí).
- Produces:
  - `type RestaurantOrderSale = { id: string; createdAt: Date; cancelled: boolean; totals?: { subtotal: number; itbisAmount: number; propinaLegal: number; total: number }; lineas?: { itemId: string; quantity: number }[] }`.
  - `RestaurantOrder` + `ventas: RestaurantOrderSale[]` (por `created_at`), `joinedPlaceIds: string[]`, `mergedInto: string | null`. **Se quedan por ahora** `saleId`, `saleCancelled`, `saleTotals` (Task 4 los quita).
  - `PEDIDO_CON_VENTAS = '*, sales(id, created_at, cancelled_at, subtotal, itbis_amount, propina_legal, total, sale_items(restaurant_item_id, quantity))'`.
  - En `restaurante-dividir.ts`:
    - `MAX_PARTES = 20`;
    - `type LineaDeParte = { itemId: string; quantity: number }`;
    - todas reciben las ventas como las trae `PEDIDO_CON_VENTAS` (con `lineas`). Una venta sin `lineas` no sirve para calcular la falta, así que solo se usan donde se carga esa consulta;
    - `pagadoPorPlato(ventas): Map<string, number>` (a 3 decimales);
    - `faltaPorPlato(items, ventas): Map<string, number>` (solo los platos no anulados, falta ≥ 0, a 3 decimales);
    - `faltaAlgo(items, ventas): boolean`;
    - `hayPartesCobradas(ventas): boolean` (alguna venta viva);
    - `sumaDeVentas(ventas): { subtotal; itbisAmount; propinaLegal; total }` (las vivas, a 2 decimales);
    - `parteIgual(lineas: { itemId: string; falta: number; precio: number }[], partes: number): LineaDeParte[]`;
    - `validarParte(parte: LineaDeParte[], falta: Map<string, number>): string | null`.
  - En `restaurante-api.ts`:
    - `prepararParte(orderId: string, lineas: LineaDeParte[]): Promise<RpcResult<void>>` (RPC `restaurante_preparar_parte`, `p_lineas` como `[{item_id, quantity}]`);
    - `unirMesa(orderId: string, placeId: string): Promise<RpcResult<void>>`;
    - `soltarMesa(orderId: string, placeId: string): Promise<RpcResult<void>>`.

- [ ] **Step 1: Escribir las pruebas en `scripts/tests/restaurante-dividir.test.mjs`** (Node quita los tipos del .ts; solo `import type`):

```js
const viva = (lineas, total = 0) => ({ cancelled: false, lineas, totals: { subtotal: total, itbisAmount: 0, propinaLegal: 0, total } });
const anulada = (lineas, total = 0) => ({ ...viva(lineas, total), cancelled: true });
const items = [
  { id: 'a', status: 'delivered', quantity: 4 },
  { id: 'b', status: 'ready', quantity: 4 },
  { id: 'c', status: 'void', quantity: 1 },
];

test('pagado y falta cuentan solo las ventas vivas', () => {
  const ventas = [viva([{ itemId: 'a', quantity: 1.33 }]), anulada([{ itemId: 'b', quantity: 4 }]), viva([{ itemId: 'a', quantity: 0.67 }])];
  assert.deepEqual([...pagadoPorPlato(ventas)], [['a', 2]]);
  assert.deepEqual([...faltaPorPlato(items, ventas)], [['a', 2], ['b', 4]]);
  assert.equal(faltaAlgo(items, ventas), true);
  assert.equal(faltaAlgo(items, [viva([{ itemId: 'a', quantity: 4 }, { itemId: 'b', quantity: 4 }])]), false);
  assert.equal(hayPartesCobradas([anulada([])]), false);
  assert.equal(hayPartesCobradas([anulada([]), viva([])]), true);
});

test('sumaDeVentas suma solo las vivas', () => {
  assert.deepEqual(sumaDeVentas([viva([], 399.5), anulada([], 100), viva([], 399)]),
    { subtotal: 798.5, itbisAmount: 0, propinaLegal: 0, total: 798.5 });
});

test('parteIgual: casi iguales, la última cuadra', () => {
  assert.deepEqual(parteIgual([{ itemId: 'a', falta: 4, precio: 250 }, { itemId: 'b', falta: 4, precio: 50 }], 3),
    [{ itemId: 'a', quantity: 1.33 }, { itemId: 'b', quantity: 1.34 }]);
  assert.deepEqual(parteIgual([{ itemId: 'a', falta: 2.67, precio: 250 }, { itemId: 'b', falta: 2.66, precio: 50 }], 2),
    [{ itemId: 'a', quantity: 1.33 }, { itemId: 'b', quantity: 1.33 }]);
  assert.deepEqual(parteIgual([{ itemId: 'a', falta: 1.34, precio: 250 }, { itemId: 'b', falta: 1.33, precio: 50 }], 1),
    [{ itemId: 'a', quantity: 1.34 }, { itemId: 'b', quantity: 1.33 }]);
  assert.deepEqual(parteIgual([{ itemId: 'a', falta: 0.02, precio: 300 }], 3), [{ itemId: 'a', quantity: 0.01 }]);
  assert.deepEqual(parteIgual([{ itemId: 'a', falta: 0.01, precio: 300 }], 5), []);
  assert.deepEqual(parteIgual([{ itemId: 'a', falta: 0, precio: 300 }, { itemId: 'b', falta: 1, precio: 60 }], 2),
    [{ itemId: 'b', quantity: 0.5 }]);
});

test('validarParte', () => {
  const falta = new Map([['a', 2], ['b', 0.5]]);
  assert.equal(validarParte([{ itemId: 'a', quantity: 1 }, { itemId: 'b', quantity: 0.5 }], falta), null);
  assert.equal(validarParte([], falta), 'Elige al menos un plato.');
  assert.equal(validarParte([{ itemId: 'a', quantity: 0 }], falta), 'Elige al menos un plato.');
  assert.equal(validarParte([{ itemId: 'a', quantity: 0.333 }], falta), 'La DGII acepta 2 decimales en la cantidad.');
  assert.equal(validarParte([{ itemId: 'a', quantity: 2.01 }], falta), 'Esa cantidad pasa de lo que falta.');
  assert.equal(validarParte([{ itemId: 'z', quantity: 1 }], falta), 'Esa cantidad pasa de lo que falta.');
});
```

- [ ] **Step 2: Correr** `npm test`. Esperado: FAIL, no existe `src/lib/restaurante-dividir.ts`.

- [ ] **Step 3: Implementar `src/lib/restaurante-dividir.ts`.** Cuentas en centésimos enteros para no arrastrar flotantes. `parteIgual`:

```
si partes <= 1: cada línea con falta > 0 sale con quantity = falta
ideal = Σ falta·precio / partes
por línea: c = round(falta·100); q = floor(c / partes); r = c − q·partes; cantidad = q/100
A = Σ cantidad·precio
candidatas = líneas con r > 0, por precio de mayor a menor (empate: orden de entrada)
por cada candidata: si |A + 0.01·precio − ideal| < |A − ideal| → cantidad += 0.01; A += 0.01·precio
devolver las líneas con cantidad > 0, en el orden de entrada
```

  `validarParte`: vacía o todas en 0 → `Elige al menos un plato.`; alguna no múltiplo de 0.01 → `La DGII acepta 2 decimales en la cantidad.`; alguna mayor que su falta (o plato sin falta) → `Esa cantidad pasa de lo que falta.`

- [ ] **Step 4: Tipos, mapper y API.** `rowToRestaurantOrder` llena `ventas` desde `r.sales` (con `sale_items` → `lineas` de los que traen `restaurant_item_id`), `joinedPlaceIds` desde `joined_place_ids ?? []`, `mergedInto` desde `merged_into ?? null`. Las tres funciones de `restaurante-api.ts` como las demás del archivo.

- [ ] **Step 5: Lista de pedidos y reportes.**
  - `usePedidos` selecciona `PEDIDO_CON_VENTAS`, y un cobrado sigue a la vista si `faltaAlgo(items, o.ventas)` (en vez de `o.saleCancelled`).
  - En `restaurante/page.tsx`, un cobrado con `faltaAlgo` enseña `Venta anulada` si no tiene ventas vivas y `Parte anulada` si sí. El monto de un abierto con partes es de Task 4.
  - `use-pedidos-cobrados.ts` arma `sale` de cada pedido con `sumaDeVentas` sobre todas sus ventas y `cancelled: !hayPartesCobradas(...)`. Así una cuenta en tres partes es un pedido.

- [ ] **Step 6: Correr** `npm test` y `npm run typecheck`. Esperado: todo PASS, typecheck limpio.

- [ ] **Step 7: Commit**

```bash
git add src/lib/restaurante-dividir.ts scripts/tests/restaurante-dividir.test.mjs src/lib/types.ts src/lib/supabase/mappers.ts src/lib/restaurante-api.ts src/hooks/use-restaurante.ts "src/app/(app)/restaurante/page.tsx" src/hooks/use-pedidos-cobrados.ts
git commit -m "Restaurante: lo pagado y lo que falta de cada cuenta en el front"
```

---

### Task 4: Dividir en la pantalla del pedido

**Files:**
- Create: `src/components/restaurante/dividir-dialog.tsx`
- Modify: `src/components/restaurante/cobrar.ts`
- Modify: `src/components/restaurante/plato-fila.tsx`
- Modify: `src/app/(app)/restaurante/pedido/pedido-client.tsx`
- Modify: `src/app/(app)/restaurante/page.tsx` (un abierto con partes cobradas enseña `Falta <monto>`)
- Modify: `src/lib/types.ts`, `src/lib/supabase/mappers.ts` (quitar `saleId`, `saleCancelled`, `saleTotals`)

**Interfaces:**
- Consumes: Task 3 (`faltaPorPlato`, `faltaAlgo`, `hayPartesCobradas`, `sumaDeVentas`, `parteIgual`, `validarParte`, `LineaDeParte`, `MAX_PARTES`, `prepararParte`, `PEDIDO_CON_VENTAS`).
- Produces:
  - `totalesDelPedido(items, ajustes, cantidades?: Map<string, number>): TotalesConPropina | null`. Con `cantidades`, cada plato entra con esa cantidad, y los que no están o tienen 0 no entran.
  - `abrirCobroDelPedido(orderId: string, parte?: LineaDeParte[]): Promise<CobroResult>`.
  - `DividirDialog` con props `{ open: boolean; onOpenChange(v: boolean): void; orderId: string; items: RestaurantOrderItem[]; falta: Map<string, number>; ajustes: AjustesDelCarrito; busy: boolean; onCobrar(parte: LineaDeParte[]): void }`.
  - `PlatoFila` + prop `pagado?: number`.

- [ ] **Step 1: `cobrar.ts`.**
  - `totalesDelPedido` con el tercer parámetro.
  - `abrirCobroDelPedido` lee los platos como hoy, más las ventas del pedido con sus líneas (`sales(cancelled_at, sale_items(restaurant_item_id, quantity))`), y calcula `faltaPorPlato`.
  - **Con `parte`:** `validarParte` (si falla, `{ ok: false, error }`); luego `prepararParte` (si falla, su error); el carrito lleva esas cantidades.
  - **Sin `parte`:** el carrito lleva lo que falta de cada plato con falta > 0. Sin nada que falte, `El pedido no tiene nada que cobrar.` Si no hay partes cobradas, falta = cantidad y el carrito sale igual que hoy.

- [ ] **Step 2: `dividir-dialog.tsx`** con dos pestañas (`Tabs` de `@/components/ui/tabs`, como el resto de la app):
  - **Por plato.**
    - Cada plato con falta > 0: nombre, «falta N», botones −/+ de 1 (entre 0 y su falta) y un campo para escribir la cantidad (hasta 2 decimales).
    - Abajo, «Esta parte: RD$…» con `totalesDelPedido(items, ajustes, cantidades).total`.
    - `Cobrar esta parte`, desactivado mientras `validarParte` dé error; el error se enseña debajo.
  - **Partes iguales.**
    - `Falta RD$X. ¿Entre cuántos?`, con X = total de lo que falta.
    - Número de 2 a `MAX_PARTES`. Por defecto, el guardado en `localStorage` con la clave `restaurante:partes:<orderId>`, y si no hay, 2.
    - Sale «Cada uno: ~RD$…» (lo que falta ÷ n) y «Esta parte: RD$…», el monto real de `parteIgual(...)` con el precio del plato (`unitPrice`).
    - `Cobrar una parte`. Al tocarlo guarda n − 1, o borra la clave si n − 1 < 2.
    - Si `parteIgual` sale vacía: `Lo que falta no alcanza para dividirlo entre <n>.` y el botón desactivado.
  - Los dos botones llaman `onCobrar(parte)`.

- [ ] **Step 3: `plato-fila.tsx`.** Con `0 < pagado < quantity`: `<pagado> de <quantity> pagado`. Con `pagado >= quantity > 0`: `Pagado`. En texto chico apagado, junto al estado.

- [ ] **Step 4: `pedido-client.tsx`.**
  - Carga con `PEDIDO_CON_VENTAS`.
  - `falta = faltaPorPlato(items, order.ventas)`, `partes = hayPartesCobradas(order.ventas)` y `pendiente = faltaAlgo(items, order.ventas)`.
  - **Cuenta:**
    - sin partes cobradas y abierta, como hoy;
    - con partes cobradas, `Pagado` (`sumaDeVentas(...).total`), `Falta` (`totalesDelPedido(items, ajustes, falta).total`) y `Total` = Pagado + Falta;
    - cobrada sin nada que falte, el desglose de `sumaDeVentas` (Subtotal, ITBIS, 10 %, Total), que reemplaza a `saleTotals`.
  - **Botones con la cuenta abierta:**
    - `Dividir`, con `modo === 'at_end'`, platos vivos y `pendiente`; abre `DividirDialog`, y `onCobrar` llama `abrirCobroDelPedido(order.id, parte)` y va a `/pos` (mismo manejo de `enCurso`/`busy` que `cobrar`);
    - el botón de cobrar dice `Cobrar lo que falta` con partes cobradas; si no, el texto de hoy.
  - **Cobrada con `pendiente`:**
    - estado `Venta anulada` sin ventas vivas, o `Parte anulada` con alguna;
    - botón `Abrir de nuevo para cobrar` (en vez de mirar `saleCancelled`).
  - `PlatoFila` recibe `pagado`, y `canVoid` es false si el plato tiene algo pagado.
  - `Cancelar pedido` no sale con partes cobradas.

- [ ] **Step 5:** quitar `saleId`, `saleCancelled` y `saleTotals` de `RestaurantOrder` y de `rowToRestaurantOrder`. En `restaurante/page.tsx`, un pedido abierto con `hayPartesCobradas` enseña `Falta <monto>` con `totalesDelPedido(items, ajustes, faltaPorPlato(items, o.ventas)).total`; sin partes, el total de hoy.

- [ ] **Step 6: Correr** `npm test` y `npm run typecheck`. Esperado: PASS y limpio.

- [ ] **Step 7: Commit**

```bash
git add src/components/restaurante/dividir-dialog.tsx src/components/restaurante/cobrar.ts src/components/restaurante/plato-fila.tsx "src/app/(app)/restaurante/pedido/pedido-client.tsx" "src/app/(app)/restaurante/page.tsx" src/lib/types.ts src/lib/supabase/mappers.ts
git commit -m "Restaurante: dividir la cuenta por plato o en partes iguales"
```

---

### Task 5: Unir mesas en las pantallas y en Platos anulados

**Files:**
- Modify: `src/app/(app)/restaurante/pedido/pedido-client.tsx`
- Modify: `src/components/restaurante/mapa-mesas.tsx`
- Modify: `src/app/(app)/restaurante/page.tsx` (`ocupadas`)
- Modify: `src/app/(app)/reports/platos-anulados/page.tsx`

**Interfaces:**
- Consumes: Task 3 (`joinedPlaceIds`, `mergedInto`, `unirMesa`, `soltarMesa`, `hayPartesCobradas`), Task 2 (las RPC).

- [ ] **Step 1: `pedido-client.tsx`.**
  - Encabezado: `Mesa 3 + Mesa 4`, la principal y después las unidas, con el nombre de `config.places`.
  - En las acciones secundarias, con `puedeOperar && abierto && order.placeId`:
    - `Unir mesa`, si no hay partes cobradas. Abre un diálogo con un select de las mesas activas de la sucursal, sin las de esta cuenta. Las que tienen cuenta abierta (principal o unida) dicen `(tiene cuenta: se pasan sus platos)`. Al confirmar llama a `unirMesa`, y el toast dice `Mesa unida`.
    - Un botón `Soltar <mesa>` por cada mesa unida, que llama a `soltarMesa`.
  - El diálogo de «Mover de mesa» cuenta como ocupadas también las `joined_place_ids` de las otras cuentas abiertas (`select('id, place_id, joined_place_ids')`).

- [ ] **Step 2: `mapa-mesas.tsx`.**
  - `porMesa` mete el pedido también en cada una de sus `joinedPlaceIds`.
  - La mesa unida dice `con <mesa principal>` donde hoy va la etiqueta del aviso (el aviso del QR tiene prioridad).
  - Tocarla abre la cuenta, como la principal.

- [ ] **Step 3: `restaurante/page.tsx`.** `ocupadas` suma las `joinedPlaceIds` de los pedidos abiertos. Lo usan «Nuevo pedido» y las solicitudes del QR.

- [ ] **Step 4: `platos-anulados/page.tsx`.** La consulta de cuentas canceladas agrega `.is('merged_into', null)`.

- [ ] **Step 5: Correr** `npm test`, `npm run typecheck` y `npm run build` (sin `next dev` corriendo). Esperado: PASS, limpio, build OK.

- [ ] **Step 6: Commit**

```bash
git add "src/app/(app)/restaurante/pedido/pedido-client.tsx" src/components/restaurante/mapa-mesas.tsx "src/app/(app)/restaurante/page.tsx" "src/app/(app)/reports/platos-anulados/page.tsx"
git commit -m "Restaurante: unir y soltar mesas en Pedidos y el mapa"
```

---

### Cierre (lo hace el controlador)

1. Revisión final de la rama.
2. Suite completa con las dos migraciones, revertida: `SUITE_RST_OK 62`.
3. `apply_migration` de las dos migraciones, en orden.
4. Suite contra la base aplicada y advisors.
5. Prueba en la demo:
   - cuenta en Mesa 1 dividida por plato y en partes iguales;
   - pantalla de Cocina;
   - unir Mesa 2 con cuenta y soltar;
   - anular una parte y abrir de nuevo;
   - limpiar con «Prueba de dividir».
6. TesteCF: una parte con cantidades de 2 decimales en E32, y en E31 con RNC.
7. `npm run build`.
8. PR a `louisx2/SellAlleS-WEB` sobre la rama de la 4A. Lo fusiona Louis.
