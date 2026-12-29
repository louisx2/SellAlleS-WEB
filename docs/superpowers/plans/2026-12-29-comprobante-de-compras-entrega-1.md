# Comprobante de Compras, entrega 1 — Plan de construcción

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Que recibir un artículo como parte de pago exija la cédula y, en empresas formalizadas, emita solo el Comprobante de Compras (E41), con su anulación, su 606 y una guía para el usuario.

**Architecture:** El comprobante es un documento propio (`purchase_receipts`) que nace dentro de la venta, desde `trade_in_registrar`, y se ajusta al anular, desde `_trade_in_devolver`: así `create_sale_with_items` y `annul_sale` no se tocan. Se envía por la cola de siempre (`ecf_documentos` → `ecf-emitir`). La nota E34 toma número solo cuando la DGII acepta el E41, por eso no hay que cambiar las funciones que hacen esperar a las notas de venta.

**Tech Stack:** Next.js + TypeScript, Supabase (Postgres, RLS, Edge Functions en Deno), `node --test`, pruebas SQL en `supabase/tests`.

**Spec:** `docs/superpowers/specs/2026-12-29-comprobante-de-compras-design.md`

## Global Constraints

- Textos en español, sin nombrar al proveedor de e-CF: «el proveedor de firmas». Los textos del cobro y la guía son los del diseño, literales.
- Nada fijo por empresa ni por tipo de artículo. El repo es público: sin datos de clientes ni detalles de seguridad.
- Empresa no formalizada: se exige la cédula y no se ve nada fiscal.
- Reglas de ITBIS en la base y en el código: `'empresa'` (A, de fábrica), `'descuento'` (B), `'sin_itbis'` (C).
- `trade_ins.value` = lo reconocido al cliente; `trade_ins.agreed_value` = lo acordado.
- Funciones existentes: partir de `pg_get_functiondef` de producción (proyecto `qwpjclqinruhtxgkrxwr`), no del repo. Nunca `supabase db push`.
- Tabla o función nueva: `revoke all … from public, anon` y `grant` explícito. Las internas (`_compra_*`) no se le dan a `authenticated`.
- Pruebas SQL: `begin; <migraciones> <prueba> rollback;` en la empresa demo. Nunca se confirman.
- Piden permiso de Louis, cada una: aplicar migraciones, desplegar funciones, subir la rama, abrir el PR. Lo fusiona Louis.
- Commits con `Co-Authored-By: Claude Opus 5.6 <noreply@anthropic.com>`.

## Review Focus

1. La cédula escrita es de otro cliente y el cajero lo elige: los artículos y fotos ya anotados no se borran (T8).
2. Dos personas pulsan «Emitir» en el mismo pendiente: se gasta un solo número (T4).
3. La DGII tarda: a los 8 segundos se puede cobrar, sin descuento y con el comprobante pendiente (T1, T8).
4. Se anula la venta y después la DGII rechaza el E41: no queda ninguna nota esperando para siempre (T5).
5. El administrador cambia la regla con un cobro abierto: la venta no se guarda a medias y el mensaje dice qué hacer (T4).

## Archivos

| Archivo | Responsabilidad |
|---|---|
| `src/lib/comprobante-compra.ts` | Cálculo, situación de la persona, estados, avisos (puro) |
| `supabase/functions/_shared/ecf/armar-compra.ts` | JSON del E41 y de su E34 (puro) |
| `supabase/migrations/20270101100000_compra_base.sql` | Tablas, columnas, RLS, regla de ITBIS, validación |
| `supabase/migrations/20270101110000_compra_venta.sql` | Cédula obligatoria, crear, emitir, pendientes |
| `supabase/migrations/20270101120000_compra_anular.sql` | Nota, cancelación, respuesta de la DGII, reemitir |
| `supabase/tests/comprobante_compra.sql` | Pruebas SQL |
| `src/hooks/use-comprobantes-compra.ts` | Lectura y acciones |
| `src/components/compras/` | `cedula-de-quien-entrega`, `guia-compra-dialog`, `regla-itbis-card`, `comprobante-compra`, `estado-compra`, `compras-banner` |

---

### Task 1: Cálculo y reglas

**Files:** Create `src/lib/comprobante-compra.ts`, `scripts/tests/comprobante-compra.test.mjs`. Modify `src/lib/parte-de-pago.ts`, `scripts/tests/parte-de-pago.test.mjs`.

