# Módulo Restaurante — diseño

Fecha: 2026-11-29 · Estado: borrador para revisión de Louis

## 1. Intención

Tener listo en SellAlleS un módulo **Restaurante** genérico, que se encienda por empresa
y se adapte a distintas formas de trabajar sin tocar código. No hay cliente firmado: hay
dos candidatos y Louis quiere poder decir «sí, ya lo tenemos» y ajustarlo con el que firme.

- **Restaurante Baco** trabaja «a la vieja escuela»: el cliente pide en el mostrador, la
  orden se le pasa de palabra al chef o parrillero. Vende **plato del día armado** («quiero
  esto y esto otro»; vale tanto, y si lleva tal cosa vale otro precio). Louis quiere que
  quede mejor organizado.
- **Rico y Sano (Ocoa)**: no se sabe bien; probablemente piden desde la mesa y se lo llevan.

Después de este módulo viene **Hotel**: lo que se construya aquí debe dejarle el camino
(cargar consumos a la habitación).

**Éxito:** en la demo se enseña con dos pantallas (mostrador y cocina) funcionando en vivo;
el día que un restaurante firma, se enciende y se configura su forma de trabajar en minutos.

## 2. Objetivos, no-objetivos y anti-objetivos

**Objetivos**
- Pedidos que viven en la base y se ven en vivo desde varios aparatos (mostrador, celular
  del camarero, pantalla de cocina, más adelante el QR del cliente).
- **Pantalla de cocina** («doble pantalla»): alguien entra con su usuario y ve la lista de
  pedidos de su estación, en vivo.
- **Mesas opcionales.**
- **Dos formas de cobro:** cobrar al pedir (mostrador) o cuenta abierta (mesas).
- **Plato armado:** productos con grupos de opciones que cambian el precio, y un «menú de
  hoy» para marcar qué hay cada día.
- **% para el camarero, las dos variantes, cada una con su interruptor** (decisión de Louis):
  - **10 % de ley** cobrado al cliente en la factura (luego se reparte al personal).
  - **Comisión del camarero** que paga el dueño; el cliente no la ve.
- **QR por mesa** para que el cliente vea el menú y pida.

**No-objetivos (por ahora)**
- Reservas, integración con apps de delivery, modo sin internet, impresora de comanda
  (queda anotada para más adelante), recetas que descuentan ingredientes (ya pendiente
  aparte, ver §8).

**Anti-objetivos (sería un fracaso aunque funcione)**
- **Cobrar un pedido sin crear la venta normal.** Todo cobro pasa por
  `create_sale_with_items`: comprobante/e-CF, ITBIS, caja, comisiones y reportes salen de
  ahí. (Lección del Taller, cuyo cobro solo marcaba «pagado».) Tampoco se construye ninguna
  forma de ocultar ventas.
- **Que un plato ya enviado a cocina se pueda borrar sin rastro.** Quitarlo exige permiso
  y motivo, y queda en un reporte de anulaciones. Es el robo clásico: se sirve, se cobra en
  efectivo y se borra.
- Que encender el módulo cambie algo en las empresas que no lo usan (ventas, POS, 607, e-CF
  quedan idénticos con el módulo apagado).

## 3. Restricciones del proyecto

- App: Next con export estático (sin rutas de servidor) en Cloudflare; datos en Supabase
  con RLS por empresa/sucursal. Lo público (QR) solo puede ir por RPC `anon`/Edge Function,
  como `taller_seguimiento_publico` y la función `c` de enlaces `sellalles.com/<empresa>/…`.
- Los carritos del POS viven en el navegador (`cart-provider`, zustand persistido), no en la
  base. Por eso el pedido necesita tablas propias.
- Tiempo real: existe `useRealtimeReload(tabla, reload)` (recarga entera con espera de
  800 ms y resincroniza al volver de segundo plano). Las tablas nuevas hay que añadirlas a la
  publicación `supabase_realtime` (hoy: products, sales, services, subscription_payments…).
