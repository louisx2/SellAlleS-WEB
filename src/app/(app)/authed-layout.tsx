'use client';

import React, { useEffect, useState, useRef } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import { Sidebar, SidebarTrigger, SidebarContent, SidebarMenu, SidebarMenuItem, SidebarMenuButton, SidebarHeader, useSidebar, SidebarFooter, SidebarSeparator } from '@/components/ui/sidebar';
import { ArrowRightLeft, BadgeDollarSign, Building, Building2, ChevronDown, CircleUserRound, CreditCard, History, Landmark, LayoutGrid, LineChart, LogOut, Package, PanelLeft, Settings, Shield, ShoppingCart, Store, Truck, Users, UsersRound, UserCog, Wallet, FileText, FolderOpen, MapPin, ConciergeBell, PenTool, Briefcase, Sun, Moon, HandCoins, Coins, Receipt, ReceiptText, LifeBuoy, Mail, RefreshCw, FileCheck, Lock, Bike, Settings2, Route, ListChecks, Calculator, MessageCircle, UtensilsCrossed, ChefHat, MonitorPlay, BookOpen, BedDouble, CalendarDays, PackageOpen } from 'lucide-react';
import { cn } from '@/lib/utils';
import { Separator } from '@/components/ui/separator';
import { Avatar, AvatarFallback } from '@/components/ui/avatar';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import Link from 'next/link';
import { Button } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger, DropdownMenuSub, DropdownMenuSubTrigger, DropdownMenuSubContent } from '@/components/ui/dropdown-menu';
import { useAuth } from '@/context/auth-provider';
import { useTheme } from 'next-themes';
import { useIsMobile } from '@/hooks/use-mobile';
import { useModules } from '@/context/modules-provider';
import { useCaja } from '@/context/caja-provider';
import { moduleForRoute, type ModuleKey } from '@/lib/modules';
import { itemDeRuta } from '@/lib/rutas';
import { hasPermission, isReportVisible, reportSlugForRoute, unionPermissions } from '@/lib/permissions';
import type { PermissionResource } from '@/lib/types';
import { useCompanyProfile } from '@/context/company-profile-provider';
import { usePlatformSettings } from '@/context/platform-settings-provider';
import { waLink, supportMailto } from '@/lib/support-contact';
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { supabase } from '@/lib/supabase/client';
import { ProfileModal } from '@/components/profile/profile-modal';
import { SupportDialog } from '@/components/support/support-dialog';
import { useActualizacionDisponible, aplicarActualizacion, VERSION } from '@/lib/pwa-update';
import { AvisoDeCuota, avisoDeCuota, type Tono } from '@/components/subscription/aviso-de-cuota';
import { EcfProblemasBanner } from '@/components/ecf/ecf-problemas-banner';
import { ComprasBanner } from '@/components/compras/compras-banner';
import { SECCION_DE_COMPRA, type OrigenCompra } from '@/lib/comprobante-compra';
import { EcfCupoBanner } from '@/components/ecf/ecf-cupo-banner';
import { useMiCuenta } from '@/hooks/use-mi-cuenta';
import { useComprobantesPendientes } from '@/hooks/use-comprobantes-pendientes';
import { AVISO_BLOQUEO, MENSAJE_BLOQUEO, TITULO_BLOQUEO, rutaPermitidaEnBloqueo } from '@/lib/bloqueo';
import type { User } from '@/lib/types';

interface NavItem {
  href: string;
  icon?: React.ComponentType;
  label: string;
  module?: ModuleKey; // si falta, el item es núcleo y siempre se muestra
  // visibilidad real: rol base (Administrador/Cajero) + roles personalizados adicionales.
  // Con varios, basta con tener uno.
  permission: PermissionResource | PermissionResource[];
}

const dashboardNavItem: NavItem = { href: '/dashboard', icon: LayoutGrid, label: 'Dashboard', permission: 'dashboard' };

const coreNavItems: NavItem[] = [
  { href: '/sales', icon: History, label: 'Movimientos', module: 'sales', permission: 'sales' },
];

const featuresNavItems: NavItem[] = [
  { href: '/pos', icon: ShoppingCart, label: 'Carrito', module: 'pos', permission: 'pos' },
  { href: '/recibidos', icon: PackageOpen, label: 'Recibidos', module: 'trade-in', permission: 'trade-in' },
  { href: '/quotes', icon: FileText, label: 'Cotizaciones', module: 'quotes', permission: 'quotes' },
  { href: '/services', icon: ConciergeBell, label: 'Servicios', module: 'services', permission: 'services' },
  { href: '/credit', icon: CreditCard, label: 'Cuentas por Cobrar', module: 'credit', permission: 'credit' },
  { href: '/payables', icon: ReceiptText, label: 'Cuentas por Pagar', module: 'payables', permission: 'payables' },
  { href: '/financing', icon: Landmark, label: 'Financiamientos', module: 'financing', permission: 'financing' },
  { href: '/prestamos', icon: HandCoins, label: 'Préstamos', module: 'prestamos', permission: 'prestamos' },
  { href: '/motos', icon: Bike, label: 'Vehículos', module: 'motoprestamos', permission: 'motos' },
  { href: '/motos/matriculas', icon: FileCheck, label: 'Matrículas', module: 'motoprestamos', permission: 'motos' },
  { href: '/motos/cobranza', icon: Route, label: 'Cobranza', module: 'motoprestamos', permission: 'cobranza' },
  { href: '/motos/cobranza/avisos', icon: MessageCircle, label: 'Avisos de cobro', module: 'motoprestamos', permission: 'cobranza' },
  { href: '/motos/cobranza/asignar', icon: ListChecks, label: 'Asignar cartera', module: 'motoprestamos', permission: 'cobranza-all' },
  { href: '/motos/cobranza/cuadre', icon: Calculator, label: 'Cuadre de cobradores', module: 'motoprestamos', permission: 'cobranza-cuadre' },
  { href: '/restaurante', icon: UtensilsCrossed, label: 'Pedidos', module: 'restaurant', permission: 'restaurant' },
  { href: '/restaurante/cocina', icon: ChefHat, label: 'Cocina', module: 'restaurant', permission: 'restaurant-kitchen' },
  { href: '/restaurante/turnos', icon: MonitorPlay, label: 'Pantalla de turnos', module: 'restaurant', permission: 'restaurant-kitchen' },
  { href: '/restaurante/menu', icon: BookOpen, label: 'Menú de hoy', module: 'restaurant', permission: 'restaurant' },
  { href: '/hotel', icon: BedDouble, label: 'Habitaciones', module: 'hotel', permission: ['hotel', 'hotel-housekeeping'] },
  { href: '/hotel/calendario', icon: CalendarDays, label: 'Reservas', module: 'hotel', permission: 'hotel' },
  { href: '/caja', icon: Coins, label: 'Caja', module: 'caja', permission: 'caja' },
  { href: '/expenses', icon: Wallet, label: 'Gastos', module: 'expenses', permission: 'expenses' },
];

