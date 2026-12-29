// Catálogo de módulos del SaaS.
// La tabla company_modules guarda SOLO las excepciones: si no hay fila para
// (empresa, módulo), aplica defaultEnabled. Así, agregar un módulo nuevo al
// catálogo no requiere backfill de todas las empresas.

export type ModuleKey =
  | 'pos'
  | 'sales'
  | 'quotes'
  | 'credit'
  | 'financing'
  | 'suppliers'
  | 'expenses'
  | 'payables'
  | 'purchases'
  | 'reports'
  | 'lavanderia'
  | 'services'
  | 'prestamos'
  | 'loyalty'
  | 'customer-portal'
  | 'caja'
  | 'quick-sales'
  | 'ecf'
  | 'commissions'
  | 'motoprestamos'
  | 'restaurant'
  | 'hotel'
  | 'trade-in';

export interface AppModule {
  key: ModuleKey;
  label: string;
  description: string;
  defaultEnabled: boolean;
  /** Aún sin páginas: se muestra en el panel pero no aparece en el menú. */
  comingSoon?: boolean;
}

export const APP_MODULES: AppModule[] = [
  { key: 'pos',        label: 'Punto de Venta',     description: 'Carritos, cobro y recibos.',                          defaultEnabled: true },
  { key: 'sales',      label: 'Movimientos',        description: 'Listado y detalle de las ventas, incluidas las anuladas, a crédito y financiadas.', defaultEnabled: true },
  { key: 'quotes',     label: 'Cotizaciones',       description: 'Crear cotizaciones y convertirlas en ventas.',        defaultEnabled: true },
  { key: 'credit',     label: 'Cuentas por Cobrar', description: 'Ventas a crédito y abonos de clientes.',              defaultEnabled: true },
  { key: 'financing',  label: 'Financiamiento',     description: 'Planes de cuotas con interés y mora.',                defaultEnabled: true },
  { key: 'suppliers',  label: 'Proveedores',        description: 'Directorio de suplidores.',                           defaultEnabled: true },
  { key: 'expenses',   label: 'Gastos',             description: 'Registro de gastos del negocio.',                     defaultEnabled: true },
  { key: 'payables',   label: 'Cuentas por Pagar',  description: 'Facturas de suplidores, abonos y antigüedad de saldos. Con datos fiscales DGII (Formato 606) para empresas formalizadas.', defaultEnabled: false },
  { key: 'purchases',  label: 'Compras a Inventario', description: 'Las facturas de suplidores pueden llevar líneas de productos que suman al stock. Requiere Cuentas por Pagar.', defaultEnabled: false },
  { key: 'reports',    label: 'Reportes',           description: 'Resúmenes de ventas, productos e impuestos.',         defaultEnabled: true },
  { key: 'services',   label: 'Servicios', description: 'Órdenes de servicio para cualquier negocio: personal, fichas de lo que se atiende, chequeos, materiales del inventario y cobro por el POS.', defaultEnabled: false },
  { key: 'lavanderia', label: 'Lavandería',         description: 'Órdenes de servicio de lavandería.',                  defaultEnabled: false, comingSoon: true },
  { key: 'prestamos',  label: 'Préstamos',          description: 'Préstamos de dinero a clientes, con cuotas e interés, independientes de las ventas.', defaultEnabled: false },
  { key: 'loyalty',    label: 'Programa de Fidelidad', description: 'Cupones automáticos al alcanzar cierta cantidad de compras/servicios.', defaultEnabled: false },
  { key: 'customer-portal', label: 'Portal de Clientes ("Mi Estado de Cuenta")', description: 'Permite a los clientes de esta empresa consultar sus préstamos y compras a crédito en /mi-prestamo con cédula y PIN.', defaultEnabled: false },
  { key: 'caja',       label: 'Caja',               description: 'Control de efectivo por sucursal: apertura, cierre y movimientos. Al activarlo, no se puede cobrar en efectivo sin una caja abierta.', defaultEnabled: false },
  { key: 'quick-sales', label: 'Ventas Rápidas',    description: 'Vender en el POS artículos que no están en el inventario, con descripción o como monto libre.', defaultEnabled: true },
  { key: 'ecf',        label: 'Facturación Electrónica (e-CF)', description: 'Comprobantes fiscales electrónicos ante la DGII. Solo para empresas formalizadas; SellAlleS hace el alta.', defaultEnabled: false },
  { key: 'motoprestamos', label: 'Motopréstamos', description: 'Motos con chasis, venta a cuotas y préstamos con la moto en garantía, matrículas en custodia y cobranza en la calle. Necesita Préstamos.', defaultEnabled: false },
  { key: 'restaurant', label: 'Restaurante', description: 'Pedidos con mesas opcionales, pantalla de cocina en vivo, plato armado y comisión del camarero. El cobro pasa por el POS.', defaultEnabled: false },
  { key: 'hotel', label: 'Hotel', description: 'Habitaciones por noche o por horas, mapa en vivo, cuenta del huésped y limpieza. El cobro pasa por el POS.', defaultEnabled: false },
  { key: 'trade-in', label: 'Artículo como parte de pago', description: 'Recibir artículos usados de los clientes como parte del pago, con lista de Recibidos para revisarlos antes de venderlos.', defaultEnabled: false },
  { key: 'commissions', label: 'Comisiones por Vendedor', description: 'Cada usuario tiene un % de comisión sobre lo que vende (sin ITBIS). En el cobro se elige el vendedor y hay un reporte de comisiones por período.', defaultEnabled: false },
];

