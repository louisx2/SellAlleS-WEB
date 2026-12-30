# Comprobante de Compras en Gastos y Cuentas por Pagar (entrega 2) — diseño

Fecha: 2026-12-29 · **Aprobado por Louis** («verifica bien lo del isr para que no hagamos las cosas mal en
caso afirmativo puedes darle»). El ISR se verificó con las fuentes de la DGII: ver «ISR».
Sigue a la entrega 1: `2026-12-29-comprobante-de-compras-design.md`. Lo que aquí no se dice, es igual allá.

## Para qué

Pagarle a una persona sin RNC (el plomero, quien vende mercancía sin factura, el dueño del local) hoy se
anota como un gasto sin comprobante, que no se puede deducir. La DGII pide que el comprobante lo emita la
empresa, y que retenga el ITBIS y, según lo que se pague, el ISR.

**Está bien hecho si:** quien anota un gasto sabe en segundos cuánto le paga a la persona y cuánto a la DGII,
y el comprobante sale solo y entra una vez al 606.

**Sería un fracaso si:** el gasto se cuenta dos veces; se retiene un ISR que no toca; un gasto con comprobante
se cambia o se borra por detrás; o una empresa no formalizada empieza a ver temas fiscales.

## Alcance

Gastos y Cuentas por Pagar, solo en empresas formalizadas. **No incluye:** pagarle la retención a la DGII, el
archivo del IR-17, gastos menores (E43), ni mandar el comprobante por WhatsApp o correo (se imprime o se
descarga en PDF).

## Enfoques considerados

1. **En los dos formularios que ya existen, sobre la base de la entrega 1 (elegido).** La persona anota donde
   ya anota.
2. **Un módulo aparte de compras a personas.** Sería un tercer lugar donde anotar un gasto. Descartado.
3. **Solo en Gastos.** Deja fuera las compras a crédito y la mercancía que entra al inventario. Descartado.

## Quién da el comprobante

En el gasto y en la factura se elige una de tres:

| Opción | Qué pasa |
|---|---|
| Me dio su factura | Como hoy: NCF, RNC y tipo de gasto. |
| Es una persona sin RNC | Lo emite la empresa. |
| Sin comprobante | Como hoy: se guarda y no entra al 606. |

Con «Es una persona sin RNC» se piden: cédula, nombre, qué fue (concepto) y si está exento de ITBIS. En Cuentas
por Pagar la persona es el suplidor: la cédula sale de su ficha, y si le falta se escribe ahí y se guarda.

- **Sin cédula** no hay comprobante: se guarda «Sin comprobante» y se completa después editando el gasto.
- **Contribuyente:** no se guarda por esta vía; se le dice que le toca dar su factura.
- **La DGII no responde, no hay números o la empresa no tiene e-CF:** se guarda y queda pendiente, como en la
  entrega 1.

## ISR

| Concepto | Retención | Casilla 17 del 606 | Va en el e-CF |
|---|---|---|---|
| Mercancía u otro bien | 0 % | — | — |
| Vehículo, motor u otro bien con matrícula | 3 % | 04 | No: el formato solo lo admite en servicios |
| Trabajo técnico o manual | 3 % | 04 | Sí |
| Servicio profesional o comisión | 15 % | 02 | Sí |
| Alquiler | 15 % | 01 | Sí |

Fuentes: preguntas frecuentes de retenciones de la DGII (P5, P8, P11, P14, con la Ley 30-26 y la Norma
02-26), Ley 30-26 art. 17 y Reglamento 139-98 art. 70. En bienes la DGII responde que no se retiene; una
consulta de octubre de 2025 decía lo contrario y es anterior.

- **Quién retiene:** sociedades y negocios de único dueño; una persona física no. De fábrica, sí cuando el RNC
  de la empresa es de 9 dígitos. Un administrador lo cambia en Ajustes, con historial.
- La tasa queda guardada en cada comprobante: si cambia, los hechos no se tocan.
- Los vehículos no estaban en el diseño que vio Louis: la DGII los obliga y se le avisó.

### Vehículos recibidos como parte de pago

Lleva el mismo 3 % cuando la empresa retiene ISR y el tipo del artículo está marcado «Es vehículo». Cada
empresa decide en Ajustes, con un interruptor de sí o no, si lo retiene; con «sí», elige además de dónde sale
(pedido de Louis: «ponlo configurable para que las empresas lo pongan sí o no»). Va aparte de lo que haga con
el ITBIS:

| Vehículo acordado en 10,000, la empresa asume el ITBIS | Base | ITBIS | ISR | Se le reconoce |
|---|---|---|---|---|
| Sí: lo asume la empresa (de fábrica) | 10,309.28 | 1,855.67 | 309.28 | 10,000.00 |
| Sí: se descuenta de lo acordado | 10,000.00 | 1,800.00 | 300.00 | 9,700.00 |
| No (pide confirmar que se consultó con el contador) | 10,000.00 | 1,800.00 | 0.00 | 10,000.00 |

