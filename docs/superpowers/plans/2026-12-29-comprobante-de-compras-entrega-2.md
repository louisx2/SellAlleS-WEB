# Comprobante de Compras, entrega 2 — Plan de construcción

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Que un gasto o una factura de suplidor de una persona sin RNC emita solo su Comprobante de Compras (E41), con ITBIS e ISR retenidos, su anulación y su lugar en el 606 y en Impuestos.

**Architecture:** Se amplía `purchase_receipts`: además de una venta puede nacer de un gasto o de una factura. Dos RPC atómicas guardan el origen y el comprobante juntos; una tercera anula los dos. La cola, los pendientes, reintentar y reemitir son los de la entrega 1. En la web, un solo componente para los dos formularios.

**Tech Stack:** Next.js + TypeScript, Supabase (Postgres, RLS, Edge Functions en Deno), `node --test`, pruebas SQL en `supabase/tests`.

**Spec:** `docs/superpowers/specs/2026-12-29-comprobante-de-compras-2-design.md`

## Global Constraints

- Textos en español, sin nombrar al proveedor de e-CF. Nada fijo por empresa. El repo es público: sin datos de clientes ni detalles de seguridad.
- Empresa no formalizada: no ve nada fiscal y sus formularios quedan como hoy.
- Conceptos: `'bien'`, `'matricula'`, `'tecnico'`, `'profesional'`, `'alquiler'`. Tasas 0, 3, 3, 15, 15. Casilla 17: —, 04, 04, 02, 01.
- Vivo = `pendiente`, `emitido` o `externo`.
- Funciones existentes: partir de `pg_get_functiondef` de producción, con su huella md5. Nunca `supabase db push`.
- Función nueva: `revoke all … from public, anon, authenticated` y `grant` explícito. Las `_compra_*` no se le dan a `authenticated`.
- Pruebas SQL en transacción revertida, con `correr-suite.sh`. Las 26 de `comprobante_compra.sql` siguen pasando con las migraciones nuevas delante.
- Piden permiso de Louis: aplicar migraciones, desplegar `ecf-emitir`, subir la rama, abrir el PR.
- Commits con `Co-Authored-By: Claude Opus 5.6 <noreply@anthropic.com>`.

## Review Focus

1. Doble clic en «Registrar»: un solo gasto y un solo número (T7, T8: el botón se apaga mientras guarda).
2. Una factura con una línea de costo cero (regalía): entra al inventario y no rompe el comprobante (T4).
3. La DGII rechaza el E41 de un gasto ya anulado: ninguna nota queda esperando y nada queda vivo (T4).
4. Se edita desde la web vieja, o por la API, un gasto con comprobante vivo: la base lo rechaza (T3).
5. La regla o el interruptor del ISR cambian con el formulario abierto: no se guarda y el mensaje dice qué hacer (T3).

## Archivos

| Archivo | Responsabilidad |
|---|---|
| `src/lib/compra-persona.ts` | Conceptos, tasas, cuentas y avisos de los formularios (puro) |
| `src/lib/comprobante-compra.ts` | Origen del comprobante y textos por origen |
| `supabase/functions/_shared/ecf/armar-compra.ts` | Servicios, ISR, forma de pago y crédito en el e-CF |
| `supabase/migrations/20270102100000_compra_gastos.sql` | Columnas, ISR, registrar un gasto, candado |
| `supabase/migrations/20270102110000_compra_facturas.sql` | Registrar una factura, anular, resolver |
| `supabase/tests/compra_gastos.sql` | Pruebas SQL (`cg_resultado`) |
| `src/lib/dgii-606.ts` | Filas y totales con ISR |
| `src/hooks/use-compra-persona.ts` | Situación, regla, ISR y números para el formulario |
| `src/components/compras/persona-sin-rnc.tsx` | Los campos y el cuadro, para los dos formularios |
| `src/components/compras/quien-da-comprobante.tsx` | El selector de tres opciones |
| `src/components/compras/anular-compra-dialog.tsx` | Anular gasto o factura con motivo |

---

### Task 1: Cuentas y avisos

**Files:** Create `src/lib/compra-persona.ts`, `scripts/tests/compra-persona.test.mjs`. Modify `src/lib/comprobante-compra.ts`, `scripts/tests/comprobante-compra.test.mjs`.

