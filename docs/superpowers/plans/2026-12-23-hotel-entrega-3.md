# Hotel · Entrega 3 (Restaurante a la habitación) — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** los pedidos del Restaurante se cargan a la habitación y el huésped paga todo en una sola
factura, con el 10 % de ley solo en lo que lo lleva. Hay servicio al cuarto, un ajuste del 10 %
sobre la habitación, y los reportes del Restaurante, Ganancias y Comisiones cuadran.

**Architecture:**
- **Dos partes, dos PR.** **A**: el 10 % por línea y el ajuste del 10 % sobre la habitación.
  **B**: cargar pedidos a la habitación. A sirve sola; B se construye cuando A esté fusionada.
- **La primera tarea con riesgo es la DGII.** La Task A2 manda facturas mixtas a TesteCF antes de
  construir lo demás. Si no las acepta, se para y se le dan opciones a Louis.
- **`sale_items.propina`** (`no`, `aparte`, `incluida`; null = «como antes»). La escribe la base al
  vincular la venta del hotel, no el navegador. Una venta sin ese dato se calcula igual que hoy.
- **`create_sale_with_items` no cambia.** Ya guarda `restaurant_item_id` y `hotel_stay_id`; el
  enlace y las comprobaciones van en `hotel_vincular_venta`.
- **El pedido se queda donde está.** `restaurant_orders` gana el estado `room_charged`, el tipo
  `room` y `hotel_stay_id`. La cuenta de la habitación lee sus platos en vivo, no los copia.
- **Reparto guardado.** `restaurant_room_sales` guarda cuánto de una factura de habitación es de
  cada pedido (y cuánto se devolvió). Lo escribe la base una vez y lo leen todos los reportes.

**Tech Stack:** Next.js 14 (export estático), Supabase (Postgres, RLS, plpgsql, Realtime), Edge
Function `ecf-emitir` (Deno), `node --test`.

**Spec:** `docs/superpowers/specs/2026-12-15-hotel-design.md`, aprobado por Louis el 2026-12-15:
§5.7 completo, §5.1 (ajuste del 10 % sobre la habitación), §5.5, §5.10 (Ganancias y Comisiones),
§6 punto 3 y §8. Fuera de esta entrega: el enlace del cliente, fotos y ocupación (4).

## Global Constraints

- **Dónde va el código.** Worktree `…/modulo-hotel-a89eed/SellAlleS-WEB`. Parte A en
  `claude/hotel-entrega-3`, desde `main` 76d0ce4 (trae este plan). Parte B en
  `claude/hotel-entrega-3b`, desde `main` con A fusionada. No se toca el checkout principal ni los
  otros worktrees.
- **Migraciones.**
  - Solo por `apply_migration` del MCP `732a3f20…` (project_id `qwpjclqinruhtxgkrxwr`), con el OK
    de Louis y antes de fusionar. Nunca `mcp__supabase__*` ni `supabase db push`.
  - Antes, verdes en `begin … rollback` con `correr-suite.sh`. Empiezan con
    `set local lock_timeout = '5s'`. Finales de línea LF. Huella con `correr-huella.sh`.
- **Funciones vivas que se rehacen.** Se parte de `pg_get_functiondef`. La migración comprueba su
  md5 antes de reemplazarla y se detiene si no coincide. Las huellas se vuelven a sacar en el Step 1
  de cada tarea. `create_sale_with_items` (`242383f3…`) y `annul_sale` no se tocan: su huella es la
  misma al final.
- **Orden de los candados** (quien toque pedidos y estadía lo sigue): candado de mesas de la sucursal
  (`restaurant_orders:…`) → pedidos por id → candado de recetas → estadía. Nunca estadía antes que
  pedido.
- **Objetos nuevos.** `revoke all … from public, anon, authenticated`, y luego grants explícitos a
  `authenticated` y `service_role`. `set search_path = public`. Las `_…` y las de trigger, sin
  `execute` para nadie. `anon` no recibe nada.
- **Embeds de PostgREST.** Una sola FK entre el mismo par de tablas. Ninguna tabla nueva tiene como
  clave primaria (ni restricción única) dos columnas FK: `restaurant_room_sales` lleva `id` propio y
  un **índice** único. Si no, `restaurant_orders → sales` quedaría ambiguo y fallarían Pedidos y
  Cocina de todos los restaurantes.
- **Edge Functions.** `ecf-emitir` se despliega solo con el OK explícito de Louis, y **después** de
  la migración que crea `sale_items.propina`: la pide por nombre, y sin la columna no saldría ningún
  e-CF de ninguna empresa.
- **Módulo apagado = nada cambia:** venta, POS, recibo, 607, e-CF y Restaurante idénticos. Las
  suites `restaurante`, `devoluciones`, `recetas`, `servicios` y `motos_venta` pasan sin tocarlas.
- **Todo cobro pasa por la venta normal.** Ningún pedido cargado se borra ni se esconde: o se paga,
  o vuelve al Restaurante, o queda en «Anulaciones de Hotel» al cerrar sin pagar.
- **Formatos.** Hora `America/Santo_Domingo`. Dinero a 2 decimales. `<select>` nativo en diálogos.
- **Palabras que ve la gente:**
  - «Cargar a habitación», «Cargado a la habitación 102», «Regresar al Restaurante».
  - «Habitación» (tipo de pedido), «Hab. 102» (cocina), «No acepta cargos».
  - «10 % de ley en la habitación»: «No se cobra», «Se suma al precio», «Ya va en el precio».
  - A quien firma los e-CF se le dice «el proveedor de firmas».
- **Datos del huésped.** El Restaurante ve número de habitación y nombre, nada más. La cocina ve
  solo la habitación.
- **Demo.** Se prueba en la sucursal «Hotel Prueba» (`1e02a297…`). Hotel y sus ajustes se encienden
  solo durante la prueba, con el OK de Louis. No se toca Principal ni lo de Baco: el menú, los
  ajustes y los pedidos del Restaurante para la prueba son los de «Hotel Prueba».
- **Commits** terminan con `Co-Authored-By: Claude Opus 5.6 <noreply@anthropic.com>`. Cada PR va a
  `main` y lo fusiona Louis, o yo si él lo dice.

**Llamadas de este plan (no están en el diseño, o lo concretan):**
- **Cuándo se usa la regla nueva.** Solo si alguna línea trae `propina`. Con todas las líneas en el
  mismo modo da, al centavo, lo mismo que la de hoy.
- **Qué ventas guardan el dato.** Las de una estadía o de un depósito donde al menos una línea lleva
  el 10 %. Las demás, también las del Restaurante, siguen en null.