/** Ruta → módulo que la gobierna. Las rutas que no aparecen aquí son núcleo
 *  (dashboard, productos, clientes, perfil, usuarios...) y no se apagan. */
const ROUTE_MODULE: Array<{ prefix: string; module: ModuleKey }> = [
  { prefix: '/pos',       module: 'pos' },
  { prefix: '/quotes',    module: 'quotes' },
  { prefix: '/sales',     module: 'sales' },
  { prefix: '/credit',    module: 'credit' },
  { prefix: '/financing', module: 'financing' },
  { prefix: '/suppliers', module: 'suppliers' },
  { prefix: '/expenses',  module: 'expenses' },
  { prefix: '/payables',  module: 'payables' },
  // Antes que '/reports': gana la primera que coincide.
  { prefix: '/reports/camareros', module: 'restaurant' },
  { prefix: '/reports/cocina', module: 'restaurant' },
  { prefix: '/reports/ingredientes', module: 'restaurant' },
  { prefix: '/reports/platos-anulados', module: 'restaurant' },
  { prefix: '/reports/propina-legal', module: 'restaurant' },
  { prefix: '/reports/hotel-anulaciones', module: 'hotel' },
  { prefix: '/reports/hotel-huespedes', module: 'hotel' },
  { prefix: '/reports/hotel-ocupacion', module: 'hotel' },
  { prefix: '/reports/comisiones', module: 'commissions' },
  { prefix: '/reports/servicios', module: 'services' },
  { prefix: '/reports/taller', module: 'services' },
  { prefix: '/reports/vehiculos', module: 'motoprestamos' },
  { prefix: '/reports',   module: 'reports' },
  { prefix: '/services',  module: 'services' },
  { prefix: '/service-types', module: 'services' },
  { prefix: '/prestamos', module: 'prestamos' },
  { prefix: '/caja',      module: 'caja' },
  { prefix: '/motos',     module: 'motoprestamos' },
  { prefix: '/restaurante', module: 'restaurant' },
  { prefix: '/hotel',     module: 'hotel' },
  { prefix: '/recibidos', module: 'trade-in' },
];

export function moduleForRoute(pathname: string): ModuleKey | null {
  const hit = ROUTE_MODULE.find((r) => pathname === r.prefix || pathname.startsWith(r.prefix + '/'));
  return hit?.module ?? null;
}

/** Combina las filas de company_modules con los defaults del catálogo. */
export function resolveEnabledModules(rows: Array<{ module_key: string; enabled: boolean }>): Set<ModuleKey> {
  const overrides = new Map(rows.map((r) => [r.module_key, r.enabled]));
  const enabled = new Set<ModuleKey>();
  for (const mod of APP_MODULES) {
    if (overrides.get(mod.key) ?? mod.defaultEnabled) enabled.add(mod.key);
  }
  return enabled;
}
