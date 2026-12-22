# Hotel · Entrega 1 (Recepción) — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** un módulo Hotel encendible donde recepción ve sus habitaciones en vivo, da entrada por
noche o por horas, lleva la cuenta con su tiempo extra y sus productos, cobra por el POS, da
salida y manda a limpiar, sin que una cuenta pueda bajar sin permiso, motivo y rastro.

**Architecture:**
- **Base de datos:** tablas `hotel_*` propias. Estadías, cargos y bitácora se leen por RLS y se
  escriben solo por RPC `hotel_*` (`security definer`). Tres migraciones: base, estadías y cobro.
- **El reloj lo lleva la base:** `_hotel_correr` suma el tiempo extra que ya pasó, si la sucursal lo
  cobra (dos interruptores, por horas y por noche, apagados de fábrica). Toda RPC que
  toca o lee una cuenta la llama primero, así que no hay tareas programadas ni montos inventados
  por el navegador.
- **Cobro:** como Servicios y Restaurante. `hotel_preparar_cobro` fija las líneas, se abren en un
  carrito del POS, y `hotel_vincular_venta` comprueba que la venta traiga exactamente esas líneas
  a esos precios, en la misma transacción de la venta.
- **Reglas puras** (salida prevista, tiempo extra, estado de la habitación) en `src/lib/hotel.ts`,
  con pruebas; la base aplica las mismas y se prueba con los mismos casos.

**Tech Stack:** Next.js 14 (export estático), Supabase (Postgres, RLS, plpgsql, Realtime),
`node --test`.

**Spec:** `docs/superpowers/specs/2026-12-15-hotel-design.md` (aprobado por Louis el 2026-12-15, con los
interruptores de tiempo extra que pidió ese mismo día).
Esta es la entrega 1 de 4. Fuera: reservas, calendario, depósito, precios por fecha, bloqueos por
fechas y registro de huéspedes (2); Restaurante y todo lo del 10 % de ley (3); enlace del cliente,
fotos de los tipos y reporte de ocupación (4).

## Global Constraints

- **Dónde va el código:** worktree de la app dentro del worktree de esta sesión
  (`…/modulo-hotel-a89eed/SellAlleS-WEB`). Rama `claude/hotel-entrega-1`, creada desde
  `claude/hotel-diseno` (ya trae el diseño y este plan). Antes de empezar: copiar `.env.local` y
  enlazar `node_modules`. No tocar el checkout principal ni otros worktrees.
- **Migraciones:** las aplica la sesión principal con `apply_migration` (MCP `732a3f20…`,
  project_id `qwpjclqinruhtxgkrxwr`), con el OK de Louis y justo antes de fusionar. Nunca
  `mcp__supabase__*` ni `supabase db push`. Antes, verde en `begin … rollback` con la suite.
  `set local lock_timeout = '5s'` al principio de cada una.
- **Suites SQL:** corren contra la base real dentro de `begin … rollback`, con el CLI de Supabase. El
  permiso que Louis dio para eso fue solo para el Restaurante: pedírselo de nuevo antes de la T2.
- **Objetos nuevos:** `revoke all … from public, anon, authenticated` y después grants explícitos a
  `authenticated` y `service_role`. Funciones con `set search_path = public`. Las que empiezan por
  `_hotel_` y las de trigger no dan `execute` a nadie. `anon` no recibe nada en esta entrega.
- **`create_sale_with_items`:** se parte de `pg_get_functiondef`; la migración comprueba la huella
  md5 `59f836fc7cf839ff25ac518c5029e86d` antes de reemplazarla. Si no coincide, se detiene.
- **Una sola FK entre el mismo par de tablas.** Las columnas de «quién» que repetirían
  `profiles` van sin FK. Las claves únicas con dos columnas FK son índices, no restricciones.
- **Módulo apagado = nada cambia:** venta, POS, recibo, 607 y e-CF idénticos.
- **Hora:** `America/Santo_Domingo` (UTC−4 fijo). Dinero a 2 decimales.
- **Rutas estáticas:** el detalle va por query (`/hotel/estadia?id=`). Dentro de diálogos,
  `<select>` nativo con las clases de `Input`, no el de Radix. Si un diálogo congela la página al
  guardar, la salida es la de `.agents/AGENTS.md`.
- **Palabras que ve la gente:** Habitación, Tipo de habitación, Tarifa, Estadía, Huésped, Dar
  entrada, Dar salida, Tiempo extra, Limpiar, Lista, Fuera de servicio, Por cobrar, Pagado de más.
- **Datos del huésped:** solo con permiso `hotel` `view`. Nunca en Clientes, en la URL ni en la
  consola.
- **Demo:** está puesta para el restaurante Baco. No se enciende Hotel ni se crea nada en ella sin
  que Louis diga dónde.
