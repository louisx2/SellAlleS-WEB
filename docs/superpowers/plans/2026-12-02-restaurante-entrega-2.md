# Restaurante · Entrega 2 (10 % de ley) — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** cobrar la propina legal del 10 % en los pedidos del restaurante, de punta a punta:
venta, cobro, recibo, 607, e-CF (E32/E31/E44 y la nota E34), quitarla con permiso, y reporte
de reparto, sin cambiar nada en las empresas que no la encienden.

**Architecture:**
- **La venta guarda la propina aparte:** `sales.propina_legal`. `subtotal` es siempre la base
  sin ITBIS ni propina, y `total = subtotal + itbis_amount + propina_legal`.
- **Un solo cálculo** puro en `src/lib/totales-venta.ts` (carrito y cobro), repetido en el e-CF
  (`supabase/functions/_shared/ecf/armar.ts`, Deno). `restaurante_vincular_venta` comprueba la
  propina en el servidor.
- **e-CF:** impuesto adicional **código `001` «Propina Legal», tasa 10**: `TablaImpuestoAdicional`
  en cada línea y `ImpuestosAdicionales` + `MontoImpuestoAdicional` en los totales; entra en
  `MontoTotal` y no en la base del ITBIS. No es la especificación oficial (salió de terceros), así
  que la Task 4 lo prueba en TesteCF **antes** de construir las pantallas.

**Tech Stack:** Next.js 14 (export estático), Supabase (Postgres, RLS, plpgsql, Edge Functions en
Deno), MSeller (e-CF), `node --test`.

**Spec:** `docs/superpowers/specs/2026-11-29-restaurante-design.md` §5.5 y §6, entrega 2
(aprobado por Louis el 2026-11-30). Base: `main` con la entrega 1 fusionada (046db28).

## Global Constraints

- **Worktree de la app:** `C:\Users\loui-\Desktop\SELLALLES WEB 2.1\.claude\worktrees\restaurant-module-orders-188403\SellAlleS-WEB`, rama `claude/restaurante-entrega-2` (sin upstream; nunca empujar a `main`).
- **Migraciones:** las aplico yo con `apply_migration` (MCP `732a3f20…`, project_id
  `qwpjclqinruhtxgkrxwr`; `mcp__supabase__*` es OTRO proyecto). Antes, verde en `begin … rollback`
  con la suite `supabase/tests/restaurante.sql`. LF. `set local lock_timeout = '5s'`. La suite
  bloquea `sales` mientras corre: una corrida por cambio, no en bucle.
- **`create_sale_with_items`:** se parte de la definición viva; la migración comprueba la huella
  `a0c2d022d65a4c045151adf7b50655f7` antes y la nueva después (patrón de
  `20261201140000_restaurante_cobro.sql`). Solo se le suma la columna `propina_legal`.
- **Objetos nuevos:** revoke a `public, anon, authenticated` antes de los grants; `search_path = public`.
- **Edge Functions** (`ecf-emitir` y las que impriman totales): se despliegan con
  `npx supabase functions deploy <slug> --project-ref qwpjclqinruhtxgkrxwr --yes` desde el
  worktree, **solo con el OK de Louis en el chat**, comparando antes `verify_jwt` de la versión viva.
- **Sin propina = igual que hoy:** con `propina_legal = 0` la venta, el recibo, el 607 y el JSON
  del e-CF salen idénticos a los de hoy (prueba explícita en cada tarea que los toca).
- **Tasa fija 10 %.** Se calcula sobre la base sin ITBIS; no lleva ITBIS.
- **Textos:** «Propina legal (10 %)», «Quitar el 10 %», «10 % incluido en el precio».
- Escribir archivos con Edit/Write, nunca con heredocs que expandan `$` ni `String.replace` con
  `$` en el reemplazo (ya colapsó `$$` en la entrega 1).

## Review Focus

1. **Venta normal sin pedido** que manda `propina_legal > 0` (navegador viejo o manipulado): la
   base la rechaza «La propina legal solo va en pedidos del restaurante.». → T2, caso D4.
