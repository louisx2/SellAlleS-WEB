# Restaurante 4A — Reportes de cocina Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Un reporte «Cocina» (tiempos, más vendidos con opciones, por mesa) y que la tarjeta de la pantalla de Cocina deje de repetir las opciones.

**Architecture:** Una RPC `restaurante_reporte_cocina` (security invoker: la RLS de las tablas del Restaurante filtra por empresa) devuelve los agregados del período en un jsonb; una función pura del front la normaliza y la página la pinta con los componentes de los demás reportes del Restaurante (`FiltroPeriodo`, `ExportButton`, `Card`, `Table`). El arreglo de la tarjeta es una función pura nueva y un cambio en `ticket-cocina.tsx`.

**Tech Stack:** Next 14 (export estático), Supabase (Postgres/plpgsql, RLS), `node --test` para las reglas puras, suite SQL `supabase/tests/restaurante.sql`.

**Spec:** `docs/superpowers/specs/2026-12-07-restaurante-reportes-cocina-design.md` (diseño base: `2026-11-29-restaurante-design.md`).

## Global Constraints

- Todo texto que ve el usuario va en español dominicano sencillo.
- Migración nueva: `supabase/migrations/20261207220000_restaurante_reporte_cocina.sql`. Se aplica por MCP (`apply_migration`) y la aplica el controlador; nunca `supabase db push`. No toca `create_sale_with_items`.
- La función: `language plpgsql stable security invoker set search_path = public`; `revoke all on function … from public, anon, authenticated;` y `grant execute on function … to authenticated, service_role;`. Nunca a `anon`.
- Período: **Tiempos** cuenta los tickets de cocina con `sent_at` dentro de `[p_desde, p_hasta]`. **Más vendidos** y **Por mesa** cuentan las ventas vivas (`sales.cancelled_at is null`) con `sales.created_at` dentro de `[p_desde, p_hasta]`. El front manda los mismos límites que `use-pedidos-cobrados.ts` (inicio y fin del día local, en ISO).
- `p_branch_id null` = todas las sucursales que la RLS deja ver; si no, solo esa sucursal.
- Minutos de un ticket = `extract(epoch from ready_at - sent_at) / 60`. Solo cuentan los tickets con `ready_at` no nulo. **Atrasado** = minutos `>=` `restaurant_settings.late_minutes` de la sucursal del ticket (el mismo umbral que pone roja la tarjeta de cocina; si la sucursal no tiene fila, `20`, el default de la columna).
- Hora del día = `extract(hour from sent_at at time zone 'America/Santo_Domingo')`.
- «Vendido» de un plato = `coalesce(sale_items.custom_price, sale_items.price) * sale_items.quantity` de las líneas con `restaurant_item_id` (igual que Top productos). «Vendido» de una mesa = `sales.total - sales.itbis_amount - coalesce(sales.propina_legal, 0)` de su venta viva (igual que Camareros).
- Tiempo ocupada de una cuenta = minutos de `restaurant_orders.created_at` a `greatest(paid_at, max(delivered_at) de sus platos)`.
- Slug del reporte: `cocina`. Ruta `/reports/cocina`. Menú: `{ href: '/reports/cocina', label: 'Cocina' }`. `REPORT_ITEMS`: `{ slug: 'cocina', label: 'Cocina (tiempos, más vendidos, mesas)' }`. Solo con el módulo `restaurant` encendido.
- Corridas de la suite contra producción: siempre dentro de `begin … ` y terminan en `raise exception` (se revierten). El controlador corre la suite completa; el implementador hace corridas chicas con solo sus casos.

## Review Focus

- Una venta anulada y cobrada de nuevo (el pedido tiene dos ventas): cuenta una vez, la viva; un pedido cuya única venta está anulada no aparece. → R3.
- Un plato repartido entre dos estaciones (dos tickets): cuenta en cada estación en Tiempos, pero una sola vez en Más vendidos. → R1 y R3.
- Un ticket que todavía no está listo no entra en Tiempos (ni como 0 minutos). → R1.
- Un plato enviado a las 11:30 p. m. de RD cae en la hora 23, no en la 3 (UTC). → R2.
- Período sin datos: la RPC devuelve los cinco arreglos vacíos y la página muestra «No hay datos en este período.» en cada parte, no un error. → R5 y Task 3.