- **Commits** terminan con `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. El PR va a
  `main` y lo fusiona Louis.

**Llamadas de este plan (no están en el diseño):**
- **Quien paga tiene los minutos de gracia para irse.** Al abrir el cobro y al pagar, el reloj del
  tiempo extra se aguanta esos minutos. Sin esto, quien paga a las 6:59 y sale a las 7:01 debería
  otra hora, y la cuenta podría cambiar con el carrito abierto.
- **La hora de entrada (3:00 p. m.) pasa a la entrega 2**, que es donde sirve: aquí se entra ya.
- **Un producto sin existencias no se agrega a la cuenta** (el diseño decía «se avisa»): la venta
  final lo rechazaría y trancaría la salida.
- **El interruptor se congela en la estadía** al dar entrada y al cambiar de tarifa, como el precio:
  encenderlo no le cobra de golpe a quien ya estaba pasado.
- **Cobrar aguanta el reloj 5 minutos como mínimo**, aunque la gracia sea 0: nadie paga en menos.
- La hora de entrada es siempre la de la base. No se puede dar entrada con fecha pasada.

## Review Focus

1. **Dos personas dan entrada a la 101 a la vez:** entra una; la otra ve «La habitación 101 está
   ocupada.» → T3, E2.
2. **Carrito viejo:** recepción agrega un agua mientras la caja tiene el cobro abierto. La venta se
   rechaza y no queda a medias. → T4, C3.
3. **Llegar a las 2:00 a. m. o cruzar de mes:** sale ese mismo día a la 1:00 p. m. y paga una noche;
   la factura dice «30 de dic. al 1 de ene.». → T1; T3, E1; T4, C1.
4. **Pagar 4 horas y quedarse a dormir:** se cobra solo la diferencia, y si después se anula la
   primera venta, se cobra la noche completa. → T4, C5.
5. **Quitar una noche, cobrarla en efectivo y callar:** sin permiso la base lo rechaza; con permiso
   queda en el reporte. → T3, E6; T9.

## Estructura

| Archivo | Responsabilidad |
|---|---|
| `supabase/migrations/20261216100000_hotel_base.sql` | Permisos, ajustes, tipos, habitaciones, tarifas, roles |
| `supabase/migrations/20261216110000_hotel_estadias.sql` | Estadías, cargos, bitácora, reloj y RPC |
| `supabase/migrations/20261216120000_hotel_cobro.sql` | Enlace con la venta, cobro y devoluciones |
| `supabase/tests/hotel.sql` | Suite de las tres (T*, E*, C*) |
| `src/lib/hotel.ts` | Reglas puras |
| `src/lib/hotel-api.ts` · `src/hooks/use-hotel.ts` | RPC tipadas · datos en vivo |
| `src/components/hotel/` | Mapa, entrada, cuenta, diálogos, `cobrar.ts`, `config/` |
| `src/app/(app)/hotel/` | `page.tsx`, `estadia/`, `config/` |
| `src/app/(app)/reports/hotel-anulaciones/page.tsx` | Reporte de anulaciones |

---

### Task 1: Reglas puras

**Files:**
- Create: `src/lib/hotel.ts` (solo `import type`)
- Modify: `src/lib/types.ts`
- Test: `scripts/tests/hotel.test.mjs`

**Interfaces — Produces:**
- Tipos: `HotelRateKind = 'night' | 'hours'`; `HotelRoomStatus = 'ready' | 'occupied' | 'dirty'`;
  `HotelStayStatus = 'in_house' | 'checked_out' | 'void'`;
  `HotelSettings { branchId; rentsNightly: boolean; rentsHourly: boolean; checkoutTime: string; nightCutoff: string; chargeNightly: 'checkin' | 'checkout'; chargeHourly: 'checkin' | 'checkout'; overtimeHourly: boolean; overtimeNightly: boolean; graceMinutes: number; warnMinutes: number; guestRequiredNightly: boolean; guestRequiredHourly: boolean; housekeeping: boolean }`;
  `HotelRoomType { id; name; description?; capacity: number | null; position; isActive }`;
  `HotelRoom { id; typeId; name; floor?: string; position; isActive; status: HotelRoomStatus; outOfServiceReason?: string; cleanedAt?: Date }`;
  `HotelRate { id; roomTypeId; productId; name; kind; price: number; hours: number | null; extraHourPrice: number | null; checkoutTime: string | null; itbis: boolean; isActive; position }` (`itbis` es el de su artículo);
  `HotelGuest { name?; docType?: 'cedula' | 'passport' | 'other'; doc?; nationality?; phone?; plate?; companions: { name: string; doc?: string }[] }`;
  `HotelStay { id; number: number; roomId; rateId; rateName: string; kind; unitPrice: number; extraHourPrice: number | null; chargesOvertime: boolean; status; checkedInAt: Date; expectedOutAt: Date; checkedOutAt?: Date; guest: HotelGuest; customerId: string | null; notes? }`.
- Funciones:
  - `salidaPrevista(o: { kind: HotelRateKind; entrada: Date; cantidad: number; horaSalida: string; corte: string }): Date` — `cantidad` = noches u horas.
  - `tiempoExtra(o: { kind; salida: Date; ahora: Date; gracia: number; precioExtra: number | null; precioNoche: number }): { noches: number; horas: number; monto: number; minutosPasados: number }`
  - `estadoDeHabitacion(o: { room: HotelRoom; stay: HotelStay | null; ahora: Date; ajustes: Pick<HotelSettings, 'graceMinutes' | 'warnMinutes' | 'nightCutoff'> }): { clave: 'libre' | 'ocupada' | 'por-vencer' | 'pasada' | 'limpiar' | 'fuera'; titulo: string; detalle: string }`
  - `conteos(rooms: HotelRoom[]): { libres: number; ocupadas: number; porLimpiar: number }` (solo activas; una fuera de servicio no cuenta como libre).

Reglas que el código solo no dice:
- **Salida por noche:** la fecha base es la de entrada en RD, o el día anterior si la hora local es
  menor que `corte`. Salida = base + noches, a `horaSalida`. Si da una hora que no es posterior a la
  entrada, se suma un día.
- **Extra:** hasta `gracia` minutos pasados (inclusive), 0. Después, horas = techo de las horas
  completas contadas desde la salida. Sin `precioExtra`, siempre 0 noches y 0 horas, pero con
  `minutosPasados` (siempre contados desde `salida`, sin correrla). Por noche: si `horas × precioExtra >= precioNoche` o `horas >= 24`, esas horas
  valen una noche, la salida corre un día y se vuelve a contar.
- **Interruptor apagado** (`stay.chargesOvertime` false): `estadoDeHabitacion` llama a `tiempoExtra` con
  `precioExtra: null`. Sale «Se pasó …» sin monto, aunque la tarifa tenga precio extra. De 24 horas en
  adelante se dice en días.

- [ ] **Step 1: Pruebas que fallan** (`rd(s)` = `new Date(s + ':00-04:00')`):

```js
test('salida prevista', () => {
  const n = (entrada, cantidad, horaSalida = '13:00') =>
    salidaPrevista({ kind: 'night', entrada: rd(entrada), cantidad, horaSalida, corte: '06:00' });
  assert.deepEqual(n('2026-12-15T20:00', 2), rd('2026-12-17T13:00'));
  assert.deepEqual(n('2026-12-16T02:00', 1), rd('2026-12-16T13:00')); // madrugada = noche del 15
  assert.deepEqual(n('2026-12-16T07:00', 1), rd('2026-12-17T13:00'));
  assert.deepEqual(n('2026-12-15T22:00', 1, '08:00'), rd('2026-12-16T08:00')); // Amanecida
  assert.deepEqual(n('2026-12-30T20:00', 3), rd('2027-01-02T13:00'));
  assert.deepEqual(salidaPrevista({ kind: 'hours', entrada: rd('2026-12-15T14:00'), cantidad: 4, horaSalida: '13:00', corte: '06:00' }), rd('2026-12-15T18:00'));
});
test('tiempo extra por horas', () => {
  const x = (ahora, precioExtra = 200) => tiempoExtra({ kind: 'hours', salida: rd('2026-12-15T18:00'), ahora: rd(ahora), gracia: 15, precioExtra, precioNoche: 800 });
  assert.equal(x('2026-12-15T18:10').monto, 0);
  assert.equal(x('2026-12-15T18:15').monto, 0);
  assert.equal(x('2026-12-15T18:20').monto, 200);
  assert.equal(x('2026-12-15T19:05').monto, 400);
  assert.deepEqual(x('2026-12-15T19:05', null), { noches: 0, horas: 0, monto: 0, minutosPasados: 65 });
});
test('tiempo extra por noche', () => {
  const x = (ahora) => tiempoExtra({ kind: 'night', salida: rd('2026-12-16T13:00'), ahora: rd(ahora), gracia: 15, precioExtra: 300, precioNoche: 1800 });
  assert.deepEqual([x('2026-12-16T14:30').noches, x('2026-12-16T14:30').horas, x('2026-12-16T14:30').monto], [0, 2, 600]);
  assert.deepEqual([x('2026-12-16T18:30').noches, x('2026-12-16T18:30').horas], [1, 0]);
  assert.equal(x('2026-12-19T13:05').noches, 3); // tres días de más = tres noches
});
test('estado de la habitación', () => {
  // 4 horas, entra 14:00, sale 18:00, hora extra 200, aviso 15, gracia 15, chargesOvertime true
  assert.equal(de('2026-12-15T17:25').detalle, 'quedan 0:35');
  assert.equal(de('2026-12-15T17:50').clave, 'por-vencer');
  assert.deepEqual([de('2026-12-15T18:10').clave, de('2026-12-15T18:10').detalle], ['pasada', 'Se pasó 0:10']);
  assert.equal(de('2026-12-15T18:22').detalle, 'Se pasó 0:22 · +200');
  assert.equal(apagado('2026-12-15T18:22').detalle, 'Se pasó 0:22'); // la misma, chargesOvertime false
  // noche: entra el 15 a las 20:00 por 3 noches
  assert.equal(noche('2026-12-17T01:00').detalle, 'noche 2 de 3');
  assert.equal(noche('2026-12-18T10:00').detalle, 'noche 3 de 3');
  assert.equal(nocheApagada('2026-12-21T14:00').detalle, 'Se pasó 3 días');
  // sin estadía visible (rol Limpieza): ocupada, sin nombre
  assert.deepEqual([sinEstadia.clave, sinEstadia.titulo], ['ocupada', 'Ocupada']);
});
```

- [ ] **Step 2:** `npm test` → fallan (no existe `src/lib/hotel.ts`).
- [ ] **Step 3:** Escribir tipos y funciones.
- [ ] **Step 4:** `npm test` verde y `npm run typecheck` sin errores.
- [ ] **Step 5:** Commit `Hotel: reglas de salida, tiempo extra y estado de la habitación`.

---

### Task 2: Migración base (permisos, ajustes, tipos, habitaciones, tarifas)

**Files:**
- Create: `supabase/migrations/20261216100000_hotel_base.sql`
- Create: `supabase/tests/hotel.sql` (casos T*; mismos ayudantes que `restaurante.sql`)

Datos de la suite: empresa `…e1a0` con sucursales `…e1b1` y `…e1b2`, empresa `…e2a0`. Usuarios:
`…e1f1` admin; `…e1f2` recepción de `…e1b1` (`hotel` ver/crear/editar, `pos` ver/crear); `…e1f3`
encargada (lo mismo más `hotel-void` editar); `…e1f4` limpieza (`hotel-housekeeping` ver/editar);
`…e1f5` recepción de `…e1b2`; `…e2f1` admin de la otra empresa.

**Interfaces — Produces:**
- Tablas (con `company_id` y `created_at` como las de Restaurante):
  - `hotel_settings(branch_id pk, rents_nightly bool true, rents_hourly bool true, checkout_time time '13:00', night_cutoff time '06:00', charge_nightly text 'checkout', charge_hourly text 'checkin' (ambos in ('checkin','checkout')), overtime_hourly bool false, overtime_nightly bool false, grace_minutes int 15 check 0..120, warn_minutes int 15 check 0..120, guest_required_nightly bool true, guest_required_hourly bool false, housekeeping bool true, updated_at)`, con `check (rents_nightly or rents_hourly)`.
  - `hotel_room_types(id, branch_id, name, description, capacity int null check > 0, position, is_active)`
  - `hotel_rooms(id, branch_id, type_id, name, floor, position, is_active, status in ('ready','occupied','dirty') default 'ready', cleaned_at, cleaned_by, out_of_service_reason)`; índice único `(branch_id, lower(name))`; `check (status <> 'occupied' or (is_active and out_of_service_reason is null))`.
  - `hotel_rates(id, branch_id, room_type_id, product_id → products, name, kind in ('night','hours'), price numeric(12,2) check >= 0, hours int null, extra_hour_price numeric(12,2) null check > 0, checkout_time time null, is_active, position)`; `check ((kind = 'hours') = (hours is not null and hours > 0))`; índice único `(product_id)`.
- Funciones de permiso, copiadas del patrón de Restaurante: `hotel_tiene_permiso(p_branch_id uuid, p_resource text, p_action text) returns boolean`, `hotel_puede_configurar(p_branch_id uuid, p_company_id uuid)`, `hotel_ve_estadias(p_branch_id uuid, p_company_id uuid)` (recurso `hotel` ver), `_hotel_alcance(p_branch_id uuid, p_company_id uuid)`.
- `hotel_guardar_tarifa(p jsonb) returns hotel_rates` — `hotel-config` editar. Claves `id, room_type_id, name, kind, price, hours, extra_hour_price, checkout_time, itbis (true), is_active, position`. Crea o actualiza su artículo como `taller_guardar_servicio`: nombre «{tipo} · {tarifa}», `tracks_stock = false`, `es_servicio = true`, `unit = 'und'`, `cost = 0`, categoría «Hospedaje» de la sucursal si existe.
- `hotel_marcar_habitacion(p_room_id uuid, p_limpia boolean) returns void` — `hotel-housekeeping` editar o `hotel` editar. Ocupada → «La habitación {n} está ocupada.» Al marcar lista guarda `cleaned_at` y `cleaned_by`.
- `_hotel_roles_de_sistema(p_company_id uuid)` y su trigger en `company_modules` (`hotel`): roles de sistema «Recepción» (`recepcion`: `hotel` ver/crear/editar, `hotel-housekeeping` ver/editar, `pos` ver/crear, `caja` ver/crear, `dashboard` ver) y «Limpieza» (`limpieza`: `hotel-housekeeping` ver/editar); el rol `admin` recibe las cuatro claves que le falten. Mismo código que `_restaurante_roles_de_sistema`.

RLS y grants:
- Leer ajustes, tipos, habitaciones y tarifas: empresa y sucursal del usuario, como `restaurant_places`. La tabla `hotel_rates` la lee también quien solo usa el POS (la esconde del buscador).
- Escribir ajustes, tipos y habitaciones: `hotel_puede_configurar`. En `hotel_rooms`, `authenticated` solo tiene `insert` y `update` sobre `company_id, branch_id, type_id, name, floor, position, is_active, out_of_service_reason`; el estado lo mueven las RPC. `hotel_rates` no da escritura.
- Realtime: `hotel_rooms`.

- [ ] **Step 1: Casos** (fallan sin la migración):
  - **T1** el admin crea ajustes, tipo, habitación y dos tarifas; «Sencilla · Noche» existe en `products` con `tracks_stock = false`, `es_servicio = true`, `itbis = true`. Los dos interruptores de tiempo extra nacen en `false`.
  - **T2** recepción no puede insertar una habitación ni guardar una tarifa; tampoco hacer `update hotel_rooms set status` (permiso de columna).
  - **T3** limpieza ve las habitaciones de `…e1b1`, no las de `…e1b2`, y marca una sucia como lista (`cleaned_by` = ella).
  - **T4** la otra empresa ve 0 filas; `anon` no tiene `select` en ninguna `hotel_*` ni `execute` en ninguna `hotel_*`.
  - **T5** al encender `hotel` nacen los dos roles y el admin recibe sus claves sin perder las que tenía.
  - **T6** «101» y «101» en la misma sucursal falla; en otra sucursal sí se puede.
- [ ] **Step 2:** `begin; <suite> rollback;` → falla en T1.
- [ ] **Step 3:** Escribir la migración.
- [ ] **Step 4:** `begin; <migración> <suite> rollback;` → T1–T6 ok.
- [ ] **Step 5:** Commit `Hotel: ajustes, habitaciones, tarifas y permisos`.

---

### Task 3: Migración de estadías (reloj, cuenta y RPC)

**Files:**
- Create: `supabase/migrations/20261216110000_hotel_estadias.sql`
- Modify: `supabase/tests/hotel.sql` (casos E*)

**Interfaces — Consumes:** T2.

**Interfaces — Produces (tablas, solo `select` para `authenticated` con `hotel_ve_estadias`):**
- `hotel_stays(id, branch_id, number int, room_id, rate_id, rate_name, kind, unit_price, extra_hour_price, charges_overtime bool, checkout_time time, status in ('in_house','checked_out','void'), checked_in_at, expected_out_at, checked_out_at, guest_name, guest_doc_type, guest_doc, guest_nationality, guest_phone, guest_plate, companions jsonb '[]', customer_id → customers null, notes, charging jsonb null, hold_at timestamptz null, hold_until timestamptz null, unpaid_amount numeric null, closed_reason text null, opened_by → profiles)`. Índices únicos: `(branch_id, number)` y **`(room_id) where status = 'in_house'`** (el candado contra dos huéspedes).
- `hotel_charges(id, branch_id, stay_id, kind in ('lodging','extra','product'), rate_id null, product_id → products, name, quantity numeric(12,2) check > 0, unit_price numeric(12,2) check >= 0, from_at, to_at, for_out_at timestamptz null, status in ('active','waived','void') default 'active', returned_value numeric(12,2) default 0, created_by)`
- `hotel_log(id, branch_id, stay_id, action text, is_reduction boolean, amount_before, amount_after, reason, details jsonb, user_id → profiles)`. Acciones: `void_stay, remove_nights, change_rate, change_room, change_price, remove_charge, waive_extra, closed_unpaid, late_no_charge, add_nights, add_hours`.
- `sales.hotel_stay_id → hotel_stays` y `sale_items.hotel_charge_id → hotel_charges`, con índices (las llena la T4).
- Trigger en `hotel_rates`: una tarifa con estadías no cambia de `kind` → «Esta tarifa ya se usó. Crea otra y apaga esta.»
- Realtime: `hotel_stays`, `hotel_charges`.

**Interfaces — Produces (internas):**
- `_hotel_salida_prevista(p_kind text, p_entrada timestamptz, p_cantidad int, p_salida time, p_corte time) returns timestamptz` y `_hotel_extra(p_kind text, p_out timestamptz, p_at timestamptz, p_gracia int, p_extra numeric, p_noche numeric) returns table(nights int, hours int)`: las reglas de T1, `immutable`.
- `_hotel_correr(p_stay_id uuid) returns timestamptz`: bloquea la estadía y suma lo corrido. Solo en casa.
  1. `v_at := now()`, o `hold_at` si `now() <= hold_until`.
  - Con `charges_overtime` en false se salta los pasos 2 y 3: no suma nada, tenga o no precio extra la tarifa. Las horas y noches que agregue recepción funcionan igual.
  2. Las noches que dé `_hotel_extra` se agregan con `_hotel_sumar_noches` y los cargos `extra` activos de esa salida pasan a `void` (lo que tengan cobrado se vuelve crédito, ver T4).
  3. Las horas: si pasan de lo ya contado (suma de `quantity` de los `extra` `active` **y** `waived` con `for_out_at` = la salida vigente), se suma la diferencia al último `extra` activo sin cobrar de esa salida, o a uno nuevo. Contar los `waived` evita que lo perdonado renazca.
  4. Si algo cambió, `charging := null`. Devuelve `v_at`.
  - Toda RPC que cambie la salida o el precio la llama **otra vez al final**, antes de comparar el total: quien pasa de «4 horas» a «8 horas» a las 9 horas debe una extra.
- `_hotel_sumar_noches(p_stay_id uuid, p_noches int)`: si el último cargo `lodging` activo tiene la misma tarifa y precio y nada cobrado, le suma cantidad; si no, crea otro. Corre `expected_out_at` un día por noche. Los `extra` activos de la salida vieja pasan a `void`: la noche nueva ya cubre esas horas.
- `_hotel_cobrado(p_charge_id uuid) returns numeric`: lo cobrado neto de un cargo en ventas vivas (`cancelled_at is null`) = `Σ round((quantity − returned_quantity) × coalesce(custom_price, price), 2)`. «Sin cobrar» en esta tarea es que ninguna venta viva tenga una línea del cargo.
- `_hotel_valor(p_stay_id uuid) returns numeric`: suma de `round(quantity * unit_price, 2) - returned_value` de los cargos activos.
- `_hotel_registrar(p_stay_id uuid, p_action text, p_antes numeric, p_reason text, p_details jsonb)`: compara con `_hotel_valor`. Si bajó, exige `hotel-void` editar → «Bajar la cuenta pide el permiso de anular y perdonar.», y motivo → «Escribe el motivo.» Guarda la bitácora y pone `charging := null`.

**Interfaces — Produces (RPC; todas comprueban alcance y permiso, y llaman `_hotel_correr` primero).** Permiso `hotel` editar salvo que se diga otra cosa:
- `hotel_dar_entrada(p_branch_id uuid, p_room_id uuid, p_rate_id uuid, p_noches int, p_guest jsonb, p_customer_id uuid, p_notes text) returns hotel_stays` — `hotel` crear. Comprueba módulo encendido, forma de alquiler encendida, tarifa activa del tipo de la habitación, noches 1 a 365, y los datos del huésped si el ajuste los exige («Escribe el nombre y el documento del huésped.»). Habitación: «La habitación {n} está ocupada.», «… está por limpiar.», «… está fuera de servicio.»; el choque del índice único da el mismo primer mensaje. Crea el cargo `lodging` (por horas: cantidad 1, nombre de la tarifa) y pone la habitación `occupied`. Guarda en `charges_overtime` el interruptor de la sucursal para esa forma (`overtime_hourly` u `overtime_nightly`).
- `hotel_guardar_huesped(p_stay_id uuid, p_guest jsonb, p_customer_id uuid, p_notes text) returns void`
- `hotel_agregar_noches(p_stay_id uuid, p_noches int) returns void` (solo por noche) y `hotel_agregar_horas(p_stay_id uuid, p_horas int) returns void` (solo por horas; sin precio de hora extra: «Esta tarifa no tiene hora extra. Cambia la tarifa.»; crea un `extra` con `for_out_at` null). Salida nueva = la vigente + las horas extra ya contadas + `p_horas`, para no cobrar dos veces el rato que ya corrió.
- `hotel_quitar_noches(p_stay_id uuid, p_noches int, p_reason text) returns void` — desde la última; deja al menos una y devuelve la salida un día por noche. Primero se consume `returned_value`: quitar una noche que ya se devolvió no baja la cuenta otra vez.
- `hotel_cambiar_tarifa(p_stay_id uuid, p_rate_id uuid, p_noches int, p_reason text) returns void` — los `lodging` y `extra` activos pasan a `void`; nace uno desde la hora de entrada con la tarifa nueva, y `charges_overtime` se vuelve a leer de la sucursal para la forma nueva.
- `hotel_cambiar_habitacion(p_stay_id uuid, p_room_id uuid, p_rate_id uuid, p_noches int, p_reason text) returns void` — la nueva tiene que estar lista; la vieja queda por limpiar; sin `p_rate_id` se conserva el precio y el interruptor; con ella, como `hotel_cambiar_tarifa`.
- `hotel_cambiar_precio(p_stay_id uuid, p_price numeric, p_reason text) returns void` — precio de los `lodging` activos y de las noches que vengan.
- `hotel_agregar_producto(p_stay_id uuid, p_product_id uuid, p_quantity numeric) returns void` — producto activo de la sucursal, que se venda suelto y no sea vehículo ni tarifa de hotel. Con existencias, resta lo que ya tienen pedido las cuentas en casa: «Solo quedan {n} de «{producto}».» Un ingrediente de receta se agrega igual, porque el POS también lo deja vender.
- `hotel_quitar_cargo(p_charge_id uuid, p_reason text) returns void` — solo `product` sin nada cobrado.
- `hotel_perdonar_extra(p_stay_id uuid, p_reason text) returns void` — los `extra` activos sin cobrar pasan a `waived`.
- `hotel_anular_estadia(p_stay_id uuid, p_reason text) returns void` — `hotel-void` y motivo siempre. Con algo cobrado: «Esta estadía tiene ventas. Anúlalas o devuélvelas primero.» Libera la habitación si estaba en casa.

- [ ] **Step 1: Casos** (el tiempo se simula moviendo `checked_in_at` y `expected_out_at` como dueño de la tabla; `…e1b1` tiene los dos interruptores encendidos, salvo donde se diga):
  - **E1** los mismos casos de T1 contra `_hotel_salida_prevista` y `_hotel_extra`.
  - **E2** entrada por noche y por horas; otra entrada a la misma habitación falla con `'%está ocupada%'`, y también insertando directo una segunda estadía en casa (índice). Entrada a una por limpiar falla.
  - **E3** por horas (800, extra 200) pasada 20 minutos: valor 1,000. Correr dos veces no suma dos veces.
  - **E4** por noche (1,800, recargo 300) pasada 1 h 30: valor +600; pasada 5 h 30: una noche más, salida corrida un día y ningún `extra` activo.
  - **E5** perdonar el extra y volver a correr en la misma hora no lo renace; una hora después solo suma la nueva.
  - **E6** recepción no puede quitar noches, bajar el precio, pasar a una tarifa más barata, quitar un cargo ni perdonar; la encargada sin motivo tampoco; con motivo sí, y queda en `hotel_log` con antes y después. De «4 horas» a «Noche» (sube) recepción sí puede.
  - **E7** cambiar de habitación: la vieja `dirty`, la nueva `occupied`, mismo valor.
  - **E8** producto con 3 en existencia: agregar 2 en una estadía y 2 en otra → la segunda falla con `'%Solo quedan 1%'`.
  - **E9** por horas, salida 6:00, son las 6:20 (una extra contada), se agregan 2 horas: salida 9:00 y valor 800 + 200 + 400. Por noche con 2 horas de recargo, agregar una noche deja el valor en 3,600, no en 4,200.
  - **E10** con los dos interruptores apagados, por horas pasada 3 horas y por noche pasada 3 días: el valor no cambia y no nace ningún `extra` ni noche. Agregar 1 hora a la primera suma 200, y agregar 3 noches a la segunda suma 5,400. Encender los interruptores después no le suma nada a ninguna de las dos; a una estadía nueva sí.
  - **E11** limpieza no ve `hotel_stays` ni `hotel_log`; recepción de `…e1b2` no toca una estadía de `…e1b1`; nadie con `authenticated` escribe directo en las tres tablas.
- [ ] **Step 2:** suite sobre T2 sin esta migración → falla en E1.
- [ ] **Step 3:** Escribir la migración.
- [ ] **Step 4:** `begin; <T2> <T3> <suite> rollback;` → T* y E* ok.
- [ ] **Step 5:** Commit `Hotel: estadías, tiempo extra y cuenta`.

---

### Task 4: Cobro por el POS y salida

**Files:**
- Create: `supabase/migrations/20261216120000_hotel_cobro.sql`
- Modify: `supabase/tests/hotel.sql` (casos C*)
- Modify: `src/lib/types.ts`, `src/context/cart-provider.tsx`, `src/context/sales-provider.tsx`, `src/lib/supabase/mappers.ts`, `src/components/pos/cart-display.tsx`
- Create: `src/components/hotel/cobrar.ts`, `src/lib/hotel-api.ts` (el envoltorio `llamar` y `prepararCobro`; T5 le agrega el resto)
- Test: `scripts/tests/hotel.test.mjs`

**Interfaces — Produces (SQL):**
- `create_sale_with_items` guarda `hotel_stay_id` (de `p_sale`) y `hotel_charge_id` (de cada línea) y, al final, `perform public.hotel_vincular_venta(v_sale.id);`. Nada más cambia.
- `_hotel_lineas(p_stay_id uuid) returns table(charge_id uuid, kind text, product_id uuid, name text, quantity numeric, unit_price numeric)`: lo que falta por cobrar, en orden de creación. Cuentan las ventas vivas (`cancelled_at is null`).
  - **Productos**, por cantidad: `quantity` − lo vendido (sin restar devoluciones, para que lo devuelto no reaparezca).
  - **Habitación y extra**, por monto. Cobrado neto de un cargo = `_hotel_cobrado`. Valor = el de `_hotel_valor`, o 0 si el cargo no está activo. El **crédito** de la estadía es todo lo cobrado por encima del valor de cada cargo, y se descuenta de los que falten, del más viejo al más nuevo.
  - Forma de la línea: nada cobrado ni descontado → `quantity × unit_price`. Si lo que falta es múltiplo exacto del precio → esa cantidad. Si no → cantidad 1 por lo que falta, y el nombre termina en «, resto».
  - Nombres: «Habitación 102 · Noche (15 al 17 de dic.)», «… (30 de dic. al 2 de ene.)», «Habitación 104 · 4 horas (15 de dic., 2:00 p. m.)», «Habitación 104 · hora extra», «Habitación 102 · salida tarde».
- `_hotel_de_mas(p_stay_id uuid) returns numeric`: el crédito que sobra después de descontar.
- `hotel_cuenta(p_stay_id uuid) returns jsonb` — `hotel` ver. Corre el reloj y devuelve `{ charges: [{ id, kind, name, quantity, unitPrice, value, billed, status }], pending: [{ chargeId, kind, productId, name, quantity, unitPrice, itbis }], pendingTotal, overpaid, overdueMinutes }` (montos en el precio de la tarifa, antes de impuestos).
- `hotel_saldos(p_branch_id uuid) returns table(stay_id uuid, room_name text, number int, guest_name text, status text, pending numeric, overpaid numeric)` — las estadías en casa, más las que ya salieron con algo por cobrar (venta anulada) y sin `unpaid_amount`. Solo lee: no corre el reloj (la tarjeta calcula el tiempo con `tiempoExtra`).
- `hotel_preparar_cobro(p_stay_id uuid, p_charge_ids uuid[]) returns jsonb` — `hotel` editar. Corre el reloj, guarda en `charging` las líneas pedidas (null = todas) y las devuelve con la forma de `pending`. Pone `hold_at` = lo que devolvió `_hotel_correr` y `hold_until = now() + greatest(gracia, 5 minutos)`, salvo que ya hubiera un aguante vivo, que se conserva (abrir el cobro muchas veces no para el reloj). Sin líneas: «No hay nada por cobrar en esta habitación.»
- `hotel_vincular_venta(p_sale_id uuid) returns void` — `security definer`, con `execute` para `authenticated` como `restaurante_vincular_venta` (la venta corre con los permisos de quien cobra):
  - Sin `hotel_stay_id`: una línea con `hotel_charge_id` → «Una línea de Hotel necesita su estadía.»
  - Siempre: una línea con el artículo de una tarifa y sin `hotel_charge_id` → «La habitación se cobra desde su estadía, en Hotel.»
  - Con estadía: bloquearla; anulada, cerrada sin pagar, de otra empresa o sucursal → error. Después corre el reloj: con el aguante vivo no cambia nada; con un carrito olvidado suma lo que pasó y la venta se rechaza. Las líneas con `hotel_charge_id` deben ser exactamente las de `charging` (cargo, producto, cantidad, y en habitación y extra también el precio cobrado); si no → «La cuenta de la habitación cambió. Vuelve a abrir el cobro desde Hotel.» Se admiten además líneas normales del POS. Al final `charging := null`, `hold_at` = lo que devolvió el reloj y `hold_until` con los mismos minutos.
- `hotel_devolucion()`, trigger `after update of returned_quantity on sale_items` para líneas de habitación o extra: suma a `hotel_charges.returned_value` la parte de lo devuelto que **no** estaba «pagada de más» antes de devolver. Así, devolver una noche no la deja por cobrar, y agregar otra después sí se cobra.
- `hotel_dar_salida(p_stay_id uuid) returns void` — `hotel` editar. Corre el reloj; si `_hotel_lineas` trae algo → «Falta por cobrar en la habitación {n}.» Cierra con la hora real; habitación `dirty`, o `ready` si la sucursal no usa limpieza. Si a esa hora se había pasado de la gracia y esa salida no tiene ningún `extra` contado (interruptor apagado, o tarifa sin precio extra), anota `late_no_charge` con los minutos en `details`.
- `hotel_cerrar_sin_pagar(p_stay_id uuid, p_reason text) returns void` — `hotel-void` y motivo. Cierra igual, guarda `unpaid_amount` y `closed_reason`, y anota `closed_unpaid`.

**Interfaces — Produces (front):**
- `CartItem.hotelChargeId?: string`, `CartItem.precioFijo?: boolean`, `Cart.hotelStayId?: string`, `Sale.hotelStayId?: string`, y sus claves en `addSale` y en los mappers.
- `LineaPendiente { chargeId: string; kind: 'lodging' | 'extra' | 'product'; productId: string; name: string; quantity: number; unitPrice: number; itbis: boolean }`
- `SaldoDeEstadia { stayId: string; roomName: string; number: number; guestName?: string; status: HotelStayStatus; pending: number; overpaid: number }`
- `prepararCobro(stayId: string, chargeIds?: string[]): Promise<RpcResult<LineaPendiente[]>>`
- `openHotelCart(items: CartItem[], stayId: string, customer?: Customer): boolean`, como `openServiceCart`.
- En el carrito, una línea con `hotelChargeId`: no se quita («Viene de una estadía: quítala en Hotel o vacía el carrito.»), no cambia de cantidad, no se parte ni se fusiona, y lleva la insignia «Hotel». Con `precioFijo`, además no sale `PriceEditor` y `setCustomPrice` no hace nada. Vaciar el carrito borra `hotelStayId`.
- `lineasDelCobro(pendientes: LineaPendiente[], productos: Map<string, Product>): CartItem[]` en `src/lib/hotel.ts`. Habitación y extra: `product: { ...p, name, price: unitPrice }`, `customPrice: unitPrice`, `precioFijo: true`. El `customPrice` explícito es lo que deja fuera el descuento del cliente. Productos: el artículo tal cual, con `customPrice` solo si difiere de su precio de hoy.
- `abrirCobroDeEstadia(stayId: string, chargeIds?: string[]): Promise<{ ok: true } | { ok: false; error: string }>` en `cobrar.ts`.

- [ ] **Step 1: Pruebas que fallan:**
  - **C1** dos noches de 1,800 más un agua de 50: la venta entra, la línea se llama «Habitación 101 · Noche (30 de dic. al 1 de ene.)» (el caso pone esas fechas en la estadía y en el cargo), no queda nada por cobrar y «Dar salida» deja la habitación `dirty`. Antes de cobrar, «Dar salida» falla con `'%Falta por cobrar%'`.
  - **C2** la misma venta otra vez falla; venta con el artículo de la tarifa sin estadía falla con `'%desde su estadía%'`.
  - **C3** preparar, agregar un agua y cobrar el carrito viejo falla con `'%cambió%'`; bajar el precio de la noche a 100 en la línea también.
  - **C4** cobrar una parte (solo el agua): queda la habitación.
  - **C5** «4 horas» (800) pagada → «Noche» (1,800): por cobrar = 1 línea de 1,000 que termina en «, resto». Se cobra y se anulan las dos ventas: por cobrar 1,800.
  - **C6** dos noches pagadas, la encargada quita una: `overpaid` 1,800; el admin devuelve una noche con `devolver_articulos`: 0; agregar una noche: por cobrar 1,800.
  - **C7** devolver una noche **sin** quitarla antes: por cobrar 0; agregar otra: 1,800. Quitar después la noche devuelta no deja nada «pagado de más».
  - **C8** por horas, pagar a 59 minutos de pasado y salir 2 minutos después: no debe nada. Pasada la gracia, sí. Preparar dos veces seguidas no alarga el aguante. Con el aguante vencido y una hora más corrida, el carrito viejo se rechaza.
  - **C9** anular la venta de una estadía ya cerrada: sale en `hotel_saldos` y se puede cobrar; la habitación no cambia de estado.
  - **C10** cerrar sin pagar: recepción no puede; la encargada con motivo sí, con `unpaid_amount` correcto, y ya no sale en `hotel_saldos`.
  - **C11** interruptor apagado, salida a las 6:00 ya pagada, sale a las 8:00: «Dar salida» la deja ir, no debe nada y queda un `late_no_charge` de 120 minutos. A las 6:10 no queda ninguno.
  - **C12** una venta normal de otra empresa sale igual que antes, columna por columna.
  - Node: `lineasDelCobro` de una noche de 1,800 da `customPrice` 1,800 (explícito aunque sea igual al precio del artículo), `precioFijo` true y el nombre de la línea pendiente. Un agua a su precio de hoy sale sin `customPrice`.
- [ ] **Step 2:** suite y `npm test` → fallan.
- [ ] **Step 3:** Migración (con la huella de `create_sale_with_items`) y front.
- [ ] **Step 4:** `begin; <T2> <T3> <T4> <suite> rollback;` verde; la suite `restaurante.sql` y la `servicios.sql` también, con las tres migraciones puestas; `npm test` y `npm run typecheck` verdes.
- [ ] **Step 5:** Commit `Hotel: cobrar la estadía por el POS y dar salida`.

---

### Task 5: Módulo, permisos, rubro, menú y datos

**Files:**
- Modify: `src/lib/modules.ts` (`'hotel'`: label «Hotel», descripción «Habitaciones por noche o por horas, mapa en vivo, cuenta del huésped y limpieza. El cobro pasa por el POS.», apagado; rutas `/hotel` y `/reports/hotel-anulaciones`, esta antes de `/reports`)
- Modify: `src/lib/permissions.ts` y `PermissionResource` (`hotel` ver/crear/editar; `hotel-void` editar; `hotel-housekeeping` ver/editar; `hotel-config` ver/editar; reporte `hotel-anulaciones` «Anulaciones de Hotel»)
- Modify: `src/lib/business-types.ts` (rubro `hotel`: «Hotel / Hospedaje», módulo `hotel`, categorías `Hospedaje` y `Bebidas`; `'hotel'` en `OPTIONAL_VERTICALS`)
- Modify: `src/app/(app)/authed-layout.tsx` («Habitaciones» `/hotel`; «Configuración de Hotel» `/hotel/config`; el reporte). «Habitaciones» sale con `hotel` ver **o** `hotel-housekeeping` ver.
- Modify: `src/lib/supabase/mappers.ts`, `src/lib/hotel-api.ts`; Create: `src/hooks/use-hotel.ts`, `src/components/hotel/use-tarifas-ocultas.ts`
- Modify: `src/components/pos/product-search.tsx` (esconde los artículos de tarifas, al lado de `usePiezasOcultasEnPos`)
- Test: `scripts/tests/hotel.test.mjs`

**Interfaces — Produces:**
- `hotel-api.ts`: un envoltorio tipado por RPC de T2–T4, con `RpcResult<T>` como `restaurante-api.ts`.
- `useHotel(branchId: string): { settings; types; rooms; rates; stays: Map<string, HotelStay>; saldos: Map<string, SaldoDeEstadia>; porCobrar: SaldoDeEstadia[]; loading; error; reload }`. `stays` va por `roomId`, solo en casa; `saldos`, por `stayId`; `porCobrar` son las que ya salieron. Los tres, vacíos sin permiso `hotel` ver. En vivo con `hotel_rooms`, `hotel_stays`, `hotel_charges` y `sales`.
- `useCuenta(stayId: string): { stay; cuenta; loading; error; reload }`, se refresca cada 60 s y en vivo.
- `useTarifasOcultasEnPos(): Set<string>` (vacío y sin consulta con el módulo apagado).

- [ ] **Step 1: Pruebas que fallan:** `resolveEnabledModules([])` sin `hotel`; `moduleForRoute('/hotel/estadia') === 'hotel'`; `moduleForRoute('/reports/hotel-anulaciones') === 'hotel'`; `BUSINESS_TYPE_PRESETS.hotel.modules` = `['hotel']`.
- [ ] **Step 2:** `npm test` → fallan.
- [ ] **Step 3:** Escribir lo de la lista.
- [ ] **Step 4:** `npm test`, `npm run typecheck` verdes.
- [ ] **Step 5:** Commit `Hotel: módulo, permisos, rubro y datos`.

---

### Task 6: Configuración

**Files:** Create: `src/app/(app)/hotel/config/page.tsx`, `src/components/hotel/config/{ajustes-tab,tipos-tab,habitaciones-tab}.tsx`

Pestañas (permiso `hotel-config`), con la estructura de `/restaurante/config`:
- **Forma de trabajo:** los ajustes de `HotelSettings` en palabras sencillas («¿Cuándo se cobra la habitación por noche? Al entrar / Al salir»). No deja apagar las dos formas. Los dos interruptores: «Cobrar tiempo extra por horas» y «Cobrar a quien se queda de más por noche», cada uno solo si su forma está encendida, con la nota «Apagado: el mapa avisa y recepción decide».
- **Tipos y tarifas:** tipos con sus tarifas debajo. Formulario de tarifa: forma, nombre, precio, ITBIS; por horas pide cuántas horas y precio de hora extra; por noche, hora de salida propia y recargo por hora, opcionales (el recargo, solo con su interruptor encendido). Debajo, con el interruptor encendido, el ejemplo calculado con `tiempoExtra`: «Si se pasan 20 minutos: + RD$200»; apagado: «No se suma solo. Recepción decide si agrega horas.» Solo ofrece las formas encendidas.
- **Habitaciones:** nombre, tipo, piso, orden, activa, fuera de servicio con motivo. «Agregar varias» (de 101 a 110, un tipo y un piso). Una ocupada no se apaga ni se saca de servicio: muestra el error de la base en palabras («La habitación 101 está ocupada.»).

- [ ] **Step 1:** Construir la pantalla.
- [ ] **Step 2:** `npm run typecheck` y `npm run build` verdes.
- [ ] **Step 3:** Commit `Hotel: configuración`.

---

### Task 7: Mapa y dar entrada

**Files:** Create: `src/app/(app)/hotel/page.tsx`, `src/components/hotel/{mapa-habitaciones,entrada-dialog,salidas-por-cobrar}.tsx`

- **Mapa** (sirve en 375 px de ancho): conteos arriba con `conteos`, filtro por piso y por estado, tarjetas por piso con `estadoDeHabitacion`, refrescadas cada 30 s. Color **y** texto, nunca solo color. «Por cobrar» en la tarjeta si `saldos` trae algo.
- **Tocar una habitación:** libre → entrada; ocupada → `/hotel/estadia?id=`; por limpiar → «Marcar lista»; fuera de servicio → muestra el motivo.
- **Rol Limpieza** (sin `hotel` ver): mismas tarjetas, sin nombres ni montos; solo «Marcar lista» y «Marcar por limpiar».
- **Entrada:** tarifas del tipo como botones con su precio, noches con − y +, salida prevista en vivo (`salidaPrevista`), huésped (obligatorio según el ajuste; si no, plegado), y «Facturar a nombre de» con el buscador de clientes que ya existe. «Dar entrada» y, si la sucursal cobra al entrar, «Dar entrada y cobrar», que abre el cobro y va a `/pos`. Si el cobro no abre, la estadía queda hecha y un aviso lo dice.
- **Salidas por cobrar:** la lista de `porCobrar`, con «Cobrar»; solo aparece si hay alguna.

- [ ] **Step 1:** Construir las pantallas.
- [ ] **Step 2:** `npm run typecheck` y `npm run build` verdes.
- [ ] **Step 3:** Commit `Hotel: mapa de habitaciones y entrada`.

---

### Task 8: La estadía

**Files:** Create: `src/app/(app)/hotel/estadia/page.tsx`, `estadia-client.tsx`, `src/components/hotel/{cuenta-estadia,cambiar-dialog,agregar-producto-dialog,huesped-dialog,motivo-dialog}.tsx`

- **Encabezado:** habitación, huésped, tarifa, entrada, salida prevista y el estado con su tiempo.
- **Cuenta:** cargos con lo cobrado y lo que falta; total por cobrar **con impuestos** usando `totalesDeCobro` con el `itbisIncluido` de la sucursal; aviso «Pagado de más RD$…. Lo devuelve un administrador desde Movimientos.» cuando toque, con enlace a la venta.
- **Acciones:** Cobrar (todo, o marcando cargos), Agregar producto, Agregar noches u horas, Cambiar tarifa, Cambiar habitación, Editar huésped, Dar salida. En «Más»: Quitar noches, Cambiar precio, Perdonar tiempo extra, Cerrar sin pagar, Anular estadía.
- **Se pasó y no se cobra solo** (interruptor apagado o tarifa sin precio extra): un aviso arriba, «Se pasó de la hora: 2:00», con «Agregar horas» (o «Agregar noche») y «Dar salida sin cobrar», que avisa que queda en el reporte.
- **Lo que baja la cuenta** pide el motivo en `motivo-dialog`. Sin el permiso `hotel-void` esas acciones no salen; en Cambiar tarifa y Cambiar habitación, si el total nuevo es menor, se avisa antes de guardar.
- «Dar salida» con algo pendiente ofrece «Cobrar RD$…» en vez de solo decir que no.
- Una estadía cerrada o anulada se ve igual, sin acciones (salvo «Cobrar» si quedó por cobrar), con su historial de `hotel_log`.

- [ ] **Step 1:** Construir la pantalla.
- [ ] **Step 2:** `npm run typecheck` y `npm run build` verdes.
- [ ] **Step 3:** Commit `Hotel: cuenta de la estadía, cambios y salida`.

---

### Task 9: Reporte «Anulaciones de Hotel»

**Files:** Create: `src/app/(app)/reports/hotel-anulaciones/page.tsx`; Modify: `src/lib/hotel.ts`, `scripts/tests/hotel.test.mjs`

**Interfaces — Produces:** `resumenAnulaciones(filas: { action: string; isReduction: boolean; before: number; after: number }[]): { anuladas: number; rebajado: number; sinPagar: number; tardeSinCobrar: number }` — `rebajado` suma `before − after` de las rebajas que no son anulación ni cierre sin pagar; `anuladas` y `tardeSinCobrar` son conteos; `sinPagar` es dinero.

Como `platos-anulados`: período, sucursal, tarjetas y tabla (fecha, habitación y número de estadía, qué pasó, antes, después, motivo, quién), con Exportar y `fetchAllRows`. Trae `is_reduction`, `void_stay`, `closed_unpaid` y `late_no_charge`.

- [ ] **Step 1: Prueba que falla:** una noche quitada (3,600 → 1,800), una estadía anulada (800 → 0), un cierre sin pagar de 500 y una salida tarde → `{ anuladas: 1, rebajado: 1800, sinPagar: 500, tardeSinCobrar: 1 }`.
- [ ] **Step 2:** `npm test` → falla.
- [ ] **Step 3:** Escribir la función y la página.
- [ ] **Step 4:** `npm test`, `npm run typecheck`, `npm run build` verdes.
- [ ] **Step 5:** Commit `Hotel: reporte de anulaciones`.

---

### Task 10: Revisión final, PR, aplicar y probar

- [ ] **Step 1:** `npm test`, `npm run typecheck`, `npm run build` verdes. Suites `hotel.sql`, `restaurante.sql`, `servicios.sql`, `devoluciones.sql` y `motos_venta.sql` verdes con las tres migraciones en `begin … rollback`. Huella de `create_sale_with_items` todavía `59f836fc…`.
- [ ] **Step 2:** Revisión de la rama completa. Push y PR en borrador a `main`, con lo hecho y lo pendiente.
- [ ] **Step 3:** **Preguntar a Louis** dos cosas: si aplica las migraciones, y dónde se prueba (propuesta: encender Hotel en la demo con una sucursal nueva, sin tocar lo de Baco, y apagarlo al terminar).
- [ ] **Step 4:** Con su OK: aplicar las tres en orden; comprobar la función de venta nueva, `get_advisors` sin hallazgos nuevos y los logs de la API sin 300 ni 42501.
- [ ] **Step 5:** En el navegador (Louis inicia sesión), dos ventanas, escritorio y 375 px: configurar 2 tipos, 5 habitaciones y sus tarifas; entrada por 4 horas con cobro; tiempo extra apagado (avisa y no suma) y encendido; pasar a Noche y cobrar el resto; entrada por noche con un agua; cobrar y dar salida; limpiar con un usuario de Limpieza; quitar una noche con y sin permiso; el reporte. Revisar el comprobante que salga. Captura de cada paso.
- [ ] **Step 6:** Dejar los datos de prueba como Louis diga, PR listo para revisión. Lo fusiona Louis.