**Interfaces — Produces:**
```ts
export type ReglaItbis = 'empresa' | 'descuento' | 'sin_itbis';
export type SituacionDgii = 'no_aplica' | 'consultando' | 'contribuyente' | 'no_registrado' | 'sin_respuesta';
export type CompraCalculada = { base: number; itbis: number; total: number; reconocido: number };
export function calcularCompra(acordado: number, regla: ReglaItbis, exento: boolean): CompraCalculada;
/** null = esa persona no lleva comprobante. Sin respuesta, 'descuento' baja a 'empresa'. */
export function reglaQueAplica(regla: ReglaItbis, situacion: SituacionDgii): ReglaItbis | null;
/** Los artículos con `value` = reconocido y `agreedValue` = lo escrito. */
export function aplicarRegla(items: TradeInDraft[], o: { regla: ReglaItbis; situacion: SituacionDgii; tiposExentos: Set<string> }): TradeInDraft[];
export const ESPERA_DGII_MS = 8000;
/** Sin respuesta a tiempo, o con un dato vencido (`desactualizado`): 'sin_respuesta', igual que la base. */
export function situacionDeDgii(consulta: Promise<RespuestaRnc>, ms?: number): Promise<SituacionDgii>;
export function avisoDePendientes(operados: string[], hoy: string): string | null; // fechas 'AAAA-MM-DD'
```
`TradeInDraft` y `TradeInLine` ganan `agreedValue?: number`; `TradeInType`, `itbisExempt: boolean`. `filasDeRecibidos` manda `agreed_value: i.agreedValue ?? i.value`. `errorDeRecibidos(items, total, clienteId?, documento?)` exige una cédula o un RNC válido (`documentoValido`).

- [ ] **Step 1: Pruebas que fallan**
```js
test('las tres opciones con 8,000', () => {
  assert.deepEqual(calcularCompra(8000, 'empresa', false), { base: 8000, itbis: 1440, total: 9440, reconocido: 8000 });
  assert.deepEqual(calcularCompra(8000, 'descuento', false), { base: 6779.66, itbis: 1220.34, total: 8000, reconocido: 6779.66 });
  assert.deepEqual(calcularCompra(8000, 'sin_itbis', false), { base: 8000, itbis: 0, total: 8000, reconocido: 8000 });
});
test('un exento va sin ITBIS con cualquier opción', () => {
  for (const r of ['empresa', 'descuento', 'sin_itbis'])
    assert.deepEqual(calcularCompra(500, r, true), { base: 500, itbis: 0, total: 500, reconocido: 500 });
});
test('con descuento, base + ITBIS da siempre lo acordado', () => {
  for (const a of [0.01, 0.99, 33.33, 100.01, 7999.99]) {
    const c = calcularCompra(a, 'descuento', false);
    assert.equal(Math.round((c.base + c.itbis) * 100), Math.round(a * 100));
  }
});
test('nunca se descuenta a quien no toca', () => {
  assert.equal(reglaQueAplica('descuento', 'contribuyente'), null);
  assert.equal(reglaQueAplica('descuento', 'no_aplica'), null);
  assert.equal(reglaQueAplica('descuento', 'sin_respuesta'), 'empresa');
  assert.equal(reglaQueAplica('descuento', 'no_registrado'), 'descuento');
  assert.equal(reglaQueAplica('sin_itbis', 'sin_respuesta'), 'sin_itbis');
});
test('una DGII lenta no tranca el cobro', async () => {
  assert.equal(await situacionDeDgii(new Promise(() => {}), 10), 'sin_respuesta');
  assert.equal(await situacionDeDgii(Promise.resolve({ ok: true, encontrado: false })), 'no_registrado');
  assert.equal(await situacionDeDgii(Promise.resolve({ ok: true, encontrado: true, datos: {}, consultadoAt: '', desactualizado: false })), 'contribuyente');
  assert.equal(await situacionDeDgii(Promise.resolve({ ok: true, encontrado: true, datos: {}, consultadoAt: '', desactualizado: true })), 'sin_respuesta');
});
test('pendientes: calla hasta el 25 y siempre avisa de los de otro mes', () => {
  assert.equal(avisoDePendientes(['2027-01-10'], '2027-01-24'), null);
  assert.equal(avisoDePendientes(['2027-01-10'], '2027-01-25'), 'Tienes 1 comprobante de compra pendiente. Resuélvelo antes de fin de mes.');
  assert.equal(avisoDePendientes(['2026-12-28', '2027-01-02'], '2027-01-03'), 'Tienes 1 comprobante de compra pendiente de un mes anterior. Resuélvelo y consúltalo con tu contador.');
});
// parte-de-pago.test.mjs
test('sin cédula no se recibe', () => {
  const falta = 'Sin la cédula no se puede recibir el artículo. Es la constancia de quién lo entregó.';
  assert.equal(errorDeRecibidos([usado], 20000, 'c1', undefined), falta);
  assert.equal(errorDeRecibidos([usado], 20000, 'c1', 'AB123456'), falta);
  assert.equal(errorDeRecibidos([usado], 20000, 'c1', '001-0000001-7'), null);
});
```
- [ ] **Step 2:** `npm test` → fallan solo las nuevas.
- [ ] **Step 3: Implementar** con las firmas de arriba, en centavos enteros como `parte-de-pago.ts`. B: `base = round(acordado / 1.18)`, `itbis = acordado − base`.
- [ ] **Step 4:** `npm test` y `npm run typecheck` → pasan.
- [ ] **Step 5: Commit** `feat: calculo del comprobante de compras`.