- **Un artículo suelto** agregado en el POS a la cuenta de una habitación no lleva el 10 %.
- **El ajuste manda el día del cobro**, no el día de la entrada (como en el Restaurante).
- **Servicio al cuarto.** El pedido nace abierto y pegado a la habitación. Se carga con «Cargar a la
  habitación 102» o se cobra normal, si el huésped paga ahí mismo. Mientras está abierto no suma en
  la cuenta; recepción ve «Pedido #12 abierto» en la cuenta y al dar salida, sin trancar la salida.
- **Lo retenido espera.** Al cargar se manda a cocina lo pendiente; lo que el camarero retuvo sigue
  retenido y se manda desde el pedido, igual que al cobrar.
- **Regresar con la mesa ocupada.** El pedido vuelve abierto y sin mesa; el camarero lo pone donde
  toque. No se tranca.
- **Cobrar una parte.** Un pedido va entero: se marca o no se marca.
- **Anular el último plato** de un pedido cargado sin nada cobrado lo deja cancelado. Si ya tenía
  partes cobradas, queda cobrado.
- **El 10 % de un pedido cargado** no se quita desde recepción: se regresa, se quita con motivo y se
  vuelve a cargar.
- **Existencias.** Lo cargado y sin cobrar aparta existencias como un pedido abierto, pero solo con el
  huésped en casa (si se va sin pagar, ya se consumió y no aparta para siempre). Al cobrar la
  habitación, un plato sin existencia suficiente no tranca la salida (como los productos de Hotel).
- **Cargado y ya entregado.** Sale de los activos y queda en «Cargados a habitaciones», plegado, por 30
  días: desde ahí, o desde la cuenta, se regresa si era otra habitación.
- **Estadía con pedidos.** No se anula hasta regresarlos. Al cambiar de habitación, van con ella.
- **Quién puede.** Cargar, regresar y abrir para una habitación: `restaurant` editar (abrir:
  crear). «No acepta cargos»: `hotel` editar.
- **Reporte Propina legal.** Los pedidos salen por camarero, sin noches. Debajo, una línea dice
  cuánto del 10 % se cobró por habitaciones, para que cuadre con lo facturado.

## Review Focus

1. Un camarero anula un plato, o le devuelven uno, justo mientras recepción cobra: la venta no entra
   con platos que ya no están, y ninguna de las dos pantallas se queda trancada (B2, B3).
2. Dos cajas cobran la misma habitación, o una la habitación y otra el pedido: una sola venta, y un
   solo NCF gastado (B2).
3. Una factura mixta con exentos, régimen especial (E44) o descuento de cliente: el 10 % sale de la
   base correcta y las cuatro cuentas (app, base, e-CF, recibo) coinciden al centavo (A1, A3).
4. Devolver por partes una factura mixta hasta dejarla en cero: la suma de las notas es la factura,
   también el 10 % (A3, B3).
5. Una factura con dos pedidos de camareros distintos, uno con comisión y otro sin ella: cada quien
   cobra lo suyo y el vendedor de la habitación no pierde ni duplica (B3, B6).

---

# Parte A — El 10 % por línea y sobre la habitación

### Task A1: La regla del 10 % por línea, en los tres sitios

**Files:**
- Modify: `src/lib/totales-venta.ts`, `src/lib/types.ts` (`CartItem.propina`)
- Modify: `supabase/functions/_shared/ecf/armar.ts`, `supabase/functions/_shared/ecf/datos.ts`,
  `supabase/functions/ecf-emitir/index.ts`
- Create: `supabase/migrations/20261226100000_propina_por_linea.sql`,
  `supabase/tests/propina_por_linea.sql`, `scripts/tests/fixtures/propina-por-linea.json`
- Test: `scripts/tests/totales-venta.test.mjs`, `scripts/tests/ecf-armar.test.mjs`

**Interfaces:**
- Produces (TS):
  - `type PropinaDeLinea = 'no' | 'aparte' | 'incluida'` en `types.ts`; `CartItem.propina?` y
    `LineaDelCarrito.propina?` de ese tipo.
  - `totalesPorLinea(lineas: LineaDelCarrito[], o: { itbisIncluido: boolean }): TotalesConPropina`.
  - `totalesDelCarrito` y `totalesDeCobro` la usan si alguna línea trae `propina` (sin ella = `no`).
  - `propinaSinDesglosar(ajustes, lineas?)`: también true con una línea `incluida` y precios sin
    ITBIS.
- Produces (e-CF): `LineaEcf.propina?: 'no' | 'aparte' | 'incluida'`; `lineasDesdeItems` la copia
  de `sale_items.propina`; las líneas de una nota la copian de `credit_notes.items[].propina`.
- Produces (SQL): `sale_items.propina text null`, `check (propina in ('no','aparte','incluida'))`.
  `_totales_nota(p_lineas, p_itbis_incluido, p_con_propina, p_propina_incluida)`, misma firma: si
  alguna línea del jsonb trae `propina`, usa la regla por línea y no mira los dos últimos.

**La regla** (`g` gravado, `e` exento; N = no, A = aparte, I = incluida; sumas sin redondear):

```
con ITBIS incluido:  itbis = c( (gN+gA)·0.18/1.18 + gI/1.28·0.18 )     baseA = gA/1.18 + eA
con ITBIS aparte:    itbis = c( (gN+gA)·0.18 )     baseA = gA + eA     (I no se admite: error)
baseI = gI/1.28 + eI/1.10
propina = diez(baseA) + diez(baseI)      diez(b) = floor((centavos(b)+5)/10)/100, la de hoy
total   = c(bruto)  [incluido]  o  c(bruto+itbis)  [aparte]   … + diez(baseA)
subtotal = total − itbis − propina
```

Todas las líneas en el mismo modo → `totalesConPropina` (A o I) o la cuenta sin propina (N) de hoy.

- [ ] **Step 1: Casos compartidos.** `propina-por-linea.json` con, al menos, estos; los leen las dos
  pruebas de Node, y `propina_por_linea.sql` repite los mismos números:

| Caso | ITBIS | Líneas (bruto, modo; gravadas salvo «ex») | subtotal | itbis | propina | total |
|---|---|---|---|---|---|---|
| Diseño §5.7 | aparte | 3600 no · 850 aparte · 400 aparte | 4850.00 | 873.00 | 125.00 | 5848.00 |
| Plato incluido | incluido | 3600 no · 500 incluida | 3441.47 | 619.47 | 39.06 | 4100.00 |
| Los tres modos | incluido | 3600 aparte · 500 incluida · 100 no | 3526.22 | 634.72 | 344.15 | 4505.09 |
| Con exento | incluido | 3600 no · 850 aparte · 220 incluida ex | 3971.19 | 678.81 | 92.03 | 4742.03 |
| E44 | aparte | 3600 no ex · 850 aparte ex | 4450.00 | 0.00 | 85.00 | 4535.00 |

