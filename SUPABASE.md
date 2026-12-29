# SellAlleS — Backend Supabase (nube)

Proyecto en la nube. **La app ya usa este backend**: auth, providers de datos,
ventas con NCF automático y abonos de crédito están conectados.

## Conexión

- Project ref: `qwpjclqinruhtxgkrxwr`
- URL: `https://qwpjclqinruhtxgkrxwr.supabase.co`
- Clave publishable (segura, protegida por RLS): ya está en `.env.local`
- Región: us-east-1

## Modelo multi-empresa (multi-tenant)

Base de datos compartida con aislamiento por `company_id` vía Row Level Security (RLS).
Cada usuario solo ve y modifica datos de su propia empresa. Un `super_admin`
(dueño del SaaS) puede ver/gestionar todas las empresas.

Funciones helper (SECURITY DEFINER) usadas por las políticas:
- `current_company_id()` — empresa del usuario actual.
- `is_super_admin()` — si el usuario actual es administrador de la plataforma.

## Tablas

Plataforma (SaaS): `plans`, `companies`, `subscriptions`
Empresa (tenant): `branches`, `profiles`, `roles`, `customers`, `suppliers`,
`products`, `expenses`, `sales`, `sale_items`, `credit_payments`,
`financing_installments`, `ncf_sequences`, `supplier_invoices`,
`supplier_invoice_items`, `supplier_payments`

Todas las tablas tenant llevan `company_id` y tienen RLS activado.

## Formalización DGII (OPCIONAL)

Una empresa puede operar sin estar formalizada en DGII. Campos en `companies`:
- `rnc` (nullable) — RNC, solo si está formalizada.
- `is_formalized` (default false) — si está formalizada en DGII.
- `ncf_enabled` (default false) — si emite comprobantes fiscales (NCF/e-CF).

Mientras `ncf_enabled = false`, las ventas se registran sin NCF (`sales.ncf` queda
nulo). Al formalizarse, se activa `ncf_enabled`, se cargan las secuencias en
`ncf_sequences` y las ventas empiezan a emitir comprobantes.

## Planes sembrados

- Gratis (RD$0): 1 sucursal, 2 usuarios.
- Pro (RD$1,500): 3 sucursales, 10 usuarios, financiamiento.
- Empresarial (RD$4,500): ilimitado, e-CF DGII, soporte prioritario.

## Notas de seguridad (advisors)

Quedan 2 avisos WARN: `authenticated` puede ejecutar `current_company_id()` e
`is_super_admin()`. Es intencional y seguro: RLS las necesita y solo devuelven datos
del propio usuario. Si se quiere cero avisos, moverlas a un esquema `private` no
expuesto por la API.

## Grants en migraciones nuevas (cambio de Supabase del 30-oct-2026)

Hasta el 30 de octubre de 2026, todo lo que `postgres` crea en `public` recibe
permisos automáticos para `anon`, `authenticated` y `service_role` (default
privileges de tablas, secuencias y funciones). Desde esa fecha Supabase los
quita: **una tabla o función nueva no es accesible por el Data API hasta que la
migración le dé `grant`**, y PostgREST responde `42501 permission denied`. Lo
que ya existe conserva sus grants; un `create or replace function` sobre una
función existente también conserva los suyos.

Toda migración nueva sigue estas reglas:

- **Tabla nueva → grants en la misma migración**, junto al RLS, y solo los
  verbos que la tabla necesita:

  ```sql
  create table public.nueva_tabla ( ... );
  alter table public.nueva_tabla enable row level security;

  grant select, insert, update, delete on public.nueva_tabla to authenticated;
  grant select, insert, update, delete on public.nueva_tabla to service_role;
  ```

- **`anon` no va por defecto.** Casi todo es dato de empresa; solo se le da
  `select` si una pantalla sin sesión lee la tabla directo.
- **`service_role` también necesita el grant.** Se salta RLS, no los grants, y
  es la clave que usan las edge functions.
- **Se acabó "revocar lo que sobra".** `platform_settings`, `support_tickets`,
  `platform_email_log` y `receipt_links` se escribieron confiando en el grant
  automático y quitando verbos con `revoke`. En una tabla nueva ese patrón la
  deja sin ningún acceso: hay que conceder los verbos que sí van (el
  equivalente de `platform_settings` sería `grant select, update ... to
  authenticated`).
- **Función nueva → `grant execute` explícito** a quien la llama
  (`authenticated`, `service_role`). Incluye las helpers que usan las políticas
  RLS: si `authenticated` no puede ejecutarla, la consulta entera falla. Las
  funciones de trigger no lo necesitan (y ya se les revoca).
