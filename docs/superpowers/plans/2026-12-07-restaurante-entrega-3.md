# Restaurante · Entrega 3 (QR por mesa y pantalla de turnos) — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** que el cliente pida desde su mesa con un QR (ve el menú de hoy, manda su pedido «por confirmar», llama al camarero, pide la cuenta y ve cómo va lo suyo), que el personal lo acepte o lo rechace desde Pedidos, y una pantalla de turnos para la TV del local.

**Architecture:**
- **Solicitudes aparte:** lo que manda el QR va a una tabla nueva, `restaurant_qr_requests` (pedido, llamar al camarero o pedir la cuenta). No toca `restaurant_orders` ni sus reglas hasta que alguien del personal la **acepta**. Aceptar llama, con la sesión de quien acepta, a las RPC que ya existen: `restaurante_abrir_pedido` (si la mesa no tiene cuenta abierta), `restaurante_agregar_plato` por línea y `restaurante_enviar_a_cocina` si la sucursal cobra al final. Todo o nada.
- **Lo público va solo por RPC `anon`** acotadas (como `taller_seguimiento_publico`): menú de la mesa, enviar y estado. El código del QR (12 caracteres) es lo que protege; se puede cambiar.
- **Enlace:** `https://sellalles.com/<empresa>/c/<código>`, el mismo formato de las facturas y del Taller. La landing ya lo reenvía a la función `c`, que con 12 caracteres busca la mesa y redirige a `app.sellalles.com/mesa?c=<código>`. La landing no cambia.
- **Turnos:** página de la app con sesión (TV con un usuario de Cocina), hecha con los mismos datos de Pedidos (`usePedidos`).

**Tech Stack:** Next.js 14 (export estático), Supabase (Postgres, RLS, plpgsql, Realtime, Edge Function `c` en Deno), `qrcode` (ya instalado), `node --test`.

**Spec:** `docs/superpowers/specs/2026-11-29-restaurante-design.md` (repo raíz) §5.3 punto 5, §5.6 y §6 entrega 3. Base: `main` con las entregas 1 y 2 (2a34311).

## Global Constraints

- **Worktree de la app:** `C:\Users\loui-\Desktop\SELLALLES WEB 2.1\.claude\worktrees\restaurant-module-orders-188403\SellAlleS-WEB`, rama `claude/restaurante-entrega-3` (sin upstream; nunca empujar a `main`).
- **Una sola migración**, `supabase/migrations/20261207120000_restaurante_qr.sql`, que crecen las Tasks 1 a 3. La aplico yo con `apply_migration` (MCP `732a3f20…`, project_id `qwpjclqinruhtxgkrxwr`; `mcp__supabase__*` es OTRO proyecto) **al final de la Task 3**, después de ver verde la suite en `begin … rollback`. LF. `set local lock_timeout = '5s'`.
- **Suite:** `supabase/tests/restaurante.sql` recibe los casos `Q*` (QR) y `A*` (admin). La suite bloquea `sales` mientras corre: una corrida por cambio, no en bucle.
- **No se tocan** `create_sale_with_items`, `restaurante_agregar_plato`, `restaurante_abrir_pedido` ni `restaurante_enviar_a_cocina`: se llaman, no se reescriben.
- **Objetos nuevos:** `revoke all … from public, anon, authenticated` antes de los grants; `security definer` + `set search_path = public`. Las RPC públicas: `grant execute … to anon, authenticated`. La tabla nueva: solo `select` a `authenticated` (por RLS); se escribe solo por RPC.
- **Edge Function `c`:** se despliega con `npx supabase functions deploy c --project-ref qwpjclqinruhtxgkrxwr --yes` **solo con el OK de Louis en el chat**. `c` es la única función con `verify_jwt = false`; comparar antes con `list_edge_functions` y mantenerlo.
- **Lo que ve el cliente nunca dice «MSeller»** ni nombres del personal.
- **Textos fijos:** «Llamar al camarero», «Pedir la cuenta», «Enviar pedido», «Esperando que lo confirmen», «Confirmado», «No se aceptó», «En cocina», «Listo», «Entregado», «Preparando», «Listo para recoger», «Pedidos por QR en las mesas».
- **Límites del QR** (spec §5.6, «límites exactos» al constructor): 5 envíos por mesa en 60 s; 10 solicitudes pendientes por mesa; 30 líneas por pedido; cantidad entera de 1 a 20 por línea; nombre ≤ 40, nota del pedido ≤ 200, nota del plato ≤ 140 caracteres; dispositivo = 16 a 64 caracteres `[A-Za-z0-9-]`.
- Escribir archivos con Edit/Write, nunca con heredocs que expandan `$` ni `String.replace` con `$` en el reemplazo.

