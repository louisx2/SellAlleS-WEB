# Comprobante de Compras (E41) — diseño

Fecha: 2026-12-29 · **Aprobado por Louis** con las dos entregas («dale con las 2 entregas»).
Lo marcado con (L) lo decidió Louis; lo demás lo propuse yo y quedó aprobado con el diseño.

## Para qué

Una empresa recibe un artículo de una persona que no es contribuyente. Esa persona no puede dar una
factura con valor fiscal, así que la DGII pide que el comprobante lo emita la empresa. Sin él, el costo
del artículo no se puede deducir.

Es una función del SaaS para cualquier negocio (L): nada fijo por empresa ni por tipo de artículo.

**Está bien hecho si:** un cajero sin conocimientos fiscales recibe el artículo, entiende por qué se le
pide la cédula y el comprobante sale solo, correcto y en el 606 sin duplicarse.

**Sería un fracaso si:** el cobro se tranca por un problema de la DGII; se emite a nombre de un
contribuyente; se le descuenta al cliente un dinero que no correspondía; o una empresa sin comprobantes
empieza a ver temas fiscales.

## Alcance

- **Entrega 1:** el artículo recibido como parte de pago, sobre una base que no depende de la venta.
- **Entrega 2:** la misma base en Cuentas por Pagar y Gastos, para compras y servicios de
  personas sin RNC. Tendrá su propio diseño corto: los servicios llevan retención de ISR.

**No incluye:** serie B (la base no la emite desde el 15-nov-2026), pago de la retención a la DGII, ni
comprobantes de gastos menores (E43).

## Enfoques considerados

1. **Documento propio que nace con la compra (elegido).** Sirve a Recibidos hoy y a Compras y Gastos
   después, sin ensuciar otros módulos.
2. **Una factura de Cuentas por Pagar.** Reusa el 606, pero obliga a crear un suplidor por cada persona
   y deja facturas «pagadas» que nadie registró. Descartado.
3. **Un botón manual en Recibidos.** Menos trabajo, pero depende de que alguien se acuerde. Descartado
   como camino principal; queda para los pendientes.

## Reglas

### Cédula (L)
- **Sin cédula no se recibe el artículo**, en ninguna empresa, emita o no comprobantes. Un pasaporte no
  sirve.
- Vale una cédula de 11 dígitos con su verificador correcto. Si quien entrega es una empresa con RNC, se
  acepta el RNC: es contribuyente y le toca dar su factura.
- Se toma de la ficha del cliente. Si falta, se escribe en el cobro y queda guardada en la ficha. Si ya es
  de otro cliente, se ofrece elegir ese.
- La base lo exige también (`trade_in_registrar`), no solo la pantalla.

### Quién lleva comprobante

| Empresa | Persona | Qué pasa |
|---|---|---|
| No formalizada | — | Solo se guarda la cédula. No se ve nada fiscal. |
| Formalizada | Registrada en la DGII, en cualquier estado | No se emite. Se explica y queda la constancia. |
| Formalizada, con e-CF activo | No registrada | Se emite el E41 al cobrar. |
| Formalizada, sin e-CF activo | No registrada | Pendiente: se emite fuera y se anota el número. |

La base decide con la última respuesta guardada en `dgii_contribuyentes`, no con lo que mande la
pantalla. Un «no registrado» vale un día y un «registrado», 30, como ya hace la consulta de RNC; pasado eso
se vuelve a preguntar.

### Si falta algo, la venta se cobra igual (L)
El comprobante queda **pendiente** con su motivo cuando la DGII no responde, no quedan números E41 o la
empresa no tiene e-CF. En Recibidos se resuelve con «Volver a consultar», «Emitir» o «Ya lo emití fuera»
(anotar el E41, único por empresa).

Se emite en el mes de la operación: hay un aviso con la cantidad de pendientes desde el día 25. Pasado el
mes se puede emitir, con la advertencia de consultarlo.

### ITBIS (L)
Ajuste por empresa, en Ajustes de la Empresa (junto a la facturación fiscal), solo para empresas
formalizadas. Ejemplo con RD$8,000 acordados:

| Opción | Base | ITBIS (retenido 100%) | Comprobante | Se le reconoce al cliente |
|---|---|---|---|---|
| **A. Lo asume la empresa** (de fábrica) | 8,000.00 | 1,440.00 | 9,440.00 | 8,000.00 |
| **B. Se descuenta del valor acordado** | 6,779.66 | 1,220.34 | 8,000.00 | 6,779.66 |
| **C. No aplicar ITBIS** | 8,000.00 | 0.00 | 8,000.00 | 8,000.00 |