---

### Task 1: RPC `restaurante_reporte_cocina` y sus casos en la suite

**Files:**
- Create: `supabase/migrations/20261207220000_restaurante_reporte_cocina.sql`
- Modify: `supabase/tests/restaurante.sql` (encabezado: qué son los R*; casos R1–R6; conteo final de 43 a 49)

**Interfaces:**
- Produces: `public.restaurante_reporte_cocina(p_branch_id uuid, p_desde timestamptz, p_hasta timestamptz) returns jsonb` con esta forma exacta (claves en camelCase, números como numeric JSON):

```json
{
  "estaciones": [{ "stationId": "uuid|null", "nombre": "Cocina | Sin estación", "platos": 0, "promedioMin": 0.0, "maxMin": 0.0, "atrasados": 0 }],
  "horas":      [{ "hora": 0, "platos": 0, "promedioMin": 0.0 }],
  "platos":     [{ "productId": "uuid", "nombre": "products.name", "cantidad": 0, "vendido": 0.00 }],
  "opciones":   [{ "grupo": "Carne", "nombre": "Res", "cantidad": 0, "extra": 0.00 }],
  "mesas":      [{ "placeId": "uuid", "nombre": "Mesa 1", "zona": "Salón|null", "cuentas": 0, "platos": 0, "vendido": 0.00, "minutosPromedio": 0.0 }]
}
```

  - `estaciones`: una fila por estación (null = «Sin estación»), `platos` = tickets listos, `promedioMin`/`maxMin` redondeados a 1 decimal; orden por nombre.
  - `horas`: solo las horas con tickets, orden por `hora`.
  - `platos`: agrupado por `product_id`, orden `vendido desc, cantidad desc`.
  - `opciones`: de `restaurant_order_items.options` de esas mismas líneas (`groupName`, `name`, `priceDelta`): `cantidad` = suma de `sale_items.quantity`, `extra` = suma de `priceDelta * quantity`; orden `cantidad desc`.
  - `mesas`: cuentas con `place_id`, orden por `vendido desc`; `platos` = suma de cantidades de sus platos no anulados; `minutosPromedio` redondeado a 1 decimal.
  - Sin datos: los cinco arreglos vacíos (`[]`), nunca `null`.

- [ ] **Step 1: Escribir los casos que fallan (R1–R6) en `supabase/tests/restaurante.sql`**, con los datos de prueba de la empresa …f1a0 que ya usa la suite (pedidos, tickets y ventas creados ahí mismo; fechas fijas en el pasado para no chocar con otros casos):
  - **R1 tiempos por estación**: 3 tickets listos en «Cocina» de 5, 10 y 25 min, 1 en «Parrilla» de 8 min y 1 en Cocina sin listo. El de 5 min y el de Parrilla son el mismo plato armado (su opción va a Parrilla: dos tickets de un plato). `late_minutes` 20 → Cocina `platos 3, promedioMin 13.3, maxMin 25, atrasados 1`; Parrilla `platos 1, promedioMin 8`; el ticket sin listo no cuenta.
  - **R2 hora de RD**: un ticket con `sent_at` 23:30 RD (03:30 UTC del día siguiente) sale en `hora 23`.
  - **R3 más vendidos y opciones**: dos platos «Plato del día» con opciones Res (+50) y Chivo (+100), un refresco; un pedido con venta anulada y vuelta a cobrar (cuenta una vez) y otro con su única venta anulada (no cuenta). Esperado: cantidades y `vendido` = precio de la línea × cantidad; `opciones` Res `cantidad 1, extra 50`.
  - **R4 por mesa**: dos cuentas cobradas en «Mesa 1» de 30 y 50 min (una con un plato entregado después de cobrar: cuenta hasta la entrega) → `cuentas 2, minutosPromedio 40`, `vendido` = total − ITBIS − propina de cada venta viva.
  - **R5 filtros**: con `p_branch_id` de otra sucursal, todo vacío; con un período sin datos, los cinco arreglos son `[]`; el cajero de …f1b1 ve solo su sucursal (RLS).
  - **R6 permisos**: `anon` no puede ejecutarla (`has_function_privilege('anon', …, 'execute')` es falso) y otra empresa (…f2XX) no ve nada de …f1a0.

