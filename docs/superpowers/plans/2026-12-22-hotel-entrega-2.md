# Hotel · Entrega 2 (Reservas) — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** recepción aparta habitaciones para fechas futuras sin que dos cosas choquen nunca: ve
el calendario, crea, mueve, cancela y marca «no llegó», bloquea fechas, da entrada desde la
reserva y manda la confirmación por WhatsApp. Las tarifas tienen precio por fecha, la reserva
puede llevar depósito (una venta normal ese día) y hay registro de huéspedes.

**Architecture:**
- **Dos partes, dos PR.** **A**: reservas, apartados, bloqueos, calendario, mapa, WhatsApp y
  registro de huéspedes. **B**: precios por fecha y depósito, que tocan la cuenta y el cobro. A
  sirve sola; B se construye cuando A esté fusionada.
- **Reservas en su propia tabla** (`hotel_reservations`). La estadía sigue siendo «alguien en la
  habitación», y nada de lo probado en la entrega 1 cambia de sentido.
- **Apartados:** una tabla interna, `hotel_room_holds`, con
  `exclude using gist (room_id with =, during with &&)` (`btree_gist`). Cada estadía en casa,
  reserva confirmada y bloqueo tiene su apartado. Lo mantienen **triggers** en esas tres tablas:
  así las RPC de la entrega 1 no se tocan. La única que cambia es `_hotel_correr`.
- **La realidad manda:** lo que suma el reloj (tiempo extra por noche) no puede chocar con nada.
  `_hotel_correr` enciende `sellalles.hotel_reloj`, y con esa marca el trigger deja el apartado
  como estaba en vez de fallar. La estadía sigue cobrando y la reserva que viene sale en rojo.
- **Depósito (B):** es un cargo de la reserva (`hotel_charges` con `reservation_id`) que se cobra
  con la venta normal. Al dar entrada pasa a la estadía con valor 0, y lo cobrado se vuelve crédito
  que paga la habitación. `create_sale_with_items` **no cambia**: el enlace va por
  `sale_items.hotel_charge_id`, que ya existe. Cambia `hotel_vincular_venta`, que es de Hotel.

**Tech Stack:** Next.js 14 (export estático), Supabase (Postgres, RLS, plpgsql, Realtime,
`btree_gist`), `node --test`.

**Spec:** `docs/superpowers/specs/2026-12-15-hotel-design.md`, aprobado por Louis el 2026-12-15:
§5.1 (hora de entrada y depósito), §5.2 (precios por fecha), §5.4 (conteos), §5.6 (reservas),
§5.10 (registro de huéspedes) y §6 punto 2. Fuera de esta entrega: el Restaurante y el 10 % (3);
el enlace del cliente, las peticiones «por confirmar», fotos y ocupación (4).

## Global Constraints

- **Dónde va el código.** Worktree `…/modulo-hotel-a89eed/SellAlleS-WEB`. Parte A en la rama
  `claude/hotel-entrega-2a`, desde `main` 424a80a (ya trae este plan). Parte B en
  `claude/hotel-entrega-2b`, desde `main` cuando A esté fusionada. No se toca el checkout
  principal ni los otros worktrees.
- **Migraciones.**
  - Solo por `apply_migration` del MCP `732a3f20…` (project_id `qwpjclqinruhtxgkrxwr`), con el OK
    de Louis y antes de fusionar. Nunca `mcp__supabase__*` ni `supabase db push`.
  - Antes, verdes en `begin … rollback` con `correr-suite.sh`, copiado del workspace de la
    entrega 1.
  - Cada una empieza con `set local lock_timeout = '5s'`. Finales de línea LF.
  - Huella esperada con `correr-huella.sh`, comparada después de aplicar.
- **Funciones de la entrega 1 que se rehacen.**
  - Se parte de su **definición viva** (`pg_get_functiondef`).
  - La migración comprueba su md5 antes de reemplazarla y se detiene si no coincide.
  - Las huellas se sacan en el Step 1 de la tarea.
  - `create_sale_with_items` (huella `242383f3…`) y `decrement_product_stock_for_sale_item`
    (`f54ce4ed…`) no se tocan: sus huellas deben ser las mismas al final.
- **Objetos nuevos.**
  - `revoke all … from public, anon, authenticated`, luego grants explícitos a `authenticated` y
    `service_role`.
  - `set search_path = public`. `_hotel_*` y las de trigger sin `execute` para nadie.
  - `anon` no recibe nada.
  - `hotel_room_holds` no da ni `select` a `authenticated`.
- **Una sola FK entre el mismo par de tablas.** Las claves únicas con dos columnas FK son índices.
- **Módulo apagado = nada cambia:** venta, POS, recibo, 607 y e-CF idénticos.
- **Formatos.** Hora `America/Santo_Domingo` (UTC−4 fijo). Dinero a 2 decimales.
- **Rutas y diálogos.**
  - Detalle por query: `/hotel/reserva?id=`.
  - En diálogos, `<select>` nativo con las clases de `Input`.
  - Si un diálogo congela la página, la salida es la de `.agents/AGENTS.md`.
- **Palabras que ve la gente:**
  - Reserva, Confirmada, Llega hoy, Sale hoy, No ha llegado, No llegó, Cancelada.
  - Bloqueo, Calendario, Precio por fecha, Depósito, Depósito pendiente, Registro de huéspedes.
  - Las de la entrega 1 siguen igual.
- **Datos del huésped y de quien reserva.** Solo con `hotel` ver; Limpieza no los ve. Nunca en
  Clientes, en la URL ni en la consola.
- **Demo.** Se prueba en la sucursal «Hotel Prueba» (`1e02a297…`) de la demo, que Louis decidió
  dejar el 22-dic. Hotel se enciende solo durante la prueba. No se toca Principal ni lo de Baco.
- **Commits** terminan con `Co-Authored-By: Claude Opus 5.6 <noreply@anthropic.com>`. Cada PR va
  a `main` y lo fusiona Louis, o yo si él lo dice.

**Llamadas de este plan (no están en el diseño, o lo concretan):**
- **Horas de los apartados.**
  - *Reserva por noche:* desde el día de llegada a la hora de entrada (ajuste nuevo, 3:00 p. m.)
    hasta el día de salida a la hora de salida de la tarifa.
  - *Reserva por horas:* de la hora de llegada a esa hora más las horas de la tarifa.
  - *Bloqueo «del 18 al 20»:* desde el 18 a la hora de salida hasta el 21 a la hora de salida.
    Así no choca con quien sale el 18 ni con quien llega el 21.
  - *Estadía en casa:* de la entrada a la salida prevista.
  - Todos van **al minuto** (`date_trunc('minute', …)`): quien entra a las 11:00:30 por 4 horas
    no choca con una reserva de las 3:00 p. m.
- **Dónde se puede reservar.** Una habitación fuera de servicio no se reserva. Una por limpiar u
  ocupada sí, para más adelante.
- **Quién y desde cuándo.**
  - La llegada no puede ser antes de hoy. Por horas, no antes de ahora menos la gracia.
  - Reservas y bloqueos son de Recepción: `hotel` crear y editar.
- **Cambiar una reserva.** Cambiar fechas, habitación o tarifa vuelve a tomar el precio de hoy.
  Cambiar el huésped o las notas, no.
