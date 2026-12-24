# Hotel · Entrega 4 (Enlace de reservas y Ocupación) — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** el cliente pide su reserva desde un enlace del hotel, sin iniciar sesión; recepción la
confirma con una habitación o la rechaza con motivo. Y un reporte dice qué tan ocupado estuvo el
hotel y cuánto entró por tipo y por tarifa.

**Architecture:**
- **La petición es una reserva** `requested` de `hotel_reservations` (la tabla ya lo admite), sin
  habitación y sin apartar nada. Confirmarla pasa por `_hotel_guardar_reserva`, la misma función que
  crea reservas: mismas horas, precios, depósito y candado contra choques.
- **Lo público son cuatro RPC `anon`**, todas detrás de `_hotel_enlace(codigo)`. Lo que el cliente ve
  libre y lo que se le acepta salen de la misma función (`_hotel_enlace_opciones`).
- **Los impuestos los calcula la página** con `totalesPorLinea`, la función del POS. La base solo
  manda precios, si lleva ITBIS y el ajuste del 10 %.
- **Ocupación** se cuenta en la base (`hotel_ocupacion`) y la pantalla solo saca los porcientos.
- **Un solo PR.** Nada de esto cambia cómo se cobra.

**Tech Stack:** Next.js 14 (export estático), Supabase (Postgres, RLS, plpgsql, Realtime, Storage),
Edge Function `c` (Deno), `node --test`.

**Spec:** `docs/superpowers/specs/2026-12-15-hotel-design.md`, aprobado por Louis el 2026-12-15:
§5.8 completo, «Ocupación» de §5.10, las fotos del tipo de §5.2, «por confirmar» y «rechazada» de
§5.6, y §8 (forma del código y límites). Fuera: pago en línea, Airbnb o Booking, envío automático.

## Global Constraints

- **Dónde va el código.** Worktree `…/modulo-hotel-a89eed/SellAlleS-WEB`, rama
  `claude/hotel-entrega-4`, desde `main` `2d1a99d`. No se toca el checkout principal ni los otros
  worktrees.
- **Migraciones.**
  - Solo por `apply_migration` del MCP `732a3f20…` (project_id `qwpjclqinruhtxgkrxwr`), con el OK
    de Louis y antes de fusionar. Nunca `mcp__supabase__*` ni `supabase db push`.
  - Antes, verdes en `begin … rollback` con `correr-suite.sh`. Empiezan con
    `set local lock_timeout = '5s'`. Finales de línea LF. `$W` es la carpeta de trabajo de este plan,
    `.superpowers/sdd/2026-12-24-hotel-entrega-4`; los ayudantes (`leer.sh`, `correr-suite.sh`,
    `correr-huella.sh`, `huella-consulta.sql`, `foto-demo.sh`) se copian de la de la entrega 3.
- **Funciones vivas que se rehacen:** `_hotel_guardar_reserva` (md5 `1c72eeb4…a565`) y
  `hotel_guardar_tarifa` (`00b60ad1…a2de`). Se parte de `pg_get_functiondef`; la migración comprueba
  la huella antes de reemplazarlas y se detiene si no coincide. No se tocan `create_sale_with_items`
  (`242383f3…c51e`), `annul_sale` (`3dc37920…d3ac`), `_hotel_ajustes` ni `_hotel_tomar_reserva`.
- **Objetos nuevos.** `revoke all … from public, anon, authenticated`, y luego grants explícitos a
  `authenticated` y `service_role`. `set search_path = public`. Las `_…`, sin `execute` para nadie.
  `anon` recibe `execute` en las cuatro `hotel_enlace_…` y en nada más; en tablas, nada.
- **Lo que nunca sale por el enlace:** nombre o número de habitación, cuántas quedan, ids de
  habitación, datos de otros clientes, notas de recepción ni el motivo de una cancelación.
- **Edge Functions.** `c` se despliega solo con el OK explícito de Louis, y **sin verificación de
  JWT**, como está hoy. Los códigos de 8, 10 y 12 caracteres se resuelven igual que antes.
- **Interruptor apagado de fábrica** y módulo apagado = nada cambia. Las suites `restaurante`,
  `devoluciones`, `recetas` y `propina_por_linea` pasan sin tocarlas.
- **Formatos.** Hora `America/Santo_Domingo` siempre, aunque el teléfono del cliente esté en otro
  país. Dinero a 2 decimales. `<select>` nativo en diálogos.
- **Palabras que ve la gente:**
  - Cliente: «Pedir reserva», «Por confirmar», «Confirmada», «No se aceptó», «Cancelada», «Venció sin
    confirmar», «Ya entraste». Con depósito: «Depósito: RD$X. El hotel te contactará para
    coordinarlo.» Apagado o código viejo: «Este enlace no está activo.»
  - Recepción: «Por confirmar», «Confirmar», «Rechazar», «Rechazada». Configuración: «Enlace de
    reservas», «Cambiar código», «Sale en el enlace».
- **Base de producción.** Es pequeña: las suites van una tras otra y el navegador a ritmo de persona,
  con pocas pestañas. Las pruebas SQL nuevas usan fechas contadas desde hoy, no fijas.
- **Demo.** Se prueba en la sucursal «Hotel Prueba» (`1e02a297…`). Hotel se enciende solo durante la
  prueba, con el OK de Louis. No se toca Principal ni lo de Baco.