- [ ] **Step 2: Pruebas que fallan.** En `totales-venta.test.mjs` y `ecf-armar.test.mjs`:
  - cada caso de la tabla;
  - 200 combinaciones al azar con semilla fija: todas `aparte`, todas `incluida` y todas `no` dan
    exactamente lo de hoy; en mixtas, `subtotal + itbis + propina = total`;
  - `incluida` con ITBIS aparte lanza «El 10 % incluido exige precios con ITBIS incluido.»;
  - `armarEcf` mixto: `TablaImpuestoAdicional` va **solo** en las líneas con 10 %; la línea
    `incluida` lleva `PrecioUnitarioItem` sin el 10 % y las demás su precio tal cual;
    `MontoGravadoTotal + MontoExento + TotalITBIS + MontoImpuestoAdicional = MontoTotal`;
  - sin `propina` en las líneas, el JSON de hoy sale idéntico (las pruebas actuales no se tocan).

  Run: `npm test` → fallan las nuevas, pasan las 919 de antes.
- [ ] **Step 3: TS y e-CF.** `totalesPorLinea` en `totales-venta.ts` y su copia en `armar.ts` (el
  comentario de «si cambias una, cambia la otra» nombra ya los tres sitios). `ecf-emitir` pide
  `propina` en su `select` de `sale_items`. Run: `npm test` → verde.
- [ ] **Step 4: Migración.** Comprueba las huellas de `_totales_nota` (`b748f4b0…`) y agrega:
  - la columna y su `check`;
  - `_totales_nota` con la regla por línea;
  - `trg_sale_items_propina`, antes de insertar o cambiar `propina`: con valor, solo se acepta si
    `sellalles.vendiendo = 'on'`; si no, «El 10 % de cada línea lo pone la venta.».
- [ ] **Step 5: `propina_por_linea.sql`** (se deshace sola): la tabla del Step 1 contra
  `_totales_nota`; las cuatro llamadas de siempre dan lo mismo que antes de la migración; un insert
  directo con `propina` se rechaza y uno sin ella entra. Run: `correr-suite.sh` de esta suite y de
  `devoluciones` → verdes.
- [ ] **Step 6: Commit** `feat(hotel): el 10 % de ley por línea, en la app, el e-CF y la base`.

### Task A2: Factura mixta en TesteCF (puerta)

**Files:** Create: `.superpowers/sdd/2026-12-23-hotel-entrega-3/testecf.md` (sin versionar).

**Consumes:** A1 completa y revisada. **Pide el OK de Louis**, en una sola pregunta, para: aplicar
`20261226100000`, desplegar `ecf-emitir` y crear 3 ventas de prueba (con su nota) en «Hotel Prueba».

- [ ] **Step 1:** aplicar la migración; huella igual a la esperada; `get_advisors` sin avisos nuevos.
- [ ] **Step 2:** desplegar `ecf-emitir` y comprobar que una venta normal de la demo sale aceptada
  como siempre.
- [ ] **Step 3:** crear por SQL las 3 facturas: cada una en una transacción, con
  `create_sale_with_items` y las líneas de la tabla, y antes de cerrar la transacción se les pone
  `sale_items.propina`, `propina_legal`, `subtotal`, `itbis_amount` y `total` de la regla:
  1. E32 «Diseño §5.7» (ITBIS aparte);
  2. E32 «Los tres modos» (ITBIS incluido);
  3. E31 a un cliente de la demo con RNC, caso «Con exento».
- [ ] **Step 4:** emitirlas y esperar el estado final de la DGII, no el «recibido».
  Expected: las tres **aceptadas**, sin observaciones de propina ni de montos.
- [ ] **Step 5:** anular la 1 y comprobar su E34 aceptada.
- [ ] **Step 6: Si algo sale rechazado:** se corrige solo si el mensaje dice qué campo está mal
  (orden, nombre, decimales) y se repite. Si la DGII no admite el 10 % en unas líneas y en otras no,
  **se para aquí** y se le presentan a Louis dos opciones con su costo: dos facturas (habitación y
  comida), o el 10 % solo en facturas donde todo lo lleva.
- [ ] **Step 7:** anotar los e-NCF, los JSON enviados y las respuestas en `testecf.md`.

### Task A3: Hotel cobra y devuelve con el 10 % (base)

**Files:**
- Create: `supabase/migrations/20261226110000_hotel_propina.sql`
- Modify: `supabase/tests/hotel.sql`, `supabase/tests/devoluciones.sql` (casos nuevos al final)

**Interfaces:**
- Produces:
  - `hotel_settings.tip_mode text not null default 'none' check (tip_mode in ('none','aparte','incluida'))`.
  - Cada línea de `_hotel_pendiente`, `hotel_preparar_cobro` y `hotel_preparar_deposito` trae
    `"propina": 'no'|'aparte'|'incluida'`: `lodging`, `extra` y `deposit` según `tip_mode`;
    `product`, `no`.
  - `credit_notes.items[]` de una devolución trae `propina` cuando la línea vendida la tiene.
- Consumes: `_totales_nota` por línea y `sale_items.propina` (A1).

- [ ] **Step 1:** huellas vivas de `_devolucion_calcular`, `restaurante_vincular_venta`,
  `hotel_vincular_venta`, `_hotel_revisar_venta`, `_hotel_pendiente`, `hotel_preparar_cobro` y
  `hotel_preparar_deposito`.
- [ ] **Step 2: Pruebas que fallan** en `hotel.sql`:
  - `tip_mode = 'aparte'`, 2 noches de 1,800 y un producto de 100, ITBIS aparte: la venta con
    propina 360.00 entra y sus líneas quedan `aparte`, `no`; con 370.00 o con 0 se rechaza con
    «El 10 % de ley de esta cuenta no cuadra. Vuelve a abrir el cobro desde Hotel.»;
  - `tip_mode = 'none'`: propina 0 entra y las líneas quedan en null; propina 50 se rechaza;
  - `incluida` en una sucursal sin ITBIS incluido: `hotel_preparar_cobro` dice «El 10 % va incluido
    en el precio, pero los precios de esta sucursal no traen el ITBIS. Corrígelo en Configuración de
    Hotel.»; `hotel_cuenta` sigue leyéndose;
  - un depósito de 1,800 `aparte` lleva 180.00 de propina;
  - una venta sin pedido ni hotel con propina se sigue rechazando con el mensaje de hoy.