2. **Precios con ITBIS y 10 % incluidos** y una línea exenta mezclada: los totales cuadran al
   centavo con el e-CF (no se rechaza por «no cuadra»). → T1, prueba mixta; T3, prueba
   `incluida` mixta.
3. **Anular la venta de un pedido con propina:** la nota E34 lleva la misma propina y la caja
   devuelve el total con propina. → T3, prueba E34; T9 en TesteCF.
4. **Quitar el 10 % sin permiso, o sin motivo**, o con el pedido ya cobrado: se rechaza. → T2, D5.
5. **Comisión del camarero y del vendedor:** no se calcula sobre la propina. → T8, pruebas de
   `baseComisionable` y `porCamarero`.

---

### Task 1: Cálculo de los totales con propina (`src/lib/totales-venta.ts`)

**Files:**
- Modify: `src/lib/totales-venta.ts`
- Modify: `src/lib/restaurante.ts` (`propinaAplica`), `src/lib/types.ts` (campos nuevos de abajo)
- Test: `scripts/tests/totales-venta.test.mjs`, `scripts/tests/restaurante.test.mjs`

**Interfaces:**
- Produces:
  - `PROPINA_TASA = 0.10`
  - `totalesConPropina(lineas: { bruto: number; itbis: boolean }[], o: { itbisIncluido: boolean; propinaIncluida: boolean }): { subtotal: number; itbisAmount: number; propinaLegal: number; total: number }` —
    `bruto` = precio cobrado × cantidad de la línea, tal como lo suma el carrito.
    - No incluida: igual que el carrito hoy (ITBIS sobre la suma gravada, incluido o no según
      `itbisIncluido`); `propinaLegal = centavos(subtotal × 0.10)`; `total = subtotal + itbis + propina`.
    - Incluida (solo con `itbisIncluido`): base gravada = `brutoGravado / 1.28`, base exenta =
      `brutoExento / 1.10`; `itbisAmount = centavos(baseGravada × 0.18)`;
      `propinaLegal = centavos((baseGravada + baseExenta) × 0.10)`;
      `total = centavos(brutoTotal)`; `subtotal = total − itbis − propina`.
    - `propinaIncluida && !itbisIncluido` → lanza `Error('El 10 % incluido exige precios con ITBIS incluido.')`.
  - En `types.ts`: `Sale.propinaLegal?: number`; `RestaurantSettings` suma `tipEnabled: boolean`,
    `tipOrderTypes: RestaurantOrderType[]`, `tipIncluded: boolean`; `RestaurantOrder` suma
    `tipWaived: boolean`, `tipWaivedReason?: string`; `Cart.propinaLegal?: { incluida: boolean }`.
  - En `restaurante.ts`: `propinaAplica(s: Pick<RestaurantSettings,'tipEnabled'|'tipOrderTypes'>, o: Pick<RestaurantOrder,'orderType'|'tipWaived'>): boolean`.

- [ ] **Step 1: Pruebas que fallan**

```js
test('propina encima de los precios', () => {
  assert.deepEqual(totalesConPropina([{ bruto: 350, itbis: true }], { itbisIncluido: false, propinaIncluida: false }),
    { subtotal: 350, itbisAmount: 63, propinaLegal: 35, total: 448 });
  assert.deepEqual(totalesConPropina([{ bruto: 350, itbis: true }, { bruto: 100, itbis: false }], { itbisIncluido: false, propinaIncluida: false }),
    { subtotal: 450, itbisAmount: 63, propinaLegal: 45, total: 558 });
  assert.deepEqual(totalesConPropina([{ bruto: 333.33, itbis: true }], { itbisIncluido: false, propinaIncluida: false }),
    { subtotal: 333.33, itbisAmount: 60, propinaLegal: 33.33, total: 426.66 });
});
test('ITBIS y 10 % incluidos en el precio', () => {
  assert.deepEqual(totalesConPropina([{ bruto: 448, itbis: true }], { itbisIncluido: true, propinaIncluida: true }),
    { subtotal: 350, itbisAmount: 63, propinaLegal: 35, total: 448 });
  assert.deepEqual(totalesConPropina([{ bruto: 448, itbis: true }, { bruto: 110, itbis: false }], { itbisIncluido: true, propinaIncluida: true }),
    { subtotal: 450, itbisAmount: 63, propinaLegal: 45, total: 558 });
  assert.throws(() => totalesConPropina([{ bruto: 100, itbis: true }], { itbisIncluido: false, propinaIncluida: true }), /ITBIS incluido/);
});
test('propinaAplica', () => {
  const s = { tipEnabled: true, tipOrderTypes: ['table'] };
  assert.equal(propinaAplica(s, { orderType: 'table', tipWaived: false }), true);
  assert.equal(propinaAplica(s, { orderType: 'counter', tipWaived: false }), false);
  assert.equal(propinaAplica(s, { orderType: 'table', tipWaived: true }), false);
  assert.equal(propinaAplica({ ...s, tipEnabled: false }, { orderType: 'table', tipWaived: false }), false);
});
```