**Interfaces — Produces:**
```ts
// compra-persona.ts (solo `import type`, y `calcularCompra` de './comprobante-compra.ts')
export type Concepto = 'bien' | 'matricula' | 'tecnico' | 'profesional' | 'alquiler';
export const CONCEPTOS: { valor: Concepto; nombre: string; ayuda: string; tasa: number; servicio: boolean; tipoIsr606: string; tipoGasto: string }[];
export const conceptoDe: (c: Concepto) => (typeof CONCEPTOS)[number];
export type Pago = { base: number; itbis: number; isr: number; total: number; neto: number; dgii: number };
export function calcularPago(montos: number[], o: { regla: ReglaItbis; exento: boolean; tasa: number; asumido: boolean }): Pago; // suma por línea
export function retieneIsrDeFabrica(rnc: string | undefined): boolean; // 9 dígitos
export function avisoDePersona(s: SituacionDgii, o: { ecfActiva: boolean; hayNumeros: boolean | null }): { tono: 'ok' | 'aviso'; texto: string } | null;
// comprobante-compra.ts
export type OrigenCompra = 'venta' | 'gasto' | 'factura';
ComprobanteCompra: + origen: OrigenCompra; saleId?, expenseId?, supplierInvoiceId?; concepto: Concepto; tasaIsr: number; isr: number; tipoGasto: string; formaPago: string
LineaDeCompra: tradeInId?: string; isr: number
export const estaVivo: (c?: ComprobanteCompra) => boolean;
export function avisoAlAnularCompra(c: ComprobanteCompra): string; // para el diálogo de T7
```
`tipoGasto` sugerido: bien `09`, matricula `10`, tecnico y profesional `02`, alquiler `03`.

- [ ] **Step 1: Pruebas que fallan** — en `compra-persona.test.mjs`:
  - las cuatro filas de «Cuentas» del diseño, con `calcularPago([5000], …)`;
  - `exento` con cada regla: ITBIS 0 y el ISR sobre lo acordado;
  - tasa 0 y `asumido` con regla `descuento`: `{ base: 5000, itbis: 900, isr: 0, neto: 5000 }`;
  - `neto + isr === base` y `base + itbis === total` con montos `[0.01, 33.33, 100.01, 7999.99]`, las tres reglas, tasas 0/3/15, asumido sí y no;
  - `[33.33, 33.33, 33.33]` redondea por línea (ITBIS 18.00, no 17.998);
  - `retieneIsrDeFabrica`: `'1-30-00000-1'` sí, cédula y vacío no;
  - `avisoDePersona`: contribuyente dice «Elige «Me dio su factura»»; los otros tres dicen «Puedes guardar».
  - En `comprobante-compra.test.mjs`: `estadoDeCompra` rechazado de un gasto dice «anula el gasto», de una factura «ficha del suplidor», de una venta como hoy; `estaVivo`; `avisoAlAnularCompra` por cada fila de «Anular».
- [ ] **Step 2:** `node --test scripts/tests/compra-persona.test.mjs` → FAIL, módulo no existe.
- [ ] **Step 3: Implementar.** Asumido con tasa: `base = redondeo(pagado / (1 − tasa/100))`, `isr = base − pagado`. Asumido con `descuento`: se usa `empresa`. En centavos, como `calcularCompra`.
- [ ] **Step 4:** `npm test` → todo pasa. `npx tsc --noEmit` → 0.
- [ ] **Step 5: Commit** `feat(compras): cuentas del pago a una persona sin RNC`

### Task 2: El e-CF con servicios, ISR y crédito

**Files:** Modify `supabase/functions/_shared/ecf/armar-compra.ts`, `supabase/functions/ecf-emitir/index.ts:124`, `scripts/tests/ecf-armar-compra.test.mjs`.

**Interfaces — Produces:** `FilaCompra` y `DatosCompra` con `concept`, `payment_form`, `due_on`, `isr_retenido`; cada línea con `isr?`.

- [ ] **Step 1: Pruebas que fallan**
  - Servicio con ISR: `IndicadorBienoServicio: 2`, `Retencion: { …Percepcion: 1, MontoITBISRetenido: 900, MontoISRRetenido: 150 }`, `TotalITBISRetenido: 900, TotalISRRetencion: 150` en ese orden y al final de `Totales`.
  - `matricula` con ISR 150: línea `IndicadorBienoServicio: 1` y ningún campo de ISR.
  - Servicio sin ISR: sin `MontoISRRetenido` ni `TotalISRRetencion`.
  - Forma de pago 606 → e-CF: `01→1, 02→2, 03→3, 05→6, 06→7, 07→8`.
  - `04`: `TipoPago: 2`, `FechaLimitePago` = `due_on`, o la emisión más 30 días si falta o es anterior; sin `TablaFormasPago`.
  - La nota de un servicio lleva el mismo ISR; la de un crédito va con `TipoPago: 1`, sin fecha límite.
  - Una fila sin los campos nuevos (la función nueva con la base vieja) da el mismo JSON que hoy.