- **Dar entrada desde la reserva.**
  - *Por noche:* desde el día de llegada hasta el día antes de la salida. Se cobran las noches que
    quedan hasta la salida reservada: quien llega un día tarde no paga la noche perdida sola.
  - *Por horas:* desde la llegada menos la gracia. Las horas cuentan desde que entra.
  - *Llegar antes de la fecha:* se mueve la reserva primero.
- **«No ha llegado» y «No llegó».**
  - Una reserva por noche sale «No ha llegado» desde el día siguiente a la llegada, a la hora del
    corte de madrugada. Una por horas, pasada la gracia.
  - «No llegó» lo marca recepción, desde la hora de llegada. Nada se marca solo.
- **Cancelar y «No llegó».** Cancelar pide motivo; «No llegó» lo admite, pero no lo pide. No van
  al reporte de anulaciones: no bajan ninguna cuenta.
- **Registro de huéspedes.**
  - Las estadías no anuladas que se cruzan con el período.
  - Pide la clave de reporte `hotel-huespedes` y además `hotel` ver.
- **Precios por fecha (B).**
  - Por tarifa, dos clases de regla: días de la semana y entre fechas. Entre fechas manda.
  - Dos reglas de la misma clase no se pisan: lo impide la base.
  - Una noche vale lo del día en que empieza: la del viernes, lo del viernes. Por horas cuenta el
    día de la entrada.
- **Precios congelados (B).**
  - Se congelan en la reserva al confirmar, cada noche el suyo, y en la estadía al entrar.
  - Las noches que se agregan después toman el precio de su fecha, salvo que se haya cambiado el
    precio a mano.
  - El tope del tiempo extra por noche es el precio de la noche que viene: la que esas horas
    pasarían a ser. (Corregido el 23-dic: con el de la primera noche, la cuenta bajaba sola.)
- **Depósito (B).**
  - *Monto:* «primera noche» es el precio de la primera noche. Con un %, es ese % de lo que vale
    la habitación en la reserva.
  - *Cambiarlo:* recepción lo cambia mientras no esté cobrado, entre RD$0.01 y el valor de la
    habitación.
  - *Si no llega o cancela:* el cargo sin cobrar se quita. El cobrado se queda en su venta.
    Devolverlo es anular esa venta, cosa de un administrador.
- **«Volver a la reserva».** El recibo del POS lo trae tras cobrar un depósito, como «Volver a la
  habitación».

## Review Focus

1. **Dos recepciones apartan la 101 la misma noche a la vez.** Entra una. La otra ve «La
   habitación 101 ya está apartada: reserva R-1 del 18 al 20 de dic.» → A2, R2.
2. **A las 11:00 a. m. piden la 101 por horas y hay reserva a las 3:00 p. m.** Entra por 4 horas
   (sale a las 3:00). Por 5 horas o por noche no entra, y el diálogo lo dice antes de intentarlo.
   → A2, R4; A5.
3. **El huésped de la 101 no sale (tiempo extra encendido) y llega la reserva de las 3.** El reloj
   sigue cobrando, cobrar y dar salida funcionan, y la reserva sale en rojo para moverla. → A2,
   R5; A1.
4. **Reserva del 30 de dic. al 2 de ene. y llegada a las 2:00 a. m. del 31.** La estadía sale el 2
   a la 1:00 p. m. y paga 3 noches al precio reservado: «Noche (30 de dic. al 2 de ene.)». → A1
   (`nochesQueQuedan`); A2, R6 y R7; E1 y C1 de la entrega 1.
5. **Reserva viernes a domingo (1,800 y 2,500) con depósito de la primera noche (B).**
   - Al reservar se cobran 1,800 + ITBIS.
   - Al salir, la factura trae solo la noche del sábado, 2,500 + ITBIS. Entre las dos ventas suman
     4,300 + ITBIS.
   - Si se cancela, la venta del depósito sigue viva.
   → B2, F3; B3, D3–D5.

## Estructura

| Archivo | Responsabilidad |
|---|---|
| `supabase/migrations/2026122…_hotel_reservas.sql` | A: apartados, reservas, bloqueos, hora de entrada, `_hotel_correr` |
| `supabase/migrations/…_hotel_precios_por_fecha.sql` | B: reglas de precio y noches por precio |
| `supabase/migrations/…_hotel_deposito.sql` | B: depósito y venta sin estadía |
| `supabase/tests/hotel.sql` | Suite: T/E/C de la entrega 1, más R (A), F y D (B) |
| `src/lib/hotel-reservas.ts` | Reglas puras de reservas, calendario, precios y depósito |
| `src/lib/hotel-api.ts` · `src/hooks/use-reservas.ts` | RPC tipadas · datos en vivo |
| `src/components/hotel/` | `reserva-dialog`, `bloqueo-dialog`, `calendario`, `llegan-hoy`, `deposito` |
| `src/app/(app)/hotel/` | `calendario/page.tsx`, `reserva/` |
| `src/app/(app)/reports/hotel-huespedes/page.tsx` | Registro de huéspedes |

---

# Parte A — Reservas y calendario

### Task A1: Reglas puras de reservas y calendario

**Files:** Create `src/lib/hotel-reservas.ts` (solo `import type`); Modify `src/lib/types.ts`; Test
`scripts/tests/hotel-reservas.test.mjs`.

**Interfaces — Produces:**
- **Tipos:**
  - `HotelReservationStatus = 'requested' | 'confirmed' | 'checked_in' | 'cancelled' | 'no_show' | 'rejected'`
  - `HotelReservation { id; number; roomId: string | null; rateId; rateName; kind: HotelRateKind; nights: number | null; hours: number | null; arrivesAt: Date; departsAt: Date; unitPrice: number; guestName; guestPhone?; people: number | null; customerId: string | null; notes?; status; stayId: string | null; closedReason?; closedAt?: Date }`
  - `HotelBlock { id; roomId; startsOn: string; endsOn: string; reason; removedAt?: Date }`
  - `Apartado { desde: Date; hasta: Date; tipo: 'estadia' | 'reserva' | 'bloqueo'; id: string; roomId: string }`
  - `HotelSettings.checkinTime: string`
- **Funciones** (`dia` = `'YYYY-MM-DD'` en hora RD):
  - `llegadaYSalida(o: { kind; dia: string; hora?: string; noches: number; horas: number; horaEntrada: string; horaSalida: string }): { llega: Date; sale: Date }`
  - `apartadoDeBloqueo(o: { desde: string; hasta: string; horaSalida: string }): { desde: Date; hasta: Date }`
  - `seCruzan(a: { desde: Date; hasta: Date }, b: { desde: Date; hasta: Date }): boolean`. El
    rango es medio abierto: [desde, hasta).
  - `hastaCuandoSePuede(apartados: Apartado[], roomId: string, ahora: Date): Date | null`. Es el
    comienzo del próximo apartado de esa habitación; `null` si no hay ninguno.
  - `nochesQueQuedan(o: { ahora: Date; sale: Date; corte: string }): number`: del día base de
    `ahora` al día de `sale`, mínimo 1. Es lo que cobra la entrada desde una reserva.
  - `estadoDeReserva(o: { r: HotelReservation; ahora: Date; ocupadaHasta: Date | null; ajustes: Pick<HotelSettings, 'graceMinutes' | 'nightCutoff'> }): { clave: 'confirmada' | 'llega-hoy' | 'no-ha-llegado' | 'en-conflicto' | 'en-casa' | 'cancelada' | 'no-llego'; texto: string }`
    - `ocupadaHasta` = la salida prevista de la estadía en casa en esa habitación, o `ahora` si ya
      se pasó; `null` si no hay estadía.
    - `en-conflicto` gana a los demás mientras esté confirmada.
  - `conteosDelDia(o: { reservas: HotelReservation[]; stays: HotelStay[]; ahora: Date }): { lleganHoy: number; salenHoy: number }`
  - `columnas(o: { desde: Date; hasta: Date; corte: string }): { primera: string; ultima: string }`
    - `primera` = el día base de `desde` (el anterior si la hora es menor que `corte`).
    - `ultima` = el día de `hasta` menos uno, pero nunca antes que `primera`.
  - `diasDelCalendario(desde: string, cuantos: number): string[]`
  - `mensajeDeConfirmacion(o: { negocio: string; r: HotelReservation; tipo: string; habitacion: string; total: number; dinero: (n: number) => string; deposito?: { monto: number; pagado: boolean } }): string`

