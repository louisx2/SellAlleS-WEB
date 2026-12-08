# Restaurante, entrega 4B: dividir la cuenta y unir mesas — diseño

Fecha: 2026-12-07. Diseño base del módulo: `2026-11-29-restaurante-design.md` (§6 punto 4).

## 1. Qué es y por qué

En una mesa a veces cada quien paga lo suyo, o pagan entre todos a partes iguales, y
a veces un grupo junta dos mesas o dos mesas deciden pagar juntas. Hoy no se puede:
cada mesa tiene **una sola cuenta abierta** y se cobra **entera en una sola factura**
(`restaurante_vincular_venta` exige que la venta lleve exactamente todos los platos del
pedido).

No hay cliente que lo haya pedido todavía. Louis quiere tenerlo listo para cuando lo
pidan, y enseñarlo en la demo a Baco (restaurante «vieja escuela» de Ocoa).

**Decisiones de Louis (2026-12-07):**
- **Cada parte lleva su propia factura**, con su comprobante. Así, si alguien pide
  comprobante con RNC para su almuerzo, se lo lleva solo por lo suyo.
- **Enfoque 1**: varias facturas sobre la misma cuenta (ver §4).

## 2. Metas, lo que no es y lo que sería un fracaso

**Metas**
- Dividir la cuenta al cobrar, **por plato o por persona** (escoger qué platos paga
  esta persona) y **en partes iguales**.
- Cada parte es una venta normal del POS: su recibo, su e-CF, su 10 % de ley y su forma
  de pago.
- La pantalla del pedido dice cuánto se ha pagado y cuánto falta. La cuenta se cierra
  sola cuando no falta nada.
- Unir mesas: pasar a una cuenta los platos de otra mesa, o sumar a la cuenta una mesa
  libre (un grupo que junta mesas), y soltarla después.

**No es**
- Devolver un plato ya cobrado (eso es la 4C).
- Dividir con «Cobrar al pedir»: ahí cada pedido se cobra al tomarlo.
- Pasar platos de una cuenta a otra sin unir las cuentas completas.
- Unir mesas de sucursales distintas.

**Sería un fracaso aunque funcione**
- Que un plato se cobre dos veces, o que alguno se quede sin cobrar.
- Que una cuenta cobrada entera con «Cobrar» se quede abierta porque, mientras el
  cajero tenía el carrito abierto, entró un plato por el camarero o por el QR.
- Que se pierda un plato que está en cocina al unir dos cuentas.
- Que la DGII rechace un e-CF por la cantidad de una línea.
- Que quien no divide note algún cambio: cobrar una cuenta entera sigue igual que hoy.

## 3. Restricciones

- **La DGII acepta 2 decimales en la cantidad de una línea.** `_shared/ecf/armar.ts`
  rechaza antes de enviar cualquier cantidad con más decimales (el proveedor de firmas
  da `CANTIDAD_ITEM_DECIMAL_OVERFLOW`). Toda cantidad parcial va en múltiplos de 0.01.
  `sale_items.quantity` y `restaurant_order_items.quantity` son `numeric(12,3)`.
- Hoy la base permite **una cuenta abierta por mesa**, y lo revisan abrir, mover,
  reabrir y las funciones del QR. Esa regla se queda.
- Migraciones solo por `apply_migration` (MCP del proyecto `qwpjclqinruhtxgkrxwr`), con
  sus `grant` explícitos (CLAUDE.md). Las funciones que ya existen se rehacen desde su
  definición viva (`pg_get_functiondef`), nunca desde una migración vieja.
  `create_sale_with_items` no se toca.
- La suite `supabase/tests/restaurante.sql` crece con los casos nuevos y se corre
  siempre revertida.
- Lo que ve el cliente va en español dominicano sencillo y nunca nombra al proveedor
  de firmas.

## 4. Enfoques

1. **Varias facturas sobre la misma cuenta (elegido).** La mesa sigue con una cuenta
   mientras comen. Al cobrar se escoge qué paga esta persona; la base lleva lo pagado de
   cada plato, y la cuenta se cierra cuando no falta nada. Cambian el cobro, reabrir y
   los reportes que cuentan cuentas. El mapa, el QR, la cocina y los turnos siguen
   igual.