- [ ] **Step 2:** `node --test scripts/tests/ecf-armar-compra.test.mjs` → fallan los nuevos.
- [ ] **Step 3: Implementar.** El orden sigue el esquema: `TipoPago`, `FechaLimitePago`, `TablaFormasPago`.
- [ ] **Step 4:** `npm test` → pasa. **Step 5: Commit** `feat(ecf): E41 de servicios, con ISR y a crédito`

### Task 3: La base: registrar un gasto

**Files:** Create `supabase/migrations/20270102100000_compra_gastos.sql`, `supabase/tests/compra_gastos.sql`.

**Interfaces — Produces:**
```sql
purchase_receipts: sale_id nullable; expense_id, supplier_invoice_id (on delete cascade); concept default 'bien';
  isr_rate, isr_retenido default 0; expense_type default '09'; payment_form default '05'; due_on
  -- un solo origen; un solo comprobante vivo por gasto y por factura
expenses, supplier_invoices: voided_at, voided_by, voided_by_name, void_reason  -- como supplier_payments
purchase_tax_rules: rule nullable, retiene_isr boolean; exactamente una de las dos
compra_retiene_isr(company) → boolean        compra_guardar_isr(p_retiene boolean) → void  (authenticated)
compra_tasa_isr(concepto) → numeric
compra_calcular_pago(p_acordado, p_regla, p_exento, p_tasa, p_asumido, out base, out itbis, out isr, out neto)
_compra_permiso(p_branch, p_modulo, p_accion) → boolean
_compra_preparar(p_company, p_branch, p_documento, p_nombre, p_concepto, p_lineas jsonb, p_exento, p_asumido, p_total, p_isr) → purchase_receipts
compra_registrar_gasto(p_branch_id, p_fecha date, p_descripcion, p_categoria, p_tipo_gasto, p_forma_pago, p_documento, p_nombre,
  p_concepto, p_acordado, p_exento, p_asumido, p_total, p_isr, p_expense_id default null) → uuid del comprobante  (authenticated)
compra_proteger_origen()  -- trigger en expenses y supplier_invoices, SECURITY INVOKER
```

- [ ] **Step 1: Pruebas que fallan** (`G1…`, molde de `comprobante_compra.sql`):
  - G1 las mismas cuentas de T1. G2 ISR de fábrica por largo del RNC; solo un administrador lo cambia; el historial no pisa la regla del ITBIS y `compra_regla` no devuelve null.
  - G3 gasto técnico: gasto 5,900 con ITBIS 900 y sin NCF, comprobante emitido con 150 de ISR y su documento 41 en la cola.
  - G4 sin respuesta: pendiente `dgii`, sin descuento aunque la regla sea B. G5 contribuyente, cédula mala, sin nombre, fecha futura, empresa no formalizada: no se guarda nada.
  - G6 total o ISR distintos a los de la base: «El cálculo cambió. Revisa el cuadro y vuelve a guardar.», sin gasto a medias.
  - G7 completar un gasto sin comprobante; con uno vivo, no.
  - G8 por la API, con un comprobante vivo: cambiar el monto o borrar falla y cambiar la descripción pasa; sin comprobante todo sigue igual.
  - G9 permisos: el cajero con `expenses: [view]` no registra; con `create`, sí; nada para `anon` ni las internas.
- [ ] **Step 2:** `bash $W1/correr-suite.sh cg_resultado <migración> supabase/tests/compra_gastos.sql` → falla sin la migración.
- [ ] **Step 3: Implementar.** El candado mira `current_user in ('anon','authenticated')` y compara `to_jsonb(new) - libres` con `to_jsonb(old) - libres`; libres: `description, category, notes, amount_paid, status, payment_date, balance`. Un anulado no cambia para nadie.
- [ ] **Step 4:** pasa G; `comprobante_compra.sql` y `trade_in.sql` con la migración delante → siguen en 26 y 40.
- [ ] **Step 5: Commit** `feat(compras): registrar un gasto con su comprobante`

### Task 4: La base: facturas, anular y resolver

**Files:** Create `supabase/migrations/20270102110000_compra_facturas.sql`. Modify `supabase/tests/compra_gastos.sql`.

