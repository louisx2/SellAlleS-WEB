# Restaurante · Entrega 1 (Base) — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** un módulo Restaurante encendible donde el mostrador o el camarero toma pedidos
(con mesa o sin ella), la cocina los ve en vivo en su pantalla, y el cobro pasa por la venta
normal del POS; con plato armado, menú de hoy y comisión del camarero.

**Architecture:**
- **Base de datos:** tablas `restaurant_*` propias. Los pedidos solo se escriben por RPC
  `restaurante_*` (`security definer`); la lectura es por RLS. Tres migraciones: tablas, RPC de
  pedidos y cocina, y cobro (que toca `create_sale_with_items` sobre su definición viva).
- **Cobro:** igual que Servicios. El pedido se abre como carrito del POS (`openRestaurantCart`),
  la venta lleva `restaurant_order_id` y cada línea su `restaurant_item_id`, y
  `restaurante_vincular_venta` comprueba las líneas y marca el pedido cobrado, en la misma
  transacción.
- **En vivo:** `useRealtimeReload` sobre las tablas de pedidos (se suman a `supabase_realtime`).
- **Reglas puras** (precio del plato, nombre, estaciones, colores del tiempo, fecha del día) en
  `src/lib/restaurante.ts`, sin React, con pruebas; la base aplica las mismas reglas.

**Tech Stack:** Next.js 14 (export estático), Supabase (Postgres, RLS, plpgsql, Realtime),
`node --test`.

**Spec:** `docs/superpowers/specs/2026-11-29-restaurante-design.md` (aprobado por Louis el
2026-11-30). Esta es la entrega 1 de 4. El 10 % de ley (entrega 2), el QR y la pantalla de
turnos (entrega 3), y dividir cuenta, unir mesas, recetas e impresora (entrega 4) quedan fuera.
También queda fuera elegir opciones de un plato armado desde el POS directo: en esta entrega
el plato armado se vende desde Pedidos.

## Global Constraints

- **Dónde va el código:** la app es el repo `SellAlleS-WEB` (github louisx2/SellAlleS-WEB). Se
  trabaja en un worktree de la app **dentro** del worktree de esta sesión:
  `git -C "<raíz>/SellAlleS-WEB" worktree add "<worktree sesión>/SellAlleS-WEB" -b claude/restaurante-entrega-1 origin/main`.
  Después: copiar `SellAlleS-WEB/.env.local` y crear un junction de `node_modules` hacia un
  checkout que tenga `qrcode` instalado. Migraciones en `SellAlleS-WEB/supabase/migrations/`,
  suite SQL en `SellAlleS-WEB/supabase/tests/restaurante.sql`.
- **Migraciones:** las aplico yo con `apply_migration` (MCP `732a3f20…`, project_id
  `qwpjclqinruhtxgkrxwr`); nunca `supabase db push`. Antes, verde en `begin … rollback` contra
  producción con la suite. Después: huellas md5, `get_advisors` y logs de la API. Texto con LF.
  `set local lock_timeout = '5s'` al principio de cada migración.
- **Objetos nuevos:** `revoke all … from public, anon, authenticated` antes de los grants;
  grants explícitos a `authenticated` y `service_role` (ver `SUPABASE.md`, «Grants en
  migraciones nuevas»). Funciones con `set search_path = public`. Las tablas de pedidos no dan
  `insert/update/delete` a `authenticated`: solo `select`.
- **`create_sale_with_items`:** se parte de `pg_get_functiondef` y la migración comprueba la
  huella md5 `b7c22b71a75de61ff035b6d707cd1af4` antes de reemplazarla (patrón de
  `20261119120000_taller_base.sql`). Si la huella no coincide, se detiene.
- **Enums:** comparar `payment_status`, `payment_method`, `ncf_type` con `::text`.
- **Sin FK dobles entre el mismo par de tablas:** `sales.restaurant_order_id → restaurant_orders`
  es el único enlace venta–pedido (el pedido **no** tiene `sale_id`). Cada tabla nueva tiene a lo
  sumo una FK hacia `profiles`.
- **Dentro de diálogos** no van `Select` de Radix: `<select>` nativo con las clases de `Input`.
- **Rutas estáticas:** nada de `[id]`; el detalle va por query (`/restaurante/pedido?id=`), como
  `/services/caso?id=`.
- **Listados** que puedan pasar de 1000 filas (reporte por período) usan `fetchAllRows`.
- **Palabras que ve la gente:** Pedido, Mesa, Zona, Estación, Cocina, Camarero, Menú de hoy,
  Agotado, Enviar a cocina, Listo, Entregado, Anular plato, Cobrar. Textos en español
  dominicano.
- **Fecha del día del negocio:** hora de República Dominicana, `America/Santo_Domingo` (UTC−4,
  sin horario de verano). El número corto del pedido empieza en 1 cada día por sucursal.
- **Módulo apagado = nada cambia:** con `restaurant` apagado, el POS, la venta, el 607 y el e-CF
  quedan idénticos.
- **Demo** (`00000000-0000-0000-0000-0000000000aa`): emite e-CF en TesteCF; Louis permite cobrar
  ahí. Datos de prueba por SQL o pantalla, y se borran al terminar.
- **PR** a `main`. No fusionar sin el OK de Louis. Las migraciones se aplican justo antes de
  fusionar (con su OK).

## Review Focus

1. **Dos cajas cobran el mismo pedido** (o se cobra dos veces el mismo carrito): la segunda
   venta falla con «El pedido #N ya fue cobrado» y no queda venta a medias. → T4, caso C2.
2. **El camarero agrega un plato mientras la caja está cobrando:** la venta falla con «Las
   líneas del pedido cambiaron. Vuelve a abrir el cobro desde Pedidos.» → T4, caso C3.