---

### Task 2: Armar el E41 y su nota

**Files:** Create `supabase/functions/_shared/ecf/armar-compra.ts`, `scripts/tests/ecf-armar-compra.test.mjs`. Modify `supabase/functions/_shared/ecf/emitir.ts:59,334`.

**Interfaces — Consumes:** `aFechaDgii`, `ResultadoArmado` (`armar.ts`); `diasEntre`, `DIAS_NOTA_SIN_INDICADOR` (`datos.ts`).
**Produces:**
```ts
export interface LineaCompra { nombre: string; base: number; itbis: number } // itbis 0 = exenta
export interface DatosCompra {
  tipo: 41 | 34; encf: string; fechaEmision: string; vencimientoSecuencia?: string;
  emisor: DatosEcf['emisor']; vendedor: { documento: string; nombre: string };
  lineas: LineaCompra[]; itbisGuardado: number; totalGuardado: number;
  referencia?: { encf: string; fechaEmision: string; masDe30Dias: boolean; codigoModificacion: 1 | 3 };
}
export function armarCompra(d: DatosCompra): ResultadoArmado;
/** De las filas de `purchase_receipts`. La nota: código 1 si es por el total del E41, 3 si no. */
export function datosDeCompra(e: {
  fila: FilaCompra; original?: FilaCompra; encf: string; emisor: DatosEcf['emisor']; vencimientoSecuencia?: string;
}): DatosCompra;
```
`FilaCompra` = `{ kind, ncf, document, customer_name, lines: { nombre, base, itbis }[], itbis, total, issued_on }`. En `emitir.ts`, `cargarDatos` devuelve `DatosEcf | DatosCompra` y se arma con `armarCompra` si trae `vendedor`.

- [ ] **Step 1: Pruebas que fallan**, con `assert.deepEqual` sobre el JSON:
  - Opción A, 8,000. `IdDoc` = `{ TipoeCF: 41, eNCF, FechaVencimientoSecuencia: '31-12-2028', IndicadorMontoGravado: 0, TipoPago: 1, TablaFormasPago: { FormaDePago: [{ FormaPago: 6, MontoPago: 9440 }] } }`, sin `TipoIngresos`. `Comprador` = la persona. Línea: `{ NumeroLinea: 1, IndicadorFacturacion: 1, Retencion: { IndicadorAgenteRetencionoPercepcion: 1, MontoITBISRetenido: 1440 }, NombreItem, IndicadorBienoServicio: 1, CantidadItem: 1, PrecioUnitarioItem: 8000, MontoItem: 8000 }`, claves en ese orden. `Totales` = `{ MontoGravadoTotal: 8000, MontoGravadoI1: 8000, ITBIS1: 18, TotalITBIS: 1440, TotalITBIS1: 1440, MontoTotal: 9440, TotalITBISRetenido: 1440 }`.
  - Opción C: `IndicadorFacturacion: 4`, `MontoITBISRetenido: 0`, `Totales` = `{ MontoExento: 8000, MontoTotal: 8000 }`.
  - Una línea gravada y una exenta: los totales suman las dos, y el ITBIS es la suma de las líneas, no 18% del total.
  - Nota: `IndicadorNotaCredito` 0 y 1 (a los 31 días), sin vencimiento, con `TipoIngresos: '01'` como las E34 de hoy e `InformacionReferencia` con código 1 (todo) y 3 (parte).
  - Devuelve `ok: false`: E41 sin vencimiento, documento que no tiene 11 dígitos, nombre vacío, sin líneas, totales que no cuadran con lo guardado (1 centavo de tolerancia).