- Módulos: catálogo en `src/lib/modules.ts`, `company_modules` guarda solo excepciones.
  Permisos en `src/lib/permissions.ts` (recursos por sección; roles personalizados con
  `reports_visible` como lista blanca: un reporte nuevo nace oculto para ellos).
- Base de datos (memorias del proyecto): no recrear `create_sale_with_items` desde el repo,
  partir de la definición viva (`pg_get_functiondef`, huella md5); casts `::text` con enums;
  tablas nuevas con `revoke all … from anon`; no agregar una segunda FK de una tabla hacia
  la misma tabla destino (embeds ambiguos → 300); listados que pasan de 1000 filas con
  `fetchAllRows`; migraciones aplicadas por MCP, nunca `supabase db push`.
- `sale_items` ya tiene enlaces de origen (`service_item_id`, `vehicle_id`,
  `presentation_id/presentation_name/units_per`). Las ventas no tienen propina legal: el 607
  manda la columna 16 en `0.00` fija y `ecf-emitir` no la envía (CxP/606 sí la maneja).

## 4. Enfoques considerados

| | Enfoque | A favor | En contra |
|---|---|---|---|
| **A (elegido)** | **Pedidos propios** en la base, con su cuenta, platos, estados, lugar y camarero; al cobrar se convierten en venta normal. La forma de trabajar es configuración por sucursal. | Sirve a mostrador, mesa y QR; varios aparatos a la vez; deja el «lugar» listo para habitaciones de hotel. | Más trabajo inicial. |
| B | Montarlo sobre el módulo Servicios (órdenes, estados, personal, cobro por POS). | Arranque rápido. | Una orden de servicio no es una comanda; plato armado, estaciones y mesas quedarían forzados; cambios en uno rompen el otro. Descartado. |
| C | Solo mandar a cocina: se cobra en el POS como hoy y al cobrar sale la comanda en la pantalla de cocina. | Lo más rápido; le basta a Baco hoy. | Sin mesas, cuenta abierta ni QR; habría que rehacerlo para Rico y Sano. |

Louis pidió «uno genérico que se adapte luego a diferentes modos de trabajo» → **A**, con el
flujo de C como uno de sus modos («cobrar al pedir»).

## 5. Diseño

### 5.1 Formas de trabajo (configuración por sucursal)

El módulo se enciende por empresa; la configuración es **por sucursal** (una empresa puede
tener un local de comida y una tienda). Interruptores:

| Ajuste | Valores | Baco hoy | Rico y Sano (supuesto) |
|---|---|---|---|
| Dónde se pide | Mostrador · Camarero en mesa · QR del cliente (combinables) | Mostrador | Camarero/QR |
| Cuándo se cobra | Al pedir · Al final (cuenta abierta) | Al pedir | Al final |
| Mesas | Sí/No, con zonas (Salón, Terraza…) | No | Sí |
| Cómo se entrega | En la mesa · Se llama por nombre/número · Para llevar · Delivery | Por nombre | En la mesa |
| Estaciones de cocina | Lista (Cocina, Parrilla, Bar…) y qué categoría va a cuál | Parrilla, Cocina | Cocina, Bar |
| 10 % de ley | Apagado · Encendido (en qué tipos de pedido: mesa, mostrador, llevar) | — | — |
| Comisión del camarero | Apagado · Encendido (% por camarero en su ficha) | — | — |

Con «Cuándo se cobra = Al pedir», el pedido se cobra en el POS y en el mismo acto va a
cocina. Con «Al final», se envía a cocina sin cobrar y la cuenta queda abierta.

### 5.2 El pedido (cuenta)

- **Pedido** = una cuenta abierta en una sucursal. Tiene: número corto del día, **lugar**
  opcional, nombre/teléfono del cliente opcional (para llamarlo o delivery), tipo (mesa,
  mostrador, llevar, delivery), camarero, estado (abierto → cobrado / anulado), quién lo
  abrió, y la venta que lo cerró.
