# Devolución parcial de una venta (entrega 4C del Restaurante)

Diseño para que Louis lo apruebe. Es la entrega 4C de `2026-11-29-restaurante-design.md`
(§8: «la devolución o nota de crédito parcial por plato queda para la entrega 4»).

## Intención

Hoy, si un cliente ya pagó y algo de lo que compró se devuelve, la única salida es
**anular la venta entera** (`annul_sale`) y volver a cobrar lo que se queda.

El caso que la origina es del Restaurante: el cliente pagó al pedir y se acabó el chivo.
Pasa igual en cualquier tienda: el cliente devuelve una de las tres camisas.

Louis decidió (2026-12-10):
- **Sirve para cualquier venta**, no solo las del Restaurante.
- **La venta lleva la cuenta de lo devuelto** (enfoque 1, abajo).

Al terminar:
- la factura original sigue viva;
- cada devolución deja su **nota de crédito parcial**;
- la mercancía vuelve al inventario;
- el dinero vuelve al cliente;
- los reportes cuentan la venta neta.

## Objetivos

- **Devolver** desde el detalle de la venta, con un botón «Devolver artículos». Se escoge
  qué artículos y cuántos.
- **Varias devoluciones** por venta, en días distintos, hasta lo vendido de cada artículo.
- **Comprobante:**
  - E34 con «corrige montos» (`CodigoModificacion` 3) en empresas con e-CF;
  - B04 en empresas con serie B;
  - venta sin comprobante: la devolución queda registrada sin nota fiscal.
- **La nota devuelve lo proporcional** de lo devuelto: precio, ITBIS y 10 % de ley.
- **Inventario:** se repone lo devuelto en los productos que llevan existencias.
- **Dinero:** sale por donde entró, o «Sin devolución». El efectivo sale de la caja
  abierta, como en la anulación.
- **Restaurante:**
  - «Anular plato» sobre un plato ya cobrado abre esta misma devolución;
  - el plato devuelto queda como anulado, con su motivo.
- **Reportes** que cuentan ventas o artículos vendidos: cuentan lo neto (vendido − devuelto).

## No objetivos

- Ventas a crédito o financiadas: siguen solo con «Anular venta». El botón no sale en ellas.
- Cambiar un artículo por otro o dejar saldo a favor del cliente. «Sin devolución» solo
  registra que no salió dinero.
- Imprimir o mandar la nota de crédito al cliente: queda para después si lo piden.
- Deshacer una devolución. Como una anulación, no se deshace.
- Motopréstamos (vehículos) y artículos del taller: se devuelven como hoy, no por aquí.

## Anti-objetivos

- **Una venta cuyas notas suman más que la factura.** La suma de todas las notas de una
  venta nunca pasa de su total. Si se devuelve todo, las notas suman exactamente el total.
- **Devolver dos veces lo mismo.** Dos personas devolviendo a la vez no pueden pasar de lo
  vendido.
- **Anular una venta que ya tiene devoluciones** con una nota por el total. Eso acreditaría
  dos veces lo devuelto.
- **Que quien no devuelve note algún cambio:** ventas, recibos, anulaciones y reportes
  quedan iguales.
- **Que los números de lo devuelto se descuadren de sus notas.** Solo la función de
  devolver los escribe.

## Enfoques

1. **La venta lleva la cuenta de lo devuelto** (elegido por Louis).
   - Cada artículo de la venta guarda cuánto se devolvió y la venta guarda cuánto dinero
     se devolvió.
   - La nota de crédito guarda sus propias líneas para armar el comprobante.
   - Los reportes restan una columna.
   - Riesgo: que esas columnas se descuadren. Se evita con un solo escritor y la base
     bloqueando lo demás.
2. **Lista aparte de lo devuelto** (tabla de líneas devueltas).
   - No repite datos.
   - Casi todos los reportes se calculan en el navegador con la lista de ventas: cada uno
     tendría que traer y sumar esa lista. Más lento y más código tocado.
3. **Anular y volver a cobrar, automático.**
   - Los reportes no cambian.
   - Cada devolución deja dos comprobantes y una factura nueva para el cliente; uno con
     RNC tiene que reemplazarla.
   - La DGII espera una nota de crédito para esto. Descartado.

## Decisiones

### De Louis
- Cualquier venta (no solo Restaurante).
- Enfoque 1.
- Lo que acompañó la elección, mostrado y no corregido por Louis:
  - solo el administrador devuelve;
  - solo ventas de contado;
  - varias veces hasta lo vendido;
  - el dinero por donde entró o «Sin devolución»;
  - se repone el inventario;
  - la nota lleva ITBIS y 10 %;
  - E34 «corrige montos» o B04;
  - «Anular plato» en el Restaurante abre la devolución.