- [ ] **Step 1: Pruebas que fallan.** `rd(s)` = `new Date(s + ':00-04:00')`:

```js
test('llegada y salida', () => {
  const n = llegadaYSalida({ kind: 'night', dia: '2026-12-18', noches: 2, horas: 0, horaEntrada: '15:00', horaSalida: '13:00' });
  assert.deepEqual(n, { llega: rd('2026-12-18T15:00'), sale: rd('2026-12-20T13:00') });
  assert.deepEqual(llegadaYSalida({ kind: 'night', dia: '2026-12-30', noches: 3, horas: 0, horaEntrada: '15:00', horaSalida: '13:00' }).sale, rd('2027-01-02T13:00'));
  assert.deepEqual(llegadaYSalida({ kind: 'hours', dia: '2026-12-18', hora: '15:00', noches: 0, horas: 4, horaEntrada: '15:00', horaSalida: '13:00' }),
    { llega: rd('2026-12-18T15:00'), sale: rd('2026-12-18T19:00') });
  assert.deepEqual(apartadoDeBloqueo({ desde: '2026-12-18', hasta: '2026-12-20', horaSalida: '13:00' }), { desde: rd('2026-12-18T13:00'), hasta: rd('2026-12-21T13:00') });
});
test('choques', () => {
  const r = { desde: rd('2026-12-18T15:00'), hasta: rd('2026-12-20T13:00') };
  assert.equal(seCruzan(r, { desde: rd('2026-12-20T15:00'), hasta: rd('2026-12-22T13:00') }), false);
  assert.equal(seCruzan(r, { desde: rd('2026-12-19T15:00'), hasta: rd('2026-12-21T13:00') }), true);
  const ap = [{ desde: rd('2026-12-18T15:00'), hasta: rd('2026-12-20T13:00'), tipo: 'reserva', id: 'r1', roomId: 'h1' }];
  assert.deepEqual(hastaCuandoSePuede(ap, 'h1', rd('2026-12-18T11:00')), rd('2026-12-18T15:00'));
  assert.equal(hastaCuandoSePuede(ap, 'h2', rd('2026-12-18T11:00')), null);
});
test('noches que quedan', () => {
  const q = (ahora, sale) => nochesQueQuedan({ ahora: rd(ahora), sale: rd(sale), corte: '06:00' });
  assert.equal(q('2026-12-31T02:00', '2027-01-02T13:00'), 3); // madrugada del 31 = noche del 30
  assert.equal(q('2026-12-16T18:00', '2026-12-17T13:00'), 1); // llegó un día tarde
});
test('estado de la reserva', () => {
  // por noche, llega el 18 a las 3:00 p. m.; gracia 15, corte 06:00
  assert.equal(de('2026-12-17T20:00').clave, 'confirmada');
  assert.equal(de('2026-12-18T09:00').clave, 'llega-hoy');
  assert.equal(de('2026-12-19T05:59').clave, 'llega-hoy');
  assert.equal(de('2026-12-19T06:00').clave, 'no-ha-llegado');
  assert.equal(de('2026-12-18T14:00', rd('2026-12-18T16:00')).clave, 'en-conflicto'); // el de antes sale a las 4
  // por horas, llega a las 3:00 p. m.
  assert.equal(porHoras('2026-12-18T15:16').clave, 'no-ha-llegado');
});
test('columnas del calendario', () => {
  const c = (d, h) => columnas({ desde: rd(d), hasta: rd(h), corte: '06:00' });
  assert.deepEqual(c('2026-12-18T15:00', '2026-12-20T13:00'), { primera: '2026-12-18', ultima: '2026-12-19' });
  assert.deepEqual(c('2026-12-16T02:00', '2026-12-16T13:00'), { primera: '2026-12-15', ultima: '2026-12-15' });
  assert.deepEqual(c('2026-12-18T14:00', '2026-12-18T18:00'), { primera: '2026-12-18', ultima: '2026-12-18' });
});
test('mensaje de confirmación', () => {
  const m = mensajeDeConfirmacion({ negocio: 'Hotel Prueba', r: reserva, tipo: 'Doble', habitacion: '101', total: 3600, dinero: rd$ });
  assert.match(m, /Reserva R-1/); assert.match(m, /18 de dic\..*20 de dic\./); assert.match(m, /3:00 p\. m\./); assert.match(m, /RD\$3,600\.00/);
  assert.doesNotMatch(m, /[Dd]epósito/);
});
```

- [ ] **Step 2:** `npm test` → fallan.
- [ ] **Step 3:** Escribir tipos y funciones.
- [ ] **Step 4:** `npm test` y `npm run typecheck` verdes.
- [ ] **Step 5:** Commit `Hotel: reglas de reservas y calendario`.

---

### Task A2: Migración de reservas (apartados sin choques)

**Files:** Create `supabase/migrations/<versión>_hotel_reservas.sql`; Modify `supabase/tests/hotel.sql`
(casos R*, y los datos de la suite que haga falta).

**Interfaces — Produces (tablas):**
- `create extension if not exists btree_gist with schema extensions;`
- `hotel_settings.checkin_time time not null default '15:00'`.
- `hotel_room_blocks`
  - Columnas: `(id, company_id, branch_id, room_id → hotel_rooms, starts_on date, ends_on date, reason text, created_by → profiles, removed_at, removed_by uuid sin FK, created_at)`.
  - Checks: `ends_on >= starts_on` y `ends_on - starts_on < 366`.
- `hotel_reservations`
  - Columnas: `(id, company_id, branch_id, number int, room_id → hotel_rooms null, rate_id → hotel_rates, rate_name, kind, nights int null, hours int null, arrives_at, departs_at, unit_price numeric(12,2), guest_name text not null, guest_phone, people int null check > 0, customer_id → customers null, notes, status default 'confirmed', stay_id → hotel_stays null, closed_reason, closed_at, closed_by uuid sin FK, created_by → profiles, created_at, updated_at)`.
  - `status` admite los seis de `HotelReservationStatus`. La entrega 4 usa `requested` y
    `rejected`; esta entrega solo crea confirmadas.
  - Checks: `status = 'requested' or room_id is not null`, `departs_at > arrives_at` y
    `(kind = 'night') = (nights is not null)`.
  - Índices únicos: `(branch_id, number)` y `(stay_id) where stay_id is not null`.
- `hotel_room_holds`
  - Columnas: `(id, company_id, branch_id, room_id → hotel_rooms on delete cascade, during tstzrange, stay_id → hotel_stays, reservation_id → hotel_reservations, block_id → hotel_room_blocks)`.
  - Las tres FK son únicas, nullable y `on delete cascade`.
  - Checks: exactamente una de las tres llena, y
    `constraint hotel_room_holds_sin_choques exclude using gist (room_id with =, during with &&)`.
  - RLS encendida, sin políticas ni grants para `authenticated`.