- **Lugar** (genérico): mesa hoy; habitación cuando llegue Hotel. Tiene nombre, zona,
  sucursal, activo. Una cuenta abierta por lugar a la vez (se puede mover a otro lugar).
- **Platos del pedido**: producto, cantidad, precio, opciones elegidas (copia congelada de
  nombre y precio), nota libre («sin cebolla»), estación, **tiempo** opcional
  (entrada/fuerte: «enviar después»), y estado propio: *por enviar → en cocina → listo →
  entregado*, o *anulado* (con quién, cuándo y motivo).
- Un pedido se puede ir ampliando: cada «Enviar a cocina» manda solo lo nuevo, como una
  ronda.
- **Cobrar**: carga el pedido en un carrito del POS (con el camarero como vendedor) y sigue
  el flujo normal de cobro. Al crearse la venta, el pedido queda cobrado y enlazado a ella
  (patrón del enlace `service_item_id`). Si la venta se anula, el pedido vuelve a mostrarse
  como no cobrado en el reporte, sin reabrirse solo.

### 5.3 Pantallas

1. **Pedidos** (mostrador y camareros; sirve en el celular): lista de cuentas abiertas,
   «Nuevo pedido» (con lugar o con nombre), agregar platos con buscador y categorías,
   enviar a cocina, ver el estado de cada plato, cobrar. Con mesas encendidas, arriba va el
   **mapa de mesas** por zona con colores (libre, ocupada, con platos listos, pidió la
   cuenta) y el tiempo que lleva ocupada.
2. **Pantalla de cocina** (la «doble pantalla»): el usuario entra y elige su estación (o
   ve todas). Tarjetas por pedido con número, lugar o nombre, hora, platos con opciones y
   notas en grande. El tiempo cambia de color al atrasarse (umbrales configurables). Tocar un
   plato o la tarjeta = listo. Sonido al llegar un pedido. Columna de «listos recientes»
   para deshacer un toque por error. Pensada para tablet o TV, en vivo por tiempo real.
3. **Menú de hoy**: una pantalla rápida para marcar qué platos y qué opciones hay hoy (lo
   que no hay no se ofrece en Pedidos ni en el QR). Plato agotado con un toque.
4. **Configuración** (admin): formas de trabajo, zonas y mesas, estaciones y qué categoría
   va a cuál, umbrales de tiempo, 10 % de ley, impresión de QR por mesa.
5. **Pantalla de turnos** (opcional, entrega 3): TV para el cliente con «Preparando» /
   «Listo para recoger» por número o nombre.

Permisos nuevos (recursos): Pedidos (ver/crear/editar), Anular plato enviado, Pantalla de
cocina, Configuración del restaurante. Rol de sistema sugerido «Cocina» que solo ve la
pantalla de cocina, y «Camarero» con Pedidos sin cobrar (para el camarero que sí tiene
usuario). Los camareros sin usuario se gestionan en Configuración → Personal.

### 5.4 Plato armado (opciones del producto)

Va en el producto, no solo en el restaurante, para que sirva luego a combos y extras de
cualquier negocio (aunque se muestre solo con el módulo encendido al principio).

- Un producto puede tener **grupos de opciones**: nombre, mínimo y máximo a elegir
  (Arroz: elige 1; Extras: 0 a 3), orden.
- Cada **opción**: nombre, **suma al precio** (puede ser 0), disponible hoy sí/no.
- Precio del plato = precio base del producto + suma de las opciones elegidas.
  «Si lleva tal cosa vale otro precio» se expresa con base baja y la carne con su suma.

```
Plato del día                        desde RD$250
  Arroz (1):         Blanco · Moro
  Acompañante (1):   Habichuela · Ensalada · Tostones
  Carne (1):         Pollo +0 · Res +50 · Chivo +100
  Moro + Habichuela + Chivo  →  RD$350
```