- [ ] **Step 2:** `npm test` → fallan. **Step 3:** implementar. **Step 4:** pasan, y `ecf-armar` y `ecf-emitir` siguen iguales.
- [ ] **Step 5: Commit** `feat: armado del e-CF 41 y su nota de credito`.

---

### Task 3: Base de datos: tablas y regla de ITBIS

**Files:** Create `supabase/migrations/20270101100000_compra_base.sql`, `supabase/tests/comprobante_compra.sql`.

**Interfaces — Produces:**
- `purchase_receipts`: `id`, `company_id`, `branch_id`, `kind` (`compra`|`nota`), `sale_id`, `modifies_id`, `customer_id`, `document`, `customer_name`, `rule`, `lines` jsonb `[{trade_in_id, nombre, acordado, base, itbis}]`, `base`, `itbis`, `itbis_retenido`, `total`, `status` (`pendiente`|`emitido`|`externo`|`no_corresponde`|`cancelado`), `motivo` (`dgii`|`sin_numeros`|`sin_ecf`|`espera_original`|`externo`), `ncf`, `operated_on`, `issued_on`, `created_by`, `created_by_name`, `created_at`, `updated_at`. Únicos: `(company_id, ncf)` y una nota no cancelada por `modifies_id`. La clave es solo `id` (una clave con dos FK vuelve ambiguos los embeds de PostgREST). `sale_id`, `modifies_id`, `company_id` y `branch_id` en `on delete cascade`; `customer_id`, `set null`.
- `purchase_tax_rules`: `id`, `company_id`, `rule`, `created_by`, `created_by_name`, `created_at`.
- `trade_ins`: `agreed_value`, `customer_document`, `customer_name`, `purchase_receipt_id` (`set null`). `trade_in_types.itbis_exempt boolean not null default false`.
- `ecf_documentos.purchase_receipt_id` (`on delete restrict`, con índice); el check de origen pasa a tres columnas y el de tipo suma 41. `ncf_sequences`: tipo `compras`, prefijo `E41`.
- `documento_valido(text) → boolean`; `compra_regla(p_company uuid) → text`; `compra_calcular(p_acordado numeric, p_regla text, p_exento boolean) → (base, itbis, reconocido)`; `compra_guardar_regla(p_regla text, p_confirmado boolean) → void`.

RLS: `purchase_receipts` se lee como `credit_notes` (la empresa; el que no es administrador, sus sucursales); `purchase_tax_rules`, la empresa. Ninguna se escribe desde la app. La política de `ecf_documentos` suma el tercer origen. Las dos llevan `trg_bloquear_empresa_suspendida`.

- [ ] **Step 1: Pruebas que fallan** (bloque D, con los helpers de `trade_in.sql`): `compra_calcular` da los mismos números que T1; `documento_valido` acepta `00100000017` y rechaza `00100000018`, `AB123456` y vacío; sin filas la regla es `empresa`; un cajero no guarda la regla (`Solo un administrador%`); `sin_itbis` sin confirmar falla (`Confirma que lo consultaste%`); dos cambios dejan dos filas y manda la última; un usuario no inserta ni edita `purchase_receipts`, ni ve los de otra empresa; una secuencia `compras` sin vencimiento o con otro prefijo falla.
- [ ] **Step 2:** correr → falla. **Step 3:** escribir la migración. **Step 4:** correr → pasa.
- [ ] **Step 5:** en la misma transacción, comprobar que `has_table_privilege('anon', …)` y `has_function_privilege('anon', …)` son `false` en todo lo nuevo.
- [ ] **Step 6: Commit** `feat: tablas del comprobante de compras`.

---

### Task 4: Base de datos: recibir, emitir y pendientes

**Files:** Create `supabase/migrations/20270101110000_compra_venta.sql`. Modify `supabase/tests/comprobante_compra.sql`, `supabase/tests/trade_in.sql` (el cliente `…b701` nace con `rnc = '00100000017'`).