- [ ] **Step 3: Pruebas que fallan** en `devoluciones.sql`, sobre una venta mixta «Diseño §5.7»:
  - devolver el plato de 850: nota 850.00 + 153.00 + 85.00 = 1,088.00;
  - devolver la habitación: 3,600.00 + 648.00, propina 0;
  - devolver todo en tres notas: las sumas son 4850.00, 873.00, 125.00 y 5848.00 exactos;
  - `items[]` de cada nota trae su `propina`.
- [ ] **Step 4: Migración.**
  - `restaurante_vincular_venta`: si la venta tiene `hotel_stay_id`, o líneas con
    `hotel_charge_id`, y no tiene pedido, no mira el 10 % (lo hace Hotel). Las líneas con plato se
    siguen rechazando hasta B2. Con pedido **y** estadía a la vez: «Una venta no puede ser de un
    pedido y de una habitación.».
  - `_hotel_revisar_venta`: si `p_charging` trae alguna línea con 10 %, escribe
    `sale_items.propina` en **todas** las líneas (las sueltas, `no`) y compara `propina_legal` e
    `itbis_amount` con `_totales_nota` de sus líneas (±0.02), y `total` con
    `subtotal + itbis + propina` (±0.01). El `bruto` de cada línea es cantidad × precio **sin
    redondear**, como en el carrito, y `itbis` sale de `sale_items.itbis`, que en una venta exenta ya
    viene en false. Si ninguna lo lleva, `propina_legal` tiene que ser 0. La función deja de ser
    `stable`.
  - `_devolucion_calcular`: si alguna línea vendida tiene `propina`, no deduce el modo ni aplica
    factor: pasa la de cada línea a `_totales_nota`. Lo demás, igual.
- [ ] **Step 5:** suites `hotel`, `devoluciones`, `restaurante`, `recetas`, `servicios`,
  `motos_venta` y `propina_por_linea`, una tras otra → todas verdes, y las de siempre con los
  mismos conteos.
- [ ] **Step 6: Commit** `feat(hotel): la habitación puede llevar el 10 % de ley, y se devuelve por línea`.

### Task A4: La app lee el 10 % de cada línea

**Files:**
- Modify: `src/lib/totales-venta.ts`, `src/lib/supabase/mappers.ts`, `src/lib/devolucion.ts`,
  `src/context/cart-provider.tsx`, `src/components/pos/checkout-dialog.tsx`,
  `src/components/pos/receipt-content.tsx`, `src/app/(app)/reports/ganancias/page.tsx`,
  `src/app/(app)/reports/page.tsx`, `src/app/(app)/financing/detail/financing-detail-client.tsx`,
  `src/components/financing/payment-plan-content.tsx`
- Test: `scripts/tests/totales-venta.test.mjs`, `scripts/tests/propina-carrito.test.mjs`

**Interfaces:**
- Produces: `propinaDentroDelPrecio(venta, item?)`: con `item.propina`, manda la línea; sin ella,
  la deducción de hoy. `propinaFueraDelPrecio(venta): boolean`: hay 10 % que no está dentro de los
  precios (para las dos pantallas de financiamiento). `lineasSinPropina(venta)`: le quita el 10 %
  solo a las líneas `incluida`.
- Consumes: `CartItem.propina` (A1).

- [ ] **Step 1: Pruebas que fallan:**
  - carrito con líneas `aparte` y `no` sin `cart.propinaLegal`: `total` y `propinaLegal` de la tabla;
  - venta exenta (E44) con ese carrito: la última fila de la tabla;
  - `lineasSinPropina` de «Los tres modos»: la habitación conserva 3,600 y el plato queda en 460.94
    (500 × 1.18 / 1.28);
  - recibo: el ITBIS impreso de cada línea de «Los tres modos» suma 634.72 (±0.01);
  - una venta vieja del Restaurante con el 10 % incluido da lo mismo que hoy.
- [ ] **Step 2: Implementar.** `lineaDeTotales` pasa `propina`; `rowToSale` la lee de `sale_items`;
  `conPropina` del cobro mira también las líneas; `bloqueoDelCobro` usa `propinaSinDesglosar` con
  las líneas y dice en qué configuración se corrige.
- [ ] **Step 3:** `npm test`, `npm run typecheck` → verdes. Commit
  `feat(ventas): recibo, cobro y ganancias leen el 10 % de cada línea`.

### Task A5: El ajuste y los montos en Hotel

**Files:**
- Modify: `src/lib/types.ts` (`HotelSettings.tipMode`, `LineaPendiente.propina`),
  `src/lib/supabase/mappers.ts`, `src/lib/hotel.ts` (`lineasDelCobro`),
  `src/components/hotel/config/ajustes-tab.tsx`, `src/components/hotel/tarifa-opciones.tsx`,
  `src/components/hotel/cobrar.ts`, `src/components/hotel/cuenta-estadia.tsx`,
  `src/hooks/use-hotel.ts`, y los que llaman a `masItbis`: `agregar-producto-dialog`,
  `cambiar-dialog`, `entrada-dialog`, `entrada-de-reserva-dialog`, `reserva-dialog`, `deposito`,
  `estadia-client`, `reserva-client`
- Test: `scripts/tests/hotel.test.mjs`

**Interfaces:**
- Produces: `masImpuestos(itbisIncluido: boolean | undefined, gravado: boolean | undefined, propina: PropinaDeLinea): string`,
  que reemplaza a `masItbis`: `' + ITBIS'`, `' + 10 %'`, `' + ITBIS + 10 %'` o `''`.
  `propinaDeHotel(s: HotelSettings): PropinaDeLinea` (`none` → `no`).
- Consumes: `"propina"` en las líneas pendientes (A3); `totalesDeCobro` (A1).

- [ ] **Step 1: Pruebas que fallan** de `masImpuestos` (las 8 combinaciones; undefined → `''`) y de
  `lineasDelCobro` (cada `CartItem` lleva la `propina` de su línea; sin ella, no lleva la clave).
- [ ] **Step 2: Ajuste.** «10 % de ley en la habitación», con las tres opciones y este texto: «Se
  cobra en las noches, las horas, el tiempo extra y el depósito. Los productos que agregas en
  recepción no lo llevan.» «Ya va en el precio» solo se puede escoger si los precios de la sucursal
  traen el ITBIS; con esa opción guardada y la sucursal cambiada, un aviso rojo dice que no se puede
  cobrar hasta corregirlo.