- B avisa: «Díselo al cliente antes de cerrar el trato».
- C advierte que la DGII podría reclamar ese ITBIS y exige marcar «Confirmo que lo consulté con mi
  contador».
- La pantalla explica las tres con ese ejemplo y anota que en el RST probablemente ese ITBIS no se puede
  deducir.
- Solo un administrador la cambia. Queda quién y cuándo. Vale para ventas nuevas; cada comprobante
  conserva la suya.
- **Artículos exentos:** van sin ITBIS con cualquier opción. Se marca en el *tipo* de artículo («Exento de
  ITBIS»), que configura quien tiene permiso de editar; el cajero no lo decide.
- Se redondea por artículo. En B, base = acordado ÷ 1.18 e ITBIS = acordado − base, para que siempre sume.

### Con la opción B
- `trade_ins.value` sigue siendo **lo reconocido** (6,779.66): de ahí salen `trade_in_total`, lo que falta
  por cobrar, la Permuta del 607, el costo al ponerlo en venta y lo que se devuelve al anular. No cambia
  ninguna de esas cuentas. Lo acordado va en una columna nueva, `agreed_value`.
- El descuento solo se hace si se va a emitir el comprobante: nunca a un contribuyente ni en una empresa
  no formalizada.
- **Si la DGII no responde, a esa persona no se le descuenta nada** y ese comprobante sigue la opción A.
  Así nunca se le quita a alguien un dinero que después resulte que no correspondía.
- Antes de confirmar se ve lo acordado, el ITBIS y lo reconocido. También sale en el recibo.
- La base recalcula. Si la regla cambió con el cobro abierto, lo rechaza y pide abrirlo de nuevo.

### Retención de ISR
En la compra de bienes no se retiene, y el formato oficial solo la admite en servicios. No aplica en la
entrega 1.

### Al anular la venta

| Situación | Qué pasa con el comprobante |
|---|---|
| Vuelven todos los artículos | Nota de crédito electrónica (E34) por el total. |
| Vuelven algunos | E34 por los que vuelven. |
| No vuelve ninguno (vendido, o «Sin devolución») | Sigue válido: la compra ocurrió. |
| Pendiente, todavía sin número | Si vuelven todos, se cancela sin nota. Si vuelven algunos, sale por los que se quedan. |
| Rechazado por la DGII | Igual que el pendiente, y sin nota: una factura rechazada tampoco la lleva. |
| Emitido fuera | Se avisa que hay que anularlo allá y se anota el número de la nota. |

La nota espera a que el E41 esté aceptado, como hoy con las facturas. Toma su número E34 en ese momento: si
la DGII rechaza el E41, la nota se cancela y no queda un número gastado que anular. No va al 608.

### Reportes
- **606:** una fila por comprobante (tipo 09, forma de pago 05 Permuta, Tipo Id 2, bienes = base, ITBIS
  facturado y retenido, fecha de pago = la del comprobante). Un pendiente no entra.
- **Sus notas (E34) no van en el 606** (corregido el 30-dic-2026; antes llevaban su propia fila). La DGII
  responde que no se reportan y su prevalidador rechaza el archivo. Si la nota es por una parte, el E41 sale
  por lo que quedó; si es por todo, no sale ninguno de los dos; si es de un mes posterior, se avisa que hay que
  volver a enviar el 606 del mes del E41.
- **Sin duplicar:** no se crean facturas de suplidor ni gastos. Si alguien ya anotó a mano ese mismo
  número en Gastos o en Cuentas por Pagar, se avisa.
- **Impuestos:** el estimado del IT-1 hoy es «cobrado − adelantable». Este comprobante suma al adelantable,
  así que también hay que sumar el **ITBIS retenido por pagar**; si no, el estimado saldría de menos.
- Las empresas del RST no envían el 606: el reporte les sigue apareciendo, sin obligarlas a nada.

## Lo que ve el usuario

En el cobro, empresa formalizada, opción A:
```
Artículo usado                     −RD$8,000.00  [Quitar]
Cédula de quien lo entrega  [___-_______-_]
✓ No es contribuyente: el comprobante de compra lo emitimos nosotros.
¿Qué es esto?
```
Con la opción B, debajo del artículo:
```
Acordado RD$8,000.00 · ITBIS −RD$1,220.34 · Se le reconoce RD$6,779.66
```

| Momento | Texto |
|---|---|
| Falta la cédula | Sin la cédula no se puede recibir el artículo. Es la constancia de quién lo entregó. |
| Es contribuyente | Esta persona está registrada en la DGII: le toca a ella darte su factura. Pídesela. |
| La DGII no responde | La DGII no respondió. Puedes cobrar: el comprobante queda pendiente en Recibidos. |
| No quedan números | No quedan números de comprobante de compra. Puedes cobrar: queda pendiente en Recibidos. |