3. **Plato armado mal elegido** (falta el arroz, dos carnes donde va una, una opción de otro
   producto, una opción agotada hoy): `restaurante_agregar_plato` lo rechaza con el nombre del
   grupo. → T3, caso P3; T1, `validarEleccion`.
4. **Cocina de otra sucursal u otra empresa, o alguien sin sesión:** no ve ni marca pedidos que
   no son suyos. → T2, caso B4; T3, caso P8.
5. **Pedido de las 9 PM en RD:** cuenta para ese día (no para el siguiente, como pasaría en UTC),
   y el número vuelve a 1 a la medianoche de RD. → T1, `fechaDeNegocio`; T3, caso P1.

---

### Task 1: Reglas puras (`src/lib/restaurante.ts`)

**Files:**
- Create: `src/lib/restaurante.ts` (solo `import type`, para que Node lo cargue en las pruebas)
- Modify: `src/lib/types.ts` (tipos de abajo)
- Test: `scripts/tests/restaurante.test.mjs`

**Interfaces:**
- Produces (tipos en `types.ts`):
  - `RestaurantChargeMode = 'upfront' | 'at_end'`
  - `RestaurantOrderType = 'table' | 'counter' | 'takeout' | 'delivery'`
  - `RestaurantOrderStatus = 'open' | 'paid' | 'cancelled'`
  - `RestaurantItemStatus = 'pending' | 'in_kitchen' | 'ready' | 'delivered' | 'void'`
  - `OptionGroup { id; productId; name; minSelect: number; maxSelect: number; position: number; options: ProductOption[] }`
  - `ProductOption { id; groupId; name; priceDelta: number; isAvailable: boolean; soldOutOn: string | null; stationId: string | null; position: number }`
  - `ChosenOption { groupName: string; optionId: string; name: string; priceDelta: number; stationId: string | null }`
  - `RestaurantSettings { branchId; chargeMode; usesTables: boolean; orderTypes: RestaurantOrderType[]; waiterCommission: boolean; warnMinutes: number; lateMinutes: number }`
  - `RestaurantOrder { id; branchId; number: number; businessDate: string; placeId: string | null; orderType; customerName?: string; customerPhone?: string; staffId: string | null; commissionRate: number | null; status: RestaurantOrderStatus; notes?: string; createdAt: Date; paidAt?: Date; saleId?: string; saleCancelled?: boolean }`
  - `RestaurantOrderItem { id; orderId; productId; name: string; quantity: number; unitPrice: number; options: ChosenOption[]; note?: string; hold: boolean; status: RestaurantItemStatus; sentAt?: Date; readyAt?: Date; deliveredAt?: Date; cancelReason?: string }`
  - `KitchenTicket { id; itemId; orderId; stationId: string | null; parts: string[]; status: 'in_kitchen' | 'ready'; sentAt: Date; readyAt?: Date }`
- Produces (funciones en `restaurante.ts`):
  - `fechaDeNegocio(d: Date): string` → `'AAAA-MM-DD'` en UTC−4.
  - `precioDelPlato(base: number, elegidas: Pick<ChosenOption,'priceDelta'>[]): number` → base +
    suma, redondeado a centavos.
  - `nombreDelPlato(producto: string, elegidas: Pick<ChosenOption,'name'>[]): string` →
    `«Plato del día (Moro, Habichuela, Chivo)»`; sin opciones, solo el nombre.
  - `validarEleccion(grupos: OptionGroup[], ids: string[], hoy: string): string | null` → `null`
    si vale; si no, el mensaje (textos abajo).
  - `estacionesDelPlato(estacionDelProducto: string | null, elegidas: ChosenOption[], nombre: string): { stationId: string | null; parts: string[] }[]`
  - `colorDelTiempo(minutos: number, s: Pick<RestaurantSettings,'warnMinutes'|'lateMinutes'>): 'normal' | 'warn' | 'late'`
  - `pedidoActivo(o: Pick<RestaurantOrder,'status'>, items: Pick<RestaurantOrderItem,'status'>[]): boolean`
  - `estadoDeLaMesa(o: { activo: boolean; items: Pick<RestaurantOrderItem,'status'>[] } | null): 'free' | 'busy' | 'ready'`
  - `ORDER_TYPE_LABEL: Record<RestaurantOrderType, string>` = Mesa / Mostrador / Para llevar / Delivery
  - `ITEM_STATUS_LABEL: Record<RestaurantItemStatus, string>` = Por enviar / En cocina / Listo / Entregado / Anulado

Reglas que fijan las pruebas:
- `validarEleccion`, en este orden: id que no es de ningún grupo → «Esa opción no es de este
  plato.»; opción con `isAvailable=false` o `soldOutOn === hoy` → ««{opción}» no hay hoy.»;
  menos de `minSelect` en un grupo → «Elige {Arroz}.» si `minSelect=1`, o «Elige al menos {n}
  en {grupo}.»; más de `maxSelect` → «En {grupo} van como máximo {n}.»
- `estacionesDelPlato`: las opciones con `stationId` distinto de la del producto van a su
  estación (una fila por estación, `parts` = nombres de esas opciones). La estación del producto
  recibe `[nombre del plato]` + las opciones sin estación propia, y existe solo si el producto
  tiene estación o queda alguna opción sin estación propia. Sin ninguna estación en juego →
  una fila con `stationId: null` (pantalla «Todas»).
- `pedidoActivo`: `open` → true; `cancelled` → false; `paid` → true mientras quede algún plato
  que no esté `delivered` ni `void`.
- `estadoDeLaMesa`: `null` o `activo=false` → `free`; algún plato `ready` → `ready`; si no →
  `busy`.

- [ ] **Step 1: Escribir las pruebas que fallan** en `scripts/tests/restaurante.test.mjs`:

```js
test('fecha del negocio en hora de RD', () => {
  assert.equal(fechaDeNegocio(new Date('2026-12-02T01:30:00Z')), '2026-12-01'); // 9:30 PM RD
  assert.equal(fechaDeNegocio(new Date('2026-12-02T04:00:00Z')), '2026-12-02'); // medianoche RD
});
test('precio y nombre del plato armado', () => {
  const el = [{ name: 'Moro', priceDelta: 0 }, { name: 'Habichuela', priceDelta: 0 }, { name: 'Chivo', priceDelta: 100 }];
  assert.equal(precioDelPlato(250, el), 350);
  assert.equal(nombreDelPlato('Plato del día', el), 'Plato del día (Moro, Habichuela, Chivo)');
  assert.equal(nombreDelPlato('Jugo', []), 'Jugo');
});
test('validar la elección', () => { /* grupos Arroz(1..1: Blanco, Moro), Carne(1..1: Pollo, Res, Chivo soldOutOn hoy), Extras(0..2: a,b,c) */
  assert.equal(validarEleccion(g, ['moro', 'pollo'], hoy), null);
  assert.equal(validarEleccion(g, ['pollo'], hoy), 'Elige Arroz.');
  assert.equal(validarEleccion(g, ['moro', 'pollo', 'res'], hoy), 'En Carne van como máximo 1.');
  assert.equal(validarEleccion(g, ['moro', 'chivo'], hoy), '«Chivo» no hay hoy.');
  assert.equal(validarEleccion(g, ['moro', 'pollo', 'otro'], hoy), 'Esa opción no es de este plato.');
  assert.equal(validarEleccion(g, ['moro', 'pollo', 'a', 'b', 'c'], hoy), 'En Extras van como máximo 2.');
});
test('el plato se reparte entre estaciones', () => {
  const el = [{ name: 'Moro', stationId: null }, { name: 'Chivo', stationId: 'parrilla' }];
  assert.deepEqual(estacionesDelPlato('cocina', el, 'Plato del día'), [
    { stationId: 'cocina', parts: ['Plato del día', 'Moro'] },
    { stationId: 'parrilla', parts: ['Chivo'] },
  ]);
  assert.deepEqual(estacionesDelPlato(null, [{ name: 'Chivo', stationId: 'parrilla' }], 'Plato'),
    [{ stationId: 'parrilla', parts: ['Chivo'] }]);
  assert.deepEqual(estacionesDelPlato(null, [], 'Jugo'), [{ stationId: null, parts: ['Jugo'] }]);
});
test('color del tiempo', () => {
  const s = { warnMinutes: 10, lateMinutes: 20 };
  assert.equal(colorDelTiempo(9, s), 'normal');
  assert.equal(colorDelTiempo(10, s), 'warn');
  assert.equal(colorDelTiempo(20, s), 'late');
});
test('pedido activo y estado de la mesa', () => {
  assert.equal(pedidoActivo({ status: 'paid' }, [{ status: 'delivered' }, { status: 'void' }]), false);
  assert.equal(pedidoActivo({ status: 'paid' }, [{ status: 'in_kitchen' }]), true);
  assert.equal(estadoDeLaMesa({ activo: true, items: [{ status: 'ready' }, { status: 'in_kitchen' }] }), 'ready');
  assert.equal(estadoDeLaMesa(null), 'free');
});
```

- [ ] **Step 2:** `npm test` → las pruebas nuevas fallan (no existe `src/lib/restaurante.ts`).
- [ ] **Step 3:** Escribir los tipos y las funciones de arriba.
- [ ] **Step 4:** `npm test` → todo verde; `npm run typecheck` → 0 errores.
- [ ] **Step 5:** Commit `Restaurante: reglas del plato, estaciones y tiempos`.

---

### Task 2: Migración de tablas, RLS y permisos

**Files:**
- Create: `supabase/migrations/20261201120000_restaurante_base.sql`
- Create: `supabase/tests/restaurante.sql` (casos B*; modelo y ayudantes como
  `supabase/tests/servicios.sql`: `pg_temp.igual`, `pg_temp.debe_fallar`, `pg_temp.como`, tabla
  de resultados, todo revertido). Datos propios, no la demo: empresa `…f1a0` con sucursales
  `…f1b1` y `…f1b2`; empresa `…f2a0`. Usuarios: `…f1f1` admin de `…f1a0`; `…f1f2` cajero de
  `…f1b1` con rol `restaurant` ver/crear/editar (sin `restaurant-void` ni `restaurant-config`);
  `…f1f3` cocinero de `…f1b1` con rol `restaurant-kitchen` ver/editar; `…f1f5` cocinero de
  `…f1b2`; `…f2f1` admin de `…f2a0`.