- **Secuencias:** si la tabla usa `serial`/`bigserial` o una secuencia propia,
  `grant usage, select on sequence ... to authenticated, service_role`. Con
  `uuid default gen_random_uuid()` o `identity` no hace falta.

Para comprobar una tabla después de aplicar la migración:

```sql
select grantee, privilege_type
from information_schema.role_table_grants
where table_schema = 'public' and table_name = 'nueva_tabla';
```

Para confirmar que el cambio ya llegó al proyecto, esta consulta debe dejar de
listar a `anon`/`authenticated`/`service_role` en las filas de `public`:

```sql
select pg_get_userbyid(defaclrole), defaclobjtype, defaclacl
from pg_default_acl
where defaclnamespace = 'public'::regnamespace;
```

## Asignación de NCF (migración `ncf_assignment_trigger`)

El trigger `trg_set_sale_ncf` (BEFORE INSERT en `sales`) llama a `assign_ncf`:
si la empresa tiene `ncf_enabled`, toma con lock (`FOR UPDATE`) la secuencia
activa de `ncf_sequences` que coincida con `tipo` = `ncf_type` de la venta
('consumer' o 'fiscal'), arma `prefix + número de 8 dígitos` (p. ej.
`B0200000001`) e incrementa el contador — todo dentro de la transacción del
insert, sin saltos ni duplicados. Si `ncf_enabled` es false, la venta queda
con `ncf` NULL. Para empezar a emitir: activar `ncf_enabled` en la empresa y
cargar filas en `ncf_sequences` (tipo 'consumer' prefix 'B02', tipo 'fiscal'
prefix 'B01', con su rango autorizado por DGII).

## Unidad de medida y cantidades decimales (migración `products_unit_of_measure`)

`products.unit` (text + CHECK, default `'und'`) define la unidad de medida del
producto y con ella si admite cantidades fraccionadas: las contables (`und`,
`caja`, `doc`, `par`, `rollo`, `saco`, `paq`) solo enteros; las medibles (`lb`,
`kg`, `g`, `oz`, `qq`, `m`, `pie`, `yd`, `plg`, `gal`, `l`, `ml`) hasta 3
decimales. Esa escala no es casual: `products.stock` y `sale_items.quantity`
ya eran `numeric(12,3)`, así que **la base siempre admitió decimales** — lo que
faltaba era el catálogo y desbloquear la captura en el cliente.

El catálogo vive en el código (`src/lib/units.ts`), no en una tabla editable;
el CHECK es red de seguridad. `sale_items.unit` y `quote_items.unit` guardan
una **copia** de la unidad al vender/cotizar (sin CHECK) para que un recibo
histórico se reimprima igual aunque el producto cambie de unidad o se elimine.

Reglas al tocar cantidades: toda aritmética pasa por `roundQty` (3 decimales,
la misma escala de la columna) y todo render por `formatQty`/`formatQuantity`.
`numeric(12,3)` redondea en silencio **antes** de que el trigger antisobreventa
lea `NEW.quantity`, así que si el cliente admitiera 4 decimales el stock
descontado no sería el mostrado.

⚠️ `create_sale_with_items` necesita castear `payment_method`, `payment_status`
y `ncf_type` a sus ENUM: el cuerpo de una función plpgsql no se valida al
crearla, así que omitir los casts solo revienta al vender (ver migración
`fix_create_sale_with_items_enum_casts`).

## Productos sin inventario (migración `products_without_stock`)

`products.tracks_stock` (default `true`). En `false` el producto no maneja
existencias — plato preparado, servicio, tarifa —: se vende siempre, no
descuenta stock y nunca aparece agotado. Su `stock` queda en 0 y no representa
mercancía, así que se excluye de la valorización de inventario y de las
alertas de bajo stock.

Cuatro puntos de la base lo respetan: el trigger `decrement_product_stock_for_sale_item`
(sale temprano, igual que con las líneas sin producto), `annul_sale` (no repone
lo que nunca se descontó), `handle_service_item_stock` y `create_supplier_invoice`
(no suman existencias). En el cliente hay que mirar `tracksStock` antes de
cualquier comparación contra `stock`.

Fase 1 de la idea de restaurante. La fase 2 son las **recetas**: vender una
hamburguesa descontaría 1 pan y 150 g de carne, mediante una tabla
producto→ingredientes; se construirá sobre esta misma bandera.