- **RLS de lectura.**
  - `hotel_reservations` y `hotel_room_blocks` con `hotel_ve_estadias`.
  - Escritura solo por RPC.
  - Realtime para las dos.

**Interfaces — Produces (internas):**
- `_hotel_apartar(p_room uuid, p_desde timestamptz, p_hasta timestamptz, p_stay uuid, p_reserva uuid, p_bloqueo uuid, p_activo boolean) returns void`
  - Sin `p_activo`, borra el apartado de esa fuente. Con él, lo crea o lo corrige, con
    `p_desde` y `p_hasta` al minuto.
  - Ante `exclusion_violation`:
    - Si la fuente es una estadía y `current_setting('sellalles.hotel_reloj', true) = 'on'`,
      deja el apartado como estaba y sigue.
    - Si no, falla con `_hotel_choque(...)`.
- `_hotel_choque(p_room uuid, p_desde timestamptz, p_hasta timestamptz, p_stay uuid, p_reserva uuid, p_bloqueo uuid) returns text`
  describe el primer apartado que se cruza, sin contar el propio:
  - «La habitación 101 ya está apartada: reserva R-1 del 18 al 20 de dic.»
  - Si la reserva es por horas: «… reserva R-2, 18 de dic. de 3:00 p. m. a 7:00 p. m.»
  - «La habitación 101 está ocupada hasta el 18 de dic., 1:00 p. m.»
  - «La habitación 101 está bloqueada del 18 al 20 de dic.: Pintura.»
- **Triggers** `after insert or update`. Llaman a `_hotel_apartar`:
  - `hotel_stays`: en casa ↔ `[checked_in_at, expected_out_at)`.
  - `hotel_reservations`: `confirmed` ↔ `[arrives_at, departs_at)`.
  - `hotel_room_blocks`: sin `removed_at` ↔ `apartadoDeBloqueo`, con el `checkout_time` de la
    sucursal.
- **`_hotel_correr`** (definición viva + huella):
  - Pone `set_config('sellalles.hotel_reloj', 'on', true)` antes de sumar noches u horas.
  - La deja en `''` antes de devolver.
  - Nada más cambia.
- Relleno: un apartado por cada estadía en casa que ya exista.

**Interfaces — Produces (RPC).** Todas comprueban alcance, módulo encendido y permiso:
- `hotel_reservar(p jsonb) returns hotel_reservations` — `hotel` crear.
  - Claves: `branch_id, room_id, rate_id, day, time` (solo por horas), `nights, guest_name, guest_phone, people, customer_id, notes`.
  - Comprueba: tarifa activa, del tipo de la habitación y de una forma que la sucursal alquila;
    habitación activa y no fuera de servicio; noches 1 a 365; nombre («Escribe el nombre de quien
    reserva.»); llegada no antes de hoy (por horas, de ahora menos la gracia); el cliente con la
    regla de `_hotel_poner_huesped`.
  - Congela `unit_price` = precio de la tarifa. El número sale con candado consultivo por
    sucursal, como en las estadías.
- `hotel_editar_reserva(p_id uuid, p jsonb) returns hotel_reservations` — `hotel` editar; solo
  confirmadas, con las mismas claves. Cambiar fechas, habitación o tarifa vuelve a congelar el
  precio.
- `hotel_cancelar_reserva(p_id uuid, p_reason text) returns void` — `hotel` editar; motivo
  obligatorio; solo confirmadas.
- `hotel_no_llego(p_id uuid, p_reason text) returns void` — `hotel` editar; desde `arrives_at`
  («Todavía no es la hora de llegada.»).
- `hotel_entrada_de_reserva(p_id uuid, p_guest jsonb, p_customer_id uuid, p_notes text) returns hotel_stays` — `hotel` crear.
  1. Bloquea la reserva y comprueba la ventana de entrada de las llamadas: «Esta reserva es para
     el 18 de dic.» o «Esta reserva ya pasó.»
  2. La pasa a `checked_in`, y su apartado se va.
  3. Llama a `hotel_dar_entrada` con la habitación y la tarifa de la reserva. Por noche, las noches
     van del día base de ahora al de salida.
  4. Pone el `unit_price` congelado en la estadía y en su cargo de habitación, y guarda `stay_id`.
  5. Sin `p_customer_id`, usa el de la reserva.
- `hotel_bloquear(p_branch_id uuid, p_room_id uuid, p_desde date, p_hasta date, p_reason text) returns hotel_room_blocks`
  — `hotel` editar; motivo obligatorio; no antes de hoy.
- `hotel_quitar_bloqueo(p_id uuid) returns void` — `hotel` editar.

- [ ] **Step 1:** Sacar con `pg_get_functiondef` la definición y la huella md5 viva de
  `_hotel_correr`, `create_sale_with_items` y `decrement_product_stock_for_sale_item`, y
  anotarlas en el ledger.
- [ ] **Step 2: Casos** (fallan sin la migración). La base usa su reloj de verdad:
  - Las fechas fijas de los casos son de febrero de 2027.
  - Lo que pasa «hoy» se arma relativo a `now()`.
  - Para dar entrada desde una reserva futura, sus fechas se mueven a hoy como dueño de la tabla.
  - El tiempo que pasa se simula como en la entrega 1.

  Los casos:
  - **R1 — Reservar y congelar el precio.** Reservar por noche: llega el 18 de feb. a las 3:00
    p. m., sale el 20 a la 1:00 p. m., número 1, `unit_price` 1,800. Subir la tarifa a 2,000 no
    cambia la reserva. Editar solo el teléfono tampoco; editar las fechas, sí.
  - **R2 — Choques entre reservas.**
    - Otra reserva de la 101 del 19 al 21 falla con `'%ya está apartada: reserva R-1 del 18 al 20 de feb.%'`.
    - Del 20 al 22, entra.
    - Un apartado insertado directo que se cruce falla con `exclusion_violation`: es la garantía
      ante dos personas en el mismo segundo.
  - **R3 — Bloqueos.** Bloqueo del 18 al 19 en la 101: falla con el mensaje de R-1. En la 102,
    entra, y una reserva del 19 al 21 en la 102 falla con `'%bloqueada del 18 al 19 de feb.: Pintura%'`.
    Sin motivo, falla. Quitarlo libera.
  - **R4 — Entrada directa con reserva más tarde.** Reserva de la 103 por horas que llega a
    `date_trunc('minute', now()) + 4 horas`:
    - Por 4 horas entra (sale unos segundos después de esa hora, pero va al minuto).
    - Por 5 horas falla con `'%reserva R-%'`; por noche, también.
  - **R5 — La realidad manda.** Estadía por noche en la 104, con el interruptor encendido y una
    reserva que llega a la salida + 2 horas:
    - Pasadas 5 horas, `hotel_cuenta` corre la noche sin error, el apartado de la estadía no se
      mueve y la reserva sigue confirmada.
    - `hotel_agregar_noches` falla con el mensaje de la reserva.
    - Cobrar y dar salida funcionan y sueltan el apartado.
  - **R6 — Entrada desde la reserva.** Reserva de 3 noches del 18 de feb., a 1,800, con la tarifa
    subida después a 2,000:
    - Todavía en febrero: falla con `'%es para el 18 de feb.%'`.
    - Con sus fechas movidas a hoy: la estadía sale el día reservado, con 3 noches a 1,800.
    - La reserva queda `checked_in` con su `stay_id`.
    - Su apartado se fue y está el de la estadía.
    - La madrugada y el cruce de mes ya los prueban A1 (`nochesQueQuedan`), E1 y C1.
  - **R7 — Llega tarde.** Reserva de 2 noches movida para que la llegada fuera ayer: la entrada de
    hoy cobra 1 noche y sale el día reservado.
  - **R8 — Cancelar y «No llegó».** Cancelar sin motivo falla; con motivo, otra reserva en esas
    fechas entra. «No llegó» antes de la hora de llegada falla; después, libera.
  - **R9 — Quién ve qué.**
    - Limpieza y la otra empresa no ven `hotel_reservations` ni `hotel_room_blocks`.
    - `authenticated` no lee `hotel_room_holds` ni escribe directo en las tres.
    - `anon` no tiene nada.
  - **R10 — Los cambios mueven el apartado.**
    - Cambiar de habitación lo muda, y a una apartada falla con su mensaje.
    - `hotel_cerrar_sin_pagar` y `hotel_anular_estadia` lo sueltan.
  - **R11 — Habitaciones que no se pueden o sí.** Reservar una fuera de servicio falla; una por
    limpiar u ocupada, para mañana, entra.
  - Todo T*, E* y C* de la entrega 1 sigue verde.