## Review Focus

1. **QR de una mesa con el QR apagado, la mesa inactiva, el módulo apagado o la empresa suspendida:** el menú y el envío responden «Este QR no está activo.» y no se guarda nada. → T2, caso Q2.
2. **Pedido del QR con un plato que se agotó** entre que el cliente lo eligió y que el camarero lo acepta: aceptar falla entero con «“X” no hay hoy.» y la solicitud sigue pendiente para rechazarla. → T3, caso Q7.
3. **Dos personas aceptan la misma solicitud a la vez** (dos tablets): una la acepta, la otra recibe «Esa solicitud ya se atendió.» y no se duplican los platos. → T3, caso Q8.
4. **Un cliente manda «Pedir la cuenta» diez veces:** queda una sola pendiente; el límite por minuto corta el resto. → T2, caso Q5.
5. **El dueño enciende el Restaurante y su rol Administrador no tiene las casillas:** ahora las recibe al encender el módulo. → T1, caso A1.

---

### Task 1: Base del QR y permisos del administrador (migración, parte 1)

**Files:**
- Create: `supabase/migrations/20261207120000_restaurante_qr.sql`
- Modify: `supabase/tests/restaurante.sql` (casos A1, Q1)
- Modify: `src/lib/types.ts`, `src/lib/supabase/mappers.ts`

**Interfaces:**
- Produces (SQL):
  - `restaurant_settings.qr_enabled boolean not null default false`
  - `restaurant_places.qr_code text not null unique default public.restaurante_codigo_qr()` (se rellena en las que existen)
  - `public.restaurante_codigo_qr() returns text`: 12 caracteres del alfabeto `23456789abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ` (patrón de `taller_codigo_seguimiento`, con `gen_random_uuid()`).
  - Tabla `public.restaurant_qr_requests`: `id uuid pk`, `company_id`, `branch_id`, `place_id uuid not null references restaurant_places on delete cascade`, `kind text check (kind in ('order','waiter','bill'))`, `lines jsonb not null default '[]'` (array), `customer_name text`, `note text`, `device text not null`, `status text not null default 'pending' check (status in ('pending','accepted','rejected','done'))`, `order_id uuid references restaurant_orders on delete set null`, `handled_by uuid references profiles on delete set null`, `handled_at timestamptz`, `reject_reason text`, `created_at timestamptz default now()`. Índices `(place_id, created_at)`, `(branch_id, status)`, `(company_id)`, `(order_id) where order_id is not null`, `(handled_by) where handled_by is not null`. RLS: `select` con `restaurante_ve_pedidos(branch_id, company_id)`; sin políticas de escritura. Entra a `supabase_realtime`.
  - `_restaurante_roles_de_sistema(p_company_id)` además le suma al rol `key = 'admin'` de la empresa **cada clave que le falte** de: `restaurant ["view","create","edit"]`, `restaurant-void ["edit"]`, `restaurant-tip ["edit"]`, `restaurant-kitchen ["view","edit"]`, `restaurant-config ["view","edit"]` (`permissions || jsonb` solo con las que faltan; las que ya tiene no se tocan). Al final de la migración se corre para las empresas con el módulo encendido.