## Precios con ITBIS incluido (migración `branch_itbis_included`)

`branches.itbis_included` (default false) configura por sucursal si los
precios de venta ya traen el 18%: el POS desglosa el impuesto hacia adentro
(base = precio / 1.18) sin cambiar el total. En false, el ITBIS se suma
encima (comportamiento clásico). El modo se congela por venta en
`sales.itbis_included` para que los recibos históricos siempre desglosen
igual. El cálculo vive en el cliente (`useCart` en
`src/context/cart-provider.tsx`); `sales.subtotal` guarda siempre la base
sin impuesto y `sales.itbis_amount` el ITBIS, en ambos modos.

Se configura en Ajustes → "Impuestos de la sucursal actual"
(`src/components/company-profile/tax-settings-card.tsx`), con un diálogo para
el resto de las sucursales. La tarjeta solo aparece con el módulo POS o
Cotizaciones activo (son los únicos que cobran con ITBIS) y solo los
administradores pueden cambiar el modo.

## Caja por sucursal (migraciones `caja_por_sucursal` y `caja_por_sucursal_en_los_cobros`)

El control de efectivo se decide en dos niveles, y hacen falta los dos:

- `company_modules.caja` — si la EMPRESA ve el módulo (menú, `/caja`, ajustes).
- `branches.caja_enabled` — si ESA sucursal exige caja abierta para mover
  efectivo. Default `false`, que es lo que protege a las sucursales que ya
  existían: encender el módulo no les cambia la rutina de un día para otro.

Una empresa puede tener una sucursal con caja y otras sin ella (el caso de
Pujols Group). Por eso ningún cobro debe preguntar solo por el módulo: hacerlo
dejaba a las sucursales sin caja pidiendo abrir una que no usan y que ni
siquiera les aparece en el menú.

El criterio vive en `caja_blocks_cash(p_company_id, p_branch_id)`: bloquea si la
empresa usa caja **y** la sucursal la exige **y** no hay ninguna abierta. Sin
sucursal bloquea igual, porque no hay caja que comprobar. Lo consultan las RPC
`register_sale_payment`, `register_customer_payment`, `register_loan_payment`,
`register_supplier_payment` y `annul_sale` (devolución en efectivo). El trigger
`fn_require_open_caja_for_cash_sale` — ventas en efectivo y abonos iniciales en
efectivo — aplica el mismo criterio con sus propias comprobaciones, apoyado en
`branch_uses_caja()` y `has_open_caja()`.

En el navegador el mismo criterio sale de un solo sitio, `CajaProvider`
(`cashBlocked` y `branchUsesCaja`), para que ninguna pantalla pida caja donde la
sucursal no la usa.

## Cuentas por Pagar / Compras (migración `payables_module`)

Facturas de suplidores a nivel documento con los campos del Formato 606 de
DGII (tipo de gasto 01-11, NCF recibido, ITBIS facturado/retenido,
retención ISR, ISC, propina, forma de pago 01-07). Módulos configurables por
empresa: `payables` (el módulo) y `purchases` (flag: las líneas con
`product_id` suman `products.stock` al registrar la compra).

- `supplier_invoices` — `balance` es columna generada:
  `total - itbis_retenido - isr_retention_amount - amount_paid` (las
  retenciones se remiten a DGII, no al suplidor). `status`
  pending/partial/paid lo escriben SOLO las RPCs. NCF único por
  (company, supplier) vía índice parcial. RLS: INSERT exige
  `is_module_enabled(company_id, 'payables', false)`; DELETE solo con
  `amount_paid = 0`.
- RPC `create_supplier_invoice(...)` — valida suplidor/NCF/retenciones,
  calcula `total` en el servidor, inserta factura + items, suma stock si
  `purchases` está activo, y registra el pago inicial si `p_initial_payment > 0`.
- RPC `register_supplier_payment(p_invoice_id, p_amount, p_method,
  p_branch_id, p_notes, p_reference)` — lock de la factura, valida contra
  `balance`, actualiza `amount_paid`/`payment_date`/`status`. Con método
  `cash` donde la sucursal usa caja: exige caja abierta e inserta un
  `caja_movements` tipo 'out' ("Pago a suplidor: …") para que el cierre cuadre.
- Roles: el rol de sistema `admin` incluye el recurso `payables`
  (backfill + `seed_system_roles()` actualizado). `seed_system_roles` ya no es
  ejecutable vía REST (revoke en migración `payables_hardening`).
