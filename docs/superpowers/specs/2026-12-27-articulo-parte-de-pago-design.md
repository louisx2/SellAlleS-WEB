# Artículo como parte de pago — diseño

Fecha: 2026-12-27 · Aprobado por Louis en conversación (módulo genérico, tipos por empresa,
«Recibidos» con fotos, conexión con Motopréstamos).

## Para qué

Un cliente entrega un artículo usado y paga solo la diferencia. Lo pidió Delmas (teléfonos), pero
es una función del SaaS: Louis la enciende para cualquier negocio. Hoy no existe, y cada venta admite
un solo método de pago.

**Está bien hecho si:** el cobro se hace en una sola operación, la caja cuadra con el dinero real, la
factura sale por el total y el usado queda registrado con su costo hasta que se vende o se descarta.

**Sería un fracaso si:** se vende un usado que nadie revisó; el cierre de caja pide dinero que nunca
entró; o una empresa sin el módulo nota algún cambio.

## Enfoques considerados

1. **Módulo propio que se conecta con Motopréstamos (elegido).** Sirve a cualquier negocio y aprovecha
   la ficha de moto cuando ese módulo está encendido.
2. **Dentro de Motopréstamos.** Obligaría a Delmas a encender un módulo de motos. Descartado.
3. **Un método de pago más** junto a Efectivo y Tarjeta. No permite pagar la diferencia con otro
   método. Descartado.

Motopréstamos ya tiene algo parecido, pero distinto: *recuperar* una moto vendida a crédito que no se
terminó de pagar. No recibe la moto de un cliente como pago de otra compra.

## Cómo funciona

### Activación y permisos
- Módulo `trade-in`, «Artículo como parte de pago», **apagado por defecto**, por empresa.
- Permiso nuevo `trade-in`, «Artículos recibidos»: `view` (ver la lista), `create` (recibir en el
  cobro), `edit` (revisar, poner en venta, descartar y configurar tipos). El cajero de sistema trae
  `view` y `create`; el administrador, todo. Los roles personalizados existentes no lo traen: hay que
  dárselo.

### Tipos de artículo
- Cada empresa define sus tipos: nombre, cómo se llama su identificador (IMEI, serie, chasis) y sus
  datos extra (texto o número), con el mismo formato de campos que los tipos de vehículo.
- Un tipo puede marcarse «Es vehículo».
- Sin tipos configurados se puede recibir igual, con el tipo «General» (descripción y serie).

### En el cobro
```
Total                    RD$25,000
iPhone 11 usado         −RD$ 8,000   [quitar]
A cobrar                 RD$17,000
[+ Recibir artículo]
[Efectivo] [Tarjeta] [Transf.] [Crédito] [Financiar]
```
- «Recibir artículo» pide tipo, descripción, identificador, estado, datos del tipo, valor, notas y
  fotos. Obligatorios: descripción y valor mayor que cero. Las fotos se pueden agregar después.
- Exige un cliente registrado: queda constancia de quién lo entregó.
- Se pueden recibir varios artículos en una venta. La suma no puede pasar del total.
- El resto se paga con cualquier método. En efectivo, el monto y la devuelta se calculan sobre
  «A cobrar».
- Si el artículo cubre el total, no se pide método ni caja abierta.
- **Crédito y financiamiento:** el artículo es parte del inicial, solo o con dinero. Para vender a
  crédito tiene que quedar saldo; si no queda, se cobra de contado.

### Recibidos
- Pantalla `/recibidos`, por sucursal, con foto, descripción, identificador, cliente, venta, valor,
  fecha y estado; filtro por estado y búsqueda.
- Estados: **Por revisar → En venta | Descartado**, y **Devuelto** si se anula la venta. «Vendido» no
  se guarda: se deduce de que la unidad ya no está disponible.
- Mientras está Por revisar no existe en el inventario, así que no se puede vender.
- **Poner en venta** crea un artículo de inventario con una existencia, el precio que se escriba y el
  valor acordado como costo. El identificador va como código. Si ese código ya existe (por ejemplo,
  un teléfono que la misma tienda vendió antes), se avisa y se puede cambiar.
- **Descartar** pide motivo. No crea un gasto.
- El valor acordado no se edita después de la venta; los demás datos sí, mientras esté Por revisar.

### Con Motopréstamos encendido
- «Poner en venta» un artículo de tipo vehículo crea la unidad en Vehículos, como usada, bajo un
  artículo-vehículo que se elige, con costo = valor, chasis obligatorio y sus fotos copiadas.
- Se anota el número de matrícula y si el cliente la entregó.
- Con Motopréstamos apagado, entra como un artículo normal.

### Dinero, factura y reportes
- **Caja:** el esperado cuenta solo el dinero real.
- **Factura e ITBIS:** por el total. El e-CF no cambia: hoy informa contado o crédito, no el método.
- **607:** la parte del artículo va en la casilla 22 «Permuta»; la suma de las siete casillas sigue
  dando el total.
- **Ventas, ganancias y comisiones:** la venta cuenta completa. Los desgloses **por método** muestran
  «Artículo recibido» aparte. El KPI de ingresos de contado y el de cobros del día cuentan solo dinero.
- **Recibo:** lista cada artículo con su valor y lo pagado en dinero.

### Anular la venta
| Situación del artículo | Qué se devuelve |
|---|---|
| Por revisar | El artículo, más el dinero cobrado |
| En venta y todavía disponible | El artículo (sale del inventario), más el dinero cobrado |
| Vendido, descartado o transferido a otra sucursal | Su valor en dinero, más el dinero cobrado |
| Se anula «Sin devolución» | Nada: el artículo y el dinero se quedan |

- El diálogo de anular dice exactamente qué se devuelve antes de confirmar.
- La nota de crédito sale por el total. En el 607, lo devuelto como artículo va en Permuta.

## Decisiones técnicas

- `sales.trade_in_total` (0 por defecto) lo calcula el servidor. **`sales.amount_paid` incluye el valor
  del artículo**: así deuda, cuotas y ganancia según se cobra siguen dando bien sin tocarlas. Dinero
  real = lo pagado (topado al total) − `trade_in_total`.
- No hay valor nuevo en el enum `payment_method`: el método describe el dinero. Una venta cubierta
  entera por el artículo queda como `cash` con RD$0 en dinero.
- En crédito y financiamiento, el inicial se guarda en dos filas de `credit_payments`: la del dinero y
  otra con método `trade_in`.
- La base es quien manda: módulo, permiso, cliente, montos y estados se validan en el servidor.
- `create_sale_with_items`, `annul_sale`, `close_caja_session` y demás funciones existentes se cambian
  partiendo de su **definición viva** en producción, no del archivo del repo.

## Fuera de esta versión
- Devolver solo una parte de una venta que llevó un artículo (se anula completa).
- Entregar dinero cuando el artículo vale más que la compra.
- Recibir un artículo como abono de una deuda que ya existe.
- Sumar gastos de reparación al costo.
- Comprobante de compras (B11/E41) y 606 por lo recibido.

## Por confirmar con el contador
Qué comprobante necesita el negocio al recibir un equipo de una persona sin RNC, y si la casilla
Permuta es la correcta para su caso. No frena la construcción; sí debe estar claro antes de que una
empresa formalizada lo use con comprobantes.

## Decisiones mías, para que Louis las revise
Varios artículos por venta · fotos opcionales al cobrar · el cajero puede recibir pero no poner en
venta · descartar no crea un gasto · «Sin devolución» deja el artículo en el negocio.
