# Restaurante, entrega 4A — Reportes de cocina (diseño corto)

Fecha: 2026-12-07 · Estado: aprobado por Louis («Sí, dale»)
Diseño base: `2026-11-29-restaurante-design.md` §6 punto 4.

## Intención

Louis eligió construir toda la entrega 4 del Restaurante (dividir la cuenta y unir mesas,
recetas e ingredientes, reportes de cocina, devolver un plato cobrado) para tener el módulo
completo al enseñarlo (Baco, Rico y Sano). Son cuatro proyectos aparte, cada uno con su PR,
en este orden: **4A reportes de cocina** (este), 4B dividir y unir, 4C devolver un plato
(general en Ventas, con prueba en TesteCF), 4D recetas.

Este primero le da al dueño lo que hoy no ve: cuánto tarda su cocina, qué se vende (con
sus opciones) y cómo rinden sus mesas.

## Objetivos

- Un reporte nuevo **«Cocina»** en Reportes, visible solo con el módulo Restaurante
  encendido. Filtros: período y sucursal (como los demás reportes). Tres partes:
  - **Tiempos**: de «enviado a cocina» a «listo», promedio y el más lento, por estación y
    por hora del día; cuántos platos pasaron del umbral de «atrasado» de la sucursal.
  - **Más vendidos**: platos y opciones (cuántos «Res», cuántos «Chivo»), con cantidad y
    monto cobrado.
  - **Por mesa**: cuentas, platos, monto y tiempo promedio que estuvo ocupada.
- La tarjeta de la pantalla de Cocina deja de repetir las opciones del plato (hoy sale
  «Moro», «Res» y debajo «Moro · Res»).

## No-objetivos

- No se duplican «Camareros» (comisión por camarero) ni «Platos anulados»: ya existen.
- Sin gráficos nuevos de tiempo real; es un reporte por período.

## Anti-objetivos

- Que el reporte se corte en 1,000 filas (lección VIZZION) o cuente ventas anuladas como
  cobradas.
- Que un rol personalizado vea el reporte sin que el admin lo habilite.

## Restricciones

- Reportes nuevos nacen ocultos para roles personalizados (`reports_visible` es lista
  blanca).
- Funciones nuevas con `revoke all … from public, anon` y grants explícitos
  (`authenticated`, `service_role`).
- Migraciones por MCP (`apply_migration`), nunca `supabase db push`.

## Enfoques

- **Totales en la base (elegido, llamada mía):** una o varias RPC que devuelven los
  agregados del período. No se cortan en 1,000 filas y pesan poco en el celular.
- Traer las filas y sumar en el navegador: más simple de escribir, pero hay que paginar
  todo (`fetchAllRows`) y un restaurante con meses de datos carga miles de platos.

Hay una sola forma sensata para el arreglo de la tarjeta.

## Queda al constructor

Nombres de funciones y archivos; cómo se agrupan las horas; qué cuenta como «cobrado»
(platos enlazados a una venta no anulada); el diseño visual siguiendo los reportes
existentes.