- El Formato 606 (TXT pipe-delimited) se genera en el cliente desde
  `src/lib/dgii-606.ts` + `/reports/compras-606`, solo para empresas con
  `is_formalized`.

## Motor de crédito y financiamiento (migración `credit_financing_engine`)

Los montos se calculan SIEMPRE en el servidor; el navegador solo propone
parámetros (tasa y cantidad de cuotas) y muestra estados.

- **`trg_before_sale_credit`** (BEFORE INSERT en `sales`, antes de `trg_set_sale_ncf`
  por orden alfabético): para ventas `credit`/`in_financing` exige cliente,
  valida `customers.credit_limit` (NULL = sin límite) con lock del cliente, y
  para financiamiento **recalcula** `financing_details` con interés simple
  mensual (`interés = principal × tasa% × cuotas`), guardando también
  `downPayment`. Si el límite se excede, la venta se rechaza con mensaje en
  español (llega al toast del POS).
- **`trg_after_sale_credit`** (AFTER INSERT en `sales`): sube
  `customers.credit_balance` (deuda = principal + interés para financiamiento;
  total − inicial para crédito) y genera las cuotas en `financing_installments`
  (vencimiento según la frecuencia desde la fecha de venta, o desde el primer
  pago elegido en el POS; la última cuota absorbe el redondeo para que la suma
  sea exacta).
- **`apply_payment_to_sale(sale_id, monto)`** (interno, sin EXECUTE para
  `authenticated`): el único motor que aplica dinero a una venta. Cobra primero
  la **mora** con la política congelada en el plan, luego capital FIFO a las
  cuotas, y sube `sales.amount_paid` solo con el capital. Devuelve el detalle de
  la aplicación para poder revertirla cuota por cuota. No recibe tasa ni fecha:
  las resuelve de la venta, para que no haya dos maneras de decidir qué se cobra.
- **RPC `register_sale_payment(sale_id, amount, method, branch_id, notes, reference)`**
  (SECURITY DEFINER): abono a una venta. Valida acceso con `can_collect_sale()`,
  que replica la policy de `sales`, y comprueba que la sucursal del cobro sea de
  la empresa. El usuario se captura en servidor (`auth.uid()`). Devuelve jsonb
  para el recibo de abono.
- **RPC `register_customer_payment(customer_id, amount, method, branch_id, notes, reference)`**
  (SECURITY DEFINER): abono a la deuda general. Se reparte entre **todas** las
  ventas abiertas del cliente — `credit` **y** `in_financing` — de la de
  vencimiento más viejo a la más nueva, mora antes que capital. El techo del
  abono sale de `sale_late_fee_due(sale_id)`, no de una copia de la fórmula.
- **RPC `void_credit_payment(payment_id, reason)`** (SECURITY DEFINER, solo
  admin de empresa): anula un abono por reverso. No lo borra: marca `voided_at`
  y devuelve capital y mora a las cuotas exactas que los recibieron, según
  `credit_payments.allocation`. El abono inicial (`kind = 'down_payment'`) no
  se puede anular suelto. Si el cobro fue en efectivo y venía de una sesión de
  caja ya cerrada, registra la salida en la caja abierta.
- `customers.credit_balance` **se recalcula** desde las ventas abiertas
  (`recompute_customer_balance`), no se suma y resta. Sumar a ciegas lo dejaba
  a la deriva; ahora es derivado y se autocorrige.
- **El libro de abonos no es escribible desde el navegador.** `credit_payments`,
  `financing_installments`, `loan_payments` y `loan_installments` no tienen
  INSERT/UPDATE/DELETE para `anon` ni `authenticated`, y `sales`/`loans` solo
  conservan INSERT. RLS decide qué filas ve cada quien; los grants deciden qué
  verbos puede usar, y con FOR ALL + grants abiertos un PATCH a PostgREST
  marcaba una cuota como pagada.
- **Zona horaria del negocio**: `companies.timezone` (default
  `America/Santo_Domingo`) y `company_today(company_id)`. La base corre en UTC:
  con `current_date`, a partir de las 8:00 PM en RD ya era "mañana", así que a
  quien pagaba el día del vencimiento se le cobraba mora y el plan de cuotas de
  una venta de noche arrancaba un día tarde.
- La mora exigible NO se materializa: se deriva al leer, igual en SQL y en el
  cliente. Lo único persistido es `late_fee_paid` por cuota.

### La política de mora (migración `mora_configurable`)

La mora dejó de ser un cargo único: es una política de cuatro campos que se
**congela en cada venta y en cada préstamo** al crearlos.