- Produces (TS): `RestaurantSettings.qrEnabled: boolean`; `RestaurantPlace.qrCode: string`; mappers `qr_enabled` ↔ `qrEnabled` (por defecto `false` en `defaultRestaurantSettings`), `qr_code` → `qrCode`.

- [ ] **Step 1: Casos que fallan en la suite**
  - **A1:** empresa de prueba con el rol admin sembrado sin `restaurant*`; se enciende el módulo (insert en `company_modules`) → el rol admin tiene las cinco claves con esas acciones. Otra empresa cuyo rol admin ya tenía `restaurant: ["view"]` → sigue con `["view"]` (no se pisa).
  - **Q1:** una mesa nueva nace con `qr_code` de 12 caracteres del alfabeto; dos mesas no comparten código; `restaurant_settings.qr_enabled` nace en `false`; el cajero de …f1b1 (rol con `restaurant`) ve con `select` las solicitudes de su sucursal y no las de …f1b2; ni él ni el admin pueden `insert`/`update`/`delete` directo en `restaurant_qr_requests` (falla por permisos).
- [ ] **Step 2: Correr la suite en `begin … rollback` (migraciones aplicadas + este archivo) y ver que A1 y Q1 fallan.**
- [ ] **Step 3: Escribir la parte 1 de la migración** (lo de «Produces (SQL)»).
- [ ] **Step 4: Suite en `begin; <migración>; <suite>; rollback;` → todo en «ok» (los casos viejos también).**
- [ ] **Step 5: Tipos y mappers; `npm run typecheck` limpio; `npm test` igual que antes.**
- [ ] **Step 6: Commit** `Restaurante: base del QR por mesa y permisos del administrador al encender el módulo`.

---

### Task 2: RPC públicas del QR (migración, parte 2)

**Files:**
- Modify: `supabase/migrations/20261207120000_restaurante_qr.sql`, `supabase/tests/restaurante.sql` (Q2–Q5)

**Interfaces:**
- Consumes: Task 1 (tabla, `qr_code`, `qr_enabled`).
- Produces (SQL, `grant execute … to anon, authenticated`):
  - `_restaurante_qr_mesa(p_codigo text) returns public.restaurant_places` (interna, sin grants): la mesa con ese código si está activa y es `kind = 'table'`, la empresa tiene `is_module_enabled(company_id, 'restaurant', false)`, `not empresa_suspendida(company_id)`, y la sucursal tiene `qr_enabled and uses_tables and 'table' = any(order_types)`. Si no: `raise exception 'Este QR no está activo.'`.
  - `restaurante_qr_menu(p_codigo text) returns jsonb`:
    `{ negocio, logo, sucursal, mesa, hoy, itbisIncluido, propina: { aplica, incluida }, platos: [{ productId, nombre, precio, imagen, categoria, posicion, grupos: [{ id, nombre, min, max, posicion, opciones: [{ id, nombre, delta, posicion }] }] }] }`.
    `negocio` = `companies.name`; `logo` = `branches.logo_url` y, si no tiene, `companies.logo_url`; `imagen` = `products.image`; `categoria` = nombre de la categoría (`products.category_id`), «Otros» sin categoría. Solo los platos que `restaurante_agregar_plato` aceptaría hoy: las mismas condiciones de menú, producto y existencia que esa función (leerlas de su definición viva con `pg_get_functiondef`, no del repo). Las opciones: solo las disponibles y no agotadas hoy. `propina.aplica` = 10 % encendido y `'table'` en `tip_order_types`.
  - `restaurante_qr_enviar(p_codigo text, p_dispositivo text, p_tipo text, p_platos jsonb, p_nombre text, p_nota text) returns uuid`.
    `p_tipo in ('order','waiter','bill')`. `p_platos` (solo en `order`): `[{ "productId": uuid, "cantidad": int, "opciones": [uuid], "nota": text|null }]`.
    Comprueba los límites de Global Constraints. Cada plato tiene que estar en el menú de hoy de esa sucursal y cada opción ser de ese plato (las reglas de mínimo y máximo las vuelve a aplicar aceptar). Guarda en `lines` cada línea con `nombre` armado en el servidor (producto + opciones, como `restaurante_agregar_plato`). En `waiter` y `bill`, si ya hay una pendiente de ese tipo en la mesa, devuelve esa y no crea otra (antes del límite por minuto).
    Mensajes: «Espera un momento antes de enviar otra vez.» (más de 5 en 60 s), «Hay muchas solicitudes sin atender en esta mesa. Llama al camarero.» (10 pendientes), «Agrega al menos un plato.», «“X” no hay hoy.».
  - `restaurante_qr_estado(p_codigo text, p_dispositivo text) returns jsonb`:
    `{ solicitudes: [{ id, tipo, estado, motivo, creada }], pedido: null | { numero, platos: [{ nombre, cantidad, estado }] } }`.
    `solicitudes` = las de ese dispositivo en esa mesa, del día de negocio, más nuevas primero, hasta 20. `pedido` = la cuenta abierta de la mesa (sin anulados, sin precios ni nombres del personal).

