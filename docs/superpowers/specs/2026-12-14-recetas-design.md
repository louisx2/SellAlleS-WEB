# Recetas: el plato descuenta sus ingredientes (entrega 4D del Restaurante)

Diseño para que Louis lo apruebe. Es la entrega 4D de `2026-11-29-restaurante-design.md`
(§6 punto 4: «recetas que descuentan ingredientes y agotado automático»). Sigue la fase 1
de julio (`products.tracks_stock`: el plato no maneja existencias propias).

## Intención

Hoy un plato se marca «no maneja existencias» y al venderlo no baja nada. El arroz, la
carne y el pan se cuentan aparte, a mano, o no se cuentan.

Con la 4D, vender un plato baja sus ingredientes. Vendes una hamburguesa y bajan 1 pan,
0.331 lb de carne y 2 lonjas de queso.

Lectura mía (Louis no la corrigió): lo quiere para que el dueño **sepa cuánto le cuesta de
verdad cada plato** y **vea cuándo se le pierden ingredientes**.

No hay restaurante cliente todavía. Los candidatos son Baco («vieja escuela», plato del
día armado) y Rico y Sano. El caso de Baco manda: su plato del día cambia según lo que
elija el cliente (Res o Pollo), así que las opciones también llevan receta.

## Objetivos

- **Receta del plato:** ingredientes y cantidad de cada uno.
- **Receta de cada opción** del plato armado: «Res» lleva 0.331 lb de res, «Pollo» lleva
  0.331 lb de pollo.
- **Al cobrar** bajan los ingredientes del plato y de las opciones elegidas, por cada plato
  vendido.
- **Cuando un ingrediente no alcanza:** el sistema dice que se acabó y **pregunta si vender
  igual** (decisión de Louis).
- **Devolver un plato que no se llegó a hacer** devuelve sus ingredientes (decisión de
  Louis).
- **Anular la venta** devuelve justo lo que se descontó.
- **Costo del plato** sacado de la receta, para que Ganancias muestre la ganancia real.
- **Reporte «Consumo de ingredientes»:** cuánto se gastó de cada uno en un período.

## No objetivos

- **Convertir unidades.** La receta va en la unidad del ingrediente: si la carne se cuenta
  por libra, 150 g se escriben 0.331 lb.
- **Subrecetas** (una salsa hecha de otros ingredientes que entra en un plato).
- **Conteo físico y merma:** contar lo que hay en la cocina y registrar la diferencia.
- **Descontar al mandar a cocina** en vez de al cobrar.
- **Lista de compras** sacada de las recetas.
- **Historial general del inventario.** Solo se guarda lo que descuenta cada venta.
- **Cambiar los artículos que manejan existencias propias.** Un refresco sin existencias
  sigue sin poder pedirse, como hoy: su conteo es exacto.

## Anti-objetivos (sería un fracaso aunque funcione)

- **Que un conteo de ingredientes mal hecho frene un cobro.** La cocina sirve a ojo y el
  conteo nunca cuadra exacto. Por eso se pregunta, no se bloquea, y **la venta nunca se cae
  por ingredientes**.
- **Que un plato descuente dos veces:** su propia existencia y además su receta.
- **Que anular no devuelva lo mismo que se descontó**, por ejemplo porque la receta cambió
  entre la venta y la anulación.
- **Tocar ventas viejas:** no se recalcula el costo de lo ya vendido ni se descuentan
  ingredientes de ventas pasadas.

## Enfoques

1. **La receta guardada aparte; el descuento en el mismo paso que hoy baja las existencias
   al grabar la venta; y una copia de lo descontado en cada línea de la venta.** Elegido.
   - Toda venta pasa por ahí: el POS, el cobro de un pedido, cada parte de una cuenta
     dividida. No hay que tocar cada camino.
   - La copia hace que anular devuelva lo exacto, y alimenta el costo y el reporte.
   - Costo: la línea de la venta tiene que saber qué opciones llevó. Las líneas del
     Restaurante ya lo saben (enlazan el plato del pedido, que guarda las opciones).
2. **Descontar al mandar a cocina.** Más cerca del momento en que se gasta, y contaría el
   plato anulado después de cocinado. Descartado: una venta directa en el POS no pasa por
   cocina, y mover, dividir y anular platos necesitarían cada uno su propio reverso. Queda
   anotado para más adelante.