- [ ] **Step 3: Montos.** La cuenta enseña «10 % de ley» entre ITBIS y el total si lo hay. Todo lo
  que hoy dice «+ ITBIS» usa `masImpuestos`; un producto pasa `no`. `textoDePagadoDeMas` suma el
  10 % solo si todas las ventas de habitación de la estadía lo llevaron, y si unas sí y otras no, lo
  dice sin inventar el monto (como hoy con el ITBIS).
- [ ] **Step 4:** `npm test`, `npm run typecheck`, `npm run build` → verdes. Commit
  `feat(hotel): ajuste del 10 % de ley sobre la habitación`.

### Task A6: Verificar la Parte A y PR

- [ ] **Step 1: Revisión de la rama completa** con el modelo más capaz, y una ola de arreglos.
- [ ] **Step 2: PR en borrador** `Hotel, entrega 3 (1 de 2): el 10 % de ley por línea`, con lo que
  cambia, lo que no, la prueba de TesteCF y los pendientes.
- [ ] **Step 3: Pedir el OK de Louis** para aplicar `20261226110000` y encender Hotel en la demo.
- [ ] **Step 4: En «Hotel Prueba», por localhost:** con cada opción del ajuste, cobrar una estadía
  con un producto agregado; mirar cuenta, carrito, cobro, recibo, e-CF aceptado y reportes de
  Ventas, Ganancias y 607; cobrar un depósito; devolver solo la habitación y luego el producto, con
  su E34 aceptada; una venta normal y un pedido del Restaurante con el 10 %, iguales que antes.
- [ ] **Step 5: Dejarlo como estaba:** Hotel apagado, `tip_mode = 'none'`, carritos vacíos.
- [ ] **Step 6: Preguntarle a Louis** si se fusiona. Después: Workers Builds verde, `sw.js` con el
  commit nuevo y cero errores nuevos en la API.

---

# Parte B — Pedidos a la habitación

**Lo que enseñó la Parte A (24-dic-2026).** Estos puntos se resuelven aquí; en A no se alcanzan:

- **B2, tolerancia:** `_hotel_revisar_venta` compara propina, ITBIS y total con `_totales_nota` a
  ±0.01. Con los tres modos mezclados y un plato por peso, unas 3 de cada 100,000 cuentas difieren 2
  centavos y no se podrían cobrar (ejemplo: 2 × 1,008.79 `incluida` + 4.915 × 443 `aparte`, exentos,
  con ITBIS incluido). Se redondea el bruto igual en la app y en la base; subir solo la tolerancia
  mueve el problema al e-CF y a la devolución. El ejemplo va como prueba.
- **B2, emparejar:** `_hotel_revisar_venta` busca la `propina` de cada línea por `chargeId`. Un plato
  no tiene: se empareja también por `restaurant_item_id`, o quedaría en `no` y la venta se rechazaría.
- **B3, devolución:** en una venta con `aparte` e `incluida` hay notas de un solo modo que tampoco
  cuadran (10 de 810,128 simuladas): dirían «Escríbenos a soporte» y separar no ayuda.
- **B5, mensaje:** `bloqueoDelCobro` nombra «Configuración de Hotel» si la línea es `incluida`. Si la
  línea es un plato (`restaurantItemId`), lo que se corrige está en «Configuración del restaurante».
- **B6, reporte:** el de anulaciones de Hotel dice «sin ITBIS»; sus montos tampoco llevan el 10 % que
  se suma.

### Task B1: El pedido se carga, se regresa y se abre para una habitación (base)

**Files:**
- Create: `supabase/migrations/20261228100000_restaurante_a_habitacion.sql`
- Modify: `supabase/tests/hotel.sql` (bloque «Restaurante a la habitación»)

**Interfaces:**
- Produces (tablas):
  - `restaurant_orders.hotel_stay_id uuid references hotel_stays(id)`, `room_charged_at`,
    `room_charged_by`; `status` admite `'room_charged'` (exige `hotel_stay_id`); `order_type`,
    `restaurant_settings.order_types` y `tip_order_types` admiten `'room'`. Índice parcial por
    `hotel_stay_id`.
  - `hotel_stays.accepts_charges boolean not null default true`.
  - `restaurant_room_sales(id, company_id, branch_id, sale_id, order_id, subtotal, itbis_amount,
    propina_legal, total, returned_subtotal, returned_itbis, returned_propina, returned_total,
    created_at)`, con **índice** único `(sale_id, order_id)`. `authenticated` solo `select`, con la
    misma visibilidad que `sales` (empresa, y admin o sucursal del usuario).
- Produces (RPC):
  - `restaurante_habitaciones(p_branch_id uuid) returns table(stay_id uuid, room_name text, guest_name text)`:
    en casa y que aceptan cargos, por nombre de habitación. Exige `restaurant` editar o crear, y los
    dos módulos encendidos.
  - `restaurante_cargar_a_habitacion(p_order_id uuid, p_stay_id uuid) returns void`.
  - `restaurante_regresar_pedido(p_order_id uuid) returns boolean` (false: volvió sin mesa).
  - `restaurante_abrir_pedido(…, p_hotel_stay_id uuid default null)`: se borra la firma vieja y se
    crea la nueva; las llamadas de hoy, por nombre, siguen valiendo.
  - `restaurante_habitacion_de_pedidos(p_order_ids uuid[]) returns table(order_id uuid, room_name text)`:
    solo de pedidos que el usuario ve (`restaurante_ve_pedidos`).
  - `hotel_acepta_cargos(p_stay_id uuid, p_acepta boolean) returns void`.
- Produces (internas): `_restaurante_propina(p_order_id uuid) returns text`
  (`no`/`aparte`/`incluida` según ajustes, tipo y si se quitó).

- [ ] **Step 1:** huellas vivas de todas las que se rehacen: `restaurante_abrir_pedido`,
  `restaurante_anular_plato`, `restaurante_enviar_a_cocina`, `restaurante_vincular_venta`,
  `restaurante_agregar_plato`, `restaurante_reabrir_pedido`, `restaurante_qr_estado`,
  `_restaurante_qr_platos_hoy`, `_receta_en_pedidos`, `hotel_anular_estadia`.