- [ ] **Step 1: Casos que fallan**
  - **Q2:** con `qr_enabled = false`, mesa inactiva, módulo apagado o empresa suspendida, las tres RPC fallan con «Este QR no está activo.» y no se guarda ninguna fila. Un código que no existe, igual.
  - **Q3:** como `anon` (`set local role anon`, claims vacíos), `restaurante_qr_menu` de una mesa activa trae solo los platos disponibles, sin el agotado hoy ni el archivado, y sin la opción agotada; `select` directo a `restaurant_qr_requests` como `anon` falla.
  - **Q4:** `restaurante_qr_enviar` de un pedido válido deja una fila `pending` con `lines[0].nombre = 'Plato (Moro, Pollo)'`; un plato de otra sucursal, una opción de otro plato, cantidad 0, 21 o 1.5, 31 líneas, o un dispositivo de 10 caracteres fallan.
  - **Q5:** diez `bill` seguidos devuelven el mismo id y dejan una sola fila; el sexto envío de pedidos en el mismo minuto falla con «Espera un momento antes de enviar otra vez.»; `restaurante_qr_estado` devuelve solo las solicitudes de ese dispositivo.
- [ ] **Step 2: Suite → Q2–Q5 fallan.**
- [ ] **Step 3: Escribir las tres RPC y la interna.**
- [ ] **Step 4: Suite → todo «ok».**
- [ ] **Step 5: Commit** `Restaurante: menú, envío y estado del QR por mesa`.

---

### Task 3: Atender las solicitudes (migración, parte 3) y aplicar

**Files:**
- Modify: `supabase/migrations/20261207120000_restaurante_qr.sql`, `supabase/tests/restaurante.sql` (Q6–Q9)

**Interfaces:**
- Consumes: Tasks 1–2; las RPC de la entrega 1.
- Produces (SQL, `grant execute … to authenticated`):
  - `restaurante_qr_aceptar(p_request_id uuid) returns uuid` (id del pedido). Bloquea la solicitud (`for update`); si no está `pending` → «Esa solicitud ya se atendió.». Solo `kind = 'order'`. Usa la cuenta abierta de la mesa o la abre con `restaurante_abrir_pedido(branch, 'table', place, customer_name, null, null)`; agrega cada línea con `restaurante_agregar_plato(order, productId, cantidad, opciones, nota, false)`; si `charge_mode = 'at_end'` llama `restaurante_enviar_a_cocina(order, false)`. Marca `accepted`, `order_id`, `handled_by = auth.uid()`, `handled_at`. Los permisos y mensajes son los de esas RPC (si fallan, no queda nada).
  - `restaurante_qr_rechazar(p_request_id uuid, p_reason text) returns void`: `pending` → `rejected` con el motivo (opcional, recortado). Permiso `restaurant` «editar» en la sucursal.
  - `restaurante_qr_atender(p_request_id uuid) returns void`: `waiter`/`bill` `pending` → `done`. Mismo permiso.
  - `restaurante_qr_nuevo_codigo(p_place_id uuid) returns text`: nuevo `qr_code` para la mesa; con `restaurante_puede_configurar`. Las solicitudes viejas se quedan.