- **Commits** terminan con `Co-Authored-By: Claude Opus 5.6 <noreply@anthropic.com>`. El PR va a
  `main` y lo fusiona Louis, o yo si él lo dice.

**Llamadas de este plan (no están en el diseño, o lo concretan):**
- **El código** tiene 14 letras y números. El enlace queda `sellalles.com/<empresa>/c/<código>` y abre
  `app.sellalles.com/reservar`.
- **Qué tarifas salen.** Todas las activas, y cada una lleva «Sale en el enlace» para esconder una
  que sea solo de recepción (una corporativa, por ejemplo). Un tipo sin tarifas en el enlace no sale.
- **Si el precio cambió** entre la petición y la confirmación, vale el de hoy (el diseño lo congela al
  confirmar). Recepción ve los dos antes de confirmar, y el cliente ve el nuevo.
- **Límites.** Hasta 30 noches y un año por delante. Por aparato: 3 peticiones en 10 minutos. Por
  aparato y por teléfono: 3 sin responder. Por sucursal: 30 en una hora y 100 sin responder.
- **La misma petición dos veces** (doble toque, o se cayó la señal) devuelve la que ya existe.
- **Vencida** es la que ya no se puede confirmar sin cambiarle las fechas: por noche, cuando pasó el
  día de llegada (quien pide a las 8:00 p. m. para hoy mismo sigue por confirmar); por horas, cuando
  pasó su hora más los minutos de gracia. No cambia nada en la base: es como se ve. Recepción la puede
  rechazar, o confirmar con otras fechas.
- **El aviso** (tarjeta y sonido) sale en «Habitaciones» y en «Reservas», no en las demás pantallas.
- **Confirmar o rechazar** pide `hotel` editar, como cancelar una reserva.
- **Fotos:** hasta 6 por tipo, comprimidas como las de productos y en el mismo sitio.
- **Un cuarto «ocupado»** en el reporte es el que tuvo a alguien ese día, por noche o por horas, y
  cuenta una vez. Los días bloqueados no cuentan como disponibles. Si a alguien lo mudaron, cuenta la
  habitación donde terminó.
- **Ingreso** es lo cobrado en el período por habitación, tiempo extra y depósitos, menos lo devuelto,
  sin ITBIS ni 10 %. Los productos y el Restaurante no entran.

## Review Focus

1. Dos clientes piden la última habitación, o recepción la aparta mientras el cliente llena sus
   datos: nadie queda confirmado de más, y cada quien recibe un mensaje que entiende (Task 2, Task 5).
2. El cliente toca dos veces, pierde la señal al enviar o recarga la página: una sola petición, y la
   ve al volver (Task 2, Task 4).
3. Alguien llena el enlace de peticiones falsas cambiando de aparato y de teléfono: hay un tope por
   sucursal, y recepción sigue pudiendo reservar a mano (Task 2).
4. Un cliente en Madrid, o uno que pide a las 11:50 de la noche: «hoy», las horas y las noches son las
   de RD (Task 1, Task 4).
5. El hotel apaga el enlace, cambia el código o esconde una tarifa con la página del cliente abierta:
   no entra una petición con algo que ya no se ofrece, y la página lo dice (Task 2, Task 4).

---

### Task 1: Reglas puras del enlace

**Files:**
- Create: `src/lib/hotel-enlace.ts` (solo `import type`), `src/lib/dispositivo.ts`
- Modify: `src/app/(portal)/mesa/mesa-client.tsx` (usa `dispositivo.ts`)
- Modify: `src/lib/hotel-reservas.ts` (`estadoDeReserva`), `src/lib/types.ts`
- Test: `scripts/tests/hotel-enlace.test.mjs`, `scripts/tests/hotel-reservas.test.mjs`

**Interfaces:**
- Produces, en `hotel-enlace.ts` (las fechas llegan como texto ISO; los días, 'YYYY-MM-DD'):
  ```ts
  export type HotelDelEnlace = {
    negocio: string; logo: string | null; sucursal: string; hoy: string;
    porNoche: boolean; porHoras: boolean; itbisIncluido: boolean; propina: PropinaDeLinea;
  };
  export type OpcionDelEnlace = {
    rateId: string; tarifa: string; horas: number | null; llega: string; sale: string;
    precios: number[]; gravado: boolean; deposito: number | null;
  };
  export type TipoDelEnlace = {
    tipoId: string; nombre: string; descripcion: string | null; capacidad: number | null;
    fotos: string[]; opciones: OpcionDelEnlace[];
  };
  export type EstadoDePeticion =
    'por-confirmar' | 'confirmada' | 'rechazada' | 'cancelada' | 'vencida' | 'en-el-hotel';
  export type PeticionDelEnlace = {
    numero: number; estado: EstadoDePeticion; tipo: string; tarifa: string; llega: string; sale: string;
    personas: number | null; precios: number[]; gravado: boolean; motivo: string | null;
    deposito: number | null; depositoRecibido: boolean;
  };
  export type Busqueda = { forma: HotelRateKind; dia: string; noches: string; hora: string };
  export type DatosDelCliente = { nombre: string; telefono: string; personas: string; nota: string };

  export const MAX_NOCHES_ENLACE = 30;
  export const MAX_FOTOS_DE_TIPO = 6;
  export const TEXTO_DE_PETICION: Record<EstadoDePeticion, string>;
  export function faltaEnBusqueda(b: Busqueda, ahora: Date): { campo: keyof Busqueda; texto: string } | null;
  export function faltaDelCliente(d: DatosDelCliente): { campo: keyof DatosDelCliente; texto: string } | null;
  export function telefonoLimpio(t: string): string | null;
  export function lineasDelEnlace(precios: number[], gravado: boolean, propina: PropinaDeLinea): LineaDelCarrito[];
  export function enlaceDeReservas(code: string, empresaSlug: string): string;
  ```