- [ ] **Step 2:** `npm test` → fallan.
- [ ] **Step 3:** Escribir lo de Interfaces. `totalesDeLaVenta` no cambia.
- [ ] **Step 4:** `npm test` y `npm run typecheck` verdes.
- [ ] **Step 5:** Commit `Restaurante: cálculo de la propina legal`.

---

### Task 2: Migración de la propina (ajustes, pedido, venta y validación)

**Files:**
- Create: `supabase/migrations/20261202120000_restaurante_propina.sql`
- Modify: `supabase/tests/restaurante.sql` (casos D*)

**Interfaces:**
- Produces (SQL):
  - `restaurant_settings`: `tip_enabled boolean not null default false`,
    `tip_order_types text[] not null default '{table}'` (mismo check que `order_types`),
    `tip_included boolean not null default false`.
  - `restaurant_orders`: `tip_waived boolean not null default false`, `tip_waived_by uuid` (sin FK:
    `opened_by` ya apunta a `profiles`), `tip_waived_at timestamptz`, `tip_waived_reason text`.
  - `sales`: `propina_legal numeric(12,2) not null default 0 check (propina_legal >= 0)`.
  - `create_sale_with_items`: guarda `coalesce((p_sale->>'propina_legal')::numeric, 0)`; nada más.
  - `restaurante_vincular_venta`: antes del `return` de «sin pedido», si `propina_legal > 0` →
    «La propina legal solo va en pedidos del restaurante.». Con pedido: si aplica (ajuste
    encendido, tipo en `tip_order_types`, no `tip_waived`) exige
    `abs(propina_legal − round(subtotal × 0.10, 2)) <= 0.01`; si no aplica exige `propina_legal = 0`;
    en los dos casos exige `abs(total − (subtotal + itbis_amount + propina_legal)) <= 0.01`. Mensaje:
    «El 10 % de ley del pedido #% no cuadra. Vuelve a abrir el cobro desde Pedidos.».
  - `restaurante_quitar_propina(p_order_id uuid, p_reason text) returns void` y
    `restaurante_poner_propina(p_order_id uuid) returns void`: `_restaurante_alcance` y luego permiso
    `restaurant-tip` `edit`; solo pedido `open`; quitar exige motivo («Escribe el motivo.»); guardan
    quién y cuándo.

- [ ] **Step 1: Casos de la suite:**
  - **D1** con el 10 % encendido para Mesa, una venta del pedido con `subtotal 350, itbis 63, propina 35, total 448` lo cobra y la venta guarda `propina_legal = 35`.
  - **D2** la misma venta con `propina 0` falla con «no cuadra»; con `propina 40` también.
  - **D3** pedido de Mostrador (tipo fuera de `tip_order_types`) con propina > 0 falla; con 0 cobra.
  - **D4** venta normal sin pedido con `propina_legal 10` falla con «solo va en pedidos del restaurante»; sin la clave sale igual que en C6.
  - **D5** quitar el 10 % sin `restaurant-tip` falla; sin motivo falla; con permiso y motivo queda `tip_waived` y la venta con propina 0 cobra; quitarlo de un pedido cobrado falla.
  - **D6** huellas: `create_sale_with_items` con la huella nueva; grants iguales.