**Interfaces — Produces:**
```sql
compra_registrar_factura(p_branch_id, p_supplier_id, p_fecha date, p_numero, p_vence date, p_tipo_gasto, p_forma_pago, p_notas,
  p_documento, p_concepto, p_descripcion, p_acordado, p_items jsonb, p_exento, p_asumido, p_total, p_isr,
  p_contado boolean, p_metodo, p_referencia) → uuid del comprobante  (authenticated)
compra_anular(p_id uuid, p_motivo text) → void  (authenticated)
_compra_devolver_uno(p_id uuid, p_ids uuid[])  -- p_ids null = todo; `_compra_devolver` lo llama por cada comprobante
```
Rehechas desde la viva: `_compra_lineas` (+ isr; una línea sin artículo siempre vuelve), `_compra_quitar`, `_compra_devolver`, `_compra_pendiente` (permiso del origen), `compra_resolver`, `_compra_refrescar` (la factura toma la ficha del suplidor; el gasto no cambia), `compra_reintentar` y `compra_reemitir` (texto), `get_consolidated_dashboard` (sin los anulados).

- [ ] **Step 1: Pruebas que fallan**
  - F1 a crédito: factura con ITBIS e ISR retenidos, balance = neto, `due_on` = vencimiento. F2 al contado: pagada con el neto y su salida de caja.
  - F3 con productos: una línea por producto, sube el inventario, la de costo cero no va en el comprobante. F4 la cédula escrita queda en la ficha del suplidor; con cédula en la ficha manda la ficha.
  - F5 lo inválido no deja factura: suplidor de otra empresa, módulo apagado, servicio con productos.
  - A1 anular pendiente → cancelado, sin nota. A2 aceptado → nota E34 por el total con su ISR. A3 en espera y luego rechazado → los dos cancelados. A4 emitido fuera → nota por anotar. A5 factura con pagos → «Anula primero los pagos»; sin ellos, sí. A6 el de una venta no se anula por aquí. A7 permiso `delete`, motivo obligatorio, dos veces no.
  - A8 anulado: no recibe abonos, no se borra por la API y no suma en `get_consolidated_dashboard`.
  - R1 pendiente que resulta contribuyente: gasto 5,000 sin ITBIS y editable; factura sin retenciones y con su estado al día. R2 corregir la ficha del suplidor y reemitir. R3 quien tiene `expenses: edit` y no Recibidos resuelve el suyo, y al revés no.
- [ ] **Step 2:** fallan. **Step 3: Implementar.** **Step 4:** pasan todas, más `comprobante_compra` 26, `trade_in` 40, `hotel` 170, `restaurante` 67, `devoluciones` 27.
- [ ] **Step 5: Commit** `feat(compras): facturas de suplidor sin RNC, anular y resolver`

### Task 5: 606 e Impuestos

**Files:** Modify `src/lib/dgii-606.ts`, `scripts/tests/dgii-606.test.mjs`, `src/app/(app)/reports/compras-606/page.tsx`, `src/app/(app)/reports/taxes/page.tsx`, `src/lib/types.ts` (`Expense` y `SupplierInvoice`: `compra?: ComprobanteCompra`, `anulado?: { cuando: Date; quien?: string; motivo: string }`).

**Interfaces — Produces:** `totales606(rows)` + `isrRetenido`. `Dgii606Row.retenido` incluye el ISR.

- [ ] **Step 1: Pruebas que fallan:** servicio técnico → casillas 3 `02`, 8 `5000.00`, 9 `0.00`, 12 `900.00`, 17 `04`, 18 `150.00`, 23 `01`; matrícula → casilla 9 y 17 `04`; alquiler `01`, profesional `02`; la venta da los 23 campos de hoy; una factura con comprobante vivo no sale ni en filas ni en excluidos, y con `no_corresponde` sale «Sin NCF»; la nota resta el ISR; `motivoFuera` nombra la sección de su origen.
- [ ] **Step 2–4:** fallan, implementar, `npm test` y `tsc` pasan. Tarjeta «ISR retenido por pagar (IR-17)» en Impuestos; en el 606, orígenes «Comprobante de compra» y «Nota de comprobante de compra» y textos al día.
- [ ] **Step 5: Commit** `feat(606): comprobantes de Gastos y Cuentas por Pagar, con su ISR`

### Task 6: Lectura y guardado en la web