- Produces, en `dispositivo.ts`: `dispositivoDeEsteTelefono(clave: string): string` (se muda de
  `mesa-client.tsx`; la mesa sigue con la clave `sellalles-mesa-dispositivo`, el hotel usa
  `sellalles-hotel-dispositivo`).
- Produces, en `types.ts`: `HotelReservation.fromLink: boolean`, `HotelRoomType.photos: string[]`,
  `HotelRate.onLink: boolean`, `HotelSettings.linkEnabled: boolean` y `linkCode: string | null`.
- Produces, en `estadoDeReserva`: claves nuevas `'por-confirmar'` («Por confirmar»), `'vencida'`
  («Venció sin confirmar») y `'rechazada'` («Rechazada»). `rejected` deja de decir «Cancelada».

- [ ] **Step 1: Pruebas que fallan**

```js
// telefonoLimpio: solo dígitos, sin el 1 de delante. Es la misma regla que en la base (N9).
assert.equal(telefonoLimpio('+1 (809) 555-0101'), '8095550101');
assert.equal(telefonoLimpio('809-555-0101'), '8095550101');
assert.equal(telefonoLimpio('+34 612 345 678'), '34612345678');
assert.equal(telefonoLimpio('555-0101'), null);

// «Hoy» es el de RD: a las 11:50 p. m. del 5 en RD ya es 6 en Madrid, y el 5 todavía se puede pedir.
const casiMedianoche = new Date('2027-03-05T23:50:00-04:00');
assert.equal(faltaEnBusqueda({ forma: 'night', dia: '2027-03-05', noches: '1', hora: '' }, casiMedianoche), null);
assert.equal(faltaEnBusqueda({ forma: 'night', dia: '2027-03-04', noches: '1', hora: '' }, casiMedianoche).texto,
  'La llegada no puede ser antes de hoy.');
assert.equal(faltaEnBusqueda({ forma: 'night', dia: '2027-03-06', noches: '31', hora: '' }, casiMedianoche).texto,
  'Escribe cuántas noches: de 1 a 30.');
assert.equal(faltaEnBusqueda({ forma: 'hours', dia: '2027-03-05', noches: '', hora: '23:00' }, casiMedianoche).texto,
  'La hora de llegada ya pasó.');
assert.equal(faltaEnBusqueda({ forma: 'night', dia: '2028-03-06', noches: '1', hora: '' }, casiMedianoche).texto,
  'Solo se puede pedir hasta un año antes.');

// El total del enlace es el del POS: 2 noches de 1,800 con ITBIS y 10 % aparte.
const t = totalesPorLinea(lineasDelEnlace([1800, 1800], true, 'aparte'), { itbisIncluido: false });
assert.deepEqual([t.subtotal, t.itbisAmount, t.propinaLegal, t.total], [3600, 648, 360, 4608]);
// Con ITBIS incluido el precio no cambia; con el 10 % aparte se le suma sobre la base.
assert.equal(totalesPorLinea(lineasDelEnlace([2360], true, 'no'), { itbisIncluido: true }).total, 2360);
assert.equal(totalesPorLinea(lineasDelEnlace([2360], true, 'aparte'), { itbisIncluido: true }).total, 2560);

assert.equal(enlaceDeReservas('abcdefghjkmnpq', 'mi-hotel'), 'https://sellalles.com/mi-hotel/c/abcdefghjkmnpq');
```
  `faltaDelCliente`, uno por texto: «Escribe tu nombre.», «El nombre es muy largo.» (más de 80),
  «Escribe un teléfono válido, con su código de área.», «Escribe cuántas personas: de 1 a 99.», «La
  nota es muy larga.» (más de 300). En `hotel-reservas.test.mjs`: `requested` por noche para hoy, a las
  8:00 p. m. (la entrada es a las 3:00) → `por-confirmar`, y al otro día → `vencida`; por horas, dentro
  de la gracia → `por-confirmar`, y después → `vencida`; `rejected` → `rechazada`; ninguna sale en
  `llegadasDeHoy` ni en `conteosDelDia`.

- [ ] **Step 2: Correrlas:** `node --test scripts/tests/hotel-enlace.test.mjs`. Expected: FAIL, no existe el módulo.
- [ ] **Step 3: Implementar** las firmas de arriba. `lineasDelEnlace` junta las noches del mismo precio
  en una línea con su cantidad, como `tramos`, para que redondee igual que la factura.
- [ ] **Step 4: Correr** `npm test` y `npm run typecheck`. Expected: PASS, también `restaurante-qr`.
- [ ] **Step 5: Commit** — `hotel: reglas puras del enlace de reservas`

### Task 2: El enlace en la base

**Files:**
- Create: `supabase/migrations/20261229100000_hotel_enlace.sql`
- Modify: `supabase/tests/hotel.sql` (casos N1–N16 y el número de casos del final)