| modo | base | devengado por cuota |
|---|---|---|
| `once` | la cuota pactada | `base × tasa%`, una vez |
| `daily` | saldo insoluto | `base × tasa% × días/30` |
| `per_period` | saldo insoluto | `base × tasa% × ceil(días / días_del_período)` |

`días = hoy − vencimiento − gracia`, con `hoy = company_today()`. El **tope**
(`late_fee_max_rate`, % sobre la base, 0 = sin tope) corta el acumulado; sin él
una cuota olvidada en modo `daily` crece sin techo.

Las dos bases son distintas a propósito: `once` es una **multa** por incumplir,
así que cae sobre la cuota pactada; `daily` y `per_period` son **intereses** por
el dinero que sigue en la calle, así que abonar baja la mora que corre.

- `public.late_fee_accrued(...)` es la única fuente de verdad del monto, y
  `src/lib/late-fee.ts` su espejo exacto — verificado sobre 600 casos, mismo
  centavo en los 600 (por eso `round2` del cliente corrige el error binario de
  `Math.round`: en float 100.5 vive como 100.49999999999999 y redondeaba al revés
  que `round(numeric, 2)`).
- `late_fee_policy(financing_details, tasa_empresa, gracia_empresa)` resuelve la
  política de una venta. **La ausencia de `lateFeeMode` marca un contrato
  anterior**: resuelve a `once` con los ajustes de la empresa, que es exactamente
  como se le venía cobrando. Por eso cambiar los ajustes nunca reprecia una deuda
  viva.
- Ajustes por empresa: `late_fee_rate` (default 5), `late_fee_mode`,
  `late_fee_grace_days`, `late_fee_max_rate` para financiamiento, y
  `loan_late_fee_*` para préstamos (independientes, gracia incluida).
  `branches.late_fee_*` sobrescribe los de financiamiento; NULL = hereda.
- `companies.default_interest_rate` (default 3.5) no es mora: es el interés
  sugerido en el POS.
- El interés es **add-on**: se calcula una vez sobre todo el plazo y se reparte
  en cuotas iguales, así que pagar antes no ahorra intereses. Falta un "saldar
  anticipado" con descuento de intereses no devengados.

### Anular una venta a crédito o financiada (migración `anular_ventas_a_credito`)

`annul_sale` acepta ventas a crédito y financiadas, además de las pagadas.
Igual que con una pagada, repone el inventario, emite la B04 si la venta llevó
NCF y marca `cancelled_at`. Además:

- Anula el abono inicial (`credit_payments.kind = 'down_payment'`) y baja
  `amount_paid`. Un abono anulado no cuenta en `close_caja_session`, que es lo
  correcto tanto si el dinero se le devuelve al cliente como si nunca entró.
- La devolución sale por donde entró el abono inicial, o `none` si se pide a
  propósito. Si el abono fue en efectivo en una sesión de caja que ya cerró y
  se devuelve, la salida va a la caja abierta (mismo criterio que
  `void_credit_payment`).
- Recalcula `customers.credit_balance` (ya ignora las ventas anuladas).
- Rechaza la venta si tiene abonos posteriores vigentes: los que la nombran,
  los generales cuyo `allocation` la tocó, y los viejos sin reparto (se
  detectan por `amount_paid` mayor que el abono inicial). Esos se anulan antes,
  uno a uno, con `void_credit_payment`.

Las cuotas (`financing_installments`) quedan como estaban: los recordatorios
(`pending_due_reminders`) y los cobros ya ignoran las ventas anuladas.

### Fechas de pago (migraciones `fechas_de_pago_1_calendario` a `fechas_de_pago_4_corregir_plan`)

- **Primer pago al vender**: el POS puede mandar
  `financing_details.firstDueDate` (yyyy-mm-dd). `before_sale_credit_checks`
  lo acepta desde el día de la venta (hora del negocio) hasta 90 días después;
  si coincide con el de siempre (un período después de la venta) no lo guarda.
  Con él, la cuota 1 cae ese día y las demás cada período desde ahí
  (`financing_schedule_due_date`); sin él, el calendario es el de antes. El
  interés no cambia: lo deciden la cantidad de cuotas y la frecuencia.