- En la venta, la línea guarda una copia de las opciones elegidas; el recibo y la
  descripción del e-CF dicen «Plato del día (Moro, Habichuela, Chivo)».
- Las opciones no descuentan inventario en esta etapa (eso llega con recetas).

### 5.5 Los dos % del camarero

**Comisión del camarero (paga el dueño).** Interruptor propio del restaurante. El camarero
es personal sin usuario (ver §7), así que su % sale de su ficha y queda congelado en el
pedido al cobrar. Base: lo vendido sin ITBIS y **sin el 10 % de ley**. Reporte de
comisiones por camarero y período, en la misma línea que el reporte del módulo Comisiones.

**10 % de ley (lo paga el cliente).**
- Se calcula sobre el subtotal sin ITBIS; no lleva ITBIS. Total = subtotal + ITBIS + 10 %.
- La venta guarda el monto aparte (columna nueva), visible en recibo, factura y detalle.
- Se puede quitar en un pedido concreto solo con permiso (queda registrado).
- **607**: la columna 16 (propina legal) sale con el monto real en lugar de `0.00`.
- **e-CF**: hay que mandarlo como corresponda (se cree que la DGII lo trata como impuesto
  adicional «Propina legal»); **confirmar con MSeller y probar en TesteCF antes de
  encenderlo en una empresa con e-CF.**
- Anular la venta o hacer nota de crédito devuelve también el 10 %.
- No es ingreso del negocio: los reportes de ingresos/ganancia lo muestran aparte, y hay un
  **reporte de reparto** por período (cuánto se cobró de 10 %, por camarero y total).
  Cómo se reparte entre el personal lo decide cada dueño fuera del sistema.
- Con el módulo/ajuste apagado, la venta queda idéntica a hoy.

### 5.6 QR por mesa

- Cada mesa tiene un QR impreso con un enlace `sellalles.com/<empresa>/m/<código>` que la
  función `c` redirige a una página pública de la app (como el seguimiento del Taller).
- El cliente ve el **menú de hoy** con fotos, precios y opciones, arma su pedido y lo envía.
  También: **llamar al camarero** y **pedir la cuenta**.
- Lo que manda el QR entra **«por confirmar»**: el camarero o el mostrador lo acepta (y
  pasa a cocina) o lo rechaza. Evita pedidos de broma. Configurable más adelante para
  aceptar solo.
- El cliente ve el estado de su pedido en la misma página (en cocina, listo).
- Pago en línea: no.
- Seguridad: lectura y envío solo por RPC públicas acotadas (menú de esa sucursal; crear
  pedido por confirmar en esa mesa), con límite de envíos por mesa y por minuto. El código
  del QR se puede regenerar si alguien lo copia.

### 5.7 Preparado para Hotel

- **Lugar** es genérico (tipo mesa hoy; habitación después).
- El pedido podrá, más adelante, **cerrarse cargándolo a la cuenta de una habitación** en
  vez de cobrarse en el POS. En este módulo no se construye; solo se evita cerrar ese camino
  (el estado y el enlace de cierre no asumen que siempre es una venta inmediata).

## 6. Entregas

1. **Base**: módulo y permisos, configuración por sucursal, lugares/zonas, estaciones,
   pedidos con cobrar al pedir y cuenta abierta, pantalla de cocina en vivo, menú de hoy,
   plato armado (opciones), cobro por el POS → venta normal, personal (camareros sin
   usuario) con su comisión y reporte, anulación de platos con motivo, mover pedido de mesa. Preset de rubro
   «Restaurante / Comida» en `business-types.ts`.
2. **10 % de ley** de punta a punta: venta, POS, recibo, 607, e-CF (tras confirmar con
   MSeller y TesteCF), anulación y nota de crédito, reporte de reparto.
3. **Cliente**: QR por mesa (menú, pedido por confirmar, llamar camarero, pedir cuenta,
   estado), pantalla de turnos.