- [ ] **Step 3:** Suite sin la migración → falla en R1.
- [ ] **Step 4:** Escribir la migración.
- [ ] **Step 5:** Suite con las 4 migraciones de la entrega 1 ya aplicadas y esta → verde. Las
  huellas de `create_sale_with_items` y `decrement_…` son las del Step 1.
- [ ] **Step 6:** Commit `Hotel: reservas y bloqueos sin choques`.

---

### Task A3: Datos en la app, módulo y permisos

**Files:** Modify `src/lib/types.ts`, `src/lib/supabase/mappers.ts`, `src/lib/hotel-api.ts`,
`src/lib/modules.ts`, `src/lib/permissions.ts`, `src/app/(app)/authed-layout.tsx`,
`src/components/hotel/config/ajustes-tab.tsx`; Create `src/hooks/use-reservas.ts`; Test
`scripts/tests/hotel-reservas.test.mjs`.

**Interfaces — Produces:**
- `hotel-api.ts`: `reservar`, `editarReserva`, `cancelarReserva`, `noLlego`,
  `entradaDeReserva`, `bloquear` y `quitarBloqueo`, con `RpcResult<T>`.
- `useReservas(branchId: string, desde: string, hasta: string): { reservas: HotelReservation[]; bloqueos: HotelBlock[]; estadias: HotelStay[]; apartados: Apartado[]; loading; error; reload }`.
  - Trae las reservas confirmadas o ya en casa que se cruzan con el rango, los bloqueos sin quitar
    y las estadías no anuladas.
  - `apartados` se arma en la app con las mismas horas que la base: reservas confirmadas,
    estadías en casa y bloqueos (`apartadoDeBloqueo` con la hora de salida de la sucursal).
  - En vivo con `hotel_reservations`, `hotel_room_blocks` y `hotel_stays`.
  - Vacío sin `hotel` ver.
- Rutas: `/reports/hotel-huespedes` en el módulo `hotel`, antes de `/reports`. `/hotel/calendario`
  y `/hotel/reserva` ya caen en `/hotel`.
- Permisos: el reporte `hotel-huespedes`, «Registro de huéspedes».
- Menú: «Reservas» (`/hotel/calendario`, `hotel` ver) debajo de «Habitaciones».
- Ajustes: «Hora de entrada» junto a la de salida.

- [ ] **Step 1:** Pruebas que fallan: `moduleForRoute('/reports/hotel-huespedes') === 'hotel'` y el
  mapeo de una fila de `hotel_reservations` a `HotelReservation`, con fechas como `Date`.
- [ ] **Step 2:** `npm test` → fallan.
- [ ] **Step 3:** Escribir lo de la lista.
- [ ] **Step 4:** `npm test` y `npm run typecheck` verdes.
- [ ] **Step 5:** Commit `Hotel: datos de reservas y bloqueos en la app`.

---

### Task A4: Calendario y reserva

**Files:** Create `src/app/(app)/hotel/calendario/page.tsx`, `src/app/(app)/hotel/reserva/{page,reserva-client}.tsx`,
`src/components/hotel/{calendario,reserva-dialog,bloqueo-dialog,entrada-de-reserva-dialog}.tsx`.

- **Calendario.**
  - Diseño: habitaciones a la izquierda por piso y días arriba. Son 14 días en escritorio y 7 en
    375 px, con desplazamiento horizontal.
  - Navegación: «Hoy» y semana anterior y siguiente.
  - Barras con color **y** texto, ubicadas con `columnas`:
    - estadía: nombre del huésped;
    - reserva: «R-1 Ana Pérez», en rojo si `en-conflicto`;
    - bloqueo: el motivo.
  - Las reservas por horas salen como «2 por horas» en su día. Al tocarlo, se ve la lista.
- **Tocar el calendario.**
  - Un hueco abre `reserva-dialog` con esa habitación y ese día.
  - Una reserva lleva a `/hotel/reserva?id=`; una estadía, a la estadía.
  - Un bloqueo muestra su motivo y «Quitar bloqueo».
  - El botón «Bloquear fechas» abre `bloqueo-dialog`.
- **Diálogo de reserva.**
  - Campos: tipo, habitación, tarifa, día de llegada y noches (o hora, si es por horas), nombre,
    teléfono, personas, «Facturar a» y notas.
  - Las habitaciones que se cruzan salen desactivadas, con el porqué (`seCruzan` sobre
    `apartados`).
  - Muestra llegada, salida y total. Al guardar, lleva a la reserva.
  - El mismo diálogo edita.
- **Página de la reserva.**
  - Datos: estado (`estadoDeReserva`), habitación, tarifa, llegada, salida, noches, precio, total,
    quien reserva, teléfono, personas, «Facturar a», notas, y quién la hizo y cuándo.
  - Acciones:
    - «Dar entrada», en su ventana: abre `entrada-de-reserva-dialog`, con los datos del huésped
      del ajuste y el nombre y el teléfono ya puestos.
    - «Confirmar por WhatsApp»: `abrirWhatsAppConTexto(mensajeDeConfirmacion(...), teléfono)`.
    - «Editar», «Cambiar habitación», «Cancelar» (con motivo) y «No llegó».
  - Cancelada, «No llegó» o ya en casa: se ve igual pero sin acciones; si está en casa, con enlace
    a la estadía.

- [ ] **Step 1:** Construir las pantallas.
- [ ] **Step 2:** `npm run typecheck` y `npm run build` verdes.
- [ ] **Step 3:** Commit `Hotel: calendario y reservas`.

---

### Task A5: Mapa y entrada directa con reservas

**Files:** Modify `src/app/(app)/hotel/page.tsx`, `src/components/hotel/{mapa-habitaciones,entrada-dialog}.tsx`;
Create `src/components/hotel/llegan-hoy.tsx`.

- **Conteos.** Arriba, además de los de la entrega 1, «Llegan hoy» y «Salen hoy»
  (`conteosDelDia`).
- **Lista «Llegan hoy».** Encima del mapa, solo si hay alguna. Muestra la habitación, quien
  reserva, la hora y el estado. Cada una tiene «Dar entrada», o «Mover» si está en conflicto.