**Interfaces — Consumes:** T3. **Produces:**
- `compra_situacion(p_company uuid, p_documento text) → text`: `no_aplica` | `contribuyente` | `no_registrado` | `sin_respuesta`. Un RNC es `contribuyente`. De `dgii_contribuyentes`, `encontrado` vale 30 días y `no encontrado` 25 horas (una de margen sobre la función).
- `assign_ncf` y `ncf_tipo_label` (desde las vivas): suman `compras` → `E41` y «Comprobante de Compras (B11)».
- `trade_in_registrar(uuid, jsonb)` (desde la viva).
- `_compra_crear(p_sale_id uuid)`, `_compra_emitir(p_id uuid)`, internas.
- `compra_resolver(p_id uuid) → text` (el estado en que quedó); `compra_anotar(p_id uuid, p_ncf text, p_fecha date) → void`, que no sirve para una nota en `espera_original`. Piden `trade_in_tiene_permiso(branch_id, 'edit')` y bloquean la fila (`for update`).

`trade_in_registrar`, además de lo de hoy: exige `documento_valido(customers.rnc)`; por cada artículo compara `value` con lo que da la regla sobre `coalesce(agreed_value, value)`; copia documento y nombre; y al final llama a `_compra_crear`. `_compra_emitir`: sin e-CF activo → `sin_ecf`; si `assign_ncf` no tiene números → `sin_numeros`; si no, guarda el número, `issued_on = company_today()` y encola en `ecf_documentos`. Nunca hace fallar la venta.

- [ ] **Step 1: Pruebas que fallan** (bloque V):
  - Sin cédula o con pasaporte: falla con `Falta la cédula de quien entrega el artículo%` y no queda venta. También en una empresa no formalizada; con cédula, esa vende y no crea comprobante.
  - No registrado, regla A y secuencia E41: `emitido`, número `E41…`, 8,000 / 1,440 / 9,440, un documento tipo 41 `por_enviar`; `trade_in_total` = 8,000.
  - Regla B: `value` 6,779.66, `agreed_value` 8,000, comprobante por 8,000. Mandar 8,000 sin descontar, o cambiar la regla antes de cobrar, falla con `La regla del ITBIS cambió. Cierra el cobro y vuelve a abrirlo.` y no queda venta ni número gastado.
  - Contribuyente o RNC: `no_corresponde`, sin descuento, sin número. DGII sin dato o vencido con regla B: `pendiente`/`dgii`, regla `empresa`, sin descuento.
  - Sin secuencia: `pendiente`/`sin_numeros`. e-CF suspendido: `sin_ecf`. En las dos la venta se cobra.
  - Dos artículos, uno exento: un solo comprobante con dos líneas.
  - `compra_resolver`: con respuesta nueva emite; si resultó contribuyente, `no_corresponde`; llamarla dos veces gasta un solo número y la segunda falla con `Este comprobante ya no está pendiente.`; un cajero sin `edit` no puede.
  - `compra_anotar`: acepta `E410000000005`; rechaza `B1100000001`, `E310000000005`, uno repetido y una fecha futura o anterior a la operación.
- [ ] **Step 2:** correr → falla. **Step 3:** implementar. **Step 4:** correr esta y `trade_in.sql` → pasan.
- [ ] **Step 5:** correr `hotel.sql` y `restaurante.sql` con las migraciones → pasan **sin** cambiar huellas.
- [ ] **Step 6: Commit** `feat: el comprobante de compras nace con la venta`.

---

### Task 5: Base de datos: anular, notas y reemitir

**Files:** Create `supabase/migrations/20270101120000_compra_anular.sql`. Modify `supabase/tests/comprobante_compra.sql`.

**Interfaces — Consumes:** `_compra_emitir`. **Produces:**
- `_compra_devolver(p_ids uuid[])`, interna; la llama `_trade_in_devolver` (desde la viva) al final.
- Trigger `compra_al_responder_dgii`, después de cambiar `ecf_documentos.estado` de un tipo 41 a aceptado, aceptado condicional o rechazado.
- `compra_reemitir(p_id uuid) → text` (el número nuevo): solo administrador, solo rechazados; conserva `issued_on` y marca `reemplazado_por`, como `reemitir_ecf`.

| El comprobante está | Al volver artículos |
|---|---|
| `pendiente`, o `emitido` con el documento rechazado | Se quitan esas líneas y se recalcula; sin líneas → `cancelado` |
| `emitido` y aceptado | Nota por esas líneas; toma su E34 enseguida |
| `emitido` y sin respuesta | Nota `pendiente`/`espera_original`: con la aceptación toma su E34; con el rechazo se cancela y se aplica la primera fila |
| `externo` | Nota `pendiente`/`externo`, que se cierra con `compra_anotar` (número `E34…`) |