- Si la DGII no responde no se le descuenta: lo pone la empresa. A un contribuyente no se le retiene.
- El comprobante entero va como `matricula` si hay un vehículo entre lo recibido; el ISR es solo el suyo.
- Al ponerlo en venta, el costo es la base del comprobante: incluye el ISR, lo ponga quien lo ponga. Si
  después resulta contribuyente, el costo de lo que ya estaba en venta no se corrige solo.

## Cuentas

ITBIS: la regla A/B/C que ya eligió la empresa. El ISR sale de la base, sin ITBIS.

| Acordado 5,000, trabajo técnico | Base | ITBIS | ISR | Le pagas | A la DGII | El gasto queda en |
|---|---|---|---|---|---|---|
| A. La empresa asume el ITBIS | 5,000.00 | 900.00 | 150.00 | 4,850.00 | 1,050.00 | 5,900.00 |
| B. Se descuenta | 4,237.29 | 762.71 | 127.12 | 4,110.17 | 889.83 | 5,000.00 |
| C. Sin ITBIS | 5,000.00 | 0.00 | 150.00 | 4,850.00 | 150.00 | 5,000.00 |
| A, y ya le pagó completo | 5,154.64 | 927.84 | 154.64 | 5,000.00 | 1,082.48 | 6,082.48 |

- **«Ya le pagué completo: la retención la asumo yo»** aparece cuando a la persona se le descuenta algo. Lo
  escrito es entonces lo que recibió: base = pagado ÷ (1 − tasa). Con la regla B, la empresa también asume el
  ITBIS.
- Se redondea por línea. La pantalla muestra el cuadro antes de guardar; la base recalcula y, si no da lo
  mismo, lo rechaza y pide revisarlo.
- En una factura con productos, cada línea de productos es una línea del comprobante. Un servicio lleva una.

## Lo que se guarda

El gasto o la factura se guarda como siempre, y el comprobante es un `purchase_receipts` que apunta a él. El
monto del gasto es base + ITBIS. La factura queda con sus retenciones y su balance es lo que se le paga a la
persona. Todo ocurre junto: o se guardan los dos o ninguno.

**Con un comprobante vivo** (pendiente, emitido o anotado fuera) no se edita ni se elimina: se anula, con un
motivo. Los abonos de la factura sí siguen.

## Anular

| Situación | Qué pasa con el comprobante |
|---|---|
| Pendiente, rechazado o que no salió | Se cancela, sin nota. |
| Emitido y aceptado | Nota de crédito (E34) por el total. |
| Emitido, esperando a la DGII | La nota sale cuando lo acepte; si lo rechaza, se cancelan los dos. |
| Emitido fuera | Hay que anularlo allá y anotar el número de la nota. |

El gasto o la factura queda a la vista como «Anulado», con quién y por qué, y deja de contar en gastos,
ganancias y balances. Una factura con pagos: primero se anulan los pagos. El inventario no cambia, igual que hoy
al eliminar una factura, y se dice.

## Corregir

Si la DGII lo rechaza por el nombre o la cédula: en la factura se corrige la ficha del suplidor y se reemite; en
el gasto, que no tiene ficha, se anula y se registra de nuevo.
Si la DGII no respondió y resulta que era contribuyente: el gasto o la factura vuelve a lo acordado, sin ITBIS
ni retenciones, y se puede editar para anotar su factura.

## Permisos

Los de cada sección: `create` para registrar, `edit` para resolver un pendiente, `delete` para anular. Reintentar
y reemitir, un administrador, como en la entrega 1.

## Reportes

- **606:** los comprobantes entran siempre por su propia fila, con tipo de gasto, bienes o servicios, retención
  de ISR y forma de pago. La factura o el gasto que los originó no entra ni sale en «excluidos».
- **Lo que exige el prevalidador de la DGII** (comprobado el 30-dic-2026 con la versión 4.0.0.9):
  - La retención de renta solo se acepta sobre el monto de servicios. Un vehículo con ISR retenido va en esa
    casilla; sin retención, en bienes. La DGII no lo explica por escrito.
  - El ISR no puede pasar ni un centavo del porcentaje del monto, y en el medio centavo se reporta el de abajo.
  - La fecha de pago no puede ser anterior a la del comprobante ni de un mes posterior al del archivo.
  - Una factura pagada en otro mes se remite dos veces con todos sus montos: la primera sin fecha de pago ni
    retención, la segunda con ellas y la fecha original del comprobante.
  - Las facturas de consumo (B02 y E32) no se aceptan: salen como excluidas, con el motivo.
- **Retenciones a crédito:** van en el mes del comprobante, no en el del pago. El ITBIS se debe desde que se
  factura (P5) y el e-CF ya las declara ese mes.
- **Impuestos:** tarjeta nueva «ISR retenido por pagar (IR-17)».

## Ajustes

La tarjeta pasa a llamarse «Compras a personas sin RNC» y sale en toda empresa formalizada: la regla del ITBIS y
«Retener ISR». La opción C dice que es la que corresponde en el RST: la DGII responde que un comprador en RST no
le retiene ITBIS a un proveedor informal.

## A cargo de quien construye

El aviso de pendientes lleva a la sección de cada uno. Quien ya tiene un comprobante trae su nombre con la
cédula. La guía «¿Qué es esto?» explica las retenciones con el mismo ejemplo de arriba.