**Recibidos** muestra el estado del comprobante en cada artículo y un filtro «Comprobante pendiente». Su
detalle permite imprimir, bajar el PDF y enviarlo como los demás documentos de la venta.

**Guía «¿Qué es esto?»**, una ventana que se abre desde el cobro, Recibidos y el ajuste:
1. *Son dos comprobantes.* Vendes algo de RD$20,000 y recibes un usado de RD$8,000. La factura de tu venta
   sale por RD$20,000. El comprobante de compra respalda los RD$8,000 que le reconociste.
2. *Por qué pedimos la cédula.* El comprobante sale a nombre de quien entrega el artículo.
3. *Si esa persona es contribuyente,* te da su factura y aquí no se emite nada.
4. *Si quedó pendiente,* búscalo en Recibidos y resuélvelo antes de fin de mes.
5. *Si anulas la venta* y el artículo vuelve al cliente, el comprobante se anula solo.

Los textos dicen «el proveedor de firmas», nunca el nombre del proveedor.

## Cómo se construye

- **`purchase_receipts`** (una por venta con artículos y persona; varios artículos = varias líneas): empresa,
  sucursal, origen (`sale_id` ahora; gasto o factura de suplidor en la entrega 2), cédula y nombre copiados,
  regla de ITBIS usada, líneas, base, ITBIS, retenido, total, estado, motivo, número emitido fuera y, en las
  notas, el comprobante que modifican. Sin escritura desde la app: solo por funciones.
- **`purchase_tax_rules`**: una fila por cambio de regla. La última es la vigente y las demás son el
  historial.
- **Cola e-CF:** `ecf_documentos` gana un tercer origen (`purchase_receipt_id`) y el tipo 41; `ncf_sequences`
  gana el tipo «compras» (E41, vencimiento obligatorio), que se carga donde hoy se cargan las demás.
- **`armar.ts`:** tipo 41 con el cliente como comprador, sin `TipoIngresos`, con el bloque de retención por
  línea (ITBIS retenido 0 si es exenta), vencimiento de secuencia y forma de pago 6 (Permuta). El E34 debe
  poder modificar un E41.
- **Funciones existentes** (`trade_in_registrar`, `create_sale_with_items`, `annul_sale`, las `ecf_*`): se
  parte de la definición viva. Si cambia una con huella, se actualizan `hotel.sql` y `restaurante.sql`.
- **Permisos:** ver y emitir pendientes, con los de `trade-in` (`view` y `edit`); la regla, solo
  administradores. Grants explícitos y nada para `anon`.
- **Orden de salida:** migración → `ecf-emitir`, `receipt-link` y `send-sale-receipt` → web, seguidas. La exigencia de cédula empieza con la
  migración; hasta que salga la web, el mensaje pide completar la ficha del cliente.

## Pruebas

- **Cálculo:** las tres opciones, exentos, centavos y varios artículos.
- **Armado del E41** y de su E34 contra el formato oficial.
- **SQL en transacción revertida:** sin cédula, contribuyente, DGII caída, sin números, sin e-CF, empresa
  no formalizada, las cuatro formas de anular, permisos y otra empresa.
- **606, 607 e Impuestos** con A, B y C.
- **Navegador, con la empresa demo en TesteCF:** un E41 aceptado por opción y un E34 aceptado.

## En qué se apoya

- Norma 05-19, art. 7: se emite a quien no está registrado, hay que verificarlo y se retiene el 100% del
  ITBIS facturado.
- DGII, respuestas oficiales: retención del 100% del ITBIS si el bien es gravado y ninguna si no lo es
  ([1](https://ayuda.dgii.gov.do/conversations/discusiones/compra-a-persona-fisica/64bf1791d834211330f009c9));
  también la hacen las personas físicas, y en compra de bienes no aplica retención de ISR
  ([2](https://ayuda.dgii.gov.do/conversations/discusiones/retencin-a-persona-fsica-por-compra-de-bienes/64073e087517d84a3aaf2d3c)).
- Formato e-CF v1.0, columna 41.
- Preguntas frecuentes del Facturador Gratuito: emite todos los tipos, pero solo a quien no fue autorizado
  con otro sistema.

**Sin fuente que lo confirme:**
- Que un artículo usado de un particular sea gravado. Se trata así por ser lo prudente; de ahí la opción C.
- Si el ITBIS va incluido en el valor acordado o aparte (A o B).
- Que el ITBIS retenido se pueda adelantar en el régimen ordinario y no en el RST.
- Que no se emita a alguien registrado pero inactivo: es lectura estricta de la norma.