### Llamadas mías (corregibles)

**Quién y cuándo.**
- Solo administrador de la empresa o super admin, igual que `annul_sale`. La base lo valida.
- Solo ventas de contado: pago en efectivo, tarjeta o transferencia, sin anular y sin
  recuperar.
- Una venta del Restaurante se devuelve igual, venga de donde venga (Movimientos o el
  pedido).

**Cuánto.**
- Por artículo, hasta lo que queda (vendido − devuelto), con hasta 3 decimales (la
  escala de la cantidad en la venta): hay artículos que se venden por libra.
  - *Cambiado en la construcción (R13):* decía 2 decimales. Las líneas de la nota van a
    la DGII con cantidad 1 y precio = monto (la cantidad real va en el nombre), así que
    la DGII nunca ve la cantidad devuelta; con 2 decimales una línea por libra de 3
    decimales nunca llegaba a cero.
- **Monto de cada línea:** el precio que se cobró en esa línea (el precio puesto a mano,
  si lo hubo) × cantidad devuelta.
- **Descuento de toda la venta** (cupón): se reparte en proporción. La venta se acredita
  como se cobró, no a precio de lista.
- **ITBIS:** el de las líneas devueltas, con la misma regla de la venta (incluido o encima).
- **10 % de ley:**
  - la parte del 10 % que toca a lo devuelto, con la misma regla de la venta (encima o
    incluido en el precio);
  - redondeo: la devolución que deja la venta en cero ajusta los centavos, para que la
    suma de las notas dé exacto el total de la factura.
- **Dónde va el ajuste de centavos:** en la última línea de esa nota, como la nota de
  recuperación de Motopréstamos, que TesteCF ya aceptó con «corrige montos». Los totales
  de la nota siguen siendo la suma de sus líneas. Se prueba en TesteCF.

**Venta entera** (cambiada tras la revisión del constructor).
- **Devolver todo se puede**, de una vez o en varias. La venta queda viva, en neto cero,
  y la nota acredita todas sus líneas.
  - Hace falta para el caso que origina esto: el cliente pagó un solo plato y se acabó.
- **«Anular venta» sigue** para deshacer una venta hecha por error: es la nota que dice
  «anula».
  - El diálogo de devolver lo recuerda en una línea: «Si la venta fue un error, usa
    Anular venta».
- **Anular una venta con devoluciones** no se puede. Mensaje: «Esta venta tiene
  devoluciones. Devuelve lo que queda en vez de anularla.»

**Comprobante.**
- **Varias notas por venta:** hoy `credit_notes.sale_id` es único. Pasa a:
  - una sola nota de anulación por venta;
  - una sola de recuperación;
  - tantas de devolución como haga falta.
- **Tipo nuevo** `credit_notes.kind = 'devolucion'`, con sus líneas guardadas (`items`),
  como la de recuperación de Motopréstamos.
- **E34:** sale por el mismo camino que la de anulación:
  - secuencia y cola;
  - espera a que la DGII acepte la factura (`ecf_nota_puede_salir`);
  - Reemitir sirve igual.
  - *Cambiado en la construcción (R14):* «Anular número» no se ofrece para la nota de una
    devolución. Si la DGII rechaza la factura después de devolver, la salida es reemitir
    la factura y reintentar la nota: la venta sigue viva, y anular el número dejaría esa
    devolución sin E34 para siempre.
- **Según en qué quedó la factura**, las mismas reglas que `annul_sale`:
  - **Sin enviar** (por enviar, enviando, error de datos, sin cupo): no se devuelve.
    Mensaje como el de anular.
  - **Rechazada por la DGII:** no se devuelve. Mensaje: «La DGII rechazó la factura de esta
    venta. Reemítela antes de devolver.»
  - **Recibida o aceptada:** sale la E34.
  - Si la factura queda rechazada después, cada nota pendiente se resuelve con «Anular
    número», que ya existe.
- **Sin límite de días.** Después de 30 días la nota sale marcada así y no rebaja el
  ITBIS, como hoy.
- **Cambio en el armado:** la nota con líneas propias hoy no lleva propina; la de
  devolución lleva la suya. Hay que desplegar de nuevo `ecf-emitir` (con OK de Louis) y
  probar en TesteCF E34 de una E32 y de una E31, con y sin 10 %, y con 10 % incluido.