- [ ] **Step 2: Pruebas que fallan:**
  - cargar desde mesa: estado `room_charged`, mesa libre para otra cuenta, lo pendiente en cocina y
    lo retenido sin mandar, en `upfront` y en `at_end`;
  - a un pedido cargado no se le agrega, no se le quita el 10 %, no se cancela, no se divide y no se
    cobra solo. Al cobrarlo solo dice «El pedido #12 está cargado a una habitación: se cobra con la
    cuenta de la habitación.»;
  - no se carga a una estadía que ya salió («Este huésped ya salió.»), que no acepta cargos («Esta
    habitación no acepta cargos.»), de otra sucursal ni con un módulo apagado;
  - un pedido vacío: «El pedido no tiene nada que cargar.»; uno cancelado o cobrado, se rechaza;
  - regresar: abierto otra vez en su mesa; con la mesa ocupada, sin mesa y devuelve false; funciona
    también con Hotel apagado, para que ningún pedido se quede trancado;
  - `restaurante_reabrir_pedido` de uno que fue de una habitación lo deja abierto y sin
    `hotel_stay_id`, salvo en tipo `room`;
  - servicio al cuarto: tipo `room` exige habitación («Elige la habitación.») y no lleva mesa;
  - anular un plato enviado de un pedido cargado: pide permiso y motivo; el último sin nada cobrado
    deja el pedido `cancelled`; con partes cobradas, `paid`;
  - `hotel_anular_estadia` con un pedido cargado: «Esta estadía tiene pedidos del Restaurante.
    Regrésalos primero.»;
  - `restaurante_habitaciones` no devuelve documento, teléfono ni monto; un rol de solo Cocina no la
    puede llamar, y `restaurante_habitacion_de_pedidos` sí le dice la habitación;
  - lo cargado aparta existencias: con 3 cervezas y 2 cargadas, el menú no deja pedir 2 más.
- [ ] **Step 3: Migración.** `restaurante_cargar_a_habitacion` sigue el orden de candados: mesas de
  la sucursal, pedido `for update`, estadía `for no key update`, y se vuelven a leer. Borra
  `charging_part` y pone `charging = null` en la estadía (el carrito que hubiera abierto quedó viejo,
  y la pantalla de recepción se entera). Regresar hace lo mismo y borra `hotel_stay_id`, salvo en tipo `room`. En las
  reglas de existencias, `status = 'open'` pasa a `in ('open','room_charged')`. En la página del QR,
  un pedido cargado se ve como uno cobrado: hasta que se entregue todo.
- [ ] **Step 4:** suites `hotel`, `restaurante`, `recetas` y `devoluciones` → verdes.
- [ ] **Step 5: Commit** `feat(restaurante): cargar un pedido a la habitación, regresarlo y servicio al cuarto`.

### Task B2: La cuenta de la habitación con sus pedidos, y su cobro (base)

**Files:**
- Create: `supabase/migrations/20261228110000_hotel_pedidos.sql`
- Modify: `supabase/tests/hotel.sql`

**Interfaces:**
- Consumes: B1, `_restaurante_propina`, `_totales_nota` (A1), `_hotel_revisar_venta` (A3).
- Produces:
  - `_hotel_lineas(p_stay_id)` devuelve además `item_id uuid` y `order_id uuid`: un renglón por
    plato con algo por cobrar, después de los cargos y en orden de pedido y plato, con
    `kind = 'dish'`, `charge_id` null, y su cantidad, nombre y precio del pedido.
  - Las líneas pendientes traen `"itemId"`, `"orderId"` y su `"propina"`.
  - `hotel_preparar_cobro(p_stay_id, p_charge_ids)`: en `p_charge_ids` caben ids de cargos y de
    pedidos. Un pedido entra completo.
  - `hotel_cuenta` agrega `"orders"`: `[{id, number, at, status, items: [{name, quantity, unitPrice,
    paid, void}]}]` con los cargados y los pagados con la habitación, y `"openOrders": [{id, number}]`
    con los abiertos para esa habitación.
  - `_restaurante_cobrar_con_habitacion(p_sale_id uuid, p_stay_id uuid)` y
    `_restaurante_reparto(p_sale_id uuid)`, que escribe o actualiza `restaurant_room_sales`: lo de
    cada pedido es `_totales_nota` de sus líneas vendidas, y lo devuelto es eso menos `_totales_nota`
    de lo que les queda. Lo de la habitación es el resto de la venta; no se guarda.

- [ ] **Step 1:** huellas vivas de `_hotel_lineas`, `_hotel_pendiente`, `hotel_preparar_cobro`,
  `hotel_cuenta`, `_hotel_revisar_venta`, `hotel_vincular_venta`, `hotel_cerrar_sin_pagar`,
  `_restaurante_pagado` y `decrement_product_stock_for_sale_item`.
- [ ] **Step 2: Pruebas que fallan:**
  - la cuenta del diseño: 2 noches y los pedidos de 850 y 400 con el 10 % en mesa; la venta de
    5,848.00 entra, las líneas quedan `no`, `aparte`, `aparte`, y los dos pedidos `paid` con su
    `commission_rate` congelado;
  - los ingredientes de cada plato bajan una vez, y un plato sin existencia no tranca el cobro;
  - `restaurant_room_sales`: 850.00 / 153.00 / 85.00 / 1,088.00 y 400.00 / 72.00 / 40.00 / 512.00;
  - el pedido con una parte ya cobrada en el Restaurante trae solo lo que falta;
  - cobrar solo un pedido deja la habitación y el otro pendientes; `hotel_dar_salida` sigue diciendo
    «Falta por cobrar…» mientras quede un pedido;
  - con el cobro abierto, si se anula un plato, se regresa el pedido, se carga otro o cambia el 10 %,
    la venta se rechaza con «La cuenta de la habitación cambió. Vuelve a abrir el cobro desde
    Hotel.» y no gasta NCF;
  - una línea con un plato de un pedido que no está en esa estadía, repetido, de más, o de un pedido
    a medias, se rechaza;
  - Restaurante con el 10 % incluido y Hotel aparte, en la misma factura: cada línea con lo suyo; con
    precios sin ITBIS, `hotel_preparar_cobro` dice que se corrige en Configuración del restaurante;
  - cerrar sin pagar: lo perdido incluye los pedidos, y «Anulaciones de Hotel» lo cuenta.
- [ ] **Step 3: Migración.**
  - `_restaurante_pagado` cuenta también los platos vendidos con una habitación: suma por
    `restaurant_item_id` en ventas vivas, sin exigir `restaurant_order_id`.
  - `trg_hotel_tomar_pedidos`, antes de insertar una venta con `hotel_stay_id`: bloquea
    (`for update`, por id) los pedidos `room_charged` de esa estadía. Así el cobro toma los pedidos
    antes que las recetas y la estadía, igual que `devolver_articulos`.
  - `restaurante_vincular_venta` (otra vez) deja pasar los platos de una venta con `hotel_stay_id`.
  - `hotel_vincular_venta` llama a `_restaurante_cobrar_con_habitacion` después de revisar las
    líneas: cada pedido de la venta está cargado a esa estadía, sus platos vivos quedan pagados
    completos y ninguna línea sobra; luego `_restaurante_cerrar_cuenta` y `_restaurante_reparto`.
  - `_hotel_revisar_venta` compara los platos por `itemId` y cantidad, con precio libre como los
    productos (el descuento del cliente les llega).
  - `decrement_product_stock_for_sale_item`: la tolerancia de las líneas de Hotel alcanza a los
    platos de una venta con `hotel_stay_id`.