2. **Cuentas aparte en la misma mesa.** «Dividir» crea cuentas nuevas y les pasa los
   platos, y cada una se cobra como hoy. El cobro no cambiaría, pero la mesa tendría
   varias cuentas abiertas, y eso obliga a cambiar el mapa, el QR (a cuál cuenta cae lo
   que piden), «Mover de mesa» y los turnos. Además, las partes iguales obligan a partir
   platos. Se descartó porque en la vida real la cuenta se divide al final, al pagar, y
   el enfoque 1 deja el cambio en un solo sitio.

## 5. Cómo funciona

### 5.1 Lo pagado y lo que falta

- **Pagado de un plato** = la suma de las cantidades de sus líneas (`sale_items` con
  `restaurant_item_id`) en las ventas **vivas** (`cancelled_at is null`) del pedido.
- **Falta de un plato** = su cantidad − lo pagado. Un plato anulado no cuenta.
- La cuenta está **pagada completa** cuando a ningún plato vigente le falta nada.
- La pantalla del pedido enseña, junto a cada plato, si está pagado entero, en parte
  («1 de 2 pagado») o nada. Abajo enseña, en pesos:
  - **Pagado**: la suma de los totales de las facturas vivas;
  - **Falta**: lo que falta, con los precios y ajustes de ahora;
  - **Total** = Pagado + Falta.
- La cuadratura se mide en platos: cada plato se cobra una sola vez. En pesos, la suma
  de las partes puede diferir unos centavos del total de una factura única, porque el
  ITBIS y el 10 % se redondean en cada factura. Si una parte sale con régimen especial
  (E44), esa parte va sin ITBIS, como cualquier venta así.

### 5.2 Cobrar una parte (la base)

`restaurante_vincular_venta` cambia su regla de «la venta lleva exactamente todos los
platos» a esta:
- **Una venta que no cubre todo lo que falta solo entra si es la parte que se preparó
  en «Dividir».** Al tocar «Cobrar esta parte» o «Cobrar una parte», el pedido anota la
  parte en cobro: qué platos y qué cantidades lleva. Va en una columna del pedido, y la
  escribe una RPC nueva. La venta tiene que traer exactamente esas líneas. Si no, se
  rechaza como hoy: «Las líneas del pedido cambiaron. Vuelve a abrir el cobro desde
  Pedidos.» Así, un carrito de «Cobrar» (la cuenta entera) que se quedó viejo porque
  entró un postre se sigue rechazando, igual que hoy. Al cobrar la parte, la anotación
  se borra.
  - Hay una sola parte en cobro por cuenta. Si dos cajeros preparan dos partes a la vez,
    la segunda reemplaza a la primera, y el carrito de la primera se rechaza con el
    mismo mensaje.
- Cada línea con `restaurant_item_id` es un plato vigente de este pedido, con el mismo
  producto, una cantidad mayor que 0, en múltiplos de 0.01, y **no mayor que lo que le
  falta** (sin contar esta venta). Cada plato va una sola vez en la venta, y la venta
  lleva al menos un plato del pedido.
- El 10 % de ley se revisa como hoy, sobre el subtotal de **esta** venta.
- Si con esta venta ya no falta nada, la cuenta pasa a `paid`, con `paid_at`, y se
  congela el % del camarero, igual que hoy. Si todavía falta algo, la cuenta sigue
  abierta.
- Con «Cobrar al pedir» (`charge_mode = 'upfront'`) la venta tiene que cubrir todo lo
  que falta, como hoy, porque al cobrar se manda a cocina.
- Cobrar la cuenta entera es el caso de una sola parte que cubre todo, y queda igual
  que hoy.

### 5.3 Dividir (la pantalla)

Con «Cobrar al final», el pedido enseña **«Dividir»** junto a «Cobrar». En cuanto hay
una parte cobrada, «Cobrar» pasa a llamarse **«Cobrar lo que falta»**.

«Dividir» abre un diálogo con dos pestañas:
- **Por plato.** La lista de lo que falta. Por cada plato se escoge cuántos paga esta
  persona: de uno en uno, o escribiendo una cantidad con hasta 2 decimales (por ejemplo
  0.5 para una picadera a medias). Abajo sale el total de esta parte con ITBIS y el
  10 %, y el botón **«Cobrar esta parte»**.