3. **Solo un reporte de consumo teórico,** sin bajar existencias. Lo más barato y sin
   riesgo. Descartado: no dice «se acabó» y el arroz nunca baja, que es lo que se pidió.

Louis habla de resultados, no de cómo se construye; la elección del enfoque es mía.

## Decisiones

### De Louis

- **Hacer la 4D** (eligió las cuatro de la entrega 4 el 2026-12-07; «Dale» el 2026-12-14).
- **Cuando falta un ingrediente** (2026-12-14): «Que diga que se acabó pero preguntar si
  vender igual».
- **Al devolver un plato** (2026-12-14, opción B): sus ingredientes **vuelven si el plato
  no estaba listo ni entregado** en la cocina. Si ya estaba listo o entregado, no vuelven.

### Llamadas mías (corregibles)

**Qué es una receta.**
- Una lista de líneas: **ingrediente + cantidad**.
- El **ingrediente** es un artículo normal del inventario, **de la misma sucursal** que el
  plato (cada sucursal tiene su catálogo), que **maneja existencias**.
- La **cantidad** es mayor que cero, con hasta 3 decimales, en la unidad del ingrediente.
  Se aceptan decimales aunque el ingrediente se cuente por unidad (medio aguacate). Su
  existencia puede quedar con decimales (9.5 und).
- Un ingrediente va una sola vez por receta.
- La receta es **del plato o de una opción**. La de la opción se suma a la del plato.
- **Un plato con receta no maneja existencias propias.** Guardar una receta apaga
  «maneja existencias» en el plato, y no se puede volver a encender mientras tenga receta.
  Así nunca descuenta dos veces, y un ingrediente nunca tiene receta (no hay subrecetas).
- Un plato sin receta sigue como hoy: no baja nada. Si solo sus opciones tienen receta,
  baja solo lo de las opciones.
- **Un ingrediente también se puede vender solo** (el refresco que va en un combo y se
  vende aparte). Desde que está en alguna receta, sigue la regla de los ingredientes
  también cuando se vende solo: si no alcanza, se pregunta, y la venta no se cae. Al
  compararlo cuenta lo que usan los pedidos abiertos, solo y dentro de recetas. Así una
  venta con el combo y el refresco nunca falla por el orden de las líneas.
- **Las recetas funcionan siempre**, esté el módulo Restaurante encendido o no: son datos
  del artículo. La ficha del producto en Inventario muestra la receta y deja quitarla, para
  que nunca quede una receta escondida descontando. Un artículo puede tener receta aunque
  no esté en el menú de hoy.

**Dónde se edita.**
- En **Restaurante → Menú**: un botón «Receta» junto a «Opciones» en cada plato. En el
  diálogo de opciones, cada opción tiene su «Receta».
- Lo edita quien hoy puede editar las opciones del plato (mismo permiso).
- La ficha del producto en Inventario muestra el costo «según receta», sin poder cambiarlo.

**Cuándo baja.**
- **Al cobrar**, cuando se graba la venta, igual que hoy los artículos.
- Por cada línea de la venta: (receta del plato + recetas de las opciones elegidas) ×
  cantidad vendida, redondeado a 3 decimales por ingrediente.
- Una cuenta dividida descuenta en cada parte lo de esa parte.
- **La venta nunca se cae por ingredientes:** la existencia del ingrediente puede quedar en
  negativo. (Hoy no hay ninguna regla en la base que lo impida.)

**Dónde pregunta «¿vender igual?».** Se pregunta una vez, cuando se pide el plato:
- **Restaurante, agregar un plato al pedido.** Para cada ingrediente compara lo que hay
  con lo que ya usan los pedidos abiertos sin cobrar más lo que se pide ahora (como hoy se
  hace con los artículos). Si no alcanza:
  «Se acabó el Arroz: quedan 0.5 lb y este plato lleva 0.75. ¿Vender igual?»
  Botones «Vender igual» y «No».
- **Aceptar un pedido del QR:** la misma pregunta, a quien lo acepta.
- **POS sin pedido:** al poner en el carrito un plato con receta, la misma pregunta.
- **Al cobrar no se vuelve a preguntar:** el plato ya se aceptó y probablemente ya está
  servido.
- Puede decir «Vender igual» quien está tomando el pedido; no hace falta un permiso
  aparte. No se guarda quién lo dijo: el negativo se ve en el reporte.