- [ ] **Step 4: Carreras** con `dblink` o dos conexiones, y sin dejar rastro:
  - cobrar la habitación contra anular un plato de su pedido: gana uno, sin «deadlock detected»;
  - cobrar la habitación desde dos cajas: una sola venta y un solo NCF;
  - cargar un pedido contra dar salida: o entra y la salida dice que falta por cobrar, o se rechaza
    porque ya salió.
- [ ] **Step 5:** todas las suites de A3 → verdes. Huella de `create_sale_with_items` intacta.
- [ ] **Step 6: Commit** `feat(hotel): la cuenta lleva los pedidos y se cobra en una sola factura`.

### Task B3: Devolver y anular la factura de la habitación (base)

**Files:**
- Modify: `supabase/migrations/20261228110000_hotel_pedidos.sql` (misma migración, sin aplicar aún)
- Modify: `supabase/tests/hotel.sql`, `supabase/tests/restaurante.sql`

**Interfaces:**
- Consumes: `_restaurante_reparto`, `restaurant_room_sales` (B2).
- Produces: `trg_restaurante_habitacion_anulada` en `sales`; `restaurante_reporte_cocina` con los
  pedidos de habitación.

- [ ] **Step 1:** huellas vivas de `devolver_articulos` y `restaurante_reporte_cocina`.
- [ ] **Step 2: Pruebas que fallan:**
  - devolver el plato de 850 de la factura: el plato queda anulado con «Devolución: motivo», sus
    ingredientes vuelven si no se hizo, el reparto queda con 850.00 / 153.00 / 85.00 devueltos, y la
    cuenta de la habitación no lo vuelve a pedir;
  - devolver la habitación no toca ningún pedido;
  - anular la factura: los dos pedidos vuelven a `room_charged` sin comisión, las existencias
    vuelven, la cuenta los pide otra vez y se cobra de nuevo;
  - anularla con el huésped ya fuera: sale en «Salidas por cobrar» con el monto completo;
  - después de anular, el pedido se puede regresar al Restaurante y cobrarse ahí; uno que ya se había
    abierto de nuevo se queda como está;
  - anular la factura mientras se devuelve un plato de ella: gana uno, sin «deadlock detected»;
  - Cocina: platos más vendidos y mesas incluyen los pedidos pagados con la habitación, cada uno con
    lo suyo; ninguna noche aparece.
- [ ] **Step 3: Implementar.** `devolver_articulos`: en 6b, si la venta es de una estadía, bloquea
  sus pedidos por id antes del candado de recetas; después de 9b, `_restaurante_reparto`. El trigger
  corre al pasar `cancelled_at` de null a fecha con `hotel_stay_id`: a los pedidos de su reparto que
  siguen `paid` los pone en `room_charged` con la estadía de la venta. `restaurante_reporte_cocina`
  toma el neto de `restaurant_room_sales` (subtotal − devuelto) para las ventas de habitación.
- [ ] **Step 4:** todas las suites → verdes. Commit
  `feat(hotel): devolver y anular una factura con pedidos`.

### Task B4: El Restaurante en la app

**Files:**
- Create: `src/components/restaurante/cargar-habitacion-dialog.tsx`
- Modify: `src/lib/types.ts`, `src/lib/supabase/mappers.ts` (`PEDIDO_CON_VENTAS`,
  `rowToRestaurantOrder`), `src/lib/restaurante.ts`, `src/lib/restaurante-api.ts`,
  `src/hooks/use-restaurante.ts`, `src/app/(app)/restaurante/page.tsx`,
  `src/app/(app)/restaurante/pedido/pedido-client.tsx`,
  `src/components/restaurante/{nuevo-pedido-dialog,mapa-mesas,ticket-cocina}.tsx`,
  `src/components/restaurante/config/formas-tab.tsx`
- Test: `scripts/tests/restaurante.test.mjs`, `scripts/tests/restaurante-dividir.test.mjs`

**Interfaces:**
- Produces: `RestaurantOrderStatus` con `'room_charged'`; `RestaurantOrderType` con `'room'`
  («Habitación»); `RestaurantOrder.hotelStayId: string | null`; `RestaurantOrderSale.habitacion?: true`.
  En `restaurante-api.ts`: `habitacionesParaCargar(branchId)`, `cargarAHabitacion(orderId, stayId)`,
  `regresarPedido(orderId)`, `habitacionDePedidos(orderIds)`; `abrirPedido` acepta `hotelStayId`.
- Consumes: B1 y B2.

- [ ] **Step 1: Pruebas que fallan:**
  - `rowToRestaurantOrder` suma a `ventas` las de `restaurant_room_sales`, con `habitacion: true`,
    los montos de su reparto y las líneas de sus platos; `faltaAlgo` da false en un pedido pagado con
    la habitación y true si esa venta se anuló;
  - `pedidoActivo`: uno cargado sigue activo mientras le quede algo por entregar;
  - `estadoDeLaMesa`: la mesa de un pedido cargado se comporta como la de uno cobrado;
  - `lugarDelPedido` da «Hab. 102» para tipo `room` y para uno cargado sin mesa;
  - `tiposDisponibles` ofrece «Habitación» solo con el tipo encendido y Hotel activo.
- [ ] **Step 2: Pedido.**
  - Junto a «Cobrar», «Cargar a habitación» si Hotel está encendido y el pedido tiene algo por
    cobrar. El diálogo busca por número o nombre, enseña «102 · Nombre del huésped» y confirma con
    «Cargar a la 102»; sin nombre dice «102 · Sin nombre». Sin habitaciones: «No hay habitaciones ocupadas que acepten cargos.».
  - En servicio al cuarto, el botón principal es «Cargar a la habitación 102», y no salen «Poner en
    mesa» ni «Unir mesa». Al lado, «Otra habitación» abre el diálogo, por si se abrió para la que no
    era.
  - Cargado: etiqueta «Cargado a la habitación 102», sin menú de platos, con «Regresar al
    Restaurante» (pide confirmar) y «Enviar lo retenido» si queda algo.
  - Pagado con la habitación: «Cobrado con la habitación 102» y el comprobante. «Devolver» un plato
    abre esa factura.