- **RPC `reschedule_financing_installments(sale_id, installment_number,
  new_date, shift_following, reason)`** (SECURITY DEFINER, solo admin de
  empresa): mueve una cuota sin pagar y, con `shift_following`, cuenta las
  siguientes sin pagar desde la fecha nueva con la frecuencia del plan. Las
  pagadas no se tocan, las fechas tienen que quedar en orden y ninguna antes
  de la venta, y una venta anulada no se toca. Limpia `reminder_sent_at` de
  las cuotas movidas para que el recordatorio salga para la fecha nueva.
- **La mora se mueve con la fecha**, porque se deriva al leer: una cuota
  vencida que pasa a una fecha futura deja de devengar mora. Lo ya cobrado
  (`late_fee_paid`) no cambia.
- **`financing_schedule_changes`**: cada cambio con sus cuotas (antes y
  después), quién y el motivo (opcional). Legible solo por admins, la escribe
  solo la RPC.
- **`amend_sale_financing`** ya no pisa las fechas: con la misma cantidad de
  cuotas y la misma frecuencia, cada cuota se queda en su fecha (una prórroga
  sobrevive a la corrección de la tasa); si cambian, el plan corregido arranca
  en el primer pago de antes cuando no era el de siempre.

## Corregir un plan mal digitado (migraciones `corregir_plan_de_financiamiento`, `corregir_plan_de_financiamiento_sin_execute_para_anon` y `financing_helpers_search_path_fijo`)

Una venta financiada con la tasa equivocada (8% donde iba 7%) no tenía arreglo
desde la app: `financing_details` es jsonb en `sales`, las cuotas no son
escribibles desde el navegador, y la única salida era un UPDATE a mano contra
producción — sin validación, sin rastro, y con el riesgo de dejar las cuotas
diciendo una cosa y el balance del cliente otra. Mismo razonamiento que
`void_credit_payment`: cerrada la puerta de atrás, la operación legítima tiene
que existir por delante.

- **RPC `amend_sale_financing(sale_id, tasa, cuotas, frecuencia, modo, motivo)`**
  (SECURITY DEFINER, solo admin de empresa): recalcula el plan con la misma
  fórmula de la venta, regenera las cuotas y recalcula el balance del cliente,
  todo en una transacción. **Se rechaza si alguna cuota tiene capital o mora
  aplicados** — repreciar mueve el monto de todas las cuotas y lo ya pagado no
  cuadraría con ninguna: primero se anulan esos abonos. Valida el límite de
  crédito contra el balance *sin* esta venta, para no contar dos veces la deuda
  vieja.
- **Qué NO toca**: el abono inicial, la mora congelada, los días de gracia y las
  fechas de vencimiento. Con la misma cantidad de cuotas y la misma frecuencia,
  cada cuota se queda en su fecha (también las movidas con "Cambiar fechas");
  si cambian, el calendario se rearma desde el primer pago de antes, no desde
  hoy (ver `fechas_de_pago_4_corregir_plan`). Para cambiar el abono inicial hay
  que anular la venta.
- **`financing_amendments`**: el antes y el después de `financing_details`, con
  quién y por qué. Solo la escribe la RPC; la policy la deja leer únicamente a
  admins de la empresa. Sin ese rastro no hay forma de explicarle al cliente por
  qué su cuota ya no es la del recibo que tiene en la mano.
- En la app: botón **Corregir Plan** en `/financing/detail`, visible solo para
  admin, con la vista previa del antes/después y el historial de correcciones
  al pie de la pantalla.

La aritmética del plan dejó de estar escrita dos veces. `financing_months`,
`financing_plan` (interés y cuota), `financing_due_date` (calendario) y
`validate_financing_params` son ahora la única fuente de verdad, y
`before_sale_credit_checks` / `after_sale_credit_effects` pasaron a llamarlas
— antes cada uno tenía su copia de la fórmula. Se verificó contra los planes
vivos: el resultado es idéntico peso por peso. `build_financing_schedule`
genera las cuotas y solo la llaman funciones SECURITY DEFINER.

⚠️ Cuidado con `revoke all on function … from public`: las default privileges
de Supabase le dan EXECUTE a `anon` a toda función **nueva** con un grant
directo, que el revoke a PUBLIC no toca. Hay que nombrar a `anon`
explícitamente (mismo tropiezo que `cobros_sin_execute_para_anon`), y fijarles
`set search_path to 'public'` o los advisors lo marcan.

## Reportes de crédito y financiamiento

- `/reports/cobros` — **lo que entró**, por método de pago y por origen
  (financiamiento, crédito, abono inicial, abono general, préstamo). Los
  reportes de ventas cuentan la venta completa el día que se hace; este cuenta
  lo que el cliente pagó, el día que lo pagó. Los abonos anulados salen en el
  detalle, tachados, y no suman.