const reportsNavItems = [
    { href: '/reports/sales-summary', label: 'Resumen de Ventas' },
    { href: '/reports/user-sales', label: 'Ventas por Usuario' },
    { href: '/reports/top-products', label: 'Productos Estrella' },
    { href: '/reports/top-customers', label: 'Clientes Estrella' },
    { href: '/reports/comisiones', label: 'Comisiones por Vendedor' },
    { href: '/reports/servicios', label: 'Servicios' },
    { href: '/reports/vehiculos', label: 'Vehículos' },
    { href: '/reports/date-range', label: 'Ingresos por Fechas' },
    { href: '/reports/receivables', label: 'Cuentas por Cobrar' },
    { href: '/reports/cobros', label: 'Cobros Recibidos' },
    { href: '/reports/antiguedad', label: 'Antigüedad de Cartera' },
    { href: '/reports/cobranza', label: 'Cobranza por Cobrador' },
    { href: '/reports/cuadres', label: 'Cuadres de Cobradores' },
    { href: '/reports/recuperaciones', label: 'Recuperaciones de Motos' },
    { href: '/reports/inventory', label: 'Valorización de Inventario' },
    { href: '/reports/taxes', label: 'Impuestos' },
    { href: '/reports/ganancias', label: 'Reporte de Ganancias' },
    { href: '/reports/compras-606', label: 'Compras (Formato 606)' },
    { href: '/reports/ventas-607', label: 'Ventas (Formato 607)' },
    { href: '/reports/anulados-608', label: 'NCF Anulados (Formato 608)' },
    { href: '/reports/camareros', label: 'Camareros' },
    { href: '/reports/cocina', label: 'Cocina' },
    { href: '/reports/ingredientes', label: 'Consumo de ingredientes' },
    { href: '/reports/platos-anulados', label: 'Platos anulados' },
    { href: '/reports/propina-legal', label: 'Propina legal (10 %)' },
    { href: '/reports/hotel-anulaciones', label: 'Anulaciones de Hotel' },
    { href: '/reports/hotel-huespedes', label: 'Registro de huéspedes' },
    { href: '/reports/hotel-ocupacion', label: 'Ocupación del hotel' },
];

const adminNavItems: NavItem[] = [
    { href: '/inventory', icon: Package, label: 'Inventario', permission: 'products' },
    { href: '/categories', icon: FolderOpen, label: 'Categorías', permission: 'products' },
    { href: '/locations', icon: MapPin, label: 'Ubicaciones', permission: 'products' },
    { href: '/transferencias', icon: ArrowRightLeft, label: 'Transferencias', permission: 'products' },
    { href: '/customers', icon: UsersRound, label: 'Clientes', permission: 'customers' },
    { href: '/suppliers', icon: Truck, label: 'Proveedores', module: 'suppliers', permission: 'suppliers' },
    { href: '/company-profile', icon: Building, label: 'Perfil de Sucursal', permission: 'company-profile' },
    { href: '/users', icon: Users, label: 'Usuarios', permission: 'users' },
    { href: '/branches', icon: Store, label: 'Sucursales', permission: 'branches' },
    { href: '/roles', icon: Shield, label: 'Roles', permission: 'roles' },
    { href: '/service-types', icon: PenTool, label: 'Configuración de Servicios', module: 'services', permission: 'service-types' },
    { href: '/restaurante/config', icon: UtensilsCrossed, label: 'Configuración del restaurante', module: 'restaurant', permission: 'restaurant-config' },
    { href: '/hotel/config', icon: BedDouble, label: 'Configuración de Hotel', module: 'hotel', permission: 'hotel-config' },
    { href: '/motos/config', icon: Settings2, label: 'Configuración de Motopréstamos', module: 'motoprestamos', permission: 'motos-config' },
    { href: '/settings', icon: Settings, label: 'Ajustes', permission: 'company-profile' },
];

// Fuera de Administrar, a la vista: es donde se paga, y lleva un punto en el
// ícono cuando la cuenta tiene algo pendiente (ver puntoSuscripcion).
const suscripcionNavItem: NavItem = { href: '/suscripcion', icon: Receipt, label: 'Mi Suscripción', permission: 'suscripcion' };

/** Color del punto de Mi Suscripción: el mismo tono del aviso de cuota. */
const PUNTO_SUSCRIPCION: Record<Tono, string> = {
  rojo: 'bg-red-500',
  ambar: 'bg-amber-500',
  azul: 'bg-sky-500',
};

// Modo solo facturación (lib/bloqueo.ts). Solo pesa dentro de una empresa: el
// lobby de Mis Empresas y la plataforma del super admin siguen igual.
function enModoBloqueo(u: User | null | undefined): boolean {
  if (!u?.bloqueo) return false;
  const variasEmpresas = (u.companies?.length ?? 0) > 1;
  return (!u.isSuperAdmin && !variasEmpresas) || !!u.impersonatedCompanyId;
}

/** Orden del menú en bloqueo: Carrito, Movimientos, Habitaciones (en un hotel), Caja, Mi Suscripción. */
const ORDEN_EN_BLOQUEO = ['/pos', '/sales', '/hotel', '/caja', '/suscripcion'];
const ordenEnBloqueo = (href: string) =>
  ORDEN_EN_BLOQUEO.findIndex((r) => href === r || href.startsWith(`${r}/`));