**Interfaces:**
- Produces (tablas; todas con `company_id uuid not null`, `created_at timestamptz default now()`):
  - `restaurant_settings(branch_id uuid pk → branches, charge_mode text check in ('upfront','at_end') default 'upfront', uses_tables bool default false, order_types text[] default '{counter,takeout}', waiter_commission bool default false, warn_minutes int default 10, late_minutes int default 20, updated_at)`
  - `restaurant_zones(id, branch_id, name, position int)`
  - `restaurant_places(id, branch_id, zone_id → restaurant_zones null, name, kind text check in ('table','room') default 'table', is_active bool default true, position int)`
  - `restaurant_stations(id, branch_id, name, is_active bool default true, position int)`
  - `restaurant_station_categories(station_id → restaurant_stations, category_id → product_categories, branch_id)`: índice único `(branch_id, category_id)` (una categoría va a una sola estación por sucursal).
  - `restaurant_staff(id, branch_id, name, phone, commission_rate numeric null check 0..100, profile_id → profiles null, is_active bool default true, position int)`
  - `restaurant_menu_items(branch_id, product_id → products, is_available bool default true, sold_out_on date null, position int)`: índice único `(branch_id, product_id)`.
  - `product_option_groups(id, product_id → products on delete cascade, name, min_select int default 0, max_select int default 1, position int)`, check `0 <= min_select <= max_select`, `max_select >= 1`.
  - `product_options(id, group_id → product_option_groups on delete cascade, name, price_delta numeric default 0 check >= 0, is_available bool default true, sold_out_on date null, station_id → restaurant_stations null, position int)`
  - `restaurant_orders(id, branch_id, number int, business_date date, place_id → restaurant_places null, order_type text check, customer_name, customer_phone, staff_id → restaurant_staff null, commission_rate numeric null, status text check in ('open','paid','cancelled') default 'open', notes, opened_by → profiles, paid_at, cancelled_at, cancel_reason)`: índice único `(branch_id, business_date, number)`; índice único parcial `(place_id) where status = 'open'`.
  - `restaurant_order_items(id, order_id → restaurant_orders on delete cascade, branch_id, product_id → products, name, quantity numeric check > 0, unit_price numeric check >= 0, options jsonb default '[]', note, hold bool default false, status text check in ('pending','in_kitchen','ready','delivered','void') default 'pending', sent_at, ready_at, delivered_at, cancelled_at, cancelled_by → profiles null, cancel_reason)`
  - `restaurant_kitchen_tickets(id, item_id → restaurant_order_items on delete cascade, order_id, branch_id, station_id → restaurant_stations null, parts text[], status text check in ('in_kitchen','ready') default 'in_kitchen', sent_at, ready_at)`
- Produces (funciones):
  - `restaurante_tiene_permiso(p_branch_id uuid, p_resource text, p_action text) returns boolean`:
    como `taller_tiene_permiso`; sin rol usa el permiso por defecto
    `{"restaurant":["view","create","edit"],"restaurant-kitchen":["view","edit"]}` (que debe
    coincidir con lo que da `src/hooks/use-permission.ts` a un usuario sin rol; revisarlo y
    ajustar este JSON a eso).
  - Recursos: `restaurant` (Pedidos), `restaurant-void` (`edit` = anular un plato ya enviado o
    cancelar un pedido con platos enviados), `restaurant-kitchen` (`view`/`edit`),
    `restaurant-config` (`view`/`edit`).
- RLS:
  - Configuración (settings, zones, places, stations, station_categories, staff, menu_items):
    `select` si `company_id = current_company_id()` y (admin o `branch_id in user_branch_ids()`),
    o super admin. Escribir: además `restaurante_tiene_permiso(branch_id,'restaurant-config','edit')`;
    `with check` comprueba que la sucursal es de la empresa.
  - `product_option_groups`/`product_options`: `select` por empresa; escribir con
    `restaurant-config` `edit` sobre la sucursal del producto (si el producto no tiene
    sucursal, solo el admin de la empresa).
  - Pedidos, platos y tickets: solo `select`, si la sucursal es del usuario y tiene
    `restaurant` `view` o `restaurant-kitchen` `view`. Nada de escribir por tabla.
- Realtime: `alter publication supabase_realtime add table restaurant_orders, restaurant_order_items, restaurant_kitchen_tickets, restaurant_menu_items, product_options;`

- [ ] **Step 1: Casos de la suite** (deben fallar sin la migración):
  - **B1** el admin crea configuración, zona, mesa, estación, personal y grupos de opciones en su
    sucursal.
  - **B2** un usuario con rol sin `restaurant-config` no puede insertar una mesa
    (`debe_fallar … '%row-level security%'`).
  - **B3** nadie con `authenticated` puede insertar en `restaurant_orders` directo.
  - **B4** un usuario de otra empresa no ve las mesas ni los pedidos de `…f1b1`
    (`count(*) = 0`); `anon` no tiene `select` sobre ninguna tabla nueva
    (`has_table_privilege('anon', …, 'select') = false`).
  - **B5** dos categorías a la misma estación sí; la misma categoría a dos estaciones de la
    misma sucursal no.
- [ ] **Step 2:** `begin; <suite> rollback;` en producción (`execute_sql`) → falla en B1.
- [ ] **Step 3:** Escribir la migración.
- [ ] **Step 4:** `begin; <migración> <suite> rollback;` → B1–B5 ok.
- [ ] **Step 5:** Commit `Restaurante: tablas, RLS y permisos`.

---

### Task 3: RPC de pedidos y cocina

**Files:**
- Create: `supabase/migrations/20261201130000_restaurante_pedidos.sql`
- Modify: `supabase/tests/restaurante.sql` (casos P*)