- [ ] **Step 1: Casos que fallan**
  - **Q6:** el cajero acepta un pedido del QR en una mesa libre (cobrar al final) → se abre la cuenta de esa mesa, los platos quedan `in_kitchen` con su precio y sus opciones, y la solicitud `accepted` con `order_id`. Con cobrar al pedir, los platos quedan `pending`. Con la mesa ya abierta, se suman a esa cuenta.
  - **Q7:** con un plato agotado hoy después de enviar, aceptar falla con «“X” no hay hoy.» y no queda ni pedido ni plato; la solicitud sigue `pending` y se puede rechazar.
  - **Q8:** aceptar dos veces la misma → la segunda «Esa solicitud ya se atendió.» y la cuenta tiene los platos una sola vez. El usuario de solo `pos` no acepta, no rechaza ni atiende. La de otra empresa: «Solicitud no encontrada.».
  - **Q9:** `restaurante_qr_nuevo_codigo` cambia el código; el viejo ya da «Este QR no está activo.»; el cajero sin `restaurant-config` no puede.
- [ ] **Step 2: Suite → Q6–Q9 fallan.**
- [ ] **Step 3: Escribir las cuatro RPC.**
- [ ] **Step 4: Suite completa en `begin … rollback` → todo «ok».**
- [ ] **Step 5: Aplicar** la migración con `apply_migration`. Después: la suite sola en `begin … rollback` contra lo aplicado → «ok»; `get_advisors` (security) sin nada nuevo; en la demo, cada mesa con su `qr_code` y el rol Administrador con las cinco claves.
- [ ] **Step 6: Commit** `Restaurante: aceptar, rechazar y atender lo que llega por QR`.

---

### Task 4: Página del cliente (`/mesa`) y la función `c`

**Files:**
- Create: `src/lib/restaurante-qr.ts`, `scripts/tests/restaurante-qr.test.mjs`
- Create: `src/app/(portal)/mesa/page.tsx`, `src/app/(portal)/mesa/mesa-client.tsx`
- Modify: `src/components/restaurante/elegir-opciones.tsx` (prop `permitirRetener?: boolean`, por defecto `true`; en `false` no sale «Enviar después»)
- Modify: `supabase/functions/c/index.ts`

**Interfaces:**
- Consumes: RPC de la Task 2; `validarEleccion`, `precioDelPlato`, `nombreDelPlato` de `src/lib/restaurante.ts`; `ENLACE_BASE` de `src/lib/taller.ts`.
- Produces (`src/lib/restaurante-qr.ts`):
  - `type MenuQr` (forma del JSON de `restaurante_qr_menu`) y `gruposDelPlato(p: MenuQr['platos'][number]): OptionGroup[]` (para `ElegirOpciones`).
  - `type LineaCarritoQr = { productId: string; cantidad: number; opciones: string[]; nota: string | null; nombre: string; precio: number }`
  - `agregarAlCarrito(lineas: LineaCarritoQr[], nueva: LineaCarritoQr): LineaCarritoQr[]`: misma plato + mismas opciones (sin importar el orden) + misma nota suman cantidad, con tope 20.
  - `subtotalDelCarrito(lineas): number` (precio × cantidad, a 2 decimales).
  - `errorDelCarrito(lineas): string | null`: «Agrega al menos un plato.», «Son demasiados platos en un solo pedido.» (> 30 líneas).
  - `paraEnviar(lineas): { productId: string; cantidad: number; opciones: string[]; nota: string | null }[]`
  - `ESTADO_SOLICITUD_CLIENTE: Record<'pending'|'accepted'|'rejected'|'done', string>` = «Esperando que lo confirmen», «Confirmado», «No se aceptó», «Atendido».
  - `ESTADO_PLATO_CLIENTE: Record<RestaurantItemStatus, string>`: `pending` «Confirmado», `in_kitchen` «En cocina», `ready` «Listo», `delivered` «Entregado», `void` «Anulado».
  - `enlaceDeMesa(code: string, empresaSlug: string): string` = `${ENLACE_BASE}/${empresaSlug || 'menu'}/c/${code}`.