**Lo que se ve.**
- En la pantalla del pedido y en el Menú de hoy, el plato al que le falta un ingrediente
  dice «Falta Arroz» en ámbar, no «Agotado». Se puede pedir (y sale la pregunta). Igual en
  cada opción («falta Res»).
- **El menú del QR lo sigue mostrando** como siempre: el cliente no puede contestar la
  pregunta, y el camarero decide al aceptar o rechazar.

**Anular y devolver.**
- **Anular la venta devuelve los ingredientes:** justo lo que guardó la copia, aunque la
  receta haya cambiado después.
- **Devolver un plato** (4C), regla de Louis:
  - **Vuelven** sus ingredientes si el plato del pedido no estaba listo ni entregado
    (pendiente, retenido o en cocina). Es el caso «pagó al pedir y se acabó el chivo».
  - **No vuelven** si ya estaba listo o entregado: se cocinó. Cuentan como usados en el
    reporte.
  - **Venta sin pedido** (directa en el POS): no vuelven.
  - Vuelve la parte de lo devuelto (2 de 3 platos → dos tercios de lo descontado). La copia
    lleva la cuenta de lo que volvió, y la última devolución deja la cuenta exacta.
  - Los artículos que no son platos vuelven como hoy.
- Anular un plato del pedido antes de cobrar no toca nada: todavía no se había descontado.

**Costo.**
- **Costo de un ingrediente** = su costo por unidad base (el de la ficha).
- **Costo que se ve del plato** = su receta, sin opciones. Se mantiene al día cuando cambia
  la receta o el costo de un ingrediente.
- **Costo de la línea vendida** = receta del plato + recetas de las opciones elegidas, con
  los costos de ese momento. Queda congelado en la venta, como hoy.
- Plato sin receta propia pero con opciones con receta: su costo a mano más el de las
  opciones.
- **Ganancias no cambia de regla:** resta el costo de lo devuelto, como hoy. Si los
  ingredientes de un plato devuelto no vuelven, esa pérdida se ve en el reporte de consumo,
  no en Ganancias. Meterla en Ganancias obliga a rehacer tres funciones vivas del dashboard
  y de Ganancias; queda para más adelante si hace falta.

**Reporte «Consumo de ingredientes»** (en Restaurante, junto al reporte de cocina).
- Período y sucursal.
- Por ingrediente: cuánto se usó (con su unidad), cuánto costó y cuánto queda. Lo que
  quedó en negativo, en rojo.
- Sale de las copias de las ventas no anuladas, menos lo que volvió en devoluciones.

**Archivar o borrar un ingrediente.**
- Un ingrediente archivado sigue en la receta y sigue bajando. El editor de recetas lo
  marca «archivado» para que lo cambien.

## Restricciones

- **Base:**
  - Migraciones solo por `apply_migration` del MCP 732a3f20, y las aplica el controlador
    al final. Nunca `mcp__supabase__*` ni `supabase db push`.
  - Cada tabla o función nueva lleva sus `grant` explícitos y `revoke` a `anon`.
  - Nada de recrear `create_sale_with_items` ni `annul_sale` desde el repo. Si hay que
    tocarlas, se parte de la definición viva (`pg_get_functiondef`) y se guarda la huella
    de lo vivo antes de cambiarlo.
- **Cantidades** con 3 decimales: es la escala de `products.stock` y `sale_items.quantity`.
- **Ventas viejas** no cambian.
- **Pruebas:** suite SQL en `supabase/tests/` con la forma
  `begin; … raise exception 'SUITE_OK …'` (se revierte). Las suites `restaurante.sql` y
  `devoluciones.sql` siguen pasando.
- **Textos** en español sencillo.
- **Demo:** no se borra la configuración del Restaurante de la demo (se le enseña a Baco).

## Lo que decide quien construye

- Nombres de tablas, columnas y funciones.
- Cómo se pasa «vender igual» a la base (un parámetro en agregar plato y aceptar QR, por
  ejemplo).
- Cómo se mantiene al día el costo que se ve del plato.
- Cómo el POS conoce las recetas para preguntar al poner el plato en el carrito.
- Dónde exacto va el reporte y su forma, siguiendo el de cocina.
- Los textos exactos, siguiendo los ejemplos de arriba.