- [ ] **Step 3: Lista, mapa, cocina y configuración.** Los cargados con platos por entregar siguen
  en Pedidos, con su etiqueta. Cocina enseña «Hab. 102» y su consulta admite `room_charged`. En
  Formas, «Habitación» sale en los tipos y en los del 10 % solo con Hotel encendido; al guardar, un
  tipo que ya estaba encendido no se pierde si Hotel se apagó.
- [ ] **Step 4:** `npm test`, `npm run typecheck` → verdes. Commit
  `feat(restaurante): cargar a habitación y servicio al cuarto en la app`.

### Task B5: Recepción en la app

**Files:**
- Create: `src/components/hotel/pedidos-de-la-cuenta.tsx`
- Modify: `src/lib/types.ts` (`LineaPendiente`, `CuentaDeEstadia.orders`, `openOrders`,
  `HotelStay.acceptsCharges`), `src/lib/hotel.ts`, `src/lib/hotel-api.ts`, `src/hooks/use-hotel.ts`,
  `src/components/hotel/{cuenta-estadia,cobrar,salida-dialog,acciones-estadia}.tsx`,
  `src/app/(app)/hotel/estadia/estadia-client.tsx`, `src/context/cart-provider.tsx`
- Test: `scripts/tests/hotel.test.mjs`

**Interfaces:**
- Consumes: `"orders"`, `"openOrders"`, líneas con `itemId` y `orderId` (B2); `PropinaDeLinea` (A1).
- Produces: `LineaPendiente.chargeId: string | null`, `itemId?`, `orderId?`, `kind` con `'dish'`;
  `idDeCobro(l: LineaPendiente): string` (el del pedido o el del cargo, para marcar y cobrar).

- [ ] **Step 1: Pruebas que fallan:**
  - `lineasDelCobro` de un plato: `restaurantItemId`, sin `hotelChargeId`, nombre del plato,
    `customPrice` solo si difiere del de lista, y su `propina`;
  - `idDeCobro` agrupa los platos de un pedido en una sola marca;
  - `totalesDePendientes` de la cuenta del diseño da 5,848.00.
- [ ] **Step 2: Cuenta.** Cada pedido es un grupo: «Pedido #12 · 23 de diciembre, 8:15 p. m.», sus
  platos debajo, los anulados tachados, y una sola casilla para cobrarlo aparte. Los abiertos salen
  en un aviso: «El Restaurante tiene abierto el pedido #12 para esta habitación.»; el mismo aviso
  sale al dar salida, sin trancarla.
- [ ] **Step 3: «No acepta cargos»** en «Más», como interruptor; encendido, se ve junto al nombre
  del huésped.
- [ ] **Step 4:** la cuenta se relee con `restaurant_orders` y `restaurant_order_items` además de lo
  de hoy (a quien no los puede ver, le queda el minuto de siempre). `npm test`, `npm run typecheck`
  → verdes. Commit `feat(hotel): los pedidos del Restaurante en la cuenta de la habitación`.

### Task B6: Reportes

**Files:**
- Modify: `src/hooks/use-pedidos-cobrados.ts`, `src/lib/restaurante.ts`, `src/lib/comisiones.ts`,
  `src/app/(app)/reports/{comisiones,propina-legal,camareros}/page.tsx`
- Test: `scripts/tests/comisiones.test.mjs`, `scripts/tests/restaurante-reportes.test.mjs`

**Interfaces:**
- Consumes: `restaurant_room_sales` (B1–B3).
- Produces: `descontarPlatosDeCamarero<T extends VentaComisionable & { id: string }>(ventas: T[], repartos: RepartoDeHabitacion[]): T[]`,
  con `RepartoDeHabitacion = { saleId, subtotal, itbisAmount, propinaLegal, total }` ya en neto y
  solo de pedidos con comisión congelada. Se aplica después de `ventaNeta`.

- [ ] **Step 1: Pruebas que fallan:**
  - factura del diseño, vendedor al 5 %, pedido de 850 con camarero al 3 % y el de 400 sin camarero:
    comisión del vendedor sobre 4,000.00 = 200.00; camarero, 25.50;
  - devuelto el plato de 850: vendedor igual, camarero 0;
  - Camareros y Propina legal: el pedido cuenta con 850.00 y 85.00, sin noches;
  - una venta del Restaurante de siempre se excluye completa, como hoy.
- [ ] **Step 2: Implementar.** `usePedidosCobrados` trae también
  `restaurant_room_sales(*, sales(cancelled_at, created_at))`. Comisiones pide los repartos de las
  ventas con estadía del período. Propina legal agrega abajo «Además, RD$… del 10 % cobrado en
  habitaciones (Hotel).» si hay, con la propina de esas ventas menos la de sus pedidos.
- [ ] **Step 3:** `npm test`, `npm run typecheck`, `npm run build` → verdes. Commit
  `feat(reportes): camareros, propina y comisiones con facturas de habitación`.

### Task B7: Verificar la Parte B y PR

- [ ] **Step 1: Revisión de la rama completa** con el modelo más capaz, y una ola de arreglos.
- [ ] **Step 2: PR en borrador** `Hotel, entrega 3 (2 de 2): pedidos a la habitación`.
- [ ] **Step 3: Pedir el OK de Louis** para aplicar las dos migraciones y probar en la demo.
- [ ] **Step 4: Apenas se apliquen**, comprobar que las consultas de siempre siguen vivas: Pedidos,
  Cocina, Camareros y Movimientos de la demo responden 200, sin «more than one relationship».
- [ ] **Step 5: En «Hotel Prueba», por localhost, con dos pestañas** (camarero y recepción):
  - pedido en mesa → cargar a la 102 → cocina dice la mesa o «Hab. 102» → sale en la cuenta;
  - servicio al cuarto completo; regresar uno equivocado; «No acepta cargos»; cambiar de habitación;
  - la factura del diseño (5,848.00): recibo, e-CF aceptado, 607, caja, Ganancias, Comisiones,
    Camareros, Propina legal y Cocina;
  - devolver un plato (E34 aceptada) y anular otra factura: los pedidos vuelven a la cuenta;
  - cobrar la habitación mientras el camarero anula un plato; los dos cobros a la vez;
  - un camarero sin permiso de Hotel: ve número y nombre, nada más.
- [ ] **Step 6: Dejarlo como estaba:** Hotel y Restaurante de «Hotel Prueba» como los encontré,
  carritos vacíos, sin pedidos abiertos ni habitaciones ocupadas.
- [ ] **Step 7: Preguntarle a Louis** si se fusiona, y verificar el despliegue como en A6.