- **Tarjetas del mapa.**
  - Una libre con reserva hoy dice «Reservada · 3:00 p. m.».
  - Una ocupada cuyo huésped choca con la reserva que viene dice «Reserva R-1 en espera», en
    rojo.
  - Limpieza no ve nombres.
- **Entrada directa.**
  - Con un apartado más tarde (`hastaCuandoSePuede`), el diálogo avisa «Reservada desde hoy a las
    3:00 p. m. (R-1): por horas, hasta esa hora».
  - Desactiva las tarifas cuya salida pase de ahí.
  - Si la base igual lo rechaza, muestra su mensaje.

- [ ] **Step 1:** Construir.
- [ ] **Step 2:** `npm run typecheck` y `npm run build` verdes.
- [ ] **Step 3:** Commit `Hotel: llegadas y reservas en el mapa`.

---

### Task A6: Registro de huéspedes

**Files:** Create `src/app/(app)/reports/hotel-huespedes/page.tsx`; Modify `src/lib/hotel-reservas.ts`,
`scripts/tests/hotel-reservas.test.mjs`.

**Interfaces — Produces:** `filasDelRegistro(stays: HotelStay[], rooms: Map<string, HotelRoom>, ahora: Date): { estadia: number; habitacion: string; huesped: string; documento: string; nacionalidad: string; telefono: string; acompanantes: string; placa: string; entrada: Date; salida: string }[]`.
- `salida` es la hora real, o «En casa · sale el 18 de dic., 1:00 p. m.».
- `acompanantes`: «Ana Pérez (001-0000000-1); Luis».
- Orden por entrada.

La página sigue el modelo de `hotel-anulaciones`:
- Período y sucursal; tabla con `fetchAllRows`.
- «Imprimir»: CSS de impresión, sin menú, con el nombre de la sucursal y el período.
- «Exportar».
- Sin `hotel` ver: «Tu rol no permite ver los datos de los huéspedes.»

- [ ] **Step 1:** Prueba que falla: una estadía en casa con dos acompañantes y otra ya salida dan
  las dos filas esperadas.
- [ ] **Step 2:** `npm test` → falla.
- [ ] **Step 3:** Escribir la función y la página.
- [ ] **Step 4:** `npm test`, `npm run typecheck` y `npm run build` verdes.
- [ ] **Step 5:** Commit `Hotel: registro de huéspedes`.

---

### Task A7: Cierre de la parte A

- [ ] **Step 1: Verificación.**
  - `npm test`, `npm run typecheck` y `npm run build` verdes.
  - Suite `hotel.sql` verde con la migración en `begin … rollback`.
  - `restaurante.sql` y `servicios.sql`, también: `_hotel_correr` corre dentro de cada venta de
    Hotel.
  - Huellas de las dos funciones de venta, iguales.
- [ ] **Step 2:** Revisión de la rama completa. Push y PR a `main`, con lo hecho, lo que falta (B)
  y la nota de que la migración todavía no está aplicada.
- [ ] **Step 3:** **Preguntar a Louis** si se aplica la migración y se prueba en «Hotel Prueba».
- [ ] **Step 4: Aplicar, con su OK.**
  - Aplicar y comparar la huella.
  - `get_advisors` sin hallazgos nuevos.
  - Logs de la API sin 300 ni 42501.
- [ ] **Step 5: Prueba en el navegador** (Louis inicia sesión), dos ventanas, escritorio y 375 px:
  - **Reservas:** reservar dos noches y una por horas, y ver los choques en el diálogo y en la base.
  - **Bloqueos y llegadas:** bloquear una habitación; entrada directa por horas antes de una
    reserva; dar entrada desde la reserva, cobrar y dar salida.
  - **Cerrar reservas:** cancelar; «No llegó».
  - **Mensajes y reporte:** WhatsApp; registro de huéspedes, impreso y exportado.
  - **Calendario:** en vivo en la otra ventana.
  - Al final, Hotel apagado.
- [ ] **Step 6:** PR listo. Lo fusiona Louis.

---

# Parte B — Precios por fecha y depósito

Se empieza con la parte A fusionada, en `claude/hotel-entrega-2b` desde `main`.

### Task B1: Reglas puras de precios y depósito

**Files:** Modify `src/lib/hotel-reservas.ts`, `src/lib/types.ts`,
`scripts/tests/hotel-reservas.test.mjs`.

**Interfaces — Produces:**
- **Tipos:**
  - `HotelRatePrice { id; rateId; weekdays: number[] | null; startsOn: string | null; endsOn: string | null; price: number; label?: string }`. En `weekdays`, 0 es domingo.
  - `HotelSettings.depositMode: 'none' | 'first_night' | 'percent'` y `HotelSettings.depositPercent: number | null`.
  - `HotelReservation.nightPrices: number[] | null` y `HotelReservation.depositAmount: number | null`.
- **Funciones:**
  - `precioDelDia(o: { base: number; reglas: HotelRatePrice[]; dia: string }): number`
  - `preciosDeNoches(o: { base: number; reglas: HotelRatePrice[]; desde: string; noches: number }): number[]`
  - `tramos(precios: number[], desde: string): { desde: string; noches: number; precio: number }[]`
  - `depositoSugerido(o: { modo; porciento: number | null; precios: number[] }): number | null`
  - `itbisDelDepositoPerdido(venta: Date, ahora: Date): boolean`: es `true` pasados 30 días.
  - `mensajeDeConfirmacion` suma la línea «Depósito: RD$1,800.00 (pagado)» o «(pendiente)».

- [ ] **Step 1: Pruebas que fallan:**

```js
const reglas = [{ weekdays: [6], startsOn: null, endsOn: null, price: 2500 },
                { weekdays: null, startsOn: '2026-12-24', endsOn: '2026-12-26', price: 3000, label: 'Navidad' }];
assert.equal(precioDelDia({ base: 1800, reglas, dia: '2026-12-18' }), 1800); // viernes
assert.equal(precioDelDia({ base: 1800, reglas, dia: '2026-12-19' }), 2500); // sábado
assert.equal(precioDelDia({ base: 1800, reglas, dia: '2026-12-26' }), 3000); // sábado de Navidad: manda la fecha
assert.deepEqual(preciosDeNoches({ base: 1800, reglas, desde: '2026-12-18', noches: 3 }), [1800, 2500, 1800]);
assert.deepEqual(tramos([1800, 2500, 2500], '2026-12-18'), [{ desde: '2026-12-18', noches: 1, precio: 1800 }, { desde: '2026-12-19', noches: 2, precio: 2500 }]);
assert.equal(depositoSugerido({ modo: 'first_night', porciento: null, precios: [1800, 2500] }), 1800);
assert.equal(depositoSugerido({ modo: 'percent', porciento: 50, precios: [1800, 2500] }), 2150);
assert.equal(depositoSugerido({ modo: 'none', porciento: null, precios: [1800] }), null);
assert.equal(itbisDelDepositoPerdido(rd('2026-11-20T10:00'), rd('2026-12-20T10:00')), false);
assert.equal(itbisDelDepositoPerdido(rd('2026-11-20T10:00'), rd('2026-12-21T10:00')), true);
```

- [ ] **Step 2:** `npm test` → fallan.
- [ ] **Step 3:** Escribir.
- [ ] **Step 4:** `npm test` y `npm run typecheck` verdes.
- [ ] **Step 5:** Commit `Hotel: reglas de precios por fecha y depósito`.