**Interfaces:**
- Consumes: `_hotel_precio`, `_hotel_precios`, `_hotel_poner_deposito`, `_hotel_deposito_cobrado`,
  `_hotel_alcance`, `hotel_tiene_permiso`, `hotel_puede_configurar`, `empresa_suspendida`,
  `is_module_enabled`, `hotel_room_holds`.
- Produces, `hotel_codigo_enlace() returns text` (`authenticated` y `service_role`: es el valor por
  defecto de una columna que escribe la app), y estas columnas:
  - `hotel_settings.link_enabled boolean not null default false` y
    `link_code text not null unique default public.hotel_codigo_enlace()`, con check de 14 caracteres
    del alfabeto de `restaurante_codigo_qr`.
  - `hotel_room_types.photos text[] not null default '{}'`, con `cardinality(photos) <= 6`.
  - `hotel_rates.on_link boolean not null default true`.
  - `hotel_reservations.link_device text` (null = la hizo recepción), con el formato
    `^[A-Za-z0-9-]{16,64}$` e índice parcial `(branch_id, created_at) where link_device is not null`.
  - `hotel_reservations_habitacion` pasa a `status in ('requested', 'rejected') or room_id is not null`.
- Produces, públicas (`anon`, `authenticated`, `service_role`):
  - `hotel_enlace_ver(p_codigo text) returns jsonb` → `HotelDelEnlace`.
  - `hotel_enlace_disponibles(p_codigo text, p jsonb) returns jsonb` → `TipoDelEnlace[]`.
    `p` = `{forma: 'night'|'hours', dia, noches, hora}`.
  - `hotel_enlace_pedir(p_codigo text, p_dispositivo text, p jsonb) returns jsonb` → `{numero}`.
    `p` = lo de arriba + `{rate_id, nombre, telefono, personas, nota}`.
  - `hotel_enlace_estado(p_codigo text, p_dispositivo text) returns jsonb` → `PeticionDelEnlace[]`, las
    20 últimas de ese aparato en esa sucursal, de 90 días para acá.
- Produces, de recepción (`authenticated`, `service_role`):
  - `hotel_confirmar_peticion(p_id uuid, p jsonb) returns hotel_reservations` — claves de
    `hotel_editar_reserva`; `room_id` obligatorio.
  - `hotel_rechazar_peticion(p_id uuid, p_reason text) returns void`.
  - `hotel_nuevo_codigo_enlace(p_branch_id uuid) returns text` (pide `hotel-config` editar).
- Produces, internas:
  - `_hotel_enlace(p_codigo text) returns hotel_settings`: la puerta de las cuatro públicas.
  - `_hotel_enlace_opciones(p_set hotel_settings, p jsonb)`: valida las fechas y devuelve una fila por
    tarifa que se puede pedir (tipo, tarifa, llega, sale, precios, depósito).
  - `_hotel_deposito_de(p_set hotel_settings, p_precios numeric[]) returns numeric`: la regla del
    depósito, que hoy está escrita dentro de `_hotel_guardar_reserva`; ahora la usan las dos.
  - `_hotel_guardar_reserva(p_id uuid, p jsonb, p_confirmar boolean default false)`: reemplaza a la de
    dos parámetros (se borra en la misma migración, para que no queden dos).

**Reglas que las pruebas no dejan ver solas:**
- **Libre** = existe una habitación del tipo, activa, sin `out_of_service_reason` y sin ningún apartado
  que se cruce con `[llega, sale)`. Por horas, cada tarifa mira su propio rato.
- **Pedir** toma primero el candado `hotel_reservations:<sucursal>` (el del número), y ya con él mira
  la repetida, los límites y si queda libre. Así los límites aguantan envíos a la vez.
- **Repetida** = mismo aparato, tarifa, llegada y salida, todavía `requested`: devuelve su número.
- **Confirmar** toma la fila `for update`, siempre pone los precios de hoy, vuelve a mirar que la
  llegada no haya pasado (los mismos dos mensajes de `hotel_reservar`), deja `status = 'confirmed'` y
  `created_by` = quien confirma.
- **Vencida** en `hotel_enlace_estado` usa esa misma regla, y es la de `estadoDeReserva` (Task 1).

**Mensajes nuevos** (los ve el cliente o recepción, tal cual): «Este enlace no está activo.» · «No se
pudo identificar tu dispositivo.» · «Esa tarifa ya no está disponible. Vuelve a buscar.» · «Ya no queda
esa habitación para esas fechas. Vuelve a buscar.» · «Espera un momento antes de pedir otra vez.» · «Ya
tienes 3 peticiones por confirmar. Espera la respuesta del hotel.» · «Ahora mismo no podemos recibir más
peticiones por aquí. Comunícate con el hotel.» · «Esta petición ya se confirmó.» · «Esta petición se
rechazó.» · «Escoge la habitación.» · y los de fechas y datos de la Task 1.

- [ ] **Step 1: Sacar las huellas** vivas de las dos funciones y guardar la huella del esquema
  (`correr-huella.sh`). Si alguna cambió, parar y revisar.