- [ ] **Step 2:** suite con las migraciones de la entrega 1 ya vivas → falla en D1.
- [ ] **Step 3:** Escribir la migración.
- [ ] **Step 4:** `begin; <migración> <suite> rollback;` → B*, P*, C*, D* ok; huella viva sigue `a0c2d022…`.
- [ ] **Step 5:** Commit `Restaurante: propina legal en la venta y en el pedido`.

---

### Task 3: e-CF con la propina (`armar.ts`, `datos.ts`)

**Files:**
- Modify: `supabase/functions/_shared/ecf/armar.ts`, `supabase/functions/_shared/ecf/datos.ts`
  (y quien lea la venta para el e-CF en `emitir.ts`, para traer `propina_legal`)
- Test: `scripts/tests/ecf-armar.test.mjs` (y `ecf-emitir.test.mjs` si arma los datos ahí)

**Interfaces:**
- Consumes: T1 (misma regla de cálculo; Deno no puede importar `src/`, se repite con comentario
  «si cambias una, cambia la otra»).
- Produces: `DatosEcf.propinaLegal?: number` y `DatosEcf.propinaIncluida?: boolean`. Con
  propina > 0:
  - cada línea suma, entre `PrecioUnitarioItem` y `MontoItem`:
    `TablaImpuestoAdicional: { ImpuestoAdicional: [{ TipoImpuesto: '001' }] }`;
  - con `propinaIncluida`, el `PrecioUnitarioItem` y el `MontoItem` de cada línea salen **sin** la
    parte de la propina (gravada × 1.18/1.28, exenta ÷ 1.10), para que la base y el ITBIS salgan
    como en T1;
  - `Totales` suma, antes de `MontoTotal`: `MontoImpuestoAdicional: propina` e
    `ImpuestosAdicionales: { ImpuestoAdicional: [{ TipoImpuesto: '001', TasaImpuestoAdicional: 10, OtrosImpuestosAdicionales: propina }] }`;
  - `MontoTotal` incluye la propina; el cuadre contra `totalGuardado` también.
  - En la nota E34 sin líneas propias (anulación total), `datos.ts` pasa la `propina_legal` de la
    venta original. Con líneas propias (recuperación de motos) no hay propina.

- [ ] **Step 1: Pruebas que fallan** en `ecf-armar.test.mjs`:
  - sin propina, el JSON es **idéntico** (`deepEqual`) al de hoy para los casos que ya existen;
  - E32 de 1 línea gravada 350 + propina 35: la línea trae `TablaImpuestoAdicional` con `'001'`,
    `Totales.MontoImpuestoAdicional = 35`, `ImpuestosAdicionales.ImpuestoAdicional[0]` =
    `{ TipoImpuesto: '001', TasaImpuestoAdicional: 10, OtrosImpuestosAdicionales: 35 }`,
    `MontoTotal = 448`, y el orden de claves de `Totales` termina en `…TotalITBIS1, MontoImpuestoAdicional, ImpuestosAdicionales, MontoTotal`;
  - incluida (ITBIS y 10 %): línea 448 gravada → `PrecioUnitarioItem 413`, `MontoTotal 448`, ITBIS 63;
  - mixta incluida (448 gravada + 110 exenta) cuadra con `totalGuardado 558`;
  - E34 de anulación con la propina de la venta: mismos impuestos adicionales y `MontoTotal` igual al de la venta.
- [ ] **Step 2:** `npm test` → fallan.
- [ ] **Step 3:** Escribir los cambios.
- [ ] **Step 4:** `npm test` y `npm run typecheck` verdes.
- [ ] **Step 5:** Commit `Restaurante: e-CF con la propina legal (impuesto adicional 001)`.

---

### Task 4: COMPUERTA — probar el formato en TesteCF antes de seguir

Necesita lo de T2 aplicado y `ecf-emitir` desplegada con T3. **Pedir a Louis en el chat el OK
para las dos cosas** (aplicar la migración de T2 — sin pedidos con propina no cambia nada — y
desplegar `ecf-emitir`, que sin propina arma el mismo JSON que hoy, probado en T3).

