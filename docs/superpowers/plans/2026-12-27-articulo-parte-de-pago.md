# Artículo como parte de pago — Plan de construcción

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Un módulo por empresa para recibir artículos usados como parte del pago de una venta, con lista de Recibidos y conexión con Motopréstamos.

**Architecture:** `sales.trade_in_total` guarda lo pagado con artículos y `amount_paid` lo incluye, así las deudas no cambian; el dinero real se obtiene restándolo. Los artículos viven en `trade_ins` y entran al inventario (o a `vehicles`) solo con «Poner en venta». Toda regla se valida en Postgres; la lógica compartida del front está en `src/lib/parte-de-pago.ts`.

**Tech Stack:** Next.js + TypeScript, Supabase (Postgres, RLS, Storage), `node --test`, pruebas SQL en `supabase/tests`.

**Spec:** `docs/superpowers/specs/2026-12-27-articulo-parte-de-pago-design.md`

## Global Constraints

- Módulo y permiso: `trade-in`; apagado por defecto (`is_module_enabled(company, 'trade-in', false)`).
- Textos en español. Nombre visible: «Artículo como parte de pago»; pantalla: «Recibidos».
- `amount_paid` = dinero + artículo. Dinero = `least(amount_paid, total) - trade_in_total`.
- Con `trade_in_total = 0`, todo da el mismo resultado que hoy.
- Funciones existentes: partir de `pg_get_functiondef` de producción (proyecto `qwpjclqinruhtxgkrxwr`) y conservar sus casts a enum. Nunca `supabase db push`.
- Toda tabla y función nueva: `revoke all ... from public, anon` y `grant` explícito a `authenticated` y `service_role`; RLS en toda tabla.
- Pruebas SQL: `begin; <migraciones> <prueba> rollback;` contra la empresa demo, como `supabase/tests/devoluciones.sql` (reutilizar sus helpers `debe_fallar`, `igual`, `como`). Las ventas de la demo encolan e-CF: por eso nunca se confirman.
- Aplicar migraciones a producción y fusionar el PR son pasos aparte, con el visto bueno de Louis.

## Review Focus

1. Venta en efectivo con módulo Caja y artículo que cubre el total: se cobra sin caja abierta (T2).
2. Artículo «En venta» transferido a otra sucursal y luego se anula: se devuelve el valor, no una existencia negativa (T4).
3. Se cambia el carrito y el total baja por debajo del valor del artículo: el cobro se bloquea con un mensaje claro (T1, T5).
4. El IMEI ya existe en el inventario o en Archivados: se avisa y se puede poner otro código sin perder lo escrito (T3, T6).
5. Falla la subida de una foto después de cobrar: la venta queda hecha, se avisa y se agrega desde Recibidos (T5).

## Archivos

| Archivo | Responsabilidad |
|---|---|
| `src/lib/parte-de-pago.ts` | Tipos y cálculos puros |
| `supabase/migrations/20261229100000_trade_in_base.sql` | Tablas, RLS, bucket, permiso |
| `supabase/migrations/20261229110000_trade_in_venta.sql` | Venta, inicial, caja |
| `supabase/migrations/20261229120000_trade_in_recibidos.sql` | Editar, poner en venta, descartar |
| `supabase/migrations/20261229130000_trade_in_anular.sql` | Anular y devolver |
| `supabase/tests/trade_in.sql` | Pruebas SQL |
| `src/hooks/use-recibidos.ts` | Lectura y acciones de Recibidos y tipos |
| `src/components/recibidos/` | `recibir-articulo-dialog`, `poner-en-venta-dialog`, `descartar-dialog`, `fotos-recibido`, `tipos-tab` |
| `src/app/(app)/recibidos/page.tsx` | Lista y configuración de tipos |

---

### Task 1: Cálculos, módulo y permiso

**Files:** Create `src/lib/parte-de-pago.ts`, `scripts/tests/parte-de-pago.test.mjs`. Modify `src/lib/modules.ts`, `src/lib/permissions.ts`, `src/lib/types.ts`, `src/lib/supabase/mappers.ts`.