- [ ] **Step 1: Pruebas que fallan** (bloque N), todas con `annul_sale`: las cuatro filas con todos y con parte de los artículos; ninguno vuelve (vendido, o `none`) → el comprobante no cambia; anular y que después la DGII rechace el E41 → nota `cancelado`, comprobante `cancelado`, ningún E34 gastado; sin secuencia E34 al aceptar → `sin_numeros`, sin error en la actualización del documento, y `compra_resolver` la emite luego; reemitir uno rechazado da otro número y deja uno solo vigente; una venta sin artículos se anula como hoy.
- [ ] **Step 2:** falla. **Step 3:** implementar. **Step 4:** pasan esta, `trade_in.sql`, `hotel.sql` y `restaurante.sql`, sin cambiar huellas.
- [ ] **Step 5: Commit** `feat: anular, notas y reemision del comprobante de compras`.

---

### Task 6: Funciones del servidor

**Files:** Modify `supabase/functions/ecf-emitir/index.ts`, `supabase/functions/_shared/documentos.ts`, `supabase/functions/send-sale-receipt/index.ts:213`, `src/lib/ecf-client.ts`, `src/lib/documentos-venta.ts`, `src/components/sharing/compartir-documento.tsx`, `scripts/tests/documentos-edge.test.mjs`, `scripts/tests/documentos-venta.test.mjs`.

**Interfaces — Consumes:** `datosDeCompra` (T2), tablas (T3). **Produces:** `emitirEcf({ purchaseReceiptId })`; `DocumentoVenta` suma `'compra'`.

- [ ] **Step 1: Pruebas que fallan:** `rutaDelDocumento(e, v, 'compra')` = `e/v-compra.pdf`; se descarga como `comprobante-de-compra.pdf`; 15 días de validez; `mensajeWhatsApp('compra', …)` empieza con «Le compartimos el comprobante de compra del artículo que entregó en»; servidor y navegador coinciden.
- [ ] **Step 2:** falla. **Step 3:** implementar. `ecf-emitir`: 41 entra en `TIPOS_QUE_SE_EMITEN`; `cargarDatos` lee `purchase_receipt_id` y, si lo hay, sigue por un camino aparte (`cargarCompra`) para 41 y 34; el cuerpo admite `purchaseReceiptId`, con el acceso comprobado leyendo la tabla como el usuario.
- [ ] **Step 4:** `npm test` pasa. En esta máquina no hay Deno: lo que se pueda probar va en `_shared`, y tras desplegar se llama a cada función con una petición sin sesión y debe responder 401, no 500 (T11).
- [ ] **Step 5: Commit** `feat: emitir y compartir el comprobante de compras`.

---

### Task 7: Ajustes, secuencias y guía

**Files:** Create `src/hooks/use-comprobantes-compra.ts`, `src/components/compras/guia-compra-dialog.tsx`, `src/components/compras/regla-itbis-card.tsx`. Modify `src/lib/ecf.ts` (`ECF_NOMBRE`, `TipoSecuencia`, `TIPO_PREFIX_E`), `src/lib/ncf-secuencias.ts`, `src/components/admin/ecf-secuencias-section.tsx`, `src/components/company-profile/ncf-settings-card.tsx`, `src/app/(app)/settings/page.tsx`, `src/components/recibidos/tipos-tab.tsx`, `src/lib/supabase/mappers.ts`, `scripts/tests/ecf.test.mjs`.

**Interfaces — Produces:** `useReglaDeCompra(): { regla: ReglaItbis; historial: { regla; quien; cuando }[]; loading; guardar(regla, confirmado) }`; `<GuiaCompraDialog trigger />`.

- [ ] **Step 1: Prueba que falla:** `TIPO_PREFIX_E.compras === 'E41'`, `secuenciaExigeVencimiento(true, 'compras') === true` y `nombreDeEncf('E410000000001')` = «Comprobante de Compras Electrónico».
- [ ] **Step 2: Implementar.** La secuencia E41 se carga donde las demás; no aparece entre los tipos de venta del cobro. La tarjeta «ITBIS de los artículos que recibes» sale solo en empresas formalizadas con `trade-in`: las tres opciones con el ejemplo de RD$8,000, sus avisos, la nota del RST, la casilla de C, quién la cambió y cuándo; de solo lectura si no es administrador. En el tipo de artículo, el interruptor «Exento de ITBIS» (solo empresas formalizadas). La guía, con los cinco puntos del diseño.
- [ ] **Step 3:** `npm test`, `npm run typecheck` → pasan.
- [ ] **Step 4: Commit** `feat: ajuste de ITBIS, secuencia E41 y guia`.

---

### Task 8: El cobro