- Función `c`: `CODIGO_MESA = /^[alfabeto]{12}$/`. Después de no encontrar comprobante: si es de 12, busca `restaurant_places.qr_code` y redirige 302 a `${APP_BASE}/mesa?c=<código>`; si no existe, la página 404 de siempre. Lo demás igual.

- [ ] **Step 1: Pruebas que fallan** en `scripts/tests/restaurante-qr.test.mjs`:
  - `agregarAlCarrito` junta `{opciones: ['b','a']}` con `{opciones: ['a','b']}` y la misma nota (cantidad 2 + 3 = 5); con otra nota hace línea aparte; 15 + 10 se queda en 20.
  - `subtotalDelCarrito([{precio: 350, cantidad: 2}, {precio: 50, cantidad: 1}])` = 750.
  - `errorDelCarrito([])` = «Agrega al menos un plato.»; 31 líneas = «Son demasiados platos en un solo pedido.»; 1 línea = `null`.
  - `enlaceDeMesa('abcDEF234567', 'baco')` = `'https://sellalles.com/baco/c/abcDEF234567'`; sin slug usa `menu`.
  - `gruposDelPlato` de un plato con un grupo `{min: 1, max: 1}` da un `OptionGroup` que `validarEleccion` rechaza vacío con «Elige …».
- [ ] **Step 2: `npm test` → fallan.**
- [ ] **Step 3: `src/lib/restaurante-qr.ts`.**
- [ ] **Step 4: `npm test` → pasan.**
- [ ] **Step 5: La página `/mesa`** (portal, tema claro, sin sesión; `?c=` en la URL):
  - Arriba: logo y nombre del negocio, «Mesa N». Menú por categoría con imagen, nombre y precio; tocar un plato con opciones abre `ElegirOpciones` con `permitirRetener={false}`.
  - Debajo del menú, en letra chica: «Precios sin ITBIS» si la sucursal no lo incluye, y «Se suma el 10 % de ley» si `propina.aplica` y no va incluido.
  - Carrito abajo (fijo en el teléfono): líneas, subtotal, nombre opcional, nota opcional, «Enviar pedido».
  - Siempre visibles: «Llamar al camarero» y «Pedir la cuenta».
  - «Tu pedido»: las solicitudes de este teléfono con su estado (y el motivo si no se aceptó) y los platos de la cuenta de la mesa con `ESTADO_PLATO_CLIENTE`. Se refresca cada 15 s mientras la página está visible (`anon` no tiene tiempo real).
  - El dispositivo: un id aleatorio guardado en `localStorage` (`sellalles-mesa-dispositivo`).
  - «Este QR no está activo.» ocupa toda la página si el menú falla con ese mensaje.
- [ ] **Step 6: Función `c`** con el caso de 12 caracteres.
- [ ] **Step 7: `npm run typecheck` limpio y `npm test` verde.**
- [ ] **Step 8: Commit** `Restaurante: página del QR de la mesa`.

---

### Task 5: Las solicitudes en Pedidos

**Files:**
- Create: `src/components/restaurante/solicitudes-qr.tsx`, `src/lib/sonido.ts`
- Modify: `src/hooks/use-restaurante.ts` (`useSolicitudesQr`), `src/app/(app)/restaurante/page.tsx`, `src/components/restaurante/mapa-mesas.tsx`, `src/app/(app)/restaurante/cocina/cocina-client.tsx` (usa `pitar` de `src/lib/sonido.ts`)
- Modify: `src/lib/types.ts`, `src/lib/supabase/mappers.ts`, `src/lib/restaurante-qr.ts`, `scripts/tests/restaurante-qr.test.mjs`