**Interfaces — Produces:**
```ts
export type TradeInStatus = 'received' | 'for_sale' | 'discarded' | 'returned';
export type TradeInType = { id: string; name: string; identifierLabel: string; extraFields: VehicleExtraField[]; isVehicle: boolean; position: number; isActive: boolean };
export type TradeInDraft = { typeId?: string; name: string; identifier?: string; condition?: string; data: Record<string, string | number>; value: number; notes?: string; photos: File[] };
export type TradeInLine = { name: string; identifier?: string; value: number };
export function totalRecibido(items: { value: number }[]): number;
export function aCobrar(total: number, items: { value: number }[]): number;
export function dineroDeLaVenta(s: { total: number; amountPaid: number; tradeInTotal?: number }): number;
export function errorDeRecibidos(items: TradeInDraft[], total: number, clienteId?: string): string | null;
```
`Sale` gana `tradeInTotal?: number` y `tradeIns?: TradeInLine[]`. `PaymentMethod` **no** cambia; se crea `CreditPaymentMethod = PaymentMethod | 'trade_in'` para los abonos leídos.

- [ ] **Step 1: Prueba que falla**
```js
test('suma en centavos', () => assert.equal(totalRecibido([{ value: 0.1 }, { value: 0.2 }]), 0.3));
test('a cobrar', () => assert.equal(aCobrar(25000, [{ value: 8000 }]), 17000));
test('contado: la devuelta no es dinero de la venta', () =>
  assert.equal(dineroDeLaVenta({ total: 25000, amountPaid: 28000, tradeInTotal: 8000 }), 17000));
test('crédito: solo el dinero del inicial', () =>
  assert.equal(dineroDeLaVenta({ total: 25000, amountPaid: 10000, tradeInTotal: 8000 }), 2000));
test('sin artículo', () => assert.equal(dineroDeLaVenta({ total: 100, amountPaid: 100 }), 100));
const a = { name: 'iPhone 11', value: 8000, data: {}, photos: [] };
test('validación', () => {
  assert.equal(errorDeRecibidos([], 100), null);
  assert.equal(errorDeRecibidos([a], 25000, 'c1'), null);
  assert.equal(errorDeRecibidos([a], 8000, 'c1'), null);
  assert.match(errorDeRecibidos([a], 25000), /cliente/);
  assert.match(errorDeRecibidos([a], 7999.99, 'c1'), /no puede pasar del total/);
  assert.match(errorDeRecibidos([{ ...a, value: 0 }], 25000, 'c1'), /mayor que cero/);
  assert.match(errorDeRecibidos([{ ...a, name: ' ' }], 25000, 'c1'), /descripción/);
});
```
El id `'0'` (cliente genérico) cuenta como «sin cliente»; añadir ese caso.
- [ ] **Step 2:** `node --test scripts/tests/parte-de-pago.test.mjs` → FAIL, módulo inexistente.
- [ ] **Step 3:** Implementar la librería (sumar en centavos enteros).
- [ ] **Step 4:** Agregar el módulo al catálogo (`defaultEnabled: false`; descripción: «Recibir artículos usados de los clientes como parte del pago, con lista de Recibidos para revisarlos antes de venderlos.»), la ruta `/recibidos`, y el recurso `trade-in` con acciones `view, create, edit`, ligado al módulo; cajero por defecto `['view','create']`. Mapear `trade_in_total`.
- [ ] **Step 5:** `npm test` y `npm run typecheck` → sin fallos. Commit `feat(parte-de-pago): cálculos, módulo y permiso`.

### Task 2: Base de datos — tablas, venta y caja

**Files:** Create las migraciones `...100000` y `...110000` y `supabase/tests/trade_in.sql`.