4. **Más adelante, según lo pidan**: dividir la cuenta (iguales, por plato, por persona),
   unir mesas, recetas que descuentan ingredientes y agotado automático, impresora de
   comanda, reportes de cocina (tiempos, más vendidos, por mesa/camarero, anulaciones).

Cada entrega se prueba en la demo con dos pantallas antes de fusionar.

## 7. Decisiones de Louis

- Construirlo genérico, configurable, sin esperar a un cliente (2026-11-29).
- Los dos % del camarero, cada uno con su interruptor (2026-11-29).
- Enfoque A (pedidos propios), por pedir «uno genérico que se adapte» (2026-11-29).
- **Personal mixto para no gastar cupo** (2026-11-30):
  - **Camareros = personal sin usuario** (lista por sucursal, como `service_staff` en
    Servicios). Se eligen en el pedido y no cuentan para `max_users`. Cada uno tiene su %
    de comisión propio, y de esa lista salen la comisión y el reparto del 10 %.
  - **Quien toma pedidos desde su propio celular** sí necesita usuario. Ese usuario puede
    enlazarse a su ficha de personal para que sus pedidos salgan a su nombre.
  - **La cocina** usa un usuario por pantalla, o la sesión del mostrador si es un segundo
    monitor.
  - Por eso **la comisión del camarero no sale del perfil**, como en el módulo Comisiones:
    el pedido guarda el camarero (personal) y su % congelado. Si la venta tiene además un
    vendedor (`seller_id`), el reporte del restaurante usa el camarero del pedido. El
    constructor debe evitar que se pague dos veces la misma venta (camarero y vendedor)
    cuando los dos módulos estén encendidos.

## 8. Llamadas mías (corregibles) y lo que queda al constructor

**Llamadas mías:** configuración por sucursal; plato armado en el producto; QR con
confirmación del camarero; 10 % sobre subtotal sin ITBIS y quitable con permiso; comisión
sin el 10 %; anulación de platos enviados con motivo; orden de las entregas; roles
sugeridos Cocina y Camarero.

**Llamadas mías tras la revisión del constructor (2026-11-29):**
- **Plato anulado después de cobrado** («se acabó el chivo» en cobrar al pedir): en la
  entrega 1 se anula la venta entera con `annul_sale` y se vuelve a cobrar lo que sí sale.
  La devolución o nota de crédito parcial por plato queda para la entrega 4. En §5.5,
  «nota de crédito» significa los flujos que ya existen, no una parcial nueva.
- **Plato armado repartido entre estaciones**: cada opción puede llevar su propia estación;
  sin ella, usa la del producto. El plato sale en cada estación que le toca, cada una con
  sus partes y la referencia al plato completo (el parrillero ve «Chivo — Plato del día #12»).
- **10 % con precios que ya lo incluyen**: ajuste por sucursal «10 % incluido en el precio:
  sí/no», junto a `itbis_included`. Si está incluido, la base sale del precio dividiendo y
  el total no cambia. Si no, se suma encima. Va en la entrega 2.
- **La «doble pantalla» puede ser las dos cosas**: otro aparato con su usuario (tablet o TV
  con mini-PC), o una segunda ventana en un segundo monitor de la misma computadora (misma
  sesión del cajero, que necesita el permiso de Pantalla de cocina). La pantalla sirve con
  toque, ratón o teclado (flechas y Enter para marcar listo), no solo táctil.
- **Menú de hoy**: queda como se dejó, no se apaga solo. Lo único que se reinicia cada día
  es «agotado» (dura hasta el cierre del día), para que nunca amanezca vacío.

**Queda al constructor:** nombres de tablas, columnas y rutas; cómo se enlaza la venta con
el pedido (por plato o por pedido); el diseño visual de las pantallas siguiendo los
componentes existentes; cómo se calcula el número corto del día; límites exactos del QR.

Relacionado: recetas pendientes (`products.tracks_stock`, fase 2), módulo Comisiones,
módulo Servicios (patrón de enlace público y de cobro por POS).