- **Partes iguales.** «Falta RD$X. ¿Entre cuántos?» (de 2 a 20). Sale cuánto paga cada
  uno, y el botón **«Cobrar una parte»** cobra lo que falta dividido entre ese número.
  La próxima vez propone uno menos. El número se recuerda en ese aparato, no en la
  base: si se abre en otro aparato, se escribe. Lo que falta se reparte siempre en ese
  momento, así que se puede mezclar: uno paga lo suyo por plato y el resto se divide en
  partes iguales.

«Cobrar esta parte» abre el carrito del POS como hoy (`abrirCobroDelPedido`), pero solo
con esas líneas y esas cantidades. Las líneas siguen trancadas en el carrito. Cada
parte se cobra con su cliente, su comprobante y su forma de pago, como cualquier venta.

**Partes iguales y los 2 decimales** (pregunta abierta, §8). Como cada línea solo
admite 2 decimales, «⅓ de cada plato» no se puede facturar exacto. El diseño propone
repartir lo que falta de cada plato en cantidades de 2 decimales, balanceando entre
platos para que las partes queden lo más parejas posible, y que **la última parte se
lleve exactamente lo que quede**. Las partes pueden diferir unos pesos: en una cuenta
de RD$1,200 entre 3, por ejemplo RD$401.50, RD$399.50 y RD$399.00, antes de ITBIS y el
10 %. El diálogo enseña el monto real de esta parte, no un promedio.

### 5.4 Anular una parte, reabrir, cancelar

- **Anular la factura de una parte** (Ventas → anular, como hoy): sus cantidades vuelven
  a «falta» solas, porque solo cuentan las ventas vivas. Si la cuenta seguía abierta, no
  pasa nada más. Si ya estaba pagada, sigue pagada y el pedido enseña lo que falta con
  «Abrir de nuevo», como hoy con una venta anulada.
- **Reabrir** (`restaurante_reabrir_pedido`) se permite cuando la cuenta está pagada y a
  algún plato le falta algo. Hoy exige que no quede ninguna venta viva.
- **Anular un plato** con algo pagado: no se puede. Mensaje: «Ya se cobró una parte de
  este plato. Anula primero la factura de esa parte.»
- **Anular el último plato que faltaba** cuando ya hay partes cobradas: la cuenta se
  cierra sola como pagada, porque ya no falta nada.
- **Cancelar el pedido** con alguna parte cobrada: no se puede. Mensaje: «Este pedido
  tiene partes cobradas. Anula sus facturas primero.»
- **Agregar platos** después de cobrar una parte: sí se puede, porque la cuenta sigue
  abierta.
- **Quitar o poner el 10 %** después de una parte: sí se puede. Las partes ya cobradas
  se quedan como se cobraron, y el cambio aplica a las que faltan.

### 5.5 Unir mesas

En un pedido de mesa, **«Unir mesa»** deja escoger otra mesa de la misma sucursal:
- **Si esa mesa tiene una cuenta abierta:** sus platos pasan a esta cuenta, con sus
  tickets de cocina y sus solicitudes del QR; el ticket sigue en cocina con su estado y
  su hora de envío. La otra cuenta se cierra como cancelada, con motivo «Unida al pedido
  #N» y una columna que apunta a esta. Sus mesas unidas también pasan a esta cuenta.
  Esa columna la usan los reportes para no confundir una cuenta unida con una
  cancelación (§5.6).
- **Si esa mesa está libre:** solo se suma a esta cuenta.
- La mesa unida sale **ocupada en el mapa**, como parte de esta cuenta («con Mesa 3»), y
  tocarla abre esta cuenta. El encabezado del pedido dice «Mesa 3 + Mesa 4». Las
  tarjetas de cocina enseñan la mesa principal.
- **No se puede unir** si cualquiera de las dos cuentas tiene una parte cobrada.
- **«Soltar mesa»** quita una mesa unida de la cuenta. Los platos se quedan donde están.
- Una mesa está en **una sola cuenta abierta a la vez**, como principal o como unida.
  Todo lo que hoy busca «la cuenta abierta de esta mesa» la busca también entre las
  mesas unidas:
  - abrir pedido y mover de mesa;
  - reabrir;
  - el QR: el pedido del cliente cae en la cuenta a la que está unida su mesa, y el
    estado que ve el cliente es el de esa cuenta.