**Files:** Create `src/components/compras/cedula-de-quien-entrega.tsx`. Modify `src/components/pos/checkout-dialog.tsx`, `src/lib/checkout-reinicio.ts`, `src/context/sales-provider.tsx`, `src/components/pos/receipt-content.tsx`, `src/lib/supabase/mappers.ts`, `scripts/tests/checkout-reinicio.test.mjs`.

**Interfaces — Consumes:** T1, T6, T7; `consultarRncDgii`, `buscarClientePorDocumento`, `setCustomerRnc`. **Produces:**
```tsx
<CedulaDeQuienEntrega cliente={Customer} formalizada={boolean}
  onCliente={(c: Customer) => void} onSituacion={(s: SituacionDgii) => void} />
```

- [ ] **Step 1: Prueba que falla:** al cambiar de cliente se vacían los artículos (como hoy), salvo que el cambio venga de la cédula: `debeVaciarRecibidos({ abierto: true, clienteNuevo: 'b', clienteDeLaCedula: 'b' }) === false`, y `true` con otro cliente o con el cobro cerrado (`abierto: false`). Firma, en `checkout-reinicio.ts`: `debeVaciarRecibidos(o: { abierto: boolean; clienteNuevo?: string; clienteDeLaCedula: string | null }): boolean`.
- [ ] **Step 2: Implementar.** Con cédula en la ficha se muestra y se consulta sola; sin ella se escribe, se guarda en la ficha y, si es de otro cliente, se ofrece «Es de {nombre}. Usar ese cliente». Mientras consulta, «Consultando la DGII…» y el botón de cobrar espera, con `situacionDeDgii`; un RNC es `contribuyente` sin consultar. Todo el cobro usa `aplicarRegla(recibidos, …)`; con descuento, debajo del artículo va la línea de acordado, ITBIS y reconocido, también en el recibo. En una empresa no formalizada, solo el campo de la cédula. Tras guardar la venta se pide `emitirEcf({ purchaseReceiptId })` sin esperar la respuesta.
- [ ] **Step 3:** `npm test`, `npm run typecheck` → pasan. **Step 4: Commit** `feat: cedula y comprobante de compras en el cobro`.

---

### Task 9: Recibidos, el documento y los avisos

**Files:** Create `src/components/compras/comprobante-compra.tsx`, `estado-compra.tsx`, `compras-banner.tsx`. Modify `src/hooks/use-comprobantes-compra.ts`, `src/hooks/use-recibidos.ts`, `src/app/(app)/recibidos/page.tsx`, `src/components/recibidos/detalle-recibido-dialog.tsx`, `src/app/(app)/sales/detail/sale-receipt-client.tsx`, `src/components/sales/annul-sale-dialog.tsx`, `src/components/ecf/ecf-problemas-banner.tsx`, `src/app/(app)/authed-layout.tsx`, `src/lib/comprobante-compra.ts` y su prueba.

**Interfaces — Produces** (en `comprobante-compra.ts`):
```ts
export type ComprobanteCompra = { id: string; kind: 'compra' | 'nota'; status: EstadoCompra; motivo?: MotivoCompra; ncf?: string; saleId: string; documento: string; nombre: string; lineas: LineaDeCompra[]; base: number; itbis: number; itbisRetenido: number; total: number; operadoEl: string; emitidoEl?: string; ecf?: EcfDocumento; nota?: ComprobanteCompra };
export type AccionCompra = 'consultar' | 'emitir' | 'anotar' | 'reintentar' | 'reemitir';
export function estadoDeCompra(c: ComprobanteCompra): { etiqueta: string; explicacion: string; acciones: AccionCompra[]; porResolver: boolean };
export function avisoCompraAlAnular(c: ComprobanteCompra | undefined, vuelven: 'todos' | 'algunos' | 'ninguno'): string | null;
```

- [ ] **Step 1: Pruebas que fallan** de `estadoDeCompra` para cada estado y motivo (`dgii` → consultar y anotar; `sin_numeros` → emitir y anotar; `sin_ecf` → anotar; nota `externo` → anotar, con «Anúlalo donde lo emitiste»; nota `espera_original` → ninguna; documento rechazado → reemitir; con error o sin cupo → reintentar) y de `avisoCompraAlAnular` para cada fila de la tabla del diseño.
- [ ] **Step 2: Implementar.** En Recibidos, el estado en cada artículo, el filtro «Comprobante pendiente» (`?comprobante=pendiente`) y, en el detalle, lo acordado, lo reconocido, las acciones y el documento, con imprimir, PDF y enviar (`BotonesDocumento`, `documento="compra"`). El documento lleva emisor, persona, líneas, ITBIS retenido y el QR (sacar de `ReceiptEcf` la parte que dibuja el QR, sin cambiar lo que imprime la venta). El mismo bloque en el detalle de la venta. Emitir pasado el mes avisa que se consulte. El aviso de arriba cuenta los que tienen problemas siempre y los pendientes según `avisoDePendientes`; el de ventas deja de contar los de compras.
- [ ] **Step 3:** `npm test`, `npm run typecheck` → pasan. **Step 4: Commit** `feat: comprobante de compras en Recibidos y avisos`.