- [ ] **Step 2: Correr solo esos casos sin la migración y ver que fallan** (corrida chica por MCP `execute_sql`, `begin … raise exception`). Esperado: `FALLAN: R1 … function restaurante_reporte_cocina(...) does not exist` (y los demás).

- [ ] **Step 3: Escribir la migración** con la función, el comentario de cabecera (qué hace y por qué security invoker) y los grants de Global Constraints.

- [ ] **Step 4: Repetir la corrida chica con la migración delante.** Esperado: los seis R* pasan (`SUITE_RST_OK` con el conteo de la corrida chica).

- [ ] **Step 5: Commit**

```bash
git add supabase/migrations/20261207220000_restaurante_reporte_cocina.sql supabase/tests/restaurante.sql
git commit -m "Restaurante: reporte de cocina en la base (tiempos, mas vendidos, mesas)"
```

---

### Task 2: La tarjeta de Cocina deja de repetir las opciones

Hoy `_restaurante_enviar` ya pone cada opción de la estación en `ticket.parts` (`[nombre base, opción, opción…]`), y `ticket-cocina.tsx` además pinta todas las opciones unidas con « · ». Un ticket que solo lleva opciones de otra estación (`["Chivo"]`) necesita decir de qué plato es («Chivo — Plato del día», diseño base §8).

**Files:**
- Modify: `src/lib/restaurante.ts` (dos funciones nuevas)
- Modify: `src/components/restaurante/ticket-cocina.tsx:34,67-69`
- Test: `scripts/tests/restaurante.test.mjs`

**Interfaces:**
- Produces: `nombreBaseDelPlato(nombre: string, opciones: { name: string }[]): string` — quita el sufijo ` (A, B)` que pone `nombreDelPlato`, igual que el SQL de `_restaurante_enviar` (migración 20261201130000, líneas 103–109); si no lo tiene, devuelve `nombre`.
- Produces: `lineasDelTicket(parts: string[], item: { name: string; options: { name: string }[] }): { lineas: string[]; de: string | null }` — `lineas = parts`; `de` = nombre base cuando `parts[0]` no es el nombre base (ticket solo de opciones), si no `null`.

- [ ] **Step 1: Pruebas que fallan** en `scripts/tests/restaurante.test.mjs`:

```js
test('nombreBaseDelPlato quita las opciones del nombre', () => {
  assert.equal(nombreBaseDelPlato('Plato del día (Moro, Res)', [{ name: 'Moro' }, { name: 'Res' }]), 'Plato del día');
  assert.equal(nombreBaseDelPlato('Refresco', []), 'Refresco');
  assert.equal(nombreBaseDelPlato('Pollo (asado)', [{ name: 'Moro' }]), 'Pollo (asado)');
});
test('lineasDelTicket no repite opciones y dice de qué plato es una parte suelta', () => {
  const item = { name: 'Plato del día (Moro, Chivo)', options: [{ name: 'Moro' }, { name: 'Chivo' }] };
  assert.deepEqual(lineasDelTicket(['Plato del día', 'Moro'], item), { lineas: ['Plato del día', 'Moro'], de: null });
  assert.deepEqual(lineasDelTicket(['Chivo'], item), { lineas: ['Chivo'], de: 'Plato del día' });
  assert.deepEqual(lineasDelTicket(['Refresco'], { name: 'Refresco', options: [] }), { lineas: ['Refresco'], de: null });
});
```

- [ ] **Step 2:** `npm test` → falla porque las funciones no existen.
- [ ] **Step 3: Implementar** las dos funciones y en la tarjeta: pintar `lineas` como hoy (`2×` en la primera), quitar la línea de `opciones.join(' · ')`, y si `de` no es `null` pintar debajo `<div className="text-xl leading-snug text-muted-foreground">— {de}</div>`.
- [ ] **Step 4:** `npm test` y `npm run typecheck` → todo pasa.
- [ ] **Step 5: Commit** `git commit -m "Restaurante: la tarjeta de cocina no repite las opciones"`

---

### Task 3: Reporte «Cocina» en Reportes