**Interfaces:**
- Consumes: tablas y `restaurante_tiene_permiso` de T2.
- Produces (todas `security definer`, `set search_path = public`, comprueban empresa, sucursal y
  permiso; `grant execute` solo a `authenticated`):
  - `restaurante_abrir_pedido(p_branch_id uuid, p_order_type text, p_place_id uuid, p_customer_name text, p_customer_phone text, p_staff_id uuid) returns restaurant_orders` — `restaurant` `create`. Número = siguiente del día (`pg_advisory_xact_lock` por sucursal); fecha = `(now() at time zone 'America/Santo_Domingo')::date`. Con mesa ocupada: «La mesa {nombre} ya tiene una cuenta abierta.»
  - `restaurante_agregar_plato(p_order_id uuid, p_product_id uuid, p_quantity numeric, p_option_ids uuid[], p_note text, p_hold boolean) returns restaurant_order_items` — `restaurant` `edit`. Nombre, precio y `options` (copia congelada con `groupName`, `optionId`, `name`, `priceDelta`, `stationId`) los arma el servidor con las mismas reglas que `validarEleccion`/`precioDelPlato`/`nombreDelPlato`, y los mismos mensajes. El producto debe estar en `restaurant_menu_items` de la sucursal, disponible y no agotado hoy (si no: ««{plato}» no hay hoy.»). Pedido que no está `open` → «Este pedido ya está cerrado.» (en `upfront`, lo que falte se pide en un pedido nuevo).
  - `restaurante_enviar_a_cocina(p_order_id uuid, p_incluir_retenidos boolean default false) returns int` — `restaurant` `edit`. Pasa a `in_kitchen` los `pending` (y los `hold` si se piden) y crea sus tickets con la regla de `estacionesDelPlato`. La estación del producto sale de `restaurant_station_categories` por su `category_id`; sin ella, la primera estación activa de la sucursal por `position`; sin estaciones, `null`. Devuelve cuántos platos envió. En modo `upfront` con el pedido sin cobrar → «Cobra el pedido para enviarlo a cocina.»
  - `restaurante_marcar_listo(p_ticket_id uuid) returns void` y `restaurante_deshacer_listo(p_ticket_id uuid) returns void` — `restaurant-kitchen` `edit`. El plato pasa a `ready` cuando todos sus tickets están listos, y vuelve a `in_kitchen` al deshacer. No se deshace un plato ya `delivered`.
  - `restaurante_entregar(p_item_ids uuid[]) returns void` — `restaurant` `edit`; solo platos `ready`.
  - `restaurante_anular_plato(p_item_id uuid, p_reason text) returns void` — `pending`: lo borra con `restaurant` `edit`. Enviado: exige `restaurant-void` `edit` y motivo no vacío; queda `void` con `cancelled_by`, `cancelled_at`, `cancel_reason`, y sus tickets se borran. Pedido `paid` → «El pedido ya está cobrado. Anula la venta en Movimientos y vuelve a abrirlo.»
  - `restaurante_mover_pedido(p_order_id uuid, p_place_id uuid) returns void` y `restaurante_cambiar_camarero(p_order_id uuid, p_staff_id uuid) returns void` — `restaurant` `edit`; el lugar y el camarero son de la misma sucursal.
  - `restaurante_cancelar_pedido(p_order_id uuid, p_reason text) returns void` — solo `open`; con platos enviados exige `restaurant-void` y motivo.
  - `restaurante_agotado(p_branch_id uuid, p_product_id uuid, p_option_id uuid, p_agotado boolean) returns void` — `restaurant` `edit` o `restaurant-kitchen` `edit`; pone o quita `sold_out_on = hoy` en el menú (si `p_option_id` es null) o en la opción.
  - `_restaurante_enviar(p_order_id uuid, p_incluir_retenidos boolean) returns int` — interna, sin
    `grant` a nadie: el trabajo de enviar sin comprobar permiso ni modo. La usan
    `restaurante_enviar_a_cocina` y `restaurante_vincular_venta` (T4).

- [ ] **Step 1: Casos de la suite:**
  - **P1** dos pedidos de hoy salen 1 y 2. Insertar directo (como dueño de la tabla, sin
    `pg_temp.como`) un pedido de la misma sucursal con `business_date = hoy − 1` y `number = 7`;
    el siguiente de hoy sigue la cuenta de hoy (3), no 8. Y `business_date` del pedido nuevo =
    `(now() at time zone 'America/Santo_Domingo')::date`.
  - **P2** agregar «Plato del día» con Moro + Habichuela + Chivo guarda `unit_price = 350` y
    `name = 'Plato del día (Moro, Habichuela, Chivo)'`.
  - **P3** agregar sin arroz → `'Elige Arroz.'`; con opción agotada hoy → `'%no hay hoy%'`; con
    opción de otro producto → `'Esa opción no es de este plato.'`.
  - **P4** enviar a cocina: el plato con Chivo (opción en Parrilla) y la categoría en Cocina crea
    2 tickets; `parts` de Parrilla = `{Chivo}`; un plato `hold` no se envía hasta pedir
    `p_incluir_retenidos`.
  - **P5** marcar listo un ticket deja el plato en `in_kitchen`; los dos → `ready`; deshacer uno →
    `in_kitchen`.
  - **P6** anular un plato enviado como cajero sin `restaurant-void` falla; con permiso y sin
    motivo falla; con motivo queda `void` y sin tickets.
  - **P7** una segunda cuenta abierta en la misma mesa falla con «ya tiene una cuenta abierta».
  - **P8** un usuario de cocina de otra sucursal no puede marcar listo un ticket de `…f1b1`.
- [ ] **Step 2:** suite sobre T2 sin esta migración → falla en P1.
- [ ] **Step 3:** Escribir la migración.
- [ ] **Step 4:** `begin; <T2> <T3> <suite> rollback;` → B* y P* ok.
- [ ] **Step 5:** Commit `Restaurante: pedidos, cocina y anulaciones por RPC`.

---

### Task 4: Cobro por el POS (venta normal)

**Files:**
- Create: `supabase/migrations/20261201140000_restaurante_cobro.sql`
- Modify: `supabase/tests/restaurante.sql` (casos C*)
- Modify: `src/lib/types.ts` (`CartItem.restaurantItemId?: string`; `Cart.restaurantOrderId?: string`; `Sale.restaurantOrderId?: string`)
- Modify: `src/context/cart-provider.tsx` (`openRestaurantCart`; las líneas con `restaurantItemId` quedan fijas en cantidad, como las de `serviceItemId`; vaciar el carrito borra `restaurantOrderId`; `createSale` pasa `restaurantOrderId`)
- Modify: `src/context/sales-provider.tsx` (`p_sale.restaurant_order_id`, `p_items[].restaurant_item_id`)
- Create: `src/components/restaurante/cobrar.ts`
- Modify: `src/lib/comisiones.ts` + `scripts/tests/comisiones.test.mjs`