**Interfaces — Produces:**
- `trade_in_types(id, company_id, name, identifier_label default 'Serie', extra_fields jsonb default '[]', is_vehicle bool, position int, is_active bool, created_at)`.
- `trade_ins(id, company_id, branch_id, sale_id, customer_id, type_id null, type_name, name, identifier, condition, data jsonb, value numeric(12,2) check > 0, status check de los 4 estados, product_id null, vehicle_id null, notes, discard_reason, position int, created_by, created_by_name, created_at, reviewed_by_name, reviewed_at)`.
- `trade_in_photos(id, company_id, trade_in_id, path, created_by, created_at)`; bucket privado `recibidos`, 5 MB, jpeg/png/webp, ruta `<empresa>/<trade_in>/<uuid>.<ext>`, políticas como las de `taller`.
- `sales.trade_in_total numeric not null default 0 check (trade_in_total >= 0)`.
- `trade_in_tiene_permiso(p_branch_id uuid, p_action text) returns boolean`: patrón de `motos_tiene_permiso`; sin rol: `view, create`.
- `create_sale_with_items` acepta `p_sale->'trade_ins'`: `[{type_id, name, identifier, condition, data, value, notes}]`.

Reglas: `trade_ins` se lee con permiso `view` de su sucursal y **no** tiene políticas de escritura (solo funciones). Tipos: leen todos los de la empresa, escribe quien tenga `edit` en alguna sucursal. Fotos: insertar con `create` o `edit`, borrar con `edit`.

- [ ] **Step 1: Casos SQL que fallan** (total 25,000; artículo 8,000; módulos `trade-in` y `caja` encendidos dentro de la transacción)
  - B1 efectivo, `amount_paid` 25,000 → `trade_in_total` 8000, una fila `received` con cliente y sucursal de la venta, y ningún producto nuevo.
  - B2 cierre de caja con apertura 0 tras B1 → `expected` 17000.
  - B3 artículo de 25,000 sin caja abierta → se vende. B3b artículo de 8,000 en efectivo sin caja → falla `%caja abierta%`.
  - B4 crédito con `amount_paid` 10,000 → dos `credit_payments` `down_payment`: 2000 con su método y 8000 `trade_in`; deuda del cliente 15000.
  - B5 crédito solo con artículo, sin caja abierta → se vende, con una sola fila `trade_in`.
  - B6 financiada con inicial 8,000 en artículo → cuotas sobre 17000 más interés.
  - B7 fallan: módulo apagado; sin permiso `create`; sin cliente; valor 0; valor con 3 decimales; suma > total; `amount_paid` < artículo; tipo de otra empresa; crédito cubierto por completo (`%de contado%`).
  - B8 `insert`/`update` directo de `sales.trade_in_total` → falla. Otra empresa no ve la fila.
  - B9 venta sin `trade_ins` → `trade_in_total` 0 y un solo abono inicial, como hoy.
- [ ] **Step 2:** Correr en transacción revertida → fallan por tablas inexistentes.
- [ ] **Step 3:** Migración base.
- [ ] **Step 4:** Migración de venta, desde las definiciones vivas:
  - `create_sale_with_items`: calcula `trade_in_total` del JSON e inserta la venta; luego llama a `trade_in_registrar(p_sale_id uuid, p_items jsonb)` (security definer; valida empresa, módulo, permiso y que la venta no tenga ya artículos).
  - Trigger en `sales` que rechaza `trade_in_total <> 0` al insertar sin la marca `sellalles.vendiendo`, y todo cambio posterior.
  - `after_sale_credit_effects`: divide el inicial en dinero y artículo, sin filas en cero. `credit_payments_method_check` admite `trade_in`.
  - `fn_require_open_caja_for_cash_sale`: exige caja solo si hay efectivo real mayor que cero.
  - `close_caja_session`: suma `total - trade_in_total`.
- [ ] **Step 5:** Correr `trade_in.sql` y además `devoluciones.sql`, `candados.sql`, `ventas_rapidas.sql`, `motos_venta.sql` y `hotel.sql` → todas pasan. Commit `feat(parte-de-pago): la venta recibe artículos y la caja cuenta solo dinero`.

### Task 3: Base de datos — Recibidos

**Files:** Create migración `...120000`. Modify `supabase/tests/trade_in.sql`.