- [ ] **Step 2: Casos que fallan** en `hotel.sql`:
  - **N1 puerta:** con el interruptor apagado, el módulo apagado, la empresa suspendida o un código que
    no existe, las cuatro públicas dicen «Este enlace no está activo.». `anon` ejecuta esas cuatro,
    ninguna otra `hotel_…`, y no lee ninguna tabla `hotel_…`.
  - **N2 tipos libres:** sale el tipo con una habitación libre; no sale si todas están reservadas, en
    casa, bloqueadas, fuera de servicio o apagadas, ni con el tipo, la tarifa, `on_link` o la forma
    apagados. El texto del jsonb no trae nombres ni ids de habitación, ni la cuenta de libres.
  - **N3 borde:** quien sale a la 1:00 p. m. y quien llega a las 3:00 p. m. del mismo día no chocan.
  - **N4 por horas:** con una reserva dentro de 4 horas, sale la tarifa de 3 horas y no la de 6.
  - **N5 mismos números que recepción:** `precios` y `deposito` son los `night_prices` y
    `deposit_amount` que deja `hotel_reservar` en esas fechas, con precios por fecha y con cada
    `deposit_mode`.
  - **N6 fechas:** ayer, una hora pasada, 0 y 31 noches, y más de 365 días por delante no entran.
  - **N7 pedir:** queda `requested`, con número, sin habitación y sin apartado; recepción todavía puede
    reservar esa última habitación.
  - **N8 repetida:** la segunda igual devuelve el mismo número y hay una sola fila.
  - **N9 límites:** la cuarta en 10 minutos del mismo aparato; la cuarta sin responder del mismo
    aparato, y la del mismo teléfono escrito «809-555-0101» y «+1 (809) 555 0101» desde otro aparato;
    la 31 en una hora y la 101 sin responder de la sucursal. `hotel_reservar` sigue funcionando.
  - **N10 datos:** cada mensaje de nombre, teléfono, personas, nota y aparato.
  - **N11 se fue:** apartada la última, o con la tarifa escondida, después de buscar: cada uno con su
    mensaje, y no queda fila.
  - **N12 confirmar:** queda con habitación, apartado, precio de hoy (la tarifa cambió después de
    pedir), depósito y quién confirmó. En una ocupada dice con qué choca y sigue `requested`. Dos
    peticiones para la última: la segunda no entra. Confirmar dos veces, una rechazada, una vencida
    sin cambiar las fechas, sin `room_id`, sin permiso y desde otra sucursal: cada una con su mensaje.
  - **N13 rechazar:** pide motivo, deja quién y cuándo, y no rechaza una confirmada.
  - **N14 estado:** solo lo de ese aparato en esa sucursal; los seis estados, y una para esta noche
    pedida después de la hora de entrada sigue «por confirmar»; `motivo` solo si se
    rechazó; `depositoRecibido` después de cobrarlo; nunca la habitación.
  - **N15 lo de siempre:** editar, cancelar, «No llegó» y dar entrada a una `requested` siguen diciendo
    «Esta reserva todavía no está confirmada.»
  - **N16 código:** cambiarlo mata el viejo y sirve el nuevo; pide `hotel-config` editar; tiene 14
    caracteres. `hotel_guardar_tarifa` guarda `on_link`, y sin mandarlo lo deja como estaba.
- [ ] **Step 3: Correr** `bash $W/correr-suite.sh hot_resultado supabase/tests/hotel.sql`.
  Expected: NO PASÓ, `function hotel_enlace_ver(unknown) does not exist`.
- [ ] **Step 4: Escribir la migración** y correr
  `bash $W/correr-suite.sh hot_resultado supabase/migrations/20261229100000_hotel_enlace.sql supabase/tests/hotel.sql`.
  Expected: `SUITE_OK 164`.
- [ ] **Step 5: Correr** las suites `restaurante`, `devoluciones`, `recetas` y `propina_por_linea` con la
  migración, una tras otra, y comparar la huella: solo cambian las piezas de arriba.
- [ ] **Step 6: Commit** — `hotel: la base del enlace de reservas`

### Task 3: Configurar el enlace, las fotos y qué tarifas salen

**Files:**
- Create: `src/components/hotel/config/enlace-tab.tsx`, `src/components/hotel/config/fotos-de-tipo.tsx`
- Modify: `src/app/(app)/hotel/config/page.tsx`, `src/components/hotel/config/tipos-tab.tsx`,
  `src/components/hotel/config/tarifa-dialog.tsx`, `src/lib/hotel-api.ts`, `src/lib/hotel-reservas.ts`
  y `src/lib/supabase/mappers.ts` (filas ↔ tipos)
- Test: `scripts/tests/hotel-reservas.test.mjs`

**Interfaces:**
- Consumes: Task 1 (tipos, `enlaceDeReservas`, `MAX_FOTOS_DE_TIPO`), Task 2 (`hotel_nuevo_codigo_enlace`,
  columnas), `optimizarImagen`, `SUFIJO_THUMB`, `slugParaEnlace`.
- Produces, en `hotel-api.ts`: `encenderEnlace(branchId: string, encendido: boolean): Promise<RpcResult<void>>`,
  `nuevoCodigoDeEnlace(branchId: string): Promise<RpcResult<string>>`,
  `subirFotoDeTipo(companyId: string, file: File): Promise<RpcResult<string>>` (la URL pública);
  `DatosDeTipo.photos: string[]` y `DatosDeTarifa.onLink?: boolean`.
- Regla: `hotelSettingsToRow` **no** lleva `link_enabled` ni `link_code`. El enlace se enciende con su
  propia escritura; si no, una «Forma de trabajo» abierta desde antes lo apagaría al guardar.