**Interfaces:**
- Consumes: T2, T3.
- Produces (SQL):
  - `alter table sales add column restaurant_order_id uuid references restaurant_orders(id)` + índice.
  - `alter table sale_items add column restaurant_item_id uuid references restaurant_order_items(id)`.
  - `create_sale_with_items`: suma `restaurant_order_id` al insert de `sales`, `restaurant_item_id`
    al recordset y al insert de `sale_items`, y `perform public.restaurante_vincular_venta(v_sale.id);`
    después de `motos_vincular_venta`. Nada más cambia.
  - `restaurante_vincular_venta(p_sale_id uuid) returns void`: copia del patrón de
    `taller_vincular_venta`. Sin pedido y con líneas `restaurant_item_id` → «Una línea de
    Restaurante necesita su pedido.» Con pedido: `for update`; ya cobrado → «El pedido #{n} ya
    fue cobrado.»; cancelado → «El pedido #{n} está cancelado.»; otra sucursal → «El pedido #{n}
    es de otra sucursal: cóbralo desde esa sucursal.»; las líneas de la venta deben ser
    exactamente los platos no `void` (mismo `product_id` y `quantity`, uno por plato), si no →
    «Las líneas del pedido cambiaron. Vuelve a abrir el cobro desde Pedidos.». Luego: `status =
    'paid'`, `paid_at = now()`, `commission_rate` = el del camarero si `waiter_commission` está
    encendido (si no, null), y en modo `upfront` llama `_restaurante_enviar(pedido, false)`.
  - `restaurante_reabrir_pedido(p_order_id uuid) returns void` — `restaurant` `edit`; solo un
    pedido `paid` cuya venta (`sales.restaurant_order_id`) tenga `cancelled_at`; queda `open`,
    `paid_at` y `commission_rate` en null. La venta anulada sigue enlazada como historia. Si no →
    «Este pedido tiene una venta vigente.»
- Produces (front):
  - `openRestaurantCart(items: CartItem[], orderId: string, customer?: Customer): boolean` — como
    `openServiceCart` (reemplaza el carrito de ese pedido o usa uno vacío; `false` si no hay
    carritos libres).
  - `abrirCobroDelPedido(orderId: string): Promise<{ ok: true } | { ok: false; error: string }>`
    en `cobrar.ts`: lee los platos no `void` de la base en ese momento; cada línea:
    `product: { ...producto, name: plato.name }`, `quantity`, `customPrice: plato.unitPrice` si
    difiere del precio del producto, `restaurantItemId: plato.id`. Sin platos → «El pedido no
    tiene nada que cobrar.»
  - `excluirComisionDeCamarero<T extends { id: string }>(ventas: T[], ventasConCamarero: Set<string>): T[]`
    en `comisiones.ts`: el reporte de Comisiones por Vendedor deja fuera las ventas cuyo pedido
    tiene `commission_rate` no nulo (se paga al camarero, no dos veces).

- [ ] **Step 1: Pruebas que fallan:**
  - Suite **C1**: venta con las líneas del pedido → pedido `paid`, `commission_rate = 5` (camarero
    con 5 y `waiter_commission` encendido); en `upfront`, sus platos pasan a `in_kitchen`.
  - **C2**: una segunda venta del mismo pedido falla con `'%ya fue cobrado%'`.
  - **C3**: venta a la que le falta un plato (o con otra cantidad) falla con `'%cambiaron%'`.
  - **C4**: venta sin pedido con `restaurant_item_id` falla.
  - **C5**: anular la venta (`annul_sale`) y `restaurante_reabrir_pedido` → pedido `open`;
    reabrir un pedido con la venta viva falla.
  - **C6**: una venta normal sin pedido sale igual que antes (mismas columnas, mismo total).
  - `comisiones.test.mjs`: `excluirComisionDeCamarero([{id:'a'},{id:'b'}], new Set(['b']))` →
    `[{id:'a'}]`.
- [ ] **Step 2:** suite y `npm test` → fallan.
- [ ] **Step 3:** Volcar `pg_get_functiondef` de `create_sale_with_items`, comprobar la huella
  `b7c22b71a75de61ff035b6d707cd1af4` dentro de la migración (`do $$ … if md5(...) <> '…' then
  raise exception … $$`), y escribir la migración. Luego el front.
- [ ] **Step 4:** `begin; <T2> <T3> <T4> <suite> rollback;` → B*, P*, C* ok; `npm test` y
  `npm run typecheck` verdes.
- [ ] **Step 5:** Commit `Restaurante: cobrar el pedido por el POS`.

---

### Task 5: Módulo, permisos, menú lateral, datos y rubro

**Files:**
- Modify: `src/lib/modules.ts` (`'restaurant'` en `ModuleKey`; `{ key: 'restaurant', label: 'Restaurante', description: 'Pedidos con mesas opcionales, pantalla de cocina en vivo, plato armado y comisión del camarero. El cobro pasa por el POS.', defaultEnabled: false }`; `ROUTE_MODULE`: `/restaurante` y `/reports/camareros` → `restaurant`, antes de `/reports`)
- Modify: `src/lib/permissions.ts` (los 4 recursos de T2 con sus `actions`; `RESOURCE_MODULE` → `restaurant`) y el tipo `PermissionResource` en `types.ts`
- Modify: `src/app/(app)/authed-layout.tsx` (entradas: Pedidos `/restaurante` permiso `restaurant`; Cocina `/restaurante/cocina` permiso `restaurant-kitchen`; Menú de hoy `/restaurante/menu` permiso `restaurant`; reporte «Camareros» `/reports/camareros`)
- Modify: `src/lib/business-types.ts` (rubro `restaurante`: label «Restaurante / Comida», modules `['restaurant']`, productCategories `['Platos', 'Bebidas', 'Entradas', 'Postres']`)
- Modify: `src/lib/supabase/mappers.ts` (`rowToRestaurantOrder`, `rowToRestaurantOrderItem`, `rowToKitchenTicket`, `rowToOptionGroup`, `rowToRestaurantSettings`)
- Create: `src/hooks/use-restaurante.ts`
- Create: `src/lib/restaurante-api.ts` (envoltorios tipados de cada RPC de T3/T4; cada uno devuelve `{ ok: true, data } | { ok: false, error: string }` con el mensaje de la base)
- Test: `scripts/tests/restaurante.test.mjs` (módulo)