- [ ] **Step 1:** Con el OK: aplicar `20261202120000_restaurante_propina.sql`; comprobar huellas.
- [ ] **Step 2:** Comparar `verify_jwt` de `ecf-emitir` viva; desplegar; ver la versión nueva.
- [ ] **Step 3:** En la demo (TesteCF), por SQL como el admin de la demo: encender el 10 % para Mesa,
  abrir un pedido en mesa, un plato, y cobrarlo con `create_sale_with_items` con propina; emitir.
- [ ] **Step 4:** Mirar la respuesta de MSeller/DGII: **aceptado** → seguir. **Rechazado** → anotar
  el código y el mensaje, ajustar `armar.ts` (nombres, orden, tasa `10` vs `10.00`) y reintentar
  como máximo 3 veces; si sigue rechazado, **parar y preguntar a Louis** (consultar a MSeller).
- [ ] **Step 5:** Anular esa venta y emitir su E34; mismo criterio.
- [ ] **Step 6:** Commit de los ajustes si los hubo; anotar en el PR el eNCF aceptado.

---

### Task 5: Cobro: carrito, cobrar el pedido y guardar la venta

**Files:**
- Modify: `src/context/cart-provider.tsx` (si `activeCart.propinaLegal`, los totales salen de
  `totalesConPropina`; `createSale` pasa `propinaLegal`), `src/context/sales-provider.tsx`
  (`p_sale.propina_legal`), `src/lib/supabase/mappers.ts` (`saleToRow`/`rowToSale`),
  `src/components/restaurante/cobrar.ts` (abre el carrito con `propinaLegal: { incluida }` cuando
  `propinaAplica`), `src/context/cart-provider.tsx` `openRestaurantCart(items, orderId, customer?, propina?)`,
  `src/components/pos/checkout-dialog.tsx` (línea «Propina legal (10 %)» en el resumen y el total)

- [ ] **Step 1:** Prueba en `scripts/tests/checkout-reinicio.test.mjs` o una nueva
  `scripts/tests/propina-carrito.test.mjs` sobre la función pura que use el carrito: un carrito sin
  `propinaLegal` da los mismos totales que hoy.
- [ ] **Step 2:** Escribir los cambios; el pago exento (E44) también suma la propina sobre la base.
  Si `totalesConPropina` lanza (10 % incluido en una sucursal sin ITBIS incluido),
  `abrirCobroDelPedido` devuelve `{ ok: false, error }` con ese mensaje y no abre el carrito.
- [ ] **Step 3:** `npm test`, `npm run typecheck`, `npm run build` verdes.
- [ ] **Step 4:** Commit `Restaurante: cobrar el pedido con el 10 % de ley`.

---

### Task 6: Configuración y pantalla del pedido

**Files:**
- Modify: `src/components/restaurante/config/formas-tab.tsx` (casilla «Cobrar el 10 % de ley»,
  tipos de pedido a los que aplica, «10 % incluido en el precio» desactivado y con explicación si la
  sucursal no tiene ITBIS incluido), `src/hooks/use-restaurante.ts` + mappers (campos nuevos),
  `src/app/(app)/restaurante/pedido/pedido-client.tsx` (la cuenta muestra Subtotal, ITBIS, Propina
  legal y Total con `totalesConPropina`; «Quitar el 10 %» / «Poner el 10 %» con permiso y motivo),
  `src/lib/restaurante-api.ts` (`quitarPropina`, `ponerPropina`), `src/lib/permissions.ts`
  (recurso `restaurant-tip`, `actions: ['edit']`, label «Restaurante: quitar el 10 % de ley»,
  `RESOURCE_MODULE` → `restaurant`), `src/lib/types.ts` (`PermissionResource`)

- [ ] **Step 1:** Escribir los cambios. Con el 10 % apagado la cuenta muestra Subtotal, ITBIS y
  Total (arregla de paso que hoy el total de la cuenta no incluye el ITBIS).
- [ ] **Step 2:** `npm run typecheck`, `npm run build` verdes.
- [ ] **Step 3:** Commit `Restaurante: configurar y quitar el 10 % de ley`.

---

### Task 7: Documentos de la venta y 607

