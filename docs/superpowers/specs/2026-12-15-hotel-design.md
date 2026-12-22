# Módulo Hotel — diseño

Fecha: 2026-12-15 · Estado: aprobado por Louis el 2026-12-15. Ese mismo día pidió
que el tiempo extra se pueda encender y apagar (§5.1 y §5.3).

En este documento, **«decisión de Louis»** es lo que él dijo. Todo lo demás es propuesta
mía y se puede corregir; las que más pesan están juntas en §8.

## 1. Intención

Tener listo en SellAlleS un módulo **Hotel** genérico para cualquier hospedaje (hotel,
hostal, villa, cabaña por horas), que se encienda por empresa y se adapte a cada sucursal
sin tocar código. Va después del Restaurante, y una habitación debe poder recibir lo que el
huésped consume en él.

No hay cliente firmado. En la base no hay ninguna empresa con nombre de hospedaje.

**Éxito:**
- En la demo se ve el mapa de habitaciones en vivo, una pareja entra por 4 horas y un
  huésped se queda dos noches, cena en el restaurante, lo carga a la 102 y paga todo en una
  sola factura.
- El día que un hospedaje firme, se enciende y se configuran sus tipos, habitaciones y
  tarifas en minutos.

## 2. Objetivos, no-objetivos y anti-objetivos

**Objetivos**
- **Alquilar por noche y por horas desde la primera entrega** (decisión de Louis).
- **Mapa de habitaciones en vivo** desde varios aparatos: recepción y limpieza.
- **Reservas que hacen el cliente y recepción** (decisión de Louis): el cliente pide por un
  enlace y recepción confirma.
- **Una cuenta por estadía** donde cae todo: habitación, tiempo extra, productos del
  inventario y pedidos del Restaurante.
- **Una sola factura al salir** con la habitación y los consumos (decisión de Louis).
- **Depósito de reserva**, opcional por sucursal.
- **Funciona sin el módulo Restaurante encendido** (parte del «módulo propio» que eligió
  Louis).

**No-objetivos (por ahora)**
- Pago en línea.
- Sincronizar con Airbnb, Booking o cualquier otra plataforma (Louis escogió la opción sin
  esto).
- Precios en dólares.
- Tarifa según la cantidad de personas. Una persona de más se cobra como un producto
  («Persona adicional») agregado a la cuenta.
- Una factura que junte varias habitaciones (una familia o un grupo). Cada habitación lleva
  su estadía y su factura. No se cierra el camino: ver §5.5.
- Cerraduras electrónicas, minibar automático, paquetes y desayuno incluido.

**Anti-objetivos (sería un fracaso aunque funcione)**
- **Cobrar sin crear la venta normal.** Todo cobro, el depósito incluido, pasa por
  `create_sale_with_items`: de ahí salen comprobante, ITBIS, caja, comisiones y reportes. No
  se construye ninguna forma de ocultar ventas.
- **Que se pueda alquilar una habitación y borrar el rastro.** Es el robo clásico en un
  negocio por horas: se cobra en efectivo y se borra la entrada. Una estadía no se borra. Se
  anula con permiso y motivo, y sale en un reporte. Igual con los cargos quitados y el
  tiempo extra perdonado.
- **Dos huéspedes para la misma habitación.** Lo impide la base de datos, no la pantalla.
- **Que cambie algo con el módulo apagado.** Ventas, POS, recibo, Restaurante, 607 y e-CF
  quedan idénticos para quien no use Hotel.

## 3. Restricciones

**Del proyecto**
- App Next con export estático en Cloudflare; datos en Supabase con RLS por empresa y
  sucursal. Lo público solo va por RPC `anon` acotadas y por la función `c` de enlaces.
- Los carritos del POS viven en el navegador (máximo 3). La cuenta de la estadía vive en la
  base, y cobrar es abrir un carrito con lo que falta, como en Servicios y Restaurante.
- Migraciones solo por el MCP de Supabase de SellAlleS. `create_sale_with_items` y las
  funciones del Restaurante se rehacen desde su **definición viva**
  (`pg_get_functiondef`, con huella md5), nunca desde el repo.
- Toda tabla, función o secuencia nueva lleva sus `grant` explícitos y `revoke` a `anon` si
  no le hace falta. Las tablas que se ven en vivo entran en la publicación
  `supabase_realtime`.