**Interfaces:**
- Consumes: RPC de la Task 3.
- Produces:
  - `RestaurantQrRequest = { id; branchId; placeId; kind: 'order'|'waiter'|'bill'; lines: { productId: string; cantidad: number; opciones: string[]; nota: string | null; nombre: string }[]; customerName: string | null; note: string | null; status: 'pending'|'accepted'|'rejected'|'done'; orderId: string | null; createdAt: string }` y `rowToRestaurantQrRequest`.
  - `useSolicitudesQr(branchId): { solicitudes: RestaurantQrRequest[]; loading; error; reload }`: las `pending` de la sucursal, más viejas primero, con `useRealtimeReload('restaurant_qr_requests', reload)`.
  - `avisosPorMesa(solicitudes): Map<string, { pedidos: number; camarero: boolean; cuenta: boolean }>` en `src/lib/restaurante-qr.ts`.
  - `pitar(ctx: AudioContext): void` movido tal cual de `cocina-client.tsx` a `src/lib/sonido.ts`.
- [ ] **Step 1: Prueba que falla:** `avisosPorMesa` con dos pedidos y una cuenta en la mesa A y un camarero en la B da `A: {pedidos: 2, camarero: false, cuenta: true}`, `B: {pedidos: 0, camarero: true, cuenta: false}`; las no `pending` no cuentan.
- [ ] **Step 2: `npm test` → falla. Step 3: implementarla. Step 4: pasa.**
- [ ] **Step 5: Pantalla.** En `/restaurante`, encima del mapa y solo si hay pendientes, la tarjeta «Del QR»: una fila por solicitud con mesa, hace cuánto, y:
  - pedido: los platos (`nombre ×cantidad`, nota), el nombre del cliente; botones «Aceptar» y «Rechazar» (pide motivo opcional);
  - camarero / cuenta: «Llama al camarero» / «Pide la cuenta», botón «Atendido».
  - Sin permiso `restaurant` «editar» se ve, sin botones. El error de la RPC sale en un toast con su mensaje.
  - Suena `pitar` al llegar una nueva (mismo interruptor de sonido que la cocina: hay que tocar la pantalla una vez para activarlo).
  - En el mapa, la mesa con avisos lleva un aro ámbar y una etiqueta corta: «Pedido QR», «Cuenta» o «Camarero» (la primera que aplique en ese orden).
- [ ] **Step 6: `npm run typecheck`, `npm test`.**
- [ ] **Step 7: Commit** `Restaurante: pedidos del QR por confirmar en Pedidos`.

---

### Task 6: Configuración del QR e impresión

**Files:**
- Modify: `src/components/restaurante/config/formas-tab.tsx`, `src/components/restaurante/config/mesas-tab.tsx`
- Create: `src/components/restaurante/config/qr-mesas.tsx`

**Interfaces:**
- Consumes: `qrEnabled`, `qrCode` (Task 1), `restaurante_qr_nuevo_codigo` (Task 3), `enlaceDeMesa` (Task 4), `useCompanyProfile` + `slugParaEnlace` (como `use-enlace-seguimiento.ts`).
- [ ] **Step 1: Formas de trabajo:** interruptor «Pedidos por QR en las mesas», que se guarda en `qr_enabled`. Desactivado (con la razón al lado) si no están encendidas las mesas o el tipo Mesa.
- [ ] **Step 2: Mesas:** con el QR encendido, cada mesa tiene «QR». Abre un diálogo con la imagen (librería `qrcode`, import dinámico como en `recibo-recepcion.tsx`), el enlace con «Copiar», «Imprimir» y «Cambiar código» (confirma: «El QR impreso de esta mesa dejará de funcionar»). Arriba de la lista, «Imprimir todos»: una hoja con una tarjeta por mesa activa (logo, negocio, «Mesa N», QR, «Escanea para ver el menú y pedir»), con CSS de impresión.
- [ ] **Step 3: `npm run typecheck`, `npm run build`** (con el servidor de pruebas apagado).
- [ ] **Step 4: Commit** `Restaurante: encender el QR e imprimir los de las mesas`.