- [ ] **Step 1: Pruebas que fallan:** `rowToHotelSettings` lee `link_enabled` y `link_code`, y
  `hotelSettingsToRow(rowToHotelSettings(fila))` no trae ninguna de las dos claves; `rowToHotelReservation`
  da `fromLink` true solo con `link_device`.
- [ ] **Step 2: Correrlas:** `node --test scripts/tests/hotel-reservas.test.mjs`. Expected: FAIL.
- [ ] **Step 3: Datos:** las filas, los tipos y las tres funciones. La foto va a `product-images`, en
  `<empresa>/hotel/<uuid>` con su miniatura, `upsert: false` y caché de un año, como `product-dialog.tsx`.
- [ ] **Step 4: Pantallas.**
  - Pestaña «Enlace de reservas»: el interruptor; encendido, el enlace con «Copiar», «Abrir» y «Cambiar
    código» (pregunta «¿Seguro? El enlace que ya compartiste dejará de funcionar.»). Si ningún tipo
    tiene habitación activa y tarifa que salga, lo dice con lo que falta.
  - «Editar tipo»: las fotos, con agregar, quitar y «Poner primera»; avisa al llegar a 6. Subir una
    foto no cierra el diálogo ni borra lo escrito.
  - Tarifa: «Sale en el enlace», encendido.
- [ ] **Step 5: Correr** `npm test`, `npm run typecheck` y `npm run lint`. Expected: PASS.
- [ ] **Step 6: Commit** — `hotel: configurar el enlace, las fotos y las tarifas que salen`

### Task 4: La página del cliente

**Files:**
- Create: `src/app/(portal)/reservar/page.tsx` (`<Suspense>` y `metadata` con título «Reserva tu
  habitación»), `src/app/(portal)/reservar/reservar-client.tsx`,
  `src/app/(portal)/reservar/tipo-libre.tsx`, `src/app/(portal)/reservar/mis-peticiones.tsx`
- Modify: `src/context/auth-provider.tsx` (`publicRoutes` y los dos sitios donde `/mesa` no rebota con
  la sesión abierta), `supabase/functions/c/index.ts`
- Test: `scripts/tests/hotel-enlace.test.mjs`

**Interfaces:**
- Consumes: Task 1 completa, las cuatro públicas de la Task 2, `totalesPorLinea`, `mensajeParaCliente`,
  `thumbUrl`, `fechas`, `cuando`.
- Produces: la ruta `/reservar?c=<código>`; en `c`, `CODIGO_HOTEL` (14 caracteres, mismo alfabeto) →
  302 a `/reservar?c=…`, exista o no el código, como la mesa.
- Produces, en `hotel-enlace.ts`: `quedaLaOpcion(tipos: TipoDelEnlace[], rateId: string): OpcionDelEnlace | null`.

**Comportamiento:**
- Arriba, el nombre y el logo. Luego «Por noche» o «Por horas» (si hay una sola forma, no se pregunta),
  la fecha con las noches o la hora, y «Buscar».
- Cada tipo: foto en miniatura (al tocarla, grande), descripción, «Caben 2», y cada tarifa con su total
  **con impuestos**, lo que incluye («ITBIS y 10 % de ley incluidos») y el depósito si lo hay. Sin
  nada libre: «No hay habitaciones libres en esas fechas. Prueba con otras.»
- Los datos se escriben en la misma página, sin diálogo encima. Al enviar, el botón se apaga hasta que
  responda. Sin respuesta: «No sabemos si llegó. Míralo abajo en «Tus peticiones» antes de repetir.»
- Un error del negocio vuelve a buscar solo, con lo escrito intacto; si la tarifa escogida ya no está,
  se suelta y lo dice.
- «Tus peticiones»: estado, fechas, tipo, total, motivo si se rechazó, y depósito. Se vuelve a leer
  cada 30 s con la página a la vista, y al volver a ella, mientras haya alguna por confirmar.

- [ ] **Step 1: Prueba que falla:** `quedaLaOpcion` devuelve la opción nueva (con su precio de ahora) si
  la tarifa sigue, y null si ya no está.
- [ ] **Step 2: Correrla:** `node --test scripts/tests/hotel-enlace.test.mjs`. Expected: FAIL.
- [ ] **Step 3: Implementar** la página, las rutas públicas y el código de 14 en `c` (sin desplegar).
- [ ] **Step 4: Correr** `npm test`, `npm run typecheck`, `npm run lint` y `npm run build`.
  Expected: PASS y `out/reservar.html` (o `out/reservar/index.html`).
- [ ] **Step 5: Commit** — `hotel: la página donde el cliente pide su reserva`

### Task 5: Recepción confirma o rechaza

**Files:**
- Create: `src/hooks/use-peticiones.ts`, `src/components/hotel/peticiones.tsx`,
  `src/components/hotel/motivo-de-reserva.tsx` (se saca de `reserva-client.tsx`, sin cambiarlo)
- Modify: `src/app/(app)/hotel/page.tsx`, `src/app/(app)/hotel/calendario/page.tsx`,
  `src/app/(app)/hotel/reserva/reserva-client.tsx`, `src/components/hotel/reserva-dialog.tsx`,
  `src/lib/hotel-api.ts`, `src/lib/hotel-reservas.ts`
- Test: `scripts/tests/hotel-reservas.test.mjs`