---

### Task 10: 606 e Impuestos

**Files:** Modify `src/lib/dgii-606.ts`, `src/app/(app)/reports/compras-606/page.tsx`, `src/app/(app)/reports/taxes/page.tsx`, `src/app/(app)/authed-layout.tsx:385`. Create `scripts/tests/dgii-606.test.mjs`.

**Interfaces — Produces:** `classify606(invoices, expenses, period, compras: ComprobanteCompra[] = [])` devuelve además `repetidos: string[]` (NCF con la misma cédula en dos fuentes); `kind` suma `'purchase_receipt'` y `'purchase_note'`; `totales606(rows): { compras; itbis; retenido; adelantar; itbisRetenido }`, donde las notas restan.

- [ ] **Step 1: Pruebas que fallan:**
  - Opción A: los 23 campos, en orden, `['00100000017','2','09','E410000000001','','20270110','20270110','0.00','8000.00','8000.00','1440.00','1440.00','0.00','0.00','1440.00','0.00','','0.00','0.00','0.00','0.00','0.00','05']`.
  - Emitido el 3 de febrero por una venta del 28 de enero: entra en febrero, con fecha de comprobante 20270203 y de pago 20270128.
  - Nota: NCF modificado = el E41, y resta en `totales606`.
  - Pendiente, cancelado o que no corresponde: no entra. Rechazado por la DGII: va a excluidos, con su motivo.
  - El mismo E41 anotado en Gastos sale en `repetidos`.
  - Sin comprobantes de compras, las filas de facturas y gastos salen iguales que hoy.
  - 607: una venta de 20,000 con 6,779.66 reconocidos lleva 6,779.66 en Permuta.
- [ ] **Step 2:** falla. **Step 3: Implementar.** Impuestos muestra «ITBIS retenido por pagar» y calcula `cobrado − adelantable + retenido`; cuenta todo el retenido del 606 (casilla 12), también el de Cuentas por Pagar. Compras (606) aparece con `payables` o `trade-in`.
- [ ] **Step 4:** `npm test` (incluida `dgii-607`) y `npm run typecheck` → pasan. **Step 5: Commit** `feat: comprobante de compras en el 606 e Impuestos`.

---

### Task 11: Verificación, producción y PR

- [ ] **Step 1:** `npm test`, `npm run typecheck`, `npm run build` y las suites SQL (`comprobante_compra`, `trade_in`, `hotel`, `restaurante`, `devoluciones`) en transacción revertida → todo pasa.
- [ ] **Step 2: Pedir permiso a Louis** para aplicar las tres migraciones y desplegar `ecf-emitir`, `receipt-link` y `send-sale-receipt`, en ese orden. Avisar que desde ese momento recibir un artículo exige la cédula en la ficha del cliente, aunque la pantalla nueva todavía no haya salido. Antes de aplicar, comprobar que las funciones vivas siguen siendo las que se parcharon (md5).
- [ ] **Step 3:** Tras aplicar y desplegar: políticas, permisos de `anon`, `get_advisors`, registros de la API sin errores nuevos, y una venta de la demo sin artículos que emita su E32 como siempre.
- [ ] **Step 4:** Navegador con la demo, en TesteCF: cargar una secuencia E41; un E41 aceptado con A, B y C; anular y ver aceptada una E34 total y otra parcial; un contribuyente; uno pendiente resuelto; imprimir, PDF; 606 e Impuestos; teléfono y escritorio. Si TesteCF rechaza `TablaFormasPago` o `TipoIngresos` en la nota, se ajusta en `armar-compra.ts` con su prueba.
- [ ] **Step 5: Pedir permiso a Louis** para subir la rama (`git push -u origin claude/comprobante-de-compras`) y abrir el PR en borrador, con el orden de salida y lo no confirmado. Actualizar la tarjeta de Trello y la memoria.