**Interfaces — Produces** (security definer; exigen `edit` en la sucursal, módulo encendido y estado `received`, con la fila bloqueada):
- `trade_in_editar(p_id uuid, p_datos jsonb) returns void` — `name, identifier, condition, data, notes, type_id`; nunca `value`.
- `trade_in_poner_en_venta(p_id uuid, p_datos jsonb) returns jsonb` → `{product_id, vehicle_id}`. Normal: `{name, code, price, itbis, category_id}`. Vehículo: `{product_id, chassis, price, brand, model, year, color, engine_number, plate, registration_number, registration_received}`.
- `trade_in_descartar(p_id uuid, p_motivo text) returns void`.
- `trade_in_disponible(p_id uuid) returns boolean` — `for_sale` y con la unidad aún en su sucursal: producto activo con existencia ≥ 1, o vehículo `disponible`.

- [ ] **Step 1: Casos SQL**
  - R1 poner en venta → producto en la misma sucursal con `stock` 1, `cost` 8000, su precio y código; estado `for_sale`; `trade_in_disponible` true. R1b tras venderlo → false.
  - R2 código repetido → falla con hint `codigo_duplicado`; archivado → `codigo_duplicado_archivado`; la fila sigue `received`.
  - R3 dos veces → la segunda falla `%ya no está por revisar%`.
  - R4 descartar sin motivo → falla; con motivo → `discarded`.
  - R5 vehículo con Motopréstamos encendido → fila en `vehicles`: `usado`, `disponible`, costo 8000; existencia del artículo-vehículo +1; «Matrícula recibida: sí/no» en notas. Sin chasis → falla. Con el módulo apagado → producto normal.
  - R6 usuario solo con `view, create` → las tres acciones fallan.
  - R7 editar con `value` en el JSON → el valor no cambia.
- [ ] **Step 2:** Correr → fallan. **Step 3:** Implementar; `is_vehicle` del tipo decide el camino. **Step 4:** Correr → pasan. Commit `feat(parte-de-pago): revisar, poner en venta y descartar`.

### Task 4: Base de datos — anular y devolver

**Files:** Create migración `...130000`. Modify `supabase/tests/trade_in.sql`.

**Interfaces — Produces:** `credit_notes.trade_in_returned numeric not null default 0`; `annul_sale` conserva su firma y su respuesta gana `trade_in_returned` y `money_returned`; `trade_in_vista_anulacion(p_sale_id uuid) returns table(id uuid, name text, value numeric, vuelve_articulo boolean)`.

Dinero a devolver = dinero cobrado + valor de los artículos que ya no están disponibles. Si el inicial tuvo dinero, todo sale por ese método; si solo hubo artículo, vale `cash | card | transfer`.

- [ ] **Step 1: Casos SQL**
  - A1 contado, `received` → salida de caja 17000; artículo `returned`; nota por 25000 con `trade_in_returned` 8000.
  - A2 `for_sale` disponible → igual, y el producto queda archivado con existencia 0. Vehículo → `baja`.
  - A3 ya vendido → salida de caja 25000, `trade_in_returned` 0. Igual si fue descartado o transferido, y ninguna existencia queda negativa.
  - A4 crédito con inicial 2000 en transferencia y 8000 en artículo → no exige método `trade_in`; ambos abonos anulados; deuda 0; sin movimiento de caja.
  - A5 cubierta entera por el artículo → se anula sin caja abierta.
  - A6 `none` → sin salida; el artículo conserva su estado.
  - A7 `devolver_articulos` en una venta con artículo → falla `%anula la venta completa%`.
  - A8 anular la venta en que se revendió el usado → vuelve la existencia, como hoy.
- [ ] **Step 2:** Correr → fallan. **Step 3:** Implementar desde las definiciones vivas de `annul_sale` y `devolver_articulos`. **Step 4:** Correr `trade_in.sql`, `devoluciones.sql`, `motos_venta.sql`, `motos_recuperacion.sql` y `recetas.sql` → pasan. Commit `feat(parte-de-pago): anular devuelve el artículo o su valor`.

### Task 5: Cobro en el POS

**Files:** Create `src/hooks/use-recibidos.ts`, `src/components/recibidos/recibir-articulo-dialog.tsx`, `fotos-recibido.tsx`. Modify `checkout-dialog.tsx`, `financing-dialog.tsx`, `cart-provider.tsx`, `sales-provider.tsx`, `mappers.ts`.