**Interfaces:**
- Consumes: Task 2 (`hotel_confirmar_peticion`, `hotel_rechazar_peticion`), `useSonido`,
  `tiempoDeSolicitud`, `estadoDeReserva`.
- Produces:
  - `usePeticiones(branchId: string): { peticiones: HotelReservation[]; cargadaPara: string; error: string | null; reload(): Promise<void> }`
    — las `requested`, la más vieja primero, en vivo; sin consultar nada con el módulo apagado o sin
    `hotel` ver.
  - `confirmarPeticion(id: string, r: Partial<DatosDeReserva>): Promise<RpcResult<HotelReservation>>` y
    `rechazarPeticion(id: string, reason: string): Promise<RpcResult<void>>`.
  - `ModoDeReserva` gana `'confirmar'`.
  - `avisoDePrecioNuevo(o: { pedido: number; hoy: number; dinero: (n: number) => string }): string | null`,
    con los dos totales ya con impuestos: es el número que vio el cliente.

**Comportamiento:**
- **Tarjeta «Por confirmar (2)»** encima de «Llegan hoy» y del calendario: nombre, tipo, fechas,
  personas, el total con impuestos (el que vio el cliente), nota, teléfono con enlace a WhatsApp, y hace
  cuánto. Suena solo con una que no
  estaba en la lectura anterior. Una vencida lo dice y la sigue ofreciendo.
- **«Confirmar»** abre el diálogo de reserva con lo que pidió el cliente y el tipo puesto; falta escoger
  la habitación, y las ocupadas salen apagadas con el porqué. Si no queda ninguna de ese tipo: «No queda
  ninguna libre de este tipo en esas fechas. Cambia el tipo o las fechas, o recházala.»
- **«Rechazar»** pide el motivo y avisa: «El cliente lo va a leer en su página.»
- **La reserva** (`/hotel/reserva`) de una petición enseña su estado con los mismos dos botones, «Tipo»
  en vez de «Habitación», y «Pedida por el enlace» en «La hizo». Una rechazada enseña el motivo.

- [ ] **Step 1: Pruebas que fallan:**
```js
assert.equal(avisoDePrecioNuevo({ pedido: 4608, hoy: 4608, dinero: rd$ }), null);
assert.equal(avisoDePrecioNuevo({ pedido: 4608, hoy: 5120, dinero: rd$ }),
  'Cuando la pidió salía en RD$4,608.00. Hoy sale en RD$5,120.00: avísale al cliente.');
```
- [ ] **Step 2: Correrlas:** `node --test scripts/tests/hotel-reservas.test.mjs`. Expected: FAIL.
- [ ] **Step 3: Implementar.** Confirmar o rechazar una que otra persona ya respondió enseña el mensaje
  de la base y vuelve a leer; el diálogo no se queda trancado.
- [ ] **Step 4: Correr** `npm test`, `npm run typecheck` y `npm run lint`. Expected: PASS.
- [ ] **Step 5: Commit** — `hotel: recepción confirma o rechaza las peticiones del enlace`

### Task 6: Contar la ocupación en la base

**Files:**
- Create: `supabase/migrations/20261229110000_hotel_ocupacion.sql`
- Modify: `supabase/tests/hotel.sql` (casos O1–O6)

**Interfaces:**
- Produces: `hotel_ocupacion(p_branches uuid[], p_desde date, p_hasta date) returns jsonb`, `stable`, para
  `authenticated` y `service_role`. Exige `hotel_ve_estadias` en **cada** sucursal («Tu rol no permite ver
  la ocupación.») y un período de hasta 366 días («Escoge un período de hasta un año.»):
  ```
  { "dias": 31,
    "tipos":   [{ "branchId", "tipoId", "tipo", "habitaciones", "disponibles", "ocupadas", "noches",
                  "alquileres", "salidasPorNoche", "nochesDeSalidas", "salidasPorHoras", "horasDeSalidas" }],
    "tarifas": [{ "branchId", "rateId", "tarifa", "tipoId", "tipo", "forma", "estadias", "ingreso" }] }
  ```

**Cómo se cuenta** (hora de RD; los días después de hoy no entran; las anuladas no cuentan):
- **Días de una estadía:** el primero es el de la entrada, contado con `night_cutoff`; el último, el
  día antes de la salida, y al menos el primero. La salida es la de verdad; en casa, la prevista, o ahora
  si ya pasó.
- **`noches`:** días de estadías por noche dentro del período. **`alquileres`:** estadías por horas que
  empezaron en él.
- **`ocupadas`:** pares (habitación, día) con alguien, sin repetir. **`disponibles`:** pares de
  habitaciones activas que ya existían ese día y no estaban bloqueadas, más las que tuvieron a alguien.
- **Duración:** de las estadías que **salieron** en el período: sus noches, o sus horas de verdad.
- **`ingreso`:** líneas de venta con cargo que lleva tarifa, de ventas sin anular con fecha en el período:
  `(quantity − returned_quantity) × precio`, y si la venta trae el ITBIS incluido, dividido entre
  `1 + 0.18` (línea con ITBIS y venta con ITBIS) `+ 0.10` (línea con el 10 % incluido).