**Interfaces:**
- Consumes: tipos de T1, RPC de T3/T4.
- Produces:
  - `useRestauranteConfig(branchId: string): { settings: RestaurantSettings; zones; places; stations; staff; loading; reload }` (sin fila de settings, los valores por defecto de T2).
  - `usePedidos(branchId: string): { orders: RestaurantOrder[]; itemsByOrder: Map<string, RestaurantOrderItem[]>; loading; reload }` — trae `open` y `paid` de hoy y de ayer que sigan activos (`pedidoActivo`); en vivo con `useRealtimeReload('restaurant_orders')` y `('restaurant_order_items')`.
  - `useCocina(branchId: string, stationId: string | null): { tickets: (KitchenTicket & { order: RestaurantOrder; item: RestaurantOrderItem })[]; loading; reload }` — en vivo con `restaurant_kitchen_tickets`; `stationId null` = todas.
  - `useMenuDeHoy(branchId: string): { items: { product: Product; menu: { isAvailable; soldOutOn; position } ; groups: OptionGroup[] }[]; loading; reload }`.

- [ ] **Step 1: Prueba que falla:** `resolveEnabledModules([])` no incluye `restaurant`;
  `resolveEnabledModules([{ module_key: 'restaurant', enabled: true }])` sí;
  `moduleForRoute('/reports/camareros') === 'restaurant'`.
- [ ] **Step 2:** `npm test` → falla.
- [ ] **Step 3:** Escribir todo lo de la lista.
- [ ] **Step 4:** `npm test` y `npm run typecheck` verdes.
- [ ] **Step 5:** Commit `Restaurante: módulo, permisos, menú y datos`.

---

### Task 6: Configuración del restaurante

**Files:**
- Create: `src/app/(app)/restaurante/config/page.tsx`
- Create: `src/components/restaurante/config/{formas-tab,mesas-tab,estaciones-tab,personal-tab}.tsx`

Pestañas (permiso `restaurant-config`):
- **Forma de trabajo:** cuándo se cobra (Al pedir / Al final), usa mesas, tipos de pedido
  permitidos (casillas), comisión del camarero, minutos para amarillo y rojo. Botón «Crear roles
  Cocina y Camarero» (solo admin): inserta en `roles` de la empresa dos roles si no existen por
  nombre — Cocina = `{"restaurant-kitchen":["view","edit"]}`; Camarero =
  `{"restaurant":["view","create","edit"]}`.
- **Mesas:** zonas (nombre, orden) y mesas por zona (nombre, activa). Agregar varias de una vez
  («Mesa 1» a «Mesa N»).
- **Estaciones:** nombre, activa, orden, y qué categorías van a cada una (casillas; una categoría
  en una sola estación).
- **Personal:** camareros (nombre, teléfono, % de comisión, usuario enlazado opcional, activo).

- [ ] **Step 1:** Construir las pestañas con los hooks de T5 y escritura directa por tabla (RLS de T2).
- [ ] **Step 2:** `npm run typecheck` y `npm run build` verdes.
- [ ] **Step 3:** Commit `Restaurante: configuración`.

---

### Task 7: Menú de hoy y opciones del plato

**Files:**
- Create: `src/app/(app)/restaurante/menu/page.tsx`
- Create: `src/components/restaurante/opciones-dialog.tsx` (editor de grupos y opciones de un producto)
- Create: `src/components/restaurante/elegir-opciones.tsx` (selector que usa Pedidos en T8)

**Interfaces:**
- Produces: `<ElegirOpciones groups={OptionGroup[]} hoy={string} onConfirm={(ids: string[], note: string, quantity: number, hold: boolean) => void} />`
  — muestra el precio en vivo con `precioDelPlato`, desactiva lo agotado y bloquea «Agregar»
  mientras `validarEleccion` dé mensaje (lo muestra debajo).

Pantalla (permiso `restaurant`; editar opciones y agregar productos al menú exige
`restaurant-config`):
- Lista de platos del menú por categoría, con interruptor «Hay hoy» (`is_available`) y botón
  «Agotado» (`restaurante_agotado`; se ve tachado hasta mañana). «Agregar al menú» busca
  productos de la sucursal.
- Por plato, «Opciones…» abre el editor: grupos (nombre, mínimo, máximo) y opciones (nombre,
  suma al precio, estación opcional, hay/no hay, agotado hoy).

- [ ] **Step 1:** Construir la pantalla, el editor y `ElegirOpciones`.
- [ ] **Step 2:** `npm run typecheck` y `npm run build` verdes.
- [ ] **Step 3:** Commit `Restaurante: menú de hoy y plato armado`.

---

### Task 8: Pedidos (mostrador y camareros)

**Files:**
- Create: `src/app/(app)/restaurante/page.tsx` (lista y mapa)
- Create: `src/app/(app)/restaurante/pedido/page.tsx` + `pedido-client.tsx` (`?id=`)
- Create: `src/components/restaurante/{mapa-mesas,nuevo-pedido-dialog,plato-fila}.tsx`

Comportamiento (debe servir en un celular, para el camarero que tiene usuario):
- **Lista** de pedidos activos de la sucursal activa (número, mesa o nombre, tipo, camarero,
  tiempo desde que se abrió, cuántos platos listos). Con `usesTables`, arriba va el **mapa** por
  zona con `estadoDeLaMesa` (libre gris, ocupada azul, con platos listos verde) y los minutos
  ocupada; tocar una mesa libre abre un pedido en ella, y una ocupada abre su pedido.