**Interfaces**
- Consumes: Task 1 y `create_sale_with_items` de Task 2.
- Produces: `createSale({ ..., tradeIns?: TradeInDraft[] })`; en el cobro `amountPaid` es **solo dinero** y `createSale` le suma `totalRecibido(tradeIns)` (único lugar donde se suma). `subirFotoDeRecibido(companyId: string, tradeInId: string, file: File): Promise<void>`. `useTiposDeRecibido(): { tipos: TradeInType[]; loading: boolean }`.

- [ ] **Step 1:** Diálogo de recibir: tipo, descripción, etiqueta del identificador según el tipo, estado, datos extra, valor (`parseMonto`), notas y fotos (máx. 12, con cámara).
- [ ] **Step 2:** En el cobro, visible con módulo y permiso `create`: lista de artículos con «Quitar», «A cobrar», y botón «Recibir artículo» (sin cliente, desactivado con «Elige el cliente para recibir un artículo»). Usar `aCobrar` en lugar de `total` en monto, devuelta, crédito, financiamiento y `montoAlCambiarTotal`. Con «A cobrar» en 0: ocultar métodos y enviar `cash` con 0. Los artículos se vacían al cerrar el cobro y al cambiar de cliente.
- [ ] **Step 3:** `errorDeRecibidos` bloquea Confirmar y muestra su mensaje. Crédito o financiar sin saldo: «El artículo cubre el total: cobra de contado».
- [ ] **Step 4:** `financing-dialog` recibe `recibido: number`: lo muestra como parte del inicial, y el monto escrito es solo dinero.
- [ ] **Step 5:** Tras guardar, leer `trade_ins` por `sale_id` en orden de `position` y subir las fotos. Si una falla: aviso «La venta quedó. Agrega la foto desde Recibidos.»
- [ ] **Step 6:** `npm test`, `npm run typecheck`, `npm run build` → sin errores. Commit `feat(parte-de-pago): recibir artículos en el cobro`.

### Task 6: Pantalla Recibidos y tipos

**Files:** Create `src/app/(app)/recibidos/page.tsx`, `poner-en-venta-dialog.tsx`, `descartar-dialog.tsx`, `tipos-tab.tsx`. Modify `authed-layout.tsx` (menú), `use-recibidos.ts`.

**Interfaces — Produces:** `useRecibidos(filtro: { estado: TradeInStatus | 'todos'; texto: string })` → `{ items, loading, editar, ponerEnVenta, descartar, reload }`, con lectura paginada de 50 (PostgREST corta en 1,000 filas).

- [ ] **Step 1:** Lista con pestañas Por revisar / En venta / Descartados / Devueltos / Todos, búsqueda por descripción, identificador o cliente, valor total de lo que está Por revisar, y «Vendido» cuando ya no está disponible. Menú «Recibidos» con módulo y permiso `view`.
- [ ] **Step 2:** Detalle con fotos, datos, cliente, enlace a la venta, Editar, Poner en venta y Descartar (los tres con `edit`). Al chocar el código, el diálogo sigue abierto con lo escrito y muestra el mensaje de la base en el campo Código.
- [ ] **Step 3:** Pestaña «Tipos de artículo»: crear, editar, ordenar y desactivar. Botones de ejemplo: Teléfono (IMEI; Capacidad, Color), Electrodoméstico (Serie; Marca, Modelo), Vehículo (Chasis; Marca, Modelo, Año, Color, Motor, Placa, Matrícula; es vehículo).
- [ ] **Step 4:** `npm run typecheck` y `npm run build`; revisar también a 375 px de ancho. Commit `feat(parte-de-pago): pantalla de Recibidos y tipos`.

### Task 7: Recibo, anulación, 607 y reportes