- `/reports/receivables` — **lo que falta**, con días de atraso y teléfono.
- `/reports/financiamientos` — **la ganancia**: interés y mora cobrados.

## Imágenes y transferencia (bucket `product-images`)

Un solo tenant con 240 fotos sin optimizar consumió **5.13 GB de transferencia
en 24 horas** — el cupo mensual entero del plan gratuito. El almacenamiento
nunca fue el problema (360 MB de 1 GB); lo fue el egress: la misma foto se
llegó a descargar 39 veces en un día. Con más tenants ese coste crece en
proporción, así que el gasto se ataca en cuatro capas más una red de seguridad.

**1. Nunca se sube el original.** `src/lib/image-optim.ts` redimensiona y
recomprime en el navegador antes de subir, y devuelve dos variantes:
`full` (1280 px, WebP q82) y `thumb` (400 px, WebP q72). Medido sobre una foto
de 12 MP: 1141 kB → 49 kB + 5 kB. Aplica la orientación EXIF al decodificar,
porque al recomprimir se pierde el metadato y si no las fotos de teléfono
quedan giradas para siempre.

**2. Cada pantalla pide la variante que le toca.** La grilla del POS y el
carrito usan `<ProductImage variant="thumb">`; el detalle y la edición usan la
grande. Aquí está el grueso del ahorro: la grilla dibuja recuadros de 200 px,
y pedir 400 px en vez de 3024 px son ~57× menos píxeles.

Las dos variantes se distinguen por el nombre — `{uuid}.webp` y
`{uuid}.thumb.webp` — así que no hizo falta ninguna columna nueva. Para las
fotos subidas antes de esto el thumb no existe: `ProductImage` baja una
escalera de miniatura → imagen grande → placeholder, de modo que el 404 no se
ve en pantalla.

**3. Caché de un año** (`cacheControl: '31536000'`). Es seguro porque cada URL
lleva un UUID irrepetible y se sube con `upsert: false`: si la foto cambia,
cambia la URL. Antes era una hora, y de ahí salían las descargas repetidas.
Los logos de sucursal son la excepción — se suben con `upsert` sobre un nombre
fijo — así que la URL guardada lleva `?v=<timestamp>` para poder cachearlos
fuerte sin que se quede pegado el logo viejo.

**4. El Service Worker cachea las fotos** (`public/sw.js`, regla 0).
La regla que salta `supabase.co` existe para no cachear auth ni consultas,
pero arrastraba también a las fotos, que son lo contrario: contenido inmutable
pedido decenas de veces al día. Van en una caché **aparte** y sin la versión
del build en el nombre (`sellalles-images-v1`), porque el `activate` borra toda
caché que no sea la del build actual: meterlas ahí habría vuelto a descargar el
catálogo entero en cada despliegue. Verificado en Chromium: la misma imagen se
descarga una sola vez y sobrevive a un despliegue nuevo.

**5. Red de seguridad en el servidor.** La migración
`20260903054459_limites_bucket_imagenes.sql` pone `file_size_limit` de 2 MB y
`allowed_mime_types` al bucket, que estaba sin ninguno de los dos (a diferencia
de `comprobantes`). La compresión vive en el navegador, y un cliente con la PWA
vieja en caché podría saltársela; esto lo corta del lado del servidor.
**Ya aplicada en producción** (el nombre del archivo lleva la misma versión con
la que quedó registrada, para que `db push` no la repita). Los objetos que ya
estaban subidos no se ven afectados: el límite solo rige para subidas nuevas.

### Poner al día lo ya subido

`scripts/optimizar-storage.mjs` arregla lo que se subió antes, en dos fases y
con simulacro por defecto (sin `--aplicar` no escribe nada):

    npm i --no-save sharp
    export SUPABASE_URL=https://qwpjclqinruhtxgkrxwr.supabase.co
    export SUPABASE_SERVICE_ROLE_KEY=...
    node scripts/optimizar-storage.mjs recomprimir   # + --aplicar
    node scripts/optimizar-storage.mjs huerfanas     # + --aplicar

`recomprimir` reescribe cada foto a WebP + miniatura, repunta `products.image`
y borra el original. `huerfanas` borra lo que no referencia ningún producto ni
logo: a día de hoy son 23 fotos (21 MB) y 4 logos reemplazados (273 kB) — los
logos se acumulan porque `company-profile` mete un `Date.now()` en el nombre,
así que cada cambio deja atrás el anterior.