- [ ] **Step 1: Casos que fallan:**
  - **O1:** 2 habitaciones, 10 días, una estadía de 3 noches → `disponibles` 20, `ocupadas` 3, `noches` 3.
  - **O2:** la misma habitación alquilada dos veces por horas en un día → `ocupadas` 1, `alquileres` 2.
  - **O3:** una estadía que entra antes y sale después del período cuenta solo sus días de adentro.
  - **O4:** un bloqueo de 2 días resta 2; una habitación ya apagada que tuvo a alguien cuenta esos días, y
    `ocupadas` nunca pasa de `disponibles`.
  - **O5:** 2,560 con ITBIS y 10 % incluidos → 2,000 de ingreso; devuelta la mitad, 1,000; anulada, 0; el
    depósito cuenta el día que se cobró; el agua y un pedido del Restaurante no entran.
  - **O6:** limpieza, recepción de otra sucursal y una empresa ajena no la ven; los días futuros no cuentan.
- [ ] **Step 2: Correr** la suite sin la migración nueva. Expected: `function hotel_ocupacion… does not exist`.
- [ ] **Step 3: Escribirla** y correr
  `bash $W/correr-suite.sh hot_resultado supabase/migrations/20261229100000_hotel_enlace.sql supabase/migrations/20261229110000_hotel_ocupacion.sql supabase/tests/hotel.sql`.
  Expected: `SUITE_OK 170`.
- [ ] **Step 4: Commit** — `hotel: contar la ocupación`

### Task 7: El reporte de Ocupación

**Files:**
- Create: `src/app/(app)/reports/hotel-ocupacion/page.tsx`, `src/lib/hotel-ocupacion.ts` (solo `import type`)
- Modify: `src/lib/permissions.ts`, `src/lib/modules.ts`, `src/app/(app)/authed-layout.tsx` (junto a
  `hotel-huespedes` en los tres)
- Test: `scripts/tests/hotel-ocupacion.test.mjs`

**Interfaces:**
- Consumes: el jsonb de la Task 6; `FiltroPeriodo`, `useFiltroSucursal`, `ExportButton`,
  `isReportVisible`, como `reports/hotel-huespedes/page.tsx`.
- Produces: `resumenDeOcupacion(d: DatosDeOcupacion): { ocupacion: number | null; noches: number;
  alquileres: number; nochesPorEstadia: number | null; horasPorAlquiler: number | null; ingreso: number;
  tipos: (FilaDeTipo & { ocupacion: number | null; ingreso: number })[]; tarifas: FilaDeTarifa[] }`.

- [ ] **Step 1: Pruebas que fallan:** 3 de 20 → `15`; sin habitaciones disponibles → `null` («—» en
  pantalla, nunca «NaN %»); dos sucursales se suman por días y no promediando porcientos (3/20 y 10/10 →
  43.3); el ingreso de cada tipo es la suma de sus tarifas y el total es la suma de los tipos.
- [ ] **Step 2: Correrlas:** `node --test scripts/tests/hotel-ocupacion.test.mjs`. Expected: FAIL.
- [ ] **Step 3: Implementar.** Cinco cifras arriba (Ocupación, Noches vendidas, Alquileres por horas,
  Duración media, Ingreso) y dos tablas («Por tipo de habitación» y «Por tarifa»), con exportar. En el
  teléfono, tarjetas. Una nota corta dice qué es una habitación ocupada y que el ingreso va sin ITBIS,
  10 %, productos ni Restaurante. Las cifras de una forma apagada y en cero no salen.
- [ ] **Step 4: Correr** `npm test`, `npm run typecheck`, `npm run lint` y `npm run build`. Expected: PASS.
- [ ] **Step 5: Commit** — `hotel: reporte de Ocupación`

### Task 8: Verificar y PR

- [ ] **Step 1:** `npm test`, typecheck, lint, build y las suites SQL con las dos migraciones, todo verde
  en el último commit. Revisión final de la rama completa, y su única vuelta de arreglos.
- [ ] **Step 2:** subir la rama y abrir el PR en borrador hacia `main`.
- [ ] **Step 3: Preguntarle a Louis** (una sola pregunta): aplicar las dos migraciones, desplegar `c` y
  probar en «Hotel Prueba» con Hotel encendido.
- [ ] **Step 4: Con su OK:** aplicar por el MCP, comparar huellas (`create_sale_with_items` y
  `annul_sale` iguales), `get_advisors`, y desplegar `c` sin verificación de JWT. Probar un enlace de cada
  largo: 8, 10, 12 y 14.
- [ ] **Step 5: Probar en el navegador**, en «Hotel Prueba» (Louis inicia sesión):
  1. Encender el enlace, poner fotos a un tipo y esconder una tarifa.
  2. Como cliente, en tamaño de teléfono y sin sesión: buscar por noche y por horas, pedir, doble toque
     y recargar. El total es el mismo que da el POS para esa habitación.
  3. Recepción oye el aviso; confirma una, rechaza otra; el cliente ve los dos estados y el depósito.
  4. Dos peticiones para la última habitación: la segunda no se puede confirmar en ella.
  5. Con la página abierta: apagar el enlace, y cambiar el código.
  6. Cobrar el depósito y dar entrada a la confirmada, como cualquier reserva.
  7. Ocupación de ese período, contra lo que se hizo; en claro, en oscuro y en teléfono.
- [ ] **Step 6:** dejar la demo como estaba (Hotel apagado, enlace apagado), pasar el PR a listo con lo
  probado, y preguntarle a Louis si se fusiona.