**Files:** Modify `src/lib/supabase/mappers.ts`, `src/hooks/use-comprobantes-compra.ts`, `src/context/expense-provider.tsx`, `src/context/payables-provider.tsx`. Create `src/hooks/use-compra-persona.ts`.

**Interfaces — Produces:**
```ts
useExpenses(): expenses (vigentes), anulados; addExpenseAPersona(d: GastoAPersona): Promise<string>;  // id del comprobante
usePayables(): invoices (vigentes), anuladas; addInvoiceAPersona(d: FacturaAPersona): Promise<string>;
anularCompra(id: string, motivo: string): Promise<void>;            // use-comprobantes-compra
useReglaDeCompra(): + retieneIsr, guardarIsr(retiene); aplica = empresa formalizada; `historial` con los dos cambios
useCompraAPersona(o: { activo; documento: string; montos: number[]; concepto; exento; asumido }):
  { situacion, consultar, pago: Pago | null, aviso, listo: boolean, sinLeer: boolean, nombreConocido?: string }
comprasPorResolver(): + origen
leerCompras: acepta { ids }  // también para volver a leer uno tras una acción
```

- [ ] **Step 1:** implementar; tras guardar, `emitirEcf({ purchaseReceiptId })` sin esperar a que termine, como en el cobro.
- [ ] **Step 2:** `npm test`, `npx tsc --noEmit` → 0. **Step 3: Commit** `feat(compras): leer y guardar comprobantes de gastos y facturas`

### Task 7: Gastos

**Files:** Create `quien-da-comprobante.tsx`, `persona-sin-rnc.tsx`, `anular-compra-dialog.tsx` en `src/components/compras/`. Modify `src/components/expenses/*`, `src/app/(app)/expenses/page.tsx`, `src/components/compras/comprobante-compra.tsx`.

- [ ] **Step 1:** el diálogo con las tres opciones; con «Es una persona sin RNC», `PersonaSinRnc` con el cuadro del diseño. «Registrar gasto» se apaga mientras se consulta a la DGII, si es contribuyente o mientras guarda.
- [ ] **Step 2:** la lista: NCF del comprobante o su estado; anulados con «Anulado» y tachados; acciones «Ver comprobante», «Anular»; sin Editar ni Eliminar con uno vivo. `?comprobante=pendiente` filtra los que hay que resolver.
- [ ] **Step 3:** `ComprobanteDeCompra` por origen: permiso, renglón de ISR, «Le pagas a», documento con «Pagado a», imprimir y PDF sin venta.
- [ ] **Step 4:** `npm test`, `tsc` → pasan. **Step 5: Commit** `feat(gastos): comprobante para personas sin RNC`

### Task 8: Cuentas por Pagar

**Files:** Modify `src/components/payables/payable-invoice-dialog.tsx`, `payable-columns.tsx`, `payable-actions.tsx`, `payable-detail-dialog.tsx`, `src/app/(app)/payables/page.tsx`.

- [ ] **Step 1:** el mismo selector y componente; el nombre es el del suplidor. Con un servicio se esconden los productos y se pide «Qué trabajo hizo». Lo fiscal a mano se esconde.
- [ ] **Step 2:** lista, detalle, anular y filtro como en Gastos; «Todas» muestra las anuladas.
- [ ] **Step 3:** `npm test`, `tsc` → pasan. **Step 4: Commit** `feat(cuentas-por-pagar): comprobante para personas sin RNC`

### Task 9: Ajustes, aviso y guía

**Files:** Modify `regla-itbis-card.tsx`, `compras-banner.tsx`, `guia-compra-dialog.tsx` en `src/components/compras/`.

- [ ] **Step 1:** tarjeta «Compras a personas sin RNC» con el interruptor de ISR; opción C con el texto del RST; el aviso con un botón por sección que tenga pendientes; la guía con «Cuánto se le retiene».
- [ ] **Step 2:** `npm test`, `tsc` → pasan. **Step 3: Commit** `feat(compras): ajuste del ISR, aviso por sección y guía`

## Cierre

- `npm test`, `npx tsc --noEmit`, `npx next build` (con `next dev` apagado).
- Todas las suites SQL de T4 otra vez.
- Navegador, solo en la empresa demo y **después** de que Louis autorice las migraciones: gasto técnico, gasto con cada regla, factura a crédito y al contado, pendiente, anular, 606, Impuestos, Ajustes, teléfono y modo oscuro.
- TesteCF, después de que autorice `ecf-emitir`: un E41 de servicio con ISR, uno a crédito y su nota.