- Entre dos tablas, una sola clave foránea: con dos, las consultas con tablas anidadas de
  PostgREST fallan con 300. Los listados que pueden pasar de 1,000 filas usan
  `fetchAllRows`.
- Desplegar Edge Functions (`c`, `ecf-emitir`) necesita el sí de Louis cada vez. El permiso
  para las pruebas SQL que se revierten también se pide de nuevo.
- La demo está puesta para enseñársela al restaurante Baco. Antes de probar Hotel hay que
  preguntarle a Louis dónde (propuesta: una sucursal nueva dentro de la demo).

**De la DGII y del reglamento**

| Regla | Fuente | Qué obliga |
|---|---|---|
| El ITBIS nace al facturar, al terminar el servicio o **al recibir el precio total o parcial**, lo que pase primero. Anular la reserva después de 30 días no anula ese ITBIS. | [Consulta G.L. 3530XXX, 05/07/2023](https://dgii.gov.do/legislacion/consultas/Consultas%20Tecnicas%202023/Julio/Consulta%2019-ITBIS%20Norma%2008-04.pdf), de un hotel con reservas pagadas por adelantado | El depósito se factura el día que se recibe |
| El alquiler por estadías cortas lleva ITBIS; no es vivienda. | [Consulta G.L. 3621XXX, 05/09/2023](https://dgii.gov.do/legislacion/consultas/Consultas%20Tecnicas%202023/Septiembre/Consulta%2014-ITBIS%20servicios%20de%20alquiler.pdf) | Las tarifas nacen con ITBIS |
| El 10 % de ley no entra en la base del ITBIS. | Consultas G.L. 3457XXX y 3679XXX (2023) | Igual que hoy en el Restaurante |
| Salida a la 1:00 p. m. salvo pacto; quien no sale prolonga un día (art. 29). Anticipo mínimo de un día por habitación y reserva confirmada por escrito (art. 31). Recepción verifica la identidad con documento y lo anota en el libro de registro (art. 180). | [Reglamento 818-03](https://fc-abogados.com/reglamento-no-818-03-normativo-del-funcionamiento-de-los-establecimientos-hoteleros/), copia de un bufete, no la Gaceta Oficial | Valores de fábrica, todos configurables |

**Sin confirmar** (no afirmarlo en la app ni a clientes):
- si el 10 % de ley le toca a la tarifa de la habitación;
- si el reglamento hotelero aplica igual a las cabañas;
- si hay un impuesto especial de cabañas o moteles;
- si el e-CF acepta el 10 % en unas líneas sí y en otras no. El formato lo permite, pero no
  se ha probado.

## 4. Enfoques considerados

| | Enfoque | A favor | En contra |
|---|---|---|---|
| **A (elegido por Louis)** | **Módulo propio**: habitaciones, reservas y estadías suyas, con una cuenta por estadía. El Restaurante le manda pedidos. | Maneja fechas, horas y noches de forma natural. Sirve sin restaurante. En el Restaurante se toca poco. | Más trabajo al principio. |
| B | Montarlo sobre el Restaurante: la habitación como una mesa y la estadía como su cuenta abierta. | Sale antes: mapa, cuenta abierta y unir cuentas ya existen. | Una mesa solo tiene la cuenta de ahora mismo, sin reservas. Obliga a encender el Restaurante. Las noches se mezclan con los platos en reportes y comisiones. |
| C | Montarlo sobre Servicios. | Órdenes con cliente y cobro por el POS. | Una orden gira alrededor de una fecha de entrega, no de una habitación ocupada. Descartado. |

Consecuencia de A: el tipo `room` que el Restaurante dejó previsto en sus lugares **no se
usa**. La habitación es de Hotel, y lo que el Restaurante enlaza es la **estadía**.

## 5. Diseño

### 5.1 Configuración por sucursal

El módulo se enciende por empresa (`hotel`, apagado de fábrica) y se configura por sucursal.

| Ajuste | De fábrica |
|---|---|
| Formas de alquiler: por noche · por horas (una o las dos) | Las dos |
| Hora de entrada y de salida por noche | 3:00 p. m. y 1:00 p. m. |
| Corte de madrugada: quien llega antes cuenta como la noche anterior | 6:00 a. m. |
| Cuándo se cobra la habitación: al entrar · al salir, para cada forma | Noche: al salir. Horas: al entrar |
| Cobrar tiempo extra por horas: sí · no (decisión de Louis) | No |
| Cobrar a quien se queda de más por noche: sí · no (decisión de Louis) | No |
| Minutos de gracia antes de sumar tiempo extra o de contar la salida como tarde | 15 |
| Minutos antes de vencer para avisar en el mapa | 15 |
| Datos del huésped obligatorios: nombre y documento, para cada forma | Noche: sí. Horas: no |
| Limpieza: al salir, la habitación pasa a «Limpiar» | Sí |
| Depósito de reserva: no · primera noche · un % de la estadía | No |

El recargo por salir tarde de una estadía por noche va en la tarifa (§5.2). El ajuste del 10 %
de ley sobre la habitación llega en la entrega 3 (§5.7), no antes.

### 5.2 Tipos, habitaciones y tarifas

- **Tipo de habitación** (Sencilla, Suite): nombre, descripción, capacidad (solo
  informativa), fotos para el enlace y orden.
- **Habitación**: número o nombre, tipo, piso o zona, orden, activa y «fuera de servicio»
  con motivo.
- **Tarifa**, de un tipo de habitación:
  - **Por noche**: precio, hora de salida propia opcional (así una «Amanecida» es una tarifa
    por noche que sale a las 8:00 a. m.) y recargo por hora de salida tarde, opcional.
  - **Por horas**: cuántas horas, precio y precio de la hora extra.
  - Un tipo puede tener las que quiera, de una forma o de las dos.
- Cada tarifa **crea su artículo** en el catálogo: es servicio, no lleva existencias y lleva
  ITBIS de fábrica. Es lo mismo que ya hacen los servicios del módulo Servicios, y con eso la
  venta, el e-CF y los reportes la entienden sin nada especial. Ese artículo no se ofrece en
  el buscador del POS: la habitación se cobra desde su estadía.
- El precio de la tarifa sigue la regla de la sucursal sobre ITBIS incluido o aparte.
- **Precios por fecha** (entrega 2): una tarifa puede tener otro precio ciertos días de la
  semana o entre dos fechas (Semana Santa). Entre fechas manda sobre día de la semana.

### 5.3 La estadía

Una **estadía** es una habitación ocupada por alguien.

- **Lleva:** habitación, tarifa con su precio congelado al entrar, entrada, salida prevista,
  huésped, cliente a quien se factura (puede ser otro, por ejemplo su empresa con RNC),
  acompañantes opcionales, placa del vehículo opcional, notas, quién la abrió y su estado.
- **Estados:** en casa → salió, o anulada.
- **Datos del huésped:** nombre, tipo y número de documento (cédula o pasaporte),
  nacionalidad y teléfono. Son datos personales y se guardan **en Hotel, no en Clientes**: la
  lista de Clientes la ve cualquier usuario de la sucursal, y en una cabaña eso pesa. Solo los
  ve quien tiene permiso de recepción.
- **A nombre de quién se factura** es aparte. Sin nada, sale como consumidor final. Se escoge o
  se crea un cliente solo si el huésped pide comprobante a su nombre o va a crédito. Un
  pasaporte no va al campo de RNC.

**Entrar.** En el mapa se toca una habitación libre → se escoge tarifa → noches (o nada, si
es por horas) → huésped → «Dar entrada». Si la sucursal cobra al entrar, abre el cobro de una
vez. Si el cobro no se completa, la estadía queda en casa con la deuda a la vista.

**Mientras está:**
- Agregar noches al precio de la noche, u horas al precio de la hora extra, si no choca con una
  reserva. Una tarifa por horas sin precio de hora extra no se alarga: se cambia de tarifa.
- Cambiar de tarifa (de «4 horas» a «Noche»): el precio nuevo reemplaza al de la habitación y
  al tiempo extra corrido, y lo ya pagado se descuenta.
- Cambiar de habitación: la cuenta se va con el huésped y el cambio queda registrado. El
  precio se mantiene, salvo que recepción escoja la tarifa del tipo nuevo.
- Agregar productos del inventario (agua, toalla) a la cuenta.

**Lo que sube la cuenta es libre; lo que la baja pide permiso.** Una sola regla para todo:
quitar noches, pasar a una tarifa más barata, rebajar el precio, quitar un cargo o perdonar
tiempo extra exige el permiso «anular y perdonar» y un motivo, y sale en el reporte de
anulaciones. La base compara el total de la cuenta antes y después, y lo rechaza si bajó sin
permiso. Sin esto, recepción podría cobrar tres noches en efectivo y registrar una. Los pedidos
del Restaurante siguen sus propias reglas (§5.7): anular un plato o regresar el pedido no pasa
por este permiso.

Si lo ya pagado pasa del total nuevo, la cuenta dice **«Pagado de más»** con el monto, no
bloquea la salida y no se convierte en saldo a favor. Devolverlo es cosa del administrador
(§5.5).

**Tiempo extra.** Cada forma de alquiler tiene su interruptor por sucursal, los dos apagados de
fábrica (decisión de Louis).

*Apagado:* no se suma nada solo, aunque la tarifa tenga precio de hora extra o recargo. El mapa
avisa «Se pasó de la hora» y recepción decide: agrega horas (por horas) o una noche (por noche), o
da salida sin cobrar. Esa salida tarde sin cobrar queda en el reporte de anulaciones.

*Encendido:*
- *Por horas:* pasada la salida más la gracia, cada hora empezada suma una hora extra, contando
  desde la hora de salida. No hay tope. Si la tarifa no tiene precio de hora extra, el mapa dice
  «Se pasó de la hora» y recepción cambia la tarifa.
- *Por noche:* pasada la salida más la gracia, cada hora empezada suma el recargo, hasta llegar
  al precio de una noche. Ahí esas horas pasan a ser **una noche más**, la salida se corre un
  día y la cuenta empieza de nuevo al día siguiente. Quien se queda tres días de más paga tres
  noches. Si la tarifa no tiene recargo, el mapa dice «Se pasó de la hora» y recepción agrega la
  noche o da salida, igual que con el interruptor apagado.
- Ejemplo, encendido: 4 horas por RD$800, hora extra RD$200, gracia 15 minutos, entra a las 2:00. Sale a
  las 6:10: RD$800. Sale a las 6:20: RD$1,000. Sale a las 7:05: RD$1,200.
- El extra se calcula con el reloj de la base, se ve correr en el mapa y en la cuenta, y se
  congela al cobrar o al dar salida. Si se cobró y el huésped sigue ahí, sigue sumando desde lo
  ya cobrado.

**Salir.** «Dar salida» exige que no falte nada por cobrar. Dejarlo a crédito es una venta a
crédito normal a ese cliente y cuenta como cobrado. Si el huésped se fue sin pagar, quien
tenga permiso cierra la estadía con motivo, y lo no cobrado sale en el reporte de anulaciones.
Al salir se guarda la hora real y la habitación pasa a «Limpiar».

**Salida antes de tiempo.** Las noches no usadas se quitan con la regla de arriba: permiso y
motivo. Si ya estaban cobradas, la cuenta queda en «Pagado de más».

**Anular una estadía.** Exige permiso y motivo. Solo se puede si no le queda nada cobrado, es
decir, si todas sus ventas están anuladas o devueltas por completo.

### 5.4 Mapa de habitaciones

Pantalla principal de recepción, en vivo, con filtro por piso y por estado:

```
PISO 1
┌──────────┐ ┌──────────────┐ ┌──────────┐ ┌──────────────┐
│ 101      │ │ 102          │ │ 103      │ │ 104          │
│ Libre    │ │ Ana Pérez    │ │ Limpiar  │ │ 4 horas      │
│ Sencilla │ │ noche 2 de 3 │ │ Sencilla │ │ quedan 0:35  │
└──────────┘ └──────────────┘ └──────────┘ └──────────────┘
PISO 2
┌──────────────────┐ ┌──────────────────────┐ ┌─────────────────────┐
│ 201 Suite        │ │ 202 Suite            │ │ 203                 │
│ Reservada · hoy  │ │ Se pasó 0:22 · +200  │ │ Fuera de servicio   │
└──────────────────┘ └──────────────────────┘ └─────────────────────┘
```

Arriba van los conteos: libres, ocupadas, por limpiar y, desde la entrega 2, llegan hoy y
salen hoy. Tocar una habitación abre lo que se puede hacer con ella. Sirve en el celular.

**Limpieza:** «Limpiar» → «Lista», con quién y cuándo. Una habitación por limpiar no se
alquila. El rol sugerido «Limpieza» ve el mapa sin dinero ni datos del huésped y solo marca
habitaciones. Quien no tiene usuario se lo dice a recepción, para no gastar un cupo.

### 5.5 La cuenta y el cobro

La cuenta de la estadía tiene **cargos**: la habitación, el tiempo extra, los productos y los
pedidos del Restaurante. Cada cargo sabe cuánto vale y cuánto se ha facturado ya. Lo que
falta es la resta.

- **Cobrar todo** abre en el POS un carrito con lo que falta, y sigue el cobro de siempre. La
  base comprueba al guardar que las líneas sean las que tocan. Si la cuenta cambió mientras
  tanto, la venta no entra y se pide volver a abrir el cobro.
- **El precio de la habitación no se toca en el carrito.** Hoy el POS deja editar el precio de
  cualquier línea y aplica solo el descuento del cliente; ninguna de las dos cosas vale en las
  líneas de habitación y tiempo extra. La base compara el precio de la línea con el del cargo, no
  solo la cantidad. Una rebaja se hace en la estadía, con permiso. Los productos agregados en
  recepción siguen las reglas normales del POS y se dan por cobrados por cantidad, no por monto.
- **Cobrar una parte**: se marcan los cargos que se pagan ahora, para quien quiera pagar una
  comida aparte.
- **Cobrar al entrar** es lo mismo: factura la habitación en ese momento, y al salir se cobra
  solo lo que se haya sumado después.
- **Cómo sale en la factura:** «Habitación 102 · Noche (15 al 17 de dic.)», cantidad 2, al
  precio de la noche; una línea por cada precio distinto. Si ya se facturó una parte que no
  son noches completas, sale una línea por lo que falta: «Habitación 102 · 2 noches, resto».
  Nunca se mandan líneas en negativo.
- **El enlace va en la línea de la venta** (línea → cargo → estadía), además de en la venta.
  Así un día se podrían cobrar varias habitaciones en una factura sin rehacer nada.
- **Si se anula la venta**, sus cargos vuelven a estar por cobrar. Si el huésped ya salió, la
  estadía aparece en «Salidas por cobrar» y se cobra desde ahí; la habitación no se vuelve a
  ocupar.
- **Devolver dinero** usa lo que ya existe, sin cambiarlo: «Anular venta» y «Devolver
  artículos», que hoy solo puede hacer un **administrador**. Aplica también cuando se cobra al
  entrar: si la pareja se arrepiente a los cinco minutos, hace falta el administrador. Una venta
  a crédito no admite devolución parcial: se anula entera y se cobra de nuevo.
- **Si se devuelve una parte**, lo devuelto no vuelve a aparecer como por cobrar: baja lo
  facturado y lo que vale el cargo.
- **Inventario:** los productos bajan al cobrar, como en el Restaurante, y al agregarlos se
  avisa contando lo que otras cuentas abiertas de Hotel ya tienen pedido.

### 5.6 Reservas (entrega 2)

**Estados:** por confirmar (solo las del enlace) → confirmada → en casa. También: rechazada,
cancelada y no llegó.

- **Confirmada = habitación apartada.** Una reserva confirmada tiene siempre una habitación
  asignada, que recepción puede cambiar por otra libre. Una petición por confirmar no aparta
  nada.
- **Por noche y por horas**: una reserva por horas lleva fecha y hora de llegada.
- **No hay choques:** entre reservas confirmadas, estadías en casa y bloqueos de la misma
  habitación no puede haber dos a la vez. Lo garantiza la base aunque dos personas guarden en
  el mismo segundo. Al dar entrada directa por horas en una habitación reservada para más
  tarde, se avisa hasta qué hora se puede y no deja pasar de ahí.
- **Si el huésped anterior no ha salido**, la realidad manda: la habitación sigue ocupada, la
  reserva que viene se marca en rojo y recepción la mueve a otra.
- **Calendario**: habitaciones a la izquierda, días arriba, una barra por reserva, estadía o
  bloqueo. Tocar un hueco crea una reserva. Arrastrar para mover queda fuera de la primera
  versión. Las de horas se ven en el detalle del día.

```
            Lun 15   Mar 16   Mié 17   Jue 18
101         ███ Ana Pérez ███         ▒ R-31 ▒
102                  ▒▒▒ R-28 Pujols ▒▒▒
201 Suite   ░ fuera de servicio ░
```

- **Precio:** se congela al confirmar. Con precios por fecha, cada noche lleva el suyo.
- **Confirmación por escrito:** un botón abre WhatsApp con el mensaje listo (fechas, tipo,
  precio, depósito y hora de entrada), como hace hoy Servicios. Se manda desde el teléfono del
  hotel; no hay envío automático.
- **Bloqueos** por fechas (pintura, reparación), con motivo.

**Depósito**
- Se cobra como **venta normal el día que se recibe**, con su comprobante e ITBIS: «Reserva
  R-28 · depósito, habitación Sencilla». Cuenta como ya facturado de la habitación, y al salir
  se cobra solo el resto.
- El sistema propone el monto según el ajuste y recepción puede cambiarlo, sin pasar del
  valor de la habitación. Se expresa en el precio de la tarifa y el POS le suma los impuestos,
  como a cualquier línea.
- Sin depósito pagado, la reserva sigue confirmada y dice «Depósito pendiente». No se cancela
  sola.
- **Si se cancela o no llega**, el hotel escoge: se queda con el depósito (la venta queda como
  está) o lo devuelve con la anulación o devolución que ya existe. Pasados 30 días se avisa
  que, según la DGII, el ITBIS de ese depósito no se recupera.

### 5.7 Consumos del Restaurante (entrega 3)

Con los dos módulos encendidos en la misma sucursal:

- En el pedido, junto a «Cobrar», sale **«Cargar a habitación»**: se escoge entre las
  habitaciones ocupadas, viendo número y nombre del huésped para confirmarlo con la persona.
  El camarero no ve ni documentos ni el resto de la cuenta.
- También se puede **abrir un pedido para una habitación** (servicio al cuarto): el ticket de
  cocina dice «Hab. 102». Es un tipo de pedido nuevo, «Habitación», junto a mesa, mostrador,
  llevar y delivery, y entra en el ajuste de qué tipos llevan el 10 %.
- Al cargarlo, la mesa queda libre, lo que falte se manda a cocina y la cocina sigue igual. El
  pedido pasa a un estado nuevo, **cargado a habitación**: ni abierto ni cobrado. No se le
  agregan más platos; se abre otro.
- **Los platos siguen siendo del pedido.** La cuenta de la habitación los muestra, no los
  copia. Anular un plato antes de cobrar sigue las reglas del Restaurante (permiso, motivo y
  reporte), y la cuenta baja sola.
- Se puede **regresar al Restaurante** mientras no se haya cobrado, para el que se cargó a la
  habitación equivocada.
- Una estadía puede marcarse **«No acepta cargos»**: no sale en la lista del camarero.
- Un pedido con partes ya cobradas carga solo lo que falta.
- El pedido queda **cobrado** cuando se paga la factura de la habitación. En ese momento se
  congela la comisión del camarero y bajan los ingredientes, como hoy. Si se anula la venta, el
  pedido vuelve a «cargado a habitación».

**Una sola factura con el 10 % solo donde toca**

Hoy el 10 % de ley se calcula sobre toda la venta, y una venta admite un solo pedido. Hay que
ampliarlo:

```
Habitación 102 · 2 noches      3,600.00
Cena del lunes                   850.00
Desayuno del martes              400.00
Subtotal                       4,850.00
10 % de ley (solo comida)        125.00
ITBIS 18 %                       873.00
Total                          5,848.00
```

- **Cada línea sabe si lleva el 10 %.** La base del 10 % es la suma, sin ITBIS, de las que lo
  llevan. Una venta sin ese dato se comporta igual que hoy: todas o ninguna.
- Los platos lo llevan según el ajuste del Restaurante y si se quitó en ese pedido. La
  habitación, según un ajuste nuevo de Hotel, apagado de fábrica. Los productos agregados en
  recepción no lo llevan.
- Cada línea dice también si el 10 % va **aparte o incluido** en su precio, porque el Restaurante
  y Hotel pueden tener ajustes distintos en la misma factura. Incluido exige precios con ITBIS
  incluido, como hoy. En la habitación, el ajuste alcanza también al depósito y al precio que
  enseña el enlace.
- La misma regla vive hoy en **tres** sitios y se cambia en los tres a la vez, con las mismas
  pruebas: la app (`totales-venta.ts`), la función del e-CF (`armar.ts`) y la base
  (`_totales_nota`, de las devoluciones). Además, `restaurante_vincular_venta` exige que el 10 %
  sea el de toda la venta y rechaza propina en una venta sin pedido: hay que enseñarle la venta
  de una estadía.
- Hoy, si el 10 % iba incluido **se deduce** comparando la suma de las líneas con el total. En una
  factura mixta eso no funciona: hay que leerlo de la línea en el recibo, el e-CF y el reporte de
  Ganancias, que si no le quitaría el 10 % también a la habitación.
- **e-CF:** la marca de propina va solo en las líneas que la llevan. **Se prueba en TesteCF
  antes de encenderlo en cualquier empresa.** Si la DGII no lo acepta, se para y se le
  presentan opciones a Louis; no se resuelve con un arreglo callado.
- **Devoluciones parciales:** cada línea devuelve su parte del 10 %, y las que no lo llevan no
  devuelven nada por ese concepto.
- **Reportes del Restaurante:** Camareros, Propina legal y Cocina cuentan los pedidos pagados
  con la habitación, cada uno con lo suyo, sin meter las noches.
- **Comisiones por vendedor:** hoy una venta con comisión de camarero sale completa del reporte,
  para no pagarla dos veces. En una factura mixta solo se quitan los platos de ese camarero; la
  habitación sigue contando para su vendedor.

### 5.8 Enlace de reservas (entrega 4)

- Un enlace fijo por sucursal, `sellalles.com/<empresa>/…`, para redes y WhatsApp.
- El cliente pone fechas (o fecha, hora y tarifa por horas) y ve los **tipos** con algo libre,
  sus fotos y el precio total **con impuestos**. No ve números de habitación ni cuántas quedan.
- Deja nombre, teléfono, cantidad de personas y una nota. No se le piden documentos.
- Entra **por confirmar**, con aviso en recepción. Recepción confirma (y asigna habitación) o
  rechaza con motivo.
- El cliente ve el estado en la misma página. Si hay depósito, le dice cuánto es y que el
  hotel lo contactará.
- Protección: solo RPC públicas acotadas, límite de peticiones por aparato y por teléfono, y
  un código que se puede cambiar, como en el QR de las mesas.
- Interruptor por sucursal, apagado de fábrica.

### 5.9 Permisos y roles

| Recurso | Para qué |
|---|---|
| Hotel: recepción (ver, crear, editar) | Mapa, entradas, salidas, cuenta y reservas |
| Hotel: anular y perdonar (editar) | Todo lo que baje una cuenta (§5.3), anular estadías y cerrar sin pagar |
| Hotel: limpieza (ver, editar) | Mapa sin dinero ni huéspedes, y marcar habitaciones listas |
| Hotel: configuración (ver, editar) | Ajustes, tipos, habitaciones y tarifas |

Cobrar sigue pidiendo el permiso del POS, y devolver dinero, ser administrador. Roles sugeridos:
«Recepción» y «Limpieza», que solo se crean con el módulo encendido, como los del Restaurante.
Rubro nuevo «Hotel / Hospedaje», que enciende el módulo y siembra las categorías «Hospedaje» y
«Bebidas».

### 5.10 Reportes

- **Anulaciones de Hotel** (entrega 1): estadías anuladas, todo lo que bajó una cuenta, salidas
  tarde sin cobrar y salidas sin pagar, con quién, cuándo, cuánto y motivo.
- **Registro de huéspedes** (entrega 2): por fechas, con documento, habitación, entrada y
  salida; se imprime y se exporta.
- **Ocupación** (entrega 4): % de ocupación, alquileres por horas, ingreso por tipo y por
  tarifa, y duración media.

Ventas, ITBIS, 607 y caja salen de las ventas normales, sin cambios. Ganancias y Comisiones
cambian en la entrega 3 por la factura mixta (§5.7).

## 6. Entregas

Cada una en su rama y su PR, con un revisor por tarea y prueba en la demo antes de fusionar.
Cada una sirve por sí sola.

1. **Recepción.** Módulo, permisos, rubro, configuración, tipos, habitaciones, tarifas, mapa
   en vivo, entrada directa por noche y por horas, cuenta con productos, tiempo extra, cambio
   de habitación y de tarifa, cobro por el POS (al entrar, al salir o una parte), salida,
   limpieza y reporte de anulaciones. Con esto ya trabaja una cabaña o un hostal sin reservas.
2. **Reservas.** Calendario, reservas de recepción, sin choques, bloqueos por fechas, precios
   por fecha, depósito, confirmación por WhatsApp, cancelar y no llegó, registro de huéspedes.
3. **Restaurante.** Cargar pedidos a la habitación, servicio al cuarto, una sola factura con
   el 10 % por línea, ajuste del 10 % sobre la habitación, prueba en TesteCF, y reportes del
   Restaurante, Ganancias y Comisiones al día.
4. **Cliente.** Enlace de reservas y reporte de ocupación.

**Más adelante, si lo piden:** una factura para varias habitaciones, tarifa por personas,
arrastrar en el calendario, Airbnb y Booking, dólares.

La entrega 1 debe guardar ya la salida prevista de cada estadía, para que las reservas de la
entrega 2 se apoyen en ella sin rehacer nada.

## 7. Decisiones de Louis (2026-12-15)

- Alquiler por noche y por horas, las dos desde el principio: «Las dos».
- Reservan «Cliente y recepción»: el cliente pide por un enlace y recepción confirma; sin
  Airbnb ni Booking.
- «Una sola factura» al salir, con la habitación y los consumos.
- «Módulo propio», en vez de montarlo sobre el Restaurante.
- Tiempo extra con interruptores, dicho en un chat aparte: «eso del tiempo por hora deber ser
  activable y lo que se quenden mas por noche tiene que ser actibable». Al proponerle dos por
  sucursal, apagados de fábrica: «si los interruptores».

## 8. Llamadas mías (corregibles) y lo que queda al constructor

**Llamadas mías que más pesan:**
- Reservas en la entrega 2 y Restaurante en la 3.
- Una reserva confirmada siempre tiene una habitación asignada.
- La petición del cliente no aparta habitación hasta que recepción confirma.
- El depósito es una venta normal ese mismo día, y la factura de salida trae solo el resto.
- Con su interruptor encendido, el tiempo extra se suma solo, con las reglas y el ejemplo de §5.3.
- El interruptor que vale para un huésped es el que había cuando entró o cambió de tarifa, igual
  que su precio. Encenderlo hoy no le cobra de golpe a quien ya estaba pasado.
- Por noche y apagado, el recargo por hora no se usa. Quien quiera cobrar un par de horas de más
  agrega un producto («Salida tarde») a la cuenta.
- El 10 % de ley sobre la habitación viene apagado: cada hotel lo decide con su contador.
- Cada habitación lleva su propia factura.
- Las horas, la gracia y los demás valores de fábrica de §5.1.

**Llamadas mías tras la revisión del constructor (2026-12-15):**
- Todo lo que baje una cuenta pide permiso y motivo, y sale en un reporte.
- El precio de la habitación no se cambia en el carrito del POS ni le aplica el descuento del
  cliente.
- Devolver dinero ya cobrado sigue siendo solo del administrador. Abrirlo a recepción tocaría
  dos funciones que usan todas las empresas; si un hospedaje lo necesita, se decide aparte.
- Los datos del huésped se guardan en Hotel y no en la lista de Clientes.
- Con el interruptor encendido, quien se queda de más por noche paga otra noche por cada día, y por
  horas no hay tope.
- El 10 % sobre la habitación llega completo en la entrega 3.

**Queda al constructor:** nombres de tablas, columnas, funciones y rutas; si reserva y estadía
son una tabla o dos; cómo se garantiza en la base que no haya choques (`btree_gist` está
disponible en el proyecto, sin instalar); cómo se guarda lo facturado de cada cargo; el diseño
visual con los componentes que ya existen; la forma del código del enlace público (hoy la
función `c` distingue los códigos por su largo: 8, 10 y 12); y los límites exactos del enlace.