**Files:** Modify `dgii-607.ts`, `devolucion.ts`, `receipt-content.tsx`, `annul-sale-dialog.tsx`, `sale-payments-card.tsx`, `sale-receipt-client.tsx`, `customer-statement-client.tsx`, `financing-detail-client.tsx`, `financing-statement-content.tsx`, `payment-receipt-dialog.tsx`, `reports/{cobros,sales-summary,user-sales,date-range}/page.tsx`, `dashboard/page.tsx`. Test `dgii-607.test.mjs`, `devolucion.test.mjs`.

- [ ] **Step 1: Pruebas que fallan** (casillas 17–23 = índices 16–22)
```js
test('permuta de contado', () => {
  const [f] = campos([venta({ tradeInTotal: 100 })]); // total 413
  assert.deepEqual(f.slice(16, 23), ['313.00', '0.00', '0.00', '0.00', '0.00', '100.00', '0.00']);
});
test('permuta como inicial', () => {
  const [f] = campos([venta({ tradeInTotal: 100, amountPaid: 150, paymentMethod: 'credit', paymentStatus: 'credit', downPaymentMethod: 'card' })]);
  assert.deepEqual(f.slice(16, 23), ['0.00', '0.00', '50.00', '263.00', '0.00', '100.00', '0.00']);
});
test('nota que devolvió el artículo', () => {
  const [f] = campos([], [nota({ tradeInReturned: 100 })]);
  assert.deepEqual(f.slice(16, 23), ['313.00', '0.00', '0.00', '0.00', '0.00', '100.00', '0.00']);
});
```
En `devolucion.test.mjs`: `puedeDevolver` es `false` con `tradeInTotal > 0`.
- [ ] **Step 2:** `npm test` → fallan esas. **Step 3:** Implementar en `dgii-607.ts` y `devolucion.ts` → pasan.
- [ ] **Step 4:** Recibo: una línea por artículo («Artículo recibido: iPhone 11 · IMEI …  −8,000.00») y «Pagado en dinero». Sin artículo, el recibo no cambia.
- [ ] **Step 5:** Anular: usar `trade_in_vista_anulacion` para decir qué se devuelve («Se devuelve el iPhone 11 y RD$17,000.00» / «El iPhone 11 ya no está disponible: se devuelve su valor, RD$8,000.00»).
- [ ] **Step 6:** Etiqueta «Artículo recibido» para el método `trade_in` en todos los mapas de método. Los desgloses por método usan dinero, más una fila «Artículo recibido». El KPI de contado resta `tradeInTotal`; el de cobros del día excluye `trade_in`.
- [ ] **Step 7:** `npm test`, `npm run typecheck`, `npm run build`. Commit `feat(parte-de-pago): recibo, anulación, 607 y reportes`.

### Task 8: Motopréstamos y verificación completa

**Files:** Modify `poner-en-venta-dialog.tsx`, `use-recibidos.ts`, `src/app/(app)/motos/ficha/ficha-client.tsx`, `SUPABASE.md`.

- [ ] **Step 1:** Con tipo vehículo y Motopréstamos encendido, el diálogo pide artículo-vehículo, chasis, datos de la moto y «¿Entregó la matrícula?», precargados de lo recibido. Al terminar copia las fotos al bucket `motos` con sus filas en `vehicle_photos` y abre la ficha; si una copia falla, avisa y las originales siguen en Recibidos.
- [ ] **Step 2:** La ficha de la moto muestra «Recibida como parte de pago» con enlace a la venta.
- [ ] **Step 3:** Documentar tablas, funciones y la regla de `amount_paid` en `SUPABASE.md`.
- [ ] **Step 4:** Con el visto bueno de Louis, aplicar las cuatro migraciones por MCP en orden, revisar advisors y comprobar que ventas y cierres con `trade_in_total = 0` dan lo mismo.
- [ ] **Step 5:** Navegador en la empresa demo (las ventas emiten e-CF en TesteCF): efectivo con diferencia, artículo por el total, crédito, financiada, poner en venta y vender, anular antes y después de vender, moto recibida y financiada, y el POS con el módulo apagado. Después, dejar el módulo apagado en la demo.
- [ ] **Step 6:** Commit, push y PR en borrador. El orden de salida es migraciones primero y app después: la app nueva necesita las columnas, y la app actual funciona igual con ellas.