**Files:**
- Modify: `src/components/pos/receipt-content.tsx` (línea «Propina legal (10 %)» si > 0), el
  detalle de la venta en Movimientos, y toda Edge Function que imprima los totales de una venta
  (buscar `itbis_amount` en `supabase/functions/` — `send-sale-receipt`, `receipt-link`,
  `_shared/documentos.ts` —; si alguna lo imprime, sumar la línea).
- Modify: `src/lib/dgii-607.ts` (columna 16 = `fmtAmount(sale.propinaLegal ?? 0)`)
- Test: `scripts/tests/documentos-venta.test.mjs` / `documentos-edge.test.mjs` si cubren totales;
  prueba nueva del 607 en la prueba que ya exista para `dgii-607.ts` (o `scripts/tests/dgii-607.test.mjs`).

- [ ] **Step 1: Pruebas que fallan:** una venta con `propinaLegal 35` da `'35.00'` en la columna 16;
  sin propina, `'0.00'` como hoy.
- [ ] **Step 2:** Escribir los cambios.
- [ ] **Step 3:** `npm test`, `npm run typecheck`, `npm run build` verdes.
- [ ] **Step 4:** Commit `Restaurante: propina legal en recibos y 607`.

---

### Task 8: Comisiones y reporte de reparto

**Files:**
- Modify: `src/lib/comisiones.ts` (`baseComisionable`: `total − itbisAmount − (propinaLegal ?? 0)`),
  `src/lib/restaurante.ts` (`porCamarero` con la misma base; `repartoDePropina`), páginas que pasan
  las ventas a esas funciones (que lean `propina_legal`)
- Create: `src/app/(app)/reports/propina-legal/page.tsx`; registrar como los reportes del
  restaurante (`ROUTE_MODULE`, `REPORT_ITEMS`, menú) con el título «Propina legal (10 %)»
- Modify: `src/app/(app)/reports/taxes/page.tsx` y `sales-summary/page.tsx`: línea «Propina legal»
  aparte (no se mezcla con ventas sin ITBIS)
- Modify: `src/lib/ganancia-realizada.ts` (y su prueba) si toma el ingreso de `sale.total`: la
  propina no es ingreso del negocio, se resta. Si la ganancia sale de las líneas (precio − costo),
  no cambia; dejarlo dicho en el informe.
- Test: `scripts/tests/comisiones.test.mjs`, `scripts/tests/restaurante.test.mjs`

**Interfaces:**
- Produces: `repartoDePropina(pedidos: { staffId: string | null; propina: number; cancelled: boolean }[]): { staffId: string | null; pedidos: number; propina: number }[]` — sin anuladas; ordenado por propina de mayor a menor.

- [ ] **Step 1: Pruebas que fallan:** `baseComisionable({ total: 448, itbisAmount: 63, propinaLegal: 35 }) === 350`;
  sin `propinaLegal`, igual que hoy; `porCamarero` con una venta de 448/63/35 al 5 % da
  `vendido 350, comision 17.5`; `repartoDePropina` de dos pedidos de Juan (35 y 30) y uno anulado
  (40) → `{ pedidos: 2, propina: 65 }`.
- [ ] **Step 2:** Escribir los cambios (período y sucursal como el reporte de camareros; `fetchAllRows`).
- [ ] **Step 3:** `npm test`, `npm run typecheck`, `npm run build` verdes.
- [ ] **Step 4:** Commit `Restaurante: comisiones sin la propina y reporte de reparto`.

---

### Task 9: Cierre: verificación, despliegue y prueba en la demo

- [ ] **Step 1:** `npm test`, `npm run typecheck`, `npm run build` verdes; suite SQL verde
  (una corrida).
- [ ] **Step 2:** Push de la rama y PR a `main` en borrador.
- [ ] **Step 3:** Con el OK de Louis, desplegar las Edge Functions que cambiaron en T7.
- [ ] **Step 4:** En la demo con el navegador (Louis inicia sesión): encender el 10 % para Mesa;
  pedido en mesa → la cuenta muestra Subtotal/ITBIS/10 %/Total → cobrar (e-CF en TesteCF) →
  recibo con la línea → quitar el 10 % en otro pedido con motivo → reporte de reparto → 607 del día.
- [ ] **Step 5:** PR listo para revisión. Lo fusiona Louis. La demo queda configurada.