**Dinero.**
- Mismas opciones que la anulación de una venta de contado: efectivo, tarjeta,
  transferencia o «Sin devolución».
- Por defecto, el método de la venta. Una venta tiene un solo método de pago.
- **Lo que se devuelve es el total de la nota**, no lo que el cliente entregó
  (`amount_paid` incluye la devuelta).
- Efectivo con el módulo de Caja encendido: exige caja abierta y deja un movimiento de
  salida «Devolución · NC …», como `annul_sale`.

**Inventario.** Se repone igual que en `annul_sale` (unidad base, solo productos con
existencias). Los vehículos y las piezas del taller no se devuelven por aquí.

**Restaurante.**
- En el pedido, un plato ya cobrado enseña «Devolver» en vez de «Anular».
  - Si el plato está en una sola factura viva, abre la devolución de esa venta con el
    plato ya escogido.
  - Si está repartido en varias facturas (cuenta dividida), pide escoger la factura.
- Lo devuelto queda en la cuenta como plato anulado, con el motivo de la devolución:
  - sale en el reporte de Platos anulados;
  - deja de contar como vendido en Cocina.
- Lo pagado de cada plato (4B) pasa a ser lo cobrado menos lo devuelto.
- Devolver desde Movimientos una venta que vino de un pedido hace lo mismo en el pedido.

**Cómo se ve en la venta.**
- **Movimientos:** la venta enseña «Devuelto RD$X» junto al total.
- **Detalle de la venta:**
  - lista «Devoluciones» con fecha, artículos, monto, comprobante y su estado en la DGII
    (el mismo componente de la nota de anulación);
  - cada línea dice «1 de 3 devuelto».

**Reportes que pasan a neto.**
- Inicio (dashboard y el consolidado).
- Reportes por período.
- Resumen de ventas.
- Ventas por usuario.
- Ventas rápidas.
- Ganancias: resta el ingreso y el costo de lo devuelto. El costo es el que quedó
  guardado en la línea de la venta, no el de hoy.
- Comisiones: la del vendedor y la del camarero, sobre lo neto. Se calculan al pedir el
  reporte y no hay comisiones «liquidadas», así que no hay nada que cobrar de vuelta.
- Clientes y productos estrella.
- Reporte de Cocina (más vendidos).
- **Sin cambio:**
  - la 607 y el reporte de Impuestos: ya leen las notas de crédito. Hay que comprobar que
    no supongan una sola nota por venta ni solo los tipos anulación y recuperación; si lo
    suponen, se arreglan aquí;
  - Anulados: enseña también las devoluciones, marcadas «Devolución»;
  - Cuadre de caja: el movimiento de salida ya lo resta.

## Restricciones

- **Funciones vivas:** las de la base que se tocan (`annul_sale`, `anular_plato`,
  `vincular_venta`, `_restaurante_pagado`, el reporte de cocina, etc.) se rehacen desde su
  definición viva (`pg_get_functiondef`), con huella md5, nunca desde el repo.
- **Migraciones:** solo por `apply_migration` (MCP 732a3f20). Grants explícitos en todo lo
  nuevo y revoke a `anon`.
- **Edge Functions:** desplegar `ecf-emitir` solo con OK de Louis.
- **Pruebas:**
  - suite SQL que termina en `raise` (se revierte);
  - prueba en la demo y en TesteCF antes del PR.
- **Textos:** en lo que ve el cliente no se nombra al proveedor de firmas. Español sencillo.

## Lo que decide quien construye

- Nombres de la función de devolver, de sus parámetros y de las columnas nuevas.
- **Columnas de lo devuelto:**
  - nacen en 0, así que las ventas de antes no se tocan;
  - el navegador siempre las lee de la base;
  - si llevan trigger que las protege, o si una función `security definer` es la única con
    permiso de escribirlas, lo decide quien construye.
  - Solo se devuelven ventas que ya están en la base: una venta hecha sin conexión se
    devuelve después de sincronizarse.
- **Diálogo «Devolver artículos»:** cómo se ve, siguiendo el de anular venta.
- **Detalle de la venta:** cómo se lee ahora la nota embebida, que deja de ser una sola.
  Ojo con el embed de PostgREST: con varias notas pasa de objeto a lista.
- **Partir un plato del Restaurante:** si el plato devuelto se parte en una línea anulada
  aparte (cuando se devuelve una parte de la cantidad) o de otra forma, mientras el
  reporte de Platos anulados y lo pagado cuadren.
- **Texto de las líneas** de la nota, dentro del tope de 80 caracteres del e-CF.