**Files:**
- Create: `src/lib/restaurante-reportes.ts`, `src/hooks/use-reporte-cocina.ts`, `src/app/(app)/reports/cocina/page.tsx`
- Modify: `src/app/(app)/authed-layout.tsx` (menú de reportes junto a «Camareros»; la condición del slug con el módulo `restaurant`, línea ~381), `src/lib/modules.ts` (prefijo `/reports/cocina` → `restaurant`), `src/lib/permissions.ts` (`REPORT_ITEMS`, junto a `camareros`)
- Test: `scripts/tests/restaurante-reportes.test.mjs`

**Interfaces:**
- Consumes: la RPC de Task 1 y su forma jsonb.
- Produces: `type ReporteCocina = { estaciones: …; horas: …; platos: …; opciones: …; mesas: … }` (los campos de Task 1, ya como `number`/`string|null`); `deReporteCocina(raw: unknown): ReporteCocina` (convierte números que llegan como texto, y `null`/claves que falten → `[]`); `resumenDeTiempos(estaciones): { platos: number; promedioMin: number; atrasados: number }` (promedio ponderado por `platos`, 1 decimal; sin platos → `0`).
- Produces: `useReporteCocina(rango: DateRange | undefined, branchId: string | 'all' | null): { reporte: ReporteCocina | null; loading: boolean; error: string | null }` — mismos límites ISO que `use-pedidos-cobrados.ts`, `p_branch_id: branchId === 'all' ? null : branchId`, sin `branchId` no llama.

- [ ] **Step 1: Pruebas que fallan** en `scripts/tests/restaurante-reportes.test.mjs`:
  - `deReporteCocina(null)` → los cinco arreglos vacíos.
  - `deReporteCocina({ estaciones: [{ stationId: null, nombre: 'Sin estación', platos: '3', promedioMin: '13.3', maxMin: 25, atrasados: 1 }] })` → `platos === 3`, `promedioMin === 13.3`, y `horas`, `platos`, `opciones`, `mesas` vacíos.
  - `resumenDeTiempos([{ platos: 3, promedioMin: 10, atrasados: 1, … }, { platos: 1, promedioMin: 30, atrasados: 1, … }])` → `{ platos: 4, promedioMin: 15, atrasados: 2 }`; `resumenDeTiempos([])` → `{ platos: 0, promedioMin: 0, atrasados: 0 }`.
- [ ] **Step 2:** `npm test` → falla.
- [ ] **Step 3: Implementar** lib y hook.
- [ ] **Step 4: La página** `/reports/cocina`, como `reports/camareros/page.tsx` (`PageHeader` «Cocina» con `FiltroPeriodo` y `ExportButton`):
  - Tres tarjetas arriba: «Platos preparados», «Tiempo promedio» (`N min`), «Atrasados».
  - **Tiempos** (`CardTitle` «Tiempos de cocina»; descripción: «Desde que el plato se envía a cocina hasta que lo marcan listo. Atrasado = pasó del tiempo que pone la tarjeta en rojo.»): tabla por estación (Estación · Platos · Promedio · Más lento · Atrasados) y debajo tabla por hora (Hora `h:00 a. m./p. m.` · Platos · Promedio).
  - **Más vendidos** (descripción: «Platos cobrados en el período; las ventas anuladas no cuentan.»): tabla Plato · Cantidad · Vendido, y tabla de opciones Grupo · Opción · Veces · Extra cobrado.
  - **Por mesa** (descripción: «Vendido sin ITBIS ni propina legal. Tiempo ocupada: desde que se abrió la cuenta hasta que se cobró o se entregó el último plato.»): Mesa · Zona · Cuentas · Platos · Vendido · Tiempo promedio.
  - Cargando → `Loader2`; error → texto en rojo; cada parte vacía → «No hay datos en este período.»
  - `ExportButton` exporta la tabla de Más vendidos (`filename="cocina-mas-vendidos"`).
- [ ] **Step 5: Menú, módulo y permisos** con los valores de Global Constraints.
- [ ] **Step 6:** `npm test`, `npm run typecheck` → todo pasa.
- [ ] **Step 7: Commit** `git commit -m "Restaurante: reporte Cocina en Reportes"`

---

## Al terminar (controlador)

Revisión final de la rama, suite completa con la migración (se revierte), `apply_migration`, suite contra la base aplicada, advisors, prueba en la demo (pantalla de Cocina con un plato armado y el reporte con datos), `npm run build`, PR a `louisx2/SellAlleS-WEB` (lo fusiona Louis).