- **Nuevo pedido:** tipo (de `orderTypes`), mesa si es Mesa, nombre/teléfono si es mostrador,
  llevar o delivery, camarero (lista de personal; si el usuario está enlazado a una ficha, viene
  elegido).
- **Pedido:** buscador y categorías del menú de hoy; un plato con grupos abre `ElegirOpciones`,
  uno sin grupos se agrega con cantidad 1. Cada plato muestra opciones, nota, estado
  (`ITEM_STATUS_LABEL`) y acciones: Entregar (si listo), Anular (pide motivo si ya se envió).
  Botones del pie según el modo:
  - `at_end`: «Enviar a cocina» (con «Enviar también lo retenido» si hay `hold`) y «Cobrar».
  - `upfront`: «Cobrar y enviar» (abre el cobro; al grabar la venta se envía solo).
  - Además: mover de mesa, cambiar camarero, cancelar pedido, y «Volver a cobrar» si la venta
    fue anulada (`restaurante_reabrir_pedido`).
- «Cobrar» llama `abrirCobroDelPedido` y navega a `/pos`.

- [ ] **Step 1:** Construir las pantallas.
- [ ] **Step 2:** `npm run typecheck` y `npm run build` verdes.
- [ ] **Step 3:** Commit `Restaurante: pedidos y mapa de mesas`.

---

### Task 9: Pantalla de cocina

**Files:**
- Create: `src/app/(app)/restaurante/cocina/page.tsx` + `cocina-client.tsx` (`?estacion=<id>`; sin parámetro, todas)
- Create: `src/components/restaurante/{ticket-cocina,listos-recientes}.tsx`
- Modify: `src/app/(app)/authed-layout.tsx` (sin menú lateral en `/restaurante/cocina`)

Comportamiento:
- Selector de estación arriba (se recuerda en `localStorage` por sucursal) y botón «Abrir en otra
  ventana» (`window.open(url, 'cocina-<branchId>', 'popup')`) para el segundo monitor.
- Tarjetas por pedido, en orden de envío: número grande, mesa o nombre, tipo, minutos desde
  `sentAt` con `colorDelTiempo` (se refresca cada 30 s), y sus partes (`parts`) con opciones y
  nota en letra grande. Tocar o hacer clic en un ticket = listo (`restaurante_marcar_listo`).
- Teclado: flechas mueven la selección, Enter marca listo, Retroceso deshace el último.
- Sonido corto (Web Audio, sin archivo) cuando llega un ticket nuevo que no estaba en la carga
  anterior; se activa con el primer toque (los navegadores no dejan sonar sin interacción).
- Columna «Listos recientes»: los marcados listos en los últimos 10 minutos, con «Deshacer».
- Pensada para tablet y TV: sin el menú lateral (layout a pantalla completa si la ruta es
  `/restaurante/cocina`), modo oscuro opcional.

- [ ] **Step 1:** Construir la pantalla.
- [ ] **Step 2:** `npm run typecheck` y `npm run build` verdes.
- [ ] **Step 3:** Commit `Restaurante: pantalla de cocina`.

---

### Task 10: Reporte de camareros

**Files:**
- Create: `src/app/(app)/reports/camareros/page.tsx`
- Modify: `src/lib/restaurante.ts` + `scripts/tests/restaurante.test.mjs`
- Modify: la página del reporte de Comisiones por Vendedor (usa `excluirComisionDeCamarero` de T4)

**Interfaces:**
- Produces: `porCamarero(pedidos: { staffId: string | null; commissionRate: number | null; sale: { total: number; itbisAmount: number; cancelled: boolean } }[]): { staffId: string | null; pedidos: number; vendido: number; comision: number }[]`
  — la base es `total − itbisAmount` (igual que `baseComisionable`); las ventas anuladas no
  cuentan; `staffId null` = «Sin camarero»; ordenado por vendido de mayor a menor.

- [ ] **Step 1: Prueba que falla:** dos pedidos de Juan (1,180 con 180 de ITBIS al 5 %; 500 sin
  ITBIS al 5 %) y uno anulado de 1,000 → `{ pedidos: 2, vendido: 1500, comision: 75 }`.
- [ ] **Step 2:** `npm test` → falla.
- [ ] **Step 3:** Escribir `porCamarero` y la página (período y sucursal como los reportes de
  `useVentasPeriodo`; carga con `fetchAllRows`).
- [ ] **Step 4:** `npm test`, `npm run typecheck`, `npm run build` verdes.
- [ ] **Step 5:** Commit `Restaurante: reporte de camareros`.

---

### Task 11: Aplicar, probar en la demo y abrir el PR

- [ ] **Step 1:** `npm test`, `npm run typecheck`, `npm run build` verdes en el worktree de la app.
- [ ] **Step 2:** `begin; <T2> <T3> <T4> <suite> rollback;` verde otra vez; huella de
  `create_sale_with_items` todavía `b7c22b71…`.
- [ ] **Step 3:** Push de la rama y PR en borrador a `main` con lo hecho y lo pendiente.
- [ ] **Step 4:** Con el OK de Louis: aplicar las tres migraciones en orden; comprobar
  `create_sale_with_items` nueva, `get_advisors` sin hallazgos nuevos, logs de la API sin 300.
- [ ] **Step 5:** En la demo (Louis inicia sesión él): encender `restaurant`, configurar
  Cocina + Parrilla, 4 mesas, un camarero con 5 %, «Plato del día» con sus grupos. Probar con dos
  ventanas (Pedidos y Cocina): pedido de mostrador `upfront` (cobrar y enviar), cambiar a
  `at_end` y pedido en mesa (enviar, listo en las dos estaciones, entregar, cobrar), anular un
  plato enviado, y el reporte de camareros. Captura de pantalla de cada paso.
- [ ] **Step 6:** Borrar los datos de prueba y dejar el módulo como estaba; PR listo para revisión.
  Lo fusiona Louis.