---

### Task B2: Migración de precios por fecha

**Files:** Create `supabase/migrations/<versión>_hotel_precios_por_fecha.sql`; Modify `supabase/tests/hotel.sql` (F*).

**Interfaces — Produces:**
- **Tabla `hotel_rate_prices`:**
  - Columnas: `(id, company_id, branch_id, rate_id → hotel_rates, weekdays smallint[] null, starts_on date null, ends_on date null, price numeric(12,2) check >= 0, label text, created_at)`.
  - Checks: `(weekdays is null) <> (starts_on is null)`; `ends_on >= starts_on`; días entre 0 y 6.
  - `exclude using gist (rate_id with =, daterange(starts_on, ends_on, '[]') with &&) where (starts_on is not null)`.
  - Los días de la semana no se repiten por tarifa. Lo comprueba un trigger con candado de la
    tarifa: «Ya hay un precio para el sábado en esta tarifa.»
  - Se lee como `hotel_rates`. Se escribe solo por RPC.
- **Columnas nuevas:** `hotel_stays.price_fixed boolean not null default false` y
  `hotel_reservations.night_prices numeric(12,2)[]`.
- **Funciones:**
  - `_hotel_precio(p_rate_id uuid, p_dia date) returns numeric`, `stable`: fecha, día de la semana
    o precio base, como `precioDelDia`.
  - `_hotel_cargar_noches(p_stay_id uuid, p_desde timestamptz, p_precios numeric[]) returns void`:
    un cargo `lodging` por tramo de precio igual.
- **Rehechas desde su definición viva, con huella:**
  - `_hotel_poner_tarifa`: por noche usa `_hotel_cargar_noches` con `_hotel_precio` de cada
    noche, y `unit_price` = la primera. Por horas, el precio del día base de la entrada. Pone
    `price_fixed = false`.
  - `_hotel_sumar_noches`: cada noche nueva vale `_hotel_precio` de su día, o `unit_price` si
    `price_fixed`. Se pega al último cargo solo si tiene el mismo precio y no está cobrado.
  - `hotel_cambiar_precio`: además pone `price_fixed = true`, pero solo si quien lo cambia tiene
    `hotel-void` editar en esa sucursal. Sin ese permiso, las noches que se agreguen valen lo de su
    fecha: si no, subir el precio un peso congelaría las noches caras (corregido el 23-dic).
  - `hotel_reservar` y `hotel_editar_reserva`: congelan `night_prices`.
  - `hotel_entrada_de_reserva`:
    - Cambia los cargos de habitación recién nacidos por `_hotel_cargar_noches` con los precios
      congelados de las noches que quedan.
    - Quien llega tarde no paga las primeras.
    - `unit_price` = el de la primera noche que paga.
- **RPC (`hotel-config` editar):**
  - `hotel_guardar_precio_por_fecha(p jsonb) returns hotel_rate_prices`. Claves: `id, rate_id, weekdays, starts_on, ends_on, price, label`.
  - `hotel_quitar_precio_por_fecha(p_id uuid) returns void`.
  - Lo ya congelado no cambia.

- [ ] **Step 1:** Huellas vivas de lo que se rehace, en el ledger.
- [ ] **Step 2: Casos.** Tarifa de 1,800, sábado a 2,500 y «Navidad» del 24 al 26 de dic. de 2027
  a 3,000. Las fechas, como en A2:
  - **F1 — Qué precio manda.** `_hotel_precio` da 1,800 el viernes 19 de feb. de 2027, 2,500 el
    sábado 20 y 3,000 el sábado 25 de dic. de 2027.
  - **F2 — Reglas que se pisan.** Otra regla entre fechas que se cruce falla. Otro «sábado»
    también.
  - **F3 — Dos precios en una estadía.** Con una regla de 2,500 para el día de la semana de
    mañana:
    - Entrada hoy por 2 noches: dos cargos, de 1,800 y 2,500.
    - La factura trae dos líneas, una por noche, cada una con su fecha.
    - Quitar una noche quita la de 2,500.
  - **F4 — Agregar noches.** Agregar una noche cobra el precio de su día. Con el interruptor
    encendido, la noche que suma el reloj también.
  - **F5 — Precio a mano.** `hotel_cambiar_precio` a 1,500 deja todo a 1,500, y la noche que se
    agregue después, también.
  - **F6 — Reserva congelada.**
    - La reserva del 19 al 21 de feb. congela `{1800, 2500}`. Subir la regla del sábado no la
      cambia.
    - Movida a hoy, entrar desde ella cobra lo congelado.
    - Movida para que la llegada fuera ayer, paga solo 2,500.
  - **F7 — Por horas.** El precio sale del día de entrada.
  - **F8 — Nada más cambia.** Todo T*, E*, C* y R* sigue verde.
- [ ] **Step 3:** Suite sin la migración → falla en F1.
- [ ] **Step 4:** Escribir la migración.
- [ ] **Step 5:** Suite verde.
- [ ] **Step 6:** Commit `Hotel: precios por fecha`.

---

### Task B3: Migración del depósito

**Files:** Create `supabase/migrations/<versión>_hotel_deposito.sql`; Modify `supabase/tests/hotel.sql`
(D*); Modify `src/lib/types.ts`, `src/context/cart-provider.tsx`,
`src/components/hotel/cobrar.ts`, `src/components/pos/{checkout-dialog,cart-display,receipt-dialog}.tsx`.

**Interfaces — Produces (SQL):**
- **Ajustes de la sucursal:**
  - `hotel_settings.deposit_mode text not null default 'none'`, con `'none'`, `'first_night'` o
    `'percent'`.
  - `deposit_percent int`, entre 1 y 100, obligatorio con `'percent'`.
- **La reserva:** `hotel_reservations.deposit_amount numeric(12,2) check > 0` y `charging jsonb`.
- **`hotel_charges`:**
  - `stay_id` admite null. Nace `reservation_id → hotel_reservations` (la única FK entre las dos).
  - `kind` admite `'deposit'`, con `(kind = 'deposit') = (reservation_id is not null)` y
    `stay_id is not null or reservation_id is not null`.
  - El check de tiempo deja sin `from_at`/`to_at` también al depósito.
  - Índice único `(reservation_id) where kind = 'deposit' and status = 'active'`.
  - La política de lectura de `hotel_charges` se revisa para que una fila sin estadía se vea con
    `hotel_ve_estadias` de su sucursal.
- **Rehechas con huella:**
  - `_hotel_cargos`: un depósito dentro de una estadía vale 0 y se llama «Depósito de la reserva
    R-28». Lo cobrado de él es crédito y paga la habitación, como ya pasa con lo pagado de más.
  - `hotel_vincular_venta`, en una venta **sin** estadía con líneas de Hotel:
    - Todas tienen que ser el depósito de **una** reserva confirmada de esa empresa y sucursal,
      exactamente las de su `charging`.
    - Si no: «Una línea de Hotel necesita su estadía.» Cancelada: «Esta reserva ya no está
      confirmada.»
    - Al final borra `charging`.
  - `hotel_devolucion`: un depósito todavía en la reserva no ajusta nada.
  - `hotel_reservar` y `hotel_editar_reserva`:
    - Ponen el depósito sugerido según el ajuste, salvo que `p` traiga `deposit` (null = sin
      depósito).
    - Crean o corrigen el cargo: el artículo de la tarifa, cantidad 1, nombre «Reserva R-28 ·
      depósito, Doble».
    - Un depósito ya cobrado no cambia.
  - `hotel_entrada_de_reserva`: pasa el depósito a la estadía (`stay_id`) y borra el `charging` de
    la reserva.
  - `hotel_cancelar_reserva` y `hotel_no_llego`: el depósito sin cobrar pasa a `void`; el cobrado
    se queda como está.