---

### Task 7: Pantalla de turnos

**Files:**
- Create: `src/app/(app)/restaurante/turnos/page.tsx`, `src/app/(app)/restaurante/turnos/turnos-client.tsx`
- Modify: `src/lib/restaurante.ts`, `scripts/tests/restaurante.test.mjs`, `src/app/(app)/authed-layout.tsx`

**Interfaces:**
- Consumes: `usePedidos(branchId)`.
- Produces: `turnosDePedidos(orders: RestaurantOrder[], itemsByOrder: Map<string, RestaurantOrderItem[]>): { preparando: Turno[]; listos: Turno[] }` con `type Turno = { orderId: string; numero: number; nombre: string | null; desde: Date }` (`nombre` = `customerName` del pedido).
  Solo pedidos `counter` y `takeout` no cancelados (los cobrados también: en «cobrar al pedir» el de mostrador ya está pagado cuando va a cocina). **Preparando** = tiene algún plato `in_kitchen`; **listo** = ninguno `in_kitchen` y al menos uno `ready`; si todo está entregado, o nada se ha enviado, no sale. Los `void` no cuentan. `desde` = el `readyAt` más reciente en listos, el `sentAt` más viejo en preparando. Preparando ordenado por número; listos, el más reciente primero.
- [ ] **Step 1: Pruebas que fallan** (`turnosDePedidos`): un pedido de mostrador con un plato en cocina → preparando; con todo listo → listos; con uno listo y otro entregado → listos; todo entregado → no sale; una mesa → no sale; uno solo `pending` → no sale; uno con un plato anulado y otro listo → listos.
- [ ] **Step 2: falla. Step 3: implementar. Step 4: pasa.**
- [ ] **Step 5: Pantalla** a pantalla completa, para TV: dos columnas «Preparando» y «Listo para recoger», número grande (`#12`) y el nombre si lo tiene. Al pasar uno a listo: suena `pitar` y su tarjeta parpadea 10 s. Botón para pantalla completa. En el menú: «Pantalla de turnos», `module: 'restaurant'`, `permission: 'restaurant-kitchen'`.
- [ ] **Step 6: `npm run typecheck`, `npm test`. Step 7: Commit** `Restaurante: pantalla de turnos`.

---

### Task 8: Cierre

- [ ] **Step 1:** traer `origin/main` a la rama; `npm test`, `npm run typecheck` y `npm run build` limpios.
- [ ] **Step 2: Probar en la demo con dos pantallas** (pestaña de la app con Louis dentro, y otra pestaña como el cliente en `/mesa?c=<código de la Mesa 2>`): encender el QR; pedir un plato armado desde la mesa; verlo en Pedidos con sonido y el aro en el mapa; aceptarlo y verlo en Cocina; marcar listo y verlo «Listo» en la página del cliente; rechazar otro con motivo y verlo; «Pedir la cuenta» dos veces → una sola; «Atendido». Turnos: un pedido de mostrador pasa de Preparando a Listo y desaparece al entregar.
- [ ] **Step 3:** con el OK de Louis, desplegar `c` (mantener `verify_jwt = false`) y abrir el enlace real `https://sellalles.com/<demo>/c/<código>` desde la pestaña: tiene que llegar a `/mesa`.
- [ ] **Step 4:** dejar la demo limpia (pedidos de prueba entregados o cancelados, solicitudes atendidas) con el QR **encendido** para enseñársela a Baco; subir la rama y abrir el PR.