Ojo: si algún día se añade otra columna que apunte al bucket, hay que
registrarla en la lista `fuentes` del script o borrará archivos en uso. Hoy son
exactamente cinco: `products.image`, y `logo_url`/`ticket_logo_url` en
`companies` y `branches`.

## Facturas de suscripción (migración `facturas_de_suscripcion`)

Cada fila de `subscription_payments` es también su factura. El trigger
`subscription_payments_emitir_factura` (BEFORE INSERT) le pone el número y
congela en la fila lo que la factura imprime:

- `invoice_number`: consecutivo, único y sin huecos. Sale de
  `subscription_invoice_counter`, una fila que solo sube (bloqueada hasta el
  commit y revertida con la transacción). No se usa `max()+1` porque
  `delete_company_cascade` borra los pagos de la empresa y el siguiente número
  podría repetir uno ya entregado; ni una secuencia, que deja huecos. Un número
  mandado por el cliente se ignora.
- `invoice_issuer`: emisor tomado de `platform_settings.invoice_*` (se editan en
  Administrar > Configuración de la Plataforma). Sin teléfono o correo propios,
  usa los canales de soporte encendidos.
- `invoice_customer`: nombre, RNC, dirección, teléfono y correo de la empresa.
- `invoice_itbis`: ITBIS incluido en `amount` (18% hacia adentro) si
  `invoice_itbis_included`; si no, 0.

El consecutivo no sale en la factura ni en nada que vea la empresa: con una
tarifa fija, número × tarifa diría cuánto factura SellAlleS. La factura muestra
el código del pago (los 8 primeros caracteres del id, como el ticket del punto
de venta); el consecutivo queda para el panel del super admin.

El PDF no se guarda: `src/lib/subscription-invoice.ts` lo dibuja con jsPDF a
partir de la fila, y por eso reimprimir una factura vieja da la misma factura.
Al registrar el pago, el panel lo adjunta al correo `recibo-suscripcion` de
`send-lifecycle-email`; la empresa lo descarga desde Mi Suscripción.

La factura lleva numeración interna, no NCF.

## Artículo como parte de pago (migraciones `20261230100000` a `20261230130000`)

Módulo `trade-in`, apagado por defecto, con permiso propio (`view`, `create`, `edit`).

**Regla del dinero:** `sales.amount_paid` INCLUYE el valor de los artículos y
`sales.trade_in_total` lo separa. El dinero que entró es la resta. Quien sume
`amount_paid` como dinero tiene que restar `trade_in_total`; quien lo use para
calcular la deuda no toca nada. Al anular, `amount_paid` puede bajar a cero y
`trade_in_total` se queda como estaba.

- `trade_in_types`: tipos por empresa (identificador, datos extra, «Es vehículo»).
- `trade_ins`: lo recibido, con su venta, valor y estado (`received`, `for_sale`,
  `discarded`, `returned`). Solo lo escriben las funciones; el cliente lee.
- `trade_in_photos` y el bucket privado `recibidos`.
- `credit_payments.method = 'trade_in'`: solo el inicial (`kind = 'down_payment'`).
- `credit_notes.trade_in_returned`: lo que volvió en artículos al anular.

Los artículos se registran dentro de `create_sale_with_items` (`p_sale.trade_ins`).
Después, `trade_in_editar`, `trade_in_poner_en_venta` y `trade_in_descartar`. Al
anular vuelve el artículo si sigue aquí (`trade_in_disponible`); si no, su valor
sale en dinero. Una venta con artículo no admite devolución parcial. Una moto que
vendió la tienda y vuelve deja su ficha vieja de baja y entra con una nueva.

`create_sale_with_items`, `after_sale_credit_effects`,
`fn_require_open_caja_for_cash_sale`, `close_caja_session`, `annul_sale` y
`devolver_articulos` se parcharon desde su definición viva: para cambiarlas, leer
antes `pg_get_functiondef`, no el cuerpo de una migración vieja.
Pruebas: `supabase/tests/trade_in.sql` (termina en `rollback`).

## Próximos pasos

1. Retirar `src/lib/database.ts` (resto del modo demo, ya sin usos activos).
2. Onboarding de empresas nuevas + panel Super Admin (suscripciones).
3. UI para gestionar `ncf_sequences` (hoy se cargan por SQL).
4. Deploy a Cloudflare (adaptador OpenNext) o Vercel.
5. Módulo de formalización DGII + e-CF (cuando la empresa lo active).