export default function AppLayoutContent({ children }: { children: React.ReactNode }) {
  const router = useRouter();
  const pathname = usePathname();
  const { appUser, signOut, setImpersonatedCompany, setActiveBranch } = useAuth();
  const hayActualizacion = useActualizacionDisponible();
  // Entre el clic y la recarga pasan hasta 3 s. Sin esto el botón se ve muerto
  // y el cajero vuelve a pulsarlo, que es de donde salió el reporte.
  const [actualizando, setActualizando] = useState(false);
  const { isModuleEnabled, loading: modulesLoading } = useModules();
  // Caja se decide en dos niveles: el módulo dice si la empresa la ve, y
  // branchUsesCaja si la sucursal activa la usa (null = todavía cargando).
  const { branchUsesCaja } = useCaja();
  const { profile } = useCompanyProfile();
  // Canales de contacto configurables desde Configuración de la Plataforma.
  const { support } = usePlatformSettings();
  const activationWaLink = waLink(support, 'Hola, quiero activar mi cuenta de SellAlleS');
  const supportMailLink = supportMailto(support);
  const isMobile = useIsMobile();
  const [openCollapsible, setOpenCollapsible] = useState<string | null>(null);
  const [showLogoutConfirm, setShowLogoutConfirm] = useState(false);
  const [showProfileModal, setShowProfileModal] = useState(false);
  const [showSupportDialog, setShowSupportDialog] = useState(false);

  // Aviso de cuotas: solo para el dueño del negocio en la empresa en la que
  // opera (no para los demás admins, ni en el lobby de Mis Empresas, ni en las
  // empresas demo). El super admin lo ve dentro de una empresa, para saber lo
  // que ve el dueño; fuera de ellas ve cuántos comprobantes esperan revisión.
  const multiEmpresaEnLobby = !!(appUser && !appUser.isSuperAdmin && (appUser.companies?.length ?? 0) > 1 && !appUser.impersonatedCompanyId);
  const verAvisoDeCuota = !!(appUser?.isCompanyOwner || (appUser?.isSuperAdmin && appUser.impersonatedCompanyId))
    && !appUser?.companyDemoExpiresAt && !multiEmpresaEnLobby;
  // El punto de Mi Suscripción en el menú es más discreto que el aviso: lo ve
  // cualquier administrador de la empresa (la base solo le da la cuenta a
  // ellos), no solo el dueño.
  const verPuntoSuscripcion = !!appUser?.isCompanyAdmin && !appUser.companyDemoExpiresAt
    && (!appUser.isSuperAdmin || !!appUser.impersonatedCompanyId) && !multiEmpresaEnLobby;
  const { cuenta: miCuenta } = useMiCuenta(verAvisoDeCuota || verPuntoSuscripcion, appUser?.impersonatedCompanyId || appUser?.companyId);
  const avisoSuscripcion = verPuntoSuscripcion ? avisoDeCuota(miCuenta) : null;
  const comprobantesPendientes = useComprobantesPendientes(!!appUser?.isSuperAdmin && !appUser.impersonatedCompanyId);
  
  const { theme, setTheme } = useTheme();
  
  const handleThemeChange = (newTheme: string) => {
    if (!document.startViewTransition) {
      setTheme(newTheme);
      return;
    }
    document.startViewTransition(() => {
      setTheme(newTheme);
    });
  };

  const [mounted, setMounted] = useState(false);
  const [branchLogo, setBranchLogo] = useState<string | null>(null);

  useEffect(() => {
    if (!appUser?.activeBranchId) {
      setBranchLogo(null);
      return;
    }
    (async () => {
      try {
        const { data } = await supabase
          .from('branches')
          .select('logo_url')
          .eq('id', appUser.activeBranchId)
          .limit(1)
          .maybeSingle();
        setBranchLogo(data?.logo_url ?? null);
      } catch (err) {
        console.warn("Error loading branch logo in layout:", err);
        setBranchLogo(null);
      }
    })();
  }, [appUser?.activeBranchId]);

  useEffect(() => {
    setMounted(true);
  }, []);
  
  const { state, setOpen, isMobile: sidebarIsMobile, setOpenMobile } = useSidebar();
  const collapseTimer = useRef<NodeJS.Timeout | null>(null);

  // En móvil el sidebar es un Sheet que tapa la pantalla: al navegar a otra
  // ruta se cierra solo (cubre links y router.push por igual).
  useEffect(() => {
    if (sidebarIsMobile) setOpenMobile(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pathname]);

  const handleCollapsibleToggle = (name: string) => {
    setOpenCollapsible(prev => (prev === name ? null : name));
    if (state === 'collapsed') {
      setOpen(true);
    }
  };
  
  useEffect(() => {
    if (pathname.startsWith('/reports')) {
      setOpenCollapsible('reports');
    } else if (featuresNavItems.some(item => pathname.startsWith(item.href))) {
      setOpenCollapsible('features');
    } else if (adminNavItems.some(item => pathname.startsWith(item.href))) {
        setOpenCollapsible('admin');
    } else {
      setOpenCollapsible(null);
    }
  }, [pathname]);


  // En bloqueo no hay Dashboard: al entrar (el login aterriza en /dashboard)
  // se va directo a facturar.
  const bloqueoActivo = enModoBloqueo(appUser);
  useEffect(() => {
    if (bloqueoActivo && pathname === '/dashboard') router.replace('/pos');
  }, [bloqueoActivo, pathname, router]);

  const handleLogout = async () => {
    await signOut();
    router.push('/login');
  };

  const handleMouseEnter = () => {
    if (collapseTimer.current) {
      clearTimeout(collapseTimer.current);
      collapseTimer.current = null;
    }
    if (state === 'collapsed' && !isMobile) {
      setOpen(true);
    }
  };

  const handleMouseLeave = () => {
    if (state === 'expanded' && !isMobile) {
      collapseTimer.current = setTimeout(() => {
        setOpen(false);
        setOpenCollapsible(null);
      }, 500);
    }
  };

  const getGreeting = () => {
    const hour = new Date().getHours();
    if (hour < 12) return 'Buenos días';
    if (hour < 18) return 'Buenas tardes';
    return 'Buenas noches';
  };
  
  if (!appUser) {
    return null;
  }
  const { role: userRole, name: userName, branch: userBranch } = appUser;
  const isSuperAdmin = appUser.isSuperAdmin;
  const hasMultipleCompanies = !!(appUser.companies && appUser.companies.length > 1);
  const isImpersonating = !!appUser.impersonatedCompanyId;
  const isDemoCompany = !!appUser.companyDemoExpiresAt;
  const bloqueo = bloqueoActivo ? appUser.bloqueo ?? null : null;
  const verAvisoBloqueo = !!bloqueo && !isDemoCompany;
  // El banner de "operando en otra empresa" solo se muestra a super admin.
  const hasTopBanner = (isImpersonating && isSuperAdmin) || isDemoCompany || verAvisoBloqueo;
  const showOperationalMenus = (!isSuperAdmin && !hasMultipleCompanies) || isImpersonating;
  // Aviso de comprobantes electrónicos con problemas: solo para quien puede
  // resolverlos (administrador de la empresa en la que opera) y si emite e-CF.
  const verAvisoEcf = showOperationalMenus && !!appUser.isCompanyAdmin && profile.ecfActiva;
  const isManager = appUser?.customRoles?.some(r => r.name.toLowerCase().includes('gerente'));
  const isAdminOrManager = !isSuperAdmin && (userRole === 'admin' || isManager);

  // Permisos reales: el rol base de sistema (Administrador/Cajero) da la
  // visibilidad de partida, y los roles personalizados adicionales (ej.
  // "Gerente") solo SUMAN sobre eso, nunca restan.
  const effectivePermissions = unionPermissions([
    { permissions: appUser.baseRolePermissions },
    ...(appUser.customRoles ?? []),
  ]);
  // El super admin ve todo (impersonando o no) — antes lo cubría el atajo
  // userRole === 'admin' (su role siempre se fuerza a 'admin'), que se quitó
  // al pasar a permisos reales; sin este bypass se quedaba sin nav alguno.
  const hasExtra = (resource?: PermissionResource | PermissionResource[]) =>
    !!resource && (isSuperAdmin || [resource].flat().some((r) => hasPermission(effectivePermissions, r, 'view')));

  // Comprobantes de compra por resolver: los de las secciones donde puede resolverlos (bloqueada, no abren).
  const seccionesDeCompra = !showOperationalMenus || bloqueo || !profile.isFormalized ? []
    : (Object.keys(SECCION_DE_COMPRA) as OrigenCompra[]).filter((o) => {
      const { permiso } = SECCION_DE_COMPRA[o];
      return isModuleEnabled(permiso) && (isSuperAdmin || hasPermission(effectivePermissions, permiso, 'edit'));
    });

  // 'caja' es el único módulo que además se decide por sucursal: la empresa lo
  // enciende y cada sucursal dice si lo usa. El resto se resuelve solo con el
  // módulo de empresa. El enlace sale cuando ya consta que la sucursal la usa.
  const moduleActive = (m: ModuleKey) => isModuleEnabled(m) && (m !== 'caja' || branchUsesCaja === true);
  const moduleOk = (item: NavItem) => !item.module || moduleActive(item.module);
  // En bloqueo el menú normal desaparece y queda una lista corta y plana con
  // lo que se puede usar (navEnBloqueo), con los mismos módulos y permisos.
  const menuNormal = showOperationalMenus && !bloqueo;
  const visibleDashboard = menuNormal && userRole && hasExtra(dashboardNavItem.permission);
  const visibleCoreNavItems = coreNavItems.filter(item => menuNormal && userRole && moduleOk(item) && hasExtra(item.permission));
  const visibleFeaturesNavItems = featuresNavItems.filter(item => menuNormal && userRole && moduleOk(item) && hasExtra(item.permission));
  const visibleAdminNavItems = adminNavItems.filter(item => menuNormal && moduleOk(item) && hasExtra(item.permission));
  const canViewAdmin = menuNormal && visibleAdminNavItems.length > 0;
  const visibleSuscripcion = menuNormal && moduleOk(suscripcionNavItem) && hasExtra(suscripcionNavItem.permission);
  // Punto sobre el ícono (se ve con el menú abierto y colapsado), con el tono
  // del aviso de cuota: rojo si debe o está en solo facturación, ámbar si la
  // próxima cuota vence pronto, azul si hay un comprobante en revisión.
  // Son <div> y no <span> porque SidebarMenuButton esconde todo <span> hijo
  // cuando el menú está colapsado.
  const puntoSuscripcion = avisoSuscripcion && (
    <>
      <div
        aria-hidden
        className={cn(
          'pointer-events-none absolute left-6 top-1 h-2.5 w-2.5 rounded-full ring-2 ring-card',
          PUNTO_SUSCRIPCION[avisoSuscripcion.tono],
        )}
      />
      <div className="sr-only">{avisoSuscripcion.titulo}</div>
    </>
  );
  const tooltipSuscripcion = avisoSuscripcion
    ? `${suscripcionNavItem.label}: ${avisoSuscripcion.titulo}`
    : suscripcionNavItem.label;
  const canViewReports = menuNormal && isModuleEnabled('reports') && hasExtra('reports');
  // Dentro de una empresa la base trata al super admin como uno más
  // (is_super_admin() da falso), así que las pantallas de plataforma no le
  // sirven: se ocultan, y se vuelve con "Volver a Plataforma" del banner.
  const verMenuPlataforma = isSuperAdmin && !isImpersonating;
  const verMenuMultiEmpresa = !isSuperAdmin && hasMultipleCompanies;
  const navEnBloqueo = bloqueo
    ? [...coreNavItems, ...featuresNavItems, ...adminNavItems, suscripcionNavItem]
        .filter(item => rutaPermitidaEnBloqueo(item.href) && moduleOk(item) && hasExtra(item.permission)
          && (!!userRole || item.href === '/suscripcion'))
        .sort((a, b) => ordenEnBloqueo(a.href) - ordenEnBloqueo(b.href))
    : [];
  const visibleReportsNavItems = reportsNavItems.filter((item) => {
    const slug = reportSlugForRoute(item.href);
    // El 606 es un reporte fiscal DGII: aplica solo a empresas formalizadas, y sale de Cuentas
    // por Pagar, de los gastos y de los comprobantes de compra que emite la empresa.
    if (slug === 'compras-606' && (!profile.isFormalized || !(['payables', 'expenses', 'trade-in'] as const).some((m) => isModuleEnabled(m)))) return false;
    // El 607 remite las ventas con NCF: solo aplica a empresas formalizadas.
    if (slug === 'ventas-607' && !profile.isFormalized) return false;
    // El 608 registra NCF anulados: solo aplica a empresas formalizadas.
    if (slug === 'anulados-608' && !profile.isFormalized) return false;
    // Comisiones existe solo con el módulo encendido (Plataforma → Módulos).
    if (slug === 'comisiones' && !isModuleEnabled('commissions')) return false;
    // El de servicios, solo con el módulo encendido.
    if (slug === 'taller' && !isModuleEnabled('services')) return false;
    if ((slug === 'camareros' || slug === 'cocina' || slug === 'ingredientes' || slug === 'platos-anulados' || slug === 'propina-legal') && !isModuleEnabled('restaurant')) return false;
    // La base le deja leer la bitácora a quien ve Hotel y al administrador de la empresa; el menú y la página piden el permiso de ver Hotel.
    // El registro de huéspedes, igual: son datos de quien se quedó. Y la ocupación, que además trae el ingreso.
    if (['hotel-anulaciones', 'hotel-huespedes', 'hotel-ocupacion'].includes(slug) && (!isModuleEnabled('hotel') || !hasExtra('hotel'))) return false;
    if ((slug === 'vehiculos' || slug === 'cobranza' || slug === 'cuadres' || slug === 'recuperaciones') && !isModuleEnabled('motoprestamos')) return false;
    return isReportVisible(effectivePermissions, slug);
  });

  // Guard de rutas: si la URL pertenece a un módulo apagado para esta
  // empresa, no se renderiza el contenido (aunque escriban la URL a mano).
  // Con /caja se espera a saber si la sucursal la usa: se tumba solo cuando
  // consta que NO, para no parpadear un "módulo no disponible" en las que sí.
  const routeModule = moduleForRoute(pathname);
  const routeBlocked = routeModule !== null && !modulesLoading
    && (!isModuleEnabled(routeModule) || (routeModule === 'caja' && branchUsesCaja === false));

  // Guard de permisos: mismo criterio que gatea el ítem en el menú, aplicado
  // también al contenido de la página (si alguien escribe la URL a mano sin
  // tener el permiso, no ve el contenido igual que no ve el enlace).
  const allNavItems = [...coreNavItems, ...featuresNavItems, ...adminNavItems, suscripcionNavItem];
  const matchedNavItem = itemDeRuta(allNavItems, pathname);
  const permissionBlocked = !isSuperAdmin && !!matchedNavItem && !!userRole && !hasExtra(matchedNavItem.permission);

  // Guard de bloqueo: fuera del Carrito, Movimientos, la Caja, Mi Suscripción
  // y el mapa y la estadía del Hotel (sin su configuración) no se muestra la
  // pantalla, aunque escriban la URL a mano. /admin queda
  // fuera: ahí solo llegan el lobby de Mis Empresas y el Panel Consolidado.
  const bloqueoBlocked = !!bloqueo && !pathname.startsWith('/admin') && !rutaPermitidaEnBloqueo(pathname);

  const formatRole = (role: string | null) => {
    if (role === 'admin') return 'Administrador';
    if (role === 'cashier') return 'Cajero';
    return '';
  };
  
  const isPosPage = pathname === '/pos';
  // La pantalla de cocina (tablet/TV) va a pantalla completa, sin menú lateral.
  const sinMenuLateral = pathname.startsWith('/restaurante/cocina');

  const logoLink = isSuperAdmin && !isImpersonating 
    ? '/admin/companies' 
    : (hasMultipleCompanies && !isImpersonating ? '/admin/empresas' : bloqueo ? '/pos' : '/dashboard');
  let defaultLogoName = profile?.name || 'SellAlleS';
  if (profile?.headerNameDisplay === 'branch' && userBranch) {
    defaultLogoName = userBranch;
  } else if (profile?.headerNameDisplay === 'both' && userBranch) {
    defaultLogoName = `${profile?.name || 'SellAlleS'} : ${userBranch}`;
  }

  const logoName = isSuperAdmin && !isImpersonating 
    ? 'Plataforma SellAlleS' 
    : (hasMultipleCompanies && !isImpersonating ? 'Mis Empresas' : defaultLogoName);
  const logoImgUrl = (isSuperAdmin && !isImpersonating) || (hasMultipleCompanies && !isImpersonating) 
    ? null 
    : (branchLogo || profile?.logoUrl);

  return (
    <div className="min-h-screen bg-background flex flex-col">
      {/* Solo super admin: aviso de seguridad de que está operando como otra
          empresa. Para usuarios normales multi-empresa no se muestra —
          "Cambiar Empresa" sigue disponible en el menú de usuario. */}
      {isImpersonating && isSuperAdmin && (
        <div className="fixed top-0 z-50 w-full bg-indigo-600 text-white px-4 py-1.5 text-xs flex items-center justify-center gap-4 font-medium shadow-md">
          <span>
            ⚠️ Modo Soporte: Estás operando como Super Administrador en <strong>{appUser.impersonatedCompanyName}</strong>
          </span>
          <button
            onClick={() => setImpersonatedCompany(null, null)}
            className="bg-white text-indigo-600 px-3 py-0.5 rounded-full hover:bg-indigo-50 transition-colors font-bold"
          >
            Volver a Plataforma
          </button>
        </div>
      )}
      {!isImpersonating && isDemoCompany && (
        <div className="fixed top-0 z-50 w-full bg-amber-500 text-amber-950 px-4 py-1.5 text-xs flex items-center justify-center gap-2 font-medium shadow-md">
          <span>
            🧪 Modo Demostración: esta empresa de prueba se borra automáticamente a las{' '}
            <strong>{new Date(appUser.companyDemoExpiresAt!).toLocaleTimeString('es-DO', { hour: '2-digit', minute: '2-digit' })}</strong>
          </span>
        </div>
      )}
      {verAvisoBloqueo && bloqueo && (
        <div
          role="alert"
          className="fixed top-0 z-50 w-full bg-red-700 text-white px-4 py-1.5 text-xs flex items-center justify-center gap-3 font-medium shadow-md"
        >
          <Lock className="h-3.5 w-3.5 shrink-0" />
          <span className="min-w-0 truncate" title={MENSAJE_BLOQUEO[bloqueo]}>
            <strong>{TITULO_BLOQUEO[bloqueo]}.</strong>
            <span className="hidden md:inline"> {AVISO_BLOQUEO[bloqueo]}</span>
          </span>
          {appUser.isCompanyAdmin ? (
            <>
              {pathname !== '/suscripcion' && (
                <Link
                  href="/suscripcion"
                  className="bg-white text-red-700 px-3 py-0.5 rounded-full hover:bg-red-50 transition-colors whitespace-nowrap"
                >
                  Realizar pago
                </Link>
              )}
              {activationWaLink && (
                <a
                  href={activationWaLink}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="hidden sm:inline bg-white text-red-700 px-3 py-0.5 rounded-full hover:bg-red-50 transition-colors whitespace-nowrap"
                >
                  Contactar por WhatsApp
                </a>
              )}
            </>
          ) : (
            <span className="hidden lg:inline whitespace-nowrap opacity-90">Contacte al administrador de su empresa.</span>
          )}
        </div>
      )}
      <header className={cn(
        "fixed z-40 flex items-center justify-between h-14 md:h-16 w-full px-4 border-b bg-card transition-all",
        hasTopBanner ? "top-7" : "top-0"
      )}>
        <div className="flex items-center gap-4">
          {!sinMenuLateral && <SidebarTrigger className="md:hidden" />}
          <Link href={logoLink} className="flex items-center gap-2">
            {logoImgUrl ? (
              <img src={logoImgUrl} alt="Logo" className="h-8 w-auto object-contain max-w-[140px]" />
            ) : (
              <Store className="h-6 w-6 text-primary" />
            )}
            <span className="font-bold text-lg hidden sm:inline-block truncate max-w-[200px]">
              {logoName}
            </span>
          </Link>
        </div>
        
        {userName && (
          <div className="flex items-center gap-3">
             <div className="text-right hidden sm:block">
              {pathname === '/dashboard' ? (
                <p className="text-lg font-semibold text-gray-800">{getGreeting()}, {userName}</p>
              ) : (
                <p className="text-sm font-semibold leading-none">{userName}</p>
              )}
               <p className="text-sm text-muted-foreground capitalize">
                 {isSuperAdmin ? 'Super Administrador' : `${formatRole(userRole)} en ${userBranch}`}
               </p>
             </div>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="ghost" size="icon" className="rounded-full">
                    <Avatar className="h-9 w-9">
                        <AvatarFallback>{userName.charAt(0).toUpperCase()}</AvatarFallback>
                    </Avatar>
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent className="w-56" align="end">
                <DropdownMenuLabel className="font-normal">
                  <div className="flex items-center gap-2">
                     <CircleUserRound className="h-5 w-5 text-muted-foreground"/>
                     <p className="text-sm font-medium leading-none">{userName}</p>
                  </div>
                </DropdownMenuLabel>
                <DropdownMenuSeparator />
                <DropdownMenuGroup>
                  <DropdownMenuItem onSelect={() => setShowProfileModal(true)} className="cursor-pointer">
                    <CircleUserRound className="mr-2 h-4 w-4" />
                    <span>Mi Perfil</span>
                  </DropdownMenuItem>
                  {mounted && (
                    <DropdownMenuSub>
                      <DropdownMenuSubTrigger className="cursor-pointer">
                        {theme === 'light' ? (
                          <Sun className="mr-2 h-4 w-4 text-orange-500" />
                        ) : theme === 'dark' ? (
                          <Moon className="mr-2 h-4 w-4 text-yellow-300" />
                        ) : (
                          <Settings className="mr-2 h-4 w-4" />
                        )}
                        <span>Tema: {theme === 'light' ? 'Claro' : theme === 'dark' ? 'Oscuro' : 'Sistema'}</span>
                      </DropdownMenuSubTrigger>
                      <DropdownMenuSubContent>
                        <DropdownMenuItem onSelect={() => handleThemeChange('light')}>
                          <Sun className="mr-2 h-4 w-4 text-orange-500" />
                          <span>Claro</span>
                        </DropdownMenuItem>
                        <DropdownMenuItem onSelect={() => handleThemeChange('dark')}>
                          <Moon className="mr-2 h-4 w-4 text-yellow-300" />
                          <span>Oscuro</span>
                        </DropdownMenuItem>
                        <DropdownMenuItem onSelect={() => handleThemeChange('system')}>
                          <Settings className="mr-2 h-4 w-4" />
                          <span>Sistema</span>
                        </DropdownMenuItem>
                      </DropdownMenuSubContent>
                    </DropdownMenuSub>
                  )}
                </DropdownMenuGroup>
                <DropdownMenuSeparator />
                <DropdownMenuGroup>
                  <DropdownMenuItem disabled>
                    <span>{isSuperAdmin ? 'Super Administrador' : formatRole(userRole)}</span>
                  </DropdownMenuItem>
                  {/* El super admin impersonando también necesita el selector: la
                      pantalla de elección de sucursal solo aparece una vez por
                      sesión del navegador (`branchSelectedThisSession`), así que
                      sin esto quedaba clavado en la sucursal que eligió la primera
                      vez — y una sucursal creada después ni siquiera podía llegar a
                      elegirla. `setActiveBranch` ya contempla al super admin: le
                      respeta los permisos base en vez de recalcularlos. */}
                  {(isAdminOrManager || (isSuperAdmin && isImpersonating)) && appUser.branches && appUser.branches.length > 1 ? (
                    <DropdownMenuSub>
                      <DropdownMenuSubTrigger className="cursor-pointer">
                        <Store className="mr-2 h-4 w-4 text-muted-foreground" />
                        <span>Sucursal: {userBranch}</span>
                      </DropdownMenuSubTrigger>
                      <DropdownMenuSubContent className="w-48">
                        {appUser.branches.map((b) => (
                          <DropdownMenuItem
                            key={b.id}
                            className={cn(
                              "cursor-pointer flex items-center justify-between",
                              b.id === appUser.activeBranchId && "bg-accent font-medium"
                            )}
                            onSelect={() => {
                              if (b.id !== appUser.activeBranchId) {
                                setActiveBranch(b.id, b.name);
                                setTimeout(() => window.location.reload(), 100);
                              }
                            }}
                          >
                            <span className="truncate">{b.name}</span>
                            {b.id === appUser.activeBranchId && (
                              <span className="text-[10px] bg-primary text-primary-foreground px-1.5 py-0.5 rounded">
                                Activa
                              </span>
                            )}
                          </DropdownMenuItem>
                        ))}
                      </DropdownMenuSubContent>
                    </DropdownMenuSub>
                  ) : (
                    !isSuperAdmin && (
                      <DropdownMenuItem disabled>
                        <span>Sucursal {userBranch}</span>
                      </DropdownMenuItem>
                    )
                  )}
                </DropdownMenuGroup>
                {((isSuperAdmin && isImpersonating) || (!isSuperAdmin && hasMultipleCompanies && isImpersonating)) && (
                  <DropdownMenuItem onSelect={() => setImpersonatedCompany(null, null)} className="cursor-pointer">
                    <Building2 className="mr-2 h-4 w-4 text-indigo-500" />
                    <span>Cambiar Empresa</span>
                  </DropdownMenuItem>
                )}
                <DropdownMenuSeparator />
                <DropdownMenuItem onSelect={() => setTimeout(() => setShowLogoutConfirm(true), 55)} className="cursor-pointer">
                    <LogOut className="mr-2 h-4 w-4" />
                    <span>Cerrar Sesión</span>
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        )}
      </header>

      {!sinMenuLateral && (
      <Sidebar
        collapsible="icon"
        className={cn(
          "transition-all h-[calc(100vh-3.5rem)] md:h-[calc(100vh-4rem)]",
          hasTopBanner ? "top-[4.25rem] md:top-[4.75rem]" : "top-14 md:top-16"
        )}
        onMouseEnter={handleMouseEnter}
        onMouseLeave={handleMouseLeave}
      >
        <SidebarContent>
          <SidebarMenu>
            {verMenuPlataforma && (
              <SidebarMenuItem>
                <Link href="/admin/companies" passHref>
                  <SidebarMenuButton isActive={pathname === '/admin/companies'} tooltip="Plataforma">
                    <Building />
                    <span className="group-data-[collapsible=icon]:hidden">Plataforma</span>
                  </SidebarMenuButton>
                </Link>
              </SidebarMenuItem>
            )}
            {(verMenuPlataforma || verMenuMultiEmpresa) && (
              <SidebarMenuItem>
                <Link href="/admin/empresas" passHref>
                  <SidebarMenuButton isActive={pathname.startsWith('/admin/empresas')} tooltip={isSuperAdmin ? "Empresas" : "Mis Empresas"}>
                    <Building2 />
                    <span className="group-data-[collapsible=icon]:hidden">
                      {isSuperAdmin ? "Empresas" : "Mis Empresas"}
                    </span>
                  </SidebarMenuButton>
                </Link>
              </SidebarMenuItem>
            )}
            {verMenuPlataforma && (
              <SidebarMenuItem>
                <Link href="/admin/cobros" passHref>
                  <SidebarMenuButton
                    isActive={pathname.startsWith('/admin/cobros')}
                    tooltip={comprobantesPendientes > 0 ? `Cobros: ${comprobantesPendientes} por confirmar` : 'Cobros de suscripción'}
                    className="relative"
                  >
                    {/* Con el menú colapsado se oculta todo lo que va después
                        del ícono: ahí el aviso es un punto encima del ícono. */}
                    {comprobantesPendientes > 0 && (
                      <div className="pointer-events-none absolute left-6 top-1 hidden h-2.5 w-2.5 rounded-full bg-amber-500 ring-2 ring-card group-data-[collapsible=icon]:block" />
                    )}
                    <BadgeDollarSign />
                    <span className="group-data-[collapsible=icon]:hidden">Cobros</span>
                    {comprobantesPendientes > 0 && (
                      <span
                        className="ml-auto flex h-5 min-w-5 items-center justify-center rounded-full bg-amber-500 px-1.5 text-[11px] font-bold text-white"
                        aria-label={`${comprobantesPendientes} comprobantes por confirmar`}
                      >
                        {comprobantesPendientes}
                      </span>
                    )}
                  </SidebarMenuButton>
                </Link>
              </SidebarMenuItem>
            )}
            {verMenuMultiEmpresa && (
              <SidebarMenuItem>
                <Link href="/admin/consolidado" passHref>
                  <SidebarMenuButton isActive={pathname.startsWith('/admin/consolidado')} tooltip="Panel Consolidado">
                    <LineChart />
                    <span className="group-data-[collapsible=icon]:hidden">Panel Consolidado</span>
                  </SidebarMenuButton>
                </Link>
              </SidebarMenuItem>
            )}
            {(verMenuPlataforma || verMenuMultiEmpresa) && <SidebarSeparator />}
            {verMenuPlataforma && (
              <SidebarMenuItem>
                <Link href="/admin/users" passHref>
                  <SidebarMenuButton isActive={pathname.startsWith('/admin/users')} tooltip="Usuarios de la Plataforma">
                    <UserCog />
                    <span className="group-data-[collapsible=icon]:hidden">Usuarios (Plataforma)</span>
                  </SidebarMenuButton>
                </Link>
              </SidebarMenuItem>
            )}
            {verMenuPlataforma && (
              <SidebarMenuItem>
                <Link href="/admin/soporte" passHref>
                  <SidebarMenuButton isActive={pathname.startsWith('/admin/soporte')} tooltip="Bandeja de Soporte">
                    <LifeBuoy />
                    <span className="group-data-[collapsible=icon]:hidden">Soporte</span>
                  </SidebarMenuButton>
                </Link>
              </SidebarMenuItem>
            )}
            {verMenuPlataforma && (
              <SidebarMenuItem>
                <Link href="/admin/correos" passHref>
                  <SidebarMenuButton isActive={pathname.startsWith('/admin/correos')} tooltip="Correos enviados por la plataforma">
                    <Mail />
                    <span className="group-data-[collapsible=icon]:hidden">Correos</span>
                  </SidebarMenuButton>
                </Link>
              </SidebarMenuItem>
            )}
            {verMenuPlataforma && (
              <SidebarMenuItem>
                <Link href="/admin/facturacion-electronica" passHref>
                  <SidebarMenuButton isActive={pathname.startsWith('/admin/facturacion-electronica')} tooltip="Facturación electrónica de las empresas">
                    <FileCheck />
                    <span className="group-data-[collapsible=icon]:hidden">Facturación electrónica</span>
                  </SidebarMenuButton>
                </Link>
              </SidebarMenuItem>
            )}
            {verMenuPlataforma && (
              <SidebarMenuItem>
                <Link href="/admin/plataforma" passHref>
                  <SidebarMenuButton isActive={pathname.startsWith('/admin/plataforma')} tooltip="Configuración de la Plataforma">
                    <Settings />
                    <span className="group-data-[collapsible=icon]:hidden">Configuración de la Plataforma</span>
                  </SidebarMenuButton>
                </Link>
              </SidebarMenuItem>
            )}
            {navEnBloqueo.map((item) => (
              <SidebarMenuItem key={item.href}>
                <Link href={item.href} passHref>
                  <SidebarMenuButton
                    isActive={pathname === item.href || pathname.startsWith(`${item.href}/`)}
                    tooltip={item.href === suscripcionNavItem.href ? tooltipSuscripcion : item.label}
                    className="relative"
                  >
                    {item.href === suscripcionNavItem.href && puntoSuscripcion}
                    {item.icon && <item.icon />}
                    <span className="group-data-[collapsible=icon]:hidden">{item.label}</span>
                  </SidebarMenuButton>
                </Link>
              </SidebarMenuItem>
            ))}

            {visibleDashboard && (
              <SidebarMenuItem>
                <Link href={dashboardNavItem.href} passHref>
                  <SidebarMenuButton isActive={pathname === dashboardNavItem.href} tooltip={dashboardNavItem.label}>
                    {dashboardNavItem.icon && <dashboardNavItem.icon />}
                    <span className="group-data-[collapsible=icon]:hidden">{dashboardNavItem.label}</span>
                  </SidebarMenuButton>
                </Link>
              </SidebarMenuItem>
            )}

            {visibleCoreNavItems.map((item) => (
              <SidebarMenuItem key={item.href}>
                <Link href={item.href} passHref>
                  <SidebarMenuButton isActive={pathname === item.href} tooltip={item.label}>
                    {item.icon && <item.icon />}
                    <span className="group-data-[collapsible=icon]:hidden">{item.label}</span>
                  </SidebarMenuButton>
                </Link>
              </SidebarMenuItem>
            ))}

            {visibleFeaturesNavItems.length > 0 && (
              <Collapsible open={openCollapsible === 'features'} onOpenChange={() => handleCollapsibleToggle('features')}>
                <CollapsibleTrigger asChild>
                  <SidebarMenuButton tooltip="Funciones">
                    <Briefcase />
                    <div className="flex w-full items-center justify-between group-data-[collapsible=icon]:hidden">
                      <span className="flex-1 text-left">Funciones</span>
                      <ChevronDown className={cn('h-4 w-4 transition-transform', openCollapsible === 'features' && 'rotate-180')} />
                    </div>
                  </SidebarMenuButton>
                </CollapsibleTrigger>
                <CollapsibleContent className="group-data-[collapsible=icon]:hidden collapsible-content-animation">
                  <SidebarMenu className="pl-6">
                    {visibleFeaturesNavItems.map(item => (
                      <SidebarMenuItem key={item.href}>
                        <Link href={item.href} passHref>
                          <SidebarMenuButton size="sm" className="h-8" isActive={matchedNavItem?.href === item.href} tooltip={item.label}>
                            {item.icon && <item.icon />}
                            <span>{item.label}</span>
                          </SidebarMenuButton>
                        </Link>
                      </SidebarMenuItem>
                    ))}
                  </SidebarMenu>
                </CollapsibleContent>
              </Collapsible>
            )}

            {canViewReports && (
              <Collapsible open={openCollapsible === 'reports'} onOpenChange={() => handleCollapsibleToggle('reports')}>
                <CollapsibleTrigger asChild>
                  <SidebarMenuButton>
                    <LineChart />
                    <div className="flex w-full items-center justify-between group-data-[collapsible=icon]:hidden">
                      <span className="flex-1 text-left">Reportes</span>
                      <ChevronDown className={cn('h-4 w-4 transition-transform', openCollapsible === 'reports' && 'rotate-180')} />
                    </div>
                  </SidebarMenuButton>
                </CollapsibleTrigger>
                <CollapsibleContent className="group-data-[collapsible=icon]:hidden collapsible-content-animation">
                  <SidebarMenu className="pl-6">
                    {visibleReportsNavItems.map(item => (
                      <SidebarMenuItem key={item.href}>
                        <Link href={item.href} passHref>
                          <SidebarMenuButton size="sm" className="h-8" isActive={pathname.startsWith(item.href)}>
                            <span>{item.label}</span>
                          </SidebarMenuButton>
                        </Link>
                      </SidebarMenuItem>
                    ))}
                  </SidebarMenu>
                </CollapsibleContent>
              </Collapsible>
            )}

            {canViewAdmin && (
              <Collapsible open={openCollapsible === 'admin'} onOpenChange={() => handleCollapsibleToggle('admin')}>
                <CollapsibleTrigger asChild>
                  <SidebarMenuButton>
                    <Settings />
                    <div className="flex w-full items-center justify-between group-data-[collapsible=icon]:hidden">
                      <span className="flex-1 text-left">Administrar</span>
                      <ChevronDown className={cn('h-4 w-4 transition-transform', openCollapsible === 'admin' && 'rotate-180')} />
                    </div>
                  </SidebarMenuButton>
                </CollapsibleTrigger>
                <CollapsibleContent className="group-data-[collapsible=icon]:hidden collapsible-content-animation">
                  <SidebarMenu className="pl-6">
                    {visibleAdminNavItems.map(item => (
                      <SidebarMenuItem key={item.href}>
                        <Link href={item.href} passHref>
                          <SidebarMenuButton size="sm" className="h-8" isActive={matchedNavItem?.href === item.href}>
                            {item.icon && <item.icon />}
                            <span>{item.label}</span>
                          </SidebarMenuButton>
                        </Link>
                      </SidebarMenuItem>
                    ))}
                  </SidebarMenu>
                </CollapsibleContent>
              </Collapsible>
            )}

            {visibleSuscripcion && (
              <SidebarMenuItem>
                <Link href={suscripcionNavItem.href} passHref>
                  <SidebarMenuButton
                    isActive={matchedNavItem?.href === suscripcionNavItem.href}
                    tooltip={tooltipSuscripcion}
                    className="relative"
                  >
                    {puntoSuscripcion}
                    <Receipt />
                    <span className="group-data-[collapsible=icon]:hidden">{suscripcionNavItem.label}</span>
                  </SidebarMenuButton>
                </Link>
              </SidebarMenuItem>
            )}
          </SidebarMenu>
          <div className={cn(
            "text-[10px] text-muted-foreground text-center mt-auto pt-2 pb-1 -mb-4 transition-opacity duration-200",
            state === 'expanded' ? 'opacity-100 delay-150' : 'opacity-0 pointer-events-none'
          )}>
            {/* La versión no es adorno: mirando esta línea en la pantalla de
                alguien se sabe qué build está usando de verdad, que no siempre
                es el último — el navegador puede estar sirviendo uno viejo. */}
            SellAlleS Web <span className="opacity-70">by SmartCore</span>
            <div className="opacity-60">v{VERSION}</div>
            {hayActualizacion && (
              <button
                type="button"
                disabled={actualizando}
                onClick={() => {
                  setActualizando(true);
                  // Siempre termina recargando, así que no hace falta volver a
                  // poner el botón como estaba.
                  void aplicarActualizacion();
                }}
                className="mt-1 inline-flex items-center gap-1 rounded-full bg-primary/10 px-2 py-0.5 text-[10px] font-medium text-primary hover:bg-primary/20 disabled:opacity-70"
              >
                <RefreshCw className={cn('h-3 w-3', actualizando && 'animate-spin')} />
                {actualizando ? 'Actualizando...' : 'Versión nueva · Actualizar'}
              </button>
            )}
          </div>
        </SidebarContent>
        <Separator />
        <SidebarFooter className="p-4 flex flex-col gap-2">
          {/* Abre el diálogo de soporte (ticket + WhatsApp). Si los dos canales
              están apagados no se muestra nada, en vez de un botón sin salida. */}
          {(supportMailLink || activationWaLink) && (
            <SidebarMenuButton onClick={() => setShowSupportDialog(true)} tooltip="Soporte Técnico">
              <LifeBuoy className="h-4 w-4 text-primary" />
              <span className="group-data-[collapsible=icon]:hidden">Soporte Técnico</span>
            </SidebarMenuButton>
          )}
          <SidebarMenuButton onClick={() => setShowLogoutConfirm(true)} tooltip="Cerrar Sesión">
            <LogOut />
            <span className="group-data-[collapsible=icon]:hidden">Cerrar Sesión</span>
          </SidebarMenuButton>
        </SidebarFooter>
      </Sidebar>
      )}

      <div className={cn('transition-all duration-300 ease-in-out',
        hasTopBanner ? 'pt-[4.25rem] md:pt-[4.75rem]' : 'pt-14 md:pt-16',
        sinMenuLateral ? '' : state === 'expanded' ? 'md:ml-[var(--sidebar-width)]' : 'md:ml-[var(--sidebar-width-icon)]'
      )}>
        <main className={cn(!isPosPage && (sinMenuLateral ? "p-2" : "p-4 sm:p-6 lg:p-8"))}>
          {bloqueoBlocked && bloqueo ? (
            <div className="flex flex-col items-center justify-center py-24 text-center gap-3">
              <Lock className="h-10 w-10 text-muted-foreground" />
              <h2 className="text-lg font-semibold">{TITULO_BLOQUEO[bloqueo]}</h2>
              <p className="text-sm text-muted-foreground max-w-md">{MENSAJE_BLOQUEO[bloqueo]}</p>
              <div className="flex flex-wrap justify-center gap-2">
                <Button onClick={() => router.push('/pos')}>Ir a facturar</Button>
                {appUser.isCompanyAdmin && (
                  <Button variant="outline" asChild>
                    <Link href="/suscripcion">Realizar pago</Link>
                  </Button>
                )}
              </div>
              {!appUser.isCompanyAdmin && (
                <p className="text-xs text-muted-foreground max-w-sm">
                  Contacte al administrador de su empresa para regularizar la suscripción.
                </p>
              )}
            </div>
          ) : routeBlocked ? (
            <div className="flex flex-col items-center justify-center py-24 text-center gap-3">
              <Shield className="h-10 w-10 text-muted-foreground" />
              <h2 className="text-lg font-semibold">Módulo no disponible</h2>
              <p className="text-sm text-muted-foreground max-w-sm">
                Este módulo no está habilitado para tu empresa. Si lo necesitas,
                contacta al administrador de la plataforma.
              </p>
              <Button variant="outline" onClick={() => router.push('/dashboard')}>Volver al Dashboard</Button>
            </div>
          ) : permissionBlocked ? (
            <div className="flex flex-col items-center justify-center py-24 text-center gap-3">
              <Shield className="h-10 w-10 text-muted-foreground" />
              <h2 className="text-lg font-semibold">No tienes permiso para ver esta sección</h2>
              <p className="text-sm text-muted-foreground max-w-sm">
                Si necesitas acceso, pídele al administrador de tu empresa que te lo asigne desde Roles.
              </p>
              <Button variant="outline" onClick={() => router.push('/dashboard')}>Volver al Dashboard</Button>
            </div>
          ) : (
            <>
              {verAvisoDeCuota && !isPosPage && pathname !== '/suscripcion' && <AvisoDeCuota cuenta={miCuenta} />}
              {verAvisoEcf && !isPosPage && (
                <>
                  <EcfCupoBanner companyId={appUser.impersonatedCompanyId || appUser.companyId} />
                  <EcfProblemasBanner companyId={appUser.impersonatedCompanyId || appUser.companyId} />
                </>
              )}
              {seccionesDeCompra.length > 0 && !isPosPage && (
                <ComprasBanner
                  companyId={appUser.impersonatedCompanyId || appUser.companyId} branchId={appUser.activeBranchId} secciones={seccionesDeCompra}
                />
              )}
              {children}
            </>
          )}
        </main>
      </div>

      <AlertDialog open={showLogoutConfirm} onOpenChange={setShowLogoutConfirm}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>¿Cerrar Sesión?</AlertDialogTitle>
            <AlertDialogDescription>
              ¿Estás seguro de que deseas salir de tu cuenta? Tendrás que volver a ingresar tus credenciales para acceder.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancelar</AlertDialogCancel>
            <AlertDialogAction onClick={handleLogout} className="bg-destructive hover:bg-destructive/90 text-destructive-foreground">
              Confirmar
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      
      <ProfileModal open={showProfileModal} onOpenChange={setShowProfileModal} />
      <SupportDialog open={showSupportDialog} onOpenChange={setShowSupportDialog} />
    </div>
  );
}