- **Nuevas:**
  - `hotel_fijar_deposito(p_id uuid, p_amount numeric) returns void` — `hotel` editar.
    - Ya cobrado: «El depósito ya se cobró. Para cambiarlo, anula su venta.»
    - Mayor que la habitación: «El depósito no puede pasar de lo que vale la habitación (RD$…).»
    - Null lo quita.
  - `hotel_deposito(p_id uuid) returns jsonb` — `hotel` ver. Devuelve
    `{ amount, billed, due, sale: { id, ncf, fecha } | null }`.
  - `hotel_preparar_deposito(p_id uuid) returns jsonb` — `hotel` editar.
    - Apunta y devuelve la línea con la forma de `pending`.
    - Sin nada que cobrar: «Esta reserva no tiene depósito por cobrar.»

**Interfaces — Produces (front):**
- `Cart.hotelReservationId?: string`, solo para el recibo: la venta no lleva estadía.
- `abrirCobroDeDeposito(reservationId: string): Promise<{ ok: true } | { ok: false; error: string }>`
  en `cobrar.ts`. Usa `lineasDelCobro` y abre el carrito con el cliente de la reserva.
- `OpcionesDelRecibo.hotel` pasa a `{ stayId?: string; reservaId?: string; darSalida: boolean }`.
  Con `reservaId`, el recibo trae «Volver a la reserva».

- [ ] **Step 1:** Huellas vivas en el ledger, contando `create_sale_with_items` y `decrement_…`:
  no cambian.
- [ ] **Step 2: Casos:**
  - **D1 — Monto sugerido.** Con «primera noche», reservar del viernes 19 al domingo 21 de feb.
    de 2027 (1,800 y 2,500) pone un depósito de 1,800. Con 50 %, 2,150. Con `deposit: null`,
    ninguno.
  - **D2 — Cobrar el depósito.**
    - Preparar y cobrar con `create_sale_with_items`: la venta lleva su ITBIS, y
      `hotel_deposito` da `billed` 1,800 y `due` 0.
    - Prepararlo otra vez falla.
    - Cambiar el monto con el carrito abierto, y después cobrar ese carrito, falla con `'%cambió%'`.
  - **D3 — Entrada y salida.** Con la reserva movida a hoy, dar entrada: la cuenta trae por cobrar
    solo la segunda noche, a 2,500. Cobrarla y dar salida: entre las dos ventas, 4,300 antes de
    impuestos.
  - **D4 — Sale antes.** Depósito de 2,150 y se va el sábado, con una noche quitada con permiso:
    «Pagado de más» 350.
  - **D5 — Cancelar y «No llegó».** Cancelar con el depósito cobrado: la venta sigue viva. Sin
    cobrar: el cargo pasa a `void`. Una venta con el depósito de una reserva cancelada falla.
  - **D6 — Anular la venta del depósito.** De una reserva confirmada: vuelve a «por cobrar». De una
    ya en casa: la habitación vuelve a deberse completa.
  - **D7 — Ventas sin Hotel.** Una línea de depósito en una venta con otra estadía falla. Una
    venta normal sale igual que antes (C12).
  - Todo T*, E*, C*, R* y F* sigue verde. También `restaurante.sql`, `servicios.sql`,
    `devoluciones.sql` y `motos_venta.sql`.
  - Node: `lineasDelCobro` del depósito da `precioFijo` y `customPrice` 1,800.
- [ ] **Step 3:** Suite → falla en D1.
- [ ] **Step 4:** Migración y front.
- [ ] **Step 5:** Suites, `npm test` y `npm run typecheck` verdes.
- [ ] **Step 6:** Commit `Hotel: depósito de la reserva`.

---

### Task B4: Pantallas de precios por fecha

**Files:** Modify `src/components/hotel/config/tarifa-dialog.tsx`, `src/components/hotel/{reserva-dialog,entrada-dialog}.tsx`,
`src/lib/hotel-api.ts`, `src/hooks/use-hotel.ts`.

- **En la tarifa,** «Precios por fecha»:
  - La lista: «Sábado: RD$2,500.00» y «24 al 26 de dic. (Navidad): RD$3,000.00», cada una con
    «Quitar».
  - «Agregar»: días de la semana (casillas) o entre fechas, más precio y nombre opcional.
  - El error de la base sale tal cual.
- **Al reservar o dar entrada:** los precios de cada noche («vie RD$1,800 · sáb RD$2,500») y el
  total, con `preciosDeNoches`.

- [ ] **Step 1:** Construir.
- [ ] **Step 2:** `npm run typecheck` y `npm run build` verdes.
- [ ] **Step 3:** Commit `Hotel: pantallas de precios por fecha`.

---

### Task B5: Pantallas del depósito

**Files:** Modify `src/components/hotel/config/ajustes-tab.tsx`, `src/components/hotel/reserva-dialog.tsx`,
`src/app/(app)/hotel/reserva/reserva-client.tsx`; Create `src/components/hotel/deposito.tsx`.

- **Ajustes:** «Depósito de reserva: No · Primera noche · Un % de la estadía», y el campo del %.
- **Diálogo de reserva:** «Depósito», con el sugerido y editable.
- **Página de la reserva:**
  - Estado del depósito: «Depósito pendiente RD$1,800.00» o «Depósito pagado RD$1,800.00
    (E32…)», con enlace a la venta.
  - Botones «Cobrar depósito» (`abrirCobroDeDeposito`) y «Cambiar depósito».
- **Cancelar o «No llegó» con el depósito cobrado:** el diálogo dice «El depósito de RD$1,800.00
  (E32…) se queda en su venta. Si se lo devuelven, un administrador anula esa venta en
  Movimientos.» Pasados 30 días (`itbisDelDepositoPerdido`) agrega «Según la DGII, el ITBIS de un
  depósito cobrado hace más de 30 días ya no se recupera.»
- **WhatsApp:** con el depósito.

- [ ] **Step 1:** Construir.
- [ ] **Step 2:** `npm run typecheck` y `npm run build` verdes.
- [ ] **Step 3:** Commit `Hotel: pantallas del depósito`.

---

### Task B6: Cierre de la parte B

- [ ] **Step 1:** Todo verde como en A7, más `devoluciones.sql` y `motos_venta.sql`. Las huellas de
  las dos funciones de venta, iguales.
- [ ] **Step 2:** Revisión de la rama completa. Push y PR a `main`.
- [ ] **Step 3:** **Preguntar a Louis** si se aplican las dos migraciones y se prueba en «Hotel
  Prueba».
- [ ] **Step 4:** Aplicar con su OK; huellas, advisors y logs como en A7.
- [ ] **Step 5: Prueba en el navegador.**
  - **Precios:** precios por fecha en la tarifa; reserva viernes a domingo.
  - **Depósito:** cobrar el depósito y revisar su comprobante en TesteCF; llegar, cobrar el resto
    y salir.
  - **Cancelar:** otra reserva con depósito cobrado.
  - **Mensaje:** WhatsApp con depósito.
  - Al final, Hotel apagado.
- [ ] **Step 6:** PR listo. Lo fusiona Louis.