- Cuando la cuenta se cobra o se cancela, sus mesas unidas quedan libres solas.
- **Mover de mesa** cambia la mesa principal. Las unidas se quedan unidas.
- **El camarero** que queda es el de esta cuenta, o el de la otra si esta no tenía.
  **El 10 % quitado** es el de esta cuenta.

### 5.6 Reportes

- **Cocina → Por mesa** ya agrupa por cuenta y suma todas sus ventas. Una cuenta unida a
  otra no tiene ventas y no cuenta. La cuenta se queda en su mesa principal.
- **Camareros y Comisiones:** el % se congela cuando se cobra la última parte. Hasta
  entonces, las partes ya cobradas salen «sin porcentaje» en Comisiones. El reporte de
  Camareros y el reparto de la propina (`porCamarero` y lo que cuenta ventas como
  cuentas) cuentan **cuentas**, no ventas. Una cuenta pagada en tres partes es una
  cuenta, y una parte anulada no anula la cuenta.
- **Platos anulados** (el reporte contra robos) no lista las cuentas unidas a otra. Sus
  platos no se anularon: pasaron a la otra cuenta.
- Los demás reportes leen ventas y no cambian.

### 5.7 Permisos

- **Dividir** pide el mismo permiso que cobrar un pedido hoy.
- **Unir y soltar mesa** piden el permiso de editar pedidos, el mismo de «Mover de mesa».

## 6. Llamadas mías (corregibles)

- Dividir solo con «Cobrar al final».
- El número de partes iguales se recuerda en el aparato y no en la base.
- Por plato se escoge de uno en uno, o escribiendo una cantidad con 2 decimales.
- Partes iguales: casi iguales, y la última cuadra el total (pendiente de Louis, §8).
- Una parte cobrada impide unir, anular un plato y cancelar la cuenta. Primero se anula
  esa factura.
- La cuenta absorbida queda cancelada con motivo «Unida al pedido #N» y un enlace a la
  que la absorbió. No se crea un estado nuevo.
- Las mesas unidas no se sueltan al mover la cuenta de mesa.
- Reabrir sigue siendo a mano. Anular una parte no reabre la cuenta sola.
- El recibo de una parte no dice «parte 2 de 3».
- Tras la revisión del constructor (2026-12-08):
  - Una venta parcial solo entra si es la parte que se preparó en «Dividir». Así,
    «Cobrar» la cuenta entera se sigue protegiendo como hoy.
  - La cuadratura se mide en platos, y en pesos puede haber centavos de diferencia.
  - La cuenta unida no sale en Platos anulados.
  - Camareros y el reparto cuentan cuentas, no ventas.
  - Anular el último plato que faltaba cierra la cuenta.
  - Al revisar si hay existencias al agregar un plato, cuenta solo lo que falta por
    cobrar.
  - Al reabrir una cuenta, sus mesas unidas siguen libres.

## 7. Lo que queda al constructor

- Dónde se guardan las mesas unidas (una tabla o una columna), siempre que se cumpla la
  regla de una cuenta abierta por mesa bajo el mismo candado por sucursal que usan
  abrir y mover.
- Cómo se reparten los centésimos en las partes iguales, siempre que las partes queden
  lo más parejas posible y la última cierre exacta.
- Nombres de funciones y columnas, el diseño visual del diálogo y los mensajes que
  falten, siguiendo los componentes que ya existen.
- Cuáles funciones del QR hay que rehacer para que vean las mesas unidas.
- **Antes de fusionar:** probar en TesteCF una parte con cantidades de 2 decimales
  (E32, y E31 con RNC).

## 8. Pregunta abierta para Louis

**Partes iguales con factura por parte.** La DGII no acepta ⅓ exacto. Hay tres
caminos:
- **a. Casi iguales** (propuesto): cada factura lleva una fracción de cada plato con 2
  decimales. Las partes difieren unos pesos y la última cuadra el total.
- **b. Exactas al centavo**, ajustando unos centavos el precio de una línea en cada
  factura. El precio unitario sale raro en la factura (RD$252.53 en vez de RD$250).
- **c. Una sola factura** para las partes iguales, con varios pagos. Solo «por plato»
  daría factura por persona.
